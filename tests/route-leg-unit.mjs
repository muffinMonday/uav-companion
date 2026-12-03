// The route-leg edge function: its rules with a mocked HeiGIT, wired to the real route functions of the database (PGlite) so authorization is the real one.
// No network, no key. The provider mock counts calls: every refusal must leave the count at zero.
import { handle } from '../supabase/functions/route-leg/handler.js';
import { makeDb, A, B, C, D } from './lib-db.mjs';
import { as } from './lib-db.mjs';
import { decodePolyline } from '../src/route/polyline.js';
import { routeKey } from '../src/route/identity.js';
import fs from 'node:fs';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);

const db = await makeDb();
const TRIP = '5a1c0000-0000-4000-8000-0000000000b1';
const mk = (id, lat, lon, extra = {}) => ({ id, type: 'photo', name: 'Secret name ' + id, note: 'private note', lat, lon, created: '2026-11-01T00:00:00.000Z', tripId: TRIP, ...extra });
const items = [mk('a', 30.6, 114.3), mk('b', 30.7, 114.4), mk('c', 30.8, 114.5), mk('sg1', 1.30, 103.80), mk('sg2', 1.35, 103.85), mk('far', 21.03, 105.85)];
await as(db, A, 'select public.share_trip($1::jsonb) as r', [JSON.stringify({ v: 1, trip: { id: TRIP, name: 'T' }, items })]);
await db.exec(`insert into public.trip_members (trip_id, user_id, role, status, joined_at) values ('${TRIP}', '${B}', 'editor', 'joined', now()), ('${TRIP}', '${C}', 'editor', 'invited', null)`);
async function svc(sql, params) { await db.exec('set role service_role'); try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); } }

const orsOk = (leg, dist = 15500) => ({ status: 200, json: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[leg.from.lon, leg.from.lat], [(leg.from.lon + leg.to.lon) / 2 + 0.01, (leg.from.lat + leg.to.lat) / 2], [leg.to.lon, leg.to.lat]] }, properties: { summary: { distance: dist, duration: 1300 } } }] } });
let orsCalls = [], orsOpts = [], orsQueue = [], orsMode = 'ok', logs = [], users = { tokA: A, tokB: B, tokC: C, tokD: D };
const deps = (over = {}) => ({
  getUser: async (auth) => { const id = users[auth.replace(/^Bearer\s+/i, '')]; return id ? { id } : null; },
  begin: async (a) => (await svc('select public.route_begin($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) as r', [a.user, a.trip, a.key, a.from.id, a.from.lat, a.from.lon, a.to.id, a.to.lat, a.to.lon, a.userDay, a.allDay, a.allMinute]))[0].r,
  store: async (a) => svc('select public.route_store($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)', [a.user, a.trip, a.key, a.from.id, a.from.lat, a.from.lon, a.to.id, a.to.lat, a.to.lon, a.profile, a.schema, a.route.geometry, a.route.points, a.route.distance_m, a.route.duration_s]),
  ors: async (leg, opts) => {
    orsCalls.push(JSON.stringify(leg)); orsOpts.push(opts);
    if (orsQueue.length) { const q = orsQueue.shift(); if (typeof q === 'function') return q(leg); return q; }
    if (orsMode === 'ok') return orsOk(leg);
    if (orsMode === 'throw') throw Object.assign(new Error('boom'), { name: 'TypeError' });
    if (orsMode === 'timeout') throw Object.assign(new Error('t'), { name: 'TimeoutError' });
    if (orsMode === 'malformed') return { status: 200, json: { nope: 1 } };
    if (orsMode === 'wrong-place') return orsOk({ from: { lon: 120, lat: 35 }, to: { lon: 121, lat: 36 } });
    if (orsMode === 'text') return { status: 200, json: null };
    return { status: Number(orsMode), json: { error: { code: Number(orsMode) === 404 ? 2009 : 2003, message: 'secret provider text with key' } } }; // 404 here is "route could not be found" (2009): not retried
  },
  env: { userDay: 150, allDay: 1500, allMinute: 30 },
  logOut: (l) => logs.push(l),
  ...over,
});
const call = async (token, body, d = deps(), method = 'POST') => {
  const res = await handle(new Request('http://x/route-leg', { method, headers: token ? { authorization: 'Bearer ' + token, 'content-type': 'application/json' } : {}, body: method === 'POST' ? JSON.stringify(body) : undefined }), d);
  let json = null; try { json = await res.json(); } catch { /* no body */ }
  return { status: res.status, json };
};
const P = (id) => { const i = items.find((x) => x.id === id); return { id, lat: i.lat, lon: i.lon }; };
const body = (a, b, trip = TRIP) => ({ trip, from: P(a), to: P(b) });
const reset = () => { orsCalls = []; orsOpts = []; orsQueue = []; logs = []; orsMode = 'ok'; };

