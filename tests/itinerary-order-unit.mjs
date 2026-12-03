// Effective itinerary order: one source of truth (poi.js byItinerary / stopNumbers) for map badges, lists, the previous/next sequence and the legs of a day.
// Missing, duplicate and gapped `order` values, import, delete, reorder, move between days, multi-day Accommodation and Side Quests. No browser, no network.
import { stopNumbers, byItinerary, stopNo, sortForList, createStore } from '../src/poi.js';
import { tripSequence, planDays } from '../src/trips.js';
import { planMove } from '../src/reorder.js';
import { chainOf, stopDates, selectionLegs } from '../src/route/legs.js';
import { createRouter } from '../src/route/router.js';
import { fallbackFor } from '../src/route/result.js';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);
const T = 't1', D7 = '2026-11-16';
let n = 0;
const mk = (id, extra = {}) => ({ id, type: 'photo', name: id, note: '', tripId: T, date: D7, lat: 30 + n / 100, lon: 114 + n / 100, created: `2026-11-01T00:00:${String(n++).padStart(2, '0')}.000Z`, ...extra });
const ids = (xs) => xs.map((x) => x.id).join(' ');
const nums = (items) => { const m = stopNumbers(items); return items.map((i) => `${i.id}:${m.get(i.id) ?? '-'}`).join(' '); };
const drawn = () => true;
const trip = { id: T, startDate: '2026-11-10', endDate: '2026-11-20' };

// ---------- numbering: missing, duplicate and gapped orders
let items = [mk('a'), mk('b'), mk('c')]; // an import with no stop numbers at all
ok(nums(items) === 'a:1 b:2 c:3', 'no stored order: numbered 1..n by creation time (the bug: these showed a bare "D7")');
items = [mk('a', { order: 5 }), mk('b', { order: 2 }), mk('c', { order: 9 })];
ok(nums(items) === 'a:2 b:1 c:3', 'gapped orders (2, 5, 9) are numbered 1, 2, 3 in the stored order');
items = [mk('a', { order: 1 }), mk('b', { order: 1 }), mk('c', { order: 1 })];
ok(nums(items) === 'a:1 b:2 c:3', 'duplicate orders are broken by creation time, then id: deterministic');
const same = [mk('x'), mk('y')]; same[1].created = same[0].created;
ok(nums(same) === 'x:1 y:2' && nums([...same].reverse()) === 'y:2 x:1', 'equal creation times fall back to id, whatever the input order');
items = [mk('u1'), mk('a', { order: 2 }), mk('u2'), mk('b', { order: 1 })];
ok(nums(items) === 'u1:3 a:2 u2:4 b:1', 'numbered stops keep their order and come first; unnumbered ones follow in creation order');
ok(nums([mk('a', { order: 2 }), mk('b', { order: 1 })]) === 'a:2 b:1', 'a clean day is unchanged');

// ---------- what is not numbered
items = [
  mk('a', { order: 1 }), mk('s', { isSub: true, order: 7 }), mk('r', { type: 'residence' }), mk('h', { type: 'hotel', endDate: '2026-11-18' }),
  mk('hn', { type: 'hotel', order: 2, date: '2026-11-17' }), mk('nt', { tripId: undefined }), mk('nd', { date: undefined }), mk('other', { tripId: 'zz' }),
];
const m = stopNumbers(items);
ok(m.get('a') === 1 && !m.has('s') && !m.has('r') && !m.has('h') && !m.has('nt') && !m.has('nd'), 'Side Quests, the Home marker, an unnumbered Accommodation and markers with no trip or no date get no number');
ok(m.get('hn') === 1 && m.get('other') === 1, 'a numbered Accommodation is a stop of its check-in day; each trip and day counts from 1');
ok(stopNo(items[1], m) === undefined && stopNo(items[5], m) === undefined && stopNo({ ...items[5], order: 4 }, m) === 4, 'stopNo: a Side Quest never; a marker outside the trip keeps its stored order');
ok(stopNo(items[0], m) === 1 && stopNo(items[0]) === 1 && stopNo(mk('q'), new Map()) === undefined, 'stopNo falls back to the stored order, and to nothing');
const before = JSON.stringify(items);
stopNumbers(items); sortForList(items);
ok(JSON.stringify(items) === before, 'reading never changes the markers (no migration of stored data)');

// ---------- one order for badges, lists, sequence and legs
items = [mk('c', { order: 9 }), mk('n1'), mk('a', { order: 2 }), mk('n2'), mk('b', { order: 2 }), mk('s', { isSub: true }), mk('h', { type: 'hotel', order: 1 })];
const byNum = [...stopNumbers(items)].sort((p, q) => p[1] - q[1]).map(([id]) => id).join(' ');
const listOrder = sortForList(items.filter((i) => !i.isSub), 'date').map((x) => x.id).join(' ');
const seqOrder = ids(tripSequence(items, T));
const planOrder = ids(planDays(items, trip).days[6].stops.filter((x) => !x.isSub));
const chain = ids(chainOf(items, T, D7));
ok(byNum === 'h a b c n1 n2' && listOrder === byNum && seqOrder === byNum && planOrder === byNum && chain === byNum, 'badge numbers, the list, previous/next, the day plan and the route chain all agree');
ok(items.filter((i) => i.type !== 'hotel' || true).every((i) => !i.isSub || !stopNumbers(items).has(i.id)), 'a Side Quest is in none of them');

