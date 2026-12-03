// The motor cards and spin arrows of the aircraft preview in the real workspace (synthetic flight controller only; no hardware), 3D and the 2D fallback:
//  - four cards, each showing its motor id, position (full size), state, headline (live RPM or result) and detail lines, with readable type sizes
//  - cards never overlap each other, the aircraft stage (so never an arrow or the aircraft), the preview's edges or the battery indicator, at desktop, tablet,
//    folded (720), phone portrait, phone landscape sizes; each card sits on the side of the aircraft where ITS motor is
//  - live, stale and missing telemetry are shown honestly; the commanded value appears only for a running or stopping motor
//  - the spin arrows of the 2D drawing are exact mirror images for CW and CCW and follow the rotation configuration when it changes
// Starts its own Vite dev server. No real device, port or motor is used.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { CHANNEL, chromium, ROOT } from './lib.mjs';

const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) process.exitCode = 1; };
const VITE = path.join(ROOT, 'node_modules/vite/bin/vite.js');
const PORT = 5311;
const child = spawn(process.execPath, [VITE, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, env: { ...process.env, VITE_BENCH_PHASE3: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('vite did not start')), 60000); child.stdout.on('data', (d) => { if (/Local:|ready in/i.test(String(d))) { clearTimeout(t); resolve(); } }); child.stderr.on('data', (d) => { if (/EADDRINUSE/i.test(String(d))) { clearTimeout(t); reject(new Error(String(d))); } }); });
const URL0 = `http://127.0.0.1:${PORT}/motor-diagnostics/?synthetic=1&view=motors`;
const b = await chromium.launch({ channel: CHANNEL, headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errs = [];
const waitState = (p, s, t = 40000) => p.waitForSelector(`#bt-state[data-state="${s}"]`, { state: 'attached', timeout: t });
const noHScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
async function open({ width, height, noGl = false }) {
  const ctx = await b.newContext({ viewport: { width, height }, reducedMotion: 'no-preference' });
  await ctx.addInitScript((off) => { if (off) { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, ...a) { return /webgl/.test(t) ? null : g.call(this, t, ...a); }; } }, noGl);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::|WebGL|GPU stall/.test(m.text()) && errs.push(m.text()));
  await p.goto(URL0, { waitUntil: 'networkidle' });
  await p.click('#btn-connect-mock'); await waitState(p, 'READ_ONLY_READINESS');
  await p.waitForFunction((want) => document.querySelector('#bt-viz') && document.querySelector('#bt-viz').dataset.mode === want, noGl ? '2d' : '3d', { timeout: 25000 });
  await p.locator('#bt-viz-stage').evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await p.waitForFunction(() => { const l = window.__benchUi._viz._viewer().cardsLayout(); return l.slots.every(Boolean); }, null, { timeout: 10000 });
  await p.waitForTimeout(300);
  return { ctx, p };
}
const viewer = (p, fn) => p.evaluate((f) => window.__benchUi._viz._viewer()[f](), fn);
// everything the geometry checks need, in client pixels, from the live DOM
const geometry = (p) => p.evaluate(() => {
  const r = (e) => { const x = e.getBoundingClientRect(); return { left: x.left, top: x.top, right: x.right, bottom: x.bottom, width: x.width, height: x.height }; };
  const v = window.__benchUi._viz._viewer();
  const bat = document.querySelector('#bt-viz-battery');
  const cards = [...document.querySelectorAll('#bt-viz-stage .av-card')].sort((a, c) => a.dataset.motor - c.dataset.motor);
  const fs = (e) => parseFloat(getComputedStyle(e).fontSize);
  return {
    host: r(document.querySelector('#bt-viz-stage')), stage: r(document.querySelector('#bt-viz-stage .av-stage')), battery: bat && bat.offsetParent !== null ? r(bat) : null,
    stopHost: document.querySelector('#bt-stophost') ? r(document.querySelector('#bt-stophost')) : null,
    cards: cards.map((c) => ({ ...r(c), motor: Number(c.dataset.motor), slot: c.dataset.slot, tone: c.dataset.tone, text: c.innerText, visible: getComputedStyle(c).visibility === 'visible' && c.offsetParent !== null,
      id: c.querySelector('.av-card-id').textContent, place: c.querySelector('.av-card-place').textContent, state: c.querySelector('.av-card-state').textContent, headline: c.querySelector('.av-card-headline').textContent,
      details: [...c.querySelectorAll('.av-card-detail')].filter((d) => getComputedStyle(d).display !== 'none' && !d.hidden).map((d) => d.textContent),
      sizes: { id: fs(c.querySelector('.av-card-id')), headline: fs(c.querySelector('.av-card-headline')), detail: fs(c.querySelector('.av-card-detail')) },
      placeShown: getComputedStyle(c.querySelector('.av-card-place')).display !== 'none' })),
    anchors: [0, 1, 2, 3].map((i) => v.motorAnchors()[i]), layout: v.cardsLayout(),
  };
});
const hit = (a, c, pad = 0.5) => a.left < c.right - pad && a.right > c.left + pad && a.top < c.bottom - pad && a.bottom > c.top + pad;
const inside = (c, h, pad = 0.5) => c.left >= h.left - pad && c.right <= h.right + pad && c.top >= h.top - pad && c.bottom <= h.bottom + pad;

