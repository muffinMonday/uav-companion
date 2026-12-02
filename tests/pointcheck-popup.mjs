// The point-check window: width and height on phones and desktops, kept inside the screen, the content order (title and actions, coordinates and Navigate, verdict,
// the folded "What does this mean?", the shared weather carousel, forecast notes and actions), scrolling only as a fallback, and the carousel gesture isolation.
// Needs the app on http://localhost:5173. Screenshots: tests/out/pointcheck-popup-*.png.
import { OUT, CHANNEL, chromium } from './lib.mjs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const errs = [];
const b = await chromium.launch({ channel: CHANNEL });
let weatherReqs = 0;
async function session(vp, touch) {
  const ctx = await b.newContext({ viewport: vp, hasTouch: touch, isMobile: touch });
  await ctx.addInitScript(() => { if (!sessionStorage.__seeded) { sessionStorage.__seeded = '1'; localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view: { lat: 30.6, lon: 114.3, zoom: 11 }, basemap: 'osm', autoWeather: true, fetchAltitude: true })); } });
  await ctx.route('**/api.open-meteo.com/**', async (route) => {
    const u = new URL(route.request().url());
    if (!u.pathname.endsWith('/elevation')) weatherReqs++;
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(u.pathname.endsWith('/elevation') ? { elevation: [34] } : {}) });
  });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::/.test(m.text()) && errs.push(m.text()));
  await p.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
  await p.waitForTimeout(1200);
  if (await p.evaluate(() => !document.getElementById('panel').hidden)) await p.click('#panel-close').catch(() => {});
  await p.waitForTimeout(300);
  return { ctx, p };
}
const check = async (p) => {
  const m = await p.locator('#map').boundingBox();
  await p.mouse.click(m.x + m.width / 2, m.y + m.height / 2, { button: 'right' });
  await p.waitForSelector('.leaflet-popup .maplinks', { timeout: 10000 });
  await p.waitForFunction(() => /34 m/.test(document.querySelector('.leaflet-popup .stats-wrap')?.textContent || ''), null, { timeout: 8000 });
  await p.waitForTimeout(500);
};
const geo = (p) => p.evaluate(() => {
  const w = document.querySelector('.leaflet-popup-content-wrapper'), c = document.querySelector('.leaflet-popup-content'), r = w.getBoundingClientRect(), mp = document.getElementById('map').getBoundingClientRect();
  const pop = document.querySelector('.leaflet-popup .pop');
  const kids = [...pop.children].map((x) => x.className.split(' ')[0]);
  return {
    w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), vw: innerWidth, vh: innerHeight, mapTop: Math.round(mp.top), mapBottom: Math.round(mp.bottom),
    scrolls: c.scrollHeight > c.clientHeight + 1, overflowY: getComputedStyle(c).overflowY, kids, over: document.documentElement.scrollWidth > innerWidth + 1,
    tools: [...pop.querySelectorAll('.pop-bar .btn.tool')].map((x) => x.title), nav: !!pop.querySelector('.maplink'), meaningOpen: !!pop.querySelector('.zone-meaning')?.open, carousel: !!pop.querySelector('.wxc'),
    btnVisible: (() => { const b = pop.querySelector('.wx-btn').getBoundingClientRect(); return b.height > 0; })(),
    lastBottom: Math.round(pop.querySelector('.wx-btn').getBoundingClientRect().bottom), contentBottom: Math.round(c.getBoundingClientRect().bottom),
  };
});

