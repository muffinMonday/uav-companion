// Opening a trip (Open on a card) stays light and stays correct. Regression suite for the freeze that came from one click doing all of this inside itself:
// the list and the hero card built again, the day's road routes drawn three times (the screen, the tab, the panel each asked), two forced layouts, and then a
// forecast answer building the whole screen once more (losing the check-in buttons, typing and scroll). It checks the work, not a clock, so it does not flake:
//   - the click's own task draws no route; the route of the day appears after, once, with the same legs as before
//   - the list is not built again by Open; a forecast paints the weather in place (same nodes: check-in buttons, notes, checklist field)
//   - a redraw of the open trip keeps its day, scroll position, typed text and focus
//   - a trip closed, switched or hidden before the queued draw runs is never drawn late
// Starts its own VITE_NEW_SHELL=1 dev server (port 5210), as the production build has it. Run on a long trip (tests/lib-trip-long.mjs); timings are printed, not asserted.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { CHANNEL, chromium, ROOT } from './lib.mjs';
import { build } from './lib-trip-long.mjs';
const NEWEST_SEEN = '2026-11-22-shell-nav'; // the newest What's new entry of a VITE_NEW_SHELL build: a visitor who has seen it is not shown the dashboard first
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const errs = [];
const PORT = 5210, URL_ = `http://127.0.0.1:${PORT}/`;
const child = spawn(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, env: { ...process.env, VITE_NEW_SHELL: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('vite did not start')), 60000); child.stdout.on('data', (d) => { if (/Local:|ready in/i.test(String(d))) { clearTimeout(t); res(); } }); child.stderr.on('data', (d) => { if (/EADDRINUSE/i.test(String(d))) { clearTimeout(t); rej(new Error(String(d))); } }); });
process.on('exit', () => child.kill());
const b = await chromium.launch({ channel: CHANNEL, headless: true });

const seed = build();
const LONG = seed.trips[0], OTHER = seed.trips[1];
const DAY_LEGS = 6; // a day of the long trip: 6 stops and the hotel in a chain = 6 legs
const OTHER_LEGS = 4; // the first day of "Other trip 1": 5 stops = 4 legs

/** A page on the seeded app. The forecast answer is held until `releaseWeather()` so a test decides when it lands. */
async function open(vp, { mobile = false, cpu = 1 } = {}) {
  const ctx = await b.newContext({ viewport: vp, hasTouch: mobile, isMobile: mobile, reducedMotion: 'reduce' });
  await ctx.clock.install({ time: new Date('2026-12-04T10:00:00+09:00') }); await ctx.clock.resume();
  await ctx.addInitScript(([s, seen]) => {
    if (sessionStorage.__seeded) return; sessionStorage.__seeded = '1';
    localStorage.setItem('uavzones.v1.pois', JSON.stringify({ v: 1, items: s.items }));
    localStorage.setItem('uavzones.v1.trips', JSON.stringify({ v: 1, trips: s.trips }));
    localStorage.setItem('uavzones.routes.v1', JSON.stringify({ v: 1, items: s.routes }));
    localStorage.setItem('uavzones.v1.dash', JSON.stringify({ v: 1, welcomed: true, seen }));
    localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view: { lat: 36.0, lon: 138.9, zoom: 9 }, basemap: 'osm', fetchAltitude: false, privacyDefaults: 2, autoWeather: true, checkIn: true }));
    // what the page does, counted from outside: tear-downs of the list and of the open trip's screen, and every leg of a route that is drawn
    window.__c = { list: 0, detail: 0, legs: 0 };
    const orig = Element.prototype.replaceChildren;
    Element.prototype.replaceChildren = function (...a) { if (this.id === 'trips-list') window.__c.list++; else if (this.id === 'trip-detail') window.__c.detail++; return orig.apply(this, a); };
    new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && n.classList?.contains('route-case')) window.__c.legs++; }).observe(document, { subtree: true, childList: true });
  }, [seed, NEWEST_SEEN]);
  let releaseWeather; const gate = new Promise((r) => { releaseWeather = r; });
  await ctx.route('**/api.open-meteo.com/**', async (r) => {
    const n = new URL(r.request().url()).searchParams.get('latitude').split(',').length;
    await gate;
    const time = Array.from({ length: 16 }, (_, i) => new Date(Date.parse('2026-12-04T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
    const one = { daily: { time, weather_code: time.map(() => 3), temperature_2m_max: time.map(() => 12), temperature_2m_min: time.map(() => 4), precipitation_probability_max: time.map(() => 20), wind_speed_10m_max: time.map(() => 5), snowfall_sum: time.map(() => 0) } };
    await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(n === 1 ? one : Array.from({ length: n }, () => one)) });
  });
  await ctx.route((u) => !u.href.startsWith(URL_) && !/open-meteo/.test(u.href), (r) => r.abort());
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::|zone data|401/.test(m.text()) && errs.push(m.text()));
  const cdp = await ctx.newCDPSession(p);
  await p.goto(URL_, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('#shell-nav [data-dest=trips]', { timeout: 20000 });
  await p.waitForTimeout(800);
  await p.click('#shell-nav [data-dest=trips]');
  await p.waitForSelector('#trips-hero .trip-card, #trips-list .trip-card');
  await p.waitForTimeout(500);
  if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  return { ctx, p, releaseWeather };
}
const counters = (p) => p.evaluate(() => ({ ...window.__c }));
const reset = (p) => p.evaluate(() => { window.__c.list = 0; window.__c.detail = 0; window.__c.legs = 0; });
/** Clicks Open on a card; reports what the page looked like when the click's own task ended, and how long that task was. */
const clickOpen = (p, name) => p.evaluate((n) => {
  const c = [...document.querySelectorAll('#trips-hero .trip-card, #trips-list .trip-card')].find((x) => x.querySelector('b')?.textContent === n);
  const t0 = performance.now();
  [...c.querySelectorAll('.trip-acts button')].find((x) => x.textContent === 'Open').click();
  return { ms: performance.now() - t0, legsNow: window.__c.legs, detailShown: !document.getElementById('trip-detail').hidden, listHidden: document.getElementById('trips-list').closest('.card').hidden, rows: document.querySelectorAll('#trip-detail .plan-stop').length };
}, name);
const waitLegs = (p, n) => p.waitForFunction((k) => window.__c.legs >= k, n, { timeout: 8000 });

