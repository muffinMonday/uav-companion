// Times Previous / Next in the marker window across a trip that crosses countries (tests/lib-nav-seed.mjs), as the production build has it (VITE_NEW_SHELL=1 dev server, started here).
//   MOTION=1 (animations on, as a person has them; default is reduced motion)   node tests/bench-marker-nav.mjs [--mode desktop|mobile|fold] [--mbps 0 (archive download speed)] [--cpu 1] [--label run] [--scenarios a,b,c] [--cache cold|warm] [--tile-delay 150] [--wx-delay 800] [--rotate 0] [--out file.json]
// Scenarios: nearby-sg, nearby-cn, sg-to-cn, cn-to-sg, cn-to-cn, rapid, rapid-far, big (a trip of 84 stops and 72 road legs, nearby), fail (tile and archive failures during a hop).
// Per click it records: the click task (sync), time until the new marker's name is in the window (details), first and second frame, map events (movestart / moveend / zoom),
// long tasks, raster tile requests, PMTiles requests and bytes, route redraws and zone-layer attach counts (precise-coverage call counts), and the final consistency (does the window,
// the Previous/Next bar, the focused pin and the route all belong to the last requested stop?). Not a test: numbers depend on the machine; compare runs on the same machine.
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { build, STOPS } from './lib-nav-seed.mjs';
const ROOT = path.resolve(import.meta.dirname, '..');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const MODE = arg('mode', 'desktop'), CPU = +arg('cpu', '1'), LABEL = arg('label', 'run'), CACHE = arg('cache', 'cold'), TILE_DELAY = +arg('tile-delay', '150'), WX_DELAY = +arg('wx-delay', '800'), ROT = +arg('rotate', '0'), MBPS = +arg('mbps', '0');
const SCEN = arg('scenarios', 'nearby-sg,nearby-cn,sg-to-cn,cn-to-sg,cn-to-cn,rapid,rapid-far,big').split(',');
const PORT = +arg('port', '5213');
const SETTLE = +arg('settle', String(3200 + (MBPS > 0 ? 5000 : 0)));
const PROFILE = !!process.env.PROFILE; // PROFILE=1: a CPU profile of the first click's window; prints the call tree (TREE_MIN ms) and the top self time
const TILE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const child = spawn(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, env: { ...process.env, VITE_NEW_SHELL: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('vite did not start')), 60000); child.stdout.on('data', (d) => { if (/Local:|ready in/i.test(String(d))) { clearTimeout(t); res(); } }); child.stderr.on('data', (d) => { if (/EADDRINUSE/i.test(String(d))) { clearTimeout(t); rej(new Error(String(d))); } }); });
process.on('exit', () => child.kill());
const URL_ = `http://127.0.0.1:${PORT}/`;
const vp = MODE === 'mobile' ? { width: 390, height: 844 } : MODE === 'fold' ? { width: 720, height: 800 } : { width: 1280, height: 800 };
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chromium', headless: true });
const idx = (name) => STOPS.findIndex((s) => s[0] === name);

// where each scenario starts and which buttons it presses: [start stop name, [clicks 'next' | 'prev' ...], start view]
const SG_VIEW = { lat: 1.3, lon: 103.86, zoom: 12 }, CD_VIEW = { lat: 30.66, lon: 104.07, zoom: 12 }, WH_VIEW = { lat: 30.55, lon: 114.33, zoom: 12 };
const PLANS = {
  'nearby-sg': { start: 'SG Marina Bay', clicks: ['next', 'next', 'prev', 'next'], view: SG_VIEW },
  'nearby-cn': { start: 'CD Wuhou', clicks: ['next', 'next', 'prev', 'next'], view: CD_VIEW },
  'sg-to-cn': { start: 'SG Changi', clicks: ['next'], view: SG_VIEW },
  'cn-to-sg': { start: 'CD Wuhou', clicks: ['prev'], view: CD_VIEW },
  'cn-to-cn': { start: 'CD Panda Base', clicks: ['next'], view: CD_VIEW },
  rapid: { start: 'SG Marina Bay', clicks: Array(6).fill('next').concat(Array(3).fill('prev')), gap: 40, view: SG_VIEW },
  'rapid-far': { start: 'SG Gardens', clicks: ['next', 'next', 'next', 'next', 'prev', 'prev', 'next', 'next', 'next', 'next', 'next', 'next'], gap: 60, view: SG_VIEW },
  big: { start: 'Loop D5 stop 1', clicks: ['next', 'next', 'next', 'prev', 'next', 'next'], view: { lat: 30.62, lon: 104.0, zoom: 11 }, big: true },
  fail: { start: 'SG Changi', clicks: ['next', 'prev', 'next'], view: SG_VIEW, fail: true },
};

