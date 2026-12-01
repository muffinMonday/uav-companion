-- Marker Photo Journal and Shared Check-in XP, Phase 1: database foundation. ADDITIVE. No Storage, no Edge Function, no XP yet (later migrations).
-- Spec and decision log: Project_context/docs/backlogs/for-review/MARKER_PHOTO_JOURNAL_SHARED_CHECKIN_XP_BACKLOG.md (sections 2, 4, 12.1).
--
--   * Everything is behind the server setting marker_photos_enabled (ships 0): every function raises 'feature_disabled' until the owner sets it to 1.
--   * A marker is an element of shared_trips.doc->'items' (JSONB), so a "location" row (marker_photo_locations) is the server's stable identity for it.
--     Shared identity is the marker id alone (one row per marker id, re-bound when the marker moves between shared trips) so moving cannot reset earned XP.
--     Home markers get an owner-only 'home' location; 'private' locations only arise from a deleted shared trip (the owner is the custodian).
--   * The caller never supplies kind or coordinates: the marker, its kind (main / Side Quest) and its eligibility are read from the authoritative document.
--   * Lock order everywhere: shared_trips row -> location row -> user_xp row.
--   * No table is readable or writable by a client role (RLS on, no policy, no privilege). Internal functions are not executable by anon / authenticated.
-- Tables here: marker_photo_locations, marker_photos, marker_photo_cleanup_jobs, marker_party_checkins (immutable), marker_photo_reward_slots,
-- marker_checkin_entitlements, marker_photo_audit.

insert into public.progression_settings (key, value) values
  ('marker_photos_enabled', 0),
  ('marker_checkin_main_xp', 30),
  ('marker_checkin_side_xp', 10),
  ('marker_photo_upload_xp', 10),
  ('marker_photo_max', 5),
  ('marker_photo_reward_slots', 5),
  ('marker_checkin_min_party', 2),
  ('marker_checkin_radius_m', 300),
  ('marker_checkin_max_accuracy_m', 150),
  ('marker_checkin_max_fix_age_s', 60),
  ('marker_photo_stage_ttl_minutes', 10),
  ('marker_photo_orphan_days', 14)
on conflict (key) do nothing;

-- ---------------------------------------------------------------- tables
create table public.marker_photo_locations (
  id uuid primary key default gen_random_uuid(),
  marker_id text not null check (char_length(marker_id) between 1 and 64),
  scope text not null check (scope in ('shared', 'private', 'home')),
  trip_id uuid references public.shared_trips (id) on delete set null,
  owner_user_id uuid references auth.users (id) on delete set null, -- the custodian of a private / home gallery
  kind text check (kind in ('main', 'side')),                        -- latest classification seen in the document (shared only)
  state text not null default 'active' check (state in ('active', 'orphaned')),
  frozen boolean not null default false,                              -- the shared trip was deleted: earned XP is final
  created_at timestamptz not null default now(),
  orphaned_at timestamptz,
  constraint marker_photo_locations_scope_shape check (
    (scope = 'shared' and trip_id is not null and not frozen)
    or (scope = 'home' and trip_id is null and not frozen)
    or (scope = 'private' and trip_id is null))
);
create unique index marker_photo_loc_shared on public.marker_photo_locations (marker_id) where scope = 'shared';
create unique index marker_photo_loc_home on public.marker_photo_locations (owner_user_id, marker_id) where scope = 'home';
create index marker_photo_loc_trip on public.marker_photo_locations (trip_id, scope);
create index marker_photo_loc_owner on public.marker_photo_locations (owner_user_id) where owner_user_id is not null;
create index marker_photo_loc_orphans on public.marker_photo_locations (orphaned_at) where state = 'orphaned';
comment on table public.marker_photo_locations is 'Server identity of a marker that has photos or shared check-ins. Never readable by a client role.';

