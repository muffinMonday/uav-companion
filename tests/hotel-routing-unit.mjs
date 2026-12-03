// Automatic hotel departure and return legs: the hotel-night resolver (src/hotel-nights.js), the legs it adds to a day and to a selection (src/route/legs.js), the per-night
// choice where stays overlap (kept in the trip: poi.js, sharedtrip/core.js) and the way those legs share the existing route cache and request de-duplication.
// No browser, no network.
import { stayNights, hotelsForNight, resolveNight, dayHotels, nextPicks } from '../src/hotel-nights.js';
import { selectionLegs, chainOf, makeLeg } from '../src/route/legs.js';
import { createRouter } from '../src/route/router.js';
import { routeKey, PROFILE_WALK } from '../src/route/identity.js';
import { encodePolyline } from '../src/route/polyline.js';
import { isWalk } from '../src/route/result.js';
import { stopNumbers, sanitizeTrip, toGeoJSON, parseGeoJSON, createStore } from '../src/poi.js';
import { tripToDoc, mergeRecord } from '../src/sharedtrip/core.js';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);

const T = 't1';
let n = 0;
const D = (k) => `2026-12-${String(k).padStart(2, '0')}`; // Day k of a trip that starts on 1 Dec
// stops and hotels all within a few km of each other (a drivable, walkable neighbourhood)
const stop = (id, day, order, o = {}) => ({ id, type: 'photo', name: id, tripId: T, date: D(day), order, lat: 30.60 + (n % 7) / 200, lon: 114.30 + (n++ % 5) / 200, created: `2026-11-01T00:00:${String(n).padStart(2, '0')}Z`, ...o });
const hotel = (id, from, to, o = {}) => ({ id, type: 'hotel', name: id, tripId: T, date: from ? D(from) : undefined, endDate: to ? D(to) : undefined, lat: 30.58 + (n % 3) / 100, lon: 114.28 + (n++ % 4) / 100, created: `2026-11-02T00:00:${String(n).padStart(2, '0')}Z`, ...o });
const drawn = () => true;
const ids = (legs) => legs.map((l) => l.id).join(' ');
const dayOf = (items, k, picks) => selectionLegs({ items, it: null, shownDay: { tripId: T, date: D(k) }, tripDrawn: drawn, picksOf: () => picks }).day;
const selOf = (items, id, picks, shownDay = null) => selectionLegs({ items, it: items.find((x) => x.id === id), shownDay, tripDrawn: drawn, picksOf: () => picks });
const hotelIds = (legs) => ids(legs.filter((l) => l.hotel));

// ---------- the nights of a stay: check-in counts, checkout does not
{
  const h = hotel('H', 1, 4);
  ok(JSON.stringify(stayNights(h)) === JSON.stringify({ first: D(1), last: D(3) }), 'a stay from Day 1 to Day 4 covers the nights of Days 1, 2 and 3');
  const at = (k) => hotelsForNight([h], T, D(k)).length;
  ok(at(1) === 1 && at(2) === 1 && at(3) === 1 && at(4) === 0 && at(0) === 0, 'the check-in night and the middle nights are covered; the checkout date and the day before check-in are not');
  ok(JSON.stringify(stayNights(hotel('S', 2))) === JSON.stringify({ first: D(2), last: D(2) }), 'a stay with no end date is a single night');
  ok(stayNights(hotel('E', 2, 2)).last === D(2) && stayNights(hotel('E2', 3, 2)).last === D(3), 'an end date on or before the check-in is a single night too');
  ok(stayNights(hotel('N', null, 4)) === null && hotelsForNight([hotel('N', null, 4)], T, D(2)).length === 0, 'no check-in date: no night, never an automatic leg');
  ok(stayNights(stop('x', 1, 1)) === null && hotelsForNight([hotel('O', 1, 3, { tripId: 'other' })], T, D(1)).length === 0, 'a marker that is not an Accommodation, or one of another trip, covers nothing');
}

