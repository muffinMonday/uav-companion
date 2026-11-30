// Community flying areas, Explorer database: explore_public_areas_page (cursor paging for the Flying areas tab: keyset, snapshot, total). Real migrations on PGlite, as guest and signed-in.
import { makeDb, as, refused, A, B, C } from './lib-db.mjs';
import { closeRing } from '../src/areas/core.js';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const db = await makeDb();
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const J = (o) => JSON.stringify(o);
let keyN = 0;
const sq = (x = 103.8, y = 1.3, d = 0.01) => [[x, y], [x + d, y], [x + d, y + d], [x, y + d]];
const pay = (over = {}, verts = sq()) => ({ idempotency_key: 'exp-' + String(++keyN).padStart(12, '0'), name: 'Park', description: '', draw_kind: 'polygon', geometry: { type: 'Polygon', coordinates: [closeRing(verts)] }, spots: [{ type: 'shelter', note: 'x', coordinates: [verts[0][0] + 0.005, verts[0][1] + 0.005] }], attributes: { environment: 'open_field', access: 'unknown' }, ...over });
const call = async (uid, fn, args = []) => (await as(db, uid, `select public.${fn} as r`, args))[0].r;
const submit = (uid, over = {}, verts) => call(uid, 'submit_community_area($1::jsonb)', [J(pay(over, verts))]);
const review = (uid, rid, decision, reason = null) => call(uid, 'review_community_area($1, $2, $3, $4, $5)', [rid, decision, reason, false, null]);
const pg = (uid, filter = {}, lim = null, cur = null, snap = null) => call(uid, 'explore_public_areas_page($1::jsonb, $2, $3::jsonb, $4::timestamptz)', [J(filter), lim, cur ? J(cur) : null, snap]);
const perr = async (uid, filter, lim = null, cur = null) => (await refused(db, uid, 'select public.explore_public_areas_page($1::jsonb, $2, $3::jsonb, null)', [J(filter), lim, cur ? J(cur) : null])) ?? '';
const names = (r) => r.areas.map((a) => a.name);


for (const [u, n] of [[A, 'Alex'], [B, 'Bea'], [C, 'Cam']]) await call(u, 'ensure_profile($1)', [n]);
await q(`insert into public.app_roles (user_id, role) values ('${A}', 'admin')`);
const mk = async (uid, name, x, y, d = 0.01) => submit(uid, { name }, sq(x, y, d));
const pub = async (name, x, y) => { const s = await mk(B, name, x, y); await review(A, s.revision_id, 'approve'); return s; };
const seeds = []; for (let i = 0; i < 11; i++) seeds.push(await pub(`Site ${String(i).padStart(2, '0')}`, 103.8 + i * 0.05, 1.3));
const pend = await mk(B, 'Pending Site', 103.8, 1.31);

// ---- grants
{
  const [f] = await q(`select has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth, p.prosecdef as def, array_to_string(p.proconfig, ',') as cfg from pg_proc p where p.proname = 'explore_public_areas_page'`);
  ok(f.anon && f.auth && f.def && /search_path/.test(f.cfg), 'explore_public_areas_page: anon and authenticated may call; security definer, fixed search path');
  const [h] = await q(`select has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth from pg_proc p where p.proname = 'explore_filter_parts'`);
  ok(!h.anon && !h.auth, 'the filter helper is not callable by API roles');
}

// ---- first page, no centre: recency order, total, cursor
const p1 = await pg(null, {}, 4);
ok(p1.areas.length === 4 && p1.has_more && p1.total === 11 && p1.next_cursor && typeof p1.snapshot === 'string', 'first page of 4: has_more, total 11 (pending excluded), a cursor and a snapshot');
ok(names(p1).join() === 'Site 10,Site 09,Site 08,Site 07', `most recently approved first (${names(p1).join()})`);
ok(Object.keys(p1.areas[0]).sort().join() === 'approved_at,area_id,area_m2,attributes,center,distance_km,name,spot_count', 'same summary keys as explore_public_areas');
const walk = async (filter, lim, uid = null) => { const seen = []; let cur = null, snap = null, pages = 0, last; do { last = await pg(uid, filter, lim, cur, snap); seen.push(...names(last)); cur = last.next_cursor; snap = last.snapshot; pages++; } while (last.has_more && pages < 20); return { seen, pages, last }; };
{ const w = await walk({}, 4); ok(w.pages === 3 && w.seen.length === 11 && new Set(w.seen).size === 11 && !w.last.has_more && w.last.next_cursor === null, 'walking 4+4+3 returns every area once and ends with no cursor'); }
ok(names(await pg(B, {}, 4)).join() === names(p1).join(), 'a signed-in user gets the same page');
ok((await pg(null)).areas.length === 11, 'the default limit (15) fits all 11');
ok((await pg(null, {}, 1000)).areas.length === 11, 'a limit above 50 is cut');

