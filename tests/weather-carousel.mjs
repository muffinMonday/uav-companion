// The two-page weather carousel (src/weather-carousel.js) in the marker window and in the point-check window: pages, arrows, dots, keyboard, mouse drag, finger swipe,
// gesture isolation from the popup's swipe-to-dismiss, page memory per place, stable height, missing data, and that no extra request is made.
// Needs the app on http://localhost:5173. Screenshots: tests/out/weather-carousel-*.png.
import { OUT, CHANNEL, chromium } from './lib.mjs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const OFFSET = 28800; // the mocked place is UTC+8
const errs = [];
const hourNow = () => Math.floor(((Date.now() + OFFSET * 1000) % 86400000) / 3600000);

function weather(url) {
  const u = new URL(url);
  const lats = u.searchParams.get('latitude').split(',').map(Number), lons = u.searchParams.get('longitude').split(',').map(Number);
  const day = Math.floor((Date.now() + OFFSET * 1000) / 86400000) * 86400000;
  const time = Array.from({ length: 48 }, (_, i) => new Date(day + i * 3600000).toISOString().slice(0, 16));
  const win = (v) => time.map((_, k) => (k >= hourNow() && k < hourNow() + 5 ? v[k - hourNow()] : 0));
  const one = (lat, i) => {
    const hourly = { time, temperature_2m: time.map(() => 12), wind_speed_10m: time.map(() => 3), wind_gusts_10m: time.map(() => 6) };
    if (Math.abs(lat - 30.7) > 0.01) { hourly.precipitation_probability = win([10, 40, 70, 30, 0]); hourly.precipitation = win([0, 0.2, 1.4, 0.1, 0]); }
    return { latitude: lat, longitude: lons[i], utc_offset_seconds: OFFSET, timezone: 'Asia/Shanghai', timezone_abbreviation: 'GMT+8', hourly };
  };
  return lats.length === 1 ? one(lats[0], 0) : lats.map(one);
}
const items = [
  { id: 'a', type: 'photo', name: 'Rain tower', note: '', lat: 30.5, lon: 114.2, created: '2026-11-01T00:00:00.000Z' },
  { id: 'b', type: 'photo', name: 'Second place', note: '', lat: 30.6, lon: 114.3, created: '2026-11-01T00:00:01.000Z' },
  { id: 'n', type: 'photo', name: 'No rain data', note: '', lat: 30.7, lon: 114.4, created: '2026-11-01T00:00:02.000Z' },
];
const b = await chromium.launch({ channel: CHANNEL });
async function session({ viewport = { width: 1200, height: 800 }, touch = false, prefs = { autoWeather: true, fetchAltitude: true }, elevDelay = 0 } = {}) {
  const ctx = await b.newContext({ viewport, hasTouch: touch, isMobile: touch });
  await ctx.addInitScript(([s, pr]) => { if (!sessionStorage.__seeded) { sessionStorage.__seeded = '1'; localStorage.setItem('uavzones.v1.pois', JSON.stringify({ v: 1, items: s })); localStorage.setItem('uavzones.v1.prefs', JSON.stringify(pr)); } }, [items, prefs]);
  const s = { ctx, weatherReqs: 0, elevReqs: 0 };
  await ctx.route('**/api.open-meteo.com/**', async (route) => {
    const url = route.request().url(); const u = new URL(url);
    if (u.pathname.endsWith('/elevation')) { s.elevReqs++; if (elevDelay) await new Promise((r) => setTimeout(r, elevDelay)); return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ elevation: u.searchParams.get('latitude').split(',').map(() => 123) }) }); }
    s.weatherReqs++;
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(weather(url)) });
  });
  s.p = await ctx.newPage();
  s.p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  s.p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::/.test(m.text()) && errs.push(m.text()));
  await s.p.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
  await s.p.waitForTimeout(1200);
  await s.p.evaluate(() => { if (document.getElementById('panel').hidden) document.querySelector('#dock button[data-tab=poi]').click(); else document.getElementById('tab-poi').click(); });
  await s.p.waitForTimeout(500);
  return s;
}
const openMarker = async (p, name) => {
  await p.evaluate((n) => [...document.querySelectorAll('#poi-list .poi-item')].find((x) => x.textContent.includes(n)).click(), name);
  await p.waitForFunction((n) => document.querySelector('#marker-host h3')?.textContent === n, name, { timeout: 8000 });
  await p.waitForFunction(() => document.querySelector('#marker-host .wxc') || document.querySelector('#marker-host .stats'), null, { timeout: 8000 });
  await p.waitForTimeout(500);
};
const car = (p, root = '#marker-host') => p.evaluate((r) => {
  const c = document.querySelector(r + ' .wxc'); if (!c) return null;
  const v = c.querySelector('.wxc-view').getBoundingClientRect(), pg = [...c.querySelectorAll('.wxc-page')];
  return {
    page: Number(c.dataset.page), pages: pg.length, inert: pg.map((x) => x.inert), hiddenAria: pg.map((x) => x.getAttribute('aria-hidden')),
    dots: [...c.querySelectorAll('.wxc-dot')].map((d) => d.classList.contains('on')), title: c.querySelector('.wxc-title').textContent,
    prevOff: c.querySelector('.wxc-arrow:first-of-type').disabled, nextOff: c.querySelector('.wxc-arrow:last-of-type').disabled,
    h: Math.round(v.height), w: Math.round(v.width), tiles: pg[0].querySelectorAll('.stat').length, labels: [...pg[0].querySelectorAll('.stat .k')].map((x) => x.textContent), cols: pg[1].querySelectorAll('.rain-col').length,
    rainShown: (() => { const r = pg[1].getBoundingClientRect(); return r.left >= v.left - 1 && r.right <= v.right + 1; })(),
  };
}, root);

