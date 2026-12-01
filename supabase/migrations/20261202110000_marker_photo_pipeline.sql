-- Marker Photo Journal, Phase 2: the private photo pipeline. ADDITIVE; no XP yet (the two hook functions mp_photo_attached / mp_photo_detached are no-ops here and are replaced in Phase 3).
--
--   Private Supabase Storage bucket 'marker-photos' (public = false, 300000 bytes, image/jpeg only). NO storage policy is created, so no client role can list, read or write it;
--   only the Edge Functions (service role) touch it, under opaque random keys p/<uuid>.jpg that no API returns.
--   Upload is stage -> store object -> commit, all by the service role for a VERIFIED user id:
--     mp_stage_photo   authorizes (joined member / Home owner), resolves the location, enforces the five-photo cap (active + live staged) under the location lock, an idempotency token
--                      per (uploader, token), at most 3 staged and 60 uploads per 24 h per uploader; returns the row to write the object for
--     mp_commit_photo  re-checks membership and marker presence under the trip and location locks, then makes the photo active
--     mp_discard_photo the object could not be stored: the staged row is queued for cleanup
--     mp_remove_photo  the uploader or trip owner (shared) or the custodian (private / Home) removes a photo; queued for object deletion, row kept as a record
--     mp_photo_access  who may fetch which object right now (null = no; never says why): live membership / custody, so a departed member is refused at once
--     mp_cleanup_due / mp_cleanup_done  the cleanup queue (stale staged uploads, orphaned markers older than 14 days, photos of vanished custodians, queued removals)
--   For people (authenticated): list_marker_photos, marker_photo_counts. Neither returns a storage key.
-- Errors: feature_disabled, not_found (never says whether it exists), not_allowed, photo_limit, too_many_staged, daily_limit, invalid_photo, idempotency_conflict, idempotency_used,
-- marker_not_found, marker_not_eligible, marker_in_other_trip, gone.

insert into public.progression_settings (key, value) values ('marker_photo_daily_limit', 60), ('marker_photo_max_staged', 3) on conflict (key) do nothing;

do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('marker-photos', 'marker-photos', false, 300000, array['image/jpeg'])
    on conflict (id) do update set public = false, file_size_limit = 300000, allowed_mime_types = array['image/jpeg'];
  end if;
end $$;

