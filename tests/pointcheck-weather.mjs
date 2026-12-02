// Point check: automatic weather for the exact checked point (coordinates, cache, shared requests, stale answers, privacy switch, partial and failed data),
// the weather carousel keeping the window's scroll position, and the window's viewport-aware size (several screens, resize and rotation while open).
// Needs the app on http://localhost:5173 (dev server, VITE_NEW_SHELL=1). Screenshots: tests/out/pointcheck-weather-*.png.
import { OUT, CHANNEL, chromium, LATEST_SEEN } from './lib.mjs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const errs = [];
const OFFSET = 28800;
const hourNow = () => Math.floor(((Date.now() + OFFSET * 1000) % 86400000) / 3600000);
const b = await chromium.launch({ channel: CHANNEL });

/** mode: 'ok' | 'partial' | 'fail'; temp follows the latitude so a stale answer is recognisable; delays[n] holds the nth forecast request back. */
function forecast(lat, mode) {
  const day = Math.floor((Date.now() + OFFSET * 1000) / 86400000) * 86400000;
  const time = Array.from({ length: 48 }, (_, i) => new Date(day + i * 3600000).toISOString().slice(0, 16));
  const win = (v) => time.map((_, k) => (k >= hourNow() && k < hourNow() + 5 ? v[k - hourNow()] : 0));
  const hourly = { time, temperature_2m: time.map(() => (mode === 'partial' ? null : Math.round((lat - 30) * 1000) / 10)), wind_speed_10m: time.map(() => 3), wind_gusts_10m: time.map(() => 6) };
  if (mode === 'ok') { hourly.precipitation_probability = win([10, 40, 70, 30, 0]); hourly.precipitation = win([0, 0.2, 1.4, 0.1, 0]); }
  return { latitude: lat, longitude: 0, utc_offset_seconds: OFFSET, timezone: 'Asia/Shanghai', timezone_abbreviation: 'GMT+8', hourly };
}
async function session({ vp = { width: 375, height: 700 }, touch = true, prefs = { autoWeather: true, fetchAltitude: true }, mode = 'ok', delays = [] } = {}) {
  const ctx = await b.newContext({ viewport: vp, hasTouch: touch, isMobile: touch });
  await ctx.addInitScript(([pr, LATEST_SEEN]) => { if (!sessionStorage.__seeded) { sessionStorage.__seeded = '1'; localStorage.setItem('uavzones.v1.prefs', JSON.stringify(pr)); localStorage.setItem('uavzones.v1.dash', JSON.stringify({ v: 1, showOnStart: false, welcomed: true, seen: LATEST_SEEN })); } }, [{ view: { lat: 30.6, lon: 114.3, zoom: 11 }, basemap: 'osm', ...prefs }, LATEST_SEEN]);
  const s = { ctx, urls: [] };
  await ctx.route('**/api.open-meteo.com/**', async (route) => {
    const u = new URL(route.request().url());
    const h = { 'access-control-allow-origin': '*' };
    if (u.pathname.endsWith('/elevation')) return route.fulfill({ status: 200, contentType: 'application/json', headers: h, body: JSON.stringify({ elevation: [34] }) });
    const n = s.urls.push(u.search) - 1;
    if (delays[n]) await new Promise((r) => setTimeout(r, delays[n]));
    if (mode === 'fail') return route.fulfill({ status: 500, headers: h, body: '{}' });
    return route.fulfill({ status: 200, contentType: 'application/json', headers: h, body: JSON.stringify(forecast(Number(u.searchParams.get('latitude')), mode)) });
  });
  s.p = await ctx.newPage();
  s.p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  s.p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::|zone data/.test(m.text()) && errs.push(m.text()));
  await s.p.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
  await s.p.waitForTimeout(1200);
  if (await s.p.evaluate(() => !document.getElementById('panel').hidden)) await s.p.click('#panel-close').catch(() => {});
  await s.p.waitForTimeout(300);
  return s;
}
const checkAt = async (p, fx = 0.5, fy = 0.5) => {
  const m = await p.locator('#map').boundingBox();
  await p.mouse.click(m.x + m.width * fx, m.y + m.height * fy, { button: 'right' });
  await p.waitForSelector('.leaflet-popup .stats-wrap', { timeout: 10000 });
  await p.waitForFunction(() => /34 m/.test(document.querySelector('.leaflet-popup .stats-wrap')?.textContent || ''), null, { timeout: 8000 });
};
const tileV = (p, k) => p.locator(`.leaflet-popup .stat[data-k=${k}] .v`).textContent();
const closePopup = (p) => p.evaluate(() => document.querySelector('.leaflet-popup-close-button')?.click());

