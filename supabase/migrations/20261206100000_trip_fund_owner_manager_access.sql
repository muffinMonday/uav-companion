-- Trip owners inherit the active fund manager's operational permissions.
-- Manager appointment, ledger attribution, contributions, and historical balances are unchanged.
-- Auth checks use current shared_trips.owner, so ownership transfer grants/revokes access immediately.

-- create_fund_request
create or replace function public.create_fund_request(p_trip uuid, p_target uuid, p_amount_minor bigint, p_note text, p_key uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid()); f public.trip_funds; me uuid; tgt uuid; tuid uuid; dir text; r public.trip_fund_requests; note text := public.tf_text(p_note, 200);
begin
  f := public.tf_load(p_trip, true);
  if p_key is null then raise exception 'a request key is required'; end if;
  if p_amount_minor is null or p_amount_minor <= 0 or p_amount_minor > 10000000000 then raise exception 'enter an amount above zero'; end if;
  if char_length(coalesce(p_note, '')) > 200 then raise exception 'the note is too long (200 characters)'; end if;
  me := public.tf_participant(f.id, uid);
  if (f.manager_user_id = uid or exists (select 1 from public.shared_trips st where st.id = f.trip_id and st.owner = uid)) and p_target is not null and p_target <> me then
    dir := 'manager_to_member';
    select user_id into tuid from public.trip_fund_participants where id = p_target and fund_id = f.id;
    if tuid is null then raise exception 'choose a member of the trip'; end if;
    tgt := p_target;
  else
    dir := 'member_to_manager';
    if p_target is not null and p_target <> me then raise exception 'you can only offer your own deposit'; end if;
    tgt := me; tuid := uid;
  end if;
  if not exists (select 1 from public.trip_members where trip_id = p_trip and user_id = tuid and status = 'joined') then raise exception 'that person is not in the trip'; end if;
  select * into r from public.trip_fund_requests where fund_id = f.id and requester_participant = me and idempotency_key = p_key;
  if found then
    if (r.member_participant, r.amount_minor, r.note) is distinct from (tgt, p_amount_minor, note) then raise exception 'this request key was already used for a different request'; end if;
    return public.tf_request_json(r);
  end if;
  if f.state <> 'active' then raise exception 'the fund is closed'; end if;
  if (select count(*) from public.trip_fund_requests where fund_id = f.id and requester_participant = me and status = 'pending') >= 20 then raise exception 'too many open requests: wait for some to be resolved'; end if;
  if (select count(*) from public.trip_fund_requests q join public.trip_fund_participants p on p.id = q.requester_participant where p.user_id = uid and q.created_at > now() - interval '1 hour') >= 60 then raise exception 'too many requests: try again later'; end if;
  insert into public.trip_fund_requests (fund_id, requester_participant, member_participant, direction, amount_minor, note, idempotency_key)
  values (f.id, me, tgt, dir, p_amount_minor, note, p_key) returning * into r;
  update public.trip_funds set revision = revision + 1, updated_at = now() where id = f.id;
  perform public.tf_audit(f.id, uid, 'request_created', r.id, jsonb_build_object('direction', dir, 'amount_minor', p_amount_minor));
  return public.tf_request_json(r);
end;
$$;