// ---------- the reported stay: Day 1 check-in to Day 4 checkout
{
  const items = [hotel('H', 1, 4), stop('a1', 1, 1), stop('b1', 1, 2), stop('a2', 2, 1), stop('b2', 2, 2), stop('a3', 3, 1), stop('b3', 3, 2), stop('a4', 4, 1), stop('b4', 4, 2)];
  const before = JSON.stringify(items), numsBefore = JSON.stringify([...stopNumbers(items)]);
  ok(hotelIds(dayOf(items, 1)) === 'b1>H', 'Day 1: last stop to the hotel (nothing before the first night)');
  ok(hotelIds(dayOf(items, 2)) === 'H>a2 b2>H' && hotelIds(dayOf(items, 3)) === 'H>a3 b3>H', 'Days 2 and 3: hotel to the first stop, last stop to the hotel');
  ok(hotelIds(dayOf(items, 4)) === 'H>a4', 'Day 4 (checkout): hotel to the first stop, no return');
  ok(ids(dayOf(items, 2)) === 'a2>b2 H>a2 b2>H', 'the day on show draws its own chain and then the two hotel legs');
  const l = dayOf(items, 2).filter((x) => x.hotel);
  ok(l[0].hotel === 'from' && l[1].hotel === 'to' && l.every((x) => x.overnight && !x.bold), 'a morning leg is "from", an evening leg "to"; both are thin overnight links');
  ok(l[0].from.id === 'H' && l[0].to.id === 'a2' && l[1].from.id === 'b2' && l[1].to.id === 'H', 'directions are kept: out of the hotel in the morning, back into it in the evening');
  ok(JSON.stringify(items) === before && JSON.stringify([...stopNumbers(items)]) === numsBefore && stopNumbers(items).size === 8, 'no hotel stop is created: the markers and the stop numbers are untouched');
  ok(dayOf(items, 5).length === 0 && dayOf([hotel('H', 1, 4)], 2).length === 0, 'an empty day has no legs at all, hotel or not');
}

// ---------- selected-marker routing
{
  const items = [hotel('H', 1, 4), stop('a2', 2, 1), stop('m2', 2, 2), stop('b2', 2, 3)];
  ok(ids(selOf(items, 'a2').selected) === 'a2>m2 m2>b2 H>a2' && selOf(items, 'a2').selected[2].hotel === 'from', 'the first stop of a day: its chain and the morning leg from the hotel');
  ok(ids(selOf(items, 'b2').selected) === 'a2>m2 m2>b2 b2>H' && selOf(items, 'b2').selected[2].hotel === 'to', 'the last stop: its chain and the evening leg to the hotel');
  ok(ids(selOf(items, 'm2').selected) === 'a2>m2 m2>b2', 'a middle stop shows neither hotel leg (as before)');
  const one = [hotel('H', 1, 4), stop('s2', 2, 1)];
  ok(ids(selOf(one, 's2').selected) === 'H>s2 s2>H', 'a single-stop day: out of the hotel and back, two different legs');
  ok(ids(selOf(one, 's2', undefined, { tripId: T, date: D(2) }).day) === '', 'the day on show leaves out the hotel legs the selection already draws (no leg is drawn twice)');
  ok(ids(selOf(items, 'm2', undefined, { tripId: T, date: D(2) }).day) === 'a2>m2 m2>b2 H>a2 b2>H', 'for a middle stop the day on show still has both hotel legs');
  const h = selOf(items, 'H');
  ok(ids(h.selected) === '', 'a selected hotel with no stops on the days it bridges draws nothing');
  const h2 = [hotel('H', 1, 3), stop('a1', 1, 1), stop('b1', 1, 2), stop('a3', 3, 1), stop('b3', 3, 2)];
  ok(ids(selOf(h2, 'H').selected) === 'a1>b1 b1>H H>a3' && selOf(h2, 'H').selected.filter((x) => x.hotel).map((x) => x.hotel).join() === 'to,from', 'a selected hotel: the leg in from the last stop of its check-in day and out to the first stop of its checkout day');
  const side = [hotel('H', 1, 4), stop('a2', 2, 1), stop('b2', 2, 2), stop('q', 2, 9, { isSub: true })];
  ok(ids(dayOf(side, 2)) === 'a2>b2 H>a2 b2>H' && ids(selOf(side, 'q').selected) === 'a2>b2', 'Side Quests are never the first or last stop of a hotel leg, and a selected Side Quest draws no hotel leg');
  const late = [hotel('H', 1, 4), stop('a2', 2, 1), stop('q', 2, 5, { isSub: true })];
  ok(hotelIds(dayOf(late, 2)) === 'H>a2 a2>H', 'a day whose only main stop has a Side Quest after it still returns from that main stop');
}

