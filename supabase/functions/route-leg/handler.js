// The logic of the route-leg edge function, free of Deno and Supabase so Node tests can run it (tests/route-leg-unit.mjs).
// One request = one itinerary leg: { trip?: <shared trip id>, from: { id, lat, lon }, to: { id, lat, lon } }. The function
//   1. needs a signed-in caller (the provider key must never be an open proxy),
//   2. validates the input and the same-country gate WITHOUT calling anything (a leg that is not eligible costs nothing),
//   3. asks the database (route_begin, service role, caller passed explicitly) which checks membership and that both end points are markers of the trip,
//      returns a cached route if there is one, and otherwise counts the call against the per-user, daily and per-minute budgets,
//   4. only then calls HeiGIT (coordinates only: no names, notes, user or trip ids), validates the answer and stores it (route_store) for a shared trip.
// Hierarchy (route-rules.js): driving-car first, foot-walking only after driving DEFINITIVELY failed, a straight line (the app's own fallback) when neither works. Walking
// is never tried after a 429, a full budget, an authentication or configuration failure, an outage, a timeout, a malformed answer or a rejected input: those say nothing
// about the roads. A caller that already knows driving failed definitively (an earlier answer carried `driving: 'no_route'`) sends `profile: 'foot-walking'` to ask for
// the walking try alone, so a transient walking failure never makes the function repeat the driving requests. Every provider request is preceded by route_begin
// (cache re-check plus budget), so the worst case per leg is 3 counted requests: driving, driving recovery, walking.
// Endpoint snapping (see SNAP in route-rules.js): the first request is the ordinary one. Only when HeiGIT says it found no road near a point (404, internal code 2010)
// is there ONE recovery request with a wider search radius (`radiuses`), counted against the budgets like any other provider call (route_begin again, which also
// re-checks the cache). Never after any other answer: not after an authentication failure, an outage, a 429, a full budget or "route could not be found" (2009:
// the roads are not connected, a wider search cannot help). The recovery answer is validated like any other, so a stop farther than SNAP.maxM from the road is refused.
// `deps`: getUser(authorization) -> { id } | null; begin(args) / store(args) run the SQL functions and throw their error; ors(leg, { radiuses }?) -> { status, json } or throws
// (a network error or timeout); env: { userDay, allDay, allMinute }; logOut. The answer never carries the provider's or the database's text: a fixed code.
import { routeKey, ineligibleReason, walkIneligibleReason, readOrsGeoJson, isPointNotFound, isDefinitiveNoRoute, profileOfKey, PROFILE, PROFILE_WALK, ROUTE_SCHEMA, SNAP, validCoord } from '../_shared/route-rules.js';
import { logEvent, classify, requestId } from '../_shared/log.js';
import { encodePolyline, fitPoints } from '../_shared/route-polyline.js';

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, apikey, x-client-info', 'access-control-allow-methods': 'POST, OPTIONS' };
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function point(p) {
  if (!p || typeof p !== 'object' || typeof p.id !== 'string' || p.id.length < 1 || p.id.length > 80) return null;
  if (typeof p.lat !== 'number' || typeof p.lon !== 'number' || !validCoord(p.lat, p.lon)) return null;
  return { id: p.id, lat: p.lat, lon: p.lon }; // only these three fields are kept
}