-- resolve_fund_request
create or replace function public.resolve_fund_request(p_request uuid, p_action text, p_key uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid()); r public.trip_fund_requests; f public.trip_funds; fid uuid; want text; tx public.trip_fund_transactions; muid uuid; me uuid;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if p_action not in ('approve', 'reject', 'cancel') then raise exception 'unknown action'; end if;
  want := case p_action when 'approve' then 'approved' when 'reject' then 'rejected' else 'cancelled' end;
  select fund_id into fid from public.trip_fund_requests where id = p_request;
  select * into f from public.trip_funds where id = fid;
  if not found then raise exception 'trip not found'; end if;
  f := public.tf_load(f.trip_id, true);
  select * into r from public.trip_fund_requests where id = p_request for update;
  me := public.tf_participant(f.id, uid);
  if p_action = 'cancel' then
    if r.requester_participant <> me then raise exception 'only the person who made a request can cancel it'; end if;
  elsif (f.manager_user_id <> uid and not exists (select 1 from public.shared_trips st where st.id = f.trip_id and st.owner = uid)) then raise exception 'only the fund manager can do this';
  end if;
  if r.status <> 'pending' then
    if r.status = want then return jsonb_build_object('request', public.tf_request_json(r), 'transaction', (select public.tf_tx_json(t) from public.trip_fund_transactions t where t.id = r.ledger_transaction_id)); end if;
    raise exception 'this request is already %', r.status;
  end if;
  if f.state <> 'active' then raise exception 'the fund is closed'; end if;
  if p_action = 'approve' then
    if p_key is null then raise exception 'a confirmation key is required'; end if;
    select user_id into muid from public.trip_fund_participants where id = r.member_participant;
    if not exists (select 1 from public.trip_members where trip_id = f.trip_id and user_id = muid and status = 'joined') then raise exception 'that person is no longer in the trip'; end if;
    begin
      insert into public.trip_fund_transactions (fund_id, kind, amount_minor, cash_delta_minor, description, occurred_on, created_by, created_by_name, related_request_id, self_confirmed, idempotency_key)
      values (f.id, 'contribution', r.amount_minor, r.amount_minor, 'Contribution', current_date, uid, public.tf_name(uid), r.id, muid = uid, p_key) returning * into tx;
    exception when unique_violation then
      raise exception 'this confirmation key was already used';
    end;
    insert into public.trip_fund_allocations (transaction_id, participant_id, balance_delta_minor) values (tx.id, r.member_participant, r.amount_minor);
    update public.trip_fund_requests set status = 'approved', resolved_at = now(), resolved_by = uid, ledger_transaction_id = tx.id where id = r.id returning * into r;
    perform public.tf_audit(f.id, uid, 'request_approved', r.id, jsonb_build_object('transaction', tx.id, 'amount_minor', r.amount_minor, 'self_confirmed', tx.self_confirmed));
  else
    update public.trip_fund_requests set status = want, resolved_at = now(), resolved_by = uid where id = r.id returning * into r;
    perform public.tf_audit(f.id, uid, 'request_' || want, r.id, '{}'::jsonb);
  end if;
  update public.trip_funds set revision = revision + 1, updated_at = now() where id = f.id;
  return jsonb_build_object('request', public.tf_request_json(r), 'transaction', case when tx.id is null then null else public.tf_tx_json(tx) end);
end;
$$;

-- record_trip_fund_expense
create or replace function public.record_trip_fund_expense(p_trip uuid, p_amount_minor bigint, p_description text, p_date date, p_mode text, p_allocations jsonb, p_key uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid()); f public.trip_funds; tx public.trip_fund_transactions; d text := public.tf_text(p_description, 120); cash bigint; shares jsonb; n int; day date := coalesce(p_date, current_date);
begin
  f := public.tf_load(p_trip, true);
  if (f.manager_user_id <> uid and not exists (select 1 from public.shared_trips st where st.id = f.trip_id and st.owner = uid)) then raise exception 'only the fund manager can do this'; end if;
  if p_key is null then raise exception 'an expense key is required'; end if;
  if d is null or char_length(coalesce(p_description, '')) > 120 then raise exception 'describe the expense in 1 to 120 characters'; end if;
  select * into tx from public.trip_fund_transactions where fund_id = f.id and idempotency_key = p_key;
  if found then
    if (tx.kind, tx.amount_minor, tx.description) is distinct from ('expense', p_amount_minor, d) then raise exception 'this expense key was already used for a different entry'; end if;
    return public.tf_tx_json(tx);
  end if;
  if f.state <> 'active' then raise exception 'the fund is closed'; end if;
  if day < date '2000-01-01' or day > current_date + 1 then raise exception 'the date is not valid'; end if;
  if p_amount_minor is null or p_amount_minor <= 0 or p_amount_minor > 10000000000 then raise exception 'enter an amount above zero'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('p', participant_id, 's', share_minor)), '[]'::jsonb) into shares from public.tf_split(p_amount_minor, p_mode, p_allocations);
  n := jsonb_array_length(shares);
  if exists (select 1 from jsonb_array_elements(shares) s where not exists (
       select 1 from public.trip_fund_participants p join public.trip_members m on m.user_id = p.user_id and m.trip_id = f.trip_id and m.status = 'joined'
        where p.id = (s->>'p')::uuid and p.fund_id = f.id)) then
    raise exception 'only current members of the trip can share a new expense';
  end if;
  select coalesce(sum(cash_delta_minor), 0) into cash from public.trip_fund_transactions where fund_id = f.id;
  if cash < p_amount_minor then raise exception 'the fund holds % and cannot pay %', cash, p_amount_minor; end if;
  insert into public.trip_fund_transactions (fund_id, kind, amount_minor, cash_delta_minor, description, occurred_on, created_by, created_by_name, idempotency_key)
  values (f.id, 'expense', p_amount_minor, -p_amount_minor, d, day, uid, public.tf_name(uid), p_key) returning * into tx;
  insert into public.trip_fund_allocations (transaction_id, participant_id, balance_delta_minor)
  select tx.id, (e->>'p')::uuid, -(e->>'s')::bigint from jsonb_array_elements(shares) e;
  update public.trip_funds set revision = revision + 1, updated_at = now() where id = f.id;
  perform public.tf_audit(f.id, uid, 'expense_posted', tx.id, jsonb_build_object('amount_minor', p_amount_minor, 'people', n, 'mode', p_mode));
  return public.tf_tx_json(tx);
