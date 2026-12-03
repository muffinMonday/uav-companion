// Itinerary legs: which directed hops between stops are drawn on the map. Pure functions, no map or storage.
// This is the sequencing that poi-ui.js used to do inline (chain of a day, overnight links through a hotel); routing never changes it,
// it only changes the geometry, distance and duration of a leg.
import { isMain, stopNumbers, byItinerary } from '../poi.js';
import { addDays } from '../dates.js';
import { resolveNight, dayHotels } from '../hotel-nights.js';

/**
 * The stops of one trip on one date, joined in stop order, as the trips screen numbers them: an Accommodation that has a stop number (the day it is
 * checked in) is a stop of the chain, so a day that goes airport, hotel, street is drawn airport > hotel > street. The Home marker is never part of it,
 * and neither is an Accommodation with no stop number (older data): that one is drawn only as an overnight link.
 */
export function chainOf(items, tripId, date, nums = stopNumbers(items)) {
  // a stop with no stored order still has an effective stop number (poi.js stopNumbers), so it can never drop out of the chain and silently suppress its legs
  return items.filter((i) => i.tripId === tripId && i.date === date && isMain(i) && nums.has(i.id)).sort(byItinerary);
}

/** The days of a trip that have stops, in order. */
export const stopDates = (items, tripId, nums = stopNumbers(items)) => [...new Set(items.filter((i) => i.tripId === tripId && i.date && isMain(i) && nums.has(i.id) && i.type !== 'hotel').map((i) => i.date))].sort();

/**
 * Endpoint-aware duplicate rule for the automatic hotel legs of a day's chain: the morning leg is skipped only when the hotel IS the first stop (no hotel to hotel),
 * the evening leg only when it IS the last stop. A hotel that sits earlier or later in the chain (checked in mid-day) is still linked at the other end.
 */
export const hotelNeeded = (chain, hotel, end) => !!hotel && chain.length > 0 && chain[end === 'from' ? 0 : chain.length - 1].id !== hotel.id;

const end = (m) => ({ id: m.id, lat: m.lat, lon: m.lon });
/**
 * One directed leg. `bold`: the selected marker's own legs; `overnight`: a link between days (through a hotel or straight to the next day);
 * `hotel`: 'from' or 'to' for an automatic leg out of or back to the hotel of the night (a label for the renderer only: it is not part of the leg's route identity).
 */
export function makeLeg(a, b, tripId, { bold = false, overnight = false, hotel } = {}) {
  return { id: `${a.id}>${b.id}`, tripId: tripId ?? null, from: end(a), to: end(b), bold, overnight, ...(hotel ? { hotel } : {}) };
}

/** Legs between consecutive stops of a chain; those into and out of `selId` are bold. */
export function chainLegs(chain, selId, tripId) {
  const out = [];
  for (let i = 1; i < chain.length; i++) out.push(makeLeg(chain[i - 1], chain[i], tripId, { bold: !!selId && (chain[i - 1].id === selId || chain[i].id === selId) }));
  return out;
}

/**
 * The automatic hotel legs of one day, from the chain of its main stops (never stored, never a stop): `depart` is the hotel of the night before to the first stop,
 * `ret` the last stop to the hotel of the day's own night. Either is null when there is no chain, no single hotel for that night (none, or several with no valid
 * choice: see hotel-nights.js), or the hotel is itself that end of the chain (see `hotelNeeded`: a hotel placed earlier or later among the stops does not suppress the other end).
 */
export function dayHotelLegs(items, tripId, date, chain, picks, opts = {}) {
  if (!chain.length) return { depart: null, ret: null };
  const { depart: d, ret: r } = dayHotels(items, tripId, date, picks);
  const first = chain[0], last = chain[chain.length - 1];
  const depart = hotelNeeded(chain, d.hotel, 'from') ? makeLeg(d.hotel, first, tripId, { ...opts, overnight: true, hotel: 'from' }) : null;
  let ret = hotelNeeded(chain, r.hotel, 'to') ? makeLeg(last, r.hotel, tripId, { ...opts, overnight: true, hotel: 'to' }) : null;
  if (depart && ret && depart.id === ret.id) ret = null; // the same directed leg is never drawn twice
  return { depart, ret };
}

