// Previous / Next with answers that arrive late and out of order (tests/lib-nav-seed.mjs), against the app on :5173.
// What must hold: an answer for a marker the person has already left never touches the window of the marker now open, and the final window is the last one asked for.
//  1. forecast and elevation: A -> B -> C with the elevation answers arriving C, B, A and the forecast arriving after all three clicks; the window ends on C's own numbers,
//     and each marker, opened again afterwards, has its own numbers (nothing was stored under the wrong marker);
//  2. zone check: A's verdict (a slow Singapore archive) lands after B and C were opened; the open window is not touched at all when it does (no DOM change, no relayout, no recentre);
//  3. rapid repeated Previous / Next with delayed answers ends on the last stop asked for;
//  4. listeners: navigating and closing leaves no listener behind on the map, also when a zoom animation was running when a window opened.
import { chromium, CHANNEL } from './lib.mjs';
import { build, STOPS } from './lib-nav-seed.mjs';
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
let fails = 0;
const errs = [];
const b = await chromium.launch({ channel: CHANNEL });
const seed = build();
const NAME = (i) => STOPS[i][0];
const GARDENS = 1, SENTOSA = 2, CHANGI = 3; // indexes in STOPS: three Singapore stops in itinerary order (Marina Bay is 0, and is a twin of Gardens for the forecast)
const r2 = (v) => Math.round(v * 100) / 100;
const tempOf = (lat) => (Math.round(lat * 100) % 37) + 0.5; // a number that tells the markers apart: the forecast answer is built from the coordinates asked for
const elevOf = (lat) => (Math.round(lat * 1e4) % 900) + 100;
const expectTemp = (i) => tempOf(r2(STOPS[i][1])).toFixed(1) + ' °C';
const expectElev = (i) => elevOf(STOPS[i][1]) + ' m';

/** A fresh page with the seeded trip, weather and elevation on, and the network answered here (with delays chosen per call). */
async function session({ weather = false, elevation = false, view = { lat: 1.3, lon: 103.86, zoom: 12 }, wxDelay = 0, elevDelay = () => 0, archiveDelay = () => 0 } = {}) {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  await ctx.addInitScript(([s, v, wx, el]) => {
    globalThis.__uavAreasExpose = true;
    if (sessionStorage.__seeded) return; sessionStorage.__seeded = '1';
    localStorage.setItem('uavzones.v1.pois', JSON.stringify({ v: 1, items: s.items }));
    localStorage.setItem('uavzones.v1.trips', JSON.stringify({ v: 1, trips: s.trips }));
    localStorage.setItem('uavzones.routes.v1', JSON.stringify({ v: 1, items: s.routes }));
    localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view: v, basemap: 'osm', fetchAltitude: el, privacyDefaults: 2, autoWeather: wx, checkIn: true, markerDetails: true }));
  }, [seed, view, weather, elevation]);
  const net = { wx: 0, elev: [], pm: 0 };
  await ctx.route('**/api.open-meteo.com/**', async (r) => {
    const u = new URL(r.request().url()); const lats = u.searchParams.get('latitude').split(',').map(Number);
    if (/elevation/.test(u.pathname)) {
      net.elev.push(lats[0]);
      await new Promise((x) => setTimeout(x, elevDelay(lats[0])));
      await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ elevation: lats.map(elevOf) }) }).catch(() => {});
      return;
    }
    net.wx++;
    await new Promise((x) => setTimeout(x, wxDelay));
    const hours = Array.from({ length: 24 * 3 }, (_, i) => new Date(Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z') + i * 3600000).toISOString().slice(0, 16));
    const one = (lat) => ({ utc_offset_seconds: 0, timezone_abbreviation: 'GMT', hourly: { time: hours, temperature_2m: hours.map(() => tempOf(lat)), wind_speed_10m: hours.map(() => 5), wind_gusts_10m: hours.map(() => 9), precipitation_probability: hours.map(() => 20), precipitation: hours.map(() => 0), snowfall: hours.map(() => 0), snow_depth: hours.map(() => 0) } });
    await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(lats.length === 1 ? one(lats[0]) : lats.map(one)) }).catch(() => {});
  });
  await ctx.route(/\.pmtiles/, async (r) => {
    net.pm++;
    const wait = archiveDelay(r.request().url().split('/').pop());
    if (!wait) { await r.continue().catch(() => {}); return; }
    const resp = await r.fetch(); const body = await resp.body(); await new Promise((x) => setTimeout(x, wait)); await r.fulfill({ response: resp, body }).catch(() => {});
  });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  await p.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => window.__uavAreas?.map && document.querySelector('.leaflet-marker-icon[title]'), null, { timeout: 30000 });
  await p.waitForTimeout(800);
  return { ctx, p, net };
}
const open = (p, name) => p.evaluate((n) => document.querySelector(`.leaflet-marker-icon[title="${n}"]`).click(), name);
const press = (p, dir) => p.evaluate((d) => (d === 'next' ? document.querySelector('#marker-host .pop-seq-btn:last-of-type') : document.querySelector('#marker-host .pop-seq-btn:first-of-type')).click(), dir);
const showing = (p, name) => p.waitForFunction((n) => document.querySelector('#marker-host h3')?.textContent === n, name, { timeout: 15000 });
const read = (p) => p.evaluate(() => ({
  h3: document.querySelector('#marker-host h3')?.textContent ?? null, pos: document.querySelector('#marker-host .pop-seq-pos')?.textContent ?? null,
  focused: document.querySelector('.leaflet-marker-icon.focused')?.getAttribute('title') ?? null,
  elev: document.querySelector('#marker-host .stat[data-k="elev"] .v')?.textContent ?? null, temp: document.querySelector('#marker-host .stat[data-k="temp"] .v')?.textContent ?? null,
  zone: document.querySelector('#marker-host .zone')?.textContent ?? '',
}));

