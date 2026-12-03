// The client router: cache first, de-duplication, bounded concurrency, back-off, shared cache, stale identity. Fake backend, fake storage, fake clock.
import { createRouter, createBackend, STORE_KEY, MAX_LOCAL } from '../src/route/router.js';
import { routeKey, PROFILE_WALK } from '../src/route/identity.js';
import { encodePolyline } from '../src/route/polyline.js';
import fs from 'node:fs';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m }; };
const leg = (a, b, o = {}) => ({ id: `${a}>${b}`, tripId: o.trip ?? 't1', from: { id: a, lat: o.la ?? 30.6, lon: 114.3 }, to: { id: b, lat: o.lb ?? 30.7, lon: 114.4 } });
const rowFor = (l, dist = 15500) => ({ key: routeKey(l), from: l.from.id, to: l.to.id, geometry: encodePolyline([[l.from.lat, l.from.lon], [(l.from.lat + l.to.lat) / 2, 114.36], [l.to.lat, l.to.lon]]), points: 3, distance_m: dist, duration_s: 1300 });
const tick = () => new Promise((r) => setTimeout(r, 5));
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };

function setup(over = {}) {
  let t = 1_000_000; const clock = { now: () => t, adv: (ms) => { t += ms; } };
  const storage = over.storage ?? mem();
  const calls = { invoke: [], shared: [], peak: 0, live: 0, changes: 0 };
  let behaviour = over.behaviour ?? ((l) => ({ source: 'provider', route: rowFor(l) }));
  const backend = {
    signedIn: () => over.signedIn !== false,
    invoke: async (body) => {
      calls.invoke.push(body); calls.live++; calls.peak = Math.max(calls.peak, calls.live);
      await tick();
      calls.live--;
      const l = { from: body.from, to: body.to, tripId: body.trip };
      const r = behaviour(l, body);
      if (r instanceof Error) throw r;
      return r;
    },
    fetchShared: async (id) => { calls.shared.push(id); if (over.sharedError) throw new Error('no'); return over.sharedRows ?? []; },
  };
  const router = createRouter({ storage, now: clock.now, onChange: () => { calls.changes++; }, isShared: over.isShared ?? (() => false), maxConcurrent: 2 });
  router.setBackend(backend);
  calls.changes = 0;
  return { router, calls, clock, storage, set: (b) => { behaviour = b; } };
}
const err = (code, status) => Object.assign(new Error('x'), { code, status });

// ---------- cache first
let s = setup();
const L1 = leg('a', 'b');
let r = s.router.resolve(L1);
ok(r.pending && r.result.state === 'fallback' && r.result.reason === 'waiting', 'an unknown eligible leg is a straight-line fallback while the road is wanted');
s.router.ensure([L1]); s.router.ensure([L1]); s.router.ensure([L1]);
ok(s.router.resolve(L1).result.reason === 'pending', 'while asking, the fallback says pending');
await settle();
ok(s.calls.invoke.length === 1, 'three ensure() calls for one leg make one request (in-flight de-duplication)');
ok(JSON.stringify(Object.keys(s.calls.invoke[0]).sort()) === '["from","to","trip"]' && s.calls.invoke[0].trip === null && Object.keys(s.calls.invoke[0].from).sort().join() === 'id,lat,lon', 'the request holds the trip id (null for a private trip) and the two points: ids and coordinates only');
r = s.router.resolve(L1);
ok(r.result.state === 'road' && r.result.source === 'provider' && r.result.distanceM === 15500 && r.result.durationS === 1300 && r.result.coords.length === 3 && s.calls.changes >= 1, 'then the road is returned and the renderer was told');
const saved = JSON.parse(s.storage.getItem(STORE_KEY));
ok(saved.v === 1 && saved.items.length === 1 && !JSON.stringify(saved).includes('t1') && !JSON.stringify(saved).includes('"a"'), 'the device cache holds the route by its key only: no trip id, no marker name');
const s2 = setup({ storage: s.storage });
r = s2.router.resolve(L1);
ok(r.result.state === 'road' && !r.pending, 'a new session finds the road in the device cache');
s2.router.ensure([L1]); await settle();
ok(s2.calls.invoke.length === 0, 'and makes no request: cache first');

// ---------- stale identity
const moved = leg('a', 'b', { la: 30.6005 });
r = s2.router.resolve(moved);
ok(r.result.state === 'fallback' && r.pending, 'the same markers with a moved end point do not reuse the old road');
ok(s2.router.resolve(L1).result.state === 'road', 'the unmoved leg keeps its road');
s2.router.ensure([moved]); await settle();
ok(s2.calls.invoke.length === 1 && s2.router.resolve(moved).result.state === 'road' && s2.router.resolve(L1).result.state === 'road', 'only the moved leg was requested');
// a wrong key from the function is not accepted
s = setup({ behaviour: (l) => ({ source: 'provider', route: { ...rowFor(l), key: 'driving-car|v1|other' } }) });
s.router.ensure([L1]); await settle();
ok(s.router.resolve(L1).result.state === 'fallback' && s.router.resolve(L1).result.reason === 'provider_bad_answer', 'an answer for another leg is refused');
s = setup({ behaviour: (l) => ({ source: 'provider', route: { ...rowFor(l), geometry: '!!' } }) });
s.router.ensure([L1]); await settle();
ok(s.router.resolve(L1).result.state === 'fallback', 'an answer with a bad geometry is refused');

