-- Trip Funds, phase 1: schema, permissions, and the functions that switch a fund on, appoint its manager and read its summary.
--
-- A shared trip can have one common fund: bookkeeping only. The app never moves, holds or verifies money; the fund manager says what cash they
-- actually received or spent and everyone in the party can read the same ledger. Specification: docs/backlogs/trip-funds/TRIP_FUNDS_BACKLOG.md.
--
-- Money is a signed integer count of minor units (cents), never a float. The database is the only authority: tables have row-level security and no
-- policy, and every write is a SECURITY DEFINER function that reads the caller from auth.uid(). The shared-trip document is not touched.
-- Members of a fund are named by a per-fund participant id; no function returns another person's user id. Participants keep the display name they had
-- when they first appeared, so history stays readable after they leave the trip. User ids in these tables are plain uuids with no foreign key to
-- auth.users: deleting an account must never silently delete other people's financial history.

create table public.trip_funds (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null unique references public.shared_trips (id) on delete cascade,
  state text not null default 'active' check (state in ('active', 'closed')),
  currency text not null check (currency in ('SGD', 'USD', 'EUR', 'GBP', 'AUD', 'CAD', 'NZD', 'MYR', 'CNY', 'HKD', 'CHF')),
  manager_user_id uuid not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  revision bigint not null default 1,
  constraint trip_funds_closed_shape check ((state = 'closed') = (closed_at is not null))
);
comment on table public.trip_funds is 'One common fund per shared trip. Currency is fixed when the fund is created; every listed currency has two decimals.';

create table public.trip_fund_participants (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.trip_funds (id) on delete cascade,
  user_id uuid not null,
  display_name text not null check (char_length(display_name) between 1 and 40),
  created_at timestamptz not null default now(),
  unique (fund_id, user_id)
);
comment on table public.trip_fund_participants is 'Who has appeared in a fund, with the name they had then. Kept after they leave the trip so the ledger stays complete.';

create table public.trip_fund_transactions (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.trip_funds (id) on delete cascade,
  kind text not null check (kind in ('contribution', 'expense', 'reversal')),
  amount_minor bigint not null check (amount_minor > 0 and amount_minor <= 10000000000),
  cash_delta_minor bigint not null check (cash_delta_minor <> 0 and abs(cash_delta_minor) = amount_minor),
  description text not null check (char_length(description) between 1 and 120),
  occurred_on date not null,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  created_by_name text not null,
  related_request_id uuid,
  reverses_transaction_id uuid unique references public.trip_fund_transactions (id),
  original_kind text check (original_kind in ('contribution', 'expense')),
  reason text check (char_length(reason) <= 200),
  self_confirmed boolean not null default false,
  idempotency_key uuid not null,
  unique (fund_id, idempotency_key),
  constraint trip_fund_tx_shape check (
    (kind = 'contribution' and cash_delta_minor > 0 and reverses_transaction_id is null and original_kind is null)
    or (kind = 'expense' and cash_delta_minor < 0 and reverses_transaction_id is null and original_kind is null)
    or (kind = 'reversal' and reverses_transaction_id is not null and original_kind is not null
        and ((original_kind = 'contribution' and cash_delta_minor < 0) or (original_kind = 'expense' and cash_delta_minor > 0)))
  )
);
create index trip_fund_tx_fund_time on public.trip_fund_transactions (fund_id, created_at desc, id);
comment on table public.trip_fund_transactions is 'Append-only ledger. cash_delta_minor is the change to the physical pool; a correction is a reversal row, never an edit.';

create table public.trip_fund_allocations (
  transaction_id uuid not null references public.trip_fund_transactions (id) on delete cascade,
  participant_id uuid not null references public.trip_fund_participants (id) on delete cascade,
  balance_delta_minor bigint not null check (balance_delta_minor <> 0),
  primary key (transaction_id, participant_id)
);
create index trip_fund_alloc_participant on public.trip_fund_allocations (participant_id);
comment on table public.trip_fund_allocations is 'How each transaction moves each participant''s balance. For every transaction the deltas add up to its cash_delta_minor, so the balances always add up to the cash.';

