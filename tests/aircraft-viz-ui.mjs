// The aircraft preview refinements in the real workspace (synthetic flight controller only; no hardware):
// selecting motors on the 3D aircraft (geometry, label, drag versus tap, keyboard), no automatic start, the Configure aircraft button and panel, the battery
// indicator and its settings, live motor labels and the details panel, propeller rotation against the arrows, the fast attitude path, and a new test on the
// same connection after a normal completion. Starts its own Vite dev server.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { CHANNEL, chromium, ROOT } from './lib.mjs';

const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);
const VITE = path.join(ROOT, 'node_modules/vite/bin/vite.js');
const PORT = 5241;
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
async function open({ width = 412, height = 915, seed = {} } = {}) {
  const ctx = await b.newContext({ viewport: { width, height }, reducedMotion: 'no-preference' });
  await ctx.addInitScript((seeds) => { if (!sessionStorage.__seeded) { sessionStorage.__seeded = '1'; for (const [k, v] of Object.entries(seeds)) localStorage.setItem(k, v); } }, seed);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::|WebGL|GPU stall/.test(m.text()) && errs.push(m.text()));
  await p.goto(URL0, { waitUntil: 'networkidle' });
  return { ctx, p };
}
const viewer = (p, fn, ...a) => p.evaluate(([f, args]) => { const v = window.__benchUi._viz._viewer(); return v[f](...args); }, [fn, a]);
const ctl = (p) => p.evaluate(() => { const v = window.__benchController.view(); return { state: v.caps.state, selected: v.caps.selectedMotor, confirmed: v.caps.targetConfirmed, canSelect: v.caps.canSelectMotor, motorFrames: window.__synthFc.received.filter((f) => f.slice(0, 4).some((x) => x > 1000)).length }; });
const spec = (p) => p.evaluate(() => window.__benchUi._viz._spec());
async function connect(p) { await p.click('#btn-connect-mock'); await waitState(p, 'READ_ONLY_READINESS'); await p.waitForFunction(() => document.querySelector('#bt-viz').dataset.mode === '3d', null, { timeout: 20000 }); }
async function attest(p) { await p.check('[data-attest="armSwitchOff"]'); await p.check('[data-attest="throttleMin"]'); await p.check('[data-attest="batteryDisconnected"]'); await p.waitForFunction(() => !document.querySelector('#btn-proceed').disabled); }
async function toMotorReady(p) {
  await attest(p);
  await p.click('#btn-proceed'); await waitState(p, 'SAFETY_CHECKLIST');
  for (const cb of await p.locator('[data-item]').all()) { await cb.scrollIntoViewIfNeeded(); await cb.check(); }
  await p.waitForFunction(() => !document.querySelector('#hold-final').disabled);
  await hold(p, '#hold-final');
  await waitState(p, 'READY_TO_CONNECT_POWER'); await p.click('#btn-battery-connected');
  await waitState(p, 'MOTOR_READY', 60000);
}
const tapAt = async (p, pt) => { await p.mouse.click(pt.x, pt.y); await p.waitForTimeout(250); };
const scrollStage = (p) => p.locator('#bt-viz-stage').evaluate((e) => e.scrollIntoView({ block: 'center' }));