create table public.marker_photos (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.marker_photo_locations (id),
  uploader_user_id uuid references auth.users (id) on delete set null,
  idem_key uuid,
  storage_key text not null unique check (storage_key ~ '^p/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$'),
  mime text not null default 'image/jpeg' check (mime = 'image/jpeg'),
  bytes integer not null check (bytes between 1 and 300000),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  width integer not null check (width between 16 and 1600),
  height integer not null check (height between 16 and 1600),
  caption text not null default '' check (char_length(caption) <= 120),
  status text not null default 'staged' check (status in ('staged', 'active', 'removing', 'deleted')),
  created_at timestamptz not null default now(),
  committed_at timestamptz,
  removed_at timestamptz,
  removed_by uuid references auth.users (id) on delete set null,
  removed_reason text check (removed_reason is null or char_length(removed_reason) <= 100)
);
create unique index marker_photos_idem on public.marker_photos (uploader_user_id, idem_key) where idem_key is not null and uploader_user_id is not null;
create index marker_photos_loc on public.marker_photos (location_id, status);
create index marker_photos_uploader on public.marker_photos (uploader_user_id) where uploader_user_id is not null;
comment on table public.marker_photos is 'Photo metadata. The objects live in the private bucket marker-photos under an opaque random key that no API returns.';

create table public.marker_photo_cleanup_jobs (
  id bigint generated always as identity primary key,
  object_key text not null,
  photo_id uuid,
  reason text not null check (char_length(reason) <= 100),
  state text not null default 'pending' check (state in ('pending', 'done', 'failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index marker_photo_cleanup_due on public.marker_photo_cleanup_jobs (next_attempt_at) where state = 'pending';
create unique index marker_photo_cleanup_once on public.marker_photo_cleanup_jobs (object_key) where state = 'pending';

create table public.marker_party_checkins (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.marker_photo_locations (id),
  user_id uuid not null references auth.users (id) on delete cascade,
  checked_in_at timestamptz not null default now(),
  kind text not null check (kind in ('main', 'side')),
  party_size integer not null check (party_size >= 1),
  eligible boolean not null,
  distance_m integer not null check (distance_m >= 0),
  accuracy_m integer not null check (accuracy_m >= 0),
  constraint marker_party_checkin_once unique (location_id, user_id)
);
create index marker_party_checkins_user on public.marker_party_checkins (user_id);
comment on table public.marker_party_checkins is 'Permanent shared check-ins. No coordinates are stored (only distance and accuracy), and no function edits or deletes a row.';

create table public.marker_photo_reward_slots (
  location_id uuid not null references public.marker_photo_locations (id),
  slot_no integer not null check (slot_no >= 1),
  photo_id uuid not null unique references public.marker_photos (id),
  uploader_user_id uuid references auth.users (id) on delete set null,
  xp_applied integer not null default 0,
  created_at timestamptz not null default now(),
  primary key (location_id, slot_no)
);

create table public.marker_checkin_entitlements (
  location_id uuid not null references public.marker_photo_locations (id),
  user_id uuid not null references auth.users (id) on delete cascade,
  award_amount integer not null check (award_amount > 0),
  credited integer not null default 0,
  active boolean not null default false,
  generation integer not null default 0 check (generation >= 0),
  frozen boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (location_id, user_id),
  constraint marker_entitlement_credit check (credited between 0 and award_amount)
);

create table public.marker_photo_audit (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid references auth.users (id) on delete set null,
  event text not null check (char_length(event) <= 60),
  location_id uuid,
  photo_id uuid,
  details jsonb not null default '{}'::jsonb
);
create index marker_photo_audit_loc on public.marker_photo_audit (location_id, id desc);

alter table public.marker_photo_locations enable row level security;
alter table public.marker_photos enable row level security;
alter table public.marker_photo_cleanup_jobs enable row level security;
alter table public.marker_party_checkins enable row level security;
alter table public.marker_photo_reward_slots enable row level security;
alter table public.marker_checkin_entitlements enable row level security;
alter table public.marker_photo_audit enable row level security;
revoke all on public.marker_photo_locations, public.marker_photos, public.marker_photo_cleanup_jobs, public.marker_party_checkins,
  public.marker_photo_reward_slots, public.marker_checkin_entitlements, public.marker_photo_audit from anon, authenticated;

-- ---------------------------------------------------------------- guards
-- A shared check-in is permanent: no update, and no delete except the cascade that removes a deleted account's own rows.
create function public.marker_checkin_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from auth.users where id = old.user_id) then return old; end if;
  raise exception 'a shared check-in is permanent';
end;
$$;
create trigger marker_checkin_immutable before update or delete on public.marker_party_checkins for each row execute function public.marker_checkin_guard();
create trigger marker_checkin_no_truncate before truncate on public.marker_party_checkins for each statement execute function public.marker_checkin_guard();

-- Photo content is immutable; only the lifecycle columns move, and a deleted photo never comes back.
create function public.marker_photo_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'a photo record is never deleted'; end if;
  if (new.id, new.location_id, new.storage_key, new.mime, new.bytes, new.sha256, new.width, new.height, new.caption, new.created_at, new.idem_key)
     is distinct from (old.id, old.location_id, old.storage_key, old.mime, old.bytes, old.sha256, old.width, old.height, old.caption, old.created_at, old.idem_key) then
    raise exception 'a photo cannot be changed';
  end if;
  if new.uploader_user_id is distinct from old.uploader_user_id and new.uploader_user_id is not null then raise exception 'a photo cannot be changed'; end if;
  if old.status = 'deleted' and new.status <> 'deleted' then raise exception 'a deleted photo cannot come back'; end if;
  if old.status = 'removing' and new.status not in ('removing', 'deleted') then raise exception 'a removed photo cannot come back'; end if;
  return new;
end;
$$;
create trigger marker_photo_immutable before update or delete on public.marker_photos for each row execute function public.marker_photo_guard();

-- The marker id and scope of a location never change; a location may be re-bound to another trip only while shared.
create function public.marker_location_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'a location is never deleted'; end if;
  if new.id <> old.id or new.marker_id <> old.marker_id or new.created_at <> old.created_at then raise exception 'a location cannot be changed'; end if;
  if new.scope <> old.scope and not (old.scope = 'shared' and new.scope = 'private') then raise exception 'a location cannot change scope'; end if;
  if old.frozen and not new.frozen then raise exception 'frozen XP cannot be unfrozen'; end if;
  return new;
end;
$$;
create trigger marker_location_immutable before update or delete on public.marker_photo_locations for each row execute function public.marker_location_guard();

revoke all on function public.marker_checkin_guard() from public, anon, authenticated;
revoke all on function public.marker_photo_guard() from public, anon, authenticated;
revoke all on function public.marker_location_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------- helpers (internal)
create function public.mp_enabled()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select value from public.progression_settings where key = 'marker_photos_enabled'), 0) = 1;
$$;

