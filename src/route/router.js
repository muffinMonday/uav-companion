// The browser side of routing: "get the route for this leg", cache first. No provider key and no provider address live here; road routes come from the
// route-leg edge function (or from the database cache of a shared trip, through get_trip_routes, for joined members).
//
// resolve(leg) answers at once from what is known: a road route (memory, this device's cache, or the shared cache) or the straight-line fallback with the reason.
// ensure(legs) asks for the roads that are missing, with bounded concurrency, in-flight de-duplication and back-off; it is driven by what is on show, never by
// panning, zooming or turning the map (the renderer calls resolve for that). A persistent refusal (no route, not eligible) is not asked again on every draw.
// Two profiles share this machinery. The edge function decides the hierarchy (driving first, walking only after driving definitively failed, else a straight line); here
// a leg's routes are stored under their own keys ('driving-car|...' and 'foot-walking|...'), a driving route is always preferred when both are known, and a walking route is
// never taken for a driving one (every stored row is read through the key of the profile it carries). One memo entry per leg (under its driving key) covers "no route at all".
// When the function reports that driving failed definitively but walking could not be tried (a transient failure, a full budget), the leg remembers that and the retry asks
// for walking alone (`profile: 'foot-walking'`), so the driving requests are not repeated.
import { routeKey, profileOfKey, PROFILE_WALK, PROFILES } from './identity.js';
import { ineligibleReason, walkIneligibleReason, fallbackFor, roadFrom, withinSnapPolicy, plausibleWalk } from './result.js';
import { decodePolyline } from './polyline.js';

export const STORE_KEY = 'uavzones.routes.v1'; // device cache of road routes: { v: 1, items: [{ key, geometry, distanceM, durationS, t }], refused?: [{ key, until }] }; no names, no trip ids
// `refused` (optional, added with endpoint snapping): legs the provider answered "no route" for, so that a leg with no road within the snapping limit is not asked again
// (one request, plus the one bounded recovery request) on every page load, only once its refusal has expired. A reader that does not know the field ignores it.
export const MAX_LOCAL = 150;
const MIN = 60_000;
// how long a refusal is remembered (ms) by the code the function answers with; the others back off 1 min, 2, 4 ... up to 30 min
const MEMO = { no_route: 6 * 60 * MIN, not_eligible: 24 * 60 * MIN, not_found: 10 * MIN, bad_request: 24 * 60 * MIN };
const DRIVING_FAILED_MS = MEMO.no_route; // how long the app remembers "driving definitively failed" (to ask for walking alone), in memory only
const PAUSE = { budget: 2 * MIN, provider_limit: 2 * MIN, provider_config: 10 * MIN }; // these stop every request for a while, not just one leg

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * A road route from a stored/serialized row ({ key, geometry, distance_m | distanceM, duration_s | durationS }), or null when it is not well-formed. The row is read as
 * the profile its key names, and only when that key is exactly the key of this leg for that profile: a driving row is never read as walking, or the reverse.
 */
export function roadFromRow(row, leg, source) {
  if (!row || typeof row.key !== 'string') return null;
  const profile = profileOfKey(row.key);
  if (!profile || row.key !== routeKey(leg, profile)) return null; // a stored route is used only for exactly this leg as it is now
  if (row.profile !== undefined && row.profile !== null && row.profile !== profile) return null; // a field that contradicts the key is a corrupt row
  const coords = decodePolyline(row.geometry);
  const d = row.distance_m ?? row.distanceM, t = row.duration_s ?? row.durationS;
  if (coords.length < 2 || !finite(d) || d <= 0 || !finite(t) || t < 0) return null;
  if (profile === PROFILE_WALK && (walkIneligibleReason(leg) || !plausibleWalk(d, t))) return null; // a "walk" that is not one is not used, whatever cached it
  if (!withinSnapPolicy(leg, coords)) return null; // a road that ends too far from a stop (a stricter policy than when it was cached, say) is not used
  return roadFrom(leg, { coords, distanceM: d, durationS: t }, source, profile);
}

const safeStorage = () => { try { return globalThis.localStorage; } catch { return null; } }; // reading it can throw when storage is blocked