try {
  const { ctx, p } = await open();
  await connect(p);

  // ---------- Configure aircraft: a prominent button, not a quiet disclosure
  {
    const btn = p.locator('#btn-viz-configure');
    ok(await btn.isVisible() && /Configure aircraft/.test(await btn.innerText()) && (await btn.locator('svg').count()) === 1, 'a "Configure aircraft" button with a settings icon is shown');
    ok(!/Match the drawing to your build/.test(await p.evaluate(() => document.body.innerText)), 'the old "Match the drawing to your build" disclosure is gone');
    const bb = await btn.boundingBox(); ok(bb.height >= 44 && bb.width >= 120, `the button is a full-size touch target (${Math.round(bb.width)}x${Math.round(bb.height)})`);
    ok((await btn.getAttribute('aria-expanded')) === 'false' && await p.locator('#bt-viz-setup').isHidden(), 'the panel starts closed');
    ok(/primary/.test(await btn.getAttribute('class')), 'before anything is saved for this aircraft the button has primary emphasis');
    await btn.click();
    ok((await btn.getAttribute('aria-expanded')) === 'true' && await p.locator('#bt-viz-setup').isVisible(), 'it opens the panel');
    const t = await text(p, '#bt-viz-setup');
    ok(/Flight-controller board/.test(t) && /Upright/.test(t) && /Upside down/.test(t) && /Motor mounting/.test(t) && /Motor rotation direction/.test(t) && /Battery/.test(t), 'the panel holds board alignment, upright or inverted, per-motor mounting, rotation direction and the battery settings');
    ok(await noHScroll(p), 'no horizontal scroll with the panel open at 412 px');
    await btn.click(); ok(await p.locator('#bt-viz-setup').isHidden() && (await btn.getAttribute('aria-expanded')) === 'false', 'the button closes it again');
  }

  // ---------- battery indicator: top-right of the viewport; states are not confused
  {
    const box = await p.locator('#bt-viz-battery').boundingBox(), stage = await p.locator('#bt-viz-stage').boundingBox();
    ok(box && box.y - stage.y < 20 && (stage.x + stage.width) - (box.x + box.width) < 20 && box.x > stage.x + stage.width / 3, 'the battery indicator sits in the top-right corner of the viewport');
    ok((await p.locator('#bt-viz-battery').getAttribute('data-state')) === 'unknown' && /Battery state unknown/.test(await text(p, '#bt-viz-battery')), 'before you say anything about the battery its state is unknown');
    ok(!/\d+\.\d+ V/.test(await text(p, '#bt-viz-battery')), 'the USB-powered voltage is not shown as the battery');
    await attest(p);
    ok((await p.locator('#bt-viz-battery').getAttribute('data-state')) === 'disconnected' && /disconnected/i.test(await text(p, '#bt-viz-battery')) && !/\d+\.\d+ V/.test(await text(p, '#bt-viz-battery')), 'after you confirm the battery is disconnected it says so, from your confirmation, with no voltage');
    // settings (stored per aircraft)
    await p.click('#btn-viz-configure');
    ok(await p.locator('#bt-bat-lipo').isChecked() && (await p.locator('#bt-bat-cells').inputValue()) === '', 'the defaults are LiPo 4.20 V and an automatic cell count');
    await p.check('#bt-bat-lihv');
    await p.check('#bt-bat-custom'); await p.fill('#bt-bat-custom-v', '4.25'); await p.waitForTimeout(150);
    let stored = JSON.parse(await p.evaluate(() => localStorage.getItem('uavzones.aircraftviz.v1'))); const id = Object.keys(stored.aircraft)[0];
    ok(stored.aircraft[id].battery.maxCellV === 4.25 && stored.aircraft[id].battery.cells === null, 'a custom maximum voltage per cell is saved locally for this aircraft');
    await p.fill('#bt-bat-custom-v', '9'); await p.waitForTimeout(100);
    ok(/between 3\.7 and 4\.5/.test(await text(p, '#bt-bat-note')) && JSON.parse(await p.evaluate(() => localStorage.getItem('uavzones.aircraftviz.v1'))).aircraft[id].battery.maxCellV === 4.25, 'an out-of-range value is refused and not saved');
    await p.check('#bt-bat-lipo'); await p.selectOption('#bt-bat-cells', '4');
    stored = JSON.parse(await p.evaluate(() => localStorage.getItem('uavzones.aircraftviz.v1')));
    ok(stored.aircraft[id].battery.maxCellV === 4.2 && stored.aircraft[id].battery.cells === 4, 'LiPo and a manual 4S are saved');
    await p.click('#btn-viz-configure');
  }

  // ---------- selecting a motor on the aircraft: not possible yet (nothing may select before the motor step), details only
  {
    await scrollStage(p);
    const pt = await viewer(p, 'projectLabel', 1);
    await tapAt(p, pt);
    const c = await ctl(p);
    ok(c.selected === null && c.state === 'READ_ONLY_READINESS', 'a tap before the motor step changes nothing in the controller');
    ok(await p.locator('#bt-viz-detail').isVisible() && /Motor 2 \(front right\)/.test(await text(p, '#bt-viz-detail')) && /Configured direction/.test(await text(p, '#bt-viz-detail')), 'it only opens the motor’s details (position, configured direction)');
    await p.click('#btn-viz-detail-close'); ok(await p.locator('#bt-viz-detail').isHidden(), 'the details close');
  }

  await toMotorReady(p);
  ok((await text(p, '#bt-viz-battery')).length > 0 && (await p.locator('#bt-viz-battery').getAttribute('data-state')) === 'telemetry', 'with the battery declared connected the indicator shows its telemetry');
  await p.waitForFunction(() => /14\.80 V/.test(document.querySelector('#bt-viz-battery').innerText), null, { timeout: 8000 });
  ok(/4S \(your setting\) · 3\.70 V per cell/.test(await text(p, '#bt-viz-battery')) && /about \d+ %/.test(await text(p, '#bt-viz-battery')) && /Estimate/.test(await text(p, '#bt-viz-battery')), 'total voltage, your cell count, per-cell voltage and a labelled estimate are shown');
  await p.click('#btn-viz-configure'); await p.check('#bt-bat-lihv'); await p.selectOption('#bt-bat-cells', ''); await p.click('#btn-viz-configure');
  await p.waitForFunction(() => /\(estimated from voltage\)/.test(document.querySelector('#bt-viz-battery').innerText));
  ok(/4S \(estimated from voltage\)/.test(await text(p, '#bt-viz-battery')), 'with an automatic cell count the count is labelled as estimated from the voltage');

  // ---------- selecting on the aircraft at the motor step
  await scrollStage(p);
  const frames0 = (await ctl(p)).motorFrames;
  {
    const pt = await viewer(p, 'projectLabel', 3); await tapAt(p, pt);
    let c = await ctl(p);
    ok(c.selected === 3 && c.state === 'MOTOR_READY' && c.confirmed === null, 'tapping Motor 4’s label selects it through the controller, and confirms nothing');
    ok(/front left/.test(await text(p, '#btn-confirm-target')) && (await spec(p)).motors[3].focused === true && (await spec(p)).motors[3].status === 'selected', 'the guided controls follow and the motor is highlighted');
    const g = await viewer(p, 'projectMotor', 0); await tapAt(p, g);
    c = await ctl(p);
    ok(c.selected === 0, 'tapping Motor 1’s 3D geometry selects it by the same path');
    // a drag that starts on a motor orbits the camera and does not select
    const before = await viewer(p, 'getCamera'); const pm = await viewer(p, 'projectMotor', 2);
    await p.mouse.move(pm.x, pm.y); await p.mouse.down(); await p.mouse.move(pm.x + 60, pm.y + 20, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(200);
    const after = await viewer(p, 'getCamera');
    ok(after.azimuth !== before.azimuth && (await ctl(p)).selected === 0, 'dragging across a motor orbits the camera and does not select it');
    ok((await ctl(p)).motorFrames === frames0 && (await ctl(p)).state === 'MOTOR_READY', 'no motor was started by any of this');
    // a tap in the viewer must not leave the selection ambiguous after the camera moved: the label still works
    const pl = await viewer(p, 'projectLabel', 1); await tapAt(p, pl); ok((await ctl(p)).selected === 1, 'after orbiting, a label tap still selects the right motor');
    // the accessible equivalent: visually hidden, focusable, same controller path
    const lb = await p.locator('#bt-viz-legend').boundingBox();
    ok(lb.width <= 2 && lb.height <= 2 && (await p.locator('#bt-viz-legend li button').count()) === 4, 'the redundant visible motor rows are gone; the four accessible buttons exist but are visually hidden');
    await p.locator('#bt-viz-legend li[data-motor="2"] button').focus();
    ok((await spec(p)).motors[2].focused === true, 'keyboard focus on a motor button highlights that motor on the aircraft');
    await p.keyboard.press('Enter'); await p.waitForTimeout(250);
    ok((await ctl(p)).selected === 2 && (await ctl(p)).motorFrames === frames0, 'Enter on it selects the motor (screen-reader and keyboard route), still starting nothing');
    ok(/Choose motor 3/.test(await p.locator('#bt-viz-legend li[data-motor="2"] button').getAttribute('aria-label') || '') || /Choose/.test(await p.locator('#bt-viz-legend li[data-motor="2"] button').innerText()), 'the button names its action');
  }

  // ---------- labels before a test
  {
    const s = await spec(p);
    ok(s.motors[0].labelKind === 'before' && /M1 · rear right/.test(s.motors[0].lines[0]) && /CW configured/.test(s.motors[0].lines[1]) && /faces up/.test(s.motors[0].lines[2]), 'before a test the label gives position, configured direction, mounting and status');
  }

  // ---------- run Motor 1: live label, details and propeller rotation
  await p.click('#btn-viz-configure'); await p.check('#bt-mount-1-down'); await p.click('#btn-viz-configure'); // the mounting is a declaration; it must not change the rotation direction seen from above
  await p.locator('#bt-viz-legend li[data-motor="0"] button').focus(); await p.keyboard.press('Enter');
  await p.click('#btn-confirm-target');
  await p.waitForFunction(() => !document.querySelector('#hold-start').disabled, null, { timeout: 15000 });
  await hold(p, '#hold-start', 1300); await waitState(p, 'RUNNING', 15000);
  await p.waitForFunction(() => { const s = window.__benchUi._viz._spec(); return s.motors[0].spin.rotating; }, null, { timeout: 20000 });
  {
    const s = await spec(p);
    ok(s.motors[0].labelKind === 'during' && /M1 ▶ \d+ RPM/.test(s.motors[0].lines[0]) && /searching|confirming|holding/.test(s.motors[0].lines[1]) && /DShot errors/.test(s.motors[0].lines[2]), 'during the test the label shows live RPM, the phase and the DShot error percentage');
    ok(s.motors[1].labelKind === 'before' && !s.motors[1].spin.rotating, 'the other motors keep their before-test labels and do not spin');
    await p.waitForTimeout(500);
    const info = await viewer(p, 'spinInfo');

    ok(info[0].visible && info[0].rotating && info[0].direction === 'CW' && info[0].turn === info[0].expectedTurn && info[0].turn === -info[0].arcSign, 'Motor 1’s propeller turns clockwise, the same way as its arrow, although it is declared mounted facing down');
    ok(info.slice(1).every((n) => !n.visible && !n.rotating && n.turn === 0), 'no other propeller is animated');
    // camera orbit and the underside view never change the direction
    await viewer(p, 'setCamera', { azimuth: 140, polar: 150, distance: 7 }); await p.waitForTimeout(300);
    const under = await viewer(p, 'spinInfo');
    ok(under[0].turn === info[0].turn && under[0].direction === 'CW', 'from underneath the model’s direction is unchanged (the screen shows it mirrored, as it would on the real aircraft)');
    await viewer(p, 'setCamera', { azimuth: 0, polar: 58, distance: 7.2 });
    await scrollStage(p); await tapAt(p, await viewer(p, 'projectLabel', 0));
    ok(await p.locator('#bt-viz-detail').isVisible() && /Live RPM\s*\d+ RPM/.test((await text(p, '#bt-viz-detail')).replace(/\n/g, ' ')), 'the details panel shows the live RPM while the motor runs');
    ok((await ctl(p)).selected === 0, 'a tap while a motor runs changes nothing in the controller');
  }
  await waitState(p, 'VERIFYING_STOP', 30000);
  await p.waitForFunction(() => !window.__benchUi._viz._spec().motors[0].spin.rotating, null, { timeout: 15000 });
  ok(true, 'the propeller stops animating when the motor reports zero RPM');
  await p.waitForSelector('#btn-no-rotation'); await p.click('#btn-no-rotation'); await p.click('#btn-pos-rear-right'); await waitState(p, 'MOTOR_READY', 15000);
  {
    const s = await spec(p);
    ok(s.motors[0].labelKind === 'after' && /M1 ✓ Completed/.test(s.motors[0].lines[0]) && /observed ~\d+ RPM/.test(s.motors[0].lines[1]) && /stop verified/.test(s.motors[0].lines[2]), 'after the test the label shows the outcome, the observed RPM and the stop verification');
    await scrollStage(p); await tapAt(p, await viewer(p, 'projectLabel', 0));
    const d = (await text(p, '#bt-viz-detail')).replace(/\n/g, ' ');
    ok(/Plateau RPM \(median\)\s*\d+ RPM/.test(d) && /Stop proof\s*completed/.test(d) && /Observed in the last test\s*completed/.test(d), 'selecting the motor reveals its measurements in a compact panel');
    ok(!/safe to fly|healthy|airworth|certified/i.test(d), 'the panel states observations only');
  }

  // ---------- finish, then a new test on the same connection
  await p.click('#bt-choose-other > summary'); await p.click('#btn-finish'); await waitState(p, 'VERIFYING_STOP', 15000);
  await p.waitForSelector('#btn-no-rotation'); await p.click('#btn-no-rotation'); await p.click('#btn-finish-stop'); await waitState(p, 'BENCH_COMPLETE');
  ok((await p.locator('#bt-overlay').count()) === 0 && /Test session finished/.test(await text(p, '#bt-sec-complete')) && /disconnect the flight battery/i.test(await text(p, '#bt-sec-complete')), 'a normal completion is neutral and asks for the battery to be disconnected');
  ok((await p.locator('#btn-new-test').count()) === 0 && (await p.locator('#btn-disconnect-usb').count()) === 0, 'neither New test nor Disconnect USB is offered before that confirmation');
  ok(await p.locator('#bt-viz').isVisible() && (await spec(p)).motors[0].labelKind === 'after', 'the aircraft and the results stay on screen');
  await p.click('#btn-battery-removed'); await p.waitForSelector('#btn-new-test');
  ok(await p.locator('#btn-disconnect-usb').isVisible() && await p.locator('#btn-save-result').isVisible(), 'afterwards New test, Disconnect USB and Save are offered');
  ok((await p.locator('#bt-viz-battery').getAttribute('data-state')) === 'disconnected', 'the battery indicator now says the battery is disconnected (your confirmation)');
  const attrs = await p.evaluate(() => ({ usb: window.__synthFc ? true : false }));
  await p.click('#btn-new-test'); await waitState(p, 'READ_ONLY_READINESS', 15000);
  ok(attrs.usb && !(await p.locator('[data-attest="armSwitchOff"]').isChecked()) && !(await p.locator('[data-attest="batteryDisconnected"]').isChecked()) && await p.locator('#btn-proceed').isDisabled(), 'a new test starts from fresh readiness: nothing is carried over and Continue is locked');
  ok(await p.locator('#bt-viz').isVisible() && (await spec(p)).motors.every((m) => m.labelKind === 'before'), 'the aircraft is back to "not tested" labels');
  await attest(p); await p.click('#btn-proceed'); await waitState(p, 'SAFETY_CHECKLIST');
  ok((await p.locator('[data-item]:checked').count()) === 0, 'the physical safety checklist is empty again');
  await p.waitForTimeout(300);
  await ctx.close();

  // ---------- the model follows the aircraft quickly: the numbers change soon after the flight controller reports a new attitude
  {
    const a = await open(); await connect(a.p);
    const lat = [];
    for (let k = 1; k <= 8; k++) {
      const t = await a.p.evaluate(async (k) => {
        const el = document.getElementById('bt-viz-numbers'); const want = `Roll +${k}0.0`;
        const t0 = performance.now(); window.__synthFc.attitude = { rollDeci: k * 100, pitchDeci: 0, headingDeg: 0 };
        while (!el.textContent.includes(want) && performance.now() - t0 < 2000) await new Promise((r) => setTimeout(r, 4));
        return performance.now() - t0;
      }, k);
      lat.push(t); await a.p.waitForTimeout(80);
    }
    lat.sort((x, y) => x - y);
    ok(lat[Math.floor(lat.length / 2)] < 150 && lat[lat.length - 1] < 300, `a new attitude reaches the display in a median ${Math.round(lat[Math.floor(lat.length / 2)])} ms (worst ${Math.round(lat[lat.length - 1])} ms)`);
    await a.ctx.close();
  }

  // ---------- layouts
  for (const [w, h, label] of [[320, 568, '320 px phone'], [375, 667, '375 px phone'], [720, 800, '720 px folded phone'], [820, 1180, 'tablet'], [1280, 800, 'desktop'], [667, 375, 'phone landscape']]) {
    const l = await open({ width: w, height: h }); await connect(l.p);
    await l.p.click('#btn-viz-configure');
    ok(await noHScroll(l.p), `${label}: no horizontal scroll with Configure aircraft open`);
    await l.p.click('#btn-viz-configure');
    const st = await l.p.locator('#bt-viz-stage').boundingBox(), bat = await l.p.locator('#bt-viz-battery').boundingBox(), cfg = await l.p.locator('#btn-viz-configure').boundingBox();
    ok(bat.x >= st.x && bat.x + bat.width <= st.x + st.width + 1 && bat.width <= st.width * 0.65, `${label}: the battery indicator stays inside the viewport and covers little of it (${Math.round(bat.width)}x${Math.round(bat.height)} of ${Math.round(st.width)}x${Math.round(st.height)})`);
    ok(cfg.height >= 44 && cfg.x >= 0 && cfg.x + cfg.width <= w + 1, `${label}: the Configure aircraft button is fully visible with a 44 px target`);
    await l.ctx.close();
  }
  console.log('errors:', errs.length ? errs : 'none');
  ok(errs.length === 0, 'no console or page errors');
} finally { await b.close(); child.kill(); }
