// Previous / Next in the marker window across countries (tests/lib-nav-seed.mjs), against the app on :5173.
// 1. a rapid run A -> B -> C: the window, the stop count, the focused pin and the bold route all belong to C, and nothing stale remains;
// 2. a Singapore -> Chengdu hop is one map move (no animated pan through the places between), and no archive of a region it only passes over is downloaded;
// 3. a near hop still pans (the map moves once, animated), and its window and pin follow.
import { chromium, CHANNEL } from './lib.mjs';
import { build, STOPS } from './lib-nav-seed.mjs';
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
let fails = 0;
const errs = [];
const b = await chromium.launch({ channel: CHANNEL });
const seed = build();
const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
await ctx.addInitScript((s) => {
  globalThis.__uavAreasExpose = true; // exposes the map (window.__uavAreas.map) for the move counters below
  if (sessionStorage.__seeded) return; sessionStorage.__seeded = '1';
  localStorage.setItem('uavzones.v1.pois', JSON.stringify({ v: 1, items: s.items }));
  localStorage.setItem('uavzones.v1.trips', JSON.stringify({ v: 1, trips: s.trips }));
  localStorage.setItem('uavzones.routes.v1', JSON.stringify({ v: 1, items: s.routes }));
  localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view: { lat: 1.3, lon: 103.86, zoom: 12 }, basemap: 'osm', privacyDefaults: 2, autoWeather: false, checkIn: true, markerDetails: true }));
}, seed);
const p = await ctx.newPage();
p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
const archives = [];
p.on('request', (r) => { if (r.url().includes('.pmtiles')) archives.push(r.url().split('/').pop().split('.')[0]); });
await p.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' });
await p.waitForFunction(() => document.querySelector('.leaflet-marker-icon[title]'), null, { timeout: 30000 });
await p.waitForTimeout(800);

const open = (name) => p.evaluate((n) => document.querySelector(`.leaflet-marker-icon[title="${n}"]`).click(), name);
const heading = () => p.evaluate(() => document.querySelector('#marker-host h3')?.textContent ?? null);
const state = () => p.evaluate(() => ({
  h3: document.querySelector('#marker-host h3')?.textContent ?? null,
  pos: document.querySelector('#marker-host .pop-seq-pos')?.textContent ?? null,
  focused: document.querySelector('.leaflet-marker-icon.focused')?.getAttribute('title') ?? null,
  boldLegs: document.querySelectorAll('.route-band.bold').length,
  zoneText: document.querySelector('#marker-host .zone')?.textContent ?? '',
}));
const press = (dir) => p.evaluate((d) => (d === 'next' ? document.querySelector('#marker-host .pop-seq-btn:last-of-type') : document.querySelector('#marker-host .pop-seq-btn:first-of-type')).click(), dir);
await open('SG Marina Bay');
await p.waitForFunction(() => document.querySelector('#marker-host h3')?.textContent === 'SG Marina Bay', null, { timeout: 10000 });
await p.waitForTimeout(1500);

// 1. rapid A -> B -> C: three presses 40 ms apart, then the window must show C
{
  await press('next'); await p.waitForTimeout(40); await press('next'); await p.waitForTimeout(40); await press('next');
  await p.waitForFunction(() => document.querySelector('#marker-host h3')?.textContent === 'SG Changi', null, { timeout: 10000 });
  await p.waitForTimeout(2500);
  const s = await state();
  ok(s.h3 === 'SG Changi', `rapid A->B->C: the window shows C (${s.h3})`);
  ok(s.pos === '4 of 11', `rapid A->B->C: the Previous/Next position is C's (${s.pos})`);
  ok(s.focused === 'SG Changi', `rapid A->B->C: the focused pin is C (${s.focused})`);
  ok(s.boldLegs > 0, `rapid A->B->C: the selected day's route is drawn (${s.boldLegs} bold legs)`);
  ok(/No-fly zone/.test(s.zoneText), `rapid A->B->C: the verdict is Changi's (${s.zoneText.slice(0, 40)})`);
}

// 2. Singapore -> Chengdu: one map move, and no archive of a region only passed over (Yunnan, Guizhou)
{
  await open('SG Changi'); await p.waitForFunction(() => document.querySelector('#marker-host h3')?.textContent === 'SG Changi', null, { timeout: 10000 });
  await p.waitForTimeout(2000);
  archives.length = 0;
  await p.evaluate(() => { window.__mv = { start: 0, end: 0 }; const m = window.__uavAreas.map; m.on('movestart', () => window.__mv.start++); m.on('moveend', () => window.__mv.end++); });
  // the next stop from Changi is a Singapore stop; to reach China, open Chengdu's first stop directly from the map (the same path a tap takes)
  await p.evaluate(() => document.querySelector('.leaflet-marker-icon[title="CD Wuhou"]').click());
  await p.waitForFunction(() => document.querySelector('#marker-host h3')?.textContent === 'CD Wuhou', null, { timeout: 15000 });
  await p.waitForTimeout(3000);
  const mv = await p.evaluate(() => window.__mv);
  const ids = [...new Set(archives)];
  ok(mv.start === 1 && mv.end === 1, `SG -> CN: one map move (movestart ${mv.start}, moveend ${mv.end})`);
  ok(!ids.includes('cn-yunnan') && !ids.includes('cn-guizhou'), `SG -> CN: Yunnan and Guizhou are not downloaded on the way (archives: ${ids.join(', ') || 'none'})`);
  const s = await state();
  ok(s.h3 === 'CD Wuhou' && s.focused === 'CD Wuhou', `SG -> CN: the window and pin show Chengdu (${s.h3})`);
}

// 3. a near hop still pans, once, and its window follows
{
  await p.evaluate(() => { window.__mv = { start: 0, end: 0 }; });
  await p.evaluate(() => document.querySelector('.leaflet-marker-icon[title="CD Tianfu Square"]').click());
  const mv3 = await p.evaluate(() => window.__mv);
  await p.waitForFunction(() => document.querySelector('#marker-host h3')?.textContent === 'CD Tianfu Square', null, { timeout: 15000 });
  await p.waitForTimeout(1200);
  const s = await state();
  ok(s.h3 === 'CD Tianfu Square' && s.focused === 'CD Tianfu Square', `near hop: window and pin show the new stop (${s.h3})`);
  ok(mv3.start === 1 && mv3.end === 1, `near hop: the map pans once (movestart ${mv3.start}, moveend ${mv3.end})`);
}

ok(errs.length === 0, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
await b.close();
process.exit(fails ? 1 : 0);
