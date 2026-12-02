// A representative long trip for the trip-open suite and its timing run: 14 days of 6 stops, a hotel and side quests each, plus four short trips, and a road route
// (about 300 points a leg) for every leg already on the device (the same cache a person has after the first draw), so no network or account is needed.
// The same seed every time: the "random" numbers come from a fixed generator.
import { routeKey } from '../supabase/functions/_shared/route-rules.js';
import { encodePolyline } from '../supabase/functions/_shared/route-polyline.js';
const rnd = (() => { let s = 12345; return () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296; })();
const addDay = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export function build({ days = 14, stopsPerDay = 6, sides = 2, ptsPerLeg = 300, otherTrips = 4 } = {}) {
  const items = [], trips = [], routes = [];
  const START = '2026-12-05';
  const COLORS = ['#e91e63', '#1a73e8', '#2e7d32', '#ef6c00', '#6a1b9a'];
  trips.push({ id: 'long', name: 'Long road trip', country: 'JP', startDate: START, endDate: addDay(START, days - 1), description: 'Representative long trip', color: COLORS[0], created: '2026-11-01T00:00:00.000Z' });
  let n = 0; const mk = (o) => ({ id: 'm' + (++n), note: '', created: new Date(Date.UTC(2026, 10, 1, 0, 0, n)).toISOString(), ...o });
  const types = ['photo', 'viewpoint', 'restaurant', 'photo', 'viewpoint', 'photo'];
  for (let d = 0; d < days; d++) {
    const date = addDay(START, d);
    const base = { lat: 35.2 + d * 0.12, lon: 138.6 + (d % 2 ? 0.25 : -0.05) };
    const chain = [];
    for (let s = 0; s < stopsPerDay; s++) {
      const it = mk({ type: types[s % types.length], name: `D${d + 1} stop ${s + 1}`, lat: +(base.lat + s * 0.045 + rnd() * 0.01).toFixed(5), lon: +(base.lon + (s % 2 ? 0.08 : 0.02) + rnd() * 0.02).toFixed(5), tripId: 'long', date, order: s + 1 });
      items.push(it); chain.push(it);
      for (let q = 0; q < (s < sides ? 1 : 0) + (s === 0 ? sides - 1 : 0); q++) items.push(mk({ type: 'photo', name: `D${d + 1} s${s + 1} side ${q + 1}`, lat: +(it.lat + 0.004 * (q + 1)).toFixed(5), lon: +(it.lon + 0.004).toFixed(5), tripId: 'long', date, isSub: true, parentId: it.id }));
    }
    items.push(mk({ type: 'hotel', name: `Hotel night ${d + 1}`, lat: +(base.lat + 0.3).toFixed(5), lon: +(base.lon + 0.1).toFixed(5), tripId: 'long', date, endDate: addDay(date, 1), order: stopsPerDay + 1 }));
    chain.push(items[items.length - 1]);
    for (let i = 1; i < chain.length; i++) { // road geometry for each leg, cached as the device would after the first draw
      const a = chain[i - 1], b = chain[i], pts = [];
      for (let k = 0; k < ptsPerLeg; k++) { const f = k / (ptsPerLeg - 1); pts.push([a.lat + (b.lat - a.lat) * f + Math.sin(f * 40) * 0.003 * Math.sin(f * Math.PI), a.lon + (b.lon - a.lon) * f + Math.cos(f * 37) * 0.003 * Math.sin(f * Math.PI)]); }
      pts[0] = [a.lat, a.lon]; pts[pts.length - 1] = [b.lat, b.lon];
      const leg = { from: { id: a.id, lat: a.lat, lon: a.lon }, to: { id: b.id, lat: b.lat, lon: b.lon } };
      routes.push({ key: routeKey(leg), geometry: encodePolyline(pts), distanceM: 15000 + Math.round(rnd() * 20000), durationS: 1500 + Math.round(rnd() * 1500), t: Date.now() });
    }
  }
  items.unshift({ id: 'home', type: 'residence', name: 'Home', note: '', lat: 35.1, lon: 138.5, created: '2026-10-01T00:00:00.000Z' });
  for (let t = 0; t < otherTrips; t++) {
    const id = 'o' + t, s0 = addDay(START, 20 + t * 5);
    trips.push({ id, name: 'Other trip ' + (t + 1), country: 'JP', startDate: s0, endDate: addDay(s0, 3), description: '', color: COLORS[(t + 1) % 5], created: '2026-11-02T00:00:00.000Z' });
    for (let k = 0; k < 20; k++) items.push(mk({ type: 'photo', name: `${id} stop ${k}`, lat: 34 + t * 0.2 + k * 0.01, lon: 135 + k * 0.01, tripId: id, date: addDay(s0, k % 4), order: Math.floor(k / 4) + 1 }));
  }
  return { items, trips, routes };
}