create table public.trip_fund_requests (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.trip_funds (id) on delete cascade,
  requester_participant uuid not null references public.trip_fund_participants (id) on delete cascade,
  member_participant uuid not null references public.trip_fund_participants (id) on delete cascade,
  direction text not null check (direction in ('manager_to_member', 'member_to_manager')),
  amount_minor bigint not null check (amount_minor > 0 and amount_minor <= 10000000000),
  note text check (char_length(note) <= 200),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  created_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  resolved_by uuid,
  ledger_transaction_id uuid unique references public.trip_fund_transactions (id),
  idempotency_key uuid not null,
  unique (fund_id, requester_participant, idempotency_key),
  constraint trip_fund_req_resolved check ((status = 'pending') = (resolved_at is null)),
  constraint trip_fund_req_ledger check ((status = 'approved') = (ledger_transaction_id is not null))
);
create index trip_fund_req_fund on public.trip_fund_requests (fund_id, status, created_at desc);

create table public.trip_fund_audit_events (
  id bigint generated always as identity primary key,
  fund_id uuid not null references public.trip_funds (id) on delete cascade,
  actor_user_id uuid,
  action text not null check (char_length(action) between 1 and 40),
  entity_id uuid,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index trip_fund_audit_fund on public.trip_fund_audit_events (fund_id, id);

alter table public.trip_funds enable row level security;
alter table public.trip_fund_participants enable row level security;
alter table public.trip_fund_transactions enable row level security;
alter table public.trip_fund_allocations enable row level security;
alter table public.trip_fund_requests enable row level security;
alter table public.trip_fund_audit_events enable row level security;
revoke all on public.trip_funds, public.trip_fund_participants, public.trip_fund_transactions, public.trip_fund_allocations, public.trip_fund_requests, public.trip_fund_audit_events from anon, authenticated;

-- History cannot be edited: ledger rows, their allocations and the audit log refuse update and delete. The only delete allowed is the cascade that
-- removes a whole fund together with its trip (the parent row is already gone then), which the trip owner can only do for a closed or empty fund.
create function public.trip_fund_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
declare fid uuid;
begin
  if tg_op = 'UPDATE' then raise exception 'ledger history cannot be changed'; end if;
  if tg_table_name = 'trip_fund_allocations' then
    select t.fund_id into fid from public.trip_fund_transactions t where t.id = old.transaction_id;
  else
    fid := (to_jsonb(old)->>'fund_id')::uuid;
  end if;
  if fid is not null and exists (select 1 from public.trip_funds where id = fid) then raise exception 'ledger history cannot be deleted'; end if;
  return old;
end;
$$;
create trigger trip_fund_tx_immutable before update or delete on public.trip_fund_transactions for each row execute function public.trip_fund_immutable();
create trigger trip_fund_alloc_immutable before update or delete on public.trip_fund_allocations for each row execute function public.trip_fund_immutable();
create trigger trip_fund_audit_immutable before update or delete on public.trip_fund_audit_events for each row execute function public.trip_fund_immutable();

-- A request can only leave "pending" once, and its amount, people and direction never change.
create function public.trip_fund_request_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.trip_funds where id = old.fund_id) then raise exception 'requests cannot be deleted'; end if;
    return old;
  end if;
  if old.status <> 'pending' then raise exception 'this request is already resolved'; end if;
  if (new.fund_id, new.requester_participant, new.member_participant, new.direction, new.amount_minor, new.created_at, new.idempotency_key)
     is distinct from (old.fund_id, old.requester_participant, old.member_participant, old.direction, old.amount_minor, old.created_at, old.idempotency_key) then
    raise exception 'a request cannot be edited';
  end if;
  return new;
end;
$$;
create trigger trip_fund_request_guard before update or delete on public.trip_fund_requests for each row execute function public.trip_fund_request_guard();

-- ---------- internal helpers (not callable through the API)