// ---------- hotel transfers, nested and overlapping stays
{
  const items = [hotel('A', 1, 3), hotel('B', 3, 5), stop('a2', 2, 1), stop('b2', 2, 2), stop('a3', 3, 1), stop('b3', 3, 2), stop('a4', 4, 1), stop('b4', 4, 2)];
  ok(hotelIds(dayOf(items, 3)) === 'A>a3 b3>B', 'a transfer day leaves the hotel of the night before and returns to the hotel of its own night');
  ok(hotelIds(dayOf(items, 2)) === 'A>a2 b2>A' && hotelIds(dayOf(items, 4)) === 'B>a4 b4>B', 'the days around it use their own hotel');
  ok(JSON.stringify(dayHotels(items, T, D(3)).depart.hotel.id + dayHotels(items, T, D(3)).ret.hotel.id) === '"AB"', 'dayHotels agrees: morning A, evening B');
  ok(hotelIds(selOf(items, 'a3').selected) === 'A>a3' && hotelIds(selOf(items, 'b3').selected) === 'b3>B', 'selecting the first or last stop of the transfer day shows the matching hotel');

  const nested = [hotel('L', 1, 5), hotel('M', 2, 4), stop('a1', 1, 1), stop('a2', 2, 1), stop('b2', 2, 2), stop('a3', 3, 1), stop('b3', 3, 2)];
  const r = (k, p) => resolveNight(nested, T, D(k), p);
  ok(r(1).state === 'single' && r(1).hotel.id === 'L' && r(4).state === 'single' && r(4).hotel.id === 'L', 'a nested stay: the nights only the long stay covers are unambiguous');
  ok(r(2).state === 'ambiguous' && r(2).hotel === null && r(2).candidates.map((h) => h.id).join() === 'L,M', 'the nights both cover are ambiguous, with both candidates listed in a fixed order');
  ok(hotelIds(dayOf(nested, 1)) === 'a1>L', 'the unambiguous night still draws its hotel leg');
  ok(hotelIds(dayOf(nested, 2)) === 'L>a2' && hotelIds(dayOf(nested, 3)) === '', 'an ambiguous night draws nothing: Day 2 keeps only the morning leg (night 1 is clear), Day 3 has neither (nights 2 and 3 are ambiguous)');
  ok(ids(dayOf(nested, 2)).includes('a2>b2') && ids(dayOf(nested, 3)) === 'a3>b3', 'stop-to-stop routing is unaffected by the ambiguity');
  const picks = { [D(2)]: 'M', [D(3)]: 'L' };
  ok(r(2, picks).state === 'chosen' && r(2, picks).hotel.id === 'M', 'a valid explicit choice resolves the night');
  ok(hotelIds(dayOf(nested, 2, picks)) === 'L>a2 b2>M' && hotelIds(dayOf(nested, 3, picks)) === 'M>a3 b3>L', 'the chosen hotel is used for the evening of that night and the morning after it');
  const swapped = nested.slice().reverse();
  ok(resolveNight(swapped, T, D(2)).candidates.map((h) => h.id).join() === 'L,M' && resolveNight(swapped, T, D(2)).state === 'ambiguous', 'the order of the markers in the array never decides anything');
  const twin = [hotel('P', 1, 3), hotel('Q', 1, 3), stop('a1', 1, 1)];
  ok(resolveNight(twin, T, D(1)).state === 'ambiguous' && hotelIds(dayOf(twin, 1)) === '' && resolveNight(twin, T, D(1), { [D(1)]: 'Q' }).hotel.id === 'Q', 'identical date ranges are ambiguous until one is chosen');
  const partial = [hotel('P', 1, 3), hotel('Q', 2, 4)];
  ok(resolveNight(partial, T, D(1)).state === 'single' && resolveNight(partial, T, D(2)).state === 'ambiguous' && resolveNight(partial, T, D(3)).state === 'single', 'partial overlap: only the shared night is ambiguous');
}