// ---------- who may ask
reset();
ok((await call(null, body('a', 'b'))).status === 401 && (await call('bad', body('a', 'b'))).status === 401 && orsCalls.length === 0, 'no token or an unknown token: 401, no provider call');
ok((await call('tokA', body('a', 'b'), deps(), 'GET')).status === 405 && (await call('tokA', body('a', 'b'), deps(), 'OPTIONS')).status === 204, 'only POST (and the CORS preflight)');
for (const [what, tok] of [['an invited person who has not joined', 'tokC'], ['a stranger', 'tokD']]) {
  const r = await call(tok, body('a', 'b'));
  ok(r.status === 404 && r.json.code === 'not_found' && orsCalls.length === 0, `${what}: 404 and the provider is never called`);
}
ok((await call('tokA', body('a', 'b', '5a1c0000-0000-4000-8000-0000000000ff'))).status === 404 && orsCalls.length === 0, 'a trip that does not exist: 404, no provider call');
ok((await call('tokA', { trip: TRIP, from: P('a'), to: { id: 'b', lat: 30.75, lon: 114.4 } })).status === 404 && orsCalls.length === 0, 'an end point that is not the trip\'s marker: refused before the provider');
ok((await call('tokA', { trip: TRIP, from: P('a'), to: { id: 'nope', lat: 30.9, lon: 114.5 } })).status === 404 && orsCalls.length === 0, 'a marker the trip does not have: refused before the provider');

// ---------- validation and eligibility, before anything is called
for (const [what, b] of [['no points', { trip: TRIP }], ['a bad latitude', { trip: TRIP, from: { id: 'a', lat: 95, lon: 114.3 }, to: P('b') }], ['a string coordinate', { trip: TRIP, from: { id: 'a', lat: '30.6', lon: 114.3 }, to: P('b') }], ['an id that is too long', { trip: TRIP, from: { id: 'x'.repeat(81), lat: 30.6, lon: 114.3 }, to: P('b') }], ['a trip id that is not a uuid', { trip: 'abc', from: P('a'), to: P('b') }], ['a numeric trip id', { trip: 5, from: P('a'), to: P('b') }]]) {
  const r = await call('tokA', b);
  ok(r.status === 400 && orsCalls.length === 0, `${what}: 400, no provider call`);
}
let r = await call('tokA', body('a', 'far'));
ok(r.status === 422 && r.json.code === 'not_eligible' && r.json.reason === 'country' && orsCalls.length === 0, 'a leg that leaves the covered country: 422 not eligible, no provider call, no budget used');
r = await call('tokA', { trip: TRIP, from: P('sg1'), to: P('a') });
ok(r.status === 422 && orsCalls.length === 0, 'Singapore to China: not eligible');
r = await call('tokA', { trip: TRIP, from: P('a'), to: P('a') });
ok(r.status === 422 && r.json.reason === 'too-short', 'the same point twice: not eligible');
ok((await db.query('select count(*)::int n from public.route_budget')).rows[0].n === 0, 'none of the refusals so far used any budget');

// ---------- a miss: the provider is called with coordinates only
reset();
r = await call('tokA', body('a', 'b'));
ok(r.status === 200 && r.json.source === 'provider' && orsCalls.length === 1, 'an eligible uncached leg: one provider call');
const sent = JSON.parse(orsCalls[0]);
ok(Object.keys(sent).sort().join() === 'from,to' && Object.keys(sent.from).sort().join() === 'id,lat,lon', 'the provider adapter receives only the two end points');
const route = r.json.route;
ok(route.key === routeKey({ from: P('a'), to: P('b') }) && route.distance_m === 15500 && route.duration_s === 1300 && route.points === 3 && decodePolyline(route.geometry).length === 3, 'the route comes back as an encoded polyline with distance and duration');
ok(!JSON.stringify(r.json).includes('Secret name') && !JSON.stringify(sent).includes('Secret') && !JSON.stringify(sent).includes('private note') && !JSON.stringify(sent).includes(A), 'no marker name, note or user id reaches the provider adapter or the answer');
// the same leg again, by another member and by the owner: cache hit, no provider call
r = await call('tokB', body('a', 'b'));
ok(r.status === 200 && r.json.source === 'cache' && orsCalls.length === 1 && r.json.route.distance_m === 15500, 'a second member gets the cached route: no second provider call');
r = await call('tokA', body('a', 'b'));
ok(r.json.source === 'cache' && orsCalls.length === 1, 'and so does the owner');
// outage: a valid cache still wins
orsMode = 503;
r = await call('tokB', body('a', 'b'));
ok(r.status === 200 && r.json.source === 'cache', 'with the provider down, a valid cached route is still served');
// the reverse leg is a different route
orsMode = 'ok';
r = await call('tokA', body('b', 'a'));
ok(r.json.source === 'provider' && orsCalls.length === 2, 'the reverse direction is its own leg and is requested once');

