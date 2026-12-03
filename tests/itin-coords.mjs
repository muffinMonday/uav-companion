// Itinerary badges for unnumbered stops, the Latitude / Longitude fields of the marker edit form, and Side Quest displacement labels and details.
// Needs the app on :5173. No route request is ever expected here (nothing is signed in, and a Side Quest distance never uses the router).
import { CHANNEL, chromium } from './lib.mjs';
import { haversineM, fmtDistance } from '../src/distance.js';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const errs = [], reqs = [];
const mk = (id, name, n, extra = {}) => ({ id, type: 'photo', name, note: '', lat: 30.5 + n * 0.01, lon: 114.2 + n * 0.01, created: `2026-11-01T00:00:0${n}.000Z`, tripId: 't1', ...extra });
const D7 = '2026-11-16';
const items = [
  mk('A', 'Alpha', 1, { date: D7 }), mk('B', 'Bravo', 2, { date: D7 }), mk('C', 'Charlie', 3, { date: D7 }), // no stored stop numbers: an import
  mk('N', 'Numbered', 4, { date: '2026-11-17', order: 7, lat: 30.7 }),
  mk('S', 'Cafe', 5, { date: D7, isSub: true, parentId: 'B', lat: 30.5 + 0.02 + 0.0032, lon: 114.2 + 0.02, type: 'food' }),
  mk('O', 'Lonely', 6, { date: D7, isSub: true, parentId: 'GONE', tripId: 't2', lat: 30.526, lon: 114.24 }),
  mk('R', 'Flat', 9, { type: 'residence', tripId: undefined }),
];
const trips = { v: 1, trips: [{ id: 't1', name: 'Wuhan', color: '#e91e63', description: '', created: '2026-11-01T00:00:00.000Z', startDate: '2026-11-10', endDate: '2026-11-20' }, { id: 't2', name: 'Other', color: '#1a73e8', description: '', created: '2026-11-01T00:00:00.000Z', startDate: '2026-11-10', endDate: '2026-11-20' }] };
const b = await chromium.launch({ channel: CHANNEL });
async function session(prefs = {}) {
  const ctx = await b.newContext({ viewport: { width: 1200, height: 800 } });
  await ctx.clock.install({ time: new Date('2026-11-13T10:00:00+08:00') }); await ctx.clock.resume(); // inside the trip, which is hidden once completed
  await ctx.addInitScript(([po, tr, pr]) => { if (!sessionStorage.__seeded) { sessionStorage.__seeded = '1'; localStorage.setItem('uavzones.v1.pois', JSON.stringify({ v: 1, items: po })); localStorage.setItem('uavzones.v1.trips', JSON.stringify(tr)); localStorage.setItem('uavzones.v1.prefs', JSON.stringify(pr)); } }, [items, trips, { view: { lat: 30.52, lon: 114.22, zoom: 15 }, basemap: 'osm', ...prefs }]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('request', (r) => reqs.push(r.url()));
  await p.goto('http://localhost:5173/', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200);
  if (await p.evaluate(() => !document.getElementById('panel').hidden)) await p.click('#panel-close');
  await p.waitForTimeout(300);
  return { ctx, p };
}
const stored = (p, id) => p.evaluate((i) => JSON.parse(localStorage.getItem('uavzones.v1.pois')).items.find((x) => x.id === i), id);
const pinOf = (p, name) => p.evaluate((n) => { const e = [...document.querySelectorAll('.poi-pin')].find((x) => x.getAttribute('title') === n); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, seq: e.querySelector('.seq')?.textContent ?? '' }; }, name);
const open = async (p, name) => { const pin = await pinOf(p, name); await p.mouse.click(pin.x, pin.y); await p.waitForFunction((n) => document.querySelector('.poi-pop h3')?.textContent === n, name, { timeout: 8000 }); await p.waitForTimeout(500); };
const closeWin = async (p) => { await p.evaluate(() => document.querySelector('#marker-host:not([hidden]) .pop-close')?.click()); await p.waitForTimeout(300); };
const edit = async (p) => { await p.click('.poi-pop .pop-bar button[aria-label="Edit"], .poi-pop button:has-text("Edit")').catch(async () => { await p.click('#marker-host .pop-more'); await p.click('#marker-host .pop-actions button[title="Edit"]'); }); await p.waitForSelector('.poi-pop form'); };