// ---------- choices: stale, edited, deleted, "Not decided"
{
  const base = [hotel('L', 1, 5), hotel('M', 2, 4), stop('a2', 2, 1), stop('b2', 2, 2)];
  const picks = { [D(2)]: 'M' };
  ok(resolveNight(base, T, D(2), picks).hotel.id === 'M', 'the choice is found by the stable marker id and the night');
  const gone = base.filter((x) => x.id !== 'M');
  ok(resolveNight(gone, T, D(2), picks).state === 'single' && resolveNight(gone, T, D(2), picks).hotel.id === 'L' && resolveNight(gone, T, D(2), picks).stale, 'a deleted hotel: its choice is ignored (stale) and the one remaining stay is used');
  const moved = base.map((x) => (x.id === 'M' ? { ...x, date: D(3), endDate: D(4) } : x));
  ok(resolveNight(moved, T, D(2), picks).hotel.id === 'L' && resolveNight(moved, T, D(2), picks).stale, 'a hotel whose dates no longer cover the night: the choice no longer applies');
  const three = [...base, hotel('N', 2, 3)];
  ok(resolveNight(three, T, D(2), { [D(2)]: 'ghost' }).state === 'ambiguous' && resolveNight(three, T, D(2), { [D(2)]: 'ghost' }).stale, 'a choice naming a marker that does not exist never selects anything');
  ok(resolveNight(three, T, D(2), { [D(2)]: 5 }).state === 'ambiguous' && resolveNight(three, T, D(2), { __proto__: { [D(2)]: 'M' } }).state === 'ambiguous', 'a malformed or inherited choice is ignored');
  ok(resolveNight(base.map((x) => (x.id === 'M' ? { ...x, type: 'photo' } : x)), T, D(2), picks).hotel.id === 'L', 'a marker turned into something that is not an Accommodation is not a candidate');
  ok(resolveNight(base.map((x) => (x.id === 'M' ? { ...x, tripId: 'elsewhere' } : x)), T, D(2), picks).hotel.id === 'L', 'a hotel moved to another trip is not a candidate');
  const edited = base.map((x) => (x.id === 'L' ? { ...x, date: D(2) } : x));
  ok(resolveNight(edited, T, D(2), picks).hotel.id === 'M', 'a choice still holds when the other stay is edited and the night stays ambiguous');
  ok(JSON.stringify(nextPicks(base, T, undefined, D(2), 'M')) === JSON.stringify({ [D(2)]: 'M' }), 'choosing a hotel stores it under its night');
  ok(nextPicks(base, T, picks, D(2), null) === undefined, '"Not decided" removes the choice (and the field with it when it was the last)');
  ok(nextPicks(base, T, undefined, D(2), 'ghost') === undefined && nextPicks(base, T, undefined, D(1), 'M') === undefined, 'a hotel that does not cover the night cannot be stored for it');
  ok(JSON.stringify(nextPicks(base, T, { [D(2)]: 'M', [D(9)]: 'old', [D(3)]: 'M' }, D(2), 'L')) === JSON.stringify({ [D(2)]: 'L', [D(3)]: 'M' }), 'saving a choice also drops the stale ones, and keeps the valid ones of other nights');
}

// ---------- hotels placed among the stops by hand
{
  const first = [hotel('H', 2, 4, { order: 1 }), stop('a2', 2, 2), stop('b2', 2, 3)];
  ok(chainOf(first, T, D(2)).map((x) => x.id).join() === 'H,a2,b2' && hotelIds(dayOf(first, 2)) === 'b2>H', 'a hotel that is the first stop of the day: the chain runs through it, no hotel-to-hotel departure, but the evening return from the last stop is still drawn');
  const first2 = [...first, stop('a3', 3, 1), stop('b3', 3, 2)];
  ok(hotelIds(dayOf(first2, 3)) === 'H>a3 b3>H', 'the next day uses the same hotel through hotel legs');
  const last = [hotel('H', 2, 4, { order: 3 }), stop('a2', 2, 1), stop('b2', 2, 2)];
  ok(chainOf(last, T, D(2)).map((x) => x.id).join() === 'a2,b2,H' && hotelIds(dayOf(last, 2)) === '' && ids(dayOf(last, 2)) === 'a2>b2 b2>H', 'a hotel that is the last stop: that leg is the chain\'s own; no second leg to the same hotel');
  ok(ids(selOf(last, 'H').selected).split(' ').length === new Set(ids(selOf(last, 'H').selected).split(' ')).size, 'a selection never holds the same leg twice');
  const mid = [hotel('H', 2, 4, { order: 2 }), stop('a2', 2, 1), stop('b2', 2, 3)];
  ok(ids(dayOf(mid, 2)) === 'a2>H H>b2 b2>H', 'a hotel placed between two stops keeps the order the person gave, and the evening return from the last stop is added');
  const A = [hotel('A', 1, 3), hotel('B', 3, 5, { order: 1 }), stop('a3', 3, 2), stop('b3', 3, 3)];
  ok(hotelIds(dayOf(A, 3)) === 'A>B b3>B', 'a transfer where the new hotel is the first stop of the day: out of the old hotel into it, and back to the new hotel in the evening');
  ok(selOf(A, 'B').selected.every((l) => l.from.id !== l.to.id), 'no leg of a hotel to itself');
}

