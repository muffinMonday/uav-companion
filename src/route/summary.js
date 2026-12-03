// The totals and the compact wording of the route summary (shell/route-summary.js). Pure, no DOM. Driving, walking and direct distances are never merged into one
// number, and neither are their durations: a straight line (a fallback leg, or the off-road gap of a routed leg) is not a drive or a walk, and a walk is not a drive, so
// a mixed itinerary says "12 km driving + 1.4 km walking + 3 km direct".
// `legs`: [{ state:'road'|'fallback', profile?:'driving-car'|'foot-walking', distanceM, durationS?, snapped?, originGapM?, destGapM?, pending? }] as poi-ui.js builds them from
// route/result.js results. A road leg with no profile is a driving leg (a summary built before walking existed).

const isWalking = (l) => l.state === 'road' && l.profile === 'foot-walking';
const isDriving = (l) => l.state === 'road' && !isWalking(l);
const sumS = (ls) => ls.reduce((s, l) => s + (Number.isFinite(l.durationS) ? l.durationS : 0), 0);

/** { drivingM, drivingS, walkingM, walkingS, directM, anyRoad, anyWalk, allRoad, allRouted, anyGap, anyPending }: per-mode totals for the legs on show. `anyRoad` / `allRoad` are about DRIVING. */
export function routeTotals(legs) {
  const driving = legs.filter(isDriving), walking = legs.filter(isWalking);
  return {
    drivingM: driving.reduce((s, l) => s + l.distanceM, 0),
    drivingS: sumS(driving),
    walkingM: walking.reduce((s, l) => s + l.distanceM, 0),
    walkingS: sumS(walking),
    directM: legs.reduce((s, l) => s + (l.state === 'road' ? (l.originGapM || 0) + (l.destGapM || 0) : l.distanceM), 0),
    anyRoad: driving.length > 0,
    anyWalk: walking.length > 0,
    allRoad: driving.length === legs.length,
    allRouted: legs.every((l) => l.state === 'road'),
    anyGap: legs.some((l) => l.snapped),
    anyPending: legs.some((l) => l.pending),
  };
}

/** The compact status line. `f(m)` formats a distance in the person's units. A summary without the split (an older reader's) keeps its old wording. */
export function summaryText(summary, f) {
  const n = summary.legs.length, tail = summary.anyPending ? ' · updating…' : '';
  if (summary.drivingM === undefined) return `${n} leg${n === 1 ? '' : 's'} · ${f(summary.totalM)} ${summary.allRoad ? 'by road' : summary.anyRoad ? 'part by road' : 'straight-line'}${tail}`;
  const parts = [], routed = summary.anyRoad || summary.anyWalk;
  if (summary.anyRoad) parts.push(summary.allRoad && !summary.anyGap ? `${f(summary.drivingM)} by road` : `${f(summary.drivingM)} driving`);
  if (summary.anyWalk) parts.push(`${f(summary.walkingM)} walking`);
  if (summary.directM > 0) parts.push(`${f(summary.directM)} ${routed ? ((summary.allRouted ?? summary.allRoad) ? 'off-road direct' : 'direct') : 'straight-line'}`);
  return `${n} leg${n === 1 ? '' : 's'} · ${parts.join(' + ')}${tail}`;
}