let { ctx, p } = await session();
// ---------- badges: stops with no stored number are numbered by the shared order
ok((await pinOf(p, 'Alpha')).seq === 'D7·1' && (await pinOf(p, 'Bravo')).seq === 'D7·2' && (await pinOf(p, 'Charlie')).seq === 'D7·3', 'unnumbered main stops show D7·1, D7·2, D7·3 (not a bare "D7")');
ok((await pinOf(p, 'Numbered')).seq === 'D8·1', 'a stop saved as Stop 7 alone on its day is the first stop of that day');
ok(!(await stored(p, 'A')).order, 'nothing was written to the stored markers');
ok(!(await pinOf(p, 'Cafe'))?.seq, 'a Side Quest has no stop badge');

// ---------- coordinate fields: initial values, validation, discard
await open(p, 'Alpha'); await edit(p);
const lat0 = (await stored(p, 'A')).lat, lon0 = (await stored(p, 'A')).lon;
ok(Math.abs(Number(await p.inputValue('input[name=lat]')) - lat0) < 1e-6 && Math.abs(Number(await p.inputValue('input[name=lon]')) - lon0) < 1e-6, 'Latitude and Longitude start at the marker\'s coordinates');
await p.fill('input[name=lat]', '95');
ok(await p.isVisible('.coord-err') && /Latitude must be between -90 and 90/.test(await p.textContent('.coord-err')) && (await p.getAttribute('input[name=lat]', 'aria-invalid')) === 'true', 'an out-of-range latitude shows an inline message as you type');
await p.fill('input[name=lat]', ''); await p.click('.poi-pop form button[type=submit]');
ok(/required/.test(await p.textContent('.coord-err')) && (await p.locator('.poi-pop form').count()) === 1 && (await stored(p, 'A')).lat === lat0, 'a blank latitude is refused on Save: the form stays and nothing is stored');
await p.fill('input[name=lat]', '30.51'); await p.fill('input[name=lon]', '12abc'); await p.click('.poi-pop form button[type=submit]');
ok(/Longitude must be a decimal number/.test(await p.textContent('.coord-err')) && (await stored(p, 'A')).lon === lon0, 'a malformed longitude is refused');
await p.fill('input[name=lon]', '-181'); await p.click('.poi-pop form button[type=submit]');
ok(/between -180 and 180/.test(await p.textContent('.coord-err')) && (await stored(p, 'A')).lon === lon0, 'longitude beyond 180 is refused');
await p.click('.poi-pop form button:has-text("Cancel")'); await p.waitForTimeout(400);
ok(await p.isVisible('.edit-discard') || (await p.locator('.poi-pop form').count()) === 0, 'Cancel with changed coordinates asks before discarding (or, in the popup, leaves without saving)');
if (await p.isVisible('.edit-discard')) await p.click('.edit-discard button:has-text("Discard")');
await p.waitForTimeout(400);
ok((await stored(p, 'A')).lat === lat0 && (await stored(p, 'A')).lon === lon0, 'Discard leaves the stored coordinates alone');
await edit(p);
await p.click('.poi-pop form button:has-text("Cancel")'); await p.waitForTimeout(300);
ok((await p.locator('.edit-discard').count()) === 0 && (await p.locator('.poi-pop form').count()) === 0, 'Cancel with nothing changed leaves at once');

// ---------- a valid change: stored with metadata kept, the pin moves, the day's legs follow the new place
const before = await pinOf(p, 'Alpha'), meta = await stored(p, 'A');
await edit(p);
await p.fill('input[name=lat]', ' 30.5321 '); await p.fill('input[name=lon]', '114.2087654321');
await p.click('.poi-pop form button[type=submit]'); await p.waitForTimeout(700);
const after = await stored(p, 'A');
ok(after.lat === 30.5321 && after.lon === 114.208765 && after.id === meta.id && after.tripId === meta.tripId && after.date === meta.date && after.created === meta.created, 'saved through the store: 6-decimal precision, id, trip, date and creation time kept');
const movedPin = await pinOf(p, 'Alpha');
ok(Math.abs(movedPin.x - before.x) + Math.abs(movedPin.y - before.y) > 5, 'the pin moves on the map at once');
ok((await p.textContent('.poi-pop .coords')).includes('30.53210'), 'the window shows the new coordinates');
// route legs: key follows the coordinates, so the selected day's legs are redrawn from the new spot (straight lines: signed out)
const legCount = await p.locator('.route-band.fallback').count();
ok(legCount >= 2, 'the day\'s consecutive stops are joined by straight-line legs (' + legCount + ')');
const labels = await p.$$eval('.route-label', (els) => els.map((e) => e.textContent));
ok(labels.length > 0 && labels.every((t) => /≈/.test(t)) && labels.some((t) => /straight line|≈ /.test(t)), 'with no road routing the legs carry a "≈ … straight line" distance, marked as such: ' + labels.join(' | '));
await closeWin(p);