// ---- desktop: structure, arrows, keys, mouse drag, stable height, page memory
{
  const S = await session({ elevDelay: 1200 });
  const p = S.p;
  await openMarker(p, 'Rain tower');
  let c = await car(p);
  ok(c && c.pages === 2 && c.page === 0 && c.title === 'Conditions' && c.dots.join() === 'true,false', 'the marker window has a two-page carousel on the Conditions page');
  ok(c.tiles === 4 && c.labels.join('|') === 'Elevation|Avg temp|Avg wind|Peak gust', `page 1 holds the four metrics (${c.labels.join('|')})`);
  ok((await p.evaluate(() => getComputedStyle(document.querySelector('#marker-host .wxc-page .stats')).gridTemplateColumns.split(' ').length)) === 2, 'page 1 keeps the 2 x 2 layout');
  ok(c.inert.join() === 'false,true' && c.hiddenAria.join() === 'false,true', 'the hidden page is inert and hidden from screen readers');
  ok(c.prevOff && !c.nextOff, 'Previous is disabled on the first page');
  ok(await p.locator('#marker-host .wxc-arrow').evaluateAll((l) => l.length === 2 && l.every((a) => a.getAttribute('aria-label') && a.getBoundingClientRect().height >= 20)), 'both arrows are labelled buttons');
  const h0 = c.h;
  await p.locator('#marker-host .wxc-arrow[aria-label="Next weather page"]').click(); await p.waitForTimeout(400);
  c = await car(p);
  ok(c.page === 1 && c.title === 'Rain forecast' && c.dots.join() === 'false,true' && c.nextOff && !c.prevOff, 'Next shows the rain forecast page and updates the dots and arrows');
  ok(c.cols === 5 && c.rainShown && /Rain chance up to 70%/.test(await p.locator('#marker-host .wxc-page').nth(1).innerText()), 'page 2 holds the five-hour rain chart with its headline');
  ok(c.h === h0, `the card height does not change between pages (${h0} and ${c.h})`);
  await p.screenshot({ path: `${OUT}/weather-carousel-desktop-rain.png` });
  // the page survives the re-render that happens when the elevation arrives
  await p.waitForFunction(() => /123 m/.test(document.querySelector('#marker-host .wxc')?.textContent || ''), null, { timeout: 8000 });
  c = await car(p);
  ok(c.page === 1, 'the chosen page is kept while the same marker stays open (elevation arrived and the card was drawn again)');
  // keyboard
  await p.locator('#marker-host .wxc-view').focus();
  await p.keyboard.press('ArrowLeft'); await p.waitForTimeout(300);
  ok((await car(p)).page === 0, 'ArrowLeft goes back');
  await p.keyboard.press('ArrowRight'); await p.waitForTimeout(300); ok((await car(p)).page === 1, 'ArrowRight goes forward');
  await p.keyboard.press('Home'); await p.waitForTimeout(300); ok((await car(p)).page === 0, 'Home goes to the first page');
  await p.keyboard.press('End'); await p.waitForTimeout(300); ok((await car(p)).page === 1, 'End goes to the last page');
  ok(await p.evaluate(() => document.activeElement?.classList.contains('wxc-view')), 'keys keep the focus on the carousel');
  // mouse drag
  const box = await p.locator('#marker-host .wxc-view').boundingBox();
  const drag = async (dx) => { await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await p.mouse.down(); await p.mouse.move(box.x + box.width / 2 + dx / 2, box.y + box.height / 2, { steps: 4 }); await p.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(300); };
  await drag(120); ok((await car(p)).page === 0, 'a mouse drag to the right goes to the previous page');
  await drag(-120); ok((await car(p)).page === 1, 'a mouse drag to the left goes to the next page');
  await drag(-120); ok((await car(p)).page === 1, 'a drag past the last page stays on it');
  const tiny = async (dx) => { await p.mouse.move(box.x + 40, box.y + 20); await p.mouse.down(); await p.mouse.move(box.x + 40 + dx, box.y + 20, { steps: 2 }); await p.mouse.up(); await p.waitForTimeout(250); };
  await tiny(10); ok((await car(p)).page === 1, 'a tiny drag does not turn the page');
  // another marker: back on page 1; the first marker again: page 1 as well (a new window starts on Conditions)
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  await openMarker(p, 'Second place');
  ok((await car(p)).page === 0, 'a different marker opens on the Conditions page');
  await p.locator('#marker-host .wxc-arrow[aria-label="Next weather page"]').click(); await p.waitForTimeout(300);
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  await openMarker(p, 'Rain tower');
  ok((await car(p)).page === 0, 'reopening a marker starts on Conditions again');
  ok(S.weatherReqs === 1 && S.elevReqs >= 1, `no weather request was added by the carousel (${S.weatherReqs} weather request(s) for the whole page load, ${S.elevReqs} elevation)`);
  await S.ctx.close();
}

