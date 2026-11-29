-- Notifications (Trip Funds contribution requests) and the unread indicator on the Activity bell.
--
-- The app had no stored notifications: the bell only counted friend requests and invitations held in memory. This adds ONE small table, read only
-- through the functions below (RLS on, no policy, no table grant), so that a notification and its read state survive reloads, devices and sessions.
-- Nothing here changes a balance, a request state or who may do what. Notifications are written by tf_notify, an internal function, inside the same
-- transaction as the request change that causes them: a rolled-back request leaves no notification, and a retried request (same key) inserts nothing new
-- because the request functions return before reaching the insert and (user, dedupe_key) is unique.
--   tf_request_received      the manager asked a member (single or batch)    -> that member
--   tf_offer_received        a member offered a deposit                      -> the current fund manager
--   tf_request_acknowledged  a member acknowledged the manager's request     -> the current fund manager
--   tf_request_approved      the manager confirmed the money                 -> the member the contribution is for
--   tf_request_rejected      the manager rejected the request/offer          -> the member
-- Never to the person who caused the event, and only to someone who is a joined member of the trip when it is written.

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('tf_request_received', 'tf_offer_received', 'tf_request_acknowledged', 'tf_request_approved', 'tf_request_rejected')),
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 100),
  trip_id uuid,
  request_id uuid,
  data jsonb not null default '{}'::jsonb check (pg_column_size(data) <= 2000),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (user_id, dedupe_key)
);
comment on table public.notifications is 'Per-user notifications. trip_id has no foreign key on purpose: a deleted trip leaves a stale notification that is shown without its details.';
create index notifications_user_recent on public.notifications (user_id, created_at desc, id desc);
create index notifications_user_unread on public.notifications (user_id) where read_at is null;
alter table public.notifications enable row level security;
revoke all on public.notifications from anon, authenticated;