// ---------- never asked
s = setup();
const far = { id: 'x>y', tripId: 't', from: { id: 'x', lat: 21.03, lon: 105.85 }, to: { id: 'y', lat: 30.6, lon: 114.3 } };
s.router.ensure([far, { id: 'a>a', tripId: 't', from: { id: 'a', lat: 30.6, lon: 114.3 }, to: { id: 'z', lat: 30.6, lon: 114.3 } }]); await settle();
ok(s.calls.invoke.length === 0 && s.router.resolve(far).result.reason === 'country', 'a leg that is not eligible is never requested');
s = setup({ signedIn: false });
s.router.ensure([L1]); await settle();
ok(s.calls.invoke.length === 0 && s.router.resolve(L1).result.reason === 'signin' && !s.router.resolve(L1).pending, 'signed out: straight line, no request');
const none = createRouter({ storage: mem() });
ok(none.resolve(L1).result.reason === 'offline' && (none.ensure([L1]), true), 'no backend (no accounts in this build): straight line, no request');

// ---------- bounded concurrency
s = setup();
const many = Array.from({ length: 7 }, (_, i) => leg('p' + i, 'q' + i, { la: 30.6 + i * 0.01, lb: 30.7 + i * 0.01 }));
s.router.ensure(many); await settle(); await settle();
ok(s.calls.invoke.length === 7 && s.calls.peak <= 2, 'seven legs: all requested, never more than two at once (peak ' + s.calls.peak + ')');

// ---------- failures and back-off
s = setup({ behaviour: () => err('no_route', 422) });
s.router.ensure([L1]); await settle();
ok(s.router.resolve(L1).result.reason === 'no_route' && !s.router.resolve(L1).pending, 'no route: fallback with that reason');
s.router.ensure([L1]); s.router.ensure([L1]); await settle();
ok(s.calls.invoke.length === 1, 'a no-route answer is not asked again on every draw');
s.clock.adv(7 * 3600_000); s.router.ensure([L1]); await settle();
ok(s.calls.invoke.length === 2, 'it is asked again after the memory of the refusal has expired');
s = setup({ behaviour: () => err('provider_unavailable', 502) });
s.router.ensure([L1]); await settle();
s.router.ensure([L1]); await settle();
ok(s.calls.invoke.length === 1, 'a provider failure backs off: no immediate retry');
s.clock.adv(61_000); s.router.ensure([L1]); await settle();
ok(s.calls.invoke.length === 2, 'retry after 1 minute');
s.router.ensure([L1]); s.clock.adv(61_000); s.router.ensure([L1]); await settle();
ok(s.calls.invoke.length === 2, 'the second back-off is 2 minutes, not 1');
s.clock.adv(61_000); s.router.ensure([L1]); await settle();
ok(s.calls.invoke.length === 3, 'retry after 2 minutes');
s = setup({ behaviour: () => err(null, undefined) });
s.router.ensure([L1]); await settle();
ok(s.router.resolve(L1).result.reason === 'network' && s.router.resolve(L1).result.state === 'fallback', 'a network failure with no code: fallback, reason network');
// a rate limit pauses every request, not just one leg
s = setup({ behaviour: () => err('budget', 429) });
const others = Array.from({ length: 5 }, (_, i) => leg('u' + i, 'v' + i, { la: 30.6 + i * 0.01, lb: 30.7 + i * 0.01 }));
s.router.ensure(others.slice(0, 2)); await settle();
const first = s.calls.invoke.length;
s.router.ensure(others.slice(2)); await settle();
ok(first <= 2 && s.calls.invoke.length === first, 'after a budget answer, no other leg is requested during the pause (' + first + ' calls then ' + s.calls.invoke.length + ')');
ok(s.router.resolve(others[3]).result.reason === 'budget', 'and they show the straight line with that reason');
s.set((l) => ({ source: 'provider', route: rowFor(l) }));
s.clock.adv(3 * 60_000); s.router.ensure(others.slice(2)); await settle();
ok(s.calls.invoke.length > first && s.router.resolve(others[3]).result.state === 'road', 'the pause ends after two minutes');
// a valid cached road survives an outage
s = setup();
s.router.ensure([L1]); await settle();
s.set(() => err('provider_unavailable', 502)); s.clock.adv(3600_000);
s.router.ensure([L1]); await settle();
ok(s.router.resolve(L1).result.state === 'road' && s.calls.invoke.length === 1, 'with the provider down, a road already known is still drawn and nothing is requested');