for (const [label, w, h, touch] of [['phone 320', 320, 640, true], ['phone 375', 375, 700, true], ['phone 390 x 844', 390, 844, true], ['tablet 768', 768, 1000, false], ['desktop 1280', 1280, 800, false]]) {
  const { ctx, p } = await session({ width: w, height: h }, touch);
  await check(p);
  const g = await geo(p);
  const phone = w <= 520;
  if (phone) {
    const want = Math.min(360, w - 32);
    ok(g.w >= want - 2 && g.w <= w - 24, `${label}: the window is ${g.w} px wide (at least ${want}, at most the screen less 24)`);
  } else ok(g.w >= 300 && g.w <= 380, `${label}: the window keeps a moderate width (${g.w} px)`);
  ok(g.left >= 4 && g.right <= g.vw - 4 && g.top >= g.mapTop && g.bottom <= g.mapBottom && !g.over, `${label}: it stays inside the screen (${g.left}..${g.right} of ${g.vw}, ${g.top}..${g.bottom} of the map ${g.mapTop}..${g.mapBottom})`);
  ok(g.tools.join('|') === 'Add as marker|Add as Side Quest' && g.nav, `${label}: the title row actions and Navigate are there (${g.tools.join('|')})`);
  const order = ['pop-bar', 'pop-sub', 'status', 'zone-meaning', 'stats-wrap', 'disclaimer', 'wx-opt'].map((k) => g.kids.indexOf(k));
  ok(order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])), `${label}: title and actions, coordinates and Navigate, verdict, folded explanation, weather, disclaimer, weather button in that order (${g.kids.join(' > ')})`);
  ok(!g.meaningOpen && g.carousel, `${label}: "What does this mean?" is folded and the weather carousel is there`);
  if (phone && h >= 700) ok(!g.scrolls, `${label}: the default content shows without scrolling (${g.h} px tall)`);
  else ok(!g.scrolls || /auto|scroll/.test(g.overflowY), `${label}: if it does not fit it scrolls inside (never clipped)`);
  ok(g.lastBottom <= g.contentBottom + 1 || g.scrolls, `${label}: the last control is not cut off`);
  await p.screenshot({ path: `${OUT}/pointcheck-popup-${w}.png` });
  // the explanation grows the window; it still stays on the screen and scrolls if it has to
  await p.locator('.leaflet-popup .zone-meaning > summary').click(); await p.waitForTimeout(400);
  const g2 = await geo(p);
  ok(g2.meaningOpen && g2.top >= g2.mapTop - 1 && g2.bottom <= g2.mapBottom + 1 && (g2.scrolls ? /auto|scroll/.test(g2.overflowY) : true), `${label}: expanding the explanation keeps the window on the screen (${g2.h} px)${g2.scrolls ? ', scrolling inside' : ''}`);
  await p.locator('.leaflet-popup .zone-meaning > summary').click(); await p.waitForTimeout(200);
  // the carousel here: with automatic weather on the checked point's own forecast is requested; this suite's mock service answers with nothing, so the tiles and the rain page say it is unavailable (the filled-in case is tests/pointcheck-weather.mjs)
  const t = await p.locator('.leaflet-popup .wxc-page').first().innerText();
  ok(/elevation/i.test(t) && /34 m/.test(t) && /avg temp/i.test(t), `${label}: page 1 has the elevation and the weather tiles`);
  await p.waitForFunction(() => /unavailable/i.test(document.querySelector('.leaflet-popup .stats-note')?.textContent || ''), null, { timeout: 8000 });
  ok(/Weather unavailable/.test(await p.locator('.leaflet-popup .stats-note').first().innerText()), `${label}: a note says the forecast is unavailable (the mocked service returned nothing)`);
  await p.locator('.leaflet-popup .wxc-arrow[aria-label="Next weather page"]').click(); await p.waitForTimeout(300);
  ok((await p.locator('.leaflet-popup .wxc').getAttribute('data-page')) === '1' && /Rain forecast unavailable/.test(await p.locator('.leaflet-popup .wxc-page').nth(1).innerText()) && await p.locator('.leaflet-popup').count() === 1, `${label}: the arrows turn the page and leave the window open`);
  if (touch) {
    const cdp = await ctx.newCDPSession(p);
    const vb = await p.locator('.leaflet-popup .wxc-view').boundingBox();
    const cx = vb.x + vb.width / 2, cy = vb.y + vb.height / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx - 100, y: cy }] });
    for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx - 100 + (200 * i) / 8, y: cy }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await p.waitForTimeout(500);
    ok((await p.locator('.leaflet-popup .wxc').getAttribute('data-page')) === '0' && await p.locator('.leaflet-popup').count() === 1, `${label}: a finger swipe in the card turns the page and does not dismiss the window`);
  }
  ok(weatherReqs === 1, `${label}: the point check made exactly one weather request, for its own point (${weatherReqs})`);
  weatherReqs = 0;
  await ctx.close();
}
ok(errs.length === 0, 'no page errors ' + errs.slice(0, 2).join('|'));
await b.close();
process.exit(fails ? 1 : 0);