// ---- centre: nearest first with cursor, ties stable
const near = { center: { lat: 1.3, lng: 103.8 } };
{ const w = await walk(near, 3); ok(w.seen.join() === seeds.map((_, i) => `Site ${String(i).padStart(2, '0')}`).join() && w.pages === 4, `nearest-first walk by 3 is complete and ordered (${w.seen.join(',')})`); }
{ const a = await pg(null, near, 3); ok(a.areas[0].distance_km < 1 && a.next_cursor.k !== null, 'distance is returned and the cursor carries the rounded distance'); }
{ const w = await walk({ ...near, radius_km: 12 }, 2); ok(w.seen.length === 3 && w.last.total === 3, `a 12 km radius is filtered before paging (${w.seen.join(',')}, total ${w.last.total})`); }
{ const w = await walk({ query: 'site 0' }, 4); ok(w.seen.length === 10 && w.last.total === 10, 'name search filters before paging'); }
ok((await pg(null, { query: 'zzz' })).total === 0 && (await pg(null, { query: 'zzz' })).areas.length === 0 && (await pg(null, { query: 'zzz' })).next_cursor === null, 'an empty result: no rows, total 0, no cursor');

// ---- concurrent publish / unpublish during a browsing session
{
  const first = await pg(null, {}, 4);
  const late = await pub('Late Arrival', 103.8, 1.35);
  await call(A, 'unpublish_community_area($1, $2)', [seeds[0].area_id, 'closed']);   // the oldest approval, not yet shown
  const second = await pg(null, {}, 4, first.next_cursor, first.snapshot), third = await pg(null, {}, 4, second.next_cursor, second.snapshot);
  const all = [...names(first), ...names(second), ...names(third)];
  ok(new Set(all).size === all.length && !all.includes('Late Arrival'), 'a new publication after the snapshot appears nowhere in the session: no duplicate, no shifted page');
  ok(!all.includes('Site 00') && all.length === 10, `an area unpublished meanwhile disappears and nothing else is skipped (${all.length} seen)`);
  ok(third.total === 10, 'the total follows the snapshot set (the late one excluded, the unpublished one gone)');
  ok(names(await pg(null, {}, 4)).includes('Late Arrival'), 'a fresh browsing session (no snapshot) sees the new area');
  // an area unpublished that was already shown does not move the rest
  await call(A, 'unpublish_community_area($1, $2)', [seeds[10].area_id, 'closed']);
  const again = await pg(null, {}, 4, first.next_cursor, first.snapshot);
  ok(names(again).join() === names(second).join(), 'unpublishing an area already shown leaves the next page unchanged');
}

// ---- validation
for (const [label, filter, lim, cur, code] of [
  ['unknown key', { owner: 'x' }, null, null, 'invalid_filter'], ['query too long', { query: 'x'.repeat(61) }, null, null, 'invalid_query'],
  ['bad centre', { center: { lat: 91, lng: 0 } }, null, null, 'invalid_center'], ['radius without centre', { radius_km: 10 }, null, null, 'invalid_radius'],
  ['limit zero', {}, 0, null, 'invalid_limit'],
  ['cursor not an object', {}, null, [1], 'invalid_cursor'], ['cursor extra key', {}, null, { k: null, at: '2026-01-01T00:00:00Z', id: A, x: 1 }, 'invalid_cursor'],
  ['cursor bad id', {}, null, { k: null, at: '2026-01-01T00:00:00Z', id: 'nope' }, 'invalid_cursor'], ['cursor bad time', {}, null, { k: null, at: 'nope', id: A }, 'invalid_cursor'],
  ['cursor distance without a centre', {}, null, { k: 1, at: '2026-01-01T00:00:00Z', id: A }, 'invalid_cursor'], ['cursor without distance for a centre', near, null, { k: null, at: '2026-01-01T00:00:00Z', id: A }, 'invalid_cursor'],
]) ok((await perr(null, filter, lim, cur)).includes(code), `${label} is refused (${code})`);
ok((await pg(null, {}, 5, { k: null, at: '2000-01-01T00:00:00Z', id: A })).areas.length === 0, 'a cursor past the last area gives an empty page');
ok((await pg(null, {}, 5, null, '2000-01-01T00:00:00Z')).total === 0, 'an old snapshot shows only what was approved by then');
{ const fut = await pg(null, {}, 5, null, '2999-01-01T00:00:00Z'); ok(new Date(fut.snapshot) < new Date('2100-01-01'), 'a snapshot in the future is clamped to the server time'); }

console.log(fails ? `\n${fails} FAILED` : '\nAll passed');
process.exit(fails ? 1 : 0);