/**
 * The legs on show. `day`: a day shown from the trips screen (all thin, plus that day's hotel legs). `selected`: the chain of the selected marker's day plus its overnight links.
 * `it` is the selected marker (or null); `tripDrawn(tripId)` says whether the trip is on the map (a hidden trip draws nothing); `picksOf(tripId)` gives the trip's
 * chosen hotel per night (`hotelPicks`), for nights that more than one stay covers.
 */
export function selectionLegs({ items, it, shownDay, tripDrawn, picksOf = () => undefined }) {
  const day = [], selected = [], nums = stopNumbers(items);
  if (shownDay && tripDrawn(shownDay.tripId)) {
    const chain = chainOf(items, shownDay.tripId, shownDay.date, nums);
    if (chain.length >= 2) day.push(...chainLegs(chain, null, shownDay.tripId));
    const h = dayHotelLegs(items, shownDay.tripId, shownDay.date, chain, picksOf(shownDay.tripId));
    day.push(...[h.depart, h.ret].filter(Boolean));
  }
  if (!it?.tripId || !it.date || !tripDrawn(it.tripId)) return { day, selected };
  const tripId = it.tripId, picks = picksOf(tripId), chain = chainOf(items, tripId, it.date, nums);
  if (chain.length >= 2) selected.push(...chainLegs(chain, it.id, tripId));
  const dates = stopDates(items, tripId, nums);
  // a leg between days: never to itself, never twice
  const over = (a, b, hotel) => { if (a.id !== b.id && !selected.some((l) => l.id === `${a.id}>${b.id}`)) selected.push(makeLeg(a, b, tripId, { bold: true, overnight: true, hotel })); };
  const at = chain.findIndex((x) => x.id === it.id), di = dates.indexOf(it.date);
  const night = (d) => resolveNight(items, tripId, d, picks);
  // the first stop of a day follows the hotel of the night before (with no stay at all that night, the last stop of the day before)
  const arrivalInto = () => {
    const r = night(addDays(it.date, -1));
    if (r.hotel) over(r.hotel, it, 'from');
    else if (r.state === 'none' && di > 0) { const before = chainOf(items, tripId, dates[di - 1], nums); if (before.length) over(before[before.length - 1], it); }
  };
  if (it.type === 'hotel') {
    // the leg in from the last stop of the day it checks in, and out to the first stop of the day it checks out: only for the nights that resolve to this very stay
    if (at < 0) { const c = chainOf(items, tripId, it.date, nums); if (c.length && night(it.date).hotel?.id === it.id) over(c[c.length - 1], it, 'to'); }
    else if (at === 0 && di >= 0) arrivalInto(); // checked in first thing: it follows the night before (otherwise the chain already leads into it)
    if (at >= 0 && at < chain.length - 1 && night(it.date).hotel?.id === it.id && hotelNeeded(chain, it, 'to')) over(chain[chain.length - 1], it, 'to'); // checked in mid-day: the evening return is still drawn
    const morning = it.endDate && it.endDate > it.date ? it.endDate : addDays(it.date, 1);
    if (night(addDays(morning, -1)).hotel?.id === it.id) { const c = chainOf(items, tripId, morning, nums); if (c.length) over(it, c[0], 'from'); }
  } else if (at >= 0) {
    if (at === 0 && di >= 0) arrivalInto();
    // the last stop leads to its night's hotel (with no stay at all, the first stop of the next day); a hotel that is itself the last stop is the chain's own end, not linked again
    if (at === chain.length - 1 && di >= 0) {
      const r = night(it.date);
      if (r.hotel) { if (hotelNeeded(chain, r.hotel, 'to')) over(it, r.hotel, 'to'); }
      else if (r.state === 'none' && di < dates.length - 1) { const after = chainOf(items, tripId, dates[di + 1], nums); if (after.length) over(it, after[0]); }
    }
  }
  // a hotel leg of the selection is not drawn a second time as one of the day on show
  const dup = new Set(selected.filter((l) => l.hotel).map((l) => l.id));
  return { day: day.filter((l) => !l.hotel || !dup.has(l.id)), selected };
}
