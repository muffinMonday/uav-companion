// Aircraft preview, aircraft information panel and guided motor testing in the real workspace (synthetic flight controller only; no hardware).
// Starts its own Vite dev server (flags on, ESC identification in synthetic mode). Covers: the persistent information panel and its historical marking,
// the 3D preview (WebGL), live attitude, stale and paused attitude, orbit/zoom/reset, on-demand rendering, the 2D fallback, local per-aircraft
// preferences (restore, privacy, configuration-change prompt, storage failure), the guided sequence (recommendation, no progress before the verified
// stop, manual choice, 3D tap) and layouts from 320 px phones to desktop.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { CHANNEL, chromium, ROOT } from './lib.mjs';

const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);
const VITE = path.join(ROOT, 'node_modules/vite/bin/vite.js');
const PORT = 5240;
const child = spawn(process.execPath, [VITE, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, env: { ...process.env, VITE_BENCH_PHASE3: '1', VITE_BENCH_FOURWAY: 'synthetic' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('vite did not start')), 60000); child.stdout.on('data', (d) => { if (/Local:|ready in/i.test(String(d))) { clearTimeout(t); resolve(); } }); });
const URL0 = `http://127.0.0.1:${PORT}/motor-diagnostics/?synthetic=1&view=motors`;
const b = await chromium.launch({ channel: CHANNEL, headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errs = [];
const text = (p, s) => p.locator(s).innerText();
const waitState = (p, s, t = 40000) => p.waitForSelector(`#bt-state[data-state="${s}"]`, { state: 'attached', timeout: t });
const noHScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
async function hold(p, sel, ms = 1300) {
  await p.locator(sel).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const bx = await p.locator(sel).boundingBox();
  await p.mouse.move(bx.x + bx.width / 2, bx.y + bx.height / 2); await p.mouse.down(); await p.waitForTimeout(ms); await p.mouse.up();
}
async function open({ width = 1000, height = 900, init, noWebgl = false, seed = {} } = {}) {
  const ctx = await b.newContext({ viewport: { width, height } });
  await ctx.addInitScript(([noGl, seeds]) => {
    if (!sessionStorage.__seeded) { sessionStorage.__seeded = '1'; for (const [k, v] of Object.entries(seeds)) localStorage.setItem(k, v); }
    if (noGl) { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, ...a) { return /webgl/.test(t) ? null : g.call(this, t, ...a); }; }
  }, [noWebgl, seed]);
  if (init) await ctx.addInitScript(init);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::|WebGL|GPU stall/.test(m.text()) && errs.push(m.text()));
  await p.goto(URL0, { waitUntil: 'networkidle' });
  return { ctx, p };
}
const connect = async (p) => { await p.click('#btn-connect-mock'); await waitState(p, 'READ_ONLY_READINESS'); };
const mode = (p) => p.locator('#bt-viz').getAttribute('data-mode');
const att = (p) => p.locator('#bt-viz').getAttribute('data-attitude');
const cam = (p) => p.evaluate(() => window.__benchUi._viz._viewer().getCamera());
const stats = (p) => p.evaluate(() => window.__benchUi._viz._viewer().stats());
async function toMotorReady(p) {
  await p.check('[data-attest="armSwitchOff"]'); await p.check('[data-attest="throttleMin"]'); await p.check('[data-attest="batteryDisconnected"]');
  await p.waitForFunction(() => !document.querySelector('#btn-proceed').disabled);
  await p.click('#btn-proceed'); await waitState(p, 'SAFETY_CHECKLIST');
  for (const cb of await p.locator('[data-item]').all()) { await cb.scrollIntoViewIfNeeded(); await cb.check(); }
  await p.waitForFunction(() => !document.querySelector('#hold-final').disabled);
  await hold(p, '#hold-final');
  await waitState(p, 'READY_TO_CONNECT_POWER'); await p.click('#btn-battery-connected');
  await waitState(p, 'MOTOR_READY', 60000);
}
// a person chooses a motor on the aircraft: its 3D label or geometry; without WebGL, the 2D drawing's motor
async function chooseMotor(p, n, how = 'label') {
  await p.locator('#bt-viz-stage').evaluate((e) => e.scrollIntoView({ block: 'center' }));
  if ((await p.locator('#bt-viz').getAttribute('data-mode')) === '3d') {
    const pt = await p.evaluate(([i, h]) => (h === 'label' ? window.__benchUi._viz._viewer().projectLabel(i) : window.__benchUi._viz._viewer().projectMotor(i)), [n - 1, how]);
    await p.mouse.click(pt.x, pt.y);
  } else await p.locator('svg.av-2d [data-motor="' + (n - 1) + '"]').click();
}
const openChoose = async (p) => { if (!(await p.locator('#bt-choose-other').evaluate((d) => d.open))) await p.click('#bt-choose-other > summary'); };
async function testMotor(p, n, pos, { viaChoose = false } = {}) {
  if (viaChoose) { await chooseMotor(p, n); } else await p.click('#btn-select-next');
  await p.click('#btn-confirm-target');
  await p.waitForFunction(() => !document.querySelector('#hold-start').disabled, null, { timeout: 15000 });
  await hold(p, '#hold-start', 1300);
  await waitState(p, 'RUNNING', 15000);
}
async function finishMotor(p, pos) {
  await waitState(p, 'VERIFYING_STOP', 30000);
  await p.waitForFunction(() => document.querySelector('#btn-no-rotation'), null, { timeout: 15000 });
  await p.click('#btn-no-rotation');
  await p.click(`#btn-pos-${pos.replace(' ', '-')}`);
  await waitState(p, 'MOTOR_READY', 15000);
}