// ---- a place the model has no rain data for: the page says so, the card keeps its height
{
  const S = await session();
  await openMarker(S.p, 'No rain data');
  await S.p.locator('#marker-host .wxc-arrow[aria-label="Next weather page"]').click(); await S.p.waitForTimeout(300);
  const t = await S.p.locator('#marker-host .wxc-page').nth(1).innerText();
  ok(/Rain chance unavailable|No rain forecast/.test(t) || (await S.p.locator('#marker-host .wxc-page').nth(1).locator('.rain-col').count()) === 0, `missing rain data is explained, not drawn as empty bars (${t.replace(/\s+/g, ' ').slice(0, 70)})`);
  await S.ctx.close();
}

// ---- weather off: elevation only, no carousel (nothing to turn to)
{
  const S = await session({ prefs: { autoWeather: false, fetchAltitude: true } });
  await S.p.click('#poi-list .poi-item:has-text("Rain tower")');
  await S.p.waitForSelector('#marker-host h3'); await S.p.waitForTimeout(800);
  ok((await S.p.locator('#marker-host .wxc').count()) === 0 && (await S.p.locator('#marker-host .stat[data-k=elev]').count()) === 1, 'with automatic weather off the window shows elevation alone, without a carousel');
  ok(S.weatherReqs === 0, 'and no weather request is made');
  await S.ctx.close();
}