// ---------- desktop and a phone: the click draws no route, the route follows once with the same legs, the list is not built again
for (const [label, vp, mobile, cpu] of [['desktop 1280 px', { width: 1280, height: 800 }, false, 1], ['phone 390 px, CPU 4x slower', { width: 390, height: 844 }, true, 4]]) {
  const { ctx, p } = await open(vp, { mobile, cpu });
  await reset(p);
  const t = await clickOpen(p, LONG.name);
  console.log(`      ${label}: the Open click's own task took ${t.ms.toFixed(0)} ms`);
  ok(t.detailShown && t.listHidden && t.rows > 0, `${label}: the trip screen is on show when the click returns (${t.rows} stops listed, list hidden)`);
  ok(t.legsNow === 0, `${label}: the click draws no route (it is queued for after the first frame)`);
  await waitLegs(p, DAY_LEGS); await p.waitForTimeout(800);
  const c = await counters(p);
  ok(c.legs === DAY_LEGS, `${label}: the route of the day is drawn once, ${DAY_LEGS} legs (not drawn again by the tab or panel opening): ${c.legs}`);
  ok(c.list === 0 && c.detail === 1, `${label}: Open builds the trip screen once and not the list (list ${c.list}, screen ${c.detail})`);
  const road = await p.evaluate(() => ({ band: document.querySelectorAll('.route-band.road').length, chev: document.querySelectorAll('.route-chev').length, labels: document.querySelectorAll('.route-label').length, fallback: document.querySelectorAll('.route-band.fallback').length }));
  ok(road.band === DAY_LEGS && road.fallback === 0 && road.chev >= 1 && road.labels >= 1, `${label}: road bands, chevrons and labels are all there (${road.band} bands, ${road.chev} chevron paths, ${road.labels} labels)`);
  await ctx.close();
}