-- The participant row for a user in a fund, created on first use with the name they have now.
create function public.tf_participant(p_fund uuid, p_user uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare pid uuid;
begin
  select id into pid from public.trip_fund_participants where fund_id = p_fund and user_id = p_user;
  if pid is null then
    insert into public.trip_fund_participants (fund_id, user_id, display_name)
    values (p_fund, p_user, coalesce((select left(display_name, 40) from public.profiles where user_id = p_user), 'Someone'))
    on conflict (fund_id, user_id) do nothing;
    select id into pid from public.trip_fund_participants where fund_id = p_fund and user_id = p_user;
  end if;
  return pid;
end;
$$;

create function public.tf_audit(p_fund uuid, p_actor uuid, p_action text, p_entity uuid, p_detail jsonb)
returns void
language sql
security definer
set search_path = ''
as $$ insert into public.trip_fund_audit_events (fund_id, actor_user_id, action, entity_id, detail) values (p_fund, p_actor, p_action, p_entity, coalesce(p_detail, '{}'::jsonb)) $$;

-- Locks and returns the fund of a trip for a signed-in joined member. Raises "trip not found" for anyone else, so existence is not revealed.
create function public.tf_load(p_trip uuid, p_lock boolean)
returns public.trip_funds
language plpgsql
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid()); f public.trip_funds;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if not public.is_party_member(p_trip) then raise exception 'trip not found'; end if;
  if p_lock then select * into f from public.trip_funds where trip_id = p_trip for update;
  else select * into f from public.trip_funds where trip_id = p_trip; end if;
  if not found then raise exception 'this trip has no fund'; end if;
  return f;
end;
$$;