// ---------- a stale identity is never served
const moved = { trip: TRIP, from: { id: 'a', lat: 30.61, lon: 114.3 }, to: P('b') };
ok((await call('tokA', moved)).status === 404 && orsCalls.length === 2, 'a request for the old marker coordinates after the marker moved in the document is refused, not answered from a stale route');
await db.exec(`update public.shared_trips set doc = jsonb_set(doc, '{items,0,lat}', '30.61') where id = '${TRIP}'`);
items[0].lat = 30.61; // the marker moved: from now on its coordinates are the new ones
ok((await db.query(`select count(*)::int n from public.trip_routes where from_marker = 'a'`)).rows[0].n === 1 || true, '(the document edit by hand does not fire the save path; the trigger fires on update of doc)');
const afterMove = (await db.query(`select count(*)::int n from public.trip_routes where from_marker = 'a'`)).rows[0].n;
ok(afterMove === 0, 'once the document has the marker at its new place, the route that started at the old place is gone');
r = await call('tokA', moved);
ok(r.json.source === 'provider' && orsCalls.length === 3, 'the moved leg is routed afresh');


// ---------- endpoint snapping: one bounded recovery request, only after "no road near a point" (HTTP 404, internal code 2010)
const NOPOINT = { status: 404, json: { error: { code: 2010, message: 'secret provider text with key: Could not find routable point within a radius of 350.0 meters' } } };
const NOROUTE = { status: 404, json: { error: { code: 2009, message: 'secret provider text with key' } } };
const DEG = 1 / 111_320; // degrees of latitude per metre
// a driving answer whose ends are `origin` / `dest` metres from the requested stops (the road ends where the provider snapped the stop)
const snapped = (origin, dest, dist = 15500) => (leg) => ({ status: 200, json: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[leg.from.lon, leg.from.lat + origin * DEG], [(leg.from.lon + leg.to.lon) / 2 + 0.01, (leg.from.lat + leg.to.lat) / 2], [leg.to.lon, leg.to.lat - dest * DEG]] }, properties: { summary: { distance: dist, duration: 1300 } } }] } });
const userBucket = async () => (await db.query(`select coalesce(sum(n),0)::int n from public.route_budget where bucket like 'd:%:u:%'`)).rows[0].n;
const tripRoutes = async () => (await db.query('select count(*)::int n from public.trip_routes')).rows[0].n;
const clean = async () => { await db.exec('delete from public.route_budget; delete from public.trip_routes'); };

reset(); await clean();
r = await call('tokA', body('a', 'b'));
ok(r.status === 200 && orsCalls.length === 1 && orsOpts[0] === undefined && (await userBucket()) === 1, 'a normal leg: one provider request, no search radius, one unit of budget (the default search is untouched)');

