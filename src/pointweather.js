// Automatic weather for a checked point (opt-in: the same "automatic weather" privacy switch as saved markers; see privacy.js).
// One request per distinct place: coordinates are rounded exactly as weather.js rounds them for every other request (about 1 km, or about 10 m when the
// visitor chose precise), so checking the same spot again, or one a few metres away, reuses the answer; a request already on its way is shared.
// The answer is kept in memory only (never stored, never exported) for 30 minutes and is dropped when automatic weather is switched off.
// It has the shape of a markerweather.js cache entry, so rainOutlook() and the marker window's wording work on it unchanged.
import { fetchSummaries, coord, wrapLon } from './weather.js';
import { getPrivacy, onPrivacyChange } from './privacy.js';

export const POINT_TTL_MS = 30 * 60 * 1000;
const MAX_KEPT = 24;
const kept = new Map();     // key -> { t, entry } (insertion order = oldest first)
const inflight = new Map(); // key -> Promise<entry>

export const pointKey = (lat, lon) => `${coord(lat)},${coord(wrapLon(lon))}`;
const fresh = (k) => { const h = kept.get(k); return h && Date.now() - h.t < POINT_TTL_MS ? h : null; };

/** The cached forecast summary for this place, or null (never requests anything). */
export const peekPointWeather = (lat, lon) => fresh(pointKey(lat, lon))?.entry ?? null;

/** Forgets everything held (also what happens when automatic weather is switched off). */
export function clearPointWeather() { kept.clear(); inflight.clear(); }
onPrivacyChange(() => { if (!getPrivacy().autoWeather) clearPointWeather(); });

/**
 * The forecast summary for the next hours at the point: { t, temp, wind, gust, n, start, tz, pp, pr, sf, sd }. Resolves from the cache or a shared request;
 * rejects when the service is busy or unreachable. Resolves null, without any request, when automatic weather is off.
 */
export function loadPointWeather(lat, lon) {
  if (!getPrivacy().autoWeather) return Promise.resolve(null);
  const k = pointKey(lat, lon);
  const hit = fresh(k);
  if (hit) return Promise.resolve(hit.entry);
  if (inflight.has(k)) return inflight.get(k);
  const p = fetchSummaries([{ id: 'point', lat, lon }]).then(([r]) => {
    const entry = { t: Date.now(), temp: r.temp, wind: r.wind, gust: r.gust, n: r.n, start: r.start, tz: r.tz, pp: r.pp, pr: r.pr, sf: r.sf, sd: r.sd };
    if (getPrivacy().autoWeather) { kept.delete(k); kept.set(k, { t: entry.t, entry }); while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value); } // switched off meanwhile: keep nothing
    return entry;
  }).finally(() => { inflight.delete(k); });
  inflight.set(k, p);
  return p;
}
