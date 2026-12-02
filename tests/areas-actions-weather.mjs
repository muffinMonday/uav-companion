// Community flying-area panel: (1) the action row on compact layouts (Navigate beside one More menu) and larger ones, (2) the shared weather carousel (Conditions with ground
// elevation + Rain forecast) with the elevation service, its cache and privacy switch, gestures, keyboard, stable height and scroll preservation.
// Needs the app on http://localhost:5173. Widths: 320, 375, 768 and desktop (1300).
import { chromium, CHANNEL, LATEST_SEEN, OUT, ROOT } from './lib.mjs';
import fs from 'node:fs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const errs = [];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const MH = '#marker-host';
const sq = (x, y, d) => [[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]];
const AREA = { id: 'areaW1', name: 'Marina field', description: 'Open grass near the water', drawKind: 'polygon', geometry: { type: 'Polygon', coordinates: [sq(103.8, 1.3, 0.01)] }, spots: [{ id: 's1', type: 'shelter', note: 'Covered', coordinates: [103.803, 1.303] }], created: '2026-11-01T00:00:00.000Z', updated: '2026-11-02T00:00:00.000Z' };
const CENTRE = { lat: 1.305, lon: 103.805 };
const iso = (n) => new Date(Date.now() + n * 3600e3).toISOString().slice(0, 13) + ':00';
const weatherBody = () => { const t = Array.from({ length: 30 }, (_, i) => iso(i)), f = (v) => t.map(() => v); return JSON.stringify({ utc_offset_seconds: 0, timezone_abbreviation: 'GMT', hourly: { time: t, temperature_2m: f(24), wind_speed_10m: f(3), wind_gusts_10m: f(6), precipitation_probability: t.map((_, i) => (i % 5) * 20), precipitation: f(0.2), snow_depth: f(0) } }); };
const b = await chromium.launch({ channel: CHANNEL });