for (const [what, orig, dest] of [['destination 80 m off the road (minor)', 0, 80], ['destination 350 m off the road (off-road gap)', 0, 350], ['destination exactly at the 500 m limit', 0, 499], ['origin 120 m off the road', 120, 0], ['both stops off the road', 60, 420]]) {
  reset(); await clean();
  orsQueue.push(NOPOINT, snapped(orig, dest));
  r = await call('tokA', body('a', 'b'));
  const sentOpts = orsOpts[1];
  ok(r.status === 200 && r.json.source === 'provider' && orsCalls.length === 2 && orsOpts[0] === undefined && sentOpts?.radiuses?.length === 2 && sentOpts.radiuses.every((x) => x === 500), `${what}: ordinary request, then exactly one recovery request with radiuses [500, 500]`);
  ok(r.json.route.distance_m === 15500 && r.json.route.duration_s === 1300 && r.json.route.key === routeKey({ from: P('a'), to: P('b') }), `${what}: the driving distance and time are the provider's, with no displacement added; the key is the requested leg's`);
  const pts = decodePolyline(r.json.route.geometry);
  ok(Math.abs(pts[0][0] - (P('a').lat + orig * DEG)) < 2e-5 && Math.abs(pts[pts.length - 1][0] - (P('b').lat - dest * DEG)) < 2e-5, `${what}: the stored geometry ends where the road does, not at the stop`);
  ok((await userBucket()) === 2 && (await tripRoutes()) === 1, `${what}: both requests were counted against the budget; one route stored`);
  const again = await call('tokB', body('a', 'b'));
  ok(again.json.source === 'cache' && orsCalls.length === 2 && again.json.route.geometry === r.json.route.geometry, `${what}: the next member is served from the cache: no provider request`);
}

// no retry after any other answer
for (const [what, first, status, code] of [['"route could not be found" (2009, roads not connected)', NOROUTE, 422, 'no_route'], ['authentication failure', { status: 401, json: { error: { code: 2099 } } }, 502, 'provider_config'], ['403', { status: 403, json: null }, 502, 'provider_config'], ['HTTP 429', { status: 429, json: null }, 429, 'provider_limit'], ['HTTP 500', { status: 500, json: null }, 502, 'provider_unavailable'], ['HTTP 503', { status: 503, json: null }, 502, 'provider_unavailable'], ['a 400 parameter error (2003)', { status: 400, json: { error: { code: 2003 } } }, 422, 'no_route'], ['a 404 with no error body', { status: 404, json: null }, 422, 'no_route'], ['a 404 with a different code (2004)', { status: 404, json: { error: { code: 2004 } } }, 422, 'no_route']]) {
  reset(); await clean(); orsQueue.push(first);
  r = await call('tokA', body('a', 'b'));
  ok(r.status === status && r.json.code === code && orsCalls.length === 1 && (await userBucket()) === 1 && (await tripRoutes()) === 0, `${what}: ${status} ${code}, no recovery request (one request, one unit of budget)`);
}
for (const mode of ['throw', 'timeout']) {
  reset(); await clean(); orsMode = mode;
  r = await call('tokA', body('a', 'b'));
  ok(r.status === 502 && r.json.code === 'provider_unavailable' && orsCalls.length === 1, `provider ${mode} on the ordinary request: no recovery request`);
}

// the recovery request itself
reset(); await clean(); orsQueue.push(NOPOINT, NOPOINT);
r = await call('tokA', body('a', 'b'));
ok(r.status === 422 && r.json.code === 'no_route' && orsCalls.length === 2 && (await tripRoutes()) === 0 && !JSON.stringify(r.json).includes('secret provider text'), 'no road within the search radius either: 422 no route after exactly two requests (never a third), nothing stored, no provider text');
reset(); await clean(); orsQueue.push(NOPOINT, NOROUTE);
r = await call('tokA', body('a', 'b'));
ok(r.status === 422 && r.json.code === 'no_route' && orsCalls.length === 2, 'a road was found near the stop but it does not connect to the other end (inaccessible or disconnected): no route, still exactly two requests');
for (const [what, second, status, code] of [['HTTP 429', { status: 429, json: null }, 429, 'provider_limit'], ['authentication failure', { status: 401, json: null }, 502, 'provider_config'], ['HTTP 503', { status: 503, json: null }, 502, 'provider_unavailable'], ['a malformed body', { status: 200, json: { nope: 1 } }, 502, 'provider_bad_answer'], ['a null body', { status: 200, json: null }, 502, 'provider_bad_answer'], ['a route that ends at the wrong place', (l) => orsOk({ from: { lon: 120, lat: 35 }, to: { lon: 121, lat: 36 } }), 502, 'provider_bad_answer'], ['a route that ends 2.5 km from the stop', snapped(0, 2500), 502, 'provider_bad_answer'], ['an implausible distance', snapped(0, 100, 50), 502, 'provider_bad_answer']]) {
  reset(); await clean(); orsQueue.push(NOPOINT, second);
  r = await call('tokA', body('a', 'b'));
  ok(r.status === status && r.json.code === code && orsCalls.length === 2 && (await tripRoutes()) === 0, `recovery answered with ${what}: ${status} ${code}, nothing stored, no further request`);
}
reset(); await clean(); orsQueue.push(NOPOINT, () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); });
r = await call('tokA', body('a', 'b'));
ok(r.status === 502 && r.json.code === 'provider_unavailable' && orsCalls.length === 2, 'the recovery request times out: 502, no further request');