// ---------- legs: a stop with no order can no longer drop out of its day
const legsOf = (list, it) => selectionLegs({ items: list, it: list.find((x) => x.id === it), shownDay: null, tripDrawn: drawn }).selected.map((l) => l.id).join(' ');
items = [mk('a'), mk('b'), mk('c')];
ok(legsOf(items, 'b') === 'a>b b>c', 'unnumbered stops: every consecutive leg is there (before: none)');
ok(selectionLegs({ items, it: null, shownDay: { tripId: T, date: D7 }, tripDrawn: drawn }).day.map((l) => l.id).join(' ') === 'a>b b>c', 'a day shown from the trips screen has all its legs too');
items = [mk('a', { order: 1 }), mk('b'), mk('c', { order: 3 })];
ok(legsOf(items, 'a') === 'a>c c>b', 'numbered and unnumbered stops mixed: numbered ones first in their order, the unnumbered one follows, none is skipped');
items = [mk('a', { order: 3 }), mk('b', { order: 3 }), mk('c', { order: 8 })];
ok(legsOf(items, 'c') === 'a>b b>c' && stopDates(items, T).join() === D7, 'duplicate and gapped orders still give one chain');
// overnight / accommodation semantics are untouched
const day2 = '2026-11-17';
const stay = [mk('a'), mk('b'), mk('h', { type: 'hotel', date: D7, endDate: day2 }), mk('d', { date: day2 }), mk('e', { date: day2 })];
const sel = selectionLegs({ items: stay, it: stay[1], shownDay: null, tripDrawn: drawn }).selected;
ok(sel.map((l) => l.id).join(' ') === 'a>b b>h' && sel[1].overnight && !sel[0].overnight, 'an unnumbered Accommodation is still only an overnight link at the end of the day, never part of the chain');
ok(ids(chainOf(stay, T, D7)) === 'a b', 'the chain of the check-in day has no unnumbered Accommodation');
const out = selectionLegs({ items: stay, it: stay[3], shownDay: null, tripDrawn: drawn }).selected;
ok(out.map((l) => l.id).join(' ') === 'd>e h>d' && !out[0].overnight && out[1].overnight, 'the first stop of the next day (unnumbered) follows the hotel of the night before, then the day chain');

// ---------- add, delete, import, move between days, reorder: numbering follows, nothing stored is rewritten
const store = createStore();
const t = store.addTrip({ name: 'W', startDate: '2026-11-10', endDate: '2026-11-20' }).trip;
const add = (name, extra = {}) => store.add({ type: 'photo', name, lat: 30, lon: 114, tripId: t.id, date: D7, ...extra }).item;
const a = add('A'), b = add('B'), c = add('C');
const numsOf = (day = D7) => { const nm = stopNumbers(store.items()); return store.items().filter((i) => i.date === day).sort((p, q) => nm.get(p.id) - nm.get(q.id)).map((i) => `${i.name}${nm.get(i.id)}`).join(' '); };
ok([...numsOf().matchAll(/\d/g)].map((x) => x[0]).join() === '1,2,3' && stopNumbers(store.items()).size === 3, 'added stops are numbered 1, 2, 3 at once (no order is stored for them)');
const first = [...stopNumbers(store.items())].sort((p, q) => p[1] - q[1])[0][0];
store.remove(first);
ok(numsOf().split(' ').map((x) => x.slice(1)).join() === '1,2', 'deleting a stop closes the gap');
const imp = store.merge([{ id: 'imp1', type: 'photo', name: 'Imported', note: '', lat: 31, lon: 115, created: '2099-01-01T00:00:00.000Z', tripId: t.id, date: D7 }], []);
ok(stopNumbers(store.items()).get('imp1') === 3, 'an imported marker with no order is numbered after the others');
store.update('imp1', { date: '2026-11-18' });
ok(stopNumbers(store.items()).get('imp1') === 1 && numsOf().split(' ').length === 2, 'moved to another day it is renumbered there and the first day closes up');
const mem = store.items().filter((i) => i.date === D7);
const plan = planMove({ members: store.items().filter((i) => i.tripId === t.id), mode: 'date', movedId: mem[1].id, targetKey: D7, index: 0, trip: t, sides: new Map() });
ok(plan && (store.setMany(plan.items), stopNumbers(store.items()).get(mem[1].id) === 1 && stopNumbers(store.items()).get(mem[0].id) === 2), 'drag-to-reorder: the moved stop takes its new number and the others follow');
ok(!store.items().some((i) => i.date === D7 && i.order === undefined), 'reordering writes the stop numbers of its day (existing behaviour kept)');

// ---------- legs follow the order and coordinates (router keys), without asking for anything
const router = createRouter({ storage: null, now: () => 0 });
const L = (items2) => selectionLegs({ items: items2, it: items2[0], shownDay: null, tripDrawn: drawn }).selected;
const lines = [mk('a'), mk('b'), mk('c')];
const k1 = L(lines).map((l) => router.resolve(l).result.key);
ok(L(lines).every((l) => router.resolve(l).result.state === 'fallback'), 'every leg of unnumbered stops resolves to a drawable result');
const moved = lines.map((i) => (i.id === 'b' ? { ...i, lat: i.lat + 0.01 } : i));
const k2 = L(moved).map((l) => router.resolve(l).result.key);
ok(k1[0] !== k2[0] && k1[1] !== k2[1], 'moving a stop changes the identity of both its legs');
ok(fallbackFor(L(lines)[0]).coords.length === 2, 'and the fallback is the straight line between the two stops');
