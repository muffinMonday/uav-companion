// Aircraft preview, pure logic added with the direction, label and battery refinements. Synthetic data only. No browser; three.js is used only for its math.
//  1. one direction mapping for arrows and propellers (standard and reversed Quad-X, all four motors, mounting, camera and underside views, zero/missing/stale RPM, combined test)
//  2. what each motor label says before, during and after a test, and that stale values are never shown as live
//  3. the battery indicator: voltage, cell count (estimate and override), 4.20 / 4.35 / custom maximum, approximate charge, the four states, persistence
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { ARROW_SWEEP, DEFAULT_DIRECTIONS, MOTORS, arcPoints, arcSignOf, arrowPath, resolveSpin, spinDelta, turnOf, visualRps, VISUAL_RPS } from '../src/benchtest/aircraft/model.js';
import { buildSceneSpec } from '../src/benchtest/aircraft/scene-spec.js';
import { guidedPlan } from '../src/benchtest/aircraft/guided.js';
import { CAMERA_DEFAULT, position } from '../src/benchtest/aircraft/camera.js';
import { dshotPercent, labelFor, motorDetail } from '../src/benchtest/aircraft/labels.js';
import { batteryView, estimatePercent, resolveCells, sanitizeBattery } from '../src/benchtest/aircraft/battery.js';
import { STATE } from '../src/benchtest/state-machine.js';
import { defaultPrefs, loadPrefs, savePrefs } from '../src/aircraft-viz-prefs.js';

const pass = (t) => console.log('PASS  ' + t);
const view = (caps = {}) => ({ caps: { state: STATE.MOTOR_READY, completedMotors: [], selectedMotor: null, targetConfirmed: null, combined: { active: false, done: false }, ...caps }, combined: { eligibility: { ok: false, reasons: [] }, result: null } });

// ---------- 1. direction mapping
// Betaflight's default Quad-X "props in": motor 1 rear right CW, 2 front right CCW, 3 rear left CCW, 4 front left CW, seen from above; reversed turns all four around.
assert.deepEqual(DEFAULT_DIRECTIONS, ['CW', 'CCW', 'CCW', 'CW']);
assert.deepEqual(MOTORS.map((m) => [m.position, m.x, m.z]), [['rear right', 1, 1], ['front right', 1, -1], ['rear left', -1, 1], ['front left', -1, -1]]);
const std = resolveSpin({ mixerMode: 3, yawMotorsReversed: false }), rev = resolveSpin({ mixerMode: 3, yawMotorsReversed: true });
assert.deepEqual(std.directions, ['CW', 'CCW', 'CCW', 'CW']); assert.deepEqual(rev.directions, ['CCW', 'CW', 'CW', 'CCW']);
assert.deepEqual(resolveSpin({ mixerMode: 5, yawMotorsReversed: false }, null).directions, [null, null, null, null], 'an unmapped mixer is not guessed');
assert.deepEqual([turnOf('CW'), turnOf('CCW'), turnOf(null), turnOf(undefined), turnOf('x')], [-1, 1, 0, 0, 0]);