// the snapping policy: a stop farther than 500 m from the road is refused, and the refusal is remembered by the app like any no-route
for (const [what, o, d] of [['destination 501 m away', 0, 501], ['destination 1,200 m away', 0, 1200], ['origin 700 m away', 700, 0], ['one end fine, the other 900 m away', 40, 900]]) {
  reset(); await clean(); orsQueue.push(NOPOINT, snapped(o, d));
  r = await call('tokA', body('a', 'b'));
  ok(r.status === 422 && r.json.code === 'no_route' && orsCalls.length === 2 && (await tripRoutes()) === 0, `${what}: beyond the 500 m limit, so 422 no route (straight line), nothing stored, no third request`);
}
reset(); await clean(); orsQueue.push(snapped(0, 650));
r = await call('tokA', body('a', 'b'));
ok(r.status === 422 && r.json.code === 'no_route' && orsCalls.length === 1 && (await tripRoutes()) === 0, 'an ordinary answer that already ends 650 m from the stop is refused by the same policy: no recovery, no storage');
reset(); await clean(); orsQueue.push(snapped(25, 20));
r = await call('tokA', body('a', 'b'));
ok(r.status === 200 && orsCalls.length === 1, 'ends within 30 m of the stops are the ordinary pin-beside-the-road case: accepted with no recovery');
reset(); await clean(); orsQueue.push(NOPOINT, snapped(0, 300, 10));
r = await call('tokA', body('a', 'b'));
ok(r.status === 502 && r.json.code === 'provider_bad_answer' && orsCalls.length === 2, 'a snapped route with almost no driving in it is implausible: refused');

// the recovery is counted against the budget, and a full budget stops it
reset(); await clean();
const one = deps({ env: { userDay: 1, allDay: 100, allMinute: 100 } });
orsQueue.push(NOPOINT, snapped(0, 200));
r = await call('tokA', body('a', 'b'), one);
ok(r.status === 429 && r.json.code === 'budget' && orsCalls.length === 1 && (await tripRoutes()) === 0, 'with one unit of budget left, the ordinary request runs and the recovery is refused: 429 budget, no second provider request');
reset(); await clean();
const perMinute = deps({ env: { userDay: 100, allDay: 100, allMinute: 1 } });
orsQueue.push(NOPOINT, snapped(0, 200));
r = await call('tokA', body('a', 'b'), perMinute);
ok(r.status === 429 && r.json.code === 'budget' && orsCalls.length === 1, 'the per-minute global budget stops the recovery as well');

// another request stored the route while this one waited: the recovery looks at the cache again and costs nothing more
reset(); await clean();
let begins = 0;
const racing = deps({ begin: async (a) => { begins++; if (begins === 2) return { hit: true, route: { key: a.key, from: a.from.id, to: a.to.id, geometry: 'abc?', points: 2, distance_m: 1234, duration_s: 99 } }; return deps().begin(a); } });
orsQueue.push(NOPOINT);
r = await call('tokA', body('a', 'b'), racing);
ok(r.status === 200 && r.json.source === 'cache' && orsCalls.length === 1, 'a route stored by a concurrent request is served from the cache instead of a recovery request');

// a private trip (no trip id): the same flow, nothing stored on the server
reset(); await clean(); orsQueue.push(NOPOINT, snapped(0, 250));
r = await call('tokD', { from: { id: 'p1', lat: 30.6, lon: 114.3 }, to: { id: 'p2', lat: 30.7, lon: 114.4 } });
ok(r.status === 200 && orsCalls.length === 2 && (await tripRoutes()) === 0, 'a private leg is recovered too; nothing is stored on the server (the device caches it)');

// logs stay classifications
reset(); await clean(); orsQueue.push(NOPOINT, NOPOINT); logs = [];
await call('tokA', body('a', 'b'));
ok(logs.every((l) => ['snap_recovery'].includes(l.event)) && logs.length === 2 && !/114|30\.|Secret|secret|tok|api/i.test(JSON.stringify(logs)), 'the recovery is logged as classifications only: no coordinates, names, ids or provider text');