// ---------- weather for the exact point, from the cache, and the rain page
{
  const s = await session();
  await checkAt(s.p);
  await s.p.waitForFunction(() => /°C/.test(document.querySelector('.leaflet-popup .stat[data-k=temp] .v')?.textContent || ''), null, { timeout: 8000 });
  const shown = await s.p.locator('.leaflet-popup .pop-sub').first().textContent();
  const [la, lo] = shown.match(/-?\d+\.\d+/g).map(Number);
  const q = new URLSearchParams(s.urls[0]);
  ok(s.urls.length === 1 && Number(q.get('latitude')) === Math.round(la * 100) / 100 && Number(q.get('longitude')) === Math.round(lo * 100) / 100, `one forecast request, for the checked point rounded to about 1 km (${q.get('latitude')},${q.get('longitude')} for ${shown.trim()})`);
  const t = await tileV(s.p, 'temp'), w = await tileV(s.p, 'wind'), g = await tileV(s.p, 'gust');
  ok(/°C$/.test(t) && w === '3.0 m/s' && g === '6.0 m/s', `average temperature, average wind and peak gust are filled (${t}, ${w}, ${g})`);
  ok((await tileV(s.p, 'elev')) === '34 m', 'ground elevation is still looked up');
  await s.p.click('.leaflet-popup .wxc-arrow >> nth=1');
  ok((await s.p.locator('.leaflet-popup .rain-col').count()) === 5 && /Rain chance up to 70%/.test(await s.p.locator('.leaflet-popup .rain-head').textContent()), 'the rain page lists the next five hours (peak 70%)');
  ok(await s.p.locator('.leaflet-popup .wx-btn').isVisible(), 'Show weather here is still offered');
  // same place again: the cache answers, nothing is requested
  const tip = await s.p.locator('.leaflet-popup-tip-container').boundingBox(); // the checked point is at the foot of the pointer
  await closePopup(s.p); await s.p.waitForTimeout(300);
  await s.p.mouse.click(tip.x + tip.width / 2, tip.y + tip.height - 2, { button: 'right' });
  await s.p.waitForSelector('.leaflet-popup .stats-wrap');
  await s.p.waitForFunction(() => /°C/.test(document.querySelector('.leaflet-popup .stat[data-k=temp] .v')?.textContent || ''), null, { timeout: 8000 });
  ok(s.urls.length === 1, 'checking the same place again reuses the cached forecast (still one request)');
  await s.ctx.close();
}

// ---------- the window keeps its scroll position while the carousel turns (a short screen, so it scrolls)
{
  const s = await session({ vp: { width: 320, height: 480 } });
  await checkAt(s.p);
  await s.p.waitForFunction(() => /°C/.test(document.querySelector('.leaflet-popup .stat[data-k=temp] .v')?.textContent || ''), null, { timeout: 8000 });
  const sc = await s.p.evaluate(() => { const c = document.querySelector('.leaflet-popup-content'); c.scrollTop = c.scrollHeight; return { top: c.scrollTop, scrolls: c.scrollHeight > c.clientHeight + 1 }; });
  ok(sc.scrolls && sc.top > 0, `the small window scrolls inside (scrollTop ${sc.top})`);
  await s.p.waitForTimeout(300);
  let same = true;
  for (let i = 0; i < 4; i++) { const box = await s.p.locator('.leaflet-popup .wxc-view').boundingBox(); // swipe left, then right, repeatedly (mouse drag: the carousel reads pointer events)
    const [x0, x1] = i % 2 === 0 ? [box.x + box.width * 0.8, box.x + box.width * 0.2] : [box.x + box.width * 0.2, box.x + box.width * 0.8];
    const y = box.y + box.height / 2;
    await s.p.mouse.move(x0, y); await s.p.mouse.down(); await s.p.mouse.move((x0 + x1) / 2, y, { steps: 4 }); await s.p.mouse.move(x1, y, { steps: 4 }); await s.p.mouse.up();
    await s.p.waitForTimeout(400);
    const now = await s.p.evaluate(() => ({ top: document.querySelector('.leaflet-popup-content').scrollTop, page: document.querySelector('.leaflet-popup .wxc').dataset.page }));
    if (now.top !== sc.top || now.page !== String(i % 2 === 0 ? 1 : 0)) { same = false; console.log('  step', i, JSON.stringify(now)); }
  }
  ok(same, 'four swipes between Conditions and Rain forecast change the page and never move the scroll position');
  ok(await s.p.locator('.leaflet-popup').isVisible(), 'the swipes did not dismiss the window');
  await s.ctx.close();
}

// ---------- another point chosen while the first forecast is still on its way: the late answer is ignored
{
  const s = await session({ delays: [2500, 0] });
  await checkAt(s.p, 0.5, 0.45);
  const first = await s.p.locator('.leaflet-popup .pop-sub').first().textContent();
  await closePopup(s.p); await s.p.waitForTimeout(200);
  await checkAt(s.p, 0.25, 0.3);
  await s.p.waitForFunction(() => /°C/.test(document.querySelector('.leaflet-popup .stat[data-k=temp] .v')?.textContent || ''), null, { timeout: 8000 });
  const second = await s.p.locator('.leaflet-popup .pop-sub').first().textContent();
  const t2 = await tileV(s.p, 'temp');
  await s.p.waitForTimeout(3000); // the first answer arrives now
  const lat2 = Number(new URLSearchParams(s.urls[1]).get('latitude'));
  ok(first !== second && s.urls.length === 2, 'two different points make two requests');
  ok(await tileV(s.p, 'temp') === t2 && t2 === `${(Math.round((lat2 - 30) * 1000) / 10).toFixed(1)} °C`, `the window shows the second point's forecast and the late first answer changed nothing (${t2})`);
  await s.ctx.close();
}