export function createRouter({ storage = safeStorage(), now = () => Date.now(), onChange = () => {}, maxConcurrent = 2, isShared = () => false, log = () => {} } = {}) {
  let backend = null;                 // { signedIn(), invoke(body) -> data, fetchShared(tripId) -> rows }
  const roads = new Map();            // key -> stored road row (geometry string, numbers), from any source
  const sources = new Map();          // key -> 'cache' | 'provider'
  const built = new Map();            // key -> { row, source, road }: the decoded road of a stored row (see resolve)
  const memo = new Map();             // driving key (the leg's identity) -> { until, reason, n }
  const drivingFailed = new Map();    // driving key -> until (ms): the function said driving failed definitively, so a retry asks for walking alone (memory only)
  const inflight = new Map();         // key -> Promise
  const sharedLoads = new Map();      // trip id -> Promise (rows ingested)
  const queue = [];
  let running = 0, pausedUntil = 0, pauseReason = null;

  // ---- the device cache
  function loadLocal() {
    try {
      const doc = JSON.parse(storage?.getItem(STORE_KEY) || 'null');
      if (doc?.v !== 1 || !Array.isArray(doc.items)) return;
      for (const r of doc.items.slice(0, MAX_LOCAL)) {
        if (typeof r?.key !== 'string' || r.key.length > 300 || !profileOfKey(r.key) || typeof r.geometry !== 'string' || !finite(r.distanceM) || !finite(r.durationS) || !finite(r.t)) continue;
        if (decodePolyline(r.geometry).length < 2) continue;
        roads.set(r.key, { key: r.key, geometry: r.geometry, distanceM: r.distanceM, durationS: r.durationS, t: r.t });
      }
      for (const r of Array.isArray(doc.refused) ? doc.refused.slice(0, MAX_LOCAL) : []) {
        if (typeof r?.key !== 'string' || r.key.length > 300 || !finite(r.until) || r.until <= now() || r.until > now() + MEMO.no_route) continue;
        memo.set(r.key, { until: r.until, reason: 'no_route', n: 1 });
      }
    } catch { /* an unreadable cache is an empty cache */ }
  }
  function saveLocal() {
    try {
      const items = [...roads.values()].sort((a, b) => b.t - a.t).slice(0, MAX_LOCAL);
      for (const k of [...roads.keys()]) if (!items.some((i) => i.key === k)) { roads.delete(k); built.delete(k); }
      const refused = [...memo].filter(([, m]) => m.reason === 'no_route' && m.until > now()).sort((a, b) => b[1].until - a[1].until).slice(0, MAX_LOCAL).map(([key, m]) => ({ key, until: m.until }));
      storage?.setItem(STORE_KEY, JSON.stringify({ v: 1, items, ...(refused.length ? { refused } : {}) }));
    } catch { /* storage full or blocked: the route still shows this session */ }
  }
  loadLocal();

  const store = (row, source) => { roads.set(row.key, { key: row.key, geometry: row.geometry, distanceM: row.distance_m ?? row.distanceM, durationS: row.duration_s ?? row.durationS, t: now() }); sources.set(row.key, source); };

  /**
   * The decoded road of a leg from what is stored, from any source: the driving route when there is one, else the walking route. Each row is read through the key of its
   * own profile, so one is never taken for the other; a row that no longer fits the leg (or the current policy) is dropped. Decoding is not free and a redraw asks for every
   * leg: the decoded road is kept while its stored row is the same one (which also gives the renderer a stable object).
   */
  function known(leg) {
    for (const profile of PROFILES) {
      const key = routeKey(leg, profile), row = roads.get(key);
      if (!row) continue;
      const source = sources.get(key) ?? 'cache', hit = built.get(key);
      if (hit && hit.row === row && hit.source === source) return hit.road;
      const road = roadFromRow(row, leg, source);
      if (road) { built.set(key, { row, source, road }); return road; }
      roads.delete(key); built.delete(key);
    }
    return null;
  }

  /** The answer for a leg as far as it is known now: { result, pending }. */
  function resolve(leg) {
    const key = routeKey(leg); // the leg's identity for refusals, queues and in-flight requests: its driving key
    const road = known(leg);
    if (road) return { result: road, pending: false };
    const why = ineligibleReason(leg);
    if (why) return { result: fallbackFor(leg, why), pending: false };
    const m = memo.get(key);
    if (m && m.until > now()) return { result: fallbackFor(leg, m.reason), pending: false };
    if (!backend) return { result: fallbackFor(leg, 'offline'), pending: false };
    if (!backend.signedIn()) return { result: fallbackFor(leg, 'signin'), pending: false };
    if (pausedUntil > now()) return { result: fallbackFor(leg, pauseReason ?? 'busy'), pending: false };
    return { result: fallbackFor(leg, inflight.has(key) || queue.some((q) => q.key === key) ? 'pending' : 'waiting'), pending: true };
  }

  function fail(key, code) {
    const n = (memo.get(key)?.n ?? 0) + 1;
    const until = now() + (MEMO[code] ?? Math.min(30 * MIN, MIN * 2 ** (n - 1)));
    memo.set(key, { until, reason: code, n });
    if (code === 'no_route') { drivingFailed.delete(key); saveLocal(); } // remembered across page loads too (the cost of finding out again is up to three provider requests: driving, its recovery, walking)
    if (PAUSE[code]) { pausedUntil = now() + PAUSE[code]; pauseReason = code; }
  }

  async function sharedRows(tripId) {
    if (!sharedLoads.has(tripId)) {
      sharedLoads.set(tripId, (async () => {
        try { const rows = await backend.fetchShared(tripId); for (const r of Array.isArray(rows) ? rows : []) if (typeof r?.key === 'string' && profileOfKey(r.key) && (r.profile == null || r.profile === profileOfKey(r.key)) && typeof r.geometry === 'string') store(r, 'cache'); } // a profile field that contradicts its key is a corrupt row
        catch { sharedLoads.delete(tripId); } // not a member, or offline: ask the function (it decides); try the cache again later
      })());
    }
    await sharedLoads.get(tripId);
  }

  async function fetchLeg(leg, walkOnly = false) {
    const key = routeKey(leg), wkey = routeKey(leg, PROFILE_WALK);
    const shared = leg.tripId && isShared(leg.tripId) ? leg.tripId : null;
    if (shared) { await sharedRows(shared); if (known(leg)) return; }
    try {
      const data = await backend.invoke({ trip: shared, from: leg.from, to: leg.to, ...(walkOnly ? { profile: PROFILE_WALK } : {}) });
      const row = data?.route;
      // the answer must be one of THIS leg's own keys (walking alone when only walking was asked for) and must read back as that profile's route
      if (!row || (row.key !== wkey && (walkOnly || row.key !== key)) || !roadFromRow(row, leg, 'provider')) { fail(key, 'provider_bad_answer'); return; }
      store(row, data.source === 'cache' ? 'cache' : 'provider');
      memo.delete(key); drivingFailed.delete(key);
      saveLocal();
    } catch (e) {
      const code = typeof e?.code === 'string' ? e.code : e?.status === 401 ? 'not_signed_in' : e?.status === 404 ? 'not_found' : 'network';
      if (e?.driving === 'no_route' && code !== 'no_route') drivingFailed.set(key, now() + DRIVING_FAILED_MS); // driving is settled: the retry asks for walking alone
      fail(key, code);
      log('route', code);
    }
  }

  function pump() {
    while (running < maxConcurrent && queue.length && pausedUntil <= now()) {
      const q = queue.shift();
      running++;
      const p = fetchLeg(q.leg, q.walkOnly).finally(() => { running--; inflight.delete(q.key); onChange(); pump(); });
      inflight.set(q.key, p);
    }
  }

  /** Asks for the roads of these legs that are not known and not refused recently. Returns nothing; onChange() fires as answers arrive. */
  function ensure(legs) {
    if (!backend?.signedIn()) return;
    let any = false;
    for (const leg of legs) {
      const r = resolve(leg);
      const key = routeKey(leg);
      if (!r.pending || inflight.has(key) || queue.some((q) => q.key === key)) continue;
      queue.push({ key, walkOnly: (drivingFailed.get(key) ?? 0) > now(), leg: { tripId: leg.tripId, from: { id: leg.from.id, lat: leg.from.lat, lon: leg.from.lon }, to: { id: leg.to.id, lat: leg.to.lat, lon: leg.to.lon } } });
      any = true;
    }
    if (any) pump();
  }

  /** The road for a leg if one is already known (memory, device cache, shared cache), else null. Never asks for anything. */
  const peek = (leg) => known(leg);

  return {
    resolve, ensure, peek,
    setBackend(b) { backend = b; onChange(); },
    /** Forgets everything remembered about refusals (not the roads): after signing in, say. */
    resetFailures() { memo.clear(); drivingFailed.clear(); pausedUntil = 0; pauseReason = null; sharedLoads.clear(); },
    clearLocal() { roads.clear(); sources.clear(); built.clear(); drivingFailed.clear(); for (const [k, m] of memo) if (m.reason === 'no_route') memo.delete(k); try { storage?.removeItem(STORE_KEY); } catch { /* ignore */ } },
    stats: () => ({ roads: roads.size, queued: queue.length, running, pausedUntil }),
  };
}

/** The backend over a Supabase client: the edge function for a route, get_trip_routes for a shared trip's cache. Errors carry { code, status, driving } only (`driving: 'no_route'` when the function says driving failed definitively but walking could not be tried). */
export function createBackend(client, signedIn) {
  return {
    signedIn,
    async invoke(body) {
      const { data, error } = await client.functions.invoke('route-leg', { body });
      if (error) {
        let code = null, driving = null;
        try { const b = await error.context?.json?.(); code = b?.code ?? null; driving = b?.driving === 'no_route' ? 'no_route' : null; } catch { /* no body */ }
        throw Object.assign(new Error('route'), { code, status: error.context?.status, driving });
      }
      return data;
    },
    async fetchShared(tripId) {
      const { data, error } = await client.rpc('get_trip_routes', { p_trip: tripId });
      if (error) throw new Error('route cache');
      return data;
    },
  };
}
