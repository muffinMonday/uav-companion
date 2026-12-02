// Mobile UX fixes in the new shell: the route-legs summary sits just above the marker sheet (8 to 12 px) and clear of the scale bar, grows upward when expanded and follows the
// sheet when it expands, collapses and closes; the dashboard summary pill is hidden (not just disabled) while the marker sheet is open on a compact layout, comes back when
// it closes, keeps its state, and is unchanged on wider layouts and across fold / unfold. Starts its own VITE_NEW_SHELL=1 dev server (port 5208).
import { spawn } from 'node:child_process';
import path from 'node:path';
import { CHANNEL, chromium, ROOT, OUT } from './lib.mjs';
const NEWEST_SEEN = '2026-11-22-shell-nav'; // the newest What's new entry of a VITE_NEW_SHELL build (lib.mjs's LATEST_SEEN is the default build's): a visitor who has seen it starts with the summary pill
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const errs = [];
const PORT = 5208, URL_ = `http://127.0.0.1:${PORT}/`;
const child = spawn(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, env: { ...process.env, VITE_NEW_SHELL: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('vite did not start')), 60000); child.stdout.on('data', (d) => { if (/Local:|ready in/i.test(String(d))) { clearTimeout(t); res(); } }); child.stderr.on('data', (d) => { if (/EADDRINUSE/i.test(String(d))) { clearTimeout(t); rej(new Error(String(d))); } }); });
process.on('exit', () => child.kill());
const b = await chromium.launch({ channel: CHANNEL, headless: true });

const iso = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const D = iso(5);
const trips = [{ id: 't1', name: 'Hubei', startDate: D, endDate: D, description: '', color: '#e91e63', created: '2026-01-01T00:00:00.000Z' }];
const items = [
  { id: 'a', type: 'photo', name: 'Alpha', note: 'First stop', lat: 30.590, lon: 114.300, created: '2026-11-01T00:00:01.000Z', tripId: 't1', date: D, order: 1 },
  { id: 'b', type: 'photo', name: 'Bravo', note: 'Second stop', lat: 30.600, lon: 114.310, created: '2026-11-01T00:00:02.000Z', tripId: 't1', date: D, order: 2 },
];
async function open(vp, touch = true) {
  const ctx = await b.newContext({ viewport: vp, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce' });
  await ctx.addInitScript(([po, tr, seen]) => {
    if (sessionStorage.__seeded) return; sessionStorage.__seeded = '1';
    localStorage.setItem('uavzones.v1.pois', JSON.stringify({ v: 1, items: po }));
    localStorage.setItem('uavzones.v1.trips', JSON.stringify({ v: 1, trips: tr }));
    localStorage.setItem('uavzones.v1.dash', JSON.stringify({ v: 1, welcomed: true, seen }));
    localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view: { lat: 30.595, lon: 114.305, zoom: 14 }, basemap: 'osm', autoWeather: false, fetchAltitude: false }));
  }, [items, trips, NEWEST_SEEN]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::|zone data|401/.test(m.text()) && errs.push(m.text()));
  await p.goto(URL_, { waitUntil: 'networkidle' }); await p.waitForTimeout(1200);
  return { ctx, p };
}
const rect = (p, sel) => p.evaluate((s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, h: r.height, shown: cs.display !== 'none' && cs.visibility !== 'hidden' && r.height > 0 }; }, sel);
const dashState = (p) => p.evaluate(() => ({ dash: !document.getElementById('dash').hidden, peek: !document.getElementById('dash-peek').hidden, tab: !document.getElementById('dash-tab').hidden }));
const shown = async (p, sel) => !!(await rect(p, sel))?.shown;
const openMarker = async (p, name) => { await p.locator(`.leaflet-marker-icon[title="${name}"]`).first().dispatchEvent('click'); await p.waitForSelector('#marker-host:not([hidden]) h3', { timeout: 8000 }); await p.waitForTimeout(500); };
const overlap = (a, c) => a && c && a.left < c.right && a.right > c.left && a.top < c.bottom && a.bottom > c.top;