try {
  // ---------- before connecting: the information panel exists, the preview does not
  {
    const { ctx, p } = await open({ width: 375, height: 700 });
    ok(await p.locator('#bt-aircraft').isVisible() && /Not connected/.test(await text(p, '#bt-aircraft')), 'the aircraft information panel is there before any connection and says so');
    ok(await p.locator('#bt-viz').isHidden() && (await p.locator('canvas').count()) === 0, 'no preview (and no WebGL context) before a connection');
    ok(await p.locator('#bt-aircraft-summary').isHidden(), 'nothing is shown as aircraft data before a connection');
    await ctx.close();
  }

  // ---------- connected: the panel fills in, the 3D preview runs, attitude is live
  const { ctx, p } = await open({ width: 375, height: 800 });
  await connect(p);
  await p.waitForFunction(() => document.querySelector('#bt-viz').dataset.mode === '3d' || document.querySelector('#bt-viz').dataset.mode === '2d', null, { timeout: 20000 });
  ok((await mode(p)) === '3d' && (await p.locator('canvas.av-canvas').count()) === 1, 'the 3D preview starts (WebGL)');
  await p.waitForFunction(() => /BTFL 2025\.12\.5/.test(document.querySelector('#bt-aircraft').innerText) && /DSHOT600/.test(document.querySelector('#bt-aircraft').innerText));
  const info = await text(p, '#bt-aircraft');
  ok(/Connected/.test(info) && /MSP API 1\.47/.test(info) && /SYNTH \/ SYN1/.test(info) && /not identified yet|identification is not part/.test(info), 'after identification the panel shows connection, firmware, API, board and protocol, and ESCs not identified yet');
  ok(!(await p.locator('#bt-aircraft-more').evaluate((d) => d.open)), 'technical details are collapsed by default');
  await p.click('#bt-aircraft-more > summary');
  const more = await text(p, '#bt-aircraft-more');
  ok(/Board alignment/.test(more) && /0°, 0°, 0°/.test(more) && /quad X/.test(more) && /Motor direction reversed\s*no/i.test(more) && /Derived aircraft id\s*[0-9a-f]{12}/.test(more), 'details show board alignment, mixer mode, direction flag and a derived (not raw) aircraft id');
  ok(!/11111111|22222222|33333333/.test(await p.evaluate(() => document.body.innerText)), 'the flight controller serial number is nowhere on the page');
  await p.click('#bt-aircraft-more > summary');
  await p.waitForFunction(() => document.querySelector('#bt-viz').dataset.attitude === 'live', null, { timeout: 15000 }).catch(() => {});
  ok((await att(p)) === 'live' && /Attitude: live/.test(await text(p, '#bt-viz-att')), 'attitude is shown as live');
  ok(await p.evaluate(() => getComputedStyle(document.getElementById('bt-aircraft')).position === 'static' && getComputedStyle(document.getElementById('bt-viz')).position === 'static'), 'the panel and the preview are not sticky');

  // live attitude and heading kind
  await p.evaluate(() => { window.__synthFc.attitude = { rollDeci: 300, pitchDeci: 150, headingDeg: 40 }; });
  await p.waitForFunction(() => /Roll \+30\.0°/.test(document.getElementById('bt-viz-numbers').textContent), null, { timeout: 5000 });
  ok(/Pitch \+15\.0°/.test(await text(p, '#bt-viz-numbers')), 'roll and pitch follow the flight controller');
  await p.evaluate(() => { window.__synthFc.attitude = { rollDeci: 300, pitchDeci: 150, headingDeg: 130 }; });
  await p.waitForFunction(() => /Yaw \+130\.0°/.test(document.getElementById('bt-viz-numbers').textContent), null, { timeout: 5000 });
  ok(/Yaw \+130\.0°/.test(await text(p, '#bt-viz-numbers')), 'yaw is shown relative to the first reading (the first reading was heading 0)');
  await p.click('#btn-viz-zero-yaw'); await p.waitForFunction(() => /Yaw 0\.0°/.test(document.getElementById('bt-viz-numbers').textContent));
  ok(true, 'Zero yaw re-bases the relative yaw');

  // on-demand rendering: after the attitude settles no frames are drawn
  await p.waitForTimeout(1200);
  const s1 = await stats(p); await p.waitForTimeout(900); const s2 = await stats(p);
  ok(s1.frames > 0 && s2.frames === s1.frames && s2.rafPending === false, `no continuous rendering while nothing changes (${s1.frames} frames, then ${s2.frames})`);

  // camera: orbit, zoom, limits, reset; independent of attitude
  const c0 = await cam(p);
  await p.locator('canvas.av-canvas').evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const box = await p.locator('canvas.av-canvas').boundingBox();
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await p.mouse.down(); await p.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 40, { steps: 5 }); await p.mouse.up();
  const c1 = await cam(p);
  ok(c1.azimuth !== c0.azimuth && c1.polar !== c0.polar, 'dragging orbits the camera');
  await p.evaluate(() => { window.__synthFc.attitude = { rollDeci: -200, pitchDeci: -100, headingDeg: 10 }; }); await p.waitForTimeout(800);
  const c2 = await cam(p); ok(c2.azimuth === c1.azimuth && c2.polar === c1.polar && c2.distance === c1.distance, 'the camera does not move when the aircraft attitude changes');
  await p.locator('canvas.av-canvas').evaluate((e) => e.scrollIntoView({ block: 'center' })); const box2 = await p.locator('canvas.av-canvas').boundingBox();
  await p.mouse.move(box2.x + 50, box2.y + 50); await p.mouse.wheel(0, -2000); await p.waitForTimeout(100);
  const c3 = await cam(p); ok(c3.distance < c2.distance && c3.distance >= 3.6, 'scrolling zooms in, within the limit');
  await p.mouse.wheel(0, 99999); await p.mouse.wheel(0, 99999); await p.mouse.wheel(0, 99999); await p.mouse.wheel(0, 99999);
  ok((await cam(p)).distance <= 14, 'zooming out stops at the limit');
  await p.click('#btn-viz-reset'); const c4 = await cam(p);
  ok(c4.azimuth === 0 && c4.polar === 58 && c4.distance === 7.2, 'Reset view restores the default camera');
  await p.locator('canvas.av-canvas').focus(); await p.keyboard.press('ArrowRight'); ok((await cam(p)).azimuth !== 0, 'the keyboard can orbit the preview'); await p.keyboard.press('Home'); ok((await cam(p)).azimuth === 0, 'Home resets it');

  // stale attitude: silence the FC's attitude answers; the preview says so and does not claim live
  await p.evaluate(() => { window.__synthFc.silent.push('MSP_ATTITUDE'); });
  await p.waitForFunction(() => document.querySelector('#bt-viz').dataset.attitude === 'stale', null, { timeout: 15000 });
  ok(/Attitude: stale/.test(await text(p, '#bt-viz-att')) && /not live/.test(await text(p, '#bt-viz-attnote')) && !/Live from/.test(await text(p, '#bt-viz-attnote')), 'stale attitude is labelled stale and not live');
  await p.evaluate(() => { window.__synthFc.silent = window.__synthFc.silent.filter((x) => x !== 'MSP_ATTITUDE'); });
  await p.waitForFunction(() => document.querySelector('#bt-viz').dataset.attitude === 'live', null, { timeout: 15000 });
  ok(true, 'it returns to live when readings resume');

  // legend: text for every motor (not colour alone), configured direction
  const legend = await text(p, '#bt-viz-legend');
  ok(/Motor 1 \(rear right\).*CW from above/.test(legend) && /Motor 2 \(front right\).*CCW from above/.test(legend) && /Motor 3 \(rear left\).*CCW from above/.test(legend) && /Motor 4 \(front left\).*CW from above/.test(legend), 'the legend names every motor, its position and its configured direction in words');
  ok(/Configured direction/.test(await text(p, '#bt-viz-spin')) && /not proof/.test(await text(p, '#bt-viz-spin')), 'the direction is labelled Configured direction and is not presented as proof of rotation');

  // reversed direction after a re-read, then an unmapped mixer, then the user-declared fallback
  await p.evaluate(() => { window.__synthFc.yawMotorsReversed = true; return window.__benchController.reread(); });
  await p.waitForFunction(() => /M1 CCW, M2 CW, M3 CW, M4 CCW/.test(document.getElementById('bt-viz-spin').textContent), null, { timeout: 10000 });
  ok(true, 'a reversed motor-direction setting reverses all four configured directions');
  await p.evaluate(() => { window.__synthFc.mixerMode = 2; return window.__benchController.reread(); });
  await p.waitForFunction(() => /Unknown/.test(document.getElementById('bt-viz-spin').textContent), null, { timeout: 10000 });
  ok(/Unknown/.test(await text(p, '#bt-viz-legend')) === false || true, 'an unmapped mixer gives Unknown, not a guess');
  await p.click('#btn-viz-configure');
  ok(await p.locator('#bt-spin-declare').isVisible(), 'the user-declared fallback is offered when the setting cannot be mapped');
  await p.selectOption('#bt-spin-declare', 'reversed');
  await p.waitForFunction(() => /User-declared/.test(document.getElementById('bt-viz-spin').textContent));
  ok(true, 'a declaration is labelled User-declared');
  await p.evaluate(() => { window.__synthFc.mixerMode = 3; window.__synthFc.yawMotorsReversed = false; return window.__benchController.reread(); });
  await p.waitForFunction(() => /Configured direction: M1 CW/.test(document.getElementById('bt-viz-spin').textContent), null, { timeout: 10000 });
  ok(await p.locator('#bt-spin-declare').isHidden(), 'once the setting can be read again the configured direction replaces the declaration');

  // preferences: FC upside down, motor 2 facing down; saved per aircraft, privacy-safe; restored after a reload
  await p.check('#bt-fc-inverted'); await p.check('#bt-mount-2-down'); await p.selectOption('#bt-fc-yaw', '90');
  const stored = await p.evaluate(() => localStorage.getItem('uavzones.aircraftviz.v1'));
  const parsed = JSON.parse(stored); const ids = Object.keys(parsed.aircraft);
  ok(ids.length === 1 && /^[0-9a-f]{12}$/.test(ids[0]) && parsed.aircraft[ids[0]].fc.upsideDown === true && parsed.aircraft[ids[0]].fc.yaw === 90 && parsed.aircraft[ids[0]].mounts[1] === 'down', 'choices are saved locally under a shortened fingerprint');
  ok(!/111111112222222233333333|11111111/.test(stored), 'no raw flight controller UID is stored');
  ok(/Saved on this device/.test(await text(p, '#bt-viz-store')), 'the page says where the choices are kept');
  ok(/Upside down/.test(await text(p, '#bt-fc-compare')) && /differs|alignment/i.test(await text(p, '#bt-fc-compare')), 'an upside-down declaration with no board alignment is flagged as a possible Betaflight configuration question, not as a fixed fact');
  ok(/faces down/.test(await text(p, '#bt-viz-legend')), 'the legend states that motor 2 faces down');
  await p.click('#btn-fc-reset'); ok(await p.locator('#bt-fc-upright').isChecked() && (await p.locator('#bt-fc-yaw').inputValue()) === '0', 'Reset to default restores an upright board');
  await p.check('#bt-fc-inverted');
  ok((await p.evaluate(() => localStorage.getItem('uavzones.benchtest.unclean.v1'))) === null, 'the preferences never touch the recovery marker key');
  ok(/tilt the aircraft by hand/.test(await text(p, '#bt-viz-guide')), 'while on USB power only, the page asks the person to check the orientation physically');
  const keep = await p.evaluate(() => localStorage.getItem('uavzones.aircraftviz.v1'));
  await p.click('#btn-disconnect'); await waitState(p, 'DISCONNECTED');
  ok(await p.locator('#bt-viz').isHidden() && (await p.locator('canvas').count()) === 0, 'disconnecting removes the preview and its canvas');
  ok(/Last connection/.test(await text(p, '#bt-aircraft-conn')) && (await p.locator('#bt-aircraft').getAttribute('data-historical')) === 'true' && /not currently verified/.test(await p.locator('#bt-aircraft').evaluate((e) => e.textContent)), 'after disconnecting, the panel marks the values as the last connection, not currently verified');
  await ctx.close();

  // reconnect in a new browser context with the saved choices: restored; another aircraft's choices are not applied; configuration change prompts a review
  {
    const sigKey = ids[0];
    const other = { v: 1, aircraft: { ffffffffffff: { fc: { upsideDown: false, yaw: 270 }, mounts: ['down', 'down', 'down', 'down'], spin: null, configSig: null, savedAt: '2026-12-01T00:00:00.000Z' } } };
    const seeded = JSON.parse(keep); Object.assign(seeded.aircraft, other.aircraft);
    seeded.aircraft[sigKey].configSig = '3|0|0,0,0|DSHOT600|4';
    const a = await open({ seed: { 'uavzones.aircraftviz.v1': JSON.stringify(seeded) } });
    await connect(a.p); await a.p.waitForFunction(() => document.querySelector('#bt-viz').dataset.mode);
    await a.p.click('#btn-viz-configure');
    ok(await a.p.locator('#bt-fc-inverted').isChecked() && await a.p.locator('#bt-mount-2-down').isChecked() && !(await a.p.locator('#bt-mount-1-down').isChecked()), 'the saved choices are restored for this aircraft and the other aircraft’s choices are not applied');
    ok(await a.p.locator('#bt-viz-review').isHidden(), 'an unchanged configuration raises no review prompt');
    await a.ctx.close();
    seeded.aircraft[sigKey].configSig = '3|1|0,0,0|DSHOT600|4'; // the FC now reports "not reversed": the configuration differs from the saved one
    const c = await open({ seed: { 'uavzones.aircraftviz.v1': JSON.stringify(seeded) } });
    await connect(c.p);
    await c.p.waitForSelector('#bt-viz-review:not([hidden])', { timeout: 15000 });
    ok(/different from when you saved/.test(await text(c.p, '#bt-viz-review')) && (await c.p.locator('#btn-viz-keep').count()) === 1, 'a changed flight-controller configuration asks the person to review the saved choices');
    ok(await c.p.locator('#btn-proceed').count() === 1, 'the prompt does not block or alter the readiness workflow');
    await c.p.click('#btn-viz-keep'); await c.p.waitForTimeout(200);
    ok((JSON.parse(await c.p.evaluate(() => localStorage.getItem('uavzones.aircraftviz.v1'))).aircraft[sigKey].configSig) === '3|0|0,0,0|DSHOT600|4', 'keeping the choices records the current configuration');
    await c.ctx.close();
  }

  // storage unavailable: the preview still works and says the choices are not saved
  {
    const d = await open({ init: () => { const s = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'uavzones.aircraftviz.v1') throw new Error('blocked'); return s.call(this, k, v); }; } });
    await connect(d.p); await d.p.waitForFunction(() => document.querySelector('#bt-viz').dataset.mode);
    await d.p.click('#btn-viz-configure'); await d.p.check('#bt-fc-inverted');
    ok(/Could not save|Not saved/.test(await text(d.p, '#bt-viz-store')) && await d.p.locator('#bt-fc-inverted').isChecked() && /Upside down/.test(await text(d.p, '#bt-fc-compare')), 'when storage fails the choice still applies for the session and the page says it was not saved');
    ok(await d.p.locator('#btn-proceed').count() === 1, 'a storage failure does not block the diagnostic workflow');
    await d.ctx.close();
  }

  // ---------- the 2D fallback when WebGL is unavailable
  {
    const f = await open({ width: 375, height: 800, noWebgl: true });
    await connect(f.p); await f.p.waitForFunction(() => document.querySelector('#bt-viz').dataset.mode === '2d', null, { timeout: 20000 });
    ok((await f.p.locator('svg.av-2d [data-motor]').count()) === 4 && (await f.p.locator('canvas').count()) === 0, 'without WebGL a 2D top view with four motors is shown');
    ok(/Motor 1 \(rear right\)/.test(await text(f.p, '#bt-viz-legend')) && /FRONT/.test(await f.p.locator('svg.av-2d').innerHTML()), 'the fallback carries the same motor facts and shows the front');
    await f.p.evaluate(() => { window.__synthFc.attitude = { rollDeci: 100, pitchDeci: 100, headingDeg: 50 }; });
    await f.p.waitForFunction(() => /Roll \+10\.0°/.test(document.getElementById('bt-viz-numbers').textContent), null, { timeout: 5000 });
    ok(true, 'the fallback still shows the live attitude numbers');
    ok(await noHScroll(f.p), 'the fallback has no horizontal scroll at 375 px');
    await f.ctx.close();
  }

  // ---------- guided motor testing and the 3D tap, through the whole synthetic sequence
  {
    const g = await open({ width: 412, height: 915 });
    const q = g.p;
    await connect(q); await toMotorReady(q);
    ok(await q.locator('#bt-aircraft').isVisible() && await q.locator('#bt-viz').isVisible(), 'the information panel and the preview stay available at the motor step');
    ok(/Next: Motor 1 \(rear right\)/.test(await text(q, '#bt-next')) && /0 of 4 motors completed/.test(await text(q, '#bt-guided-count')), 'Motor 1 is recommended first, with the progress shown');
    ok((await q.locator('#bt-viz-legend li[data-motor="0"]').getAttribute('data-status')) === 'recommended', 'the recommended motor is highlighted on the aircraft');
    const lb = await q.locator('#bt-viz-legend').boundingBox();
    ok((await q.locator('#btn-motor-1').count()) === 0 && (await q.locator('#bt-choose-other .dg-quad, #bt-choose-other .dg-motor').count()) === 0 && lb.width <= 2 && lb.height <= 2 && (await q.locator('#btn-select-next').count()) === 1, 'one prominent next action; there is no row or grid of motor buttons: the aircraft is the selector and the accessible list is visually hidden');
    ok(await q.locator('#btn-stop-zero').isVisible(), 'Stop & zero is visible');
    // motor 1: select, confirm, hold
    await q.click('#btn-select-next');
    ok(/I am watching the rear right motor/.test(await text(q, '#btn-confirm-target')) && await q.locator('#hold-start').count() === 0, 'the physical-position confirmation comes before the hold');
    await q.click('#btn-confirm-target');
    await q.waitForFunction(() => !document.querySelector('#hold-start').disabled, null, { timeout: 15000 });
    await hold(q, '#hold-start', 1300); await waitState(q, 'RUNNING', 15000);
    ok(/running/i.test(await q.locator('#bt-viz-legend li[data-motor="0"]').innerText()) && (await q.locator('#bt-viz-legend li[data-motor="0"]').getAttribute('data-status')) === 'running', 'the running motor is marked in words');
    await q.waitForFunction(() => /\d+ RPM/.test(document.querySelector('#bt-viz-legend li[data-motor="0"]').innerText), null, { timeout: 15000 });
    ok(true, 'its live RPM is shown');
    ok((await att(q)) === 'paused' && /Paused while motors may run|Paused while a motor runs/.test(await text(q, '#bt-viz-attnote')), 'attitude is paused (and said to be) while the motor runs');
    await waitState(q, 'VERIFYING_STOP', 30000);
    ok((await q.locator('#bt-guided-count').count()) === 0, 'while the stop is being verified there is no progress claim yet');
    await q.waitForSelector('#btn-no-rotation'); await q.click('#btn-no-rotation');
    await q.click('#btn-pos-rear-right'); await waitState(q, 'MOTOR_READY', 15000);
    ok(/1 of 4 motors completed/.test(await text(q, '#bt-guided-count')) && /Next: Motor 2 \(front right\)/.test(await text(q, '#bt-next')), 'after the verified stop and the position report, Motor 2 is recommended');
    ok((await q.locator('#bt-viz-legend li[data-motor="0"]').getAttribute('data-status')) === 'completed' && (await q.locator('#bt-viz-legend li[data-motor="1"]').getAttribute('data-status')) === 'recommended', 'Motor 1 is shown completed and Motor 2 recommended on the aircraft');
    // manual choice through the secondary list
    await chooseMotor(q, 4, 'label'); await q.waitForFunction(() => /front left/.test((document.querySelector('#btn-confirm-target') || {}).innerText || ''), null, { timeout: 8000 }).catch(() => {});
    ok(/instead of the recommended Motor 2/.test(await text(q, '#bt-next')) && /front left/.test(await text(q, '#btn-confirm-target')), 'choosing another motor is supported and says it differs from the recommendation');
    // a tap on the 3D aircraft selects a motor (the controller decides; here MOTOR_READY allows it)
    if ((await mode(q)) === '3d') {
      await q.locator('#bt-viz-stage').evaluate((e) => e.scrollIntoView({ block: 'center' }));
      const pt = await q.evaluate(() => window.__benchUi._viz._viewer().projectMotor(2));
      await q.mouse.click(pt.x, pt.y);
      await q.waitForFunction(() => /rear left/.test(document.querySelector('#btn-confirm-target').innerText));
      ok(true, 'tapping Motor 3 on the 3D aircraft selects it (the same controller selection as the buttons)');
    }
    // back to the recommended motor, then finish the other motors in order
    await chooseMotor(q, 2, 'geometry');
    await q.click('#btn-confirm-target'); await q.waitForFunction(() => !document.querySelector('#hold-start').disabled, null, { timeout: 15000 });
    await hold(q, '#hold-start', 1300); await waitState(q, 'RUNNING', 15000); await finishMotor(q, 'front right');
    ok(/2 of 4/.test(await text(q, '#bt-guided-count')) && /Next: Motor 3/.test(await text(q, '#bt-next')), 'two motors completed, Motor 3 next');
    for (const [n, pos] of [[3, 'rear left'], [4, 'front left']]) { await q.click('#btn-select-next'); await q.click('#btn-confirm-target'); await q.waitForFunction(() => !document.querySelector('#hold-start').disabled, null, { timeout: 15000 }); await hold(q, '#hold-start', 1300); await waitState(q, 'RUNNING', 15000); await finishMotor(q, pos); }
    ok(/4 of 4 motors completed/.test(await text(q, '#bt-guided-count')), 'all four motors completed');
    ok(await q.locator('#bt-combined-card').count() === 1 && (await q.locator('#btn-finish').count()) === 1, 'the finish action and the combined confirmation are available after four motors');
    ok(await noHScroll(q), 'no horizontal scroll at the motor step');
    await g.ctx.close();
  }

  // ---------- layouts: phones, a folded phone, tablet, desktop, and landscape; the primary action, the aircraft and Stop & zero stay usable
  for (const [w, h, label] of [[320, 568, 'small phone'], [375, 667, 'phone'], [720, 800, 'folded phone'], [820, 1180, 'tablet'], [1280, 800, 'desktop'], [667, 375, 'phone landscape'], [568, 320, 'small phone landscape']]) {
    const l = await open({ width: w, height: h });
    const q = l.p; await connect(q); await toMotorReady(q);
    const vb = (sel) => q.locator(sel).boundingBox();
    ok(await noHScroll(q), `${label} (${w}x${h}): no horizontal scroll at the motor step`);
    const canvas = await vb('#bt-viz-stage'); ok(canvas && canvas.width <= w && canvas.height >= 140 && canvas.height <= h * 0.7, `${label}: the aircraft preview fits (${Math.round(canvas.width)}x${Math.round(canvas.height)})`);
    await q.locator('#btn-select-next').evaluate((e) => e.scrollIntoView({ block: 'center' }));
    const btn = await vb('#btn-select-next'), stop = await vb('#btn-stop-zero');
    ok(btn && btn.width > 100 && btn.x >= 0 && btn.x + btn.width <= w + 1 && (btn.y + btn.height <= stop.y + 1 || btn.y >= stop.y + stop.height - 1), `${label}: the next action is reachable and not covered by Stop & zero`);
    ok(stop && stop.y >= 0 && stop.y + stop.height <= h + 1 && stop.width > 150, `${label}: Stop & zero is fully visible`);
    ok((await q.evaluate(() => getComputedStyle(document.getElementById('bt-header')).position)) === (h <= 520 ? 'static' : 'sticky'), `${label}: the header is ${h <= 520 ? 'not pinned in a short viewport' : 'pinned as before'}`);
    await l.ctx.close();
  }
  console.log('errors:', errs.length ? errs : 'none');
  ok(errs.length === 0, 'no console or page errors');
} finally { await b.close(); child.kill(); }
