-- My sessions, one category at a time, a page at a time (keyset). Additive: list_sessions() is unchanged and still feeds the summary, the arrival sampler and the map explorer.
-- A category is a read-only classification of rows the caller already may see; nothing here closes a session or changes attendance or XP.
--   upcoming  status scheduled and ends_at > now()     (soonest first)
--   awaiting  status scheduled and ends_at <= now()    (newest first): past its end time but still active, "Awaiting closure"
--   closed    status closed                            (newest first)
--   cancelled status cancelled                         (newest first)
-- "Mine" = the caller hosts it, has an RSVP, or has attendance on it: the same people list_sessions gives a signed-in user for their own sessions.
-- The 90-day window of list_sessions (starts_at > now() - 90 days) applies to awaiting, closed and cancelled, as it did before; upcoming has none.
-- p_after_at / p_after_id: the last row of the previous page (starts_at, id). category_total counts the whole category, not the page.
create function public.list_my_sessions_page(p_category text, p_limit integer default 15, p_after_at timestamptz default null, p_after_id uuid default null)
returns table (id uuid, title text, description text, location text, latitude double precision, longitude double precision, starts_at timestamptz, ends_at timestamptz, timezone text,
               status text, visibility text, capacity integer, rsvp_count integer, i_rsvped boolean, my_attended boolean, can_manage boolean, can_verify boolean, is_host boolean,
               host_name text, host_avatar text, series_id uuid, series_ordinal integer, series_count integer, invited boolean, xp_reward integer, category_total bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare uid uuid := (select auth.uid()); lim integer := least(greatest(coalesce(p_limit, 15), 1), 50); asc_ boolean := p_category = 'upcoming';
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if p_category is null or p_category not in ('upcoming', 'awaiting', 'closed', 'cancelled') then raise exception 'invalid category' using errcode = '22023'; end if;
  return query
    select b.id, b.title, b.description, b.location, b.latitude, b.longitude, b.starts_at, b.ends_at, b.timezone, b.status, b.visibility, b.capacity,
           (select count(*)::integer from public.session_rsvps r where r.session_id = b.id),
           exists (select 1 from public.session_rsvps r where r.session_id = b.id and r.user_id = uid),
           exists (select 1 from public.session_attendance a where a.session_id = b.id and a.user_id = uid and a.revoked_at is null),
           public.can_manage_session(uid, b.id), public.can_verify_session(uid, b.id), b.created_by = uid,
           coalesce(h.display_name, 'Someone'), h.avatar, b.series_id, b.series_ordinal, sr.occurrences, public.session_invited(uid, b.id), public.session_xp_reward(b.id), b.n
      from (select s.*, count(*) over () as n
              from public.flight_sessions s
             where (s.created_by = uid
                    or exists (select 1 from public.session_rsvps r where r.session_id = s.id and r.user_id = uid)
                    or exists (select 1 from public.session_attendance a where a.session_id = s.id and a.user_id = uid and a.revoked_at is null))
               and case p_category
                     when 'upcoming' then s.status = 'scheduled' and s.ends_at > now()
                     when 'awaiting' then s.status = 'scheduled' and s.ends_at <= now() and s.starts_at > now() - interval '90 days'
                     when 'closed' then s.status = 'closed' and s.starts_at > now() - interval '90 days'
                     else s.status = 'cancelled' and s.starts_at > now() - interval '90 days'
                   end) b
      left join public.profiles h on h.user_id = b.created_by
      left join public.flight_session_series sr on sr.id = b.series_id
     where p_after_at is null
        or (asc_ and (b.starts_at, b.id) > (p_after_at, coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid)))
        or (not asc_ and (b.starts_at, b.id) < (p_after_at, coalesce(p_after_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
     order by case when asc_ then b.starts_at end asc, case when not asc_ then b.starts_at end desc, case when asc_ then b.id end asc, case when not asc_ then b.id end desc
     limit lim;
end;
$$;

revoke all on function public.list_my_sessions_page(text, integer, timestamptz, uuid) from public, anon;
grant execute on function public.list_my_sessions_page(text, integer, timestamptz, uuid) to authenticated;