// ---------- the hotel is already an earlier stop of the day (reported: D1 airport, check-in, attraction, shopping, dinner, then back to the hotel)
{
  const flat = (legs) => legs.map((l) => l.id);
  const noDup = (legs) => flat(legs).length === new Set(flat(legs)).size && legs.every((l) => l.from.id !== l.to.id);
  const day1 = [hotel('H', 1, 3, { order: 2 }), stop('arr', 1, 1), stop('att', 1, 3), stop('shop', 1, 4), stop('din', 1, 5)];
  ok(chainOf(day1, T, D(1)).map((x) => x.id).join() === 'arr,H,att,shop,din', 'setup: the hotel is D1·2 of five stops');
  ok(ids(dayOf(day1, 1)) === 'arr>H H>att att>shop shop>din din>H' && hotelIds(dayOf(day1, 1)) === 'din>H', 'hotel earlier in the chain: every ordinary leg is unchanged and the evening return din>H is added');
  const r = dayOf(day1, 1).find((l) => l.hotel);
  ok(r.hotel === 'to' && r.overnight && !r.bold && r.from.id === 'din' && r.to.id === 'H', 'the return is a thin overnight "to" leg, last stop into the hotel');
  ok(ids(selOf(day1, 'din').selected) === 'arr>H H>att att>shop shop>din din>H', 'selecting the last stop draws the chain and the same return');
  ok(ids(selOf(day1, 'din', undefined, { tripId: T, date: D(1) }).day) === 'arr>H H>att att>shop shop>din', 'the day on show does not draw the return a second time when the selection has it');
  ok(ids(selOf(day1, 'H').selected).includes('din>H') && noDup(selOf(day1, 'H').selected), 'selecting the hotel itself also shows the return, once');
  ok(!ids(selOf(day1, 'att').selected).includes('din>H'), 'a middle stop does not draw the return (as for any middle stop)');
  ok(noDup(dayOf(day1, 1)) && flat(dayOf(day1, 1)).length === 5, 'day: five distinct legs, none to itself, so a summary counts the return once');
  // next day: leaves from the same hotel (stay to Dec 3), hotel not in the chain
  const both = [...day1, stop('a2', 2, 1), stop('b2', 2, 2)];
  ok(hotelIds(dayOf(both, 2)) === 'H>a2 b2>H' && noDup(dayOf(both, 2)), 'the next day is unaffected: out of the hotel and back');
  // hotel last: no duplicate return; hotel first and only the hotel at the other end: no redundant departure
  const last = [hotel('H', 1, 3, { order: 3 }), stop('a1', 1, 1), stop('b1', 1, 2)];
  ok(hotelIds(dayOf(last, 1)) === '' && ids(selOf(last, 'b1').selected) === 'a1>b1 b1>H', 'hotel already last: no second return; the selected last stop shows the chain leg only');
  const first = [hotel('H', 1, 3, { order: 1 }), stop('a1', 1, 2), stop('b1', 1, 3)];
  ok(hotelIds(dayOf(first, 1)) === 'b1>H' && !ids(selOf(first, 'a1').selected).includes('H>H'), 'hotel already first: no hotel-to-hotel departure');
  const prev = [hotel('H', 1, 2), stop('a1', 1, 1), stop('b1', 1, 2), hotel('G', 2, 4, { order: 1 }), stop('a2', 2, 2), stop('b2', 2, 3)];
  ok(hotelIds(dayOf(prev, 2)) === 'H>G b2>G', 'a stay checked in first thing the next day still departs from the previous hotel');
  // the hotel appears later in the chain but is not first: the morning departure is kept
  const later = [hotel('H', 1, 2), stop('a1', 1, 1), stop('b1', 1, 2), hotel('G', 2, 4, { order: 2 }), stop('a2', 2, 1), stop('b2', 2, 3)];
  ok(hotelIds(dayOf(later, 2)) === 'H>a2 b2>G', 'a hotel later in the chain does not suppress the morning departure');
}