// ---------- shared trips
const sharedRow = rowFor(L1, 12345);
s = setup({ isShared: (t) => t === 't1', sharedRows: [sharedRow] });
s.router.ensure([L1, leg('b', 'c', { la: 30.7, lb: 30.8 })]); await settle();
ok(s.calls.shared.length === 1 && s.calls.shared[0] === 't1', 'a shared trip reads its route cache once, not once per leg');
ok(s.router.resolve(L1).result.distanceM === 12345 && s.calls.invoke.length === 1 && s.calls.invoke[0].from.id === 'b' && s.calls.invoke[0].trip === 't1', 'a leg found in the shared cache needs no request; the other leg asks the function with the trip id');
s = setup({ isShared: () => true, sharedError: true });
s.router.ensure([L1]); await settle();
ok(s.calls.invoke.length === 1 && s.router.resolve(L1).result.state === 'road', 'if the shared cache cannot be read, the function is asked (it decides who may)');
s = setup({ isShared: () => false, sharedRows: [sharedRow] });
s.router.ensure([L1]); await settle();
ok(s.calls.shared.length === 0, 'a private trip never reads a shared cache');
s = setup({ isShared: () => true, sharedRows: [{ key: 'bad' }, { key: routeKey(L1), geometry: 5 }, null, { ...rowFor(L1), distance_m: -3 }] });
s.router.ensure([L1]); await settle();
ok(s.calls.invoke.length === 1, 'malformed shared rows are ignored (and the leg is requested instead)');

// ---------- the device cache
const bad = mem(); bad.setItem(STORE_KEY, '{not json');
ok(setup({ storage: bad }).router.resolve(L1).result.state === 'fallback', 'an unreadable device cache is treated as empty');
const bad2 = mem(); bad2.setItem(STORE_KEY, JSON.stringify({ v: 1, items: [{ key: routeKey(L1), geometry: '!!', distanceM: 1, durationS: 1, t: 1 }, { key: 5 }, null, { key: routeKey(L1), geometry: rowFor(L1).geometry, distanceM: -1, durationS: 1, t: 1 }] }));
ok(setup({ storage: bad2 }).router.resolve(L1).result.state === 'fallback', 'malformed entries in the device cache are ignored');
const full = mem(); full.setItem = () => { throw new Error('quota'); };
s = setup({ storage: full });
s.router.ensure([L1]); await settle();
ok(s.router.resolve(L1).result.state === 'road', 'a device cache that cannot be written does not break the route');
const big = mem();
big.setItem(STORE_KEY, JSON.stringify({ v: 1, items: Array.from({ length: 300 }, (_, i) => { const l = leg('k' + i, 'm' + i); return { key: routeKey(l), geometry: rowFor(l).geometry, distanceM: 1000, durationS: 60, t: i }; }) }));
s = setup({ storage: big });
s.router.ensure([L1]); await settle();
ok(JSON.parse(big.getItem(STORE_KEY)).items.length <= MAX_LOCAL, 'the device cache is bounded to ' + MAX_LOCAL + ' routes');
s.router.clearLocal();
ok(big.getItem(STORE_KEY) === null && s.router.resolve(L1).result.state === 'fallback', 'clearing removes every stored route');

// ---------- the backend over a Supabase client
const fake = (res) => ({ functions: { invoke: async () => res }, rpc: async () => res });
ok((await createBackend(fake({ data: { a: 1 }, error: null }), () => true).invoke({})).a === 1, 'the backend returns the function\'s data');
let thrown = null;
try { await createBackend(fake({ data: null, error: { context: { status: 429, json: async () => ({ code: 'budget', error: 'secret' }) } } }), () => true).invoke({}); } catch (e) { thrown = e; }
ok(thrown?.code === 'budget' && thrown.status === 429 && !/secret/.test(thrown.message), 'a function error becomes { code, status } without its text');
thrown = null;
try { await createBackend(fake({ data: null, error: { message: 'x' } }), () => true).fetchShared('t'); } catch (e) { thrown = e; }
ok(!!thrown && !/x/.test(thrown.message), 'a cache read error is reported without the database text');

// ---------- no provider details in the browser code
const src = ['src/route/router.js', 'src/route/legs.js', 'src/route/identity.js', 'src/route/result.js'].map((f) => fs.readFileSync(f, 'utf8')).join('');
ok(!/heigit\.org|openrouteservice\.org|HEIGIT_API_KEY/i.test(src), 'the browser route modules never name the provider endpoint or key');

// ---------- peek: a saved road only, never a request
s = setup();
ok(s.router.peek(L1) === null && s.calls.invoke.length === 0, 'peek on an unknown leg answers null and asks for nothing');
s.router.ensure([L1]); await settle();
const pk = s.router.peek(L1);
ok(pk && pk.state === 'road' && pk.distanceM === 15500 && s.router.peek(leg('b', 'a')) === null && s.calls.invoke.length === 1, 'peek returns a known road for that direction only, with no further request');
ok(s.router.peek(leg('a', 'b', { la: 30.6005 })) === null, 'peek never returns a road for moved end points');

// ---------- the decoded road is kept while its stored row is the same one, so a redraw does not decode every geometry again and the renderer can key on it
{
  const l = leg('a', 'b');
  const s3 = setup(); s3.router.ensure([l]); await settle();
  const first = s3.router.resolve(l).result;
  ok(first.state === 'road' && s3.router.resolve(l).result === first && s3.router.resolve(l).result.coords === first.coords, 'asking again returns the same road object and the same coordinate array');
  s3.router.clearLocal();
  const after = s3.router.resolve(l);
  ok(after.result.state === 'fallback' && after.result !== first, 'forgetting the saved routes also forgets the decoded ones');
  s3.router.ensure([l]); await settle();
  const second = s3.router.resolve(l).result;
  ok(second.state === 'road' && second !== first, 'a route fetched again is a new object (a new stored row)');
}