function summarise(prof) {
  const nodes = new Map(prof.nodes.map((n) => [n.id, n])), parent = new Map();
  for (const n of prof.nodes) for (const c of n.children || []) parent.set(c, n.id);
  const nm = (n) => (n.callFrame.functionName || '(anon)') + ' ' + n.callFrame.url.split('/').pop().split('?')[0] + ':' + n.callFrame.lineNumber;
  const self = new Map();
  prof.samples.forEach((id, i) => { const dt = (prof.timeDeltas[i] || 0) / 1000; self.set(nm(nodes.get(id)), (self.get(nm(nodes.get(id))) || 0) + dt); for (let k = id; k; k = parent.get(k)) nodes.get(k).__t = (nodes.get(k).__t || 0) + dt; });
  const lines = [], min = +(process.env.TREE_MIN || 6);
  const walk = (id, d) => { const n = nodes.get(id), t = n.__t || 0; if (t < min || d > 14) return; lines.push('  '.repeat(d) + t.toFixed(0) + ' ' + nm(n)); for (const c of n.children || []) walk(c, d + 1); };
  walk(prof.nodes[0].id, 0);
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([n, v]) => `${v.toFixed(1)} ${n}`);
  return lines.join('\n') + '\n-- top self time --\n' + top.join('\n');
}

/** The stop the Previous/Next clicks of a large trip end on: the seed lists its stops in itinerary order. */
function chainName(seed, start, clicks) {
  const list = seed.items.filter((i) => i.tripId === 'big');
  let i = list.findIndex((x) => x.name === start);
  for (const c of clicks) i += c === 'next' ? 1 : -1;
  return list[i].name;
}

