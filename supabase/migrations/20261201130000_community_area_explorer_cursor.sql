-- Community Flying Areas, Explorer: cursor paging for the Flying areas tab (15 per page, Previous/Next). Additive: explore_public_areas (offset paging) is left as it is.
--
--   explore_filter_parts(p_filter): the filter validation of explore_public_areas, as one internal helper (query pattern, centre, radius; same errors). Not callable by API roles.
--   explore_public_areas_page(p_filter, p_limit, p_cursor, p_snapshot): callable by anon and authenticated, read-only. Same eligibility as explore_public_areas and list_public_areas
--   (the CURRENT published, approved revision of an area that is not unpublished); same summary fields; nothing else is reachable.
--   Order: nearest first when a centre is given (distance rounded to 1 m so it survives a JSON round trip), else most recently approved first; ties by id.
--   p_cursor: null for the first page, else the next_cursor of the previous page, { k, at, id } (k = rounded distance, null without a centre). A keyset, not an offset: an area
--   published or unpublished while someone browses cannot shift later pages, so nothing is shown twice and nothing already ahead is skipped.
--   p_snapshot: null on the first page (the server answers with its own time as `snapshot`), then that value is passed back. Areas whose published revision was approved after the
--   snapshot are left out, so a browsing session sees one stable set; an area unpublished meanwhile simply disappears. `total` counts that same set.
--   p_limit 1 to 50 (default 15; a larger value is cut to 50). Result: { areas, has_more, next_cursor, total, snapshot }.
-- Errors (22023): invalid_filter, invalid_query, invalid_center, invalid_radius, invalid_limit, invalid_cursor.