export async function handle(req, deps) {
  const rid = requestId();
  const log = (level, event, code) => logEvent(level, 'route-leg', event, { code, req: rid }, deps.logOut);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return reply(405, { error: 'use POST' });
  const authorization = req.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+/i.test(authorization)) return reply(401, { error: 'not signed in' });
  let user = null;
  try { user = await deps.getUser(authorization); } catch { user = null; }
  if (!user?.id) return reply(401, { error: 'not signed in' });

  let body = null;
  try { body = await req.json(); } catch { body = null; }
  const from = point(body?.from), to = point(body?.to);
  const trip = body?.trip ?? null;
  // `profile` is optional and may only be 'foot-walking' ("driving is already known to have failed: try walking alone"); anything else is refused, never passed on
  const only = body?.profile ?? null;
  if (!from || !to || (trip !== null && (typeof trip !== 'string' || !UUID.test(trip))) || (only !== null && only !== PROFILE_WALK)) return reply(400, { error: 'bad request', code: 'bad_request' });
  const leg = { from, to };
  const reason = ineligibleReason(leg);
  if (reason) return reply(422, { error: 'not eligible', code: 'not_eligible', reason });
  if (only === PROFILE_WALK) { const w = walkIneligibleReason(leg); if (w) return reply(422, { error: 'not eligible', code: 'not_eligible', reason: w }); }

  const lim = deps.env ?? {};
  const ids = { user: user.id, trip, from, to };
  const begin = (key) => deps.begin({ ...ids, key, userDay: lim.userDay ?? 150, allDay: lim.allDay ?? 1500, allMinute: lim.allMinute ?? 30 });
  const beginFailed = (e, extra) => {
    const msg = String(e?.message ?? '');
    if (/budget/.test(msg) || e?.code === 'P0429') { log('warn', 'budget_full', 'budget'); return reply(429, { error: 'busy', code: 'budget', ...extra }); }
    if (/trip not found|not in this trip|not signed in/.test(msg)) return reply(404, { error: 'not found', code: 'not_found' }); // no detail: nothing to tell a stranger
    log('error', 'begin_failed', classify(e));
    return reply(500, { error: 'try again later', code: 'server', ...extra });
  };
  const cached = (route) => reply(200, { source: 'cache', route: { ...route, profile: profileOfKey(route.key) } });
  const ask = async (opts) => { try { return { res: await deps.ors(leg, opts) }; } catch (e) { return { err: e }; } };

  // What one provider answer means. Returns { route } (validated), { none: true } (DEFINITIVE: no route for this profile, which is what permits the next profile),
  // or { fail: Response } (anything else: stop, and never go on to another profile). `extra` is added to a failure body (the driving hint, see below).
  async function judge(got, profile, extra) {
    if (got.err) { log('warn', 'provider_unreachable', classify(got.err)); return { fail: reply(502, { error: 'routing unavailable', code: 'provider_unavailable', ...extra }) }; }
    const res = got.res, status = Number(res?.status);
    if (status === 401 || status === 403) { log('error', 'provider_auth', 'provider_auth'); return { fail: reply(502, { error: 'routing unavailable', code: 'provider_config', ...extra }) }; }
    if (status === 429) { log('warn', 'provider_limit', 'provider_429'); return { fail: reply(429, { error: 'busy', code: 'provider_limit', ...extra }) }; }
    if (status >= 500) { log('warn', 'provider_down', 'provider_5xx'); return { fail: reply(502, { error: 'routing unavailable', code: 'provider_unavailable', ...extra }) }; }
    if (isDefinitiveNoRoute(got.res)) return { none: true };
    if (status === 404 || status === 400 || status === 422) return { fail: reply(422, { error: 'no route', code: 'no_route', ...extra }) }; // a refusal of the request, not proof about the roads: never leads to walking
    if (status !== 200) { log('warn', 'provider_other', 'provider_other'); return { fail: reply(502, { error: 'routing unavailable', code: 'provider_unavailable', ...extra }) }; }
    try { return { route: readOrsGeoJson(res.json, leg, profile) }; }
    catch (e) {
      // a route that ends farther than the snapping limit from a stop is a refusal of the policy: as definitive as "no road found", not a provider fault
      if (String(e?.message) === 'gap') { log('info', 'snap_rejected', 'gap'); return { none: true }; }
      log('warn', 'provider_bad_answer', String(e?.message) === 'malformed' ? 'bad_shape' : 'bad_values');
      return { fail: reply(502, { error: 'routing unavailable', code: 'provider_bad_answer', ...extra }) };
    }
  }
  const finish = async (parsed, profile, key) => {
    const pts = fitPoints(parsed.coords, 1500);
    const route = { key, profile, from: from.id, to: to.id, geometry: encodePolyline(pts), points: pts.length, distance_m: Math.round(parsed.distanceM), duration_s: Math.round(parsed.durationS) };
    if (trip) {
      try { await deps.store({ ...ids, key, profile, schema: ROUTE_SCHEMA, route }); }
      catch (e) { log('warn', 'store_failed', classify(e)); /* the caller still gets the route; the next request will try again */ }
    }
    return reply(200, { source: 'provider', route });
  };

  // ---- 1. driving-car (skipped when the caller already knows it failed definitively)
  let driven = false;
  if (only === null) {
    const key = routeKey(leg, PROFILE);
    let begun;
    try { begun = await begin(key); } catch (e) { return beginFailed(e); }
    if (begun?.hit && begun.route) return cached(begun.route);
    let got = await ask();
    if (got.res && isPointNotFound(got.res)) {
      // One bounded recovery: HeiGIT found no road near a point within its default search. Count the call (and look at the cache again: another request may have stored it).
      let again;
      try { again = await begin(key); } catch (e) { return beginFailed(e); }
      if (again?.hit && again.route) return cached(again.route);
      log('info', 'snap_recovery', 'attempt');
      got = await ask({ profile: PROFILE, radiuses: [SNAP.radiusM, SNAP.radiusM] });
      if (got.res && isPointNotFound(got.res)) log('info', 'snap_recovery', 'none_found');
    }
    const j = await judge(got, PROFILE, undefined);
    if (j.route) return finish(j.route, PROFILE, key);
    if (j.fail) return j.fail;
    driven = true; // definitive: no driving route (HeiGIT 404 / 2009 or 2010 after the recovery, or a road beyond the snapping limit)
  }

  // ---- 2. foot-walking: one request, with the search radius already SNAP.radiusM (the radius is a ceiling, not a target: the nearest path is still the one found)
  const hint = driven ? { driving: 'no_route' } : undefined; // lets the app ask for walking alone next time instead of repeating the driving requests
  if (walkIneligibleReason(leg)) return reply(422, { error: 'no route', code: 'no_route' });
  const wkey = routeKey(leg, PROFILE_WALK);
  let wbegun;
  try { wbegun = await begin(wkey); } catch (e) { return beginFailed(e, hint); }
  if (wbegun?.hit && wbegun.route) return cached(wbegun.route);
  log('info', 'walking_try', 'attempt');
  const w = await judge(await ask({ profile: PROFILE_WALK, radiuses: [SNAP.radiusM, SNAP.radiusM] }), PROFILE_WALK, hint);
  if (w.route) return finish(w.route, PROFILE_WALK, wkey);
  if (w.fail) return w.fail;
  log('info', 'walking_try', 'none_found');
  return reply(422, { error: 'no route', code: 'no_route' }); // neither profile: the app draws its straight-line fallback and remembers the refusal
}