// ---- 1. forecast and elevation, out of order
{
  const delays = { [r2(STOPS[GARDENS][1])]: 2600, [r2(STOPS[SENTOSA][1])]: 1300, [r2(STOPS[CHANGI][1])]: 150 };
  const { ctx, p, net } = await session({ weather: true, elevation: true, wxDelay: 2200, elevDelay: (lat) => delays[r2(lat)] ?? 0 });
  // the elevation answers of the start-up are not asked for (no window yet); the first window starts the lookups
  await open(p, NAME(GARDENS)); await showing(p, NAME(GARDENS));
  await p.waitForTimeout(60); await press(p, 'next'); await showing(p, NAME(SENTOSA));
  await p.waitForTimeout(60); await press(p, 'next'); await showing(p, NAME(CHANGI));
  await p.waitForTimeout(4200); // every answer has landed, in the order C, forecast, B, A
  const s = await read(p);
  ok(s.h3 === NAME(CHANGI) && s.pos === '4 of 11' && s.focused === NAME(CHANGI), `A -> B -> C: the window, the position and the pin are C's (${s.h3}, ${s.pos}, ${s.focused})`);
  ok(s.elev === expectElev(CHANGI), `A -> B -> C: C's elevation, not B's or A's (${s.elev}, wanted ${expectElev(CHANGI)})`);
  ok(s.temp === expectTemp(CHANGI), `A -> B -> C: C's forecast, not another stop's (${s.temp}, wanted ${expectTemp(CHANGI)})`);
  ok(net.elev.length === 3, `A -> B -> C: one elevation request per marker, none cancelled or repeated (${net.elev.length})`);
  ok(net.wx >= 1, `the forecast was asked for (${net.wx} request${net.wx === 1 ? '' : 's'})`);
  // each marker, opened again, has its own numbers (a late answer was stored under the marker it was asked for)
  for (const i of [GARDENS, SENTOSA, CHANGI]) {
    await open(p, NAME(i)); await showing(p, NAME(i)); await p.waitForTimeout(250);
    const t = await read(p);
    ok(t.elev === expectElev(i) && t.temp === expectTemp(i), `reopened ${NAME(i)}: its own elevation and forecast (${t.elev}, ${t.temp}; wanted ${expectElev(i)}, ${expectTemp(i)})`);
  }
  await ctx.close();
}