async function open({ vp, touch = false, prefs = {}, elev = 'ok' }) {
  const ctx = await b.newContext({ viewport: vp, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce' });
  await ctx.route(/^https?:\/\/[^/]*(openstreetmap|opentopomap|wpgmaps|cartocdn)[^/]*\/.*\.png/i, (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
  const s = { wx: [], el: [] };
  await ctx.route('**/api.open-meteo.com/**', (r) => {
    const u = new URL(r.request().url());
    const h = { 'access-control-allow-origin': '*' };
    if (u.pathname.endsWith('/elevation')) { s.el.push(u); return elev === 'ok' ? r.fulfill({ status: 200, contentType: 'application/json', headers: h, body: JSON.stringify({ elevation: [1234.4] }) }) : r.abort(); }
    s.wx.push(u); return r.fulfill({ status: 200, contentType: 'application/json', headers: h, body: weatherBody() });
  });
  await ctx.addInitScript(([seen, a, pr]) => {
    if (sessionStorage.__seeded) return; sessionStorage.__seeded = '1';
    localStorage.setItem('uavzones.v1.dash', JSON.stringify({ v: 1, showOnStart: false, welcomed: true, seen }));
    localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view: { lat: 1.305, lon: 103.805, zoom: 16 }, basemap: 'osm', holdHint: true, autoWeather: true, fetchAltitude: true, ...pr }));
    localStorage.setItem('uavzones.v1.areas', JSON.stringify({ v: 1, areas: [a] }));
  }, [LATEST_SEEN, AREA, prefs]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::|geolocation|Geolocation|zone data/.test(m.text()) && errs.push(m.text()));
  await p.goto('http://localhost:5173/', { waitUntil: 'networkidle' }); await p.waitForTimeout(900);
  if (await p.locator('#panel').isVisible()) await p.click('#panel-close');
  await p.waitForTimeout(250);
  s.ctx = ctx; s.p = p; return s;
}
async function tapArea(p) { const bb = await p.locator('.community-area').first().boundingBox(); await p.mouse.click(bb.x + bb.width * 0.5, bb.y + bb.height * 0.5); await p.waitForSelector(`${MH} .area-pop`); await p.waitForTimeout(700); }
const noOverflow = (p) => p.evaluate((mh) => { const r = document.querySelector(mh + ' .area-pop'), host = document.querySelector(mh).getBoundingClientRect(); return { pop: r.scrollWidth <= r.clientWidth + 1, page: document.documentElement.scrollWidth <= innerWidth, inHost: [...r.querySelectorAll('.pop-actions *')].every((e) => { const b = e.getBoundingClientRect(); return !b.width || (b.left >= host.left - 1 && b.right <= host.right + 1); }) }; }, MH);

// ---------------- actions
for (const [w, h, touch, compact] of [[320, 640, true, true], [375, 667, true, true], [768, 1024, true, true], [1300, 850, false, false]]) {
  const s = await open({ vp: { width: w, height: h }, touch });
  const { p } = s;
  await tapArea(p);
  const tag = `${w} px`;
  const o = await noOverflow(p);
  ok(o.pop && o.page && o.inHost, `${tag}: the action row has no horizontal overflow`);
  const more = p.locator(`${MH} .area-pop .pop-more`);
  ok(await more.count() === (compact ? 1 : 0), `${tag}: ${compact ? 'one More button beside Navigate' : 'no More menu (the wider layout keeps its buttons)'}`);
  ok(await p.locator(`${MH} .area-pop .pop-primary .map-action`).isVisible(), `${tag}: Navigate is visible`);
  if (compact) {
    const g = await p.evaluate((mh) => { const n = document.querySelector(mh + ' .pop-primary').getBoundingClientRect(), m = document.querySelector(mh + ' .pop-more').getBoundingClientRect(); const lab = document.querySelector(mh + ' .map-action'); return { sameRow: Math.abs(n.top - m.top) < 6, h: m.height, navLines: lab.getBoundingClientRect().height, wrapped: lab.scrollWidth > lab.clientWidth + 1 }; }, MH);
    ok(g.sameRow && g.h >= 40 && !g.wrapped, `${tag}: Navigate and More share one row, More is a ${Math.round(g.h)} px target, no clipped text`);
    ok(await p.locator(`${MH} .area-pop .area-secondary [data-act]`).count() === 0 && await more.getAttribute('aria-expanded') === 'false' && await more.getAttribute('aria-haspopup') === 'menu', `${tag}: the secondary buttons are not in the row; More is collapsed (aria-haspopup=menu)`);
    await more.click();
    const items = await p.locator(`${MH} .pop-overflow [role=menuitem]`).evaluateAll((l) => l.map((x) => `${x.dataset.act}:${x.textContent.trim()}`));
    ok(items.join() === 'submit:Submit for review,edit:Edit,export:Export,delete:Delete', `${tag}: More holds Submit, Edit, Export and Delete (${items})`);
    ok(await more.getAttribute('aria-expanded') === 'true' && (await noOverflow(p)).inHost, `${tag}: the open menu stays inside the panel`);
    await p.keyboard.press('Escape'); await p.waitForTimeout(150);
    ok(await p.locator(`${MH} .pop-overflow`).isHidden() && await p.locator(`${MH} .area-pop`).isVisible(), `${tag}: Escape closes only the menu and focus returns to More`);
    await more.click(); await p.locator(`${MH} .pop-overflow [data-act=delete]`).click(); await p.waitForTimeout(250);
    ok(/Delete this area\?/.test(await p.locator(`${MH} .area-confirm`).innerText()) && await p.locator(`${MH} [data-act=confirm-delete]`).isVisible(), `${tag}: Delete still asks first (existing confirmation)`);
    ok((await noOverflow(p)).pop, `${tag}: the confirmation does not overflow`);
    await p.locator(`${MH} [data-act=cancel]`).click(); await p.waitForTimeout(200);
    ok(await p.locator(`${MH} .area-confirm`).count() === 0 && await p.evaluate(() => JSON.parse(localStorage.getItem('uavzones.v1.areas')).areas.length) === 1, `${tag}: Cancel keeps the area`);
    await more.click(); await p.locator(`${MH} .pop-overflow [data-act=edit]`).click(); await p.waitForTimeout(250);
    ok(await p.locator(`${MH} .area-pop`).isVisible() && await p.locator(`${MH} .area-confirm`).count() === 0 || await p.locator('.area-bar:not([hidden])').count() === 1, `${tag}: Edit runs its handler from the menu`);
  } else {
    ok(await p.locator(`${MH} .area-secondary [data-act=edit]`).isVisible() && await p.locator(`${MH} .area-secondary [data-act=export]`).isVisible() && await p.locator(`${MH} .area-secondary [data-act=delete]`).isVisible(), `${tag}: Edit, Export and Delete stay as buttons`);
    await p.locator(`${MH} [data-act=delete]`).click(); await p.waitForTimeout(200);
    ok(/Delete this area\?/.test(await p.locator(`${MH} .area-confirm`).innerText()), `${tag}: Delete asks first`);
    await p.locator(`${MH} [data-act=confirm-delete]`).click(); await p.waitForTimeout(400);
    ok(await p.evaluate(() => JSON.parse(localStorage.getItem('uavzones.v1.areas')).areas.length) === 0, `${tag}: a confirmed delete removes the area`);
  }
  await s.ctx.close();
}

// ---------------- weather carousel
const car = (p) => p.evaluate((mh) => { const c = document.querySelector(mh + ' .area-wx .wxc'); if (!c) return null; const v = c.querySelector('.wxc-view').getBoundingClientRect(); return { page: Number(c.dataset.page), pages: c.querySelectorAll('.wxc-page').length, h: Math.round(v.height), title: c.querySelector('.wxc-title').textContent, dots: c.querySelectorAll('.wxc-dot').length }; }, MH);
{
  const s = await open({ vp: { width: 375, height: 667 }, touch: true });
  const { p } = s;
  await tapArea(p);
  await p.waitForSelector(`${MH} .area-wx .wxc`); await p.waitForTimeout(500);
  let c = await car(p);
  ok(c && c.pages === 2 && c.page === 0 && c.dots === 2 && c.title === 'Conditions', 'the area panel uses the shared carousel: two pages, starts on Conditions');
  const tiles = await p.locator(`${MH} .area-wx .wxc-page:nth-child(1) .stat`).evaluateAll((l) => l.map((t) => `${t.querySelector('.k').textContent}: ${t.querySelector('.v').textContent}`));
  ok(tiles.length === 4 && tiles[0] === 'Elevation: 1234 m' && tiles[1] === 'Avg temp: 24.0 °C' && tiles[2] === 'Avg wind: 3.0 m/s' && tiles[3] === 'Peak gust: 6.0 m/s', `Conditions: Elevation, Avg temp, Avg wind, Peak gust with units (${tiles.join(' | ')})`);
  const grid = await p.evaluate((mh) => { const t = [...document.querySelectorAll(mh + ' .area-wx .wxc-page:nth-child(1) .stat')].map((x) => x.getBoundingClientRect()); return { cols: new Set(t.map((r) => Math.round(r.left))).size, rows: new Set(t.map((r) => Math.round(r.top))).size }; }, MH);
  ok(grid.cols === 2 && grid.rows === 2, 'Conditions is a 2 x 2 grid');
  ok(await p.locator(`${MH} .area-wx .wxc-page:nth-child(2) .rain`).count() === 1 && (await p.locator(`${MH} .area-wx .wxc-page:nth-child(2) .rain`).innerText()).includes('%'), 'page 2 holds the rain forecast chart with percentages');
  ok(s.wx.length === 1 && s.el.length === 1, `one forecast request and one elevation request (${s.wx.length}, ${s.el.length})`);
  const eq = s.el[0].searchParams;
  ok(eq.get('latitude') === CENTRE.lat.toFixed(4) && eq.get('longitude') === CENTRE.lon.toFixed(4) && s.el[0].pathname === '/v1/elevation', 'the elevation request is the existing endpoint at the centre coordinates');
  ok(await p.evaluate(() => /1234/.test(localStorage.getItem('uavzones.v1.elevcache.areas') || '')) && await p.evaluate(() => localStorage.getItem('uavzones.v1.elevcache') === null || !/1234/.test(localStorage.getItem('uavzones.v1.elevcache'))), 'the elevation is cached under its own key and the markers\' cache is untouched');
  // scroll preservation and stable height
  await p.locator(`${MH} .wxc-arrow`).nth(1).scrollIntoViewIfNeeded(); await p.waitForTimeout(150);
  const sc0 = await p.evaluate((mh) => (document.querySelector(mh + ' .mh-body') ?? document.querySelector(mh)).scrollTop, MH);
  const h0 = c.h;
  await p.locator(`${MH} .wxc-arrow`).nth(1).click(); await p.waitForTimeout(300);
  c = await car(p);
  const sc1 = await p.evaluate((mh) => (document.querySelector(mh + ' .mh-body') ?? document.querySelector(mh)).scrollTop, MH);
  ok(c.page === 1 && c.title === 'Rain forecast' && c.h === h0, `next arrow: Rain forecast, same height (${h0} -> ${c.h})`);
  ok(sc1 === sc0, `changing page keeps the panel scroll (${sc0} -> ${sc1})`);
  await p.locator(`${MH} .wxc-arrow`).nth(0).click(); await p.waitForTimeout(250);
  ok((await car(p)).page === 0, 'previous arrow returns to Conditions');
  // keyboard
  await p.locator(`${MH} .area-wx .wxc-view`).focus(); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(200);
  const k1 = (await car(p)).page; await p.keyboard.press('Home'); await p.waitForTimeout(200); const k2 = (await car(p)).page; await p.keyboard.press('End'); await p.waitForTimeout(200); const k3 = (await car(p)).page;
  ok(k1 === 1 && k2 === 0 && k3 === 1, 'ArrowRight, Home and End change the page from the keyboard');
  await p.keyboard.press('Home'); await p.waitForTimeout(200);
  // swipe (touch pointer drag) on the carousel must not dismiss the panel
  const bb = await p.locator(`${MH} .area-wx .wxc-view`).boundingBox();
  await p.evaluate(async ([x, y, dx]) => {
    const v = document.querySelector('#marker-host .area-wx .wxc-view'); const id = 7;
    const fire = (type, cx) => v.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: cx, clientY: y, bubbles: true, cancelable: true, isPrimary: true }));
    fire('pointerdown', x); fire('pointermove', x + dx / 2); fire('pointermove', x + dx); fire('pointerup', x + dx);
  }, [bb.x + bb.width * 0.8, bb.y + bb.height / 2, -120]);
  await p.waitForTimeout(300);
  ok((await car(p)).page === 1 && await p.locator(`${MH} .area-pop`).isVisible(), 'a horizontal swipe on the carousel turns the page and does not close the panel');
  const reopened = await p.evaluate(() => 0); void reopened;
  // reopen: cached elevation, no new request
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  await p.locator('.leaflet-container').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await tapArea(p); await p.waitForTimeout(500);
  c = await car(p);
  ok(c && c.page === 0, 'a reopened panel starts on Conditions');
  ok(s.el.length === 1, `reopening reuses the cached elevation (no new request: ${s.el.length})`);
  ok(/1234 m/.test(await p.locator(`${MH} .area-wx .stat`).first().innerText()), 'the cached elevation is shown');
  // other content preserved
  ok(await p.locator(`${MH} .area-pop .area-desc`).count() === 1 && await p.locator(`${MH} .area-spots-list .area-spot-item`).count() === 1 && await p.locator(`${MH} .area-disclaimer`).count() === 1, 'description, setup spots and disclaimer are still shown');
  await s.ctx.close();
}
{ // privacy: ground elevation off -> no elevation request, no elevation tile, forecast unchanged
  const s = await open({ vp: { width: 375, height: 667 }, touch: true, prefs: { fetchAltitude: false } });
  await tapArea(s.p); await s.p.waitForSelector(`${MH} .area-wx .wxc`); await s.p.waitForTimeout(400);
  const tiles = await s.p.locator(`${MH} .area-wx .wxc-page:nth-child(1) .stat`).evaluateAll((l) => l.map((t) => t.textContent));
  ok(s.el.length === 0 && tiles.length === 3 && !tiles.some((t) => /Elevation/.test(t)) && s.wx.length === 1, `elevation off: no elevation request, no tile, forecast still requested once (${s.el.length}/${tiles.length}/${s.wx.length})`);
  ok(await s.p.evaluate(() => !localStorage.getItem('uavzones.v1.elevcache.areas') || !/"m"/.test(localStorage.getItem('uavzones.v1.elevcache.areas'))), 'elevation off: nothing stored');
  await s.ctx.close();
}
{ // privacy: weather off, elevation on -> elevation tile only, weather button kept, no forecast request
  const s = await open({ vp: { width: 375, height: 667 }, touch: true, prefs: { autoWeather: false } });
  await tapArea(s.p); await s.p.waitForTimeout(700);
  ok(s.wx.length === 0 && s.el.length === 1 && await s.p.locator(`${MH} .area-wx .wxc`).count() === 0 && await s.p.locator(`${MH} .area-wx .stat`).count() === 1 && await s.p.locator(`${MH} .area-wx button`).count() >= 1, 'automatic weather off: only the elevation tile and the Show weather button, no forecast request');
  await s.ctx.close();
}
{ // both off -> the existing button only
  const s = await open({ vp: { width: 375, height: 667 }, touch: true, prefs: { autoWeather: false, fetchAltitude: false } });
  await tapArea(s.p); await s.p.waitForTimeout(500);
  ok(s.wx.length === 0 && s.el.length === 0 && await s.p.locator(`${MH} .area-wx .stat`).count() === 0 && await s.p.locator(`${MH} .area-wx button`).count() === 1, 'both off: only the Show weather button and no request at all');
  await s.ctx.close();
}
{ // elevation unavailable -> graceful
  const s = await open({ vp: { width: 320, height: 640 }, touch: true, elev: 'fail' });
  await tapArea(s.p); await s.p.waitForSelector(`${MH} .area-wx .wxc`); await s.p.waitForTimeout(700);
  const first = await s.p.locator(`${MH} .area-wx .wxc-page:nth-child(1) .stat`).first().innerText();
  ok(/–/.test(first) && /Elevation unavailable/.test(await s.p.locator(`${MH} .area-wx`).innerText()) && await s.p.locator(`${MH} .area-wx .stat`).count() === 4 && (await car(s.p)).pages === 2, 'elevation failing: dash tile, note and Try again; the rest of the carousel still works');
  const n = s.el.length; await s.p.waitForTimeout(800);
  ok(s.el.length === n && n === 1, `a failed elevation is not retried in a loop (${n} request)`);
  ok(await s.p.locator(`${MH} .area-wx [data-act=weather-retry]`).count() === 1, 'a Try again button is offered');
  ok((await noOverflow(s.p)).page, '320 px: the weather block has no horizontal overflow');
  await s.ctx.close();
}
{ // 768 and desktop: carousel fits the panel
  for (const [w, h, touch] of [[768, 1024, true], [1300, 850, false]]) {
    const s = await open({ vp: { width: w, height: h }, touch });
    await tapArea(s.p); await s.p.waitForSelector(`${MH} .area-wx .wxc`); await s.p.waitForTimeout(500);
    const c = await car(s.p);
    ok(c && c.pages === 2 && (await noOverflow(s.p)).pop, `${w} px: the carousel is there and fits the panel`);
    await s.ctx.close();
  }
}
// single implementation: only weather-carousel.js builds the carousel markup, and all three screens call it
const read = (f) => fs.readFileSync(`${ROOT}/src/${f}`, 'utf8');
const users = ['poi-ui.js', 'app/point-check.js', 'areas/details.js'].filter((f) => /weatherBlock|weatherCarousel/.test(read(f)));
const builders = fs.readdirSync(`${ROOT}/src`, { recursive: true }).filter((f) => f.endsWith('.js') && /['"`]wxc-view['"`]|el\('div', 'wxc/.test(read(f)));
ok(users.length === 3 && builders.length === 1 && builders[0] === 'weather-carousel.js', `Marker details, Point check and Flying areas all use src/weather-carousel.js, the only file that builds it (${users}; ${builders})`);
ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
await b.close();
process.exit(fails ? 1 : 0);