async function runScenario(name) {
  const plan = PLANS[name]; if (!plan) throw new Error('unknown scenario ' + name);
  const seed = build({ big: !!plan.big });
  const ctx = await browser.newContext({ viewport: vp, hasTouch: MODE === 'mobile', isMobile: MODE === 'mobile', reducedMotion: process.env.MOTION ? 'no-preference' : 'reduce', serviceWorkers: 'block' });
  await ctx.clock.install({ time: new Date('2026-12-04T10:00:00+09:00') }); await ctx.clock.resume();
  await ctx.addInitScript(([s, seen, view, rot]) => {
    globalThis.__uavAreasExpose = true;
    if (!sessionStorage.__seeded) {
      sessionStorage.__seeded = '1';
      localStorage.setItem('uavzones.v1.pois', JSON.stringify({ v: 1, items: s.items }));
      localStorage.setItem('uavzones.v1.trips', JSON.stringify({ v: 1, trips: s.trips }));
      localStorage.setItem('uavzones.routes.v1', JSON.stringify({ v: 1, items: s.routes }));
      localStorage.setItem('uavzones.v1.dash', JSON.stringify({ v: 1, welcomed: true, seen }));
      localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view, basemap: 'osm', fetchAltitude: true, privacyDefaults: 2, autoWeather: true, checkIn: true, markerDetails: true, windowExpanded: false }));
    }
    window.__bench = { events: [], long: [], loaf: [] };
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__bench.long.push({ s: e.startTime, d: e.duration }); }).observe({ type: 'longtask', buffered: true }); } catch { /* not supported */ }
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__bench.loaf.push({ s: e.startTime, d: e.duration, block: e.blockingDuration }); }).observe({ type: 'long-animation-frame', buffered: true }); } catch { /* not supported */ }
    window.__rot = rot;
  }, [seed, '2026-11-22-shell-nav', plan.view, ROT]);

  // network: raster tiles (fixed image after a delay), forecast and elevation (after a delay), everything else blocked; the app and the archives come from the dev server
  const net = { tiles: 0, wx: 0, elev: 0, pm: [], other: [] };
  await ctx.route(/^https?:\/\/[^/]*(openstreetmap|opentopomap|cartocdn)[^/]*\/.*\.png(\?|$)/i, async (r) => { net.tiles++; await new Promise((x) => setTimeout(x, TILE_DELAY)); await r.fulfill({ status: 200, contentType: 'image/png', body: TILE_PNG }).catch(() => {}); });
  await ctx.route('**/api.open-meteo.com/**', async (r) => {
    const u = new URL(r.request().url()); await new Promise((x) => setTimeout(x, WX_DELAY));
    if (/elevation/.test(u.pathname)) { net.elev++; const n = u.searchParams.get('latitude').split(',').length; await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ elevation: Array.from({ length: n }, (_, i) => 20 + i)}) }).catch(() => {}); return; }
    net.wx++; const n = u.searchParams.get('latitude').split(',').length;
    const time = Array.from({ length: 16 }, (_, i) => new Date(Date.parse('2026-12-04T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
    const hours = Array.from({ length: 24 * 16 }, (_, i) => new Date(Date.parse('2026-12-04T00:00:00Z') + i * 3600000).toISOString().slice(0, 16));
    const one = { hourly: { time: hours, temperature_2m: hours.map(() => 24), wind_speed_10m: hours.map(() => 5), wind_gusts_10m: hours.map(() => 9), precipitation_probability: hours.map(() => 20), weather_code: hours.map(() => 3) }, daily: { time, weather_code: time.map(() => 3), temperature_2m_max: time.map(() => 12), temperature_2m_min: time.map(() => 4), precipitation_probability_max: time.map(() => 20), wind_speed_10m_max: time.map(() => 5), snowfall_sum: time.map(() => 0) } };
    await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(n === 1 ? one : Array.from({ length: n }, () => one)) }).catch(() => {});
  });
  if (MBPS > 0) await ctx.route(/\.pmtiles/, async (r) => { const resp = await r.fetch(); const body = await resp.body(); await new Promise((x) => setTimeout(x, (body.length * 8) / (MBPS * 1e6) * 1000)); await r.fulfill({ response: resp, body }).catch(() => {}); }); // a download at MBPS megabits a second
  if (plan.fail) await ctx.route(/\.pmtiles/, (r) => r.abort());
  await ctx.route((u) => !u.href.startsWith(URL_) && !/open-meteo|openstreetmap|opentopomap|cartocdn/.test(u.href), (r) => r.abort());

  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) errs.push('console: ' + m.text().slice(0, 200)); });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  const reqs = new Map();
  cdp.on('Network.requestWillBeSent', (e) => { if (/\.pmtiles/.test(e.request.url)) reqs.set(e.requestId, { url: e.request.url.split('/').pop(), t: Date.now(), range: !!e.request.headers.Range || !!e.request.headers.range }); });
  cdp.on('Network.loadingFinished', (e) => { const r = reqs.get(e.requestId); if (r) { r.bytes = e.encodedDataLength; r.done = Date.now(); net.pm.push(r); reqs.delete(e.requestId); } });

  const open = async () => {
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__uavAreas?.map && document.querySelector('.leaflet-marker-icon[title]'), null, { timeout: 30000 });
    await page.waitForTimeout(800);
    await page.evaluate(() => { const m = window.__uavAreas.map; const b = window.__bench; for (const ev of ['movestart', 'moveend', 'zoomstart', 'zoomend']) m.on(ev, () => { const c = m.getCenter(), bd = m.getBounds(); b.events.push({ ev, t: performance.now(), c: [+c.lat.toFixed(3), +c.lng.toFixed(3)], z: m.getZoom(), sw: [+bd.getSouth().toFixed(2), +bd.getWest().toFixed(2)], ne: [+bd.getNorth().toFixed(2), +bd.getEast().toFixed(2)] }); }); });
  };
  if (CACHE === 'warm') { await open(); await page.evaluate(([n]) => document.querySelector(`.leaflet-marker-icon[title="${n}"]`)?.click(), [plan.start]); await page.waitForTimeout(2500); } // populate the Cache API with what the start needs
  net.pm.length = 0; net.tiles = 0;
  await open();
  if (ROT) await page.evaluate((d) => window.__uavAreas.map._rot.set(d), ROT);
  await page.evaluate((n) => document.querySelector(`.leaflet-marker-icon[title="${n}"]`).click(), plan.start);
  await page.waitForFunction((n) => document.querySelector('#marker-host h3')?.textContent === n, plan.start, { timeout: 10000 });
  await page.waitForTimeout(2800); // the start settles: weather, zones, tiles
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  await cdp.send('Profiler.enable');
  await cdp.send('HeapProfiler.enable');
  const heap = async () => { await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Runtime.getHeapUsage')).usedSize; };
  const heap0 = await heap();

  const clicks = []; const profiled = [];
  let at = idx(plan.start); const asked = [];
  if (plan.gap) { // rapid: every click is dispatched inside the page on a timer, one every `gap` ms, as a person tapping fast
    await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
    await page.evaluate(() => { window.__bench.events.length = 0; window.__bench.long.length = 0; window.__bench.loaf.length = 0; });
    const tiles0 = net.tiles; net.pm.length = 0;
    const per = await page.evaluate(([dirs, gap]) => new Promise((res) => {
      const host = document.getElementById('marker-host'), outs = []; let i = 0;
      const step = () => {
        const d = dirs[i], sel = d === 'next' ? '.pop-seq-btn:last-of-type' : '.pop-seq-btn:first-of-type';
        const btn = host.querySelector(sel); const t0 = performance.now(); const before = host.querySelector('h3')?.textContent;
        const o = { dir: d, details: null, disabled: !btn || btn.disabled }; outs.push(o);
        const mo = new MutationObserver(() => { const h = host.querySelector('h3')?.textContent; if (o.details === null && h && h !== before) { o.details = performance.now() - t0; o.name = h; mo.disconnect(); } });
        mo.observe(host, { subtree: true, childList: true, characterData: true });
        if (btn && !btn.disabled) btn.click();
        i++; if (i < dirs.length) setTimeout(step, gap); else setTimeout(() => res(outs), gap + 200);
      };
      step();
    }), [plan.clicks, plan.gap]);
    await page.waitForTimeout(SETTLE + 300);
    const cov = (await cdp.send('Profiler.takePreciseCoverage')).result; await cdp.send('Profiler.stopPreciseCoverage');
    const count = (fn, file) => cov.filter((s) => s.url.includes(file)).flatMap((s) => s.functions).filter((f) => f.functionName === fn).reduce((a, f) => a + (f.ranges[0]?.count || 0), 0);
    const st = await page.evaluate(() => ({ long: window.__bench.long.map((l) => +l.d.toFixed(0)), events: window.__bench.events.map((e) => ({ ev: e.ev })) }));
    for (const d of plan.clicks) at += d === 'next' ? 1 : -1;
    clicks.push(...per.map((o, k) => ({ dir: o.dir, details: o.details === null ? null : +o.details.toFixed(1), shown: o.name, disabled: o.disabled, sync: 0, frame1: 0, frame2: 0, longTasks: k === 0 ? st.long : [], map: [], tilesRequested: k === 0 ? net.tiles - tiles0 : 0, pmtiles: k === 0 ? net.pm.map((p) => ({ f: p.url, kb: Math.round((p.bytes || 0) / 1024), ms: p.done - p.t, range: p.range })) : [],
      calls: k === 0 ? { redrawRoutes: count('redrawRoutes', 'poi-ui.js'), routeDraw: count('draw', 'route/render.js'), layoutLabels: count('layoutLabels', 'route/geometry.js'), zonesSync: count('sync', 'map.js'), zoneLayer: count('make', 'map.js'), hostOpen: count('open', 'marker-host.js'), hostLayout: count('layout', 'marker-host.js'), recentre: count('recentre', 'marker-host.js'), view: count('view', 'marker-content.js'), relink: count('relink', 'poi-ui.js'), refreshIcons: count('refreshIcons', 'poi-ui.js'), checkPoint: count('checkPoint', 'pointcheck.js'), paintCards: count('paintCards', 'poi-ui.js') } : { redrawRoutes: 0, routeDraw: 0, layoutLabels: 0, zonesSync: 0, zoneLayer: 0, hostOpen: 0, hostLayout: 0, recentre: 0, view: 0, relink: 0, refreshIcons: 0, checkPoint: 0, paintCards: 0 } })));
  }
  else for (const dir of plan.clicks) {
    const target = STOPS[at + (dir === 'next' ? 1 : -1)];
    const targetName = plan.big ? null : target?.[0];
    net.pm.length = 0;
    await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
    if (PROFILE && !profiled.length) { await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start'); }
    await page.evaluate(() => { window.__bench.events.length = 0; window.__bench.long.length = 0; window.__bench.loaf.length = 0; });
    const tiles0 = net.tiles, pm0 = net.pm.length;
    const r = await page.evaluate(([d, gap, name]) => new Promise((res) => {
      const host = document.getElementById('marker-host');
      const sel = d === 'next' ? '.pop-seq-btn:last-of-type' : '.pop-seq-btn:first-of-type';
      const out = { details: null, sync: 0, frame1: 0, frame2: 0 };
      const t0 = performance.now(); window.__bench.t0 = t0;
      const heading = () => host.querySelector('h3')?.textContent;
      const before = heading();
      const mo = new MutationObserver(() => { if (out.details === null && heading() !== before && heading()) { out.details = performance.now() - t0; out.name = heading(); } });
      mo.observe(host, { subtree: true, childList: true, characterData: true });
      const btn = host.querySelector(sel);
      if (!btn || btn.disabled) { res({ error: 'no button ' + sel }); return; }
      btn.click(); out.sync = performance.now() - t0;
      requestAnimationFrame(() => { out.frame1 = performance.now() - t0; requestAnimationFrame(() => { setTimeout(() => { out.frame2 = performance.now() - t0; mo.disconnect(); res(out); }, 0); }); });
    }), [dir, plan.gap, targetName]);
    asked.push(dir);
    await page.waitForTimeout(SETTLE); // settle: tiles, archives (a throttled download needs longer, see --mbps), weather, routes
    if (PROFILE && !profiled.length) { profiled.push(summarise((await cdp.send('Profiler.stop')).profile)); }
    const cov = (await cdp.send('Profiler.takePreciseCoverage')).result;
    await cdp.send('Profiler.stopPreciseCoverage');
    const count = (fn, file) => cov.filter((s) => s.url.includes(file)).flatMap((s) => s.functions).filter((f) => f.functionName === fn).reduce((a, f) => a + (f.ranges[0]?.count || 0), 0);
    const st = await page.evaluate(() => ({ events: window.__bench.events.map((e) => ({ ev: e.ev, t: +(e.t - window.__bench.t0).toFixed(0), c: e.c, z: e.z, sw: e.sw, ne: e.ne })), long: window.__bench.long.map((l) => +l.d.toFixed(0)), loaf: window.__bench.loaf.map((l) => ({ d: +l.d.toFixed(0), block: +l.block.toFixed(0) })), h3: document.querySelector('#marker-host h3')?.textContent, pos: document.querySelector('#marker-host .pop-seq-pos')?.textContent }));
    clicks.push({ dir, ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'number' ? +v.toFixed(1) : v])), map: st.events, longTasks: st.long, loaf: st.loaf, tilesRequested: net.tiles - tiles0, pmtiles: net.pm.slice(pm0).map((p) => ({ f: p.url, kb: Math.round((p.bytes || 0) / 1024), ms: p.done - p.t, range: p.range })),
      calls: { redrawRoutes: count('redrawRoutes', 'poi-ui.js'), routeDraw: count('draw', 'route/render.js'), layoutLabels: count('layoutLabels', 'route/geometry.js'), zonesSync: count('sync', 'map.js'), zoneLayer: count('make', 'map.js'), hostOpen: count('open', 'marker-host.js'), hostLayout: count('layout', 'marker-host.js'), recentre: count('recentre', 'marker-host.js'), view: count('view', 'marker-content.js'), relink: count('relink', 'poi-ui.js'), refreshIcons: count('refreshIcons', 'poi-ui.js'), checkPoint: count('checkPoint', 'pointcheck.js'), paintCards: count('paintCards', 'poi-ui.js') },
      shown: st.h3, pos: st.pos });
    at += dir === 'next' ? 1 : -1;
  }
  // consistency after the last click: window, bar, pin, route all belong to the stop asked for last
  const final = await page.evaluate(() => ({ h3: document.querySelector('#marker-host h3')?.textContent, pos: document.querySelector('#marker-host .pop-seq-pos')?.textContent, focused: document.querySelector('.leaflet-marker-icon.focused')?.getAttribute('title'), bolds: document.querySelectorAll('.route-band.bold').length, zone: document.querySelector('#marker-host .zone .status')?.textContent?.slice(0, 40), layers: document.querySelectorAll('.leaflet-overlay-pane path').length }));
  const heap1 = await heap();
  const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics').catch(() => ({ metrics: [] }))).metrics?.map?.((m) => [m.name, m.value]) ?? []);
  if (profiled[0]) console.log(`--- profile of the first click, ${name} ---\n` + profiled[0]);
  const res = { scenario: name, final, expected: plan.big ? chainName(seed, plan.start, plan.clicks) : STOPS[at][0], heapMB: { before: +(heap0 / 1048576).toFixed(1), after: +(heap1 / 1048576).toFixed(1) }, errors: errs, clicks, net: { tiles: net.tiles, wx: net.wx, elev: net.elev } };
  await ctx.close();
  return res;
}