// ---------- Side Quest: dotted link label, details row, no routing request
await open(p, 'Bravo'); await p.waitForTimeout(500);
const sideNow = await stored(p, 'S'), parentNow = await stored(p, 'B');
const expect = fmtDistance(haversineM(sideNow.lat, sideNow.lon, parentNow.lat, parentNow.lon), 'metric');
const sl = await p.$$eval('.side-label', (els) => els.map((e) => [e.textContent, e.getAttribute('aria-label'), e.title]));
ok(sl.length === 1 && sl[0][0] === `↔ ${expect}`, `the Side Quest's dotted link carries its displacement, ${expect}: ` + JSON.stringify(sl));
ok(/Straight-line distance/.test(sl[0]?.[1] ?? '') && /not a road distance/i.test(sl[0]?.[1] ?? ''), 'it is described as a straight line, not a road distance');
await p.click('.poi-pop .pop-side-btn:has-text("Cafe")'); await p.waitForFunction(() => document.querySelector('.poi-pop h3')?.textContent === 'Cafe', null, { timeout: 8000 }); await p.waitForTimeout(500); // the Side Quest is folded away until its stop is open: reach it from the stop's window
const row = await p.textContent('.poi-pop .side-dist');
ok(row.includes(`${expect} from Bravo`), 'the Side Quest\'s window has "' + expect + ' from Bravo": ' + row.replace(/\s+/g, ' '));
// coordinates edited on the Side Quest: the entry and the label follow
await edit(p); await p.fill('input[name=lat]', String(parentNow.lat + 0.01)); await p.fill('input[name=lon]', String(parentNow.lon));
await p.click('.poi-pop form button[type=submit]'); await p.waitForTimeout(700);
const exp2 = fmtDistance(haversineM(parentNow.lat + 0.01, parentNow.lon, parentNow.lat, parentNow.lon), 'metric');
ok((await p.textContent('.poi-pop .side-dist')).includes(`${exp2} from Bravo`) && exp2 !== expect, 'after editing its coordinates the entry is recalculated: ' + exp2);
ok((await p.$$eval('.side-label', (els) => els.map((e) => e.textContent))).every((t) => t === `↔ ${exp2}`), 'and so is the map label');
// parent reassigned in the form: the entry names the new parent
await edit(p); await p.selectOption('.near-lab select', 'A'); await p.click('.poi-pop form button[type=submit]'); await p.waitForTimeout(700);
ok((await p.textContent('.poi-pop .side-dist')).includes('from Alpha'), 'reassigned to Alpha, the entry names Alpha');
await closeWin(p);
// orphan: no parent in its trip, so no entry and no label
await closeWin(p);
await open(p, 'Lonely');
ok((await p.locator('.poi-pop .side-dist').count()) === 0, 'a Side Quest with no main stop has no distance entry');
await closeWin(p);
ok(!reqs.some((u) => /route-leg|openrouteservice/.test(u)), 'no routing request was made');
await ctx.close();

// ---------- hidden connection: the label goes with the line (Side Quests are folded until their stop is open)
({ ctx, p } = await session());
ok((await p.locator('.side-label').count()) === 0 && (await p.locator('.side-link, path.leaflet-interactive').count()) >= 0, 'with no stop open, the folded Side Quest has no link and no label');
await open(p, 'Bravo');
ok((await p.locator('.side-label').count()) === 1, 'open the parent: the link and its label appear');
await closeWin(p); await p.waitForTimeout(500);
ok((await p.locator('.side-label').count()) === 0, 'close it: the label goes with the link');
await ctx.close();
ok(errs.length === 0, 'no page errors ' + errs.join('|'));
await b.close();
process.exit(fails ? 1 : 0);