create function public.mp_require_enabled()
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.mp_enabled() then raise exception 'feature_disabled' using errcode = 'P0001'; end if;
end;
$$;

create function public.mp_setting(p_key text, p_default numeric)
returns numeric language sql stable security definer set search_path = '' as $$
  select coalesce((select value from public.progression_settings where key = p_key), p_default);
$$;

-- Is this user a currently joined member of the trip? (Same rule as is_party_member, but for an explicit user: the Edge Functions act for a verified user id.)
create function public.mp_is_joined(p_trip uuid, p_uid uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_uid is not null and exists (select 1 from public.trip_members where trip_id = p_trip and user_id = p_uid and status = 'joined');
$$;

create function public.mp_party_size(p_trip uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::integer from public.trip_members where trip_id = p_trip and status = 'joined';
$$;

-- The marker as the shared document holds it, or null.
create function public.mp_doc_marker(p_trip uuid, p_marker text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select e from public.shared_trips t, jsonb_array_elements(coalesce(t.doc->'items', '[]'::jsonb)) e where t.id = p_trip and e->>'id' = p_marker limit 1;
$$;

create function public.mp_marker_kind(p_item jsonb)
returns text language sql immutable set search_path = '' as $$
  select case when p_item->>'isSub' = 'true' then 'side' else 'main' end;
$$;

create function public.mp_audit(p_actor uuid, p_event text, p_location uuid, p_photo uuid, p_details jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.marker_photo_audit (actor, event, location_id, photo_id, details) values (p_actor, p_event, p_location, p_photo, coalesce(p_details, '{}'::jsonb));
$$;

-- Finds (or creates) and LOCKS the shared location of a marker of a trip. The caller holds the trip row lock (FOR SHARE or stronger) and has checked the user.
-- Errors: marker_not_found (not in the document), marker_not_eligible (Home marker), marker_in_other_trip (still active in another shared trip).
create function public.mp_shared_location(p_trip uuid, p_marker text, p_create boolean)
returns public.marker_photo_locations language plpgsql security definer set search_path = '' as $$
declare
  item jsonb;
  loc public.marker_photo_locations%rowtype;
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
    update public.marker_photo_locations set trip_id = p_trip, state = 'active', orphaned_at = null, kind = public.mp_marker_kind(item) where id = loc.id;
    perform public.mp_audit(null, 'location.rebind', loc.id, null, jsonb_build_object('trip', p_trip));
  elsif loc.state = 'orphaned' then
    update public.marker_photo_locations set state = 'active', orphaned_at = null, kind = public.mp_marker_kind(item) where id = loc.id;
  end if;
  select * into loc from public.marker_photo_locations where id = loc.id;
  return loc;
end;
$$;

-- Finds (or creates) and LOCKS the owner-only Home location of a person's marker. The Home marker is never in a shared document; a marker id that IS in one of
-- the caller's shared trips is refused, so a shared marker cannot be turned into a private gallery to dodge the shared rules.
create function public.mp_home_location(p_uid uuid, p_marker text, p_create boolean)
returns public.marker_photo_locations language plpgsql security definer set search_path = '' as $$
declare loc public.marker_photo_locations%rowtype;
begin
  if p_uid is null or p_marker is null or char_length(p_marker) not between 1 and 64 then raise exception 'marker_not_found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.shared_trips t, jsonb_array_elements(coalesce(t.doc->'items', '[]'::jsonb)) e where e->>'id' = p_marker) then
    raise exception 'marker_not_eligible' using errcode = 'P0001';
  end if;
  select * into loc from public.marker_photo_locations where scope = 'home' and owner_user_id = p_uid and marker_id = p_marker for update;
  if not found then
    if not p_create then return null; end if;
    insert into public.marker_photo_locations (marker_id, scope, owner_user_id) values (p_marker, 'home', p_uid)
      on conflict (owner_user_id, marker_id) where scope = 'home' do nothing;
    select * into loc from public.marker_photo_locations where scope = 'home' and owner_user_id = p_uid and marker_id = p_marker for update;
  end if;
  return loc;
end;
$$;

-- May this user see / use the location's gallery right now? shared: a currently joined member of the (still existing) trip and the marker is active;
-- private / home: the custodian. Never says why when refused.
create function public.mp_can_access(p_loc public.marker_photo_locations, p_uid uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_uid is not null and (
    (p_loc.scope = 'shared' and p_loc.state = 'active' and p_loc.trip_id is not null and public.mp_is_joined(p_loc.trip_id, p_uid))
    or (p_loc.scope in ('private', 'home') and p_loc.state = 'active' and p_loc.owner_user_id = p_uid));
$$;

-- Does the person see the server feature? (the app asks this once to decide whether to show the photo controls)
create function public.marker_photos_feature()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null then raise exception 'not signed in' using errcode = '28000'; end if;
  return jsonb_build_object('enabled', public.mp_enabled(),
    'max_photos', public.mp_setting('marker_photo_max', 5)::int, 'max_bytes', 300000, 'max_edge', 1600,
    'main_xp', public.mp_setting('marker_checkin_main_xp', 30)::int, 'side_xp', public.mp_setting('marker_checkin_side_xp', 10)::int,
    'upload_xp', public.mp_setting('marker_photo_upload_xp', 10)::int, 'reward_slots', public.mp_setting('marker_photo_reward_slots', 5)::int,
    'min_party', public.mp_setting('marker_checkin_min_party', 2)::int);
end;
$$;

revoke all on function public.mp_enabled() from public, anon, authenticated;
revoke all on function public.mp_require_enabled() from public, anon, authenticated;
revoke all on function public.mp_setting(text, numeric) from public, anon, authenticated;
revoke all on function public.mp_is_joined(uuid, uuid) from public, anon, authenticated;
revoke all on function public.mp_party_size(uuid) from public, anon, authenticated;
revoke all on function public.mp_doc_marker(uuid, text) from public, anon, authenticated;
revoke all on function public.mp_marker_kind(jsonb) from public, anon, authenticated;
revoke all on function public.mp_audit(uuid, text, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.mp_shared_location(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.mp_home_location(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.mp_can_access(public.marker_photo_locations, uuid) from public, anon, authenticated;
revoke all on function public.marker_photos_feature() from public, anon;
grant execute on function public.marker_photos_feature() to authenticated;

-- ---------------------------------------------------------------- removal queue and trip deletion (pulled forward from Phase 5: the FK would otherwise break trip deletion)
-- Marks a photo as being removed and queues its object for deletion by the cleanup function. No XP effect here: callers decide (photo deletion may reverse
-- check-in XP, trip deletion never does). Returns true if the photo was live.
create function public.mp_queue_removal(p_photo uuid, p_reason text, p_actor uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare ph public.marker_photos%rowtype;
begin
  select * into ph from public.marker_photos where id = p_photo for update;
  if not found or ph.status not in ('staged', 'active') then return false; end if;
  update public.marker_photos set status = 'removing', removed_at = now(), removed_by = p_actor, removed_reason = left(p_reason, 100) where id = p_photo;
  insert into public.marker_photo_cleanup_jobs (object_key, photo_id, reason) values (ph.storage_key, ph.id, left(p_reason, 100)) on conflict (object_key) where state = 'pending' do nothing;
  return true;
end;
$$;
revoke all on function public.mp_queue_removal(uuid, text, uuid) from public, anon, authenticated;

-- Deleting a shared trip (the owner, or account deletion without a successor) freezes earned XP permanently and hands the photos of markers that survive in the
-- final document to the trip owner as a PRIVATE gallery (every former member keeps a private local copy of the marker; the owner is the custodian by decision).
-- Photos of markers that were already removed from the trip are queued for deletion. Nothing is reversed: no ledger row is written here.
create function public.marker_trip_deleting()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  loc public.marker_photo_locations%rowtype;
  p record;
  survives boolean;
begin
  for loc in select * from public.marker_photo_locations where trip_id = old.id and scope = 'shared' order by id for update loop
    survives := loc.state = 'active' and exists (select 1 from jsonb_array_elements(coalesce(old.doc->'items', '[]'::jsonb)) e where e->>'id' = loc.marker_id and e->>'type' is distinct from 'residence');
    update public.marker_checkin_entitlements set frozen = true, updated_at = now() where location_id = loc.id;
    update public.marker_photo_locations
       set scope = 'private', trip_id = null, owner_user_id = old.owner, frozen = true,
           state = case when survives then 'active' else 'orphaned' end, orphaned_at = case when survives then null else coalesce(orphaned_at, now()) end
     where id = loc.id;
    if not survives then
      for p in select id from public.marker_photos where location_id = loc.id and status in ('staged', 'active') loop perform public.mp_queue_removal(p.id, 'trip deleted, marker gone', null); end loop;
    end if;
    perform public.mp_audit(null, case when survives then 'trip.deleted.retained' else 'trip.deleted.purged' end, loc.id, null, jsonb_build_object('custodian_is_owner', true));
  end loop;
  return old;
end;
$$;
create trigger marker_trip_deleting before delete on public.shared_trips for each row execute function public.marker_trip_deleting();
revoke all on function public.marker_trip_deleting() from public, anon, authenticated;