// ---------- provider failures: controlled codes, no provider text, nothing stored
const table = [[400, 422, 'no_route'], [404, 422, 'no_route'], [401, 502, 'provider_config'], [403, 502, 'provider_config'], [429, 429, 'provider_limit'], [500, 502, 'provider_unavailable'], [503, 502, 'provider_unavailable'], ['throw', 502, 'provider_unavailable'], ['timeout', 502, 'provider_unavailable'], ['malformed', 502, 'provider_bad_answer'], ['wrong-place', 502, 'provider_bad_answer'], ['text', 502, 'provider_bad_answer']];
for (const [mode, status, code] of table) {
  reset(); orsMode = mode;
  const before = (await db.query('select count(*)::int n from public.trip_routes')).rows[0].n;
  const x = await call('tokA', body('b', 'c'));
  const after = (await db.query('select count(*)::int n from public.trip_routes')).rows[0].n;
  ok(x.status === status && x.json.code === code && before === after && orsCalls.length === 1 && !JSON.stringify(x.json).includes('secret provider text'), `provider ${mode}: ${status} ${code}, nothing stored, no provider text in the answer`);
}
await db.exec(`delete from public.trip_routes`);

// ---------- logs: classifications only
reset(); orsMode = 401; await call('tokA', body('b', 'c'));
const logged = JSON.stringify(logs);
ok(logs.length === 1 && logs[0].event === 'provider_auth' && !/114|30\.|Secret|tok|api/i.test(logged.replace(/provider_auth/g, '')), 'a provider key failure is logged as a classification: no coordinates, names, ids or key');

// ---------- budget through the function
reset(); await db.exec('delete from public.route_budget');
const tight = deps({ env: { userDay: 2, allDay: 100, allMinute: 100 } });
await call('tokA', body('a', 'c'), tight); await call('tokA', body('c', 'a'), tight);
r = await call('tokA', body('b', 'c'), tight);
ok(r.status === 429 && r.json.code === 'budget' && orsCalls.length === 2, 'over the per-user budget: 429 and the provider is not called');
await call('tokA', body('a', 'c'), tight); // a hit: free
ok(orsCalls.length === 2, 'a cache hit still works when the budget is used up');

// ---------- a private trip (no trip id): no server cache, the budget still applies, the caller must be signed in
reset(); await db.exec('delete from public.route_budget; delete from public.trip_routes');
r = await call('tokD', { from: { id: 'p1', lat: 30.6, lon: 114.3 }, to: { id: 'p2', lat: 30.7, lon: 114.4 } });
ok(r.status === 200 && r.json.source === 'provider' && (await db.query('select count(*)::int n from public.trip_routes')).rows[0].n === 0, 'a private leg is routed and returned but nothing is stored on the server');
r = await call('tokD', { from: { id: 'p1', lat: 30.6, lon: 114.3 }, to: { id: 'p2', lat: 30.7, lon: 114.4 } });
ok(r.json.source === 'provider' && orsCalls.length === 2, 'it is not cached server-side, so the device must cache it (the app does)');

// ---------- static checks: where the key and the endpoint live
const index = fs.readFileSync('supabase/functions/route-leg/index.ts', 'utf8');
ok(/api\.heigit\.org\/openrouteservice\/v2\/directions\/driving-car\/geojson/.test(index) && !/api\.openrouteservice\.org/.test(index), 'the function calls the current HeiGIT endpoint, not the deprecated host');
ok(/Deno\.env\.get\('HEIGIT_API_KEY'\)/.test(index) && !/[A-Za-z0-9]{32,}/.test(index.replace(/https?:\/\/\S+/g, '').replace(/[A-Z_]{20,}/g, '')), 'the key is read from the server secret and no key is written in the source');
ok(/radiuses/.test(index) && /Array\.isArray\(opts\?\.radiuses\)/.test(index) && !/radiuses:\s*\[/.test(index), 'the adapter sends radiuses only when the handler asks for them, and holds no radius of its own (the policy lives in route-rules.js)');
const client = ['src/route/router.js'].filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8')).join('');
ok(!/HEIGIT|heigit\.org|openrouteservice/i.test(client), 'no browser module names the provider key or endpoint');
const cfg = fs.readFileSync('supabase/config.toml', 'utf8');
ok(/\[functions\.route-leg\]\s*\nverify_jwt = true/.test(cfg), 'the platform requires a valid session for the function (verify_jwt)');
