-- Marker Photo Journal, Phase 5: lifecycle hardening. ADDITIVE; still behind marker_photos_enabled.
--
--   * Marker deleted from (or restored to) a shared trip document, by a save or a version restore: AFTER UPDATE OF doc trigger. A marker that left the document becomes ORPHANED: its photos are
--     hidden (not served, not listed), check-in XP is reversed through the normal state machine (it is "the last photo gone"), check-in records and reward slots are never touched, and the
--     photo objects are kept 14 days (mp_cleanup_due purges them later) so a marker that comes back (merge restore, version restore) gets its photos and XP back. A marker that appears in
--     ANOTHER shared trip while its old location is orphaned is re-bound to that trip (same identity, same check-ins and slots, so moving cannot reset earned XP); its old photos are
--     NOT handed to the new party (queued for deletion), and the old party's entitlements stay inactive because they are not joined there.
--   * mp_shared_location is replaced with that same re-bind rule.
--   * Account / profile deletion: a BEFORE DELETE trigger on profiles (so it also runs when only the sign-in record is deleted and the profile goes with it) calls marker_photos_forget:
--     the person's own uploads (any gallery) and every private / Home gallery they are custodian of are queued for object deletion (ordinary last-photo reversal applies to shared markers
--     of trips that remain), their entitlements are settled to what the ledger holds and frozen, reward slots and photo rows lose the uploader, audit rows lose the actor.
--     Their check-in rows stay (permanent) and disappear from rosters because they are no longer members; they are deleted with the sign-in record by the existing cascade.
--   * Ownership transfer needs nothing here: galleries and check-ins hang off the trip, and moderation follows shared_trips.owner.

-- Re-bind a shared location to another trip: keeps identity, never hands photos to a new party.
create or replace function public.mp_shared_location(p_trip uuid, p_marker text, p_create boolean)
returns public.marker_photo_locations language plpgsql security definer set search_path = '' as $$
declare
  item jsonb;
  loc public.marker_photo_locations%rowtype;
  p record;
begin
  if p_marker is null or char_length(p_marker) not between 1 and 64 then raise exception 'marker_not_found' using errcode = 'P0002'; end if;
  item := public.mp_doc_marker(p_trip, p_marker);
  if item is null then raise exception 'marker_not_found' using errcode = 'P0002'; end if;
  if item->>'type' = 'residence' then raise exception 'marker_not_eligible' using errcode = 'P0001'; end if;
  select * into loc from public.marker_photo_locations where scope = 'shared' and marker_id = p_marker for update;
  if not found then
    if not p_create then return null; end if;
    insert into public.marker_photo_locations (marker_id, scope, trip_id, kind) values (p_marker, 'shared', p_trip, public.mp_marker_kind(item))
      on conflict (marker_id) where scope = 'shared' do nothing;
    select * into loc from public.marker_photo_locations where scope = 'shared' and marker_id = p_marker for update;
  end if;
  if loc.trip_id is distinct from p_trip then
    if loc.state = 'active' and exists (select 1 from public.shared_trips where id = loc.trip_id) then raise exception 'marker_in_other_trip' using errcode = 'P0001'; end if;
    for p in select id from public.marker_photos where location_id = loc.id and status in ('staged', 'active') loop perform public.mp_queue_removal(p.id, 'marker moved to another trip', null); end loop;
    update public.marker_photo_locations set trip_id = p_trip, state = 'active', orphaned_at = null, kind = public.mp_marker_kind(item) where id = loc.id;
    perform public.mp_audit(null, 'location.rebind', loc.id, null, jsonb_build_object('trip', p_trip));
  elsif loc.state = 'orphaned' then
    update public.marker_photo_locations set state = 'active', orphaned_at = null, kind = public.mp_marker_kind(item) where id = loc.id;
  end if;
  select * into loc from public.marker_photo_locations where id = loc.id;
  return loc;
end;
$$;

-- A shared trip document changed: markers that left it are orphaned, markers that came back are reactivated, markers that moved in from another trip are re-bound.
create function public.marker_doc_changed()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  l public.marker_photo_locations%rowtype;
  present boolean;
  ids text[];
