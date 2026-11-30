-- XP history context (UX polish): say WHERE an XP row came from, resolving references that already exist instead of copying names into new columns.
--
-- 1. my_xp_history now returns, for each row, `context`: { "names": [text, ...] } (possibly empty). Same rows, same order, same paging, same own-rows-only rule; amounts are untouched.
--    attendance / hosting: the session title, taken from the session the ledger ref points at ('session:<id>', also ':rev' and ':adj:n'). The title is returned only when the caller hosts that
--      session or it is still published, so a session a moderator took down is not named to someone who only attended it.
--    community_area: the name of the caller's own submitted revision ('area-revision:<id>', contributor = caller).
--    sim: the simulators recorded on the row (meta.apps, a list of Steam app ids), resolved through steam_apps. Rows written before this migration have no meta.apps and return no names:
--      the screen then shows a generic description. Nothing is guessed.
-- 2. apply_steam_playtime is redefined with ONE change: each ledger row it writes also stores meta = {"apps": [app ids that had new playtime in that sync]}. Minutes, hours, amounts, refs,
--    locking, audit and the achievement check are copied unchanged from 20261116120000_audit_events.sql. An hour can complete from minutes carried over from an earlier sync, so the
--    apps name where the playtime was synced from at that moment, not an exact split of the hour.
-- 3. my_steam_apps(): the caller's own recorded minutes per approved simulator (from steam_app_state: what Steam reported at the last sync, including hours played before linking).
--    Minutes are 0 for a simulator never synced; unlinking keeps the stored totals, so the app shows the breakdown only while linked. Never returns the Steam id.

create or replace function public.apply_steam_playtime(p_user uuid, p_totals jsonb, p_status text default 'ok')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.steam_links%rowtype;
  r record;
  prev integer;
  added bigint := 0;
  newmin bigint;
  target integer;
  gain bigint;
  app_ids bigint[] := '{}';
  xp integer := round(public.setting_num('sim_xp_per_hour'))::integer;
begin
  if p_status is null or p_status not in ('ok', 'private', 'error') then raise exception 'invalid status'; end if;
  select * into l from public.steam_links where user_id = p_user for update;
  if not found or l.steam_id is null then return jsonb_build_object('status', 'not_linked'); end if;
  if p_status <> 'ok' then
    update public.steam_links set last_status = p_status, last_attempt_at = now(), updated_at = now() where user_id = p_user;
    if l.last_status is distinct from p_status then perform public.audit_log('steam.status', null, p_user, null, jsonb_build_object('status', p_status)); end if;
    return jsonb_build_object('status', p_status);
  end if;
  for r in select * from public.steam_totals_clean(p_totals) loop
    select last_total_minutes into prev from public.steam_app_state where user_id = p_user and app_id = r.app_id;
    gain := case when found then greatest(r.minutes - prev, 0) else r.minutes end;
    added := added + gain;
    if gain > 0 then app_ids := app_ids || r.app_id; end if;
    insert into public.steam_app_state (user_id, app_id, last_total_minutes) values (p_user, r.app_id, r.minutes)
      on conflict (user_id, app_id) do update set last_total_minutes = excluded.last_total_minutes;
    insert into public.steam_credited (steam_id, app_id, minutes) values (l.steam_id, r.app_id, r.minutes)
      on conflict (steam_id, app_id) do update set minutes = greatest(public.steam_credited.minutes, excluded.minutes);
  end loop;
  newmin := l.sim_minutes + added;
  if newmin > 2000000000 then raise exception 'invalid playtime'; end if;
  target := least(newmin / 60, l.hours_awarded + 500)::integer;
  if target > l.hours_awarded then
    if xp is null or xp <= 0 then raise exception 'invalid award'; end if;
    insert into public.user_xp (user_id, total, peak_tier) values (p_user, 0, 1) on conflict (user_id) do nothing;
    perform 1 from public.user_xp where user_id = p_user for update;
    insert into public.xp_ledger (user_id, amount, source, ref, meta)
      select p_user, xp, 'sim', 'hour:' || g::text, jsonb_build_object('apps', to_jsonb(app_ids)) from generate_series(l.hours_awarded + 1, target) g
      on conflict (user_id, source, ref) do nothing;
    perform public.evaluate_achievements(p_user);
  end if;
  update public.steam_links set sim_minutes = newmin, hours_awarded = greatest(l.hours_awarded, target), last_synced_at = now(), last_attempt_at = now(), last_status = 'ok', updated_at = now() where user_id = p_user;
  return jsonb_build_object('status', 'ok', 'credited_minutes', added, 'hours_added', greatest(target - l.hours_awarded, 0), 'hours', greatest(l.hours_awarded, target));
end;
$$;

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
                                               'context', jsonb_build_object('names', q.names)) order by q.id desc), '[]'::jsonb),
         min(q.id), count(*)::integer
    into items, last_id, got
    from (select l.id, l.amount, l.source, case when l.source = 'admin' then l.reason else null end as reason, l.created_at,
                 case
                   when l.source in ('attendance', 'hosting') and l.ref ~ '^session:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' then
                     coalesce((select jsonb_build_array(s.title) from public.flight_sessions s
                                where s.id = substr(l.ref, 9, 36)::uuid and (s.created_by = uid or s.publication = 'published')), '[]'::jsonb)
                   when l.source = 'community_area' and l.ref ~ '^area-revision:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
                     coalesce((select jsonb_build_array(v.name) from public.community_area_revisions v
                                where v.id = substr(l.ref, 15)::uuid and v.contributor_id = uid), '[]'::jsonb)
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

create function public.my_steam_apps()
returns table (app_id bigint, name text, minutes integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  return query
    select a.app_id, a.name, coalesce(s.last_total_minutes, 0)
      from public.steam_apps a
      left join public.steam_app_state s on s.user_id = uid and s.app_id = a.app_id
     where a.active
     order by coalesce(s.last_total_minutes, 0) desc, lower(a.name), a.app_id;
end;
$$;

revoke all on function public.apply_steam_playtime(uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.my_xp_history(bigint, integer) from public, anon;
grant execute on function public.my_xp_history(bigint, integer) to authenticated;
revoke all on function public.my_steam_apps() from public, anon;
grant execute on function public.my_steam_apps() to authenticated;
