// Times the Open click on a card of a long trip (tests/lib-trip-long.mjs), as the production build has it (VITE_NEW_SHELL=1 dev server, started here).
//   node tests/bench-trip-open.mjs <desktop|mobile> <cpuSlowdown> <label> [weatherDelayMs]      env: WX_PENDING=1 (the forecast answer lands after the click), OUT=file.json
// Prints JSON: the click's own task (sync), time to the first and second frame, long tasks, how often the list / the trip screen were built, how many route legs were
// drawn (6 = one draw of the day), whether any route was on the map when the click returned, a CPU profile summary (top self time, the call tree under openDetail).
// Not a test: numbers depend on the machine. Compare runs on the same machine; `tests/trips-open.mjs` is the pass/fail suite.
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { build } from './lib-trip-long.mjs';
const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 5212;
const child = spawn(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, env: { ...process.env, VITE_NEW_SHELL: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('vite did not start')), 60000); child.stdout.on('data', (d) => { if (/Local:|ready in/i.test(String(d))) { clearTimeout(t); res(); } }); child.stderr.on('data', (d) => { if (/EADDRINUSE/i.test(String(d))) { clearTimeout(t); rej(new Error(String(d))); } }); });
process.on('exit', () => child.kill());
const [, , mode = 'desktop', cpu = '1', label = 'run', wxDelay = '1200'] = process.argv;
const URL_ = `http://127.0.0.1:${PORT}/`;
const seed = build();
const vp = mode === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 800 };
const b = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true });
const ctx = await b.newContext({ viewport: vp, hasTouch: mode === 'mobile', isMobile: mode === 'mobile', reducedMotion: 'reduce' });
await ctx.clock.install({ time: new Date('2026-12-04T10:00:00+09:00') }); await ctx.clock.resume();
await ctx.addInitScript(([s, seen]) => {
  if (sessionStorage.__seeded) return; sessionStorage.__seeded = '1';
  localStorage.setItem('uavzones.v1.pois', JSON.stringify({ v: 1, items: s.items }));
  localStorage.setItem('uavzones.v1.trips', JSON.stringify({ v: 1, trips: s.trips }));
  localStorage.setItem('uavzones.routes.v1', JSON.stringify({ v: 1, items: s.routes }));
  localStorage.setItem('uavzones.v1.dash', JSON.stringify({ v: 1, welcomed: true, seen }));
  localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view: { lat: 36.0, lon: 138.9, zoom: 9 }, basemap: 'osm', fetchAltitude: false, privacyDefaults: 2, autoWeather: true, checkIn: true }));
  // counters: how often the trip list and the trip detail are torn down, and how often check-in cells are created
  window.__c = { list: 0, detail: 0, other: 0 };
  const orig = Element.prototype.replaceChildren;
  Element.prototype.replaceChildren = function (...a) { if (this.id === 'trips-list') window.__c.list++; else if (this.id === 'trip-detail') window.__c.detail++; return orig.apply(this, a); };
  window.__draw = { cases: 0, firstAt: null }; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && n.classList?.contains('route-case')) { window.__draw.cases++; window.__draw.firstAt ??= performance.now(); } }).observe(document, { subtree: true, childList: true });
  window.__long = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push({ s: e.startTime, d: e.duration }); }).observe({ type: 'longtask', buffered: true }); } catch {}
  window.__loaf = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__loaf.push({ s: Math.round(e.startTime), d: Math.round(e.duration), render: Math.round(e.renderStart ? e.startTime + e.duration - e.renderStart : 0), styleLayout: Math.round(e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0), block: Math.round(e.blockingDuration), scripts: e.scripts.map((x) => x.sourceFunctionName + ':' + Math.round(x.duration)).join(',') }); }).observe({ type: 'long-animation-frame', buffered: true }); } catch {}
  window.__ev = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'click') window.__ev.push({ s: e.startTime, proc: e.processingEnd - e.processingStart, d: e.duration }); }).observe({ type: 'event', durationThreshold: 16, buffered: true }); } catch {}
}, [seed, '2026-11-22-shell-nav']);
// forecast: answered after a delay, one entry per requested place
const wxHits = [];
await ctx.route('**/api.open-meteo.com/**', async (r) => {
  const u = new URL(r.request().url()); const n = u.searchParams.get('latitude').split(',').length; wxHits.push(n);
  await new Promise((x) => setTimeout(x, +wxDelay));
  const time = Array.from({ length: 16 }, (_, i) => new Date(Date.parse('2026-12-04T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
  const one = { daily: { time, weather_code: time.map(() => 3), temperature_2m_max: time.map(() => 12), temperature_2m_min: time.map(() => 4), precipitation_probability_max: time.map(() => 20), wind_speed_10m_max: time.map(() => 5), snowfall_sum: time.map(() => 0) } };
  await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(n === 1 ? one : Array.from({ length: n }, () => one)) });
});
await ctx.route((u) => !u.href.startsWith(URL_) && !/open-meteo/.test(u.href), (r) => r.abort());
const p = await ctx.newPage();
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
const cdp = await ctx.newCDPSession(p);
await p.goto(URL_, { waitUntil: 'domcontentloaded' }); await p.waitForSelector('#shell-nav [data-dest=trips]', { timeout: 20000 }); await p.waitForTimeout(600);
await p.click('#shell-nav [data-dest=trips]'); await p.waitForSelector('#trips-list .trip-card, #trips-hero .trip-card');
await p.waitForTimeout(process.env.WX_PENDING ? 300 : +wxDelay + 800); // initial weather answers settle before the click, unless WX_PENDING
if (process.env.WX_PENDING) { /* nothing: leave them in flight */ }
await cdp.send('Emulation.setCPUThrottlingRate', { rate: +cpu });
await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
const hero = p.locator('#trips-hero .trip-card, #trips-list .trip-card').filter({ hasText: 'Long road trip' }).first();
const openBtn = hero.getByRole('button', { name: 'Open', exact: true });
await p.evaluate(() => { window.__draw = { cases: 0, firstAt: null }; window.__c = { list: 0, detail: 0, other: 0 }; window.__long.length = 0; window.__loaf.length = 0; window.__ev.length = 0; });
await cdp.send('Profiler.start');
const t = await p.evaluate(() => new Promise((res) => {
  const btn = [...document.querySelectorAll('#trips-hero .trip-card, #trips-list .trip-card')].find((c) => /Long road trip/.test(c.textContent)).querySelector('.trip-acts button');
  const t0 = performance.now(); let tHandler = 0;
  btn.addEventListener('click', () => { tHandler = performance.now(); }, { once: true });
  btn.click(); // synchronous: handler work (render, panel open, scroll) runs inside this call
  const tSync = performance.now() - t0; const routeInFirstTask = document.querySelectorAll('.route-case').length;
  requestAnimationFrame(() => { const tRaf = performance.now() - t0; requestAnimationFrame(() => { setTimeout(() => res({ routeInFirstTask, sync: tSync, firstRaf: tRaf, secondFrame: performance.now() - t0 }), 0); }); });
}));
await p.waitForTimeout(2500); // weather callbacks and deferred work land here
const prof = (await cdp.send('Profiler.stop')).profile;
const state = await p.evaluate(() => ({ c: window.__c, long: window.__long, ev: window.__ev, layers: document.querySelectorAll('.leaflet-overlay-pane path').length, labels: document.querySelectorAll('.route-label').length, detailKids: document.querySelector('#trip-detail')?.children.length, loaf: window.__loaf, draw: window.__draw, checkin: document.querySelectorAll('#trip-detail .checkin').length, rows: document.querySelectorAll('#trip-detail .plan-stop').length }));
// aggregate: self and inclusive time per function
const nodes = new Map(prof.nodes.map((n) => [n.id, n])); const parent = new Map(); for (const n of prof.nodes) for (const c of n.children || []) parent.set(c, n.id);
const self = new Map(), incl = new Map();
prof.samples.forEach((id, i) => {
  const dt = (prof.timeDeltas[i] || 0) / 1000;
  const n = nodes.get(id), name = (n.callFrame.functionName || '(anon)') + ' ' + (n.callFrame.url.split('/').pop().split('?')[0]) + ':' + n.callFrame.lineNumber;
  self.set(name, (self.get(name) || 0) + dt);
  const seen = new Set(); for (let k = id; k; k = parent.get(k)) { const m = nodes.get(k); const nm = (m.callFrame.functionName || '(anon)') + ' ' + (m.callFrame.url.split('/').pop().split('?')[0]) + ':' + m.callFrame.lineNumber; if (!seen.has(nm)) { seen.add(nm); incl.set(nm, (incl.get(nm) || 0) + dt); } }
});
const tot = new Map(); // inclusive time of every node (subtree sum), for the call tree
const subtree = (id) => { const n = nodes.get(id); return (n.__t ??= 0); };
prof.samples.forEach((id, i) => { const dt = (prof.timeDeltas[i] || 0) / 1000; for (let k = id; k; k = parent.get(k)) { const n = nodes.get(k); n.__t = (n.__t || 0) + dt; } });
const tree = []; const walk = (id, d) => { const n = nodes.get(id), t = n.__t || 0; if (t < (+process.env.TREE_MIN || 8)) return; tree.push('  '.repeat(d) + t.toFixed(0) + ' ' + (n.callFrame.functionName || '(anon)') + ' ' + n.callFrame.url.split('/').pop().split('?')[0] + ':' + n.callFrame.lineNumber); if (d < 9) for (const c of n.children || []) walk(c, d + 1); };
for (const n of prof.nodes) if (n.callFrame.functionName === (process.env.ROOT_FN || 'openDetail')) walk(n.id, 0);
if (process.env.ALL) { const root = prof.nodes[0]; walk(root.id, 0); }
const top = (m, k) => [...m].sort((a, b) => b[1] - a[1]).slice(0, k).map(([n, v]) => [n, +v.toFixed(1)]);
const out = { label, mode, cpu: +cpu, timing: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, +v.toFixed(1)])), counters: state.c, longTasks: state.long.map((l) => +l.d.toFixed(0)), clickEvents: state.ev.map((e) => ({ proc: +e.proc.toFixed(0), dur: +e.d.toFixed(0) })), draws: state.draw, loaf: state.loaf, dom: { layers: state.layers, labels: state.labels, detailKids: state.detailKids, checkin: state.checkin, rows: state.rows }, weatherRequests: wxHits, errors: errs, tree, topSelf: top(self, 12), topInclusive: top([...incl].filter(([n]) => !/^\(/.test(n)), 40).filter(([n]) => /render|redraw|draw|syncDay|openDetail|showDay|layoutLabels|assignLanes|chevron|scrollInto|checkinCell|paint|shape|mark|refreshIcons|relink|summary|notify|open\b|layout|ensure|section|party/i.test(n)).slice(0, 24) };
fs.writeFileSync(process.env.OUT || `out-${label}.json`, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
await b.close(); child.kill();