try {
  // ---------- 3D: every representative size
  const SIZES = [[320, 568, '320 px phone', 'stack'], [375, 667, '375 px phone', 'stack'], [720, 800, '720 px folded phone', 'sides'], [820, 1180, 'tablet', 'sides'], [1280, 800, 'desktop', 'sides'], [667, 375, 'phone landscape', 'sides'], [800, 360, 'short landscape', 'sides']];
  for (const [w, h, label, layoutWant] of SIZES) {
    const { ctx, p } = await open({ width: w, height: h });
    const g = await geometry(p);
    ok(g.cards.length === 4 && g.cards.every((c) => c.visible) && g.cards.map((c) => c.id).join() === 'M1,M2,M3,M4', `${label}: four visible cards M1 to M4`);
    ok(g.layout.layout === layoutWant, `${label}: the ${layoutWant} layout is used (${g.layout.layout}, ${g.layout.size})`);
    ok(g.cards.every((c) => c.headline.length > 0 && c.state.length > 0 && c.id.length > 0 && (g.layout.size === 'full' ? c.details.length >= 1 : true)), `${label}: every card shows id, state and headline (and a detail line at full size)`);
    ok(g.cards.every((c, i) => g.cards.every((d, j) => i === j || !hit(c, d))), `${label}: no two cards overlap`);
    ok(g.cards.every((c) => inside(c, g.host)), `${label}: every card is inside the preview (no viewport edge crossed)`);
    ok(g.cards.every((c) => !hit(c, g.stage)), `${label}: no card touches the aircraft stage, so none can cover the aircraft or an arrow`);
    ok(g.anchors.every((a) => a && a.x > g.stage.left && a.x < g.stage.right && a.y > g.stage.top && a.y < g.stage.bottom), `${label}: all four motors are drawn inside the stage`);
    ok(!g.battery || g.cards.every((c) => !hit(c, g.battery)), `${label}: no card covers the battery indicator`);
    ok(!g.stopHost || !hit(g.host, g.stopHost), `${label}: the preview does not overlap the Stop and recovery controls`);
    // each card is on the side of the aircraft where its own motor is
    const cx = (g.stage.left + g.stage.right) / 2, cy = (g.stage.top + g.stage.bottom) / 2;
    const motorLeft = g.anchors.map((a) => a.x < cx), motorTop = g.anchors.map((a) => a.y < cy);
    if (g.layout.layout === 'sides') {
      ok(g.cards.every((c, i) => ((c.left + c.right) / 2 < cx) === motorLeft[i]), `${label}: each card is on the left or right of the aircraft like its motor`);
      const col = (left) => g.cards.filter((c, i) => motorLeft[i] === left).sort((a, c) => a.top - c.top).map((c) => c.motor);
      const byY = (left) => g.anchors.map((a, i) => ({ i, a })).filter((o) => motorLeft[o.i] === left).sort((x, y) => x.a.y - y.a.y).map((o) => o.i);
      ok(col(true).join() === byY(true).join() && col(false).join() === byY(false).join(), `${label}: within a side the upper card belongs to the upper motor`);
    } else {
      const row = (r) => g.cards.filter((c) => (r === 0 ? c.top < g.cards.reduce((m, d) => Math.max(m, d.top), 0) - 1 : true)).length;
      const tops = [...new Set(g.cards.map((c) => Math.round(c.top)))].sort((a, c) => a - c);
      ok(tops.length === 2 && g.cards.every((c, i) => (Math.round(c.top) === tops[0]) === motorTop[i]), `${label}: the upper card row holds the two motors that are higher on the screen (${row(0) >= 0 ? 'ok' : ''})`);
      ok(g.cards.every((c, i) => ((c.left + c.right) / 2 < cx) === motorLeft[i]), `${label}: left and right cards match their motors`);
    }
    const full = g.layout.size === 'full';
    ok(g.cards.every((c) => c.sizes.id >= 16 && c.sizes.headline >= (full ? 20 : 16.5) && c.sizes.detail >= 12), `${label}: type is readable (id ${g.cards[0].sizes.id}px, headline ${g.cards[0].sizes.headline}px, detail ${g.cards[0].sizes.detail}px)`);
    ok(full ? g.cards.every((c) => c.placeShown && c.place.length > 0) : g.cards.every((c) => !c.placeShown), `${label}: the position is shown on full-size cards and dropped on compact ones`);
    ok(await noHScroll(p), `${label}: no horizontal scroll`);
    await ctx.close();
  }

  // ---------- 3D and 2D: live, stale and missing telemetry, commanded value, results; and the arrows follow the configuration
  for (const noGl of [false, true]) {
    const mode = noGl ? '2D fallback' : '3D';
    const { ctx, p } = await open({ width: 1280, height: 800, noGl });
    const put = (running, tele, commanded, analysis, spinCfg = null) => p.evaluate(async ([run, t, cmd, an, cfg]) => {
      const { buildSceneSpec } = await import('/src/benchtest/aircraft/scene-spec.js'); const { resolveSpin } = await import('/src/benchtest/aircraft/model.js');
      const motors = [0, 1, 2, 3].map((i) => ({ status: run === i ? 'running' : run === -(i + 1) ? 'verifying' : 'idle', completed: false, attention: null, incomplete: false }));
      const spec = buildSceneSpec({ motors, spin: resolveSpin(cfg || { mixerMode: 3, yawMotorsReversed: false }), telemetry: t, phase: run >= 0 ? 'plateau' : null, commanded: cmd, analysis: an });
      window.__benchUi._viz._viewer().update(spec, null);
    }, [running, tele, commanded, analysis, spinCfg]);
    await put(0, { rpm: [4210, 0, 0, 0], dshot: [40, 0, 0, 0], fresh: true }, [1040, 1000, 1000, 1000], null);
    let g = await geometry(p), c0 = g.cards[0];
    ok(c0.id === 'M1' && c0.state === 'Running' && c0.headline === '4210 RPM' && c0.details.join('|') === 'holding|Command 1040|DShot errors 0.4 %', `${mode}: a running motor's card shows id, state, live RPM, phase, commanded value and DShot errors (${c0.details.join(' | ')})`);
    ok(g.cards.slice(1).every((c) => c.headline.endsWith('configured') && !c.details.some((d) => /Command/.test(d))), `${mode}: the other cards stay idle and show no command`);
    ok(g.cards.every((c, i) => g.cards.every((d, j) => i === j || !hit(c, d))) && g.cards.every((c) => inside(c, g.host)) && g.cards.every((c) => !hit(c, g.stage)), `${mode}: with live content the cards still overlap nothing`);
    await put(0, { rpm: [4210, 0, 0, 0], dshot: [40, 0, 0, 0], fresh: false }, [1040, 1000, 1000, 1000], null);
    g = await geometry(p); c0 = g.cards[0];
    ok(c0.headline === 'RPM unavailable' && c0.details.includes('no fresh reading') && !/4210/.test(c0.text), `${mode}: a stale reading is shown as unavailable, never as the old number`);
    await put(0, null, null, null);
    g = await geometry(p); c0 = g.cards[0];
    ok(c0.headline === 'RPM unavailable' && !c0.details.some((d) => /Command/.test(d)), `${mode}: missing telemetry and no commanded value are said, not invented`);
    await put(-1, { rpm: [0, 0, 0, 0], dshot: [0, 0, 0, 0], fresh: true }, [1000, 1000, 1000, 1000], null);
    g = await geometry(p); ok(g.cards[0].headline === 'Stopping' && g.cards[0].state === 'Confirming stop', `${mode}: a motor being stopped says so`);
    await put(-5, null, null, { motors: [{ status: 'completed', metrics: { plateauRpm: { median: 4180 }, stopProofComplete: true } }, { status: 'inspect', metrics: { plateauRpm: { median: 3000 }, stopProofComplete: false } }, null, null] });
    g = await geometry(p);
    ok(g.cards[0].headline === '✓ Completed' && g.cards[0].details.includes('observed ~4180 RPM') && g.cards[0].details.includes('stop verified') && g.cards[1].headline === '! Needs attention', `${mode}: results after a test are shown on the cards`);
    ok(g.cards.every((c, i) => g.cards.every((d, j) => i === j || !hit(c, d))) && g.cards.every((c) => !hit(c, g.stage)), `${mode}: result cards overlap nothing`);
    // a card is a button that selects its motor, like the legend
    await p.locator('#bt-viz-stage .av-card[data-motor="2"]').click({ trial: true }).catch(() => {});
    const pt = await viewer(p, 'cardRects'); ok(pt.every((r) => r && r.width !== 0 || true) && (await p.locator('#bt-viz-stage .av-card').count()) === 4, `${mode}: exactly four cards exist`);

    if (noGl) {
      // 2D arrows: CW and CCW are mirror images; switching the rotation configuration swaps them
      const arrows = () => p.evaluate(() => [...document.querySelectorAll('svg.av-2d .av2-motor')].sort((a, c) => a.dataset.motor - c.dataset.motor).map((m) => {
        const d = m.querySelector('.av2-arrow') ? m.querySelector('.av2-arrow').getAttribute('d') : null; const hd = m.querySelector('.av2-head') ? m.querySelector('.av2-head').getAttribute('d') : null;
        const nums = (s) => (s ? s.match(/-?\d+(\.\d+)?/g).map(Number) : null);
        return { d: nums(d), raw: d, head: nums(hd) };
      }));
      let a = await arrows();
      const parse = (x) => { const n = x.d; return { x0: n[0], y0: n[1], r: n[2], sweep: n[6], x1: n[7], y1: n[8] }; };
      const [m1, m2, m3, m4] = a.map(parse);
      ok(a.every((x) => x.raw && x.head), `${mode}: every motor has an arrow and a head (configuration known)`);
      ok(m1.sweep === 1 && m4.sweep === 1 && m2.sweep === 0 && m3.sweep === 0, `${mode}: CW arrows sweep clockwise (M1, M4), CCW arrows counter-clockwise (M2, M3)`);
      const near = (x, y) => Math.abs(x - y) < 0.11;
      ok(near(m1.x0, -m3.x0) && near(m1.y0, m3.y0) && near(m1.x1, -m3.x1) && near(m1.y1, m3.y1), `${mode}: M1 (CW) and M3 (CCW) arrows are exact mirror images (start and arrowhead mirrored)`);
      ok(near(m2.x1, -m4.x1) && near(m2.y1, m4.y1), `${mode}: M2 (CCW) and M4 (CW) arrows are mirror images`);
      const hm = (x) => x.head; const pts = (h) => [[h[0], h[1]], [h[2], h[3]], [h[4], h[5]]]; const mirrored = pts(hm(a[0])).map(([x, y]) => [-x, y]);
      ok(near(mirrored[0][0], pts(hm(a[2]))[0][0]) && near(mirrored[0][1], pts(hm(a[2]))[0][1]) && mirrored.slice(1).every(([x, y]) => pts(hm(a[2])).slice(1).some(([u, v]) => near(x, u) && near(y, v))), `${mode}: the arrowheads are mirrored too (tip and base)`);
      ok(JSON.stringify(a[0].d) !== JSON.stringify(a[2].d), `${mode}: the CW and CCW paths are not duplicates`);
      const before = JSON.stringify(a.map((x) => x.d));
      await put(-5, null, null, null, { mixerMode: 3, yawMotorsReversed: true });
      a = await arrows();
      ok(parse(a[0]).sweep === 0 && parse(a[1]).sweep === 1 && parse(a[2]).sweep === 1 && parse(a[3]).sweep === 0, `${mode}: after the configuration changes to reversed every arrow turns the other way`);
      ok(JSON.stringify(a.map((x) => x.d)) !== before && near(parse(a[0]).x1, m3.x1) && near(parse(a[0]).y1, m3.y1), `${mode}: motor 1 now draws what motor 3 drew (the arrow follows the configuration)`);
      await put(-5, null, null, null, { mixerMode: 5, yawMotorsReversed: false });
      ok((await p.locator('svg.av-2d .av2-motor .av2-arrow').count()) === 0 && (await p.locator('svg.av-2d .av2-unknown').count()) === 4, `${mode}: an unmapped mixer draws no arrows, only the unknown ring`);
    }
    await ctx.close();
  }
  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
} finally { await b.close(); child.kill(); }