// the screen direction of a rotation seen from a viewer: +1 counter-clockwise, -1 clockwise, using real three.js projection
function screenTurn(camPos, rotate) {
  const cam = new THREE.PerspectiveCamera(38, 1, 0.1, 80); cam.position.set(...camPos); cam.up.set(0, 1, 0); cam.lookAt(0, 0, 0); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const g = new THREE.Group(); const tip = new THREE.Object3D(); tip.position.set(1, 0, 0); g.add(tip); g.updateMatrixWorld(true);
  const p0 = tip.getWorldPosition(new THREE.Vector3()).project(cam);
  rotate(g); g.updateMatrixWorld(true);
  const p1 = tip.getWorldPosition(new THREE.Vector3()).project(cam);
  return Math.sign(p0.x * p1.y - p0.y * p1.x); // cross product in NDC (y up): positive = counter-clockwise on the screen
}
const FROM_ABOVE = [0, 7, 0.001], FROM_BELOW = [0, -7, 0.001];
// the propeller turns about +y by spinDelta; the arrow's arc runs through arcPoints: both must show the same sense from above, whatever the camera
const arcTurnFromAbove = (dir) => { // the arc seen from above with the front at the top of the screen (+x right, +z down): clockwise = increasing atan2(z, x)
  const pts = arcPoints(dir, 1, 36); const a = (q) => Math.atan2(q[1], q[0]);
  let d = 0; for (let i = 1; i < pts.length; i++) { let x = a(pts[i]) - a(pts[i - 1]); while (x > Math.PI) x -= 2 * Math.PI; while (x < -Math.PI) x += 2 * Math.PI; d += x; }
  return d > 0 ? -1 : 1; // increasing angle on that view is clockwise (-1)
};
for (const [name, spin] of [['standard', std], ['reversed', rev]]) {
  spin.directions.forEach((dir, m) => {
    const prop = screenTurn(FROM_ABOVE, (g) => { g.rotation.y += spinDelta(dir, 5000, 16); });
    const label = dir === 'CW' ? -1 : 1;
    assert.equal(prop, label, `${name} motor ${m + 1}: the propeller turns ${dir} seen from above`);
    assert.equal(arcTurnFromAbove(dir), label, `${name} motor ${m + 1}: the arrow shows ${dir} seen from above`);
    assert.equal(arcSignOf(dir), -turnOf(dir), 'the arrow parameter and the propeller share one mapping');
    // camera orbit and the underside view change what the screen shows, never the configured direction
    const below = screenTurn(FROM_BELOW, (g) => { g.rotation.y += spinDelta(dir, 5000, 16); });
    assert.equal(below, -label, `${name} motor ${m + 1}: seen from underneath the same rotation looks the other way round, as it does on the real aircraft`);
    for (const az of [0, 90, 180, 270]) { const c = position({ ...CAMERA_DEFAULT, azimuth: az }); assert.ok(c[1] > 0); assert.equal(screenTurn(c, (g) => { g.rotation.y += spinDelta(dir, 5000, 16); }), label, `orbiting to ${az} degrees does not change the sense`); }
    assert.equal(turnOf(dir), Math.sign(spinDelta(dir, 5000, 16)), 'the delta has the sign of the mapping');
  });
}
pass('arrows and propellers share one mapping: standard and reversed Quad-X, all four motors, every camera azimuth; underneath the view is mirrored, the direction is not');

// ---------- the spin arrows: CW and CCW are true mirror images (path, gap and arrowhead), for every supported rotation configuration
{
  const R = 1.08, near = (a, b) => Math.abs(a - b) < 1e-9;
  const cw = arrowPath('CW', R), ccw = arrowPath('CCW', R), P = (d) => arcPoints(d, R, 36);
  assert.equal(arrowPath(null, R), null); assert.equal(arrowPath('x', R), null); assert.deepEqual(arcPoints(null, R), []);
  assert.deepEqual([cw.sign, ccw.sign], [1, -1]);
  assert.ok(near(Math.abs(cw.a1 - cw.a0), ARROW_SWEEP) && near(Math.abs(ccw.a1 - ccw.a0), ARROW_SWEEP), 'both are 270 degree arcs');
  const [a, b] = [P('CW'), P('CCW')];
  assert.equal(a.length, b.length);
  a.forEach(([x, z], i) => { assert.ok(near(b[i][0], -x) && near(b[i][1], z), `point ${i} of the CCW arrow is the CW point mirrored across the front-rear axis (x -> -x)`); });
  assert.ok(near(ccw.start[0], -cw.start[0]) && near(ccw.start[1], cw.start[1]) && near(ccw.end[0], -cw.end[0]) && near(ccw.end[1], cw.end[1]), 'start and arrowhead positions are mirrored');
  assert.ok(near(ccw.tangent[0], -cw.tangent[0]) && near(ccw.tangent[1], cw.tangent[1]), 'the arrowhead direction is mirrored too');
  assert.ok(Math.sign(cw.end[0]) !== Math.sign(ccw.end[0]), 'the two arrowheads sit on opposite sides of the gap');
  assert.notDeepEqual(a.map((q) => q.map((n) => +n.toFixed(6))), b.map((q) => q.map((n) => +n.toFixed(6))), 'the two paths are not duplicates');
  // the head points the way the arc travels: the next point along the path is behind the head, along the tangent
  for (const [d, pth] of [['CW', cw], ['CCW', ccw]]) {
    const pts = P(d), last = pts[pts.length - 1], prev = pts[pts.length - 2];
    const travel = [last[0] - prev[0], last[1] - prev[1]]; const len = Math.hypot(...travel);
    assert.ok(travel[0] / len * pth.tangent[0] + travel[1] / len * pth.tangent[1] > 0.99, `${d}: the arrowhead points along the path`);
  }
  // every configuration the app can resolve draws each motor's arrow from ITS direction, and a changed configuration changes the drawing
  const configs = { standard: std, reversed: rev, declaredDefault: resolveSpin(null, 'default'), declaredReversed: resolveSpin(null, 'reversed'), unmapped: resolveSpin({ mixerMode: 5, yawMotorsReversed: false }, null), unread: resolveSpin(null, null) };
  const sig = (spin) => JSON.stringify(buildSceneSpec({ motors: [], spin }).motors.map((m) => (m.direction ? arrowPath(m.direction, R).end.map((n) => +n.toFixed(4)) : null)));
  for (const [name, spin] of Object.entries(configs)) {
    const spec = buildSceneSpec({ motors: [], spin });
    spec.motors.forEach((m, i) => {
      assert.equal(m.direction, spin.directions[i], `${name}: motor ${i + 1} takes its direction from the resolved configuration`);
      if (m.direction) assert.deepEqual(arrowPath(m.direction, R).end, arrowPath(spin.directions[i], R).end);
      else assert.equal(arrowPath(m.direction, R), null, `${name}: an unknown direction draws no arrow`);
    });
  }
  assert.deepEqual(configs.standard.directions, ['CW', 'CCW', 'CCW', 'CW']); assert.deepEqual(configs.declaredReversed.directions, ['CCW', 'CW', 'CW', 'CCW']);
  assert.equal(sig(configs.standard), sig(configs.declaredDefault)); assert.equal(sig(configs.reversed), sig(configs.declaredReversed));
  assert.notEqual(sig(configs.standard), sig(configs.reversed), 'switching the rotation configuration changes every arrow');
  // adjacent motors (same row) always carry mirrored arrows in the standard layout, and diagonal motors carry identical ones
  const e = (m) => arrowPath(std.directions[m], R).end;
  assert.ok(near(e(0)[0], -e(2)[0]) && near(e(0)[1], e(2)[1]), 'rear row: motor 1 (CW) and motor 3 (CCW) are mirrored');
  assert.ok(near(e(1)[0], -e(0)[0]) && near(e(1)[1], e(0)[1]), 'right side: motor 2 (CCW) is the mirror of motor 1 (CW)');
  assert.deepEqual(e(0), e(3)); assert.deepEqual(e(1), e(2));
  pass('spin arrows: CW and CCW are exact mirror images (path, arrowhead position and direction); standard, reversed, declared and unknown configurations draw each motor from its own direction');
}

