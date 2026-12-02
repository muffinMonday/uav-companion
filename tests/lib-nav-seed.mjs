// Seed for the marker-navigation benchmark and suite: one trip that crosses countries, so Previous / Next goes from a Singapore stop to a Chengdu stop (4 600 km, a different
// PMTiles archive), from Sichuan to Hubei, to Shanghai, and between stops a few hundred metres apart. Road geometry (about 120 points a leg) is stored for every leg that
// stays inside one city, as the device would hold it after the first draw, so no route request is needed; the legs between cities fall back to a straight line.
// `big: true` adds a 12-day, 80-stop loop around Chengdu (many route legs on one day boundary) to measure large trips. Same seed every time.
import { routeKey } from '../supabase/functions/_shared/route-rules.js';
import { encodePolyline } from '../supabase/functions/_shared/route-polyline.js';
const rnd = (() => { let s = 777; return () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296; })();
const addDay = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

/** Stops in itinerary order: [name, lat, lon, dayIndex, type]. */
export const STOPS = [
  ['SG Marina Bay', 1.2834, 103.8607, 0, 'viewpoint'], ['SG Gardens', 1.2816, 103.8636, 0, 'photo'], ['SG Sentosa', 1.2494, 103.8303, 0, 'viewpoint'], ['SG Changi', 1.3644, 103.9915, 0, 'photo'],
  ['CD Wuhou', 30.6419, 104.0431, 1, 'photo'], ['CD Tianfu Square', 30.6598, 104.0633, 1, 'viewpoint'], ['CD Panda Base', 30.7378, 104.1478, 1, 'photo'],
  ['WH Yellow Crane', 30.5441, 114.3027, 2, 'viewpoint'], ['WH East Lake', 30.5528, 114.3715, 2, 'photo'],
  ['SH Bund', 31.2400, 121.4900, 3, 'viewpoint'], ['SH Yu Garden', 31.2272, 121.4920, 3, 'photo'],
];

export function build({ big = false } = {}) {
  const items = [], trips = [], routes = [];
  const START = '2026-12-05';
  trips.push({ id: 'asia', name: 'Singapore and China', country: 'SG', startDate: START, endDate: addDay(START, 3), description: 'Navigation benchmark', color: '#1a73e8', created: '2026-11-01T00:00:00.000Z' });
  let n = 0; const mk = (o) => ({ id: 'n' + (++n), note: '', created: new Date(Date.UTC(2026, 10, 1, 0, 0, n)).toISOString(), ...o });
  const byDay = new Map();
  STOPS.forEach(([name, lat, lon, d, type], i) => {
    const it = mk({ type, name, lat, lon, tripId: 'asia', date: addDay(START, d), order: i + 1 });
    items.push(it); (byDay.get(d) ?? byDay.set(d, []).get(d)).push(it);
  });
  items.unshift({ id: 'home', type: 'residence', name: 'Home', note: '', lat: 1.3, lon: 103.8, created: '2026-10-01T00:00:00.000Z' });
  const road = (a, b, pts = 120) => {
    const out = [];
    for (let k = 0; k < pts; k++) { const f = k / (pts - 1); out.push([a.lat + (b.lat - a.lat) * f + Math.sin(f * 30) * 0.0008 * Math.sin(f * Math.PI), a.lon + (b.lon - a.lon) * f + Math.cos(f * 27) * 0.0008 * Math.sin(f * Math.PI)]); }
    out[0] = [a.lat, a.lon]; out[pts - 1] = [b.lat, b.lon];
    const leg = { from: { id: a.id, lat: a.lat, lon: a.lon }, to: { id: b.id, lat: b.lat, lon: b.lon } };
    routes.push({ key: routeKey(leg), geometry: encodePolyline(out), distanceM: Math.round(Math.hypot((b.lat - a.lat) * 110540, (b.lon - a.lon) * 111320 * Math.cos(a.lat * Math.PI / 180))), durationS: 900, t: Date.now() });
  };
  for (const day of byDay.values()) for (let i = 1; i < day.length; i++) road(day[i - 1], day[i]);
  if (big) { // 12 days x ~7 stops around Chengdu, with a road for every leg
    trips.push({ id: 'big', name: 'Chengdu loop', country: 'CN', startDate: addDay(START, 10), endDate: addDay(START, 21), description: '', color: '#e91e63', created: '2026-11-02T00:00:00.000Z' });
    for (let d = 0; d < 12; d++) {
      const chain = [];
      for (let s = 0; s < 7; s++) {
        const it = mk({ type: s % 3 ? 'photo' : 'viewpoint', name: `Loop D${d + 1} stop ${s + 1}`, lat: +(30.55 + d * 0.015 + s * 0.012 + rnd() * 0.004).toFixed(5), lon: +(103.95 + (s % 2 ? 0.05 : 0.01) + d * 0.01 + rnd() * 0.01).toFixed(5), tripId: 'big', date: addDay(START, 10 + d), order: s + 1 });
        items.push(it); chain.push(it);
      }
      for (let i = 1; i < chain.length; i++) road(chain[i - 1], chain[i], 300);
    }
  }
  return { items, trips, routes };
}