-- Internal. Inserts one notification unless it would go to nobody, to the actor, or to someone who is not a joined member of the trip; a repeat of the same
-- (user, key) is ignored. The currency and trip name come from the fund, so a caller cannot misstate them.
create function public.tf_notify(p_user uuid, p_actor uuid, p_kind text, p_key text, p_fund public.trip_funds, p_request uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user is null or p_user is not distinct from p_actor then return; end if;
  if not exists (select 1 from public.trip_members where trip_id = p_fund.trip_id and user_id = p_user and status = 'joined') then return; end if;
  insert into public.notifications (user_id, kind, dedupe_key, trip_id, request_id, data)
  values (p_user, p_kind, p_key, p_fund.trip_id, p_request,
          p_data || jsonb_build_object('currency', p_fund.currency, 'trip_name', (select left(name, 80) from public.shared_trips where id = p_fund.trip_id)))
  on conflict (user_id, dedupe_key) do nothing;
end;
$$;

-- "SGD 12.50": every currency Trip Funds allows has two decimals.
create function public.tf_money(p_minor bigint, p_currency text)
returns text
language sql
immutable
set search_path = ''
as $$ select p_currency || ' ' || to_char(p_minor / 100.0, 'FM999999999990.00') $$;

-- The caller's number of unread notifications: the only call the periodic poll makes.
create function public.unread_notification_count()
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  return (select count(*)::integer from public.notifications where user_id = uid and read_at is null);
end;
$$;

-- The caller's notifications, newest first (at most 50; pass the last row's created_at and id for more), with the unread total. Text is built here. A
-- notification about a trip the caller is no longer a joined member of (left, removed, deleted) or whose fund is gone is returned as unavailable, with
-- no trip name, amount or person: financial details are only readable by current members.
create function public.list_notifications(p_limit integer default 30, p_before_at timestamptz default null, p_before_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid()); lim int := least(greatest(coalesce(p_limit, 30), 1), 50); items jsonb;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  select coalesce(jsonb_agg(x.j order by x.created_at desc, x.id desc), '[]'::jsonb) into items from (
    select n.id, n.created_at,
      jsonb_build_object('id', n.id, 'kind', n.kind, 'created_at', n.created_at, 'read', n.read_at is not null, 'available', a.ok,
        'trip_id', case when a.ok then n.trip_id end, 'request_id', case when a.ok then n.request_id end,
        'title', case when not a.ok then 'Trip Funds update' else case n.kind
            when 'tf_request_received' then 'Contribution requested'
            when 'tf_offer_received' then (n.data->>'member_name') || ' offered a contribution'
            when 'tf_request_acknowledged' then (n.data->>'member_name') || ' acknowledged your request'
            when 'tf_request_approved' then 'Contribution confirmed'
            else 'Contribution rejected' end end,
        'body', case when not a.ok then 'This trip or its fund is no longer available to you.' else case n.kind
            when 'tf_request_received' then 'The fund manager asked you for ' || public.tf_money((n.data->>'amount_minor')::bigint, n.data->>'currency') || ' for ' || (n.data->>'trip_name') || '.'
            when 'tf_offer_received' then (n.data->>'member_name') || ' offered ' || public.tf_money((n.data->>'amount_minor')::bigint, n.data->>'currency') || ' for ' || (n.data->>'trip_name') || '. Confirm once you have received it.'
            when 'tf_request_acknowledged' then (n.data->>'member_name') || ' acknowledged your request for ' || public.tf_money((n.data->>'amount_minor')::bigint, n.data->>'currency') || ' for ' || (n.data->>'trip_name') || '.'
            when 'tf_request_approved' then 'Your contribution of ' || public.tf_money((n.data->>'amount_minor')::bigint, n.data->>'currency') || ' for ' || (n.data->>'trip_name') || ' was confirmed.'
            else 'Your contribution of ' || public.tf_money((n.data->>'amount_minor')::bigint, n.data->>'currency') || ' for ' || (n.data->>'trip_name') || ' was rejected.' end end) as j
    from public.notifications n
    cross join lateral (select n.trip_id is not null and exists (select 1 from public.trip_members tm where tm.trip_id = n.trip_id and tm.user_id = uid and tm.status = 'joined')
                               and exists (select 1 from public.trip_funds f where f.trip_id = n.trip_id) as ok) a
   where n.user_id = uid
     and (p_before_at is null or (n.created_at, n.id) < (p_before_at, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
   order by n.created_at desc, n.id desc limit lim) x;
  return jsonb_build_object('unread', (select count(*)::integer from public.notifications where user_id = uid and read_at is null), 'items', items);
end;
$$;

-- Marks the caller's own notifications read (the given ids, or all of them when null). Other people's ids are ignored. Returns the unread total left.
create function public.mark_notifications_read(p_ids uuid[] default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if p_ids is not null and cardinality(p_ids) > 100 then raise exception 'too many notifications'; end if;
  update public.notifications set read_at = now() where user_id = uid and read_at is null and (p_ids is null or id = any (p_ids));
  return (select count(*)::integer from public.notifications where user_id = uid and read_at is null);
end;
$$;

revoke all on function public.tf_notify(uuid, uuid, text, text, public.trip_funds, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.tf_money(bigint, text) from public, anon, authenticated;
revoke all on function public.unread_notification_count() from public, anon;
revoke all on function public.list_notifications(integer, timestamptz, uuid) from public, anon;
revoke all on function public.mark_notifications_read(uuid[]) from public, anon;
grant execute on function public.unread_notification_count() to authenticated;
grant execute on function public.list_notifications(integer, timestamptz, uuid) to authenticated;
grant execute on function public.mark_notifications_read(uuid[]) to authenticated;

-- The request functions below are the existing ones, unchanged except for the tf_notify calls.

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
  -- the other side is told in the same transaction: the member who was asked, or the manager an offer is addressed to (never the caller)
  if dir = 'manager_to_member' then perform public.tf_notify(tuid, uid, 'tf_request_received', 'tf-req:' || r.id, f, r.id, jsonb_build_object('amount_minor', p_amount_minor));
  else perform public.tf_notify(f.manager_user_id, uid, 'tf_offer_received', 'tf-req:' || r.id, f, r.id, jsonb_build_object('amount_minor', p_amount_minor, 'member_name', public.tf_name(uid))); end if;
  return public.tf_request_json(r);
end;
$$;

create or replace function public.acknowledge_fund_request(p_request uuid)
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
    perform public.tf_notify(f.manager_user_id, uid, 'tf_request_acknowledged', 'tf-ack:' || r.id, f, r.id, jsonb_build_object('amount_minor', r.amount_minor, 'member_name', public.tf_name(uid)));
  end if;
  return public.tf_request_json(r);
end;
$$;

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
    perform public.tf_notify(muid, uid, 'tf_request_approved', 'tf-res:' || r.id, f, r.id, jsonb_build_object('amount_minor', r.amount_minor));
  else
    update public.trip_fund_requests set status = want, resolved_at = now(), resolved_by = uid where id = r.id returning * into r;
    perform public.tf_audit(f.id, uid, 'request_' || want, r.id, '{}'::jsonb);
    -- only the manager's rejection is reported to the member; a cancel is the member's own act
    if want = 'rejected' then perform public.tf_notify((select user_id from public.trip_fund_participants where id = r.member_participant), uid, 'tf_request_rejected', 'tf-res:' || r.id, f, r.id, jsonb_build_object('amount_minor', r.amount_minor)); end if;
  end if;
  update public.trip_funds set revision = revision + 1, updated_at = now() where id = f.id;
  return jsonb_build_object('request', public.tf_request_json(r), 'transaction', case when tx.id is null then null else public.tf_tx_json(tx) end);
end;
$$;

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
    if m.user_id <> uid then perform public.tf_notify(m.user_id, uid, 'tf_request_received', 'tf-req:' || r.id, f, r.id, jsonb_build_object('amount_minor', p_amount_minor)); end if;
  end loop;
  update public.trip_funds set revision = revision + 1, updated_at = now() where id = f.id;
  perform public.tf_audit(f.id, uid, 'requests_batch_created', p_key, jsonb_build_object('count', n_made, 'amount_minor', p_amount_minor, 'skipped', jsonb_array_length(skipped), 'include_manager', inc));
  return jsonb_build_object('replayed', false, 'created', n_made, 'skipped', skipped, 'amount_minor', p_amount_minor, 'requests', made);
end;
$$;