// unknown direction: never animated the wrong way, never guessed
assert.equal(spinDelta(null, 5000, 16), 0); assert.equal(arcPoints(null, 1).length, 0); assert.equal(spinDelta('sideways', 5000, 16), 0);
// speed: zero for zero/missing/stale, bounded, no aliasing
for (const r of [0, -5, NaN, undefined, null, '1000']) assert.equal(visualRps(r), 0, `rpm ${String(r)} does not spin`);
assert.ok(visualRps(1) >= VISUAL_RPS.min && visualRps(1e6) <= VISUAL_RPS.max);
assert.ok(visualRps(3000) < visualRps(9000), 'a faster motor looks faster, up to the cap');
const perFrame = (spinDelta('CCW', 1e6, 16.7) * 180) / Math.PI; assert.ok(perFrame <= 10, `at most ${perFrame.toFixed(1)} degrees per 60 Hz frame: no wagon-wheel aliasing`);
assert.ok(((spinDelta('CCW', 1e6, 5000) * 180) / Math.PI) <= 360 * VISUAL_RPS.max * VISUAL_RPS.maxStepMs / 1000 + 1e-9, 'one long frame is capped');
pass('unknown directions are not animated; zero, missing and stale RPM do not spin; the visual speed is bounded');

// mounting up/down does not change the configured direction from above, only the shaft-side reading
{
  const spec = buildSceneSpec({ motors: guidedPlan(view()).motors, mounts: ['up', 'down', 'up', 'down'], spin: std, fc: null, telemetry: { rpm: [100, 100, 100, 100], dshot: [0, 0, 0, 0], fresh: true } });
  assert.deepEqual(spec.motors.map((m) => m.direction), ['CW', 'CCW', 'CCW', 'CW']);
  assert.deepEqual(spec.motors.map((m) => m.shaftDirection), ['CW', 'CW', 'CCW', 'CCW'], 'seen from the shaft side a down-facing motor reads the other way');
  assert.deepEqual(spec.motors.map((m) => m.spin.turn), [-1, 1, 1, -1], 'the propeller follows the configured direction from above for up and down mounting');
  pass('motor mounting up or down keeps the direction seen from above and flips only the shaft-side description');
}

