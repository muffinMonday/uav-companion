// The totals and the compact wording of the route summary (shell/route-summary.js). Pure, no DOM. Driving distance and direct distance are never merged into one
// number: a straight line (a fallback leg, or the off-road gap of a snapped road) is not a drive, so a mixed itinerary says "12 km driving + 3 km direct".
// `legs`: [{ state:'road'|'fallback', distanceM, snapped?, originGapM?, destGapM?, pending? }] as poi-ui.js builds them from route/result.js results.

/** { drivingM, directM, anyRoad, allRoad, anyGap, anyPending } for the legs on show. */
export function routeTotals(legs) {
  const road = legs.filter((l) => l.state === 'road');
  return {
    drivingM: road.reduce((s, l) => s + l.distanceM, 0),
    directM: legs.reduce((s, l) => s + (l.state === 'road' ? (l.originGapM || 0) + (l.destGapM || 0) : l.distanceM), 0),
    anyRoad: road.length > 0,
    allRoad: road.length === legs.length,
    anyGap: legs.some((l) => l.snapped),
    anyPending: legs.some((l) => l.pending),
  };
}

/** The compact status line. `f(m)` formats a distance in the person's units. A summary without the split (an older reader's) keeps its old wording. */
export function summaryText(summary, f) {
  const n = summary.legs.length, tail = summary.anyPending ? ' · updating…' : '';
  if (summary.drivingM === undefined) return `${n} leg${n === 1 ? '' : 's'} · ${f(summary.totalM)} ${summary.allRoad ? 'by road' : summary.anyRoad ? 'part by road' : 'straight-line'}${tail}`;
  const parts = [];
  if (summary.anyRoad) parts.push(summary.allRoad && !summary.anyGap ? `${f(summary.drivingM)} by road` : `${f(summary.drivingM)} driving`);
  if (summary.directM > 0) parts.push(`${f(summary.directM)} ${summary.anyRoad ? (summary.allRoad ? 'off-road direct' : 'direct') : 'straight-line'}`);
  return `${n} leg${n === 1 ? '' : 's'} · ${parts.join(' + ')}${tail}`;
}