// ---------- privacy: automatic weather off sends nothing and shows no weather tiles
{
  const s = await session({ prefs: { autoWeather: false, fetchAltitude: true } });
  await checkAt(s.p);
  await s.p.waitForTimeout(800);
  ok(s.urls.length === 0, 'with automatic weather off no forecast request is made for a checked point');
  ok(await s.p.locator('.leaflet-popup .stat[data-k=temp]').count() === 0 && await s.p.locator('.leaflet-popup .wxc').count() === 0 && await s.p.locator('.leaflet-popup .wx-btn').isVisible(), 'only elevation is shown, and Show weather here remains available');
  await s.ctx.close();
}

// ---------- partial data (no temperature, no rain chance) and a failing service
{
  const s = await session({ mode: 'partial' });
  await checkAt(s.p);
  await s.p.waitForFunction(() => /Next \d h/.test(document.querySelector('.leaflet-popup .stats-note')?.textContent || ''), null, { timeout: 8000 });
  ok(await tileV(s.p, 'temp') === '–' && /m\/s/.test(await tileV(s.p, 'wind')), 'a missing value shows a dash while the others are shown');
  await s.p.click('.leaflet-popup .wxc-arrow >> nth=1');
  ok(/unavailable|No rain|none|chance/i.test(await s.p.locator('.leaflet-popup .wxc-page >> nth=1').textContent()), 'with no rain data the rain page says so');
  await s.ctx.close();
  const f = await session({ mode: 'fail' });
  await checkAt(f.p);
  await f.p.waitForFunction(() => /unavailable/i.test(document.querySelector('.leaflet-popup .stats-note')?.textContent || ''), null, { timeout: 8000 });
  ok(await tileV(f.p, 'temp') === '–' && await f.p.locator('.leaflet-popup .wx-btn').isVisible(), 'a failed forecast leaves dashes and a message, and the window is still usable');
  await f.ctx.close();
}

// ---------- the window's size against the viewport
const geo = (p) => p.evaluate(() => {
  const w = document.querySelector('.leaflet-popup-content-wrapper').getBoundingClientRect(), c = document.querySelector('.leaflet-popup-content');
  const nav = document.querySelector('.shell-nav[data-placement=bottom]')?.getBoundingClientRect();
  return { top: Math.round(w.top), bottom: Math.round(w.bottom), left: Math.round(w.left), right: Math.round(w.right), vw: innerWidth, vh: innerHeight, navTop: nav ? Math.round(nav.top) : innerHeight, scrolls: c.scrollHeight > c.clientHeight + 1, btn: Math.round(document.querySelector('.leaflet-popup .wx-btn').getBoundingClientRect().bottom), cb: Math.round(c.getBoundingClientRect().bottom) };
});
for (const [label, w, h, touch, full] of [['320 x 568', 320, 568, true, false], ['375 x 667', 375, 667, true, true], ['390 x 844', 390, 844, true, true], ['768 x 1024', 768, 1024, false, true], ['1280 x 800', 1280, 800, false, true], ['landscape 667 x 375', 667, 375, true, false]]) {
  const s = await session({ vp: { width: w, height: h }, touch });
  await checkAt(s.p);
  await s.p.waitForFunction(() => /°C/.test(document.querySelector('.leaflet-popup .stat[data-k=temp] .v')?.textContent || ''), null, { timeout: 8000 });
  await s.p.waitForTimeout(400);
  const g = await geo(s.p);
  await s.p.screenshot({ path: `${OUT}/pointcheck-weather-${w}x${h}.png` });
  ok(g.top >= 40 && g.bottom <= g.navTop && g.left >= 4 && g.right <= g.vw - 4, `${label}: inside the screen, clear of the status bar and the navigation (${g.top}..${g.bottom}, nav at ${g.navTop})`);
  if (full) ok(!g.scrolls, `${label}: the default content is fully visible with no scrolling`);
  else ok(g.scrolls || g.btn <= g.cb + 1, `${label}: short screen: it scrolls inside as the fallback, and nothing is cut off`);
  if (w === 375) { // rotation while open: resized and still inside, scrolling as the fallback
    await s.p.setViewportSize({ width: 667, height: 375 }); await s.p.waitForTimeout(700);
    const r = await geo(s.p);
    ok(await s.p.locator('.leaflet-popup').isVisible() && r.top >= 0 && r.bottom <= r.navTop && r.right <= r.vw - 4, `${label}: after rotating to landscape it is still open and inside the screen (${r.top}..${r.bottom} of ${r.vh})`);
    await s.p.setViewportSize({ width: 375, height: 667 }); await s.p.waitForTimeout(700);
    const back = await geo(s.p);
    ok(back.bottom <= back.navTop && back.top >= 40 && !back.scrolls, `${label}: back in portrait the full content is visible again (${back.top}..${back.bottom})`);
  }
  await s.ctx.close();
}

ok(errs.length === 0, 'no console errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
await b.close();
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