// ---------- a forecast arriving paints in place: the screen is not built again
{
  const { ctx, p, releaseWeather } = await open({ width: 1280, height: 800 });
  await clickOpen(p, LONG.name); await waitLegs(p, DAY_LEGS);
  await p.evaluate(() => { const c = document.querySelector('#trip-detail .checkin'); if (c) c.__mine = 1; document.querySelector('#trip-detail textarea').__mine = 1; document.querySelector('#trip-detail .check-add input').__mine = 1; });
  const before = await p.evaluate(() => ({ checkins: document.querySelectorAll('#trip-detail .checkin').length, wx: !!document.querySelector('#trip-detail .plan-wx') }));
  ok(before.checkins > 0 && !before.wx, `forecast: before it arrives the page has ${before.checkins} check-in buttons and no weather line`);
  await reset(p);
  releaseWeather();
  await p.waitForSelector('#trip-detail .plan-wx', { timeout: 8000 });
  await p.waitForTimeout(500);
  const after = await p.evaluate(() => ({ same: !!document.querySelector('#trip-detail .checkin')?.__mine, notes: !!document.querySelector('#trip-detail textarea').__mine, field: !!document.querySelector('#trip-detail .check-add input').__mine, wx: document.querySelector('#trip-detail .plan-wx').textContent, first: document.querySelector('#trip-detail .flip-body').firstElementChild.className, c: { ...window.__c } }));
  ok(after.c.detail === 0 && after.c.list === 0, `forecast: the screen and the list are not built again (screen ${after.c.detail}, list ${after.c.list})`);
  ok(after.same && after.notes && after.field, 'forecast: the check-in button, the notes box and the checklist field are the same elements as before');
  ok(/\d+°\/\d+°/.test(after.wx) && after.first === 'plan-wx', `forecast: the day's weather line appears first in the page ("${after.wx}")`);
  ok(after.c.legs === 0, 'forecast: the route is not drawn again');
  // the cards show the forecast too, once the screen is closed
  await p.click('#trip-detail .trip-detail-top .btn:has-text("Trips")');
  await p.waitForTimeout(300);
  ok(await p.locator('#trips-hero .trip-wx-strip, #trips-list .trip-wx-strip').count() > 0, 'forecast: the trip card shows its weather icons after Back');
  await ctx.close();
}

// ---------- a redraw of the open trip keeps what the person was doing
{
  const { ctx, p } = await open({ width: 390, height: 844 }, { mobile: true });
  await clickOpen(p, LONG.name); await waitLegs(p, DAY_LEGS);
  await p.click('#trip-detail .flip-btn[title="Next day"]'); await p.click('#trip-detail .flip-btn[title="Next day"]');
  const title = () => p.textContent('#trip-detail .flip-title');
  ok(/Day 3 of 14/.test(await title()), 'redraw: turned to day 3');
  const field = '#trip-detail .check-add input', notes = '#trip-detail textarea';
  const redraw = () => p.evaluate(() => [...document.querySelectorAll('#trip-detail .trip-acts button')].find((x) => /Show this trip|Showing this trip/.test(x.textContent)).click()); // redraws the whole screen from the store, as a party update or a saved change does; a programmatic click leaves the focus where it was
  const state = (sel) => p.evaluate((q) => ({ value: document.querySelector(q).value, focus: document.activeElement === document.querySelector(q), scroll: document.querySelector('.sp-body').scrollTop }), sel);
  // the checklist field holds an item that is not added yet
  await p.fill(field, 'Batteries');
  await p.evaluate(() => { document.querySelector('.sp-body').scrollTop = 180; });
  const scroll0 = await p.evaluate(() => document.querySelector('.sp-body').scrollTop);
  ok(scroll0 > 0, `redraw: the panel is scrolled (${scroll0} px)`);
  await reset(p); await redraw(); await p.waitForTimeout(400);
  let s = await state(field);
  ok((await counters(p)).detail >= 1, 'redraw: the screen really was built again, so what follows is a real test');
  ok(/Day 3 of 14/.test(await title()), 'redraw: still on day 3');
  ok(s.value === 'Batteries' && s.focus, `redraw: the unsaved checklist text and the focus are kept ("${s.value}", focus ${s.focus})`);
  ok(Math.abs(s.scroll - scroll0) <= 2, `redraw: the scroll position is kept (${scroll0} -> ${s.scroll})`);
  // adding the item does not bring the text back
  await p.press(field, 'Enter'); await p.waitForTimeout(300);
  ok((await p.inputValue(field)) === '' && (await p.locator('#trip-detail .check-list li').count()) === 1, 'redraw: an added item empties the field, and the redraw it causes does not type it back');
  // notes typed and not yet saved (the box still has the focus)
  await p.fill(notes, 'a draft of the notes');
  await reset(p); await redraw(); await p.waitForTimeout(400);
  s = await state(notes);
  ok((await counters(p)).detail >= 1 && s.value === 'a draft of the notes' && s.focus, `redraw: unsaved notes and the focus are kept ("${s.value}", focus ${s.focus})`);
  // saved notes (the change event) are not held on to as "typed": a later change from elsewhere shows
  await p.locator(notes).blur(); await p.waitForTimeout(200);
  ok((await p.evaluate(() => JSON.parse(localStorage.getItem('uavzones.v1.trips')).trips[0].notes)) === 'a draft of the notes', 'redraw: leaving the box saved the notes');
  await ctx.close();
}

