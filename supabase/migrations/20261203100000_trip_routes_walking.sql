-- Walking routes beside driving routes in the shared-trip route cache.
-- A leg whose driving route definitively failed may get a foot-walking route (route-leg edge function). It is stored under its own leg_key, which already carries the
-- profile as its first part ('foot-walking|v1|...'), so it can never be mistaken for the driving route of the same leg and every existing driving row is untouched.
-- Two things in the first migration would have blocked or damaged that, and are the only changes here:
--   1. trip_routes.profile was checked to be exactly 'driving-car': a walking row would be refused.
--   2. route_store() removed every other row of the same two markers ("an end point moved"), whatever its profile: storing a walking route would have deleted the
--      driving one (and the reverse). The clean-up is now limited to the same profile. A moved end point still removes its stale rows of BOTH profiles, because the
--      prune trigger on shared_trips (unchanged) drops every row whose marker or coordinates no longer match the saved document.
-- get_trip_routes() also returns each row's profile (the key already says it; the app checks the key, never this field alone). route_begin() is unchanged: a walking key
-- is looked up and counted like any other, one provider call per route_begin call.

alter table public.trip_routes drop constraint trip_routes_profile_check;
alter table public.trip_routes add constraint trip_routes_profile_check check (profile in ('driving-car', 'foot-walking'));
-- a row's key and profile must agree (defence in depth: the key is what the app trusts)
alter table public.trip_routes add constraint trip_routes_key_profile check (leg_key like profile || '|%');

create or replace function public.get_trip_routes(p_trip uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if not public.route_is_member(uid, p_trip) then raise exception 'trip not found'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('key', r.leg_key, 'profile', r.profile, 'from', r.from_marker, 'to', r.to_marker, 'geometry', r.geometry, 'points', r.points,
                                        'distance_m', r.distance_m, 'duration_s', r.duration_s) order by r.leg_key)
      from (select * from public.trip_routes where trip_id = p_trip order by updated_at desc, leg_key limit 600) r
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.get_trip_routes(uuid) from public, anon;
grant execute on function public.get_trip_routes(uuid) to authenticated;

create or replace function public.route_store(
  p_user uuid, p_trip uuid, p_key text,
  p_from_id text, p_from_lat double precision, p_from_lon double precision,
  p_to_id text, p_to_lat double precision, p_to_lon double precision,
  p_profile text, p_schema integer, p_geometry text, p_points integer, p_distance double precision, p_duration double precision
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if p_trip is null or not public.route_is_member(p_user, p_trip) then raise exception 'trip not found'; end if;
  if not public.route_marker_ok(p_trip, p_from_id, p_from_lat, p_from_lon) or not public.route_marker_ok(p_trip, p_to_id, p_to_lat, p_to_lon) then
    raise exception 'those points are not in this trip';
  end if;
  insert into public.trip_routes (trip_id, leg_key, from_marker, to_marker, from_lat, from_lon, to_lat, to_lon, profile, schema_version, geometry, points, distance_m, duration_s)
  values (p_trip, p_key, p_from_id, p_to_id, p_from_lat, p_from_lon, p_to_lat, p_to_lon, p_profile, p_schema, p_geometry, p_points, p_distance, p_duration)
  on conflict (trip_id, leg_key) do update
    set geometry = excluded.geometry, points = excluded.points, distance_m = excluded.distance_m, duration_s = excluded.duration_s, updated_at = now();
  -- older keys of the same two markers AND the same profile (an end point moved) are replaced; the other profile's route is its own cache entry
  delete from public.trip_routes where trip_id = p_trip and from_marker = p_from_id and to_marker = p_to_id and profile = p_profile and leg_key <> p_key;
  delete from public.trip_routes where trip_id = p_trip and leg_key in (
    select leg_key from public.trip_routes where trip_id = p_trip order by updated_at desc, leg_key offset 600);
  return jsonb_build_object('status', 'stored');
end;
$$;
revoke all on function public.route_store(uuid, uuid, text, text, double precision, double precision, text, double precision, double precision, text, integer, text, integer, double precision, double precision) from public, anon, authenticated;