// ---------- no explicit hotel stop, transfers, ambiguity, selection against day, no duplicates
{
  const plain = [hotel('H', 1, 3), stop('a1', 1, 1), stop('b1', 1, 2), stop('a2', 2, 1), stop('b2', 2, 2)];
  ok(hotelIds(dayOf(plain, 1)) === 'b1>H' && hotelIds(dayOf(plain, 2)) === 'H>a2 b2>H', 'a hotel that is not a stop: automatic connections as before');
  // transfer on Day 2: night 1 at A, night 2 at B (B has an order, so it is also a stop of the day)
  const tr = [hotel('A', 1, 2), hotel('B', 2, 4, { order: 2 }), stop('a2', 2, 1), stop('b2', 2, 3)];
  const t = dayOf(tr, 2).filter((l) => l.hotel).map((l) => `${l.hotel}:${l.id}`).join(' ');
  ok(t === 'from:A>a2 to:b2>B', 'transfer day: out of the previous night\'s hotel, back to the current night\'s hotel (also an earlier stop)');
  // ambiguous: two overlapping stays, no pick, the affected connection is omitted; a pick restores it
  const amb = [hotel('H', 1, 4), hotel('G', 1, 4), stop('a2', 2, 1), stop('b2', 2, 2)];
  ok(hotelIds(dayOf(amb, 2)) === '' && ids(selOf(amb, 'b2').selected) === 'a2>b2', 'overlapping stays with no pick: no hotel leg, day or selection');
  ok(hotelIds(dayOf(amb, 2, { [D(2)]: 'G' })) === 'b2>G', 'a pick for that night restores the connection for its night only');
  const ambIn = [hotel('H', 1, 4, { order: 1 }), hotel('G', 1, 4), stop('a1', 1, 2), stop('b1', 1, 3)];
  ok(hotelIds(dayOf(ambIn, 1)) === '', 'ambiguous night: still no return even with one candidate earlier in the chain');
  // consistency: whatever the day draws for the last stop is what selecting it draws
  const day1 = [hotel('H', 1, 3, { order: 2 }), stop('arr', 1, 1), stop('att', 1, 3), stop('din', 1, 4)];
  const full = new Set(dayOf(day1, 1).map((l) => l.id)), sel = selOf(day1, 'din').selected;
  ok(sel.every((l) => full.has(l.id)) && full.size === sel.length, 'selected-marker routing and full-day routing draw the same legs for the last stop');
  // the same directed leg is never produced twice (transfer where the departure and return coincide)
  const same = [hotel('A', 1, 2), hotel('B', 2, 3, { order: 1 }), stop('x', 2, 2), hotel('C', 1, 9, { tripId: 'other' })];
  const sh = dayOf(same, 2); ok(new Set(sh.map((l) => l.id)).size === sh.length && sh.every((l) => l.from.id !== l.to.id), 'no duplicate leg ids and no self-referential leg on a transfer day');
  // no stored date: no automatic connection
  ok(hotelIds(dayOf([hotel('H', null, null, { order: 1 }), stop('a1', 1, 2)], 1)) === '', 'a hotel with no check-in date never draws an automatic leg');
}

// ---------- persistence: the choice is part of the trip
{
  const t = sanitizeTrip({ name: 'X', startDate: D(1), endDate: D(5), hotelPicks: { [D(2)]: 'M', 'not a date': 'x', [D(3)]: 7, [D(4)]: '', [D(5)]: 'y'.repeat(65) } });
  ok(JSON.stringify(t.hotelPicks) === JSON.stringify({ [D(2)]: 'M' }), 'a stored choice is validated: real dates mapped to marker ids, nothing else');
  ok(!('hotelPicks' in sanitizeTrip({ name: 'X', hotelPicks: [] })) && !('hotelPicks' in sanitizeTrip({ name: 'X', hotelPicks: 'x' })) && !('hotelPicks' in sanitizeTrip({ name: 'X' })), 'an empty or malformed field leaves the trip exactly as it was before the field existed');
  const store = createStore();
  const trip = store.addTrip({ name: 'Y', startDate: D(1), endDate: D(5) }).trip;
  store.updateTrip(trip.id, { hotelPicks: { [D(2)]: 'M' } });
  ok(JSON.stringify(store.getTrip(trip.id).hotelPicks) === JSON.stringify({ [D(2)]: 'M' }), 'the store keeps the choice');
  store.updateTrip(trip.id, { notes: 'unrelated edit' });
  ok(store.getTrip(trip.id).hotelPicks[D(2)] === 'M', 'an unrelated edit of the trip does not lose it');
  store.updateTrip(trip.id, { hotelPicks: undefined });
  ok(!('hotelPicks' in store.getTrip(trip.id)), 'clearing it removes the field');
  const doc = tripToDoc({ ...t, shared: { owner: true, ownerName: '' } });
  ok(JSON.stringify(doc.hotelPicks) === JSON.stringify({ [D(2)]: 'M' }) && !('shared' in doc), 'the choice travels in the shared trip document (cloud sync keeps the trip as it is)');
  const merged = mergeRecord({ id: 'a', name: 'X' }, { id: 'a', name: 'X', hotelPicks: { [D(2)]: 'M' }, updated: '2026-12-02T10:00:00Z' }, { id: 'a', name: 'X', updated: '2026-12-02T09:00:00Z' });
  ok(JSON.stringify(merged.hotelPicks) === JSON.stringify({ [D(2)]: 'M' }), 'a choice made on one device is merged into the shared trip');
  const gj = parseGeoJSON(JSON.stringify(toGeoJSON([], [t])));
  ok(JSON.stringify(gj.trips[0].hotelPicks) === JSON.stringify({ [D(2)]: 'M' }), 'export and import keep the choice');
  const store2 = createStore();
  store2.replaceAll([], [t]);
  ok(store2.getTrip(t.id).hotelPicks[D(2)] === 'M', 'restoring from the cloud copy keeps it');
}

