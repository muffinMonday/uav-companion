// The route result model. A leg is drawn from exactly one of two states, and a fallback distance is never presented as a driving or walking distance:
//   road      { state:'road', profile:'driving-car'|'foot-walking', key, coords:[[lat,lon]...], distanceM, durationS, source:'cache'|'provider',
//               snapped, originGapM, destGapM, requested:{ from:[lat,lon], to:[lat,lon] }, roadStart:[lat,lon], roadEnd:[lat,lon] }
//   fallback  { state:'fallback', key, coords:[a,b], distanceM (straight line), durationS:null, reason, snapped:false }
// A road result is the provider's route (driving, or walking when driving definitively failed: `profile`) to the nearest reachable point of each requested stop. `distanceM`
// and `durationS` are that profile's figures and never
// include the straight-line displacement between a stop and its road point: that is `originGapM` (before the drive) and `destGapM` (after it), in metres, 0 when the
// stop sits on the road (within SNAP.ignoreM). `snapped` is true when either gap is not 0. `requested` keeps the stops as the person placed them; `roadStart` and
// `roadEnd` are where the driving geometry really begins and ends. The gaps are derived here from the geometry and the leg, not stored: see ROUTE_SCHEMA in route-rules.js.
// Eligibility, the snapping policy and the check of a provider answer are shared with the edge function (supabase/functions/_shared/route-rules.js).
import { haversineM } from '../distance.js';
import { routeKey, PROFILE, PROFILE_WALK } from './identity.js';
import { gapLevel, endpointGaps } from '../../supabase/functions/_shared/route-rules.js';
export { MAX_ROUTE_M, MIN_LEG_M, WALK, ineligibleReason, walkIneligibleReason, readOrsGeoJson, SNAP, ANSWER_SANITY_M, gapLevel, endpointGaps, isPointNotFound, isRouteNotFound, isDefinitiveNoRoute, plausibleWalk } from '../../supabase/functions/_shared/route-rules.js';

export function fallbackFor(leg, reason = 'unavailable') {
  const { from, to } = leg;
  return { state: 'fallback', key: routeKey(leg), coords: [[from.lat, from.lon], [to.lat, to.lon]], distanceM: haversineM(from.lat, from.lon, to.lat, to.lon), durationS: null, reason, snapped: false };
}

/** A road result for `leg` from validated route data ({ coords, distanceM, durationS }) of `profile` (the key of the stored row says which). The gaps are measured against the leg as it is now. */
export function roadFrom(leg, r, source, profile = PROFILE) {
  const first = r.coords[0], last = r.coords[r.coords.length - 1];
  const g = endpointGaps(leg, r.coords);
  const gap = (m) => (gapLevel(m) === 'none' ? 0 : Math.round(m));
  const originGapM = gap(g.originGapM), destGapM = gap(g.destGapM);
  return {
    state: 'road', profile, key: routeKey(leg, profile), coords: r.coords, distanceM: r.distanceM, durationS: r.durationS, source,
    snapped: originGapM > 0 || destGapM > 0, originGapM, destGapM,
    requested: { from: [leg.from.lat, leg.from.lon], to: [leg.to.lat, leg.to.lon] }, roadStart: first, roadEnd: last,
  };
}

/** Does this stored or drawn road end inside the snapping policy at both stops? A road beyond it is never used, whatever cached it. */
export const withinSnapPolicy = (leg, coords) => { const g = endpointGaps(leg, coords); return gapLevel(g.originGapM) !== 'rejected' && gapLevel(g.destGapM) !== 'rejected'; };

/** Is this a walking route (a routed leg of the foot-walking profile)? A walking route is never proof of public access or safety. */
export const isWalk = (r) => r?.state === 'road' && r.profile === PROFILE_WALK;

/**
 * What a drawn leg is: 'road' (the driving route reaches both stops), 'road-gap' (a driving route with one or two off-road displacements), 'walk' / 'walk-gap' (the same for
 * a walking route) or 'fallback' (a complete straight line, nothing verified). The frontend branches on this and never on the distances.
 */
export const routeKind = (r) => (r?.state !== 'road' ? 'fallback' : `${isWalk(r) ? 'walk' : 'road'}${r.snapped ? '-gap' : ''}`);
