-- Register late joiners in active funds at the membership boundary, not on first financial use.
-- Participant identity and all allocations survive departure/rejoining; a first-time joiner has
-- no allocations and therefore starts at zero, without sharing any historical expenditure.
create or replace function public.trip_fund_member_joined()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare f public.trip_funds;
begin
  if new.status <> 'joined' then return new; end if;
  if tg_op = 'UPDATE' then
    if old.status = 'joined' then return new; end if;
  end if;

  -- Serialize with financial writes and closing. Check for an existing participant after
  -- taking the lock, so retries/rejoining cannot cause a duplicate or a spurious revision.
  select * into f from public.trip_funds where trip_id = new.trip_id for update;
  if not found then return new; end if;
  if f.state <> 'active' then return new; end if;
  if not exists (select 1 from public.trip_fund_participants where fund_id = f.id and user_id = new.user_id) then
    perform public.tf_participant(f.id, new.user_id);
    update public.trip_funds set revision = revision + 1, updated_at = now() where id = f.id;
  end if;
  return new;
end;
$$;
revoke all on function public.trip_fund_member_joined() from public, anon, authenticated;

drop trigger if exists trip_fund_member_joined on public.trip_members;
create trigger trip_fund_member_joined
after insert or update of status on public.trip_members
for each row execute function public.trip_fund_member_joined();

-- Repair members who joined before the trigger existed. Lock each active fund before
-- checking participants, using the same serialization as the handler. Re-running is safe.
-- Invited/departed members and closed funds are excluded; no ledger/history is rewritten.
do $$
declare f public.trip_funds; m record;
begin
  for f in select * from public.trip_funds where state = 'active' order by id for update loop
    for m in select tm.user_id from public.trip_members tm
              where tm.trip_id = f.trip_id and tm.status = 'joined'
                and not exists (select 1 from public.trip_fund_participants p where p.fund_id = f.id and p.user_id = tm.user_id)
              order by tm.user_id loop
      perform public.tf_participant(f.id, m.user_id);
      update public.trip_funds set revision = revision + 1, updated_at = now() where id = f.id;
    end loop;
  end loop;
end;
$$;