// ---------- a folded phone (375 x 700)
{
  const { ctx, p } = await open({ width: 375, height: 700 });
  const before = await dashState(p);
  ok(before.peek && !before.dash && await shown(p, '#dash-peek'), 'the dashboard starts as its summary pill');
  const saved0 = await p.evaluate(() => localStorage.getItem('uavzones.v1.dash'));
  await openMarker(p, 'Alpha');
  ok(await p.evaluate(() => document.body.dataset.mh) === 'bottom', 'the marker panel is the bottom sheet at 375 px');
  ok(!(await shown(p, '#dash-peek')) && !(await shown(p, '#dash-tab')) && !(await shown(p, '#dash')), 'the summary pill is gone (display none, not just inert) while the marker panel is open');
  ok((await dashState(p)).peek, 'the dashboard itself still says "peek": its state was not changed');
  const gapOf = async () => { const h = await rect(p, '#marker-host'), c = await rect(p, '.route-summary'); return { gap: h.top - c.bottom, host: h, chip: c }; };
  let g = await gapOf();
  ok(g.chip.shown && g.gap >= 8 && g.gap <= 12, `the route legs bar is ${g.gap.toFixed(1)} px above the marker panel (8 to 12)`);
  const scale = () => rect(p, '.leaflet-control-scale');
  ok(!overlap(await scale(), g.chip), 'collapsed: the scale bar is not under the route legs bar');
  await p.screenshot({ path: `${OUT}/mobile-ux-shell-compact.png` });
  // expanded legs grow upward, scroll, never cover the panel, and the scale bar moves clear of them
  await p.click('.route-summary-status'); await p.waitForTimeout(250);
  g = await gapOf();
  ok(g.gap >= 8 && g.gap <= 12 && g.chip.h > 60, `expanded: still ${g.gap.toFixed(1)} px above the panel and taller (${g.chip.h.toFixed(0)} px): it grew upward`);
  ok(await p.evaluate(() => { const d = document.querySelector('.route-summary-detail'); return ['auto', 'scroll'].includes(getComputedStyle(d).overflowY); }), 'the leg list is scrollable');
  ok(!overlap(await scale(), g.chip) && (await scale()).bottom <= g.chip.top + 1, 'expanded: the scale bar rose above the route legs');
  await p.screenshot({ path: `${OUT}/mobile-ux-shell-expanded.png` });
  await p.click('.route-summary-status'); await p.waitForTimeout(250);
  // the sheet expands and collapses: the bar follows
  await p.locator('#marker-host .pop-toggle').first().click(); await p.waitForTimeout(500);
  const hExp = (await gapOf());
  ok(hExp.gap >= 8 && hExp.gap <= 12 && hExp.host.h > g.host.h, `sheet expanded (${hExp.host.h.toFixed(0)} px): the bar moved up with it (gap ${hExp.gap.toFixed(1)})`);
  ok(!(await shown(p, '#dash-peek')), 'the pill stays hidden while the sheet is expanded');
  await p.locator('#marker-host .pop-toggle').first().click(); await p.waitForTimeout(500);
  const hCol = await gapOf();
  ok(hCol.gap >= 8 && hCol.gap <= 12 && Math.abs(hCol.host.h - g.host.h) < 2, `sheet collapsed again: the bar is back (gap ${hCol.gap.toFixed(1)})`);
  // switching marker keeps everything
  await p.evaluate(() => document.querySelector('#marker-host .pop-close')?.click()); await p.waitForTimeout(400);
  ok(await p.evaluate(() => document.body.dataset.mh) === undefined, 'closing the panel removes the sheet marker');
  ok(await shown(p, '#dash-peek') && !(await shown(p, '#dash')), 'the summary pill is back once the panel is closed');
  ok(await p.evaluate(() => localStorage.getItem('uavzones.v1.dash')) === saved0, 'the saved dashboard settings were not touched');
  const after = await dashState(p);
  ok(after.peek === before.peek && after.dash === before.dash && after.tab === before.tab, 'the dashboard state is exactly what it was');
  await ctx.close();
}