// ---------- a draw that was queued is dropped when the trip is closed, switched or hidden first
{
  const { ctx, p } = await open({ width: 1280, height: 800 });
  await reset(p);
  await p.evaluate(() => {
    const open = (n) => [...document.querySelectorAll('#trips-hero .trip-card, #trips-list .trip-card')].find((x) => x.querySelector('b')?.textContent === n).querySelector('.trip-acts button');
    open('Long road trip').click();
    document.querySelector('#trip-detail .trip-detail-top .btn').click(); // Back, in the same task: the draw is still queued
  });
  await p.waitForTimeout(900);
  let c = await counters(p);
  ok(c.legs === 0, `stale: a trip closed before its queued route draws is never drawn (${c.legs} legs)`);
  ok(await p.evaluate(() => !document.getElementById('trips-list').closest('.card').hidden && document.getElementById('trip-detail').hidden), 'stale: the list is back and the trip screen is hidden');
  // open A, back, open B in one task: only B's day is drawn, in B's colour
  await reset(p);
  await p.evaluate(({ a, bName }) => {
    const open = (n) => [...document.querySelectorAll('#trips-hero .trip-card, #trips-list .trip-card')].find((x) => x.querySelector('b')?.textContent === n).querySelector('.trip-acts button');
    open(a).click();
    document.querySelector('#trip-detail .trip-detail-top .btn').click();
    open(bName).click();
  }, { a: LONG.name, bName: OTHER.name });
  await waitLegs(p, OTHER_LEGS); await p.waitForTimeout(900);
  c = await counters(p);
  const colours = await p.evaluate(() => [...new Set([...document.querySelectorAll('.route-case')].map((x) => x.getAttribute('stroke')))]);
  const dot = await p.evaluate((n) => { const e = document.createElement('i'); e.style.background = [...document.querySelectorAll('.trip-card')].find((x) => x.querySelector('b')?.textContent === n).querySelector('.trip-dot-sm').style.background; return e.style.background; }, OTHER.name); // the colour the app gives that trip's card
  const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
  ok(c.legs === OTHER_LEGS && colours.length === 1 && rgb(colours[0]) === dot, `stale: after switching trips only the second trip's day is drawn (${c.legs} legs of ${OTHER_LEGS}, one colour, that of its card)`);
  // the panel closed while a day shows removes the day, and opening the trips destination again puts it back
  await p.click('#panel-close'); await p.waitForTimeout(700);
  ok(await p.locator('.route-case').count() === 0, 'stale: closing the panel takes the day off the map');
  await reset(p);
  await p.evaluate(() => { document.querySelector('#shell-nav [data-dest=trips]').click(); });
  await p.waitForTimeout(900);
  const back = await p.evaluate(() => ({ legs: window.__c.legs, hidden: document.getElementById('panel').hidden }));
  ok(back.hidden === false && back.legs === OTHER_LEGS, `stale: opening the Trips destination again puts the open trip's day back (${back.legs} legs)`);
  await ctx.close();
}

// ---------- turning the days
{
  const { ctx, p } = await open({ width: 1280, height: 800 });
  await clickOpen(p, LONG.name); await waitLegs(p, DAY_LEGS);
  await p.click('#trip-detail .flip-btn[title="Next day"]'); await p.waitForTimeout(700);
  const c = await counters(p);
  ok(c.legs === DAY_LEGS * 2, `days: turning to the next day draws that day once (${c.legs} legs in all for two days)`);
  ok(await p.locator('.route-case').count() === DAY_LEGS, 'days: the previous day is off the map');
  await p.click('#trip-detail .flip-btn[title="Previous day"]'); await p.waitForTimeout(700);
  ok(await p.locator('.route-case').count() === DAY_LEGS && (await counters(p)).legs === DAY_LEGS * 3, 'days: and back again');
  await ctx.close();
}

ok(errs.length === 0, 'no console errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
await b.close(); child.kill();
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
