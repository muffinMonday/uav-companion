// Which Accommodation a trip sleeps in on a given night. Pure and deterministic: the one place that reads accommodation dates, shared by the route legs
// (route/legs.js) and the day pages (trips-ui.js).
//
// An Accommodation (type 'hotel') is checked in on its `date` and out on its `endDate`. The checkout date is not a night of the stay: a stay from the 1st to the 4th
// covers the nights of the 1st, 2nd and 3rd. With no end date (or one on or before the check-in) it is a single night. With no check-in date it covers no night at all.
//
// A day of the itinerary starts from the hotel of the night BEFORE it and ends at the hotel of ITS OWN night, so the two can differ on a day of hotel transfer.
//
// When several stays cover one night, nothing is guessed from array order: a valid choice of the person (`picks`, the trip's `hotelPicks`: night -> marker id) wins; with no
// choice, one stay is the answer and several are "ambiguous" (no hotel leg is drawn for that night until it is decided). A choice naming a marker that is gone, is not
// an Accommodation of the trip or does not cover that night is ignored (it is stale), so it can never draw a leg to the wrong place.
import { addDays } from './dates.js';

/** The nights of a stay as { first, last } (inclusive night dates), or null when it is no Accommodation or has no check-in date. */
export function stayNights(h) {
  if (!h || h.type !== 'hotel' || !h.date) return null;
  return { first: h.date, last: h.endDate && h.endDate > h.date ? addDays(h.endDate, -1) : h.date };
}

// a fixed order for the candidates (never the array order): check-in date, creation time, id
const byStay = (a, b) => a.date.localeCompare(b.date) || String(a.created).localeCompare(String(b.created)) || String(a.id).localeCompare(String(b.id));

/** The Accommodations of the trip that cover this night, in a fixed order. */
export function hotelsForNight(items, tripId, night) {
  return items.filter((h) => {
    if (h.tripId !== tripId) return false;
    const s = stayNights(h);
    return !!s && s.first <= night && night <= s.last;
  }).sort(byStay);
}

const own = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);

/**
 * Who the trip sleeps with on `night`: { night, state, hotel, candidates, stale }.
 * state: 'none' (no stay covers it: no hotel leg), 'single' (one stay), 'chosen' (several stays, the person picked one that is valid),
 * 'ambiguous' (several stays and no valid pick: `hotel` is null). `stale`: a pick is stored for this night but no longer valid.
 */
export function resolveNight(items, tripId, night, picks) {
  const candidates = hotelsForNight(items, tripId, night);
  const pick = own(picks, night) ? picks[night] : undefined;
  const picked = typeof pick === 'string' ? candidates.find((h) => h.id === pick) : undefined;
  const stale = pick !== undefined && !picked;
  if (picked) return { night, state: candidates.length > 1 ? 'chosen' : 'single', hotel: picked, candidates, stale: false };
  if (candidates.length === 1) return { night, state: 'single', hotel: candidates[0], candidates, stale };
  if (candidates.length > 1) return { night, state: 'ambiguous', hotel: null, candidates, stale };
  return { night, state: 'none', hotel: null, candidates, stale };
}

/** The two hotels of a day: `depart` (the night before: where the morning starts) and `ret` (its own night: where the evening ends). */
export function dayHotels(items, tripId, date, picks) {
  return { depart: resolveNight(items, tripId, addDays(date, -1), picks), ret: resolveNight(items, tripId, date, picks) };
}

/**
 * The trip's picks after the person chose `hotelId` for `night` (null: "Not decided"). Picks that are no longer valid are dropped on the way, so the stored
 * object stays small and never keeps a choice for a hotel that was deleted or moved. Returns undefined when nothing is left (the field is then not stored).
 */
export function nextPicks(items, tripId, picks, night, hotelId) {
  const out = {};
  for (const n of Object.keys(picks ?? {})) {
    if (n === night) continue;
    if (resolveNight(items, tripId, n, picks).hotel?.id === picks[n] && hotelsForNight(items, tripId, n).length > 1) out[n] = picks[n];
  }
  if (hotelId && hotelsForNight(items, tripId, night).some((h) => h.id === hotelId)) out[night] = hotelId;
  const keys = Object.keys(out).sort(); // the same object whatever order the choices were made in
  return keys.length ? Object.fromEntries(keys.map((k) => [k, out[k]])) : undefined;
}