// ---------- one itinerary, mixed road and straight-line legs; provider unavailable; cache kept; a moved stop; no repeated retries
{
  const A = leg('a', 'b'), B = { ...leg('b', 'c'), from: { id: 'b', lat: 30.7, lon: 114.4 }, to: { id: 'c', lat: 30.8, lon: 114.5 } };
  const C = { ...leg('c', 'd'), from: { id: 'c', lat: 30.8, lon: 114.5 }, to: { id: 'd', lat: 30.9, lon: 114.6 } };
  const day = [A, B, C];
  // nothing known and no provider at all: every leg is still a drawable straight line with a distance
  const none = createRouter({ storage: mem(), now: () => 1 });
  ok(day.every((l) => { const r = none.resolve(l); return r.result.state === 'fallback' && r.result.coords.length === 2 && r.result.distanceM > 0 && r.result.durationS === null && !r.pending; }), 'no provider: every leg of the day is a straight line with its haversine distance');
  // the provider answers for the first leg only and refuses the rest: a mixed itinerary
  s = setup({ behaviour: (l) => (l.from.id === 'a' ? { source: 'provider', route: rowFor(l, 15500) } : err('no_route', 422)) });
  s.router.ensure(day); await settle();
  const states = day.map((l) => s.router.resolve(l).result.state).join();
  ok(states === 'road,fallback,fallback', 'mixed: a road for the leg that has one, straight lines for the others, all in one day');
  ok(day.every((l) => { const x = s.router.resolve(l); return !x.pending; }) && s.router.resolve(A).result.distanceM === 15500, 'nothing is left pending and the road keeps its own distance (never replaced by the straight-line one)');
  const asked = s.calls.invoke.length;
  s.router.ensure(day); s.router.ensure(day); await settle();
  ok(s.calls.invoke.length === asked, 'redrawing the same day asks for nothing again: the road is cached, the refusals are remembered');
  // the provider goes away (offline, rate limited): the cached road survives and the others stay straight lines, without a retry storm
  s.set(() => err('provider_limit', 429)); s.clock.adv(30 * 60_000);
  const D = { ...leg('d', 'e'), from: { id: 'd', lat: 30.9, lon: 114.6 }, to: { id: 'e', lat: 31.0, lon: 114.7 } };
  s.router.ensure([A, D]); await settle();
  ok(s.router.resolve(A).result.state === 'road' && s.router.resolve(D).result.state === 'fallback' && s.router.resolve(D).result.reason === 'provider_limit', 'provider unavailable: the cached road is kept, the new leg falls back and says why');
  const n1 = s.calls.invoke.length;
  s.router.ensure([D, { ...D, id: 'x' }]); await settle();
  ok(s.calls.invoke.length === n1, 'while the provider is limiting, no further request is made (the existing pause)');
  // moving a stop: the legs that touch it get new identities (their old roads can never be shown), unrelated cached roads stay
  const movedB = { ...A, to: { ...A.to, lat: A.to.lat + 0.01 } };
  ok(routeKey(movedB) !== routeKey(A) && s.router.resolve(movedB).result.state === 'fallback' && s.router.resolve(movedB).result.key === routeKey(movedB), 'a moved stop: the old road is not reused, the new leg is a straight line until its road is known');
  ok(s.router.resolve(A).result.state === 'road' && s.router.peek(A) !== null && s.router.peek(movedB) === null, 'the unmoved leg keeps its cached road; peek never asks');
  ok(routeKey({ ...A, to: { ...A.to, lat: A.to.lat + 1e-7 } }) === routeKey(A), 'a change below about 1 m (the 5th decimal) keeps the cache entry');
  // overnight / accommodation links are ordinary legs to the router: the same fallback applies
  const over = { id: 'h>d', tripId: 't1', from: { id: 'h', lat: 30.82, lon: 114.52 }, to: { id: 'd', lat: 30.9, lon: 114.6 }, overnight: true };
  const ov = createRouter({ storage: mem(), now: () => 1 }).resolve(over).result;
  ok(ov.state === 'fallback' && ov.coords.length === 2 && ov.distanceM > 0, 'an overnight leg falls back to a straight line like any other');
}