// which motors turn: only those reported rotating by FRESH telemetry; combined test
{
  const base = (telemetry, status = 'running') => buildSceneSpec({ motors: [0, 1, 2, 3].map((m) => ({ motor: m, status: m === 1 ? status : 'idle', completed: false })), spin: std, telemetry });
  const one = base({ rpm: [0, 4200, 0, 0], dshot: [0, 40, 0, 0], fresh: true }).motors;
  assert.deepEqual(one.map((m) => m.spin.rotating), [false, true, false, false], 'only the motor reported rotating animates');
  assert.ok(one[1].spin.rps > 0 && one[0].spin.rps === 0);
  assert.equal(base({ rpm: [0, 4200, 0, 0], fresh: false }).motors[1].spin.rotating, false, 'stale telemetry freezes the animation');
  assert.equal(base(null).motors[1].spin.rotating, false, 'no telemetry: no animation');
  assert.equal(base({ rpm: [0, 0, 0, 0], fresh: true }).motors[1].spin.rotating, false, 'zero RPM stops it');
  assert.equal(base({ rpm: [0, NaN, 0, 0], fresh: true }).motors[1].spin.rotating, false, 'an invalid reading does not spin');
  const allRunning = buildSceneSpec({ motors: [0, 1, 2, 3].map((m) => ({ motor: m, status: 'running', completed: true })), spin: std, telemetry: { rpm: [3000, 3100, 2900, 3050], dshot: [0, 0, 0, 0], fresh: true } }).motors;
  assert.deepEqual(allRunning.map((m) => m.spin.turn), [-1, 1, 1, -1], 'combined test: all four turn, each in its own direction');
  const unk = buildSceneSpec({ motors: [{ motor: 0, status: 'running' }, {}, {}, {}], spin: resolveSpin(null, null), telemetry: { rpm: [3000, 0, 0, 0], fresh: true } }).motors[0];
  assert.deepEqual([unk.spin.rotating, unk.spin.turn, unk.spin.directionKnown], [true, 0, false], 'rotating with an unknown direction: shown as turning, not given a direction');
  pass('only motors reported rotating by fresh telemetry animate; zero, missing, stale and invalid readings freeze; the combined test animates all four with their own directions');
}

// ---------- 2. labels
{
  const g = { number: 2, position: 'front right', direction: 'CCW', source: 'configured', mount: 'up', statusWord: 'Not tested', status: 'idle' };
  assert.deepEqual(labelFor(g).lines, ['M2 · front right', 'CCW configured', 'faces up · Not tested']);
  assert.equal(labelFor({ ...g, source: 'declared' }).lines[1], 'CCW declared');
  assert.equal(labelFor({ ...g, direction: null, source: 'unknown' }).lines[1], 'direction unknown');
  assert.equal(labelFor({ ...g, mount: 'down' }).lines[2], 'faces down · Not tested');
  const run = labelFor({ ...g, status: 'running' }, { rpm: 3120, dshot: 0.4, phase: 'plateau' });
  assert.deepEqual([run.kind, ...run.lines], ['during', 'M2 ▶ 3120 RPM', 'holding', 'DShot errors 0.4 %']);
  const stale = labelFor({ ...g, status: 'running' }, { rpm: null, dshot: null, phase: 'ramp' });
  assert.deepEqual(stale.lines, ['M2 ▶ RPM unavailable', 'searching', 'DShot errors unavailable'], 'a stale or missing reading is never shown as live');
  assert.equal(dshotPercent(10000), null); assert.equal(dshotPercent(25), 0.25); assert.equal(dshotPercent(undefined), null); assert.equal(dshotPercent(-1), null);
  const done = { status: 'completed', metrics: { plateauRpm: { median: 4107.4 }, stopProofComplete: true } };
  assert.deepEqual(labelFor({ ...g, status: 'completed' }, {}, done).lines, ['M2 ✓ Completed', 'observed ~4107 RPM', 'stop verified']);
  const inc = labelFor({ ...g, status: 'incomplete' }, {}, { status: 'incomplete', metrics: { plateauRpm: { median: null }, stopProofComplete: false } });
  assert.deepEqual(inc.lines, ['M2 … Incomplete', 'RPM not established', 'stop not verified']);
  const att = labelFor({ ...g, status: 'attention' }, {}, { status: 'difference', metrics: { plateauRpm: { median: 3000 }, stopProofComplete: true } });
  assert.match(att.lines[0], /Needs attention/); assert.match(att.lines[2], /stop verified . differs/);
  assert.match(labelFor({ ...g, status: 'attention' }, {}, { status: 'inspect', metrics: { plateauRpm: { median: 3000 }, stopProofComplete: false } }).lines[2], /stop not verified · inspect/);
  assert.equal(labelFor({ ...g, status: 'recommended' }, {}, { status: 'not-run', metrics: null }).kind, 'before', 'a motor that was never run stays a "before" label');
  assert.ok(labelFor({ ...g, position: 'a very long position name for a label' }).lines.every((l) => l.length <= 28), 'lines are clipped');
  const text = JSON.stringify([run, stale, inc, att]); assert.ok(!/safe to fly|airworth|certified|healthy/i.test(text), 'observations only');
  const d = motorDetail({ number: 2, position: 'front right', direction: 'CCW', source: 'configured', mount: 'up', status: 'completed' }, {}, { status: 'completed', hard: [], differences: [], metrics: { plateauRpm: { median: 4100 }, startThresholdConfirmed: true, startThreshold: 1040, dshot: { motor: { maxPct: 0.5 } }, voltage: { drop_V: 0.2 }, stopProofComplete: true } });
  assert.ok(d.some(([k, v]) => k === 'Configured direction' && /CCW/.test(v)) && d.some(([k]) => k === 'Plateau RPM (median)') && d.some(([k, v]) => k === 'Stop proof' && v === 'completed'));
  assert.ok(motorDetail({ number: 1, position: 'rear right', direction: null, source: 'unknown', mount: 'up', status: 'idle' }, {}, null).some(([, v]) => /not tested/.test(v)));
  pass('labels: before (position, direction source, mounting, status), during (live RPM, phase, DShot, never stale), after (outcome, observed RPM, stop verification, anomaly)');
}