// ---- 2. the zone verdict of a marker that was left lands late: the window now open is not touched
{
  const { ctx, p } = await session({ view: { lat: 30.66, lon: 104.07, zoom: 12 }, archiveDelay: (f) => (/^sg/.test(f) ? 3200 : 0) }); // the Singapore archive is slow, the Chinese ones are not
  await open(p, 'SG Changi'); await showing(p, 'SG Changi'); // its verdict waits for the slow archive
  await p.waitForTimeout(80);
  await open(p, 'CD Wuhou'); await showing(p, 'CD Wuhou');
  await p.waitForTimeout(80); await press(p, 'next'); await showing(p, 'CD Tianfu Square');
  await p.waitForFunction(() => /Checking zone/.test(document.querySelector('#marker-host .zone')?.textContent ?? '') === false, null, { timeout: 8000 }); // C's own verdict is in
  await p.waitForTimeout(300);
  const before = await read(p);
  await p.evaluate(() => {
    window.__mut = { n: 0, what: [] }; const host = document.getElementById('marker-host');
    window.__mo = new MutationObserver((rs) => { for (const r of rs) { window.__mut.n++; if (window.__mut.what.length < 6) window.__mut.what.push(r.type + ':' + (r.attributeName || r.target.nodeName)); } });
    window.__mo.observe(host, { subtree: true, childList: true, attributes: true, characterData: true });
    window.__calls = 0; const c = window.__uavAreas.map; c.on('movestart', () => window.__calls++);
  });
  await p.waitForTimeout(4200); // A's verdict arrives here
  const after = await read(p);
  const mut = await p.evaluate(() => ({ ...window.__mut, moves: window.__calls }));
  ok(after.h3 === 'CD Tianfu Square' && after.zone === before.zone, `zone: C's window is unchanged when A's verdict lands (${after.zone.slice(0, 50)})`);
  ok(mut.n === 0, `zone: A's late verdict changes nothing in the open window (${mut.n} DOM changes${mut.n ? ': ' + mut.what.join(', ') : ''})`);
  ok(mut.moves === 0, `zone: A's late verdict does not move the map (${mut.moves} moves)`);
  // the verdict is the marker's own: the same text as when C is opened again, on its own
  await open(p, 'CD Wuhou'); await showing(p, 'CD Wuhou'); await p.waitForTimeout(150);
  await open(p, 'CD Tianfu Square'); await showing(p, 'CD Tianfu Square'); await p.waitForTimeout(500);
  const again = await read(p);
  ok(again.zone === before.zone && !/Checking zone/.test(again.zone), `zone: C's verdict is the same when C is opened again (${again.zone.slice(0, 50)})`);
  await ctx.close();
}

// ---- 3. rapid repeated Previous / Next with every answer delayed: the last press wins
{
  const { ctx, p } = await session({ weather: true, elevation: true, wxDelay: 900, elevDelay: (lat) => 200 + Math.round(lat * 1000) % 7 * 220 });
  await open(p, NAME(0)); await showing(p, NAME(0)); await p.waitForTimeout(300);
  const seq = ['next', 'next', 'next', 'prev', 'next', 'next', 'prev', 'prev', 'next', 'next']; // 0 -> 1 -> 2 -> 3 -> 2 -> 3 -> 4 -> 3 -> 2 -> 3 -> 4
  let at = 0; for (const d of seq) at += d === 'next' ? 1 : -1;
  for (const d of seq) { await press(p, d); await p.waitForTimeout(35); }
  await showing(p, NAME(at)); await p.waitForTimeout(4500);
  const s = await read(p);
  ok(s.h3 === NAME(at) && s.pos === `${at + 1} of 11` && s.focused === NAME(at), `rapid: the window, position and pin are the last stop asked for (${s.h3}, ${s.pos}, ${s.focused}; wanted ${NAME(at)})`);
  if (s.elev !== null || s.temp !== null) ok((s.elev === null || s.elev === expectElev(at)) && (s.temp === null || s.temp === expectTemp(at)), `rapid: the numbers are that stop's (${s.elev}, ${s.temp})`);
  await ctx.close();
}

// ---- 4. no listener or pending operation is left on the map
{
  const { ctx, p } = await session();
  const count = () => p.evaluate(() => { const ev = window.__uavAreas.map._events; return Object.fromEntries(Object.entries(ev).map(([k, v]) => [k, v.length]).filter(([, n]) => n)); });
  const total = (o) => Object.values(o).reduce((a, n) => a + n, 0);
  await open(p, NAME(0)); await showing(p, NAME(0)); await p.keyboard.press('Escape'); await p.waitForTimeout(400); // one full cycle first: whatever the app keeps for good is registered
  const base = await count();
  for (let k = 0; k < 3; k++) {
    await open(p, NAME(0)); await showing(p, NAME(0));
    for (const d of ['next', 'next', 'prev']) { await press(p, d); await p.waitForTimeout(60); }
    // a window that opens while a zoom animation runs waits for its end to recentre; a window opened after it must not leave that wait behind
    await p.evaluate(() => { window.__uavAreas.map._animatingZoom = true; });
    await open(p, NAME(2)); await p.waitForTimeout(60); await open(p, NAME(3)); await p.waitForTimeout(60);
    await p.evaluate(() => { window.__uavAreas.map._animatingZoom = false; });
    await p.keyboard.press('Escape'); await p.waitForTimeout(400);
  }
  const end = await count();
  ok(total(end) === total(base), `listeners: the map has the same number of listeners after three navigate-and-close rounds (${total(base)} -> ${total(end)}${total(end) !== total(base) ? ' ' + JSON.stringify(end) : ''})`);
  await ctx.close();
}

ok(errs.length === 0, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
await b.close();
process.exit(fails ? 1 : 0);