end;
$$;

-- reverse_trip_fund_transaction
create or replace function public.reverse_trip_fund_transaction(p_transaction uuid, p_reason text, p_key uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid()); f public.trip_funds; fid uuid; o public.trip_fund_transactions; tx public.trip_fund_transactions; why text := public.tf_text(p_reason, 200); cash bigint;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  select fund_id into fid from public.trip_fund_transactions where id = p_transaction;
  select * into f from public.trip_funds where id = fid;
  if not found then raise exception 'trip not found'; end if;
  f := public.tf_load(f.trip_id, true);
  if (f.manager_user_id <> uid and not exists (select 1 from public.shared_trips st where st.id = f.trip_id and st.owner = uid)) then raise exception 'only the fund manager can do this'; end if;
  if p_key is null then raise exception 'a reversal key is required'; end if;
  select * into o from public.trip_fund_transactions where id = p_transaction;
  select * into tx from public.trip_fund_transactions where fund_id = f.id and idempotency_key = p_key;
  if found then
    if tx.reverses_transaction_id is distinct from o.id then raise exception 'this reversal key was already used for a different entry'; end if;
    return public.tf_tx_json(tx);
  end if;
  if f.state <> 'active' then raise exception 'the fund is closed'; end if;
  if why is null or char_length(coalesce(p_reason, '')) > 200 then raise exception 'give a reason of 1 to 200 characters'; end if;
  if o.kind = 'reversal' then raise exception 'a reversal cannot be reversed; record the entry again instead'; end if;
  if exists (select 1 from public.trip_fund_transactions x where x.reverses_transaction_id = o.id) then raise exception 'this entry was already reversed'; end if;
  select coalesce(sum(cash_delta_minor), 0) into cash from public.trip_fund_transactions where fund_id = f.id;
  if cash - o.cash_delta_minor < 0 then raise exception 'reversing this would leave the fund below zero'; end if;
  insert into public.trip_fund_transactions (fund_id, kind, amount_minor, cash_delta_minor, description, occurred_on, created_by, created_by_name, reverses_transaction_id, original_kind, reason, idempotency_key)
  values (f.id, 'reversal', o.amount_minor, -o.cash_delta_minor, left('Reversal: ' || o.description, 120), current_date, uid, public.tf_name(uid), o.id, o.kind, why, p_key) returning * into tx;
  insert into public.trip_fund_allocations (transaction_id, participant_id, balance_delta_minor)
  select tx.id, a.participant_id, -a.balance_delta_minor from public.trip_fund_allocations a where a.transaction_id = o.id;
  update public.trip_funds set revision = revision + 1, updated_at = now() where id = f.id;
  perform public.tf_audit(f.id, uid, 'transaction_reversed', tx.id, jsonb_build_object('original', o.id, 'amount_minor', o.amount_minor));
  return public.tf_tx_json(tx);
end;
$$;

-- create_fund_requests_batch
create or replace function public.create_fund_requests_batch(p_trip uuid, p_amount_minor bigint, p_note text, p_include_manager boolean, p_key uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid()); f public.trip_funds; me uuid; v_note text := public.tf_text(p_note, 200);
  r public.trip_fund_requests; m record; made jsonb := '[]'::jsonb; skipped jsonb := '[]'::jsonb; n_made int := 0; n_open int; n_hour int; n_eligible int;
  first_row public.trip_fund_requests; inc boolean := coalesce(p_include_manager, false);