// ---- phone: finger swipe, gesture isolation from swipe-to-dismiss
{
  const S = await session({ viewport: { width: 375, height: 740 }, touch: true });
  const p = S.p;
  await openMarker(p, 'Rain tower');
  await p.locator('#marker-host .wxc').scrollIntoViewIfNeeded(); await p.waitForTimeout(300);
  const cdp = await S.ctx.newCDPSession(p);
  const swipe = async (x0, y0, x1, y1) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
    for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + ((x1 - x0) * i) / 8, y: y0 + ((y1 - y0) * i) / 8 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await p.waitForTimeout(450);
  };
  const vb = await p.locator('#marker-host .wxc-view').boundingBox();
  const cx = vb.x + vb.width / 2, cy = vb.y + vb.height / 2;
  ok((await car(p)).page === 0, 'phone: starts on Conditions');
  await swipe(cx + 100, cy, cx - 100, cy);
  ok((await car(p)).page === 1, 'phone: a finger swipe to the left turns to the rain page');
  ok(await p.evaluate(() => !document.getElementById('marker-host').hidden && !!document.querySelector('#marker-host h3')), 'phone: the swipe did not dismiss the marker window (gesture isolation)');
  await swipe(cx - 100, cy, cx + 100, cy);
  ok((await car(p)).page === 0 && !(await p.evaluate(() => document.getElementById('marker-host').hidden)), 'phone: a swipe to the right goes back and the window stays open');
  await swipe(cx + 100, cy, cx - 100, cy + 10); await swipe(cx - 100, cy, cx + 100, cy + 10);
  ok(!(await p.evaluate(() => document.getElementById('marker-host').hidden)), 'phone: repeated swipes inside the card never close or collapse the window');
  await p.evaluate(() => document.querySelector('#marker-host .wxc').scrollIntoView({ block: 'center' })); await p.waitForTimeout(200);
  const vb2 = await p.locator('#marker-host .wxc-view').boundingBox();
  const touchTargets = await p.locator('#marker-host .wxc-arrow').evaluateAll((l) => l.map((a) => { const r = a.getBoundingClientRect(); return [Math.round(r.width + 12), Math.round(r.height + 16)]; }));
  ok(touchTargets.every(([w, h]) => w >= 38 && h >= 44), `phone: the arrows have touch targets of about 44 px (${touchTargets.map((t) => t.join('x')).join(', ')})`);
  await p.screenshot({ path: `${OUT}/weather-carousel-phone.png` });
  // control: the same kind of swipe on the heading dismisses the window, so the isolation above is the carousel's doing
  const hb = await p.locator('#marker-host h3').boundingBox();
  await p.evaluate(() => document.querySelector('#marker-host .mh-body').scrollTo(0, 0)); await p.waitForTimeout(200);
  const hb2 = await p.locator('#marker-host h3').boundingBox();
  void vb2; void hb;
  await swipe(hb2.x + 20, hb2.y + hb2.height / 2, hb2.x + 320, hb2.y + hb2.height / 2);
  ok(await p.evaluate(() => document.getElementById('marker-host').hidden), 'phone control: the same swipe on the heading does dismiss the window');
  await S.ctx.close();
}

// ---- reduced motion: no transition on the track
{
  const S = await session({ viewport: { width: 375, height: 740 } });
  await S.p.emulateMedia({ reducedMotion: 'reduce' });
  await openMarker(S.p, 'Rain tower');
  const tr = await S.p.locator('#marker-host .wxc-track').evaluate((e) => getComputedStyle(e).transitionDuration);
  ok(/^0s(, 0s)*$/.test(tr), `reduced motion: the pages change without a transition (${tr})`);
  await S.ctx.close();
}

ok(errs.length === 0, 'no page errors ' + errs.slice(0, 2).join('|'));
await b.close();
process.exit(fails ? 1 : 0);