// ---------- endpoint snapping on the client: gaps derived from the stored geometry, the policy enforced on read, refusals remembered across loads
{
  const DEG = 1 / 111_320;
  const snapRow = (l, o, d, dist = 8200) => ({ key: routeKey(l), from: l.from.id, to: l.to.id, geometry: encodePolyline([[l.from.lat + o * DEG, l.from.lon], [(l.from.lat + l.to.lat) / 2, 114.36], [l.to.lat - d * DEG, l.to.lon]]), points: 3, distance_m: dist, duration_s: 900 });
  const S1 = leg('s1', 's2');
  let s = setup({ behaviour: (l) => ({ source: 'provider', route: snapRow(l, 0, 300) }) });
  s.router.ensure([S1]); await settle();
  let r = s.router.resolve(S1).result;
  ok(s.calls.invoke.length === 1 && r.state === 'road' && r.snapped && Math.abs(r.destGapM - 300) <= 1 && r.originGapM === 0 && r.distanceM === 8200 && r.durationS === 900, 'a snapped answer: one request, a road with a 300 m destination gap; driving distance and time are the provider\'s, the gap is not in them');
  ok(r.requested.to[0] === S1.to.lat && r.roadEnd[0] < S1.to.lat && r.roadStart[0] === S1.from.lat, 'the result keeps the stop as requested and the road end where the road really ends');
  // a new session: the cached snapped road comes back with its gap, no request
  const s2 = setup({ storage: s.storage });
  r = s2.router.resolve(S1).result;
  s2.router.ensure([S1]); await settle();
  ok(r.state === 'road' && r.snapped && Math.abs(r.destGapM - 300) <= 1 && s2.calls.invoke.length === 0, 'a cached snapped route is a hit in a later session: same gap (derived from the geometry), zero requests');
  const stored = JSON.parse(s.storage.getItem(STORE_KEY));
  ok(Object.keys(stored.items[0]).sort().join() === 'distanceM,durationS,geometry,key,t' && stored.v === 1, 'the device cache holds the same fields as before (no schema change, version still 1): old caches stay valid');
  // origin and both ends
  s = setup({ behaviour: (l) => ({ source: 'provider', route: snapRow(l, 140, 420) }) });
  s.router.ensure([S1]); await settle();
  r = s.router.resolve(S1).result;
  ok(r.snapped && Math.abs(r.originGapM - 140) <= 1 && Math.abs(r.destGapM - 420) <= 1, 'origin and destination gaps are both kept');
  // 800 m used to be refused; under the 2 km policy it is a valid snapped road, in the device cache and in the shared cache alike
  const mid = snapRow(S1, 0, 800), midStore = mem(); midStore.setItem(STORE_KEY, JSON.stringify({ v: 1, items: [{ key: mid.key, geometry: mid.geometry, distanceM: mid.distance_m, durationS: mid.duration_s, t: Date.now() }] }));
  s = setup({ storage: midStore });
  r = s.router.resolve(S1);
  ok(r.result.state === 'road' && r.result.snapped && Math.abs(r.result.destGapM - 800) <= 2 && !r.pending, 'an 800 m snapped road already in the device cache is now drawn with its gap (no request, no cache invalidation)');
  // a stored road that was within a looser policy but ends beyond the limit now is not used, whatever cached it
  const far = snapRow(S1, 0, 2400);
  const farStore = mem(); farStore.setItem(STORE_KEY, JSON.stringify({ v: 1, items: [{ key: far.key, geometry: far.geometry, distanceM: far.distance_m, durationS: far.duration_s, t: Date.now() }] }));
  s = setup({ storage: farStore, behaviour: () => err('no_route', 422) });
  r = s.router.resolve(S1);
  ok(r.result.state === 'fallback' && r.pending, 'a cached road that ends 2.4 km from a stop is beyond the 2 km policy: it is not drawn');
  s.router.ensure([S1]); await settle();
  ok(s.router.resolve(S1).result.state === 'fallback' && s.router.resolve(S1).result.reason === 'no_route', 'and the leg falls back to the straight line');
  s = setup({ isShared: () => true, sharedRows: [far], behaviour: () => err('no_route', 422) });
  s.router.ensure([S1]); await settle();
  ok(s.router.resolve(S1).result.state === 'fallback', 'the same for a row of the shared-trip cache');
  s = setup({ behaviour: (l) => ({ source: 'provider', route: snapRow(l, 0, 2400) }) });
  s.router.ensure([S1]); await settle();
  ok(s.router.resolve(S1).result.state === 'fallback' && s.router.resolve(S1).result.reason === 'provider_bad_answer', 'a function answer beyond the policy is refused by the client as well');

  // refusals: remembered for the session and across page loads, so a stop with no road nearby does not cost new requests on every load
  s = setup({ behaviour: () => err('no_route', 422) });
  s.router.ensure([S1]); await settle();
  const doc = JSON.parse(s.storage.getItem(STORE_KEY));
  ok(doc.v === 1 && doc.refused?.length === 1 && Object.keys(doc.refused[0]).sort().join() === 'key,until' && doc.refused[0].key === routeKey(S1) && !JSON.stringify(doc).includes('s1>s2') && !JSON.stringify(doc).includes('t1'), 'a "no route" refusal is written as key and expiry only: no names, no trip id');
  for (let i = 0; i < 5; i++) { s.router.ensure([S1]); s.router.resolve(S1); } await settle();
  ok(s.calls.invoke.length === 1, 'ten redraws (pan, zoom, turn) after the refusal ask for nothing');
  const reload = setup({ storage: s.storage, behaviour: () => ({ source: 'provider', route: snapRow(S1, 0, 100) }) });
  reload.clock.adv(60_000);
  r = reload.router.resolve(S1);
  reload.router.ensure([S1]); await settle();
  ok(r.result.state === 'fallback' && r.result.reason === 'no_route' && !r.pending && reload.calls.invoke.length === 0, 'after a page load the refusal is still remembered: straight line, no request');
  const later = setup({ storage: s.storage, behaviour: () => ({ source: 'provider', route: snapRow(S1, 0, 100) }) });
  later.clock.adv(7 * 3600_000); later.router.ensure([S1]); await settle();
  ok(later.calls.invoke.length === 1 && later.router.resolve(S1).result.state === 'road', 'once the six hours have passed it is asked again');
  // switching between days: the legs of day 1 and day 2 are asked once each, however often the person switches
  const day1 = [leg('p1', 'p2', { la: 30.6, lb: 30.65 })], day2 = [leg('q1', 'q2', { la: 30.8, lb: 30.85 })];
  s = setup({ behaviour: () => err('no_route', 422) });
  for (let i = 0; i < 4; i++) { s.router.ensure(day1); await settle(); s.router.ensure(day2); await settle(); }
  ok(s.calls.invoke.length === 2, 'switching between two days with refused legs makes 2 requests in total, not 8');
  // other failures are NOT written to the device
  for (const code of ['provider_unavailable', 'budget', 'provider_limit', 'provider_config', 'not_signed_in']) {
    const sx = setup({ behaviour: () => err(code, 502) });
    sx.router.ensure([S1]); await settle();
    ok(!JSON.parse(sx.storage.getItem(STORE_KEY) || '{}').refused, `a ${code} answer is backed off in memory only, never persisted as a refusal`);
  }
  // hostile or stale stored refusals
  const hostile = mem(); hostile.setItem(STORE_KEY, JSON.stringify({ v: 1, items: [], refused: [{ key: routeKey(S1), until: 1 }, { key: 5, until: 9e15 }, null, { key: 'x'.repeat(400), until: 9e15 }, { key: routeKey(S1), until: 'soon' }, { key: routeKey(S1), until: 9e15 }] }));
  const h = setup({ storage: hostile });
  ok(h.router.resolve(S1).pending, 'expired, malformed, over-long or implausibly distant refusals are ignored on load (the leg is asked for normally)');
  // clearing the device cache (Privacy) forgets refusals too
  s = setup({ behaviour: () => err('no_route', 422) });
  s.router.ensure([S1]); await settle();
  s.router.clearLocal();
  ok(s.storage.getItem(STORE_KEY) === null && s.router.resolve(S1).pending, 'forgetting the routes on this device also forgets the refusals');
}