// ---------- 3. battery
{
  assert.equal(sanitizeBattery(null).maxCellV, 4.2); assert.equal(sanitizeBattery({ maxCellV: 9 }).maxCellV, 4.2); assert.equal(sanitizeBattery({ maxCellV: 4.351 }).maxCellV, 4.35);
  assert.equal(sanitizeBattery({ cells: 12 }).cells, null); assert.equal(sanitizeBattery({ cells: 4 }).cells, 4); assert.equal(sanitizeBattery({ cells: 3.5 }).cells, null);
  // not linear: the middle of the curve is flat
  const p = (v) => estimatePercent(v, 4.2);
  assert.equal(p(4.2), 100); assert.equal(p(3.27), 0); assert.equal(p(5), 100); assert.equal(p(3), 0); assert.equal(p(NaN), null);
  assert.ok(p(3.8) === 40 && p(3.85) === 55, 'a point on the curve');
  const linear = (v) => Math.round(((v - 3.3) / 0.9) * 100);
  assert.ok(Math.abs(p(3.8) - linear(3.8)) >= 5, 'not the naive linear conversion');
  assert.ok(p(4.15) < 100 && p(4.15) > p(4.1) && p(3.7) > p(3.6), 'monotonic');
  assert.equal(estimatePercent(4.35, 4.35), 100, 'LiHV full charge is 100 %'); assert.equal(estimatePercent(4.2, 4.35) < 100, true, '4.20 V on a LiHV pack is not full');
  assert.equal(estimatePercent(4.0, 4.0 + 0.0), 100, 'a custom maximum scales the curve');
  assert.deepEqual(resolveCells({ detected: 4, voltageV: 16.4, prefs: null }), { cells: 4, source: 'detected' });
  assert.deepEqual(resolveCells({ detected: null, voltageV: 16.4, prefs: null }), { cells: 4, source: 'estimated' }, '16.4 V at 4.20 V per cell: 4S');
  assert.deepEqual(resolveCells({ detected: null, voltageV: 12.4, prefs: null }), { cells: 3, source: 'estimated' });
  assert.deepEqual(resolveCells({ detected: null, voltageV: 16.9, prefs: { maxCellV: 4.35 } }), { cells: 4, source: 'estimated' }, 'LiHV: 16.9 V is 4S');
  assert.deepEqual(resolveCells({ detected: 4, voltageV: 12.4, prefs: { cells: 3 } }), { cells: 3, source: 'manual' }, 'a user choice wins');
  assert.deepEqual(resolveCells({ detected: null, voltageV: 1.2, prefs: null }), { cells: null, source: 'none' });
  const base = { voltage_cV: 1640, ageMs: 100, batteryState: 'declared-connected', userConfirmedDisconnected: false, detectedCells: null, prefs: null, motorsActive: false };
  const t = batteryView(base);
  assert.deepEqual([t.state, t.title, t.cells, t.cellsSource, +t.perCellV.toFixed(2), t.percent === estimatePercent(4.1, 4.2)], ['telemetry', '16.40 V', 4, 'estimated', 4.1, true]);
  assert.match(t.detail, /4S \(estimated from voltage\) · 4\.10 V per cell · about \d+ %/); assert.match(t.percentNote, /Estimated/);
  assert.equal(batteryView({ ...base, prefs: { cells: 3, maxCellV: 4.35 } }).cells, 3);
  assert.equal(batteryView({ ...base, prefs: { cells: 3 } }).perCellV, null, 'an overridden cell count that makes no sense gives no per-cell voltage');
  assert.equal(batteryView({ ...base, prefs: { cells: 3 } }).percent, null); assert.match(batteryView({ ...base, prefs: { cells: 3 } }).detail, /implausible/);
  // sag: no percentage while motors run
  const run = batteryView({ ...base, motorsActive: true }); assert.equal(run.percent, null); assert.match(run.percentNote, /paused while motors run/); assert.equal(run.state, 'telemetry');
  // stale and missing
  assert.equal(batteryView({ ...base, ageMs: 5000 }).state, 'stale'); assert.equal(batteryView({ ...base, voltage_cV: null, ageMs: null }).state, 'stale');
  assert.equal(batteryView({ ...base, voltage_cV: 0 }).state, 'stale');
  // disconnected: only by the user's confirmation, never by a low voltage; USB voltage is not shown as the battery
  const off = batteryView({ ...base, batteryState: 'attested-disconnected', userConfirmedDisconnected: true, voltage_cV: 490 });
  assert.deepEqual([off.state, off.totalV, off.percent], ['disconnected', null, null]); assert.match(off.detail, /USB power/);
  assert.equal(batteryView({ ...base, batteryState: 'removed-confirmed', userConfirmedDisconnected: false }).state, 'disconnected');
  const low = batteryView({ ...base, batteryState: 'attested-disconnected', userConfirmedDisconnected: false, voltage_cV: 480 });
  assert.equal(low.state, 'unknown', 'low voltage alone does not mean disconnected'); assert.equal(low.totalV, null, 'and is not presented as the battery'); assert.match(low.detail, /may be the USB supply/);
  assert.equal(batteryView({ ...base, batteryState: 'unknown', voltage_cV: 1480 }).state, 'unknown');
  assert.equal(batteryView({ ...base, batteryState: 'declared-connected', userConfirmedDisconnected: true }).state, 'telemetry', 'once the battery is declared connected telemetry shows');
  pass('battery: formatting, cell count (estimate, override), 4.20 V / 4.35 V / custom, curve-based estimate (not linear), sag, stale, disconnected and unknown never confused');

  // persistence per aircraft
  const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
  const st = mem(); const A = 'a1b2c3d4e5f6', B = '0f0e0d0c0b0a';
  assert.deepEqual(defaultPrefs().battery, { maxCellV: 4.2, cells: null });
  assert.equal(savePrefs(A, { ...defaultPrefs(), battery: { maxCellV: 4.35, cells: 6 } }, st).ok, true);
  assert.equal(savePrefs(B, { ...defaultPrefs(), battery: { maxCellV: 4.25, cells: null } }, st).ok, true);
  assert.deepEqual(loadPrefs(A, st).prefs.battery, { maxCellV: 4.35, cells: 6 }); assert.deepEqual(loadPrefs(B, st).prefs.battery, { maxCellV: 4.25, cells: null }, 'per aircraft');
  st.setItem('uavzones.aircraftviz.v1', JSON.stringify({ v: 1, aircraft: { [A]: { fc: {}, mounts: [], battery: { maxCellV: 'x', cells: 99 } } } }));
  assert.deepEqual(loadPrefs(A, st).prefs.battery, { maxCellV: 4.2, cells: null }, 'invalid stored values fall back');
  st.setItem('uavzones.aircraftviz.v1', JSON.stringify({ v: 1, aircraft: { [A]: { fc: {}, mounts: [] } } }));
  assert.deepEqual(loadPrefs(A, st).prefs.battery, { maxCellV: 4.2, cells: null }, 'a record saved before this field existed loads with the defaults');
  pass('battery choices persist per aircraft, are sanitised, and older records load with the defaults');
}
console.log('ALL OK');