const out = { label: LABEL, mode: MODE, cpu: CPU, cache: CACHE, tileDelay: TILE_DELAY, rotate: ROT, results: [] };
for (const s of SCEN) { try { out.results.push(await runScenario(s)); } catch (e) { out.results.push({ scenario: s, error: String(e.stack || e).slice(0, 600) }); } }
const file = arg('out', path.join(ROOT, 'tests/out', `nav-${LABEL}.json`)); fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(out, null, 1));
// short table
const med = (a) => { const s = a.filter((x) => x !== null && x !== undefined).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
for (const r of out.results) {
  if (r.error) { console.log(r.scenario, 'ERROR', r.error); continue; }
  const c = r.clicks;
  console.log(`${r.scenario.padEnd(10)} clicks ${c.length} | details ms med ${med(c.map((x) => x.details))} max ${Math.max(...c.map((x) => x.details ?? 0))} | frame1 med ${med(c.map((x) => x.frame1))} | sync med ${med(c.map((x) => x.sync))} | longest task ${Math.max(0, ...c.flatMap((x) => x.longTasks))} | redraws ${c.reduce((a, x) => a + x.calls.redrawRoutes, 0)} | zoneLayers ${c.reduce((a, x) => a + x.calls.zoneLayer, 0)} | tiles ${c.reduce((a, x) => a + x.tilesRequested, 0)} | pmtiles ${c.reduce((a, x) => a + x.pmtiles.length, 0)} (${c.reduce((a, x) => a + x.pmtiles.reduce((s, p) => s + p.kb, 0), 0)} KB) | heap ${r.heapMB.before}->${r.heapMB.after} MB | final ${r.final.h3 === r.expected ? 'OK' : 'MISMATCH ' + r.final.h3 + ' vs ' + r.expected}${r.errors.length ? ' | errors ' + r.errors.length : ''}`);
}
console.log('written', file);
await browser.close(); child.kill();
