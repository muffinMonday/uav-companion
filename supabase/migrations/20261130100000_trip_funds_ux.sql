-- Trip Funds, phase 7: asking the whole party at once, and one member's own ledger.
--
-- Both functions only add: no existing function, table rule or accounting formula changes. Nothing here moves a balance. A batch is several ordinary
-- manager-to-member requests created in one transaction, each tracked, acknowledged, confirmed or rejected on its own like any other request. The member
-- ledger is a read of the authoritative allocation rows (trip_fund_allocations) for one participant, paginated on the server, using the same definitions
-- as the summary: balance = sum of the member's allocation deltas; paid in = deltas of contributions (and of their reversals); share of spending = minus
-- the deltas of expenses (and of their reversals). A member's entries therefore add up to the balance the summary shows, to the cent.

alter table public.trip_fund_requests add column batch_key uuid;
comment on column public.trip_fund_requests.batch_key is 'Set when the request was created by create_fund_requests_batch: the caller''s key for the whole batch (one request per member).';
create unique index trip_fund_req_batch on public.trip_fund_requests (fund_id, requester_participant, member_participant, batch_key) where batch_key is not null;

-- Manager only: asks every currently joined member (except the manager, unless p_include_manager) for the same amount each. p_amount_minor is the amount
-- PER MEMBER. The recipients are decided here, from the trip's current joined members; a departed or merely invited person is never a recipient.
-- A member who already has an open request from the manager (or, for the manager's own deposit, an open offer) is skipped, not asked twice, and is
-- reported in "skipped". All requests are created in one transaction or none. p_key identifies the whole batch: repeating it returns the requests the
-- first call created (even if the party has changed since) and creates nothing; the same key with another amount or note is refused.
create function public.create_fund_requests_batch(p_trip uuid, p_amount_minor bigint, p_note text, p_include_manager boolean, p_key uuid)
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
  if f.manager_user_id <> uid then raise exception 'only the fund manager can ask the whole party'; end if;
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

-- One participant's ledger, for any joined member: the participant's balance and its two parts, and the entries that moved it, newest first, a page at a
-- time (pass the last entry's created_at and id as p_before_at / p_before_id). Each entry carries the member's signed amount, the member's balance after
-- it, the whole transaction (amount, who shared it) and the link to its reversal or to the entry it reverses. Departed participants are readable.
create function public.get_trip_fund_member_ledger(p_trip uuid, p_participant uuid, p_limit integer default 30, p_before_at timestamptz default null, p_before_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid()); f public.trip_funds; p public.trip_fund_participants; lim int := least(greatest(coalesce(p_limit, 30), 1), 100);
  joined boolean; bal bigint; paid bigint; allocated bigint; n_all int; page jsonb; n int;
begin
  f := public.tf_load(p_trip, false);
  select * into p from public.trip_fund_participants where id = p_participant and fund_id = f.id;
  if not found then raise exception 'member not found'; end if;
  joined := exists (select 1 from public.trip_members tm where tm.trip_id = f.trip_id and tm.user_id = p.user_id and tm.status = 'joined');
  select coalesce(sum(a.balance_delta_minor), 0),
         coalesce(sum(a.balance_delta_minor) filter (where t.kind = 'contribution' or t.original_kind = 'contribution'), 0),
         -coalesce(sum(a.balance_delta_minor) filter (where t.kind = 'expense' or t.original_kind = 'expense'), 0),
         count(*)::int
    into bal, paid, allocated, n_all
    from public.trip_fund_allocations a join public.trip_fund_transactions t on t.id = a.transaction_id
   where a.participant_id = p.id;

  with ordered as (
    select t.id, t.kind, t.amount_minor, t.cash_delta_minor, t.description, t.occurred_on, t.created_at, t.created_by_name, t.original_kind, t.reason, t.self_confirmed,
           t.reverses_transaction_id, a.balance_delta_minor as delta,
           sum(a.balance_delta_minor) over (order by t.created_at, t.id rows between unbounded preceding and current row) as running
      from public.trip_fund_allocations a join public.trip_fund_transactions t on t.id = a.transaction_id
     where a.participant_id = p.id),
  paged as (
    select * from ordered
     where p_before_at is null or (created_at, id) < (p_before_at, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
     order by created_at desc, id desc limit lim + 1)
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', o.id, 'kind', o.kind, 'description', o.description, 'occurred_on', o.occurred_on, 'created_at', o.created_at, 'by', o.created_by_name,
      'original_kind', o.original_kind, 'reason', o.reason, 'self_confirmed', o.self_confirmed,
      'member_delta_minor', o.delta, 'balance_after_minor', o.running,
      'amount_minor', o.amount_minor, 'cash_delta_minor', o.cash_delta_minor,
      'reverses', (select jsonb_build_object('id', x.id, 'description', x.description, 'kind', x.kind, 'occurred_on', x.occurred_on, 'created_at', x.created_at) from public.trip_fund_transactions x where x.id = o.reverses_transaction_id),
      'reversed_by', (select jsonb_build_object('id', x.id, 'description', x.description, 'reason', x.reason, 'by', x.created_by_name, 'created_at', x.created_at) from public.trip_fund_transactions x where x.reverses_transaction_id = o.id),
      'allocations', (select coalesce(jsonb_agg(jsonb_build_object('participant_id', q.participant_id, 'name', pp.display_name, 'delta_minor', q.balance_delta_minor) order by pp.display_name, q.participant_id), '[]'::jsonb)
                        from public.trip_fund_allocations q join public.trip_fund_participants pp on pp.id = q.participant_id where q.transaction_id = o.id)
    ) order by o.created_at desc, o.id desc), '[]'::jsonb), count(*)::int
    into page, n from paged o where true;

  return jsonb_build_object(
    'revision', f.revision, 'currency', f.currency, 'has_more', n > lim, 'entry_count', n_all,
    'member', jsonb_build_object('participant_id', p.id,
      'name', coalesce((select pr.display_name from public.profiles pr where pr.user_id = p.user_id and joined), p.display_name),
      'is_me', p.user_id = uid, 'is_manager', p.user_id = f.manager_user_id, 'joined', joined,
      'balance_minor', bal, 'contributed_minor', paid, 'allocated_minor', allocated),
    'entries', (select coalesce(jsonb_agg(e), '[]'::jsonb) from (select e from jsonb_array_elements(page) with ordinality x(e, i) where i <= lim order by i) q));
end;
$$;

revoke all on function public.create_fund_requests_batch(uuid, bigint, text, boolean, uuid) from public, anon;
revoke all on function public.get_trip_fund_member_ledger(uuid, uuid, integer, timestamptz, uuid) from public, anon;
grant execute on function public.create_fund_requests_batch(uuid, bigint, text, boolean, uuid) to authenticated;
grant execute on function public.get_trip_fund_member_ledger(uuid, uuid, integer, timestamptz, uuid) to authenticated;