-- hooks replaced by the XP engine in Phase 3
create function public.mp_photo_attached(p_loc uuid, p_photo uuid)
returns jsonb language sql security definer set search_path = '' as $$ select '{}'::jsonb $$;
create function public.mp_photo_detached(p_loc uuid, p_photo uuid)
returns jsonb language sql security definer set search_path = '' as $$ select '{}'::jsonb $$;
revoke all on function public.mp_photo_attached(uuid, uuid) from public, anon, authenticated;
revoke all on function public.mp_photo_detached(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- service role: stage
create function public.mp_stage_photo(p_uploader uuid, p_scope text, p_trip uuid, p_marker text, p_idem uuid, p_key text, p_bytes integer, p_sha256 text, p_width integer, p_height integer, p_caption text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  loc public.marker_photo_locations%rowtype;
  ex public.marker_photos%rowtype;
  cap text;
  pid uuid;
  maxp integer := public.mp_setting('marker_photo_max', 5)::integer;
  ttl interval := make_interval(mins => public.mp_setting('marker_photo_stage_ttl_minutes', 10)::integer);
  st record;
begin
  perform public.mp_require_enabled();
  if p_uploader is null or not exists (select 1 from auth.users where id = p_uploader) or p_idem is null
     or p_scope is null or p_scope not in ('shared', 'home')
     or p_bytes is null or p_bytes not between 1 and 300000 or p_width is null or p_width not between 16 and 1600 or p_height is null or p_height not between 16 and 1600
     or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' or p_key is null or p_key !~ '^p/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$' then
    raise exception 'invalid_photo' using errcode = '22023';
  end if;
  cap := btrim(regexp_replace(regexp_replace(coalesce(p_caption, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  if char_length(cap) > 120 then raise exception 'invalid_photo' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('marker_photo_user:' || p_uploader::text, 0));
  if p_scope = 'shared' then
    if p_trip is null then raise exception 'not_found' using errcode = 'P0002'; end if;
    perform 1 from public.shared_trips where id = p_trip for share;
    if not found or not public.mp_is_joined(p_trip, p_uploader) then raise exception 'not_found' using errcode = 'P0002'; end if;
    loc := public.mp_shared_location(p_trip, p_marker, true);
  else
    loc := public.mp_home_location(p_uploader, p_marker, true);
  end if;
  -- a retry of the same upload (same token): never a second row
  select * into ex from public.marker_photos where uploader_user_id = p_uploader and idem_key = p_idem;
  if found then
    if ex.location_id <> loc.id or ex.sha256 <> p_sha256 then raise exception 'idempotency_conflict' using errcode = 'P0001'; end if;
    if ex.status = 'active' then return jsonb_build_object('photo_id', ex.id, 'status', 'active', 'duplicate', true); end if;
    if ex.status = 'staged' and ex.created_at > now() - ttl then return jsonb_build_object('photo_id', ex.id, 'status', 'staged', 'resume', true, 'key', ex.storage_key, 'width', ex.width, 'height', ex.height); end if;
    raise exception 'idempotency_used' using errcode = 'P0001';
  end if;
  -- stale staged uploads free their place
  for st in select id from public.marker_photos where location_id = loc.id and status = 'staged' and created_at <= now() - ttl loop perform public.mp_queue_removal(st.id, 'stale upload', null); end loop;
  if (select count(*) from public.marker_photos where location_id = loc.id and status in ('staged', 'active')) >= maxp then raise exception 'photo_limit' using errcode = 'P0001'; end if;
  if (select count(*) from public.marker_photos where uploader_user_id = p_uploader and status = 'staged' and created_at > now() - ttl) >= public.mp_setting('marker_photo_max_staged', 3) then raise exception 'too_many_staged' using errcode = 'P0001'; end if;
  if (select count(*) from public.marker_photos where uploader_user_id = p_uploader and created_at > now() - interval '24 hours') >= public.mp_setting('marker_photo_daily_limit', 60) then raise exception 'daily_limit' using errcode = 'P0001'; end if;
  insert into public.marker_photos (location_id, uploader_user_id, idem_key, storage_key, bytes, sha256, width, height, caption)
    values (loc.id, p_uploader, p_idem, p_key, p_bytes, p_sha256, p_width, p_height, cap) returning id into pid;
  return jsonb_build_object('photo_id', pid, 'status', 'staged', 'key', p_key, 'width', p_width, 'height', p_height);
end;
$$;

-- ---------------------------------------------------------------- service role: commit / discard / remove
create function public.mp_commit_photo(p_uploader uuid, p_photo uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  ph public.marker_photos%rowtype;
  loc public.marker_photo_locations%rowtype;
  trip uuid;
  maxp integer := public.mp_setting('marker_photo_max', 5)::integer;
  res jsonb;
begin
  perform public.mp_require_enabled();
  select * into ph from public.marker_photos where id = p_photo;
  if not found or ph.uploader_user_id is distinct from p_uploader then raise exception 'not_found' using errcode = 'P0002'; end if;
  select * into loc from public.marker_photo_locations where id = ph.location_id;
  trip := loc.trip_id;
  if loc.scope = 'shared' then
    perform 1 from public.shared_trips where id = trip for share;
    if not found then raise exception 'gone' using errcode = 'P0001'; end if;
  end if;
  select * into loc from public.marker_photo_locations where id = ph.location_id for update;
  if loc.trip_id is distinct from trip or (trip is not null and loc.scope <> 'shared') then raise exception 'gone' using errcode = 'P0001'; end if;
  select * into ph from public.marker_photos where id = p_photo for update;
  if ph.status = 'active' then return jsonb_build_object('photo_id', ph.id, 'status', 'active', 'duplicate', true); end if;
  if ph.status <> 'staged' or loc.scope = 'private' or not public.mp_can_access(loc, p_uploader) then raise exception 'gone' using errcode = 'P0001'; end if;
  if loc.scope = 'shared' and public.mp_doc_marker(trip, loc.marker_id) is null then raise exception 'gone' using errcode = 'P0001'; end if;
  if (select count(*) from public.marker_photos where location_id = loc.id and status = 'active') >= maxp then raise exception 'photo_limit' using errcode = 'P0001'; end if;
  update public.marker_photos set status = 'active', committed_at = now() where id = p_photo;
  res := public.mp_photo_attached(loc.id, p_photo);
  return jsonb_build_object('photo_id', p_photo, 'status', 'active', 'scope', loc.scope) || coalesce(res, '{}'::jsonb);
end;
$$;

create function public.mp_discard_photo(p_uploader uuid, p_photo uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.marker_photos where id = p_photo and uploader_user_id = p_uploader and status = 'staged') then
    perform public.mp_queue_removal(p_photo, 'upload failed', p_uploader);
  end if;
end;
$$;

create function public.mp_remove_photo(p_actor uuid, p_photo uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  ph public.marker_photos%rowtype;
  loc public.marker_photo_locations%rowtype;
  trip uuid;
  t_owner uuid;
  allowed boolean;
  res jsonb;
begin
  perform public.mp_require_enabled();
  select * into ph from public.marker_photos where id = p_photo;
  if not found or p_actor is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  select * into loc from public.marker_photo_locations where id = ph.location_id;
  trip := loc.trip_id;
  if loc.scope = 'shared' then perform 1 from public.shared_trips where id = trip for share; end if;
  select * into loc from public.marker_photo_locations where id = ph.location_id for update;
  select * into ph from public.marker_photos where id = p_photo for update;
  if ph.status <> 'active' then raise exception 'not_found' using errcode = 'P0002'; end if;
  if loc.scope = 'shared' and loc.trip_id is not distinct from trip then
    select owner into t_owner from public.shared_trips where id = trip;
    if not public.mp_is_joined(trip, p_actor) then raise exception 'not_found' using errcode = 'P0002'; end if;
    allowed := ph.uploader_user_id = p_actor or t_owner = p_actor;
  elsif loc.scope in ('private', 'home') then
    allowed := loc.owner_user_id is not null and loc.owner_user_id = p_actor;
    if not allowed then raise exception 'not_found' using errcode = 'P0002'; end if;
  else
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if not allowed then raise exception 'not_allowed' using errcode = '42501'; end if;
  perform public.mp_queue_removal(p_photo, case when ph.uploader_user_id = p_actor then 'removed by uploader' else 'removed by trip owner' end, p_actor);
  if ph.uploader_user_id is distinct from p_actor then perform public.mp_audit(p_actor, 'photo.removed_by_owner', loc.id, p_photo, jsonb_build_object('scope', loc.scope)); end if;
  res := public.mp_photo_detached(loc.id, p_photo);
  return jsonb_build_object('removed', true) || coalesce(res, '{}'::jsonb);
end;
$$;

-- ---------------------------------------------------------------- service role: who may fetch an object
create function public.mp_photo_access(p_photo uuid, p_viewer uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare ph public.marker_photos%rowtype; loc public.marker_photo_locations%rowtype;
begin
  if p_viewer is null or p_photo is null or not public.mp_enabled() then return null; end if;
  select * into ph from public.marker_photos where id = p_photo;
  if not found or ph.status <> 'active' then return null; end if;
  select * into loc from public.marker_photo_locations where id = ph.location_id;
  if not public.mp_can_access(loc, p_viewer) then return null; end if;
  return jsonb_build_object('storage_key', ph.storage_key, 'mime', ph.mime, 'sha256', ph.sha256);
end;
$$;

-- ---------------------------------------------------------------- service role: cleanup queue
-- Queues what is due and hands out a batch of jobs. A handed-out job is leased for 2 minutes (a crashed runner's jobs come back); after 12 attempts a job is marked failed.
create function public.mp_cleanup_due(p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r record;
  out jsonb;
  ttl interval := make_interval(mins => public.mp_setting('marker_photo_stage_ttl_minutes', 10)::integer + 5);
  orphan interval := make_interval(days => public.mp_setting('marker_photo_orphan_days', 14)::integer);
begin
  for r in select id from public.marker_photos where status = 'staged' and created_at <= now() - ttl order by created_at limit 200 loop perform public.mp_queue_removal(r.id, 'stale upload', null); end loop;
  for r in select p.id from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id
            where p.status in ('staged', 'active') and l.state = 'orphaned' and l.orphaned_at <= now() - orphan order by p.id limit 200 loop
    perform public.mp_queue_removal(r.id, 'marker removed', null);
  end loop;
  for r in select p.id from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id
            where p.status in ('staged', 'active') and l.scope in ('private', 'home') and l.owner_user_id is null order by p.id limit 200 loop
    perform public.mp_queue_removal(r.id, 'custodian gone', null);
  end loop;
  update public.marker_photo_cleanup_jobs set state = 'failed' where state = 'pending' and attempts >= 12;
  with due as (
    select id from public.marker_photo_cleanup_jobs where state = 'pending' and next_attempt_at <= now() order by id limit greatest(1, least(coalesce(p_limit, 50), 200)) for update skip locked
  ), leased as (
    update public.marker_photo_cleanup_jobs j set attempts = attempts + 1, next_attempt_at = now() + interval '2 minutes' from due where j.id = due.id returning j.id, j.object_key
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'object_key', object_key) order by id), '[]'::jsonb) into out from leased;
  return out;
end;
$$;

create function public.mp_cleanup_done(p_job bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare j public.marker_photo_cleanup_jobs%rowtype;
begin
  update public.marker_photo_cleanup_jobs set state = 'done', done_at = now() where id = p_job and state = 'pending' returning * into j;
  if found and j.photo_id is not null then update public.marker_photos set status = 'deleted' where id = j.photo_id and status = 'removing'; end if;
end;
$$;

-- ---------------------------------------------------------------- people (authenticated)
-- One marker's gallery. shared: the caller must be a joined member and the marker must be in the document; home / private: the custodian. Never returns a storage key.
create function public.list_marker_photos(p_scope text, p_trip uuid, p_marker text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  item jsonb;
  locs uuid[];
  t_owner uuid;
  n integer;
  maxp integer := public.mp_setting('marker_photo_max', 5)::integer;
  photos jsonb;
  can_add boolean;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  perform public.mp_require_enabled();
  if p_marker is null or char_length(p_marker) not between 1 and 64 then raise exception 'marker_not_found' using errcode = 'P0002'; end if;
  if p_scope = 'shared' then
    if p_trip is null or not public.mp_is_joined(p_trip, uid) then raise exception 'not_found' using errcode = 'P0002'; end if;
    item := public.mp_doc_marker(p_trip, p_marker);
    if item is null then raise exception 'marker_not_found' using errcode = 'P0002'; end if;
    if item->>'type' = 'residence' then raise exception 'marker_not_eligible' using errcode = 'P0001'; end if;
    select owner into t_owner from public.shared_trips where id = p_trip;
    select coalesce(array_agg(id), '{}') into locs from public.marker_photo_locations where scope = 'shared' and marker_id = p_marker and trip_id = p_trip and state = 'active';
  elsif p_scope in ('home', 'private') then
    select coalesce(array_agg(id), '{}') into locs from public.marker_photo_locations where scope = p_scope and marker_id = p_marker and owner_user_id = uid and state = 'active';
  else
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  select count(*)::integer, coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'uploader_name', coalesce(pr.display_name, 'Former member'), 'mine', p.uploader_user_id = uid, 'created_at', p.committed_at,
      'width', p.width, 'height', p.height, 'caption', p.caption,
      'can_delete', case when p_scope = 'shared' then (p.uploader_user_id = uid or t_owner = uid) else true end) order by p.committed_at, p.id), '[]'::jsonb)
    into n, photos
    from public.marker_photos p left join public.profiles pr on pr.user_id = p.uploader_user_id
   where p.location_id = any(locs) and p.status = 'active';
  can_add := p_scope in ('shared', 'home') and n < maxp;
  return jsonb_build_object('scope', p_scope, 'marker_id', p_marker, 'max', maxp, 'count', n, 'can_add', can_add, 'photos', photos);
end;
$$;

-- Photo counts per marker for the list headers ("Photos 2/5") without loading any photo: { markerId: count } for the markers that have at least one.
create function public.marker_photo_counts(p_scope text, p_trip uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); out jsonb;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  perform public.mp_require_enabled();
  if p_scope = 'shared' then
    if p_trip is null or not public.mp_is_joined(p_trip, uid) then raise exception 'not_found' using errcode = 'P0002'; end if;
    select coalesce(jsonb_object_agg(marker_id, c), '{}'::jsonb) into out from (
      select l.marker_id, count(*)::integer c from public.marker_photo_locations l join public.marker_photos p on p.location_id = l.id and p.status = 'active'
       where l.scope = 'shared' and l.trip_id = p_trip and l.state = 'active' group by l.marker_id) x;
  elsif p_scope in ('home', 'private') then
    select coalesce(jsonb_object_agg(marker_id, c), '{}'::jsonb) into out from (
      select l.marker_id, count(*)::integer c from public.marker_photo_locations l join public.marker_photos p on p.location_id = l.id and p.status = 'active'
       where l.scope = p_scope and l.owner_user_id = uid and l.state = 'active' group by l.marker_id) x;
  else
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  return out;
end;
$$;

revoke all on function public.mp_stage_photo(uuid, text, uuid, text, uuid, text, integer, text, integer, integer, text) from public, anon, authenticated;
revoke all on function public.mp_commit_photo(uuid, uuid) from public, anon, authenticated;
revoke all on function public.mp_discard_photo(uuid, uuid) from public, anon, authenticated;
revoke all on function public.mp_remove_photo(uuid, uuid) from public, anon, authenticated;
revoke all on function public.mp_photo_access(uuid, uuid) from public, anon, authenticated;
revoke all on function public.mp_cleanup_due(integer) from public, anon, authenticated;
revoke all on function public.mp_cleanup_done(bigint) from public, anon, authenticated;
revoke all on function public.list_marker_photos(text, uuid, text) from public, anon;
revoke all on function public.marker_photo_counts(text, uuid) from public, anon;
grant execute on function public.list_marker_photos(text, uuid, text) to authenticated;
grant execute on function public.marker_photo_counts(text, uuid) to authenticated;
