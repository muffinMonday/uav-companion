-- Trip Funds pagination (additive). Page counts for the Ledger and a keyset-paged request list.
--
-- 1. list_trip_fund_activity keeps its signature, authorization (tf_load) and every existing key; it only adds 'transaction_count' and
--    'request_count' (all rows of the fund, for "Page N of M" and "N records"). Existing callers ignore the new keys.
-- 2. list_trip_fund_requests: the requests one page at a time, newest first, keyset on (created_at, id) like the ledger, so a request created
--    while someone is on page 3 never shifts pages 2 and later (it appears on page 1, and only the total grows). p_pending_only keeps only open requests.
--    The read rule is the ledger's: any joined member of the trip (tf_load). Nothing is written.

create or replace function public.list_trip_fund_activity(p_trip uuid, p_limit integer default 30, p_before_at timestamptz default null, p_before_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare f public.trip_funds; lim int := least(greatest(coalesce(p_limit, 30), 1), 100); tx jsonb; reqs jsonb := '[]'::jsonb; n int; last_row record;
begin
  f := public.tf_load(p_trip, false);
  select coalesce(jsonb_agg(public.tf_tx_json(t) order by t.created_at desc, t.id desc), '[]'::jsonb), count(*) into tx, n
    from (select * from public.trip_fund_transactions where fund_id = f.id
             and (p_before_at is null or (created_at, id) < (p_before_at, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
           order by created_at desc, id desc limit lim + 1) t;
  if p_before_at is null then
    select coalesce(jsonb_agg(public.tf_request_json(r) order by (r.status = 'pending') desc, r.created_at desc, r.id), '[]'::jsonb) into reqs
      from (select * from public.trip_fund_requests where fund_id = f.id order by (status = 'pending') desc, created_at desc, id limit 100) r;
  end if;
  return jsonb_build_object('revision', f.revision, 'has_more', n > lim,
    'transaction_count', (select count(*)::int from public.trip_fund_transactions where fund_id = f.id),
    'request_count', (select count(*)::int from public.trip_fund_requests where fund_id = f.id),
    'transactions', (select coalesce(jsonb_agg(e), '[]'::jsonb) from (select e from jsonb_array_elements(tx) with ordinality x(e, i) where i <= lim order by i) q),
    'requests', reqs);
end;
$$;

create function public.list_trip_fund_requests(p_trip uuid, p_limit integer default 30, p_before_at timestamptz default null, p_before_id uuid default null, p_pending_only boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare f public.trip_funds; lim int := least(greatest(coalesce(p_limit, 30), 1), 100); page jsonb; n int; total int;
begin
  f := public.tf_load(p_trip, false);
  select coalesce(jsonb_agg(public.tf_request_json(r) order by r.created_at desc, r.id desc), '[]'::jsonb), count(*) into page, n
    from (select * from public.trip_fund_requests
           where fund_id = f.id and (not coalesce(p_pending_only, false) or status = 'pending')
             and (p_before_at is null or (created_at, id) < (p_before_at, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
           order by created_at desc, id desc limit lim + 1) r;
  select count(*)::int into total from public.trip_fund_requests where fund_id = f.id and (not coalesce(p_pending_only, false) or status = 'pending');
  return jsonb_build_object('revision', f.revision, 'has_more', n > lim, 'total', total,
    'requests', (select coalesce(jsonb_agg(e), '[]'::jsonb) from (select e from jsonb_array_elements(page) with ordinality x(e, i) where i <= lim order by i) q));
end;
$$;

revoke all on function public.list_trip_fund_activity(uuid, integer, timestamptz, uuid) from public, anon;
revoke all on function public.list_trip_fund_requests(uuid, integer, timestamptz, uuid, boolean) from public, anon;
grant execute on function public.list_trip_fund_activity(uuid, integer, timestamptz, uuid) to authenticated;
grant execute on function public.list_trip_fund_requests(uuid, integer, timestamptz, uuid, boolean) to authenticated;