// ---------- the routing infrastructure: same keys, same cache, no duplicate requests
{
  const items = [hotel('H', 1, 4), stop('a2', 2, 1), stop('b2', 2, 2)];
  const plain = (a, b) => makeLeg(items.find((x) => x.id === a), items.find((x) => x.id === b), T);
  const hl = dayOf(items, 2).filter((x) => x.hotel);
  ok(routeKey(hl[0]) === routeKey(plain('H', 'a2')) && routeKey(hl[1]) === routeKey(plain('b2', 'H')) && routeKey(hl[0], PROFILE_WALK) === routeKey(plain('H', 'a2'), PROFILE_WALK), 'the hotel purpose is not part of the route identity: same key, driving and walking, as a plain leg between the same two markers');
  ok(Object.keys(hl[0].from).sort().join() === 'id,lat,lon' && !('name' in hl[0].from), 'a hotel leg carries ids and coordinates only (no names reach a provider)');
  ok(!('hotel' in plain('H', 'a2')) && Object.keys(plain('H', 'a2')).sort().join() === 'bold,from,id,overnight,to,tripId', 'a leg that is not a hotel leg keeps exactly its old shape');

  const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const settle = async () => { for (let i = 0; i < 12; i++) await tick(); };
  const DEG = 1 / 111_320;
  const drive = (l) => ({ key: routeKey(l), from: l.from.id, to: l.to.id, geometry: encodePolyline([[l.from.lat, l.from.lon], [(l.from.lat + l.to.lat) / 2, (l.from.lon + l.to.lon) / 2 + 0.002], [l.to.lat, l.to.lon]]), points: 3, distance_m: 4200, duration_s: 600 });
  const walk = (l) => ({ key: routeKey(l, PROFILE_WALK), profile: PROFILE_WALK, from: l.from.id, to: l.to.id, geometry: encodePolyline([[l.from.lat + 0 * DEG, l.from.lon], [(l.from.lat + l.to.lat) / 2, (l.from.lon + l.to.lon) / 2 + 0.002], [l.to.lat, l.to.lon]]), points: 3, distance_m: 4800, duration_s: 3600 });
  const setup = (behaviour) => {
    const calls = [];
    const router = createRouter({ storage: mem(), now: () => 1_000_000, onChange: () => {}, maxConcurrent: 2 });
    router.setBackend({ signedIn: () => true, invoke: async (body) => { calls.push(body); await tick(); const r = behaviour({ from: body.from, to: body.to }, body); if (r instanceof Error) throw r; return r; }, fetchShared: async () => [] });
    return { router, calls };
  };

  // the day on show and the selected marker ask for overlapping legs: each distinct leg is requested once
  let s = setup((l) => ({ source: 'provider', route: drive(l) }));
  const day = dayOf(items, 2), sel = selOf(items, 'a2', undefined, { tripId: T, date: D(2) });
  s.router.ensure(day); s.router.ensure(sel.selected); s.router.ensure(day); s.router.ensure([...day, ...sel.selected, ...sel.day]);
  await settle();
  const distinct = new Set([...day, ...sel.selected, ...sel.day].map((l) => routeKey(l)));
  ok(s.calls.length === distinct.size && s.calls.length === 3, 'a day and a selection that share legs make one request per distinct leg (a to b, hotel to a, b to hotel)');
  ok(day.every((l) => s.router.resolve(l).result.state === 'road' && s.router.resolve(l).result.profile === 'driving-car' && !s.router.resolve(l).pending), 'every leg, hotel legs included, resolves to a driving road');
  s.router.ensure(day); s.router.ensure(sel.selected); for (let i = 0; i < 10; i++) { s.router.resolve(day[1]); s.router.ensure(day); } await settle();
  ok(s.calls.length === 3, 'switching tabs or reselecting a marker (the same legs again) asks for nothing');
  ok(s.router.resolve(plain('H', 'a2')).result.state === 'road' && s.router.resolve(plain('H', 'a2')).result.key === routeKey(hl[0]), 'a plain leg between the same markers reuses the road cached for the hotel leg');

  // a cached road for a leg a person created before is reused by the hotel leg
  const t = setup((l) => ({ source: 'provider', route: drive(l) }));
  t.router.ensure([plain('H', 'a2')]); await settle();
  t.router.ensure(dayOf(items, 2)); await settle();
  ok(t.calls.length === 3 && t.calls.filter((c) => c.from.id === 'H' && c.to.id === 'a2').length === 1, 'a hotel leg whose road is already cached is not requested again');

  // walking: the same hierarchy as for any leg
  const w = setup((l) => ({ source: 'provider', route: walk(l) })); // the route function owns the hierarchy: it answers with the walking route where driving is impossible
  w.router.ensure(dayOf(items, 2)); await settle(); w.router.ensure(dayOf(items, 2)); await settle();
  ok(dayOf(items, 2).every((l) => isWalk(w.router.resolve(l).result) && !w.router.resolve(l).pending) && w.calls.length === 3, 'where driving is impossible, hotel legs resolve to walking routes exactly like other legs, one request each');
  // straight line: no route at all
  const f = setup(() => Object.assign(new Error('x'), { code: 'no_route' }));
  f.router.ensure(dayOf(items, 2)); await settle();
  ok(dayOf(items, 2).every((l) => f.router.resolve(l).result.state === 'fallback' && f.router.resolve(l).result.coords.length === 2), 'with no route at all a hotel leg is the direct straight line, drawn like any other fallback');
  const calls0 = f.calls.length; f.router.ensure(dayOf(items, 2)); await settle();
  ok(f.calls.length === calls0, 'and the refusal is remembered: no request storm');
  // signed out: hotel legs resolve to a drawable fallback and ask for nothing
  const off = createRouter({ storage: mem(), now: () => 1_000_000 });
  ok(dayOf(items, 2).every((l) => off.resolve(l).result.state === 'fallback') && (off.ensure(dayOf(items, 2)), true), 'without a backend the legs are straight lines and nothing is requested');

  // moving a stop or the hotel, or reordering, changes the keys of exactly the affected legs
  const keys = (list) => dayOf(list, 2).filter((x) => x.hotel).map((l) => routeKey(l));
  const k0 = keys(items);
  const movedStop = items.map((x) => (x.id === 'a2' ? { ...x, lat: x.lat + 0.01 } : x));
  ok(keys(movedStop)[0] !== k0[0] && keys(movedStop)[1] === k0[1], 'moving the first stop re-routes the morning leg only');
  const movedHotel = items.map((x) => (x.id === 'H' ? { ...x, lat: x.lat + 0.01 } : x));
  ok(keys(movedHotel)[0] !== k0[0] && keys(movedHotel)[1] !== k0[1], 'moving the hotel re-routes both of its legs');
  const reordered = items.map((x) => (x.id === 'a2' ? { ...x, order: 3 } : x));
  ok(dayOf(reordered, 2).filter((x) => x.hotel).map((l) => `${l.from.id}>${l.to.id}`).join() === 'H>b2,a2>H', 'reordering the stops moves the hotel legs to the new first and last stop');
  const dated = items.map((x) => (x.id === 'H' ? { ...x, endDate: D(2) } : x));
  ok(hotelIds(dayOf(dated, 2)) === 'H>a2' && hotelIds(dayOf(items.map((x) => (x.id === 'H' ? { ...x, date: D(3), endDate: D(4) } : x)), 2)) === '', 'shortening or moving the stay removes the legs of the nights it no longer covers');
}