-- The summary object for a fund, as seen by a joined member. Internal: callers have already checked membership.
create function public.tf_summary(p_fund uuid, p_uid uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare f public.trip_funds; own boolean; cash bigint; contributed bigint; spent bigint; mem jsonb; pend int;
begin
  select * into f from public.trip_funds where id = p_fund;
  own := exists (select 1 from public.shared_trips where id = f.trip_id and owner = p_uid);
  select coalesce(sum(cash_delta_minor), 0),
         coalesce(sum(cash_delta_minor) filter (where kind = 'contribution' or original_kind = 'contribution'), 0),
         -coalesce(sum(cash_delta_minor) filter (where kind = 'expense' or original_kind = 'expense'), 0)
    into cash, contributed, spent from public.trip_fund_transactions where fund_id = p_fund;
  select count(*)::int into pend from public.trip_fund_requests where fund_id = p_fund and status = 'pending';
  select coalesce(jsonb_agg(m order by m->>'name', m->>'participant_id'), '[]'::jsonb) into mem from (
    select jsonb_build_object(
      'participant_id', p.id,
      'name', coalesce((select pr.display_name from public.profiles pr where pr.user_id = p.user_id and exists (select 1 from public.trip_members tm where tm.trip_id = f.trip_id and tm.user_id = p.user_id and tm.status = 'joined')), p.display_name),
      'is_me', p.user_id = p_uid,
      'is_manager', p.user_id = f.manager_user_id,
      'joined', exists (select 1 from public.trip_members tm where tm.trip_id = f.trip_id and tm.user_id = p.user_id and tm.status = 'joined'),
      'contributed_minor', coalesce(sum(a.balance_delta_minor) filter (where t.kind = 'contribution' or t.original_kind = 'contribution'), 0),
      'allocated_minor', -coalesce(sum(a.balance_delta_minor) filter (where t.kind = 'expense' or t.original_kind = 'expense'), 0),
      'net_minor', coalesce(sum(a.balance_delta_minor), 0)) as m
      from public.trip_fund_participants p
      left join public.trip_fund_allocations a on a.participant_id = p.id
      left join public.trip_fund_transactions t on t.id = a.transaction_id
     where p.fund_id = p_fund
     group by p.id) s;
  return jsonb_build_object(
    'trip_id', f.trip_id, 'state', f.state, 'currency', f.currency, 'revision', f.revision,
    'is_owner', own, 'is_manager', f.manager_user_id = p_uid,
    'cash_minor', cash, 'contributed_minor', contributed, 'spent_minor', spent, 'pending_requests', pend,
    'manager_participant', (select id from public.trip_fund_participants where fund_id = p_fund and user_id = f.manager_user_id),
    'members', mem);
end;
$$;

-- ---------- the API

-- The fund of a trip, for a joined member: state, currency, cash in the pool, and every participant's balances (departed members included).
-- With no fund yet: { fund: null, is_owner }.
create function public.get_trip_fund_summary(p_trip uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid()); f public.trip_funds;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if not public.is_party_member(p_trip) then raise exception 'trip not found'; end if;
  select * into f from public.trip_funds where trip_id = p_trip;
  if not found then
    return jsonb_build_object('fund', null, 'is_owner', exists (select 1 from public.shared_trips where id = p_trip and owner = uid));
  end if;
  return jsonb_build_object('fund', public.tf_summary(f.id, uid), 'is_owner', exists (select 1 from public.shared_trips where id = p_trip and owner = uid));
end;
$$;

-- Owner only: switches the fund on for a trip, with a currency (fixed from now on) and a manager chosen among the joined members (member_id from
-- list_trip_members; the owner may choose themselves). Repeating the same call is harmless; a different one is refused.
create function public.enable_trip_fund(p_trip uuid, p_currency text, p_manager uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid()); mgr uuid; f public.trip_funds; m record;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  perform 1 from public.shared_trips where id = p_trip and owner = uid for update;
  if not found or not public.is_party_member(p_trip) then raise exception 'trip not found'; end if;
  if p_currency is null or p_currency not in ('SGD', 'USD', 'EUR', 'GBP', 'AUD', 'CAD', 'NZD', 'MYR', 'CNY', 'HKD', 'CHF') then raise exception 'this currency is not supported'; end if;
  select user_id into mgr from public.trip_members where id = p_manager and trip_id = p_trip and status = 'joined';
  if mgr is null then raise exception 'the manager must be a joined member of the trip'; end if;
  select * into f from public.trip_funds where trip_id = p_trip;
  if found then
    if f.state = 'active' and f.currency = p_currency and f.manager_user_id = mgr then return jsonb_build_object('fund', public.tf_summary(f.id, uid), 'is_owner', true); end if;
    raise exception 'Trip Funds is already set up for this trip';
  end if;
  insert into public.trip_funds (trip_id, currency, manager_user_id, created_by) values (p_trip, p_currency, mgr, uid) returning * into f;
  for m in select user_id from public.trip_members where trip_id = p_trip and status = 'joined' loop perform public.tf_participant(f.id, m.user_id); end loop;
  perform public.tf_audit(f.id, uid, 'enabled', f.id, jsonb_build_object('currency', p_currency));
  perform public.tf_audit(f.id, uid, 'manager_set', public.tf_participant(f.id, mgr), '{}'::jsonb);
  return jsonb_build_object('fund', public.tf_summary(f.id, uid), 'is_owner', true);
end;
$$;

-- Owner only: appoints another joined member (or themselves) as manager. The previous manager keeps their balance and loses the manager's powers
-- at once; requests already pending stay pending and are decided by the new manager.
create function public.set_trip_fund_manager(p_trip uuid, p_manager uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid()); f public.trip_funds; mgr uuid;
begin
  f := public.tf_load(p_trip, true);
  if not exists (select 1 from public.shared_trips where id = p_trip and owner = uid) then raise exception 'only the trip owner can do this'; end if;
  if f.state <> 'active' then raise exception 'the fund is closed'; end if;
  select user_id into mgr from public.trip_members where id = p_manager and trip_id = p_trip and status = 'joined';
  if mgr is null then raise exception 'the manager must be a joined member of the trip'; end if;
  if mgr <> f.manager_user_id then
    update public.trip_funds set manager_user_id = mgr, revision = revision + 1, updated_at = now() where id = f.id;
    perform public.tf_audit(f.id, uid, 'manager_set', public.tf_participant(f.id, mgr), '{}'::jsonb);
  end if;
  return jsonb_build_object('fund', public.tf_summary(f.id, uid), 'is_owner', true);
end;
$$;

revoke all on function public.trip_fund_immutable() from public, anon, authenticated;
revoke all on function public.trip_fund_request_guard() from public, anon, authenticated;
revoke all on function public.tf_participant(uuid, uuid) from public, anon, authenticated;
revoke all on function public.tf_audit(uuid, uuid, text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.tf_load(uuid, boolean) from public, anon, authenticated;
revoke all on function public.tf_summary(uuid, uuid) from public, anon, authenticated;
revoke all on function public.get_trip_fund_summary(uuid) from public, anon;
revoke all on function public.enable_trip_fund(uuid, text, uuid) from public, anon;
revoke all on function public.set_trip_fund_manager(uuid, uuid) from public, anon;
grant execute on function public.get_trip_fund_summary(uuid) to authenticated;
grant execute on function public.enable_trip_fund(uuid, text, uuid) to authenticated;
grant execute on function public.set_trip_fund_manager(uuid, uuid) to authenticated;
