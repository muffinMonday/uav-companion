-- Trip Funds, phase 3: the expense engine and reversals.
--
-- Only the fund manager records an expense. The browser sends the amount, who shares it and how (equal, manual amounts, or weights); the database
-- recomputes every share in integer minor units, so nothing the browser computed is trusted. Rounding is deterministic: equal shares and weighted
-- shares hand the leftover minor units out one each, by largest fractional remainder (equal shares all tie) and then by participant id, so the same
-- request always gives the same split (100.00 over three people is 33.34 / 33.33 / 33.33 in participant-id order). A member's balance may go negative;
-- the pool may not: an expense or reversal that would take the physical cash below zero is refused. A correction is a new reversal entry that
-- mirrors the original; nothing is edited or deleted.

-- Splits p_amount (minor units) over p_items, a json array of { participant_id, amount_minor | weight }. Returns one row per participant with a non-zero share.
-- p_mode: 'equal' (items need only participant_id), 'manual' (amount_minor, must add up exactly), 'weights' (weight; largest-remainder).
create function public.tf_split(p_amount bigint, p_mode text, p_items jsonb)
returns table (participant_id uuid, share_minor bigint)
language plpgsql
immutable
set search_path = ''
as $$
declare n int; total numeric;
begin
  if p_amount is null or p_amount <= 0 or p_amount > 10000000000 then raise exception 'enter an amount above zero'; end if;
  if p_mode not in ('equal', 'manual', 'weights') then raise exception 'unknown split method'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'choose who shares the expense'; end if;
  n := jsonb_array_length(p_items);
  if n < 1 or n > 10 then raise exception 'choose between 1 and 10 people'; end if;
  if exists (select 1 from jsonb_array_elements(p_items) e where jsonb_typeof(e) is distinct from 'object' or (e->>'participant_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then raise exception 'every share needs a person'; end if;
  if (select count(distinct (e->>'participant_id')) from jsonb_array_elements(p_items) e) <> n then raise exception 'a person appears twice in the split'; end if;
  if p_mode = 'manual' and exists (select 1 from jsonb_array_elements(p_items) e where jsonb_typeof(e->'amount_minor') is distinct from 'number' or (e->>'amount_minor') !~ '^[0-9]{1,11}$') then raise exception 'each amount must be a whole number of cents, zero or more'; end if;
  if p_mode = 'weights' and exists (select 1 from jsonb_array_elements(p_items) e where jsonb_typeof(e->'weight') is distinct from 'number' or (e->>'weight') !~ '^[0-9]{1,6}$') then raise exception 'each weight must be a whole number from 0 to 999999'; end if;
  if p_mode = 'equal' then
    return query
      select q.pid, q.sh from (
        select (e->>'participant_id')::uuid as pid, (p_amount / n) + case when row_number() over (order by (e->>'participant_id')::uuid) <= p_amount % n then 1 else 0 end as sh
          from jsonb_array_elements(p_items) e) q where q.sh > 0;
    return;
  elsif p_mode = 'manual' then
    if (select sum((e->>'amount_minor')::bigint) from jsonb_array_elements(p_items) e) is distinct from p_amount then raise exception 'the shares must add up to the expense exactly'; end if;
    return query select (e->>'participant_id')::uuid, (e->>'amount_minor')::bigint from jsonb_array_elements(p_items) e where (e->>'amount_minor')::bigint > 0;
    return;
  end if;
  select sum((e->>'weight')::numeric) into total from jsonb_array_elements(p_items) e;
  if total is null or total <= 0 then raise exception 'at least one weight must be above zero'; end if;
  return query
    with w as (
      select (e->>'participant_id')::uuid as pid, (e->>'weight')::numeric as wt from jsonb_array_elements(p_items) e where (e->>'weight')::numeric > 0),
    base as (
      select pid, floor(p_amount * wt / total)::bigint as fl, (p_amount * wt) - floor(p_amount * wt / total) * total as rem from w),
    ranked as (
      select pid, fl, row_number() over (order by rem desc, pid) as rk, (p_amount - (select sum(fl) from base)) as left_over from base)
    select pid, fl + case when rk <= left_over then 1 else 0 end from ranked where fl + case when rk <= left_over then 1 else 0 end > 0;
end;
$$;

-- Manager only: records money the fund spent. p_mode and p_allocations as for tf_split, except that people must be currently joined members that the
-- fund knows (a departed member cannot be charged for a new expense). The share total is recomputed here and always equals p_amount_minor.
-- p_key makes a retry return the entry already posted.
create function public.record_trip_fund_expense(p_trip uuid, p_amount_minor bigint, p_description text, p_date date, p_mode text, p_allocations jsonb, p_key uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid()); f public.trip_funds; tx public.trip_fund_transactions; d text := public.tf_text(p_description, 120); cash bigint; shares jsonb; n int; day date := coalesce(p_date, current_date);
begin
  f := public.tf_load(p_trip, true);
  if f.manager_user_id <> uid then raise exception 'only the fund manager can do this'; end if;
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

-- Manager only: corrects an entry by posting its mirror image, linked to it, with a reason. The original stays. An entry can be reversed once, a
-- reversal cannot be reversed (record the entry again instead), and a reversal that would take the pool below zero is refused.
create function public.reverse_trip_fund_transaction(p_transaction uuid, p_reason text, p_key uuid)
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
  if f.manager_user_id <> uid then raise exception 'only the fund manager can do this'; end if;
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

revoke all on function public.tf_split(bigint, text, jsonb) from public, anon, authenticated;
revoke all on function public.record_trip_fund_expense(uuid, bigint, text, date, text, jsonb, uuid) from public, anon;
revoke all on function public.reverse_trip_fund_transaction(uuid, text, uuid) from public, anon;
grant execute on function public.record_trip_fund_expense(uuid, bigint, text, date, text, jsonb, uuid) to authenticated;
grant execute on function public.reverse_trip_fund_transaction(uuid, text, uuid) to authenticated;
