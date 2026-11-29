-- Trip Funds, phase 5: membership, closing and deletion rules, and a reconciliation check.
--
-- A person who leaves or is removed keeps their balance and their entries in the ledger (the remaining members still see them, marked as no longer in
-- the trip) but can no longer read or change anything: every function checks that the caller is a joined member. Their open requests are cancelled. If
-- the manager leaves or is removed, or their account is deleted, the trip owner becomes the manager at once, so a fund never has no manager; the
-- change is in the audit log and the owner can appoint someone else. A fund is closed, never deleted: closing makes it read-only. A trip whose fund
-- is active and has entries cannot be deleted until the owner closes the fund; deleting a trip with a closed or empty fund deletes the fund with it.

create function public.trip_fund_member_left()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare f public.trip_funds; owner_id uuid; r record;
begin
  if old.status <> 'joined' then return old; end if;
  select * into f from public.trip_funds where trip_id = old.trip_id;
  if not found then return old; end if;
  for r in select q.id from public.trip_fund_requests q
            join public.trip_fund_participants p on p.id in (q.requester_participant, q.member_participant)
           where q.fund_id = f.id and q.status = 'pending' and p.user_id = old.user_id loop
    update public.trip_fund_requests set status = 'cancelled', resolved_at = now() where id = r.id;
    perform public.tf_audit(f.id, null, 'request_cancelled_departure', r.id, '{}'::jsonb);
  end loop;
  if f.state = 'active' and f.manager_user_id = old.user_id then
    select owner into owner_id from public.shared_trips where id = old.trip_id;
    if owner_id is not null and owner_id <> old.user_id then
      update public.trip_funds set manager_user_id = owner_id, revision = revision + 1, updated_at = now() where id = f.id;
      perform public.tf_audit(f.id, null, 'manager_fallback_to_owner', public.tf_participant(f.id, owner_id), '{}'::jsonb);
    end if;
  end if;
  update public.trip_funds set revision = revision + 1, updated_at = now() where id = f.id and manager_user_id is not null;
  return old;
end;
$$;
create trigger trip_fund_member_left after delete on public.trip_members for each row execute function public.trip_fund_member_left();
revoke all on function public.trip_fund_member_left() from public, anon, authenticated;

-- Owner only: closes the fund. It becomes read-only for good. Pending requests are cancelled. If the pool still holds cash or any member's balance is not
-- zero, p_confirm_settled must be true: the owner confirms the money has been settled between people outside the app (the app records no refunds).
create function public.close_trip_fund(p_trip uuid, p_confirm_settled boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid()); f public.trip_funds; cash bigint; open_balances int; r record;
begin
  f := public.tf_load(p_trip, true);
  if not exists (select 1 from public.shared_trips where id = p_trip and owner = uid) then raise exception 'only the trip owner can do this'; end if;
  if f.state = 'closed' then return jsonb_build_object('fund', public.tf_summary(f.id, uid), 'is_owner', true); end if;
  select coalesce(sum(cash_delta_minor), 0) into cash from public.trip_fund_transactions where fund_id = f.id;
  select count(*)::int into open_balances from (select a.participant_id from public.trip_fund_allocations a join public.trip_fund_transactions t on t.id = a.transaction_id
                                                 where t.fund_id = f.id group by a.participant_id having sum(a.balance_delta_minor) <> 0) b;
  if (cash <> 0 or open_balances > 0) and coalesce(p_confirm_settled, false) is not true then
    raise exception 'the fund still holds cash or has unsettled balances: confirm they are settled outside the app to close it';
  end if;
  for r in select id from public.trip_fund_requests where fund_id = f.id and status = 'pending' loop
    update public.trip_fund_requests set status = 'cancelled', resolved_at = now(), resolved_by = uid where id = r.id;
    perform public.tf_audit(f.id, uid, 'request_cancelled_close', r.id, '{}'::jsonb);
  end loop;
  update public.trip_funds set state = 'closed', closed_at = now(), revision = revision + 1, updated_at = now() where id = f.id;
  perform public.tf_audit(f.id, uid, 'closed', f.id, jsonb_build_object('cash_minor', cash, 'unsettled_balances', open_balances));
  return jsonb_build_object('fund', public.tf_summary(f.id, uid), 'is_owner', true);
end;
$$;

-- A joined member can check that the books balance: the pool's cash, the sum of everyone's balance, and any entry whose allocations do not add up.
create function public.get_trip_fund_reconciliation(p_trip uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare f public.trip_funds; cash bigint; bal bigint; bad int;
begin
  f := public.tf_load(p_trip, false);
  select coalesce(sum(cash_delta_minor), 0) into cash from public.trip_fund_transactions where fund_id = f.id;
  select coalesce(sum(a.balance_delta_minor), 0) into bal from public.trip_fund_allocations a join public.trip_fund_transactions t on t.id = a.transaction_id where t.fund_id = f.id;
  select count(*)::int into bad from public.trip_fund_transactions t where t.fund_id = f.id
     and t.cash_delta_minor <> (select coalesce(sum(a.balance_delta_minor), 0) from public.trip_fund_allocations a where a.transaction_id = t.id);
  return jsonb_build_object('ok', cash = bal and bad = 0 and cash >= 0, 'cash_minor', cash, 'balances_minor', bal, 'unbalanced_entries', bad);
end;
$$;

-- delete_shared_trip as before, except that it will not delete a trip whose fund is active and has entries or open requests.
create or replace function public.delete_shared_trip(p_trip uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if exists (select 1 from public.shared_trips where id = p_trip and owner = uid)
     and exists (select 1 from public.trip_funds f where f.trip_id = p_trip and f.state = 'active'
                  and (exists (select 1 from public.trip_fund_transactions t where t.fund_id = f.id) or exists (select 1 from public.trip_fund_requests q where q.fund_id = f.id and q.status = 'pending'))) then
    raise exception 'close the trip fund before deleting the trip: its records would be deleted with it';
  end if;
  delete from public.shared_trips where id = p_trip and owner = uid;
  if not found then raise exception 'trip not found'; end if;
  return jsonb_build_object('status', 'deleted');
end;
$$;

revoke all on function public.close_trip_fund(uuid, boolean) from public, anon;
revoke all on function public.get_trip_fund_reconciliation(uuid) from public, anon;
grant execute on function public.close_trip_fund(uuid, boolean) to authenticated;
grant execute on function public.get_trip_fund_reconciliation(uuid) to authenticated;
