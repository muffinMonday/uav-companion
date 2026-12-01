-- Marker Photo Journal, Phase 3: shared check-ins and the reversible XP engine. ADDITIVE; still behind marker_photos_enabled.
--
--   XP source 'marker' (ledger check + award_xp, body otherwise exactly 20261127130000). Amounts are settings (30 main / 10 Side Quest / 10 per rewarded photo), never client constants.
--   Check-in (marker_checkin): a currently joined member, the marker in the authoritative document, the existing 300 m / 150 m rule plus a fix no older than 60 s. One permanent row per member
--     and marker; no coordinates are stored. At least 2 joined members at check-in time make it XP-ELIGIBLE (an entitlement); a check-in recorded with fewer is kept but never earns.
--   Entitlement (marker_checkin_entitlements): award_amount (snapshot of the marker's kind at check-in), credited (net XP now credited, 0..award_amount), active, generation, frozen.
--     The state machine runs in mp_sync_location under the location lock after every photo or check-in change:
--       a photo exists  -> every inactive, eligible, currently joined entitlement is ACTIVATED: credit (award_amount - credited)
--       no photo exists -> every active entitlement is DEACTIVATED: reverse `credited`, then credited -= the APPLIED (possibly clamped) amount
--     so a clamp at zero is compensated exactly on restoration and cycles cannot inflate. Ledger refs: pc:<location>:<user>:a<n> (award / restore) and :r<n> (reversal), generation n
--     increments on each transition; the ledger key (user, source, ref) makes a repeat impossible, and an unexpected duplicate raises (rolling back) instead of being ignored.
--     When the person's total is 0 a reversal writes no row (amount 0 is illegal) but the state still moves. Trip deletion freezes entitlements (Phase 1 trigger); frozen rows never move.
--   Upload XP (mp_photo_attached): +10 to the uploader for each of the first 5 lifetime attachments to a shared marker (marker_photo_reward_slots, never released); ref pu:<location>:<slot>.
--   Lock order: shared_trips row -> location row -> user_xp row (award_xp). A member rejoining re-syncs their still-inactive entitlements (trigger on trip_members).
-- People: marker_checkin, marker_checkin_status, marker_checkin_counts, my_xp_history (marker rows get context.kind and names). Admin: admin_verify_marker_xp (should be 0).
-- Errors: feature_disabled, not_found, marker_not_found, marker_not_eligible, marker_in_other_trip, invalid_fix, inaccurate, stale_fix, too_far.

alter table public.xp_ledger drop constraint xp_ledger_source_check;
alter table public.xp_ledger add constraint xp_ledger_source_check check (source in ('sim', 'attendance', 'admin', 'hosting', 'community_area', 'marker'));

create or replace function public.award_xp(p_user uuid, p_amount integer, p_source text, p_ref text, p_reason text default null, p_actor uuid default null, p_meta jsonb default '{}'::jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  cur integer;
  eff integer;
  new_id bigint;
begin
  if p_user is null or p_amount is null or p_ref is null or char_length(p_ref) not between 1 and 100 then raise exception 'invalid award'; end if;
  if p_source is null or p_source not in ('sim', 'attendance', 'admin', 'hosting', 'community_area', 'marker') then raise exception 'invalid award source'; end if;
  if abs(p_amount) > 100000 then raise exception 'amount too large'; end if;
  if p_amount <= 0 and not (p_source = 'admin'
                            or (p_source = 'attendance' and p_ref like 'session:%:rev')
                            or (p_source = 'hosting' and p_ref like 'session:%:adj:%')
                            or (p_source = 'marker' and p_ref like 'pc:%:r%')) then
    raise exception 'only an administrator adjustment can lower XP';
  end if;
  if p_amount = 0 then raise exception 'invalid award'; end if;
  insert into public.user_xp (user_id, total, peak_tier) values (p_user, 0, 1) on conflict (user_id) do nothing;
  select total into cur from public.user_xp where user_id = p_user for update;
  eff := greatest(p_amount, -cur);
  insert into public.xp_ledger (user_id, amount, source, ref, reason, actor, meta)
    values (p_user, eff, p_source, p_ref, p_reason, p_actor,
            coalesce(p_meta, '{}'::jsonb) || case when eff <> p_amount then jsonb_build_object('requested', p_amount) else '{}'::jsonb end)
    on conflict (user_id, source, ref) do nothing
    returning id into new_id;
  if new_id is null then return null; end if;
  perform public.evaluate_achievements(p_user);
  return eff;
end;
$$;
revoke all on function public.award_xp(uuid, integer, text, text, text, uuid, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------- the XP primitive of this feature
-- Applies one marker XP movement for a person and returns the amount APPLIED (negative for a reversal, 0 when a reversal had nothing to take because the total is 0).
-- A ledger key that already exists is a bug, not a repeat: it raises so the whole transaction (state change included) rolls back.
create function public.mp_xp(p_user uuid, p_amount integer, p_ref text, p_meta jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare cur integer; r integer;
begin
  if p_amount is null or p_amount = 0 then return 0; end if;
  insert into public.user_xp (user_id, total, peak_tier) values (p_user, 0, 1) on conflict (user_id) do nothing;
  select total into cur from public.user_xp where user_id = p_user for update;
  if p_amount < 0 and cur = 0 then return 0; end if;
  r := public.award_xp(p_user, p_amount, 'marker', p_ref, null, null, p_meta);
  if r is null then raise exception 'marker xp reference already used' using errcode = 'P0001'; end if;
  return r;
end;
$$;

create function public.mp_distance_m(p_lat1 double precision, p_lon1 double precision, p_lat2 double precision, p_lon2 double precision)
returns double precision language sql immutable set search_path = '' as $$
  select 2 * 6371000 * asin(least(1, sqrt(power(sin(radians(p_lat2 - p_lat1) / 2), 2) + cos(radians(p_lat1)) * cos(radians(p_lat2)) * power(sin(radians(p_lon2 - p_lon1) / 2), 2))));
$$;

-- ---------------------------------------------------------------- the state machine
-- Brings every entitlement of a location in line with whether the marker has an active photo. The caller holds the location lock (and the trip lock). Returns { activated, deactivated }.
create function public.mp_sync_location(p_loc uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  loc public.marker_photo_locations%rowtype;
  e public.marker_checkin_entitlements%rowtype;
  has_photo boolean;
  amt integer;
  applied integer;
  act integer := 0;
  deact integer := 0;
  meta jsonb;
  trip_name text;
  marker_name text;
begin
  select * into loc from public.marker_photo_locations where id = p_loc;
  if not found or loc.scope <> 'shared' or loc.frozen then return jsonb_build_object('activated', 0, 'deactivated', 0); end if;
  has_photo := loc.state = 'active' and exists (select 1 from public.marker_photos where location_id = p_loc and status = 'active');
  select t.name, (select e2->>'name' from jsonb_array_elements(coalesce(t.doc->'items', '[]'::jsonb)) e2 where e2->>'id' = loc.marker_id limit 1)
    into trip_name, marker_name from public.shared_trips t where t.id = loc.trip_id;
  for e in select * from public.marker_checkin_entitlements where location_id = p_loc and not frozen order by user_id for update loop
    if has_photo and not e.active then
      if public.mp_is_joined(loc.trip_id, e.user_id) then
        amt := e.award_amount - e.credited;
        meta := jsonb_build_object('kind', case when e.generation = 0 then 'checkin' else 'checkin_restore' end, 'marker', left(coalesce(marker_name, ''), 80), 'trip', left(coalesce(trip_name, ''), 80));
        applied := case when amt > 0 then public.mp_xp(e.user_id, amt, 'pc:' || p_loc::text || ':' || e.user_id::text || ':a' || (e.generation + 1)::text, meta) else 0 end;
        update public.marker_checkin_entitlements set active = true, credited = credited + applied, generation = generation + 1, updated_at = now() where location_id = p_loc and user_id = e.user_id;
        act := act + 1;
      end if;
    elsif not has_photo and e.active then
      amt := e.credited;
      meta := jsonb_build_object('kind', 'checkin_reversal', 'marker', left(coalesce(marker_name, ''), 80), 'trip', left(coalesce(trip_name, ''), 80));
      applied := case when amt > 0 then public.mp_xp(e.user_id, -amt, 'pc:' || p_loc::text || ':' || e.user_id::text || ':r' || (e.generation + 1)::text, meta) else 0 end; -- <= 0
      update public.marker_checkin_entitlements set active = false, credited = credited + applied, generation = generation + 1, updated_at = now() where location_id = p_loc and user_id = e.user_id;
      deact := deact + 1;
    end if;
  end loop;
  return jsonb_build_object('activated', act, 'deactivated', deact);
end;
$$;

-- Hooks called by the photo pipeline (replacing the Phase 2 no-ops). The caller holds the trip and location locks.
create or replace function public.mp_photo_attached(p_loc uuid, p_photo uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  loc public.marker_photo_locations%rowtype;
  ph public.marker_photos%rowtype;
  used integer;
  slot integer;
  applied integer := 0;
  rewarded boolean := false;
  sync jsonb;
  marker_name text;
begin
  select * into loc from public.marker_photo_locations where id = p_loc;
  select * into ph from public.marker_photos where id = p_photo;
  if loc.scope <> 'shared' or loc.frozen then return jsonb_build_object('xp', 0); end if;
  select count(*)::integer into used from public.marker_photo_reward_slots where location_id = p_loc;
  if used < public.mp_setting('marker_photo_reward_slots', 5) and ph.uploader_user_id is not null and public.mp_is_joined(loc.trip_id, ph.uploader_user_id) then
    slot := used + 1;
    select e2->>'name' into marker_name from public.shared_trips t, jsonb_array_elements(coalesce(t.doc->'items', '[]'::jsonb)) e2 where t.id = loc.trip_id and e2->>'id' = loc.marker_id limit 1;
    applied := public.mp_xp(ph.uploader_user_id, public.mp_setting('marker_photo_upload_xp', 10)::integer, 'pu:' || p_loc::text || ':' || slot::text,
                            jsonb_build_object('kind', 'photo_upload', 'marker', left(coalesce(marker_name, ''), 80), 'trip', left(coalesce((select name from public.shared_trips where id = loc.trip_id), ''), 80), 'slot', slot));
    insert into public.marker_photo_reward_slots (location_id, slot_no, photo_id, uploader_user_id, xp_applied) values (p_loc, slot, p_photo, ph.uploader_user_id, applied);
    rewarded := true;
  end if;
  sync := public.mp_sync_location(p_loc);
  return jsonb_build_object('xp', applied, 'rewarded', rewarded, 'slot', slot, 'checkins_activated', (sync->>'activated')::integer);
end;
$$;

create or replace function public.mp_photo_detached(p_loc uuid, p_photo uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare sync jsonb;
begin
  sync := public.mp_sync_location(p_loc);
  return jsonb_build_object('checkins_reversed', (sync->>'deactivated')::integer);
end;
$$;

-- A member who rejoins (invitation accepted again) gets their still-inactive eligible entitlements re-synced. Takes the trip lock first (same level as the update that follows in
-- respond_trip_invite), then location locks, so the lock order trip -> location is kept.
create function public.marker_member_joined()
returns trigger language plpgsql security definer set search_path = '' as $$
declare l record;
begin
  if new.status <> 'joined' then return new; end if;
  if not exists (select 1 from public.marker_checkin_entitlements e join public.marker_photo_locations ml on ml.id = e.location_id
                  where e.user_id = new.user_id and ml.trip_id = new.trip_id and ml.scope = 'shared' and not e.active and not e.frozen) then return new; end if;
  perform 1 from public.shared_trips where id = new.trip_id for no key update;
  for l in select ml.id from public.marker_photo_locations ml where ml.trip_id = new.trip_id and ml.scope = 'shared' and ml.state = 'active'
             and exists (select 1 from public.marker_checkin_entitlements e where e.location_id = ml.id and e.user_id = new.user_id and not e.active and not e.frozen) order by ml.id loop
    perform 1 from public.marker_photo_locations where id = l.id for update;
    perform public.mp_sync_location(l.id);
  end loop;
  return new;
end;
$$;
create trigger marker_member_joined after insert or update of status on public.trip_members for each row execute function public.marker_member_joined();

-- ---------------------------------------------------------------- people: check in, read the roster
create function public.marker_checkin(p_trip uuid, p_marker text, p_lat double precision, p_lon double precision, p_accuracy double precision, p_fix_age_seconds integer default 0)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  loc public.marker_photo_locations%rowtype;
  item jsonb;
  mlat double precision;
  mlon double precision;
  dist double precision;
  kind text;
  party integer;
  eligible boolean;
  amt integer;
  ex public.marker_party_checkins%rowtype;
  ent public.marker_checkin_entitlements%rowtype;
  now_ts timestamptz;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  perform public.mp_require_enabled();
  if p_trip is null or p_marker is null or p_lat is null or p_lon is null or p_accuracy is null
     or p_lat not between -90 and 90 or p_lon not between -180 and 180 or p_accuracy < 0 or p_accuracy > 100000 or coalesce(p_fix_age_seconds, 0) < 0 then
    raise exception 'invalid_fix' using errcode = '22023';
  end if;
  perform 1 from public.shared_trips where id = p_trip for share;
  if not found or not public.mp_is_joined(p_trip, uid) then raise exception 'not_found' using errcode = 'P0002'; end if;
  loc := public.mp_shared_location(p_trip, p_marker, true);
  select * into ex from public.marker_party_checkins where location_id = loc.id and user_id = uid;
  if found then
    select * into ent from public.marker_checkin_entitlements where location_id = loc.id and user_id = uid;
    return jsonb_build_object('status', 'already_checked_in', 'checked_in_at', ex.checked_in_at, 'eligible', ex.eligible, 'xp', coalesce(ent.credited, 0), 'active', coalesce(ent.active, false));
  end if;
  if p_accuracy > public.mp_setting('marker_checkin_max_accuracy_m', 150) then raise exception 'inaccurate' using errcode = 'P0001'; end if;
  if coalesce(p_fix_age_seconds, 0) > public.mp_setting('marker_checkin_max_fix_age_s', 60) then raise exception 'stale_fix' using errcode = 'P0001'; end if;
  item := public.mp_doc_marker(p_trip, p_marker);
  begin
    mlat := (item->>'lat')::double precision; mlon := (item->>'lon')::double precision;
  exception when others then raise exception 'marker_not_eligible' using errcode = 'P0001';
  end;
  if mlat is null or mlon is null then raise exception 'marker_not_eligible' using errcode = 'P0001'; end if;
  dist := public.mp_distance_m(p_lat, p_lon, mlat, mlon);
  if dist > public.mp_setting('marker_checkin_radius_m', 300) then raise exception 'too_far' using errcode = 'P0001'; end if;
  kind := public.mp_marker_kind(item);
  party := public.mp_party_size(p_trip);
  eligible := party >= public.mp_setting('marker_checkin_min_party', 2);
  amt := case when kind = 'main' then public.mp_setting('marker_checkin_main_xp', 30) else public.mp_setting('marker_checkin_side_xp', 10) end;
  insert into public.marker_party_checkins (location_id, user_id, kind, party_size, eligible, distance_m, accuracy_m)
    values (loc.id, uid, kind, party, eligible, round(dist)::integer, round(p_accuracy)::integer) returning checked_in_at into now_ts;
  if eligible and amt > 0 then
    insert into public.marker_checkin_entitlements (location_id, user_id, award_amount) values (loc.id, uid, amt);
    perform public.mp_sync_location(loc.id);
  end if;
  select * into ent from public.marker_checkin_entitlements where location_id = loc.id and user_id = uid;
  return jsonb_build_object('status', 'checked_in', 'checked_in_at', now_ts, 'eligible', eligible, 'kind', kind, 'party_size', party,
                            'award', case when eligible then amt else 0 end, 'xp', coalesce(ent.credited, 0), 'active', coalesce(ent.active, false),
                            'needs_photo', eligible and not coalesce(ent.active, false));
end;
$$;

-- What the marker window shows: the caller's own check-in, who else in the CURRENT party checked in and when (no positions), the rules in force. A removed member's rows are not shown.
create function public.marker_checkin_status(p_trip uuid, p_marker text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  item jsonb;
  loc public.marker_photo_locations%rowtype;
  mine public.marker_party_checkins%rowtype;
  ent public.marker_checkin_entitlements%rowtype;
  roster jsonb := '[]'::jsonb;
  n_photos integer := 0;
  kind text;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  perform public.mp_require_enabled();
  if p_trip is null or not public.mp_is_joined(p_trip, uid) then raise exception 'not_found' using errcode = 'P0002'; end if;
  item := public.mp_doc_marker(p_trip, p_marker);
  if item is null then raise exception 'marker_not_found' using errcode = 'P0002'; end if;
  if item->>'type' = 'residence' then raise exception 'marker_not_eligible' using errcode = 'P0001'; end if;
  kind := public.mp_marker_kind(item);
  select * into loc from public.marker_photo_locations where scope = 'shared' and marker_id = p_marker and trip_id = p_trip and state = 'active';
  if found then
    select * into mine from public.marker_party_checkins where location_id = loc.id and user_id = uid;
    select * into ent from public.marker_checkin_entitlements where location_id = loc.id and user_id = uid;
    select count(*)::integer into n_photos from public.marker_photos where location_id = loc.id and status = 'active';
    select coalesce(jsonb_agg(jsonb_build_object('name', coalesce(pr.display_name, 'Member'), 'mine', c.user_id = uid, 'checked_in_at', c.checked_in_at) order by c.checked_in_at, c.id), '[]'::jsonb)
      into roster from public.marker_party_checkins c
      join public.trip_members tm on tm.trip_id = p_trip and tm.user_id = c.user_id and tm.status = 'joined'
      left join public.profiles pr on pr.user_id = c.user_id where c.location_id = loc.id;
  end if;
  return jsonb_build_object(
    'kind', kind, 'party_size', public.mp_party_size(p_trip), 'min_party', public.mp_setting('marker_checkin_min_party', 2)::integer,
    'award', case when kind = 'main' then public.mp_setting('marker_checkin_main_xp', 30) else public.mp_setting('marker_checkin_side_xp', 10) end::integer,
    'photos', n_photos,
    'mine', case when mine.id is null then null else jsonb_build_object('checked_in_at', mine.checked_in_at, 'eligible', mine.eligible, 'active', coalesce(ent.active, false),
                                                                         'xp', coalesce(ent.credited, 0), 'award', coalesce(ent.award_amount, 0)) end,
    'roster', roster);
end;
$$;

-- Per marker of a trip: how many current members checked in and whether the caller did, for list headers (one call, no positions).
create function public.marker_checkin_counts(p_trip uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); out jsonb;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  perform public.mp_require_enabled();
  if p_trip is null or not public.mp_is_joined(p_trip, uid) then raise exception 'not_found' using errcode = 'P0002'; end if;
  select coalesce(jsonb_object_agg(marker_id, jsonb_build_object('n', n, 'mine', mine)), '{}'::jsonb) into out from (
    select l.marker_id, count(*)::integer n, bool_or(c.user_id = uid) mine
      from public.marker_photo_locations l join public.marker_party_checkins c on c.location_id = l.id
      join public.trip_members tm on tm.trip_id = p_trip and tm.user_id = c.user_id and tm.status = 'joined'
     where l.scope = 'shared' and l.trip_id = p_trip and l.state = 'active' group by l.marker_id) x;
  return out;
end;
$$;

-- Administrators: how many entitlements disagree with the ledger (credited vs the sum of that entitlement's marker rows). Should always be 0; also checks the 0..award bound.
create function public.admin_verify_marker_xp()
returns integer language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if not public.has_role(uid, 'admin') then raise exception 'not allowed' using errcode = '42501'; end if;
  return (select count(*)::integer from public.marker_checkin_entitlements e
           where e.credited <> coalesce((select sum(l.amount) from public.xp_ledger l where l.user_id = e.user_id and l.source = 'marker'
                                          and l.ref like 'pc:' || e.location_id::text || ':' || e.user_id::text || ':%'), 0));
end;
$$;

-- ---------------------------------------------------------------- history context (my_xp_history: the previous body, plus marker rows: names = [marker, trip], context.kind)
create or replace function public.my_xp_history(p_before bigint default null, p_limit integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  n integer := least(greatest(coalesce(p_limit, 30), 1), 100);
  items jsonb;
  last_id bigint;
  got integer;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'amount', q.amount, 'source', q.source, 'reason', q.reason, 'created_at', q.created_at,
                                               'context', jsonb_build_object('names', q.names) || case when q.kind is not null then jsonb_build_object('kind', q.kind) else '{}'::jsonb end) order by q.id desc), '[]'::jsonb),
         min(q.id), count(*)::integer
    into items, last_id, got
    from (select l.id, l.amount, l.source, case when l.source = 'admin' then l.reason else null end as reason, l.created_at,
                 case when l.source = 'marker' then l.meta ->> 'kind' else null end as kind,
                 case
                   when l.source in ('attendance', 'hosting') and l.ref ~ '^session:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' then
                     coalesce((select jsonb_build_array(s.title) from public.flight_sessions s
                                where s.id = substr(l.ref, 9, 36)::uuid and (s.created_by = uid or s.publication = 'published')), '[]'::jsonb)
                   when l.source = 'community_area' and l.ref ~ '^area-revision:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
                     coalesce((select jsonb_build_array(v.name) from public.community_area_revisions v
                                where v.id = substr(l.ref, 15)::uuid and v.contributor_id = uid), '[]'::jsonb)
                   when l.source = 'marker' then
                     (select coalesce(jsonb_agg(x order by o), '[]'::jsonb) from (values (1, l.meta ->> 'marker'), (2, l.meta ->> 'trip')) v(o, x) where x is not null and x <> '')
                   when l.source = 'sim' and jsonb_typeof(l.meta -> 'apps') = 'array' then
                     coalesce((select jsonb_agg(a.name order by lower(a.name), a.app_id) from public.steam_apps a
                                where a.app_id in (select (x #>> '{}')::bigint from jsonb_array_elements(l.meta -> 'apps') x where jsonb_typeof(x) = 'number')), '[]'::jsonb)
                   else '[]'::jsonb
                 end as names
            from public.xp_ledger l
           where l.user_id = uid and (p_before is null or l.id < p_before)
           order by l.id desc limit n) q;
  return jsonb_build_object('items', items, 'next', case when got = n and exists (select 1 from public.xp_ledger where user_id = uid and id < last_id) then last_id else null end);
end;
$$;

-- ---------------------------------------------------------------- list_marker_photos also says how many check-ins and photos matter for the rules text: unchanged. Privileges:
revoke all on function public.mp_xp(uuid, integer, text, jsonb) from public, anon, authenticated;
revoke all on function public.mp_distance_m(double precision, double precision, double precision, double precision) from public, anon, authenticated;
revoke all on function public.mp_sync_location(uuid) from public, anon, authenticated;
revoke all on function public.mp_photo_attached(uuid, uuid) from public, anon, authenticated;
revoke all on function public.mp_photo_detached(uuid, uuid) from public, anon, authenticated;
revoke all on function public.marker_member_joined() from public, anon, authenticated;
revoke all on function public.marker_checkin(uuid, text, double precision, double precision, double precision, integer) from public, anon;
revoke all on function public.marker_checkin_status(uuid, text) from public, anon;
revoke all on function public.marker_checkin_counts(uuid) from public, anon;
revoke all on function public.admin_verify_marker_xp() from public, anon;
revoke all on function public.my_xp_history(bigint, integer) from public, anon;
grant execute on function public.marker_checkin(uuid, text, double precision, double precision, double precision, integer) to authenticated;
grant execute on function public.marker_checkin_status(uuid, text) to authenticated;
grant execute on function public.marker_checkin_counts(uuid) to authenticated;
grant execute on function public.admin_verify_marker_xp() to authenticated;
grant execute on function public.my_xp_history(bigint, integer) to authenticated;
