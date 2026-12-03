-- Shared trips: Assistant role and atomic ownership transfer.
--
-- Introduces the 'assistant' role in public.trip_members alongside 'owner' and 'editor', enforces the
-- exactly-one-owner invariant via a partial unique index, extends invite/remove permissions to assistants
-- (assistants can invite friends and remove ordinary members only), and adds server-enforced RPCs for
-- assigning/revoking assistants and transferring ownership atomically.
--
-- Trip Funds permissions and balances remain independent: assistant status grants no fund-manager rights,
-- and ownership transfer does not alter trip_funds.manager_user_id, balances, or transaction records.

alter table public.trip_members drop constraint if exists trip_members_role_check;
alter table public.trip_members
  add constraint trip_members_role_check check (role in ('owner', 'assistant', 'editor'));

create unique index if not exists trip_members_one_owner
  on public.trip_members (trip_id)
  where role = 'owner';

-- Invites an accepted friend to a shared trip. Allowed for the owner and joined assistants.
create or replace function public.invite_to_trip(p_trip uuid, p_friendship uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  caller_role text;
  fr public.friendships%rowtype;
  other uuid;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  perform 1 from public.shared_trips where id = p_trip for update;
  if not found then raise exception 'trip not found'; end if;
  select role into caller_role
    from public.trip_members
   where trip_id = p_trip and user_id = uid and status = 'joined';
  if caller_role is null or caller_role not in ('owner', 'assistant') then
    raise exception 'trip not found';
  end if;
  select * into fr
    from public.friendships
   where id = p_friendship and status = 'accepted' and uid in (requester, addressee);
  if not found then raise exception 'you can only invite friends'; end if;
  other := case when fr.requester = uid then fr.addressee else fr.requester end;
  if exists (select 1 from public.trip_members where trip_id = p_trip and user_id = other) then
    raise exception 'already invited or in the trip';
  end if;
  if (select count(*) from public.trip_members where trip_id = p_trip) >= 10 then
    raise exception 'a trip holds at most 10 people';
  end if;
  insert into public.trip_members (trip_id, user_id, role, status, invited_by)
  values (p_trip, other, 'editor', 'invited', uid);
  update public.shared_trips set members_rev = members_rev + 1 where id = p_trip;
  return jsonb_build_object('status', 'invited');
end;
$$;

-- Accepted friends of the caller who are not yet in the trip. Allowed for the owner and joined assistants.
create or replace function public.list_invitable_friends(p_trip uuid)
returns table (friendship_id uuid, display_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  caller_role text;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  select role into caller_role
    from public.trip_members
   where trip_id = p_trip and user_id = uid and status = 'joined';
  if caller_role is null or caller_role not in ('owner', 'assistant') then
    raise exception 'trip not found';
  end if;
  return query
    select f.id, p.display_name
      from public.friendships f
      join public.profiles p on p.user_id = case when f.requester = uid then f.addressee else f.requester end
     where f.status = 'accepted' and uid in (f.requester, f.addressee)
       and not exists (select 1 from public.trip_members m where m.trip_id = p_trip and m.user_id = p.user_id)
     order by lower(p.display_name), f.id;
end;
$$;

-- Removes a member or cancels an invitation, and ends their live sharing.
-- Owner may remove any non-owner (assistant or editor, joined or invited).
-- Assistant may remove ordinary members (role = 'editor') only, never the owner or another assistant.
create or replace function public.remove_member(p_trip uuid, p_member uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  caller_role text;
  victim_uid uuid;
  victim_role text;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  perform 1 from public.shared_trips where id = p_trip for update;
  if not found then raise exception 'trip not found'; end if;
  select role into caller_role
    from public.trip_members
   where trip_id = p_trip and user_id = uid and status = 'joined';
  if caller_role is null or caller_role not in ('owner', 'assistant') then
    raise exception 'trip not found';
  end if;
  select user_id, role into victim_uid, victim_role
    from public.trip_members
   where id = p_member and trip_id = p_trip;
  if not found or victim_role = 'owner' then
    raise exception 'not found';
  end if;
  if caller_role = 'assistant' and victim_role <> 'editor' then
    raise exception 'assistants can only remove ordinary members';
  end if;
  delete from public.trip_members where id = p_member and trip_id = p_trip and role <> 'owner';
  if not found then raise exception 'not found'; end if;
  delete from public.live_locations where trip_id = p_trip and user_id = victim_uid;
  update public.shared_trips set members_rev = members_rev + 1 where id = p_trip;
  return jsonb_build_object('status', 'removed');
end;
$$;

-- Lists party members ordered: owner, assistants, ordinary joined members, then pending invitations.
create or replace function public.list_trip_members(p_trip uuid)
returns table (member_id uuid, display_name text, role text, status text, is_me boolean, since timestamptz, online boolean, last_seen timestamptz, avatar text, bio text, location text, interests text[])
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  mine boolean;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if not public.is_party_member(p_trip) then raise exception 'trip not found'; end if;
  select coalesce((select show_online from public.profiles where user_id = uid), true) into mine;
  return query
    select m.id, coalesce(p.display_name, 'Someone'), m.role, m.status, m.user_id = uid, coalesce(m.joined_at, m.created_at),
           case when m.status = 'joined' and (m.user_id = uid or (mine and p.show_online)) then coalesce(p.last_seen > now() - interval '75 seconds', false) else null end,
           case when m.status = 'joined' and (m.user_id = uid or (mine and p.show_online)) then p.last_seen else null end,
           case when m.status = 'joined' then p.avatar else null end,
           case when m.status = 'joined' and (m.user_id = uid or p.share_profile) then p.bio else null end,
           case when m.status = 'joined' and (m.user_id = uid or p.share_profile) then p.location else null end,
           case when m.status = 'joined' and (m.user_id = uid or p.share_profile) then coalesce(p.interests, '{}'::text[]) else '{}'::text[] end
      from public.trip_members m left join public.profiles p on p.user_id = m.user_id
     where m.trip_id = p_trip
     order by case m.role when 'owner' then 0 when 'assistant' then 1 else 2 end,
              case m.status when 'joined' then 0 else 1 end,
              lower(coalesce(p.display_name, '')), m.id;
end;
$$;

-- Owner only: assigns or revokes the 'assistant' role for a joined non-owner member.
create or replace function public.set_trip_member_role(p_trip uuid, p_member uuid, p_role text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  cur_owner uuid;
  target public.trip_members%rowtype;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if p_role is null or p_role not in ('assistant', 'editor') then
    raise exception 'invalid role';
  end if;
  select owner into cur_owner from public.shared_trips where id = p_trip for update;
  if not found or cur_owner is distinct from uid then
    raise exception 'only the trip owner can manage roles';
  end if;
  select * into target from public.trip_members where id = p_member and trip_id = p_trip for update;
  if not found then
    raise exception 'member not found';
  end if;
  if target.status <> 'joined' then
    raise exception 'only joined members can be assigned as assistant';
  end if;
  if target.role = 'owner' or target.user_id = uid then
    raise exception 'cannot change the owner role';
  end if;
  update public.trip_members set role = p_role where id = target.id;
  update public.shared_trips set members_rev = members_rev + 1 where id = p_trip;
  return jsonb_build_object('status', 'ok', 'member_id', target.id, 'role', p_role);
end;
$$;

-- Owner only: atomically transfers trip ownership to another joined member.
-- The previous owner becomes an ordinary member ('editor'); other assistants keep their role.
-- Trip Funds manager, balances, and records are not modified.
create or replace function public.transfer_trip_ownership(p_trip uuid, p_member uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  cur_owner uuid;
  target public.trip_members%rowtype;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  select owner into cur_owner from public.shared_trips where id = p_trip for update;
  if not found or cur_owner is distinct from uid then
    raise exception 'only the trip owner can transfer ownership';
  end if;
  if not exists (select 1 from public.trip_members where trip_id = p_trip and user_id = uid and role = 'owner' and status = 'joined' for update) then
    raise exception 'only the trip owner can transfer ownership';
  end if;
  select * into target from public.trip_members where id = p_member and trip_id = p_trip for update;
  if not found or target.status <> 'joined' then
    raise exception 'recipient must be a joined member of this trip';
  end if;
  if target.user_id = uid or target.role = 'owner' then
    raise exception 'you already own this trip';
  end if;

  -- Demote previous owner first so the single-owner unique index is never violated.
  update public.trip_members set role = 'editor' where trip_id = p_trip and user_id = uid and role = 'owner';
  update public.trip_members set role = 'owner' where id = target.id and trip_id = p_trip and status = 'joined';
  update public.shared_trips set owner = target.user_id, members_rev = members_rev + 1 where id = p_trip and owner = uid;

  return jsonb_build_object('status', 'transferred', 'new_owner_member_id', target.id);
end;
$$;

-- Keep leave_all_trips compatible with trip_members_one_owner: update shared_trips.owner and delete
-- the departing owner row before promoting the successor to 'owner' (so triggers also see the new owner).
create or replace function public.leave_all_trips(p_uid uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  t record;
  successor uuid;
begin
  for t in select trip_id from public.trip_members where user_id = p_uid and role = 'owner' and status = 'joined' loop
    select user_id into successor from public.trip_members
     where trip_id = t.trip_id and status = 'joined' and user_id <> p_uid
     order by joined_at nulls last, created_at, id limit 1;
    if successor is null then
      delete from public.shared_trips where id = t.trip_id;
    else
      update public.shared_trips set owner = successor, members_rev = members_rev + 1 where id = t.trip_id;
      delete from public.trip_members where trip_id = t.trip_id and user_id = p_uid;
      update public.trip_members set role = 'owner' where trip_id = t.trip_id and user_id = successor;
    end if;
  end loop;
  update public.shared_trips set members_rev = members_rev + 1 where id in (select trip_id from public.trip_members where user_id = p_uid);
  delete from public.trip_members where user_id = p_uid;
  delete from public.live_locations where user_id = p_uid;
end;
$$;

revoke all on function public.leave_all_trips(uuid) from public, anon, authenticated;
revoke all on function public.set_trip_member_role(uuid, uuid, text) from public, anon;
revoke all on function public.transfer_trip_ownership(uuid, uuid) from public, anon;
grant execute on function public.set_trip_member_role(uuid, uuid, text) to authenticated;
grant execute on function public.transfer_trip_ownership(uuid, uuid) to authenticated;