// ---------- walking: the second profile in the same machinery
{
  const DEG = 1 / 111_320;
  const W = leg('w1', 'w2'); // about 14.5 km apart: a plausible walking leg
  const walkRow = (l, o = 0, d = 0, dist = 16000, dur = 11500) => ({ key: routeKey(l, PROFILE_WALK), profile: PROFILE_WALK, from: l.from.id, to: l.to.id, geometry: encodePolyline([[l.from.lat + o * DEG, l.from.lon], [(l.from.lat + l.to.lat) / 2, 114.36], [l.to.lat - d * DEG, l.to.lon]]), points: 3, distance_m: dist, duration_s: dur });
  const driveRow = (l) => rowFor(l);
  let s = setup({ behaviour: (l) => ({ source: 'provider', route: walkRow(l, 0, 340) }) });
  s.router.ensure([W]); await settle();
  let r = s.router.resolve(W);
  ok(s.calls.invoke.length === 1 && r.result.state === 'road' && r.result.profile === PROFILE_WALK && r.result.key === routeKey(W, PROFILE_WALK) && r.result.distanceM === 16000 && r.result.durationS === 11500 && r.result.snapped && Math.abs(r.result.destGapM - 340) <= 1 && !r.pending, 'the function answers with a walking route: the leg resolves to a road result of profile foot-walking, with its walking figures and its off-road gap');
  ok(!('profile' in s.calls.invoke[0]) && Object.keys(s.calls.invoke[0]).sort().join() === 'from,to,trip', 'the first request is the ordinary one (no profile field): the function owns the hierarchy');
  // reload: the walking route comes from the device cache, identified as walking, with zero requests
  const doc = JSON.parse(s.storage.getItem(STORE_KEY));
  ok(doc.v === 1 && doc.items.length === 1 && doc.items[0].key.startsWith('foot-walking|v1|') && Object.keys(doc.items[0]).sort().join() === 'distanceM,durationS,geometry,key,t', 'the device cache keeps the walking route by its own key, in the same shape (version 1: nothing existing is invalidated)');
  const s2 = setup({ storage: s.storage });
  r = s2.router.resolve(W); s2.router.ensure([W]); await settle();
  ok(r.result.profile === PROFILE_WALK && r.result.state === 'road' && s2.calls.invoke.length === 0, 'a later session reads it from the device cache as a walking route and asks for nothing');
  for (let i = 0; i < 20; i++) { s2.router.ensure([W]); s2.router.resolve(W); } await settle();
  ok(s2.calls.invoke.length === 0, 'redraws (pan, zoom, turn, day switching) never ask again for a leg whose walking route is known');
  // a driving route is preferred when both are known, and each row is only ever read as its own profile
  const both = setup({ isShared: () => true, sharedRows: [walkRow(W), driveRow(W)], behaviour: () => err('no_route', 422) });
  both.router.ensure([W]); await settle();
  r = both.router.resolve(W);
  ok(r.result.profile === 'driving-car' && r.result.key === routeKey(W) && both.calls.invoke.length === 0 && both.router.peek(W).profile === 'driving-car', 'with both rows in the shared cache the leg is the driving route (preferred), and no request is made');
  const onlyWalk = setup({ isShared: () => true, sharedRows: [walkRow(W)], behaviour: () => err('no_route', 422) });
  onlyWalk.router.ensure([W]); await settle();
  r = onlyWalk.router.resolve(W);
  ok(r.result.profile === PROFILE_WALK && onlyWalk.calls.shared.length === 1 && onlyWalk.calls.invoke.length === 0, 'a shared trip whose cache holds only the walking row shows the walking route to every member: no request (shared-trip compatibility)');
  // a driving row is never read as walking, nor the reverse
  const swapped = { ...walkRow(W), key: routeKey(W), profile: undefined };                   // a walking geometry under the driving key: a driving road, nothing else
  const swapped2 = { ...driveRow(W), key: routeKey(W, PROFILE_WALK) };  // a driving figure under the walking key: not a walk (car pace), refused
  const sw = setup({ isShared: () => true, sharedRows: [swapped], behaviour: () => err('no_route', 422) });
  sw.router.ensure([W]); await settle();
  ok(sw.router.resolve(W).result.profile === 'driving-car', 'the profile of a result comes from its KEY: a row under the driving key is a driving road');
  const sw2 = setup({ isShared: () => true, sharedRows: [swapped2], behaviour: () => err('no_route', 422) });
  sw2.router.ensure([W]); await settle();
  ok(sw2.router.resolve(W).result.state === 'fallback', 'a "walking" row with a driving pace (15.5 km in 22 minutes) is not used as a walk');
  const lying = { ...walkRow(W), profile: 'driving-car' }, lying2 = { ...driveRow(W), profile: PROFILE_WALK };
  const ly = setup({ isShared: () => true, sharedRows: [lying, lying2], behaviour: () => err('no_route', 422) });
  ly.router.ensure([W]); await settle();
  ok(ly.router.resolve(W).result.state === 'fallback', 'a row whose profile field contradicts its key is a corrupt row and is not used');
  const other = { ...walkRow(W), key: walkRow(W).key.replace('foot-walking', 'cycling-regular') };
  const unk = setup({ isShared: () => true, sharedRows: [other], behaviour: () => err('no_route', 422) });
  unk.router.ensure([W]); await settle();
  ok(unk.router.resolve(W).result.state === 'fallback', 'a shared row of an unknown profile is ignored');
  const hostile = mem(); hostile.setItem(STORE_KEY, JSON.stringify({ v: 1, items: [{ ...walkRow(W), key: other.key, distanceM: 16000, durationS: 11500, t: 1 }, { key: 5, geometry: 'x', distanceM: 1, durationS: 1, t: 1 }] }));
  const hs = setup({ storage: hostile });
  ok(hs.router.stats().roads === 0, 'a device cache entry with an unknown profile in its key is dropped on load');
  // a driving answer is taken as a driving answer even when walking exists in memory
  // coordinate edits: the moved leg is asked afresh, the others keep their roads (walking rows included)
  const W2 = leg('w3', 'w4', { la: 30.8, lb: 30.9 });
  s = setup({ behaviour: (l) => ({ source: 'provider', route: walkRow(l) }) });
  s.router.ensure([W, W2]); await settle();
  const movedW = { ...W, to: { ...W.to, lat: W.to.lat + 0.01 } };
  ok(s.router.resolve(movedW).result.state === 'fallback' && s.router.resolve(movedW).pending && s.router.resolve(W2).result.profile === PROFILE_WALK && s.router.peek(movedW) === null, 'moving an end point of a walking leg: its old walking route is not reused; the unrelated leg keeps its walking route');
  ok(routeKey(movedW, PROFILE_WALK) !== routeKey(W, PROFILE_WALK), 'the walking key follows the coordinates');
  s.router.ensure([movedW]); await settle();
  ok(s.calls.invoke.length === 3 && s.router.resolve(movedW).result.profile === PROFILE_WALK, 'only the edited leg is requested again');
  // the answer must be this leg's own: wrong leg, or a driving row when walking alone was asked
  s = setup({ behaviour: (l) => ({ source: 'provider', route: walkRow(leg('zz', 'yy')) }) });
  s.router.ensure([W]); await settle();
  ok(s.router.resolve(W).result.state === 'fallback' && s.router.resolve(W).result.reason === 'provider_bad_answer', 'an answer for another leg is refused (walking keys included)');
  // both profiles failed: one memo for the leg, persisted, nothing asked again
  s = setup({ behaviour: () => err('no_route', 422) });
  s.router.ensure([W]); await settle();
  for (let i = 0; i < 6; i++) { s.router.ensure([W]); s.router.resolve(W); } await settle();
  const nd = JSON.parse(s.storage.getItem(STORE_KEY));
  ok(s.calls.invoke.length === 1 && s.router.resolve(W).result.reason === 'no_route' && nd.refused?.length === 1 && nd.refused[0].key === routeKey(W), 'no route for either profile: the straight line is kept, one request in total, the refusal is remembered under the leg\'s key');
  const rl = setup({ storage: s.storage, behaviour: (l) => ({ source: 'provider', route: walkRow(l) }) });
  rl.router.ensure([W]); await settle();
  ok(rl.calls.invoke.length === 0, 'and it survives a reload (six hours): no driving or walking request on page load');

  // driving settled, walking could not be tried: the retry asks for walking alone, never repeats the driving requests
  for (const [code, status] of [['budget', 429], ['provider_limit', 429], ['provider_unavailable', 502], ['network', undefined]]) {
    let n = 0;
    s = setup({ behaviour: (l, body) => (++n === 1 ? Object.assign(err(code, status), { driving: 'no_route' }) : { source: 'provider', route: walkRow(l) }) });
    s.router.ensure([W]); await settle();
    const firstBody = s.calls.invoke[0];
    s.clock.adv(11 * 60_000); // past the pause and the back-off
    s.router.ensure([W]); await settle();
    ok(!('profile' in firstBody) && s.calls.invoke.length === 2 && s.calls.invoke[1].profile === PROFILE_WALK && s.router.resolve(W).result.profile === PROFILE_WALK, `after ${code} with driving settled, the retry sends profile foot-walking (one request, not the driving ones again)`);
    s.router.ensure([W]); s.router.resolve(W); await settle();
    ok(s.calls.invoke.length === 2, `${code}: once the walking route is stored nothing more is asked`);
  }
  // without the hint the retry is the ordinary request
  let nn = 0;
  s = setup({ behaviour: (l) => (++nn === 1 ? err('provider_unavailable', 502) : { source: 'provider', route: rowFor(l) }) });
  s.router.ensure([W]); await settle(); s.clock.adv(11 * 60_000); s.router.ensure([W]); await settle();
  ok(!('profile' in s.calls.invoke[1]) && s.router.resolve(W).result.profile === 'driving-car', 'an ordinary transient failure is retried as the ordinary request (no walking-alone shortcut without the hint)');
  // walking alone: only a walking answer is acceptable
  nn = 0;
  s = setup({ behaviour: (l, body) => (++nn === 1 ? Object.assign(err('provider_unavailable', 502), { driving: 'no_route' }) : { source: 'provider', route: rowFor(l) }) });
  s.router.ensure([W]); await settle(); s.clock.adv(11 * 60_000); s.router.ensure([W]); await settle();
  ok(s.calls.invoke[1].profile === PROFILE_WALK && s.router.resolve(W).result.state === 'fallback' && s.router.resolve(W).result.reason === 'provider_bad_answer', 'a walking-only request answered with a driving route is refused: the profiles are never interchanged');
  // de-duplication and concurrency with walking-alone retries
  nn = 0;
  s = setup({ behaviour: (l) => (++nn === 1 ? Object.assign(err('provider_unavailable', 502), { driving: 'no_route' }) : { source: 'provider', route: walkRow(l) }) });
  s.router.ensure([W]); await settle(); s.clock.adv(11 * 60_000);
  s.router.ensure([W]); s.router.ensure([W]); s.router.ensure([W]); await settle();
  ok(s.calls.invoke.length === 2 && s.calls.peak === 1, 'three simultaneous ensure() calls for the same leg make one walking request (in-flight de-duplication)');
  // sign-out / reset forgets the hint: the next ask is the full hierarchy again
  nn = 0;
  s = setup({ behaviour: (l) => (++nn === 1 ? Object.assign(err('provider_unavailable', 502), { driving: 'no_route' }) : { source: 'provider', route: walkRow(l) }) });
  s.router.ensure([W]); await settle(); s.router.resetFailures(); s.router.ensure([W]); await settle();
  ok(!('profile' in s.calls.invoke[1]), 'resetFailures() (after signing in again) forgets what was known about the leg: the next request is the ordinary one');
  // a no_route answer drops the hint: both are settled and remembered as a refusal
  nn = 0;
  s = setup({ behaviour: () => (++nn === 1 ? Object.assign(err('provider_unavailable', 502), { driving: 'no_route' }) : err('no_route', 422)) });
  s.router.ensure([W]); await settle(); s.clock.adv(11 * 60_000); s.router.ensure([W]); await settle();
  s.clock.adv(11 * 60_000); s.router.ensure([W]); await settle();
  ok(s.calls.invoke.length === 2 && s.router.resolve(W).result.reason === 'no_route', 'after walking alone also answered no route, the leg is refused for hours: no third request');
  // clearing the device cache forgets walking routes too
  s = setup({ behaviour: (l) => ({ source: 'provider', route: walkRow(l) }) });
  s.router.ensure([W]); await settle(); s.router.clearLocal();
  ok(s.storage.getItem(STORE_KEY) === null && s.router.resolve(W).pending && s.router.peek(W) === null, 'forgetting the routes on this device forgets walking routes as well');
  // the real backend adapter passes the driving hint on and builds the walking-alone body untouched
  const fakeClient = (status, body) => ({ functions: { invoke: async (name, o) => ({ data: null, error: { context: { status, json: async () => body } } }) } });
  const ex = await createBackend(fakeClient(429, { code: 'budget', driving: 'no_route' }), () => true).invoke({}).catch((e) => e);
  ok(ex.code === 'budget' && ex.status === 429 && ex.driving === 'no_route', 'createBackend surfaces the function\'s driving hint on the error');
  const ex2 = await createBackend(fakeClient(502, { code: 'provider_unavailable', driving: 'anything' }), () => true).invoke({}).catch((e) => e);
  ok(ex2.driving === null, 'only the exact hint "no_route" is taken; anything else is ignored');
  const src = fs.readFileSync('src/route/router.js', 'utf8');
  ok(!/heigit|openrouteservice|api\.|HEIGIT/i.test(src), 'no provider address or key in the browser module: every provider request, walking included, goes through the authenticated function');
}