// ---------- an expanded dashboard keeps its state through a marker panel
{
  const { ctx, p } = await open({ width: 375, height: 700 });
  await p.click('#dash-peek'); await p.waitForTimeout(400);
  ok((await dashState(p)).dash, 'the dashboard is expanded');
  await p.evaluate(() => { document.getElementById('dash-body').scrollTop = 40; });
  await openMarker(p, 'Alpha');
  ok(!(await shown(p, '#dash')) && !(await shown(p, '#dash-peek')), 'with the marker panel open an expanded dashboard does not sit behind it');
  ok((await dashState(p)).dash, 'and it is still "expanded" underneath: nothing was minimised or reset');
  await p.evaluate(() => document.querySelector('#marker-host .pop-close')?.click()); await p.waitForTimeout(500);
  ok(await shown(p, '#dash') && (await dashState(p)).dash, 'closing the marker panel shows the expanded dashboard again');
  ok(await p.evaluate(() => document.getElementById('dash-body').scrollTop) === 40, 'its scroll position survived');
  await ctx.close();
}

// ---------- fold / unfold and orientation while the marker panel is open
{
  const { ctx, p } = await open({ width: 375, height: 700 });
  await openMarker(p, 'Alpha');
  ok(!(await shown(p, '#dash-peek')), 'folded: pill hidden');
  await p.setViewportSize({ width: 1000, height: 700 }); await p.waitForTimeout(800); // unfolded: the panel docks at the side
  const mode = await p.evaluate(() => document.body.dataset.mh);
  ok(mode === 'side' && (await shown(p, '#dash') || await shown(p, '#dash-peek')), `unfolded (${mode} dock): the dashboard is shown again`);
  const hs = await rect(p, '#marker-host'), cs = await rect(p, '.route-summary');
  ok(cs.shown && !overlap(hs, cs), 'unfolded: the route legs bar keeps clear of the side panel');
  await p.setViewportSize({ width: 375, height: 700 }); await p.waitForTimeout(800); // folded again
  ok(await p.evaluate(() => document.body.dataset.mh) === 'bottom' && !(await shown(p, '#dash-peek')) && !(await shown(p, '#dash')), 'folded again: the pill is hidden again');
  const h = await rect(p, '#marker-host'), c = await rect(p, '.route-summary');
  ok(h.top - c.bottom >= 8 && h.top - c.bottom <= 12, `and the route legs bar is back above the panel (${(h.top - c.bottom).toFixed(1)} px)`);
  await p.setViewportSize({ width: 700, height: 375 }); await p.waitForTimeout(800); // landscape
  const mm = await p.evaluate(() => document.body.dataset.mh);
  ok(!!(await shown(p, '#dash') || await shown(p, '#dash-peek') || await shown(p, '#dash-tab')) === (mm === 'side'), `landscape 700 x 375 (${mm}): the dashboard follows the layout rule`);
  await ctx.close();
}

// ---------- a desktop: nothing changes
{
  const { ctx, p } = await open({ width: 1400, height: 900 }, false);
  ok((await dashState(p)).dash, 'desktop: the dashboard starts open');
  await openMarker(p, 'Alpha');
  ok(await p.evaluate(() => document.body.dataset.mh) === 'side' && await shown(p, '#dash'), 'desktop: with the marker panel at the side the dashboard stays visible');
  const hs = await rect(p, '#marker-host'), cs = await rect(p, '.route-summary');
  ok(!overlap(hs, cs) && cs.bottom <= (await p.evaluate(() => innerHeight)) - 8, 'desktop: the route legs bar keeps its place beside the side panel');
  await ctx.close();
}

ok(errs.length === 0, 'no console errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
await b.close(); child.kill();
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