begin
  select coalesce(array_agg(e->>'id'), '{}') into ids from jsonb_array_elements(coalesce(new.doc->'items', '[]'::jsonb)) e where e->>'type' is distinct from 'residence';
  for l in select * from public.marker_photo_locations where scope = 'shared' and (trip_id = new.id or (state = 'orphaned' and marker_id = any(ids))) order by id for update loop
    present := l.marker_id = any(ids);
    if l.trip_id = new.id then
      if l.state = 'active' and not present then
        update public.marker_photo_locations set state = 'orphaned', orphaned_at = now() where id = l.id;
        perform public.mp_sync_location(l.id);
        perform public.mp_audit(null, 'marker.orphaned', l.id, null, '{}'::jsonb);
      elsif l.state = 'orphaned' and present then
        update public.marker_photo_locations set state = 'active', orphaned_at = null where id = l.id;
        perform public.mp_sync_location(l.id);
        perform public.mp_audit(null, 'marker.restored', l.id, null, '{}'::jsonb);
      end if;
    elsif present and l.state = 'orphaned' then
      perform public.mp_shared_location(new.id, l.marker_id, false); -- same re-bind rule as a check-in or an upload
    end if;
  end loop;
  return new;
end;
$$;
create trigger marker_doc_changed after update of doc on public.shared_trips for each row when (old.doc is distinct from new.doc) execute function public.marker_doc_changed();

-- Forget a person (see the header). Safe to run again.
create function public.marker_photos_forget(p_uid uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  l record;
  p record;
begin
  if p_uid is null then return; end if;
  -- the person's own uploads and the galleries they are custodian of, location by location (lock order: trip, location)
  for l in select distinct loc.id, loc.trip_id, loc.scope from public.marker_photo_locations loc join public.marker_photos ph on ph.location_id = loc.id
            where ph.status in ('staged', 'active') and (ph.uploader_user_id = p_uid or (loc.scope in ('private', 'home') and loc.owner_user_id = p_uid)) order by 1 loop
    if l.scope = 'shared' and l.trip_id is not null then perform 1 from public.shared_trips where id = l.trip_id for share; end if;
    perform 1 from public.marker_photo_locations where id = l.id for update;
    for p in select id from public.marker_photos where location_id = l.id and status in ('staged', 'active')
              and (uploader_user_id = p_uid or exists (select 1 from public.marker_photo_locations x where x.id = l.id and x.scope in ('private', 'home') and x.owner_user_id = p_uid)) loop
      perform public.mp_queue_removal(p.id, 'account deleted', null);
    end loop;
    perform public.mp_sync_location(l.id);
  end loop;
  -- entitlements: what the ledger holds (the profile deletion wipes the ledger first), frozen for good
  for l in select e.location_id from public.marker_checkin_entitlements e where e.user_id = p_uid and not (e.frozen and not e.active and e.credited = 0) order by 1 loop
    perform 1 from public.marker_photo_locations where id = l.location_id for update;
    update public.marker_checkin_entitlements e
       set active = false, frozen = true, updated_at = now(),
           credited = least(e.award_amount, greatest(0, coalesce((select sum(x.amount) from public.xp_ledger x where x.user_id = p_uid and x.source = 'marker' and x.ref like 'pc:' || e.location_id::text || ':' || p_uid::text || ':%'), 0)))
     where e.location_id = l.location_id and e.user_id = p_uid;
  end loop;
  update public.marker_photo_reward_slots set uploader_user_id = null where uploader_user_id = p_uid;
  update public.marker_photos set uploader_user_id = null where uploader_user_id = p_uid;
  update public.marker_photos set removed_by = null where removed_by = p_uid;
  update public.marker_photo_audit set actor = null where actor = p_uid;
  update public.marker_photo_locations set owner_user_id = null where owner_user_id = p_uid and scope = 'home';
end;
$$;

create function public.marker_profile_deleting()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.marker_photos_forget(old.user_id);
  return old;
end;
$$;
create trigger marker_profile_deleting before delete on public.profiles for each row execute function public.marker_profile_deleting();

revoke all on function public.mp_shared_location(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.marker_doc_changed() from public, anon, authenticated;
revoke all on function public.marker_photos_forget(uuid) from public, anon, authenticated;
revoke all on function public.marker_profile_deleting() from public, anon, authenticated;