create function public.explore_filter_parts(p_filter jsonb, out pat text, out clat double precision, out clng double precision, out rad double precision)
language plpgsql
stable
set search_path = ''
as $$
declare f jsonb := coalesce(p_filter, '{}'::jsonb); qtext text;
begin
  if jsonb_typeof(f) <> 'object' or exists (select 1 from jsonb_object_keys(f) k where k not in ('query', 'center', 'radius_km')) then
    raise exception 'invalid_filter' using errcode = '22023';
  end if;
  if f ? 'query' and jsonb_typeof(f -> 'query') <> 'null' then
    if jsonb_typeof(f -> 'query') <> 'string' then raise exception 'invalid_query' using errcode = '22023'; end if;
    qtext := btrim(f ->> 'query');
    if char_length(qtext) > 60 then raise exception 'invalid_query' using errcode = '22023'; end if;
    if qtext = '' then qtext := null; end if;
    if qtext is not null then pat := '%' || replace(replace(replace(qtext, '\', '\\'), '%', '\%'), '_', '\_') || '%'; end if;
  end if;
  if f ? 'center' and jsonb_typeof(f -> 'center') <> 'null' then
    if jsonb_typeof(f -> 'center') <> 'object' or exists (select 1 from jsonb_object_keys(f -> 'center') k where k not in ('lat', 'lng'))
       or coalesce(jsonb_typeof(f -> 'center' -> 'lat'), '') <> 'number' or coalesce(jsonb_typeof(f -> 'center' -> 'lng'), '') <> 'number' then
      raise exception 'invalid_center' using errcode = '22023';
    end if;
    clat := (f -> 'center' ->> 'lat')::double precision; clng := (f -> 'center' ->> 'lng')::double precision;
    if clat not between -90 and 90 or clng not between -180 and 180 then raise exception 'invalid_center' using errcode = '22023'; end if;
  end if;
  if f ? 'radius_km' and jsonb_typeof(f -> 'radius_km') <> 'null' then
    if clat is null or jsonb_typeof(f -> 'radius_km') <> 'number' then raise exception 'invalid_radius' using errcode = '22023'; end if;
    rad := (f ->> 'radius_km')::double precision;
    if rad < 1 or rad > 500 then raise exception 'invalid_radius' using errcode = '22023'; end if;
  end if;
end;
$$;
revoke all on function public.explore_filter_parts(jsonb) from public, anon, authenticated;

create function public.explore_public_areas_page(p_filter jsonb default '{}'::jsonb, p_limit integer default 15, p_cursor jsonb default null, p_snapshot timestamptz default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  fp record;
  lim integer;
  snap timestamptz := least(coalesce(p_snapshot, statement_timestamp()), statement_timestamp());
  ck numeric := null;
  cat timestamptz := null;
  cid uuid := null;
  have_cursor boolean := p_cursor is not null and jsonb_typeof(p_cursor) <> 'null';
  res jsonb;
begin
  select * into fp from public.explore_filter_parts(p_filter);
  if p_limit is null then lim := 15;
  elsif p_limit < 1 then raise exception 'invalid_limit' using errcode = '22023';
  else lim := least(p_limit, 50); end if;
  if have_cursor then
    begin
      if jsonb_typeof(p_cursor) <> 'object' or exists (select 1 from jsonb_object_keys(p_cursor) k where k not in ('k', 'at', 'id'))
         or coalesce(jsonb_typeof(p_cursor -> 'at'), '') <> 'string' or coalesce(jsonb_typeof(p_cursor -> 'id'), '') <> 'string'
         or jsonb_typeof(p_cursor -> 'k') not in ('number', 'null') or (jsonb_typeof(p_cursor -> 'k') = 'null') <> (fp.clat is null) then
        raise exception 'invalid_cursor' using errcode = '22023';
      end if;
      cat := (p_cursor ->> 'at')::timestamptz; cid := (p_cursor ->> 'id')::uuid;
      if fp.clat is not null then ck := (p_cursor ->> 'k')::numeric; end if;
    exception when others then
      raise exception 'invalid_cursor' using errcode = '22023';
    end;
  end if;

  with eligible as (
    select b.id, b.name, b.area_m2, b.reviewed_at, b.attributes, b.spot_count, b.lat, b.lng, b.km,
           case when b.km is null then null else round(b.km::numeric, 3) end as kr
    from (
      select a.id, r.name, r.area_m2, r.reviewed_at, r.attributes,
             case when jsonb_typeof(r.spots) = 'array' then jsonb_array_length(r.spots) else 0 end as spot_count,
             (a.bbox_south + a.bbox_north) / 2 as lat, (a.bbox_west + a.bbox_east) / 2 as lng,
             case when fp.clat is null then null else
               2 * 6371.0088 * asin(least(1, sqrt(power(sin(radians((a.bbox_south + a.bbox_north) / 2 - fp.clat) / 2), 2)
                 + cos(radians(fp.clat)) * cos(radians((a.bbox_south + a.bbox_north) / 2)) * power(sin(radians((a.bbox_west + a.bbox_east) / 2 - fp.clng) / 2), 2)))) end as km
      from public.community_areas a
      join public.community_area_revisions r on r.id = a.published_revision_id and r.area_id = a.id and r.status = 'approved'
      where a.published_revision_id is not null and a.unpublished_at is null and r.reviewed_at is not null and r.reviewed_at <= snap
        and jsonb_typeof(r.geometry) = 'object' and r.geometry ->> 'type' = 'Polygon'
        and (fp.pat is null or r.name ilike fp.pat escape '\')
        and (fp.rad is null or (a.bbox_north >= fp.clat - fp.rad / 111.2 and a.bbox_south <= fp.clat + fp.rad / 111.2))
    ) b
    where fp.rad is null or b.km <= fp.rad
  ), tot as (
    select count(*) as c from eligible
  ), page as (
    select * from eligible e
    where not have_cursor
       or (fp.clat is not null and (e.kr > ck or (e.kr = ck and (e.reviewed_at < cat or (e.reviewed_at = cat and e.id > cid)))))
       or (fp.clat is null and (e.reviewed_at < cat or (e.reviewed_at = cat and e.id > cid)))
    order by e.kr asc nulls last, e.reviewed_at desc, e.id
    limit lim + 1
  ), ranked as (
    select p.*, row_number() over (order by p.kr asc nulls last, p.reviewed_at desc, p.id) as rn from page p
  )
  select jsonb_build_object(
    'areas', coalesce(jsonb_agg(jsonb_build_object(
        'area_id', q.id, 'name', q.name, 'area_m2', q.area_m2, 'spot_count', q.spot_count, 'approved_at', q.reviewed_at, 'attributes', q.attributes,
        'center', jsonb_build_object('lat', round(q.lat::numeric, 4), 'lng', round(q.lng::numeric, 4)),
        'distance_km', case when q.km is null then null else round(q.km::numeric, 1) end) order by q.rn) filter (where q.rn <= lim), '[]'::jsonb),
    'has_more', count(*) > lim,
    'next_cursor', case when count(*) > lim then (select jsonb_build_object('k', x.kr, 'at', x.reviewed_at, 'id', x.id) from ranked x where x.rn = lim) else null end,
    'total', (select c from tot),
    'snapshot', snap)
  into res
  from ranked q;
  return res;
end;
$$;

revoke all on function public.explore_public_areas_page(jsonb, integer, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.explore_public_areas_page(jsonb, integer, jsonb, timestamptz) to anon, authenticated;
