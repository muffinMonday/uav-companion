// Hotel departure and return legs in the Trips day pages and on the map: a hotel row before the first and after the last stop, a selector only where stays overlap,
// the choice kept in the trip across a reload, and the legs drawn without adding stops or changing stop numbers.
import { chromium, CHANNEL } from './lib.mjs';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);
const errs = [];
const iso = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const D1 = iso(5), D2 = iso(6), D3 = iso(7), D4 = iso(8);
const trips = [{ id: 't1', name: 'Hubei hotels', startDate: D1, endDate: D4, description: '', color: '#e91e63', created: '2026-01-01T00:00:00.000Z' }];
const mk = (id, name, lat, lon, extra = {}) => ({ id, type: 'photo', name, note: '', lat, lon, created: `2026-11-01T00:00:0${id.length}.000Z`, tripId: 't1', ...extra });
const items = [
  mk('L', 'Long Stay Inn', 30.585, 114.296, { type: 'hotel', date: D1, endDate: D4 }),
  mk('M', 'Midweek Lodge', 30.588, 114.299, { type: 'hotel', date: D2, endDate: D3 }),
  mk('a1', 'Alpha', 30.590, 114.300, { date: D1, order: 1 }), mk('b1', 'Bravo', 30.600, 114.310, { date: D1, order: 2 }),
  mk('a2', 'Charlie', 30.610, 114.320, { date: D2, order: 1 }), mk('b2', 'Delta', 30.620, 114.330, { date: D2, order: 2 }),
  mk('a3', 'Echo', 30.630, 114.320, { date: D3, order: 1 }),
];
const b = await chromium.launch({ channel: CHANNEL });
async function open(vp, mobile) {
  const ctx = await b.newContext({ viewport: vp, hasTouch: mobile, isMobile: mobile });
  await ctx.addInitScript(([po, tr]) => { if (!sessionStorage.__seeded) { sessionStorage.__seeded = '1'; localStorage.setItem('uavzones.v1.pois', JSON.stringify({ v: 1, items: po })); localStorage.setItem('uavzones.v1.trips', JSON.stringify({ v: 1, trips: tr })); localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ checkIn: false, autoWeather: false, fetchAltitude: false, privacyDefaults: 2, view: { lat: 30.60, lon: 114.31, zoom: 12 }, basemap: 'osm' })); } }, [items, trips]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::/.test(m.text()) && errs.push(m.text()));
  await p.goto('http://localhost:5173/', { waitUntil: 'networkidle' }); await p.waitForTimeout(1000);
  await p.evaluate(() => { if (document.getElementById('panel').hidden) document.querySelector('#dock button[data-tab=trips]').click(); else document.getElementById('tab-trips').click(); });
  await p.waitForTimeout(300);
  await p.locator('#trips-list .trip-card', { hasText: 'Hubei hotels' }).locator('.trip-card-head').click(); await p.waitForTimeout(400);
  return { ctx, p };
}
const go = async (p, day) => { await p.locator('#trip-detail .flip-dot').nth(day - 1).click(); await p.waitForTimeout(500); };
const rows = (p, kind) => p.locator(`#trip-detail .flip-body .plan-hotel.${kind}`);
const stored = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('uavzones.v1.trips')).trips[0].hotelPicks ?? null);
const bands = (p) => p.locator('path.route-band').count();

let { ctx, p } = await open({ width: 1300, height: 900 }, false);
ok(await p.locator('#trip-detail .flip').isVisible(), 'the trip opens on its day pages');

// Day 1: only the evening return (night 1 is covered by the long stay alone)
await go(p, 1);
ok(await rows(p, 'from').count() === 0 && await rows(p, 'to').count() === 1 && /Long Stay Inn/.test(await rows(p, 'to').innerText()) && await rows(p, 'to').locator('select').count() === 0, 'Day 1: no morning hotel; the evening row names the one hotel, with no selector');
ok(await p.locator('#trip-detail .flip-body .plan-stop').count() === 3, 'the hotel rows are not stops: the day lists its two stops and the check-in marker');
ok(await bands(p) === 2, 'on the map: the chain leg and the leg back to the hotel');
const nums = await p.$$eval('#trip-detail .flip-body .plan-n', (e) => e.map((x) => x.textContent).join());
ok(nums === '1,2,•', 'stop numbers are unchanged: ' + nums);

