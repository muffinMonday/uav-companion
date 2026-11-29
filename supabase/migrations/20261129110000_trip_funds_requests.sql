-- Trip Funds, phase 2: contribution requests, the manager's confirmation of received cash, and the readable ledger.
--
-- A request never changes a balance. Only the fund manager, by confirming that they actually received the money (outside the app), posts a
-- contribution: one transaction, one allocation to the contributor, in the same database transaction that resolves the request. The fund row is
-- locked for every change, and a repeated confirmation (same device retry or a second device) finds the request already approved and returns the
-- same transaction instead of posting another.

-- Strips control characters and surrounding space from free text; null when nothing is left.
create function public.tf_text(p_text text, p_max int)
returns text
language sql
immutable
set search_path = ''
as $$ select nullif(btrim(regexp_replace(coalesce(p_text, ''), '[\x00-\x1f\x7f]', ' ', 'g')), '') $$;

create function public.tf_name(p_uid uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$ select coalesce((select left(display_name, 40) from public.profiles where user_id = p_uid), 'Someone') $$;

-- One request as JSON, for a joined member.
create function public.tf_request_json(r public.trip_fund_requests)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', r.id, 'direction', r.direction, 'amount_minor', r.amount_minor, 'note', r.note, 'status', r.status,
    'created_at', r.created_at, 'acknowledged_at', r.acknowledged_at, 'resolved_at', r.resolved_at,
    'ledger_transaction_id', r.ledger_transaction_id,
    'requester', jsonb_build_object('participant_id', r.requester_participant, 'name', (select display_name from public.trip_fund_participants where id = r.requester_participant)),
    'member', jsonb_build_object('participant_id', r.member_participant, 'name', (select display_name from public.trip_fund_participants where id = r.member_participant)))
$$;

-- A ledger entry with its allocations, as JSON.
create function public.tf_tx_json(t public.trip_fund_transactions)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', t.id, 'kind', t.kind, 'amount_minor', t.amount_minor, 'cash_delta_minor', t.cash_delta_minor, 'description', t.description,
    'occurred_on', t.occurred_on, 'created_at', t.created_at, 'by', t.created_by_name, 'original_kind', t.original_kind, 'reason', t.reason,
    'reverses_transaction_id', t.reverses_transaction_id, 'self_confirmed', t.self_confirmed, 'related_request_id', t.related_request_id,
    'reversed', exists (select 1 from public.trip_fund_transactions x where x.reverses_transaction_id = t.id),
    'allocations', coalesce((select jsonb_agg(jsonb_build_object('participant_id', a.participant_id, 'name', p.display_name, 'delta_minor', a.balance_delta_minor) order by p.display_name, a.participant_id)
                               from public.trip_fund_allocations a join public.trip_fund_participants p on p.id = a.participant_id where a.transaction_id = t.id), '[]'::jsonb))
$$;

-- The ledger (newest first, a page at a time) and, on the first page, the requests. For any joined member, including every transaction and
-- every allocation. Pass the last entry's created_at and id as p_before_at / p_before_id for the next page.
create function public.list_trip_fund_activity(p_trip uuid, p_limit integer default 30, p_before_at timestamptz default null, p_before_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare f public.trip_funds; lim int := least(greatest(coalesce(p_limit, 30), 1), 100); tx jsonb; reqs jsonb := '[]'::jsonb; n int; last_row record;
begin
  f := public.tf_load(p_trip, false);
  select coalesce(jsonb_agg(public.tf_tx_json(t) order by t.created_at desc, t.id desc), '[]'::jsonb), count(*) into tx, n
    from (select * from public.trip_fund_transactions where fund_id = f.id
             and (p_before_at is null or (created_at, id) < (p_before_at, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
           order by created_at desc, id desc limit lim + 1) t;
  if p_before_at is null then
    select coalesce(jsonb_agg(public.tf_request_json(r) order by (r.status = 'pending') desc, r.created_at desc, r.id), '[]'::jsonb) into reqs
      from (select * from public.trip_fund_requests where fund_id = f.id order by (status = 'pending') desc, created_at desc, id limit 100) r;
  end if;
  return jsonb_build_object('revision', f.revision, 'has_more', n > lim,
    'transactions', (select coalesce(jsonb_agg(e), '[]'::jsonb) from (select e from jsonb_array_elements(tx) with ordinality x(e, i) where i <= lim order by i) q),
    'requests', reqs);
end;
$$;

-- Asks for a contribution. The caller's role decides the kind: the manager asks another joined member (p_target = their participant id); anyone else
-- offers their own deposit (p_target must be empty or themselves), and so may the manager, whose own deposit is then marked self-confirmed. p_key makes a retry return the same request.
create function public.create_fund_request(p_trip uuid, p_target uuid, p_amount_minor bigint, p_note text, p_key uuid)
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
  if f.manager_user_id = uid and p_target is not null and p_target <> me then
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

-- The member a manager asked says they have seen it. No money moves and no balance changes.
create function public.acknowledge_fund_request(p_request uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid()); r public.trip_fund_requests; f public.trip_funds; tid uuid;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  select fund_id into tid from public.trip_fund_requests where id = p_request;
  select * into f from public.trip_funds where id = tid;
  if not found then raise exception 'trip not found'; end if;
  f := public.tf_load(f.trip_id, true);
  select * into r from public.trip_fund_requests where id = p_request for update;
  if r.direction <> 'manager_to_member' or not exists (select 1 from public.trip_fund_participants where id = r.member_participant and user_id = uid) then raise exception 'request not found'; end if;
  if r.status <> 'pending' then raise exception 'this request is already resolved'; end if;
  if r.acknowledged_at is null then
    update public.trip_fund_requests set acknowledged_at = now() where id = r.id returning * into r;
    update public.trip_funds set revision = revision + 1, updated_at = now() where id = f.id;
    perform public.tf_audit(f.id, uid, 'request_acknowledged', r.id, '{}'::jsonb);
  end if;
  return public.tf_request_json(r);
end;
$$;

-- Decides a pending request. 'approve' (manager only) means the manager has received the money outside the app: it posts one contribution for the
-- member and approves the request in the same transaction. 'reject' (manager only) and 'cancel' (the person who made it) post nothing. Repeating
-- a decision that has already been taken returns the outcome; the opposite decision is refused.
create function public.resolve_fund_request(p_request uuid, p_action text, p_key uuid)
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
  elsif f.manager_user_id <> uid then raise exception 'only the fund manager can do this';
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

revoke all on function public.tf_text(text, int) from public, anon, authenticated;
revoke all on function public.tf_name(uuid) from public, anon, authenticated;
revoke all on function public.tf_request_json(public.trip_fund_requests) from public, anon, authenticated;
revoke all on function public.tf_tx_json(public.trip_fund_transactions) from public, anon, authenticated;
revoke all on function public.list_trip_fund_activity(uuid, integer, timestamptz, uuid) from public, anon;
revoke all on function public.create_fund_request(uuid, uuid, bigint, text, uuid) from public, anon;
revoke all on function public.acknowledge_fund_request(uuid) from public, anon;
revoke all on function public.resolve_fund_request(uuid, text, uuid) from public, anon;
grant execute on function public.list_trip_fund_activity(uuid, integer, timestamptz, uuid) to authenticated;
grant execute on function public.create_fund_request(uuid, uuid, bigint, text, uuid) to authenticated;
grant execute on function public.acknowledge_fund_request(uuid) to authenticated;
grant execute on function public.resolve_fund_request(uuid, text, uuid) to authenticated;