begin
  f := public.tf_load(p_trip, true);   -- locks the fund row: concurrent batches and confirmations take turns
  if (f.manager_user_id <> uid and not exists (select 1 from public.shared_trips st where st.id = f.trip_id and st.owner = uid)) then raise exception 'only the fund manager can ask the whole party'; end if;
  if p_key is null then raise exception 'a request key is required'; end if;
  if p_amount_minor is null or p_amount_minor <= 0 or p_amount_minor > 10000000000 then raise exception 'enter an amount above zero'; end if;
  if char_length(coalesce(p_note, '')) > 200 then raise exception 'the note is too long (200 characters)'; end if;
  me := public.tf_participant(f.id, uid);

  -- a repeat of an earlier batch: return what it created, whatever the party looks like now
  select * into first_row from public.trip_fund_requests where fund_id = f.id and requester_participant = me and batch_key = p_key limit 1;
  if found then
    if exists (select 1 from public.trip_fund_requests q where q.fund_id = f.id and q.requester_participant = me and q.batch_key = p_key and (q.amount_minor, q.note) is distinct from (p_amount_minor, v_note)) then
      raise exception 'this request key was already used for a different request';
    end if;
    return jsonb_build_object('replayed', true, 'created', (select count(*) from public.trip_fund_requests q where q.fund_id = f.id and q.requester_participant = me and q.batch_key = p_key),
      'skipped', '[]'::jsonb, 'amount_minor', p_amount_minor,
      'requests', (select coalesce(jsonb_agg(public.tf_request_json(q) order by q.created_at, q.id), '[]'::jsonb) from public.trip_fund_requests q where q.fund_id = f.id and q.requester_participant = me and q.batch_key = p_key));
  end if;

  if f.state <> 'active' then raise exception 'the fund is closed'; end if;

  -- the recipients: joined members only, in a stable order
  select count(*) into n_eligible from public.trip_members where trip_id = p_trip and status = 'joined' and (inc or user_id <> uid);
  if n_eligible = 0 then raise exception 'there is nobody else in the trip to ask'; end if;

  for m in
    select tm.user_id, public.tf_participant(f.id, tm.user_id) as pid
      from public.trip_members tm where tm.trip_id = p_trip and tm.status = 'joined' and (inc or tm.user_id <> uid)
     order by tm.user_id
  loop
    if exists (select 1 from public.trip_fund_requests q where q.fund_id = f.id and q.requester_participant = me and q.member_participant = m.pid and q.status = 'pending') then
      skipped := skipped || jsonb_build_object('participant_id', m.pid, 'name', (select display_name from public.trip_fund_participants where id = m.pid), 'reason', 'already_pending');
    else
      n_made := n_made + 1;
    end if;
  end loop;
  if n_made = 0 then raise exception 'everyone already has an open request from you'; end if;

  select count(*) into n_open from public.trip_fund_requests where fund_id = f.id and requester_participant = me and status = 'pending';
  if n_open + n_made > 20 then raise exception 'too many open requests: wait for some to be resolved'; end if;
  select count(*) into n_hour from public.trip_fund_requests q join public.trip_fund_participants p on p.id = q.requester_participant where p.user_id = uid and q.created_at > now() - interval '1 hour';
  if n_hour + n_made > 60 then raise exception 'too many requests: try again later'; end if;

  for m in
    select tm.user_id, public.tf_participant(f.id, tm.user_id) as pid
      from public.trip_members tm where tm.trip_id = p_trip and tm.status = 'joined' and (inc or tm.user_id <> uid)
     order by tm.user_id
  loop
    continue when exists (select 1 from public.trip_fund_requests q where q.fund_id = f.id and q.requester_participant = me and q.member_participant = m.pid and q.status = 'pending');
    -- one request per recipient: the manager's own entry is an ordinary offer of a deposit, the others are asks, exactly as create_fund_request makes them
    insert into public.trip_fund_requests (fund_id, requester_participant, member_participant, direction, amount_minor, note, idempotency_key, batch_key)
    values (f.id, me, m.pid, case when m.user_id = uid then 'member_to_manager' else 'manager_to_member' end, p_amount_minor, v_note, md5(p_key::text || m.pid::text)::uuid, p_key)
    returning * into r;
    made := made || public.tf_request_json(r);
  end loop;
  update public.trip_funds set revision = revision + 1, updated_at = now() where id = f.id;
  perform public.tf_audit(f.id, uid, 'requests_batch_created', p_key, jsonb_build_object('count', n_made, 'amount_minor', p_amount_minor, 'skipped', jsonb_array_length(skipped), 'include_manager', inc));
  return jsonb_build_object('replayed', false, 'created', n_made, 'skipped', skipped, 'amount_minor', p_amount_minor, 'requests', made);
end;
$$;