// Day 2: the morning is clear (night 1), the evening is ambiguous (the long stay and the lodge overlap)
await go(p, 2);
ok(await rows(p, 'from').count() === 1 && await rows(p, 'from').locator('select').count() === 0 && /Long Stay Inn/.test(await rows(p, 'from').innerText()), 'Day 2: the morning row names the hotel of the night before');
const sel = rows(p, 'to').locator('select');
ok(await sel.count() === 1 && await sel.inputValue() === '' && /Not decided/.test(await sel.locator('option').first().innerText()), 'the ambiguous evening has a selector that starts on "Not decided"');
ok(await sel.locator('option').count() === 3 && /overlap/.test(await rows(p, 'to').innerText()), 'it lists both stays and says why it is there');
ok(await bands(p) === 2, 'with no choice only the chain leg and the clear morning leg are drawn');
ok(await stored(p) === null, 'nothing is stored until a choice is made');
await sel.selectOption('M'); await p.waitForTimeout(600);
ok(await bands(p) === 3 && await rows(p, 'to').locator('select').inputValue() === 'M', 'choosing the lodge draws the evening leg to it');
const picks = await stored(p);
ok(picks && picks[D2] === 'M' && Object.keys(picks).length === 1, 'the choice is kept in the trip under its night: ' + JSON.stringify(picks));
ok(await p.locator('#trip-detail .flip-body .plan-stop').count() === 3 && await p.evaluate(() => JSON.parse(localStorage.getItem('uavzones.v1.pois')).items.length) === items.length, 'no marker was added or changed');

// Day 3: the morning follows the choice made on Day 2
await go(p, 3);
ok(/Midweek Lodge/.test(await rows(p, 'from').innerText()), 'Day 3: the morning leaves the hotel chosen for the night before');
ok(await rows(p, 'to').count() === 1 && await rows(p, 'to').locator('select').count() === 0 && /Long Stay Inn/.test(await rows(p, 'to').innerText()), 'Day 3: the evening night is covered by the long stay alone');

// the choice survives a reload, and "Not decided" takes it away
await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(900);
await p.evaluate(() => { if (document.getElementById('panel').hidden) document.querySelector('#dock button[data-tab=trips]').click(); else document.getElementById('tab-trips').click(); });
await p.locator('#trips-list .trip-card', { hasText: 'Hubei hotels' }).locator('.trip-card-head').click(); await p.waitForTimeout(400);
await go(p, 2);
ok(await rows(p, 'to').locator('select').inputValue() === 'M' && await bands(p) === 3, 'after a reload the choice is still there and the leg is still drawn');
await rows(p, 'to').locator('select').selectOption(''); await p.waitForTimeout(600);
ok(await stored(p) === null && await bands(p) === 2 && await rows(p, 'to').locator('select').inputValue() === '', '"Not decided" removes the choice and the leg, and keeps the stop-to-stop route');

// a stale choice (the lodge is deleted) is ignored
await rows(p, 'to').locator('select').selectOption('M'); await p.waitForTimeout(500);
await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('uavzones.v1.pois')); d.items = d.items.filter((i) => i.id !== 'M'); localStorage.setItem('uavzones.v1.pois', JSON.stringify(d)); });
await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(900);
await p.evaluate(() => { if (document.getElementById('panel').hidden) document.querySelector('#dock button[data-tab=trips]').click(); else document.getElementById('tab-trips').click(); });
await p.locator('#trips-list .trip-card', { hasText: 'Hubei hotels' }).locator('.trip-card-head').click(); await p.waitForTimeout(400);
await go(p, 2);
ok(await rows(p, 'to').locator('select').count() === 0 && /Long Stay Inn/.test(await rows(p, 'to').innerText()) && await bands(p) === 3, 'with the lodge deleted its choice is ignored: the one remaining hotel is used, no selector');
await ctx.close();

// a phone: the rows and the selector fit
({ ctx, p } = await open({ width: 360, height: 740 }, true));
await go(p, 2);
const fits = await p.evaluate(() => { const e = document.querySelector('#trip-detail .flip-body'); return e.scrollWidth <= e.clientWidth + 1; });
ok(fits && await p.locator('#trip-detail .flip-body .plan-hotel').count() >= 1, 'at 360 px wide the day page does not overflow sideways');
ok(await p.locator('#trip-detail .flip-body .plan-hotel-pick').evaluate((e) => e.getBoundingClientRect().right <= innerWidth), 'the selector stays inside the screen');
await ctx.close();

ok(errs.length === 0, 'no console errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
await b.close();
