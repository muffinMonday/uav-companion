// Aircraft preview and guided motor testing: the pure modules (attitude transform, camera, Quad-X model, directions, alignment, guided
// recommendation, scene description, local preferences) and the static boundaries. No hardware, no browser, no WebGL.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { converged, describeAttitude, eulerFor, headingKind, interpretAttitude, quaternionFor, rotate, smoothAttitude, wrap180 } from '../src/benchtest/aircraft/attitude.js';
import { CAMERA_DEFAULT, CAMERA_LIMITS, clampCamera, keyAction, orbit, pinchFactor, position, wheelFactor, zoom } from '../src/benchtest/aircraft/camera.js';
import { MOTORS, compareAlignment, configSignature, resolveSpin, seenFromShaft } from '../src/benchtest/aircraft/model.js';
import { guidedPlan } from '../src/benchtest/aircraft/guided.js';
import { buildSceneSpec } from '../src/benchtest/aircraft/scene-spec.js';
import { EXPECTED_POSITIONS } from '../src/benchtest/constants.js';
import { STATE } from '../src/benchtest/state-machine.js';
import { PREFS_KEY, approxSize, deleteAll, loadPrefs, savePrefs } from '../src/aircraft-viz-prefs.js';

const pass = (t) => console.log('PASS  ' + t);
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ~ ${b}`);
const FRONT = [0, 0, -1], RIGHT = [1, 0, 0], UP = [0, 1, 0];

// ---- Quad-X numbering and positions follow the workspace convention
assert.deepEqual(MOTORS.map((m) => m.position), EXPECTED_POSITIONS);
assert.deepEqual(MOTORS.map((m) => [m.x, m.z]), [[1, 1], [1, -1], [-1, 1], [-1, -1]], 'x right, z toward the rear: rear right, front right, rear left, front left');
assert.deepEqual(MOTORS.map((m) => m.number), [1, 2, 3, 4]);
pass('motors 1 to 4 are rear right, front right, rear left, front left; front is -z, right is +x');

// ---- attitude transform: Betaflight signs (+roll right side down, +pitch nose down, heading clockwise)
const level = quaternionFor({ rollDeg: 0, pitchDeg: 0, headingDeg: 0 });
assert.deepEqual(level.map((v) => Math.round(v * 1e9) / 1e9), [0, 0, 0, 1]);
const nd = rotate(quaternionFor({ rollDeg: 0, pitchDeg: 30, headingDeg: 0 }), FRONT);
assert.ok(nd[1] < -0.4 && nd[2] < 0, 'positive pitch lowers the nose'); near(nd[1], -0.5);
const nu = rotate(quaternionFor({ rollDeg: 0, pitchDeg: -30, headingDeg: 0 }), FRONT);
assert.ok(nu[1] > 0.4, 'negative pitch raises the nose');
const rd = rotate(quaternionFor({ rollDeg: 30, pitchDeg: 0, headingDeg: 0 }), RIGHT);
assert.ok(rd[1] < -0.4, 'positive roll lowers the right side'); near(rd[1], -0.5);
const lf = rotate(quaternionFor({ rollDeg: 30, pitchDeg: 0, headingDeg: 0 }), [-1, 0, 0]);
assert.ok(lf[1] > 0.4, 'and raises the left side (no mirrored roll)');
const east = rotate(quaternionFor({ rollDeg: 0, pitchDeg: 0, headingDeg: 90 }), FRONT);
near(east[0], 1); near(east[2], 0);
const south = rotate(quaternionFor({ rollDeg: 0, pitchDeg: 0, headingDeg: 180 }), FRONT);
near(south[2], 1);
const rel = rotate(quaternionFor({ rollDeg: 0, pitchDeg: 0, headingDeg: 100 }, 100), FRONT); near(rel[2], -1);
near(rotate(quaternionFor({ rollDeg: 20, pitchDeg: 10, headingDeg: 40 }), UP)[1] ** 2 + 0, rotate(quaternionFor({ rollDeg: 20, pitchDeg: 10, headingDeg: 40 }), UP)[1] ** 2);
assert.deepEqual(Object.keys(eulerFor({ rollDeg: 1, pitchDeg: 2, headingDeg: 3 })).sort(), ['order', 'x', 'y', 'z']);
assert.equal(eulerFor({ rollDeg: 0, pitchDeg: 0, headingDeg: 0 }).order, 'YXZ');
pass('pitch, roll and heading signs: nose-down pitch tips the nose down, roll lowers the right side, heading turns clockwise; yaw is relative to the zero heading');

// pitch applied after yaw: a yawed aircraft still pitches about its own lateral axis
const ydn = rotate(quaternionFor({ rollDeg: 0, pitchDeg: 30, headingDeg: 90 }), FRONT);
assert.ok(ydn[1] < -0.4 && ydn[0] > 0.8, 'facing east and pitched down: nose points east and down');
pass('Euler order is yaw, pitch, roll');

// ---- reading validation: nothing out of range is shown or clamped into a believable value
assert.deepEqual(interpretAttitude({ rollDeci: -125, pitchDeci: 300, headingDeg: 359 }), { rollDeg: -12.5, pitchDeg: 30, headingDeg: 359 });
for (const bad of [null, {}, { rollDeci: 1801, pitchDeci: 0, headingDeg: 0 }, { rollDeci: 0, pitchDeci: 901, headingDeg: 0 }, { rollDeci: 0, pitchDeci: 0, headingDeg: 360 }, { rollDeci: 0, pitchDeci: 0, headingDeg: -1 }, { rollDeci: 1.5, pitchDeci: 0, headingDeg: 0 }, { rollDeci: NaN, pitchDeci: 0, headingDeg: 0 }]) assert.equal(interpretAttitude(bad), null);
pass('out-of-range or malformed attitude readings are rejected');

// ---- smoothing: ordinary updates ease, a real change is applied at once, heading takes the short way
const a0 = { rollDeg: 0, pitchDeg: 0, headingDeg: 10 };
const s1 = smoothAttitude(a0, { rollDeg: 4, pitchDeg: 0, headingDeg: 10 }, 16);
assert.ok(s1.rollDeg > 0 && s1.rollDeg < 4, 'a small change is eased');
assert.deepEqual(smoothAttitude(a0, { rollDeg: 45, pitchDeg: 0, headingDeg: 10 }, 16).rollDeg, 45, 'a large change is not hidden behind a lag');
const wrap = smoothAttitude({ rollDeg: 0, pitchDeg: 0, headingDeg: 355 }, { rollDeg: 0, pitchDeg: 0, headingDeg: 5 }, 16);
assert.ok(wrap.headingDeg > 355 || wrap.headingDeg < 5, 'heading crosses 0 the short way');
let cur = a0; for (let i = 0; i < 200; i++) cur = smoothAttitude(cur, { rollDeg: 4, pitchDeg: 2, headingDeg: 12 }, 16);
assert.ok(converged(cur, { rollDeg: 4, pitchDeg: 2, headingDeg: 12 }));
near(wrap180(190), -170); near(wrap180(-190), 170);
pass('smoothing eases jitter, snaps real changes, wraps heading and converges');

// ---- honesty about freshness
const att = { rollDeg: 1, pitchDeg: 1, headingDeg: 1 };
assert.equal(describeAttitude({ attitude: att, ageMs: 100, connected: true, poll: { state: 'active' } }).status, 'live');
assert.equal(describeAttitude({ attitude: att, ageMs: 100, connected: true, poll: { state: 'active' } }).live, true);
assert.equal(describeAttitude({ attitude: att, ageMs: 5000, connected: true, poll: { state: 'active' } }).status, 'stale');
assert.equal(describeAttitude({ attitude: att, ageMs: 100, connected: false, poll: { state: 'unknown' } }).status, 'lost');
assert.equal(describeAttitude({ attitude: att, ageMs: 100, connected: true, poll: { state: 'paused' } }).live, false);
assert.equal(describeAttitude({ attitude: null, ageMs: null, connected: true, poll: { state: 'unsupported' } }).status, 'unsupported');
assert.equal(describeAttitude({ attitude: null, ageMs: null, connected: true, poll: { state: 'active' } }).status, 'waiting');
assert.ok(!describeAttitude({ attitude: att, ageMs: 5000, connected: true, poll: { state: 'active' } }).live);
assert.equal(headingKind(4).kind, 'mag-reported'); assert.equal(headingKind(1).kind, 'relative'); assert.equal(headingKind(undefined).kind, 'unverified');
assert.ok(!/verified heading|absolute/i.test(headingKind(4).label.replace('not verified', '')), 'a magnetometer flag is never called a verified absolute heading');
pass('stale, frozen, paused and unsupported attitude is never described as live; heading is relative or unverified');

// ---- camera: orbit, zoom, limits, reset, independent of the attitude
const c1 = orbit(CAMERA_DEFAULT, 100, 0); assert.ok(c1.azimuth < 0); assert.equal(c1.polar, CAMERA_DEFAULT.polar);
assert.ok(orbit(CAMERA_DEFAULT, 0, 10000).polar === CAMERA_LIMITS.polarMin && orbit(CAMERA_DEFAULT, 0, -10000).polar === CAMERA_LIMITS.polarMax);
assert.equal(zoom(CAMERA_DEFAULT, 100).distance, CAMERA_LIMITS.distMax); assert.equal(zoom(CAMERA_DEFAULT, 0.001).distance, CAMERA_LIMITS.distMin);
assert.deepEqual(keyAction(c1, 'Home'), CAMERA_DEFAULT); assert.equal(keyAction(c1, 'q'), null);
assert.ok(pinchFactor(100, 200) < 1 && pinchFactor(200, 100) > 1 && pinchFactor(0, 5) === 1 && wheelFactor(100) > 1);
const p0 = position(CAMERA_DEFAULT); assert.ok(p0[2] > 0 && p0[1] > 0, 'the default camera is behind and above');
assert.deepEqual(clampCamera({ azimuth: NaN, polar: 'x', distance: -3 }).distance, CAMERA_LIMITS.distMin);
pass('orbit and zoom stay inside the limits, keys and Home reset, the camera starts behind and above');

// ---- configured spin direction, user-declared fallback, unknown
assert.deepEqual(resolveSpin({ mixerMode: 3, yawMotorsReversed: false }).directions, ['CW', 'CCW', 'CCW', 'CW']);
assert.deepEqual(resolveSpin({ mixerMode: 3, yawMotorsReversed: true }).directions, ['CCW', 'CW', 'CW', 'CCW']);
assert.equal(resolveSpin({ mixerMode: 3, yawMotorsReversed: false }, 'reversed').source, 'configured', 'a read configuration wins over a declaration');
assert.equal(resolveSpin(null, null).source, 'unknown'); assert.deepEqual(resolveSpin(null, null).directions, [null, null, null, null]);
assert.equal(resolveSpin(null, 'reversed').source, 'declared'); assert.equal(resolveSpin(null, 'reversed').label, 'User-declared');
assert.equal(resolveSpin({ mixerMode: 2, yawMotorsReversed: false }, null).source, 'unknown', 'a mixer other than quad X is not guessed');
assert.equal(resolveSpin({ mixerMode: 26, yawMotorsReversed: false }, null).source, 'unknown', 'quad X 1234 is not guessed');
assert.equal(resolveSpin({ mixerMode: 3, yawMotorsReversed: false }).label, 'Configured direction');
assert.equal(seenFromShaft('CW', 'down'), 'CCW'); assert.equal(seenFromShaft('CW', 'up'), 'CW'); assert.equal(seenFromShaft(null, 'up'), null);
pass('CW/CCW follow the quad-X mixer and the reversed flag; unmapped mixers are Unknown; declarations are labelled User-declared');

// ---- alignment comparison and configuration signature
assert.equal(compareAlignment({}, { rollDeg: 0, pitchDeg: 0, yawDeg: 0 }).kind, 'consistent');
assert.equal(compareAlignment({ upsideDown: true }, { rollDeg: 0, pitchDeg: 0, yawDeg: 0 }).kind, 'differs');
assert.equal(compareAlignment({}, { rollDeg: 0, pitchDeg: 0, yawDeg: 90 }).kind, 'differs');
assert.equal(compareAlignment({ yaw: 90 }, { rollDeg: 0, pitchDeg: 0, yawDeg: 270 }).kind, 'consistent');
assert.equal(compareAlignment({}, null).kind, 'unknown');
assert.ok(/Betaflight App/.test(compareAlignment({}, { rollDeg: 0, pitchDeg: 0, yawDeg: 90 }).text) && /never changes/.test(compareAlignment({}, { rollDeg: 0, pitchDeg: 0, yawDeg: 90 }).text), 'a mismatch points at the Betaflight configuration and says nothing is changed');
assert.equal(configSignature(null), null);
assert.notEqual(configSignature({ mixerMode: 3, yawMotorsReversed: false, boardAlignment: { rollDeg: 0, pitchDeg: 0, yawDeg: 0 }, motorProtocol: 'DSHOT600', motorCount: 4 }), configSignature({ mixerMode: 3, yawMotorsReversed: true, boardAlignment: { rollDeg: 0, pitchDeg: 0, yawDeg: 0 }, motorProtocol: 'DSHOT600', motorCount: 4 }));
pass('the alignment comparison separates a drawing choice from a possible Betaflight configuration problem; the configuration signature changes with the configuration');

// ---- guided recommendation: derived only from the controller view
const view = (caps = {}, comb = {}) => ({ caps: { state: STATE.MOTOR_READY, completedMotors: [], selectedMotor: null, targetConfirmed: null, purpose: null, combined: { active: false, done: false }, ...caps }, combined: { eligibility: { ok: false, reasons: [] }, result: null, ...comb } });
assert.deepEqual(guidedPlan(view()).next, { kind: 'motor', motor: 0 }); assert.equal(guidedPlan(view()).label, '0 of 4 motors completed'); assert.equal(guidedPlan(view()).stage, 'choose');
assert.deepEqual(guidedPlan(view({ completedMotors: [0] })).next, { kind: 'motor', motor: 1 }); assert.equal(guidedPlan(view({ completedMotors: [0] })).label, '1 of 4 motors completed');
assert.deepEqual(guidedPlan(view({ completedMotors: [0, 1, 2] })).next, { kind: 'motor', motor: 3 });
assert.deepEqual(guidedPlan(view({ completedMotors: [2, 0] })).next, { kind: 'motor', motor: 1 }, 'the first incomplete motor, whatever the order tested in');
assert.equal(guidedPlan(view({ completedMotors: [0, 1, 2, 3] })).next.kind, 'finish');
assert.equal(guidedPlan(view({ completedMotors: [0, 1, 2, 3] }, { eligibility: { ok: true, reasons: [] } })).next.kind, 'combined', 'combined only when the controller says it is eligible');
assert.equal(guidedPlan(view({ completedMotors: [0, 1, 2, 3], combined: { active: false, done: true } }, { eligibility: { ok: true, reasons: [] } })).next.kind, 'finish');
assert.equal(guidedPlan(view({ completedMotors: [0, 1, 2] }, { eligibility: { ok: true, reasons: [] } })).next.kind, 'motor', 'never combined before all four');
// no progression before a verified stop: while running or verifying, the motor is not yet completed and stays the target
const run = guidedPlan(view({ state: STATE.RUNNING, selectedMotor: 0 })); assert.equal(run.motors[0].status, 'running'); assert.equal(run.doneCount, 0); assert.equal(run.stage, 'running');
const ver = guidedPlan(view({ state: STATE.VERIFYING_STOP, selectedMotor: 0, purpose: 'run' })); assert.equal(ver.motors[0].status, 'verifying'); assert.deepEqual(ver.next, { kind: 'motor', motor: 0 }); assert.equal(ver.doneCount, 0);
// manual choice and retest
const man = guidedPlan(view({ selectedMotor: 2 })); assert.equal(man.manual, true); assert.equal(man.target, 2); assert.equal(man.stage, 'confirm'); assert.equal(man.motors[2].status, 'selected');
assert.equal(guidedPlan(view({ selectedMotor: 2, targetConfirmed: 2 })).stage, 'hold');
const retest = guidedPlan(view({ completedMotors: [0, 1], selectedMotor: 0 })); assert.equal(retest.motors[0].status, 'selected'); assert.equal(retest.motors[0].completed, true); assert.equal(retest.doneCount, 2);
// an incomplete or attention-worthy motor is never silently completed or skipped
const att2 = guidedPlan(view({ completedMotors: [0] }), { motors: [{ status: 'inspect' }, { status: 'incomplete' }, { status: 'not-run' }, { status: 'not-run' }] });
assert.equal(att2.motors[0].status, 'attention'); assert.equal(att2.motors[1].status, 'recommended'); assert.equal(att2.motors[1].incomplete, true); assert.deepEqual(att2.next, { kind: 'motor', motor: 1 }); assert.equal(att2.doneCount, 1);
const inc = guidedPlan(view({ state: STATE.RUNNING }), { motors: [{ status: 'not-run' }, { status: 'incomplete' }, {}, {}] }); assert.equal(inc.motors[1].status, 'incomplete');
assert.equal(guidedPlan(view({ completedMotors: [0, 0, 7, -1, 1.5] })).doneCount, 1, 'duplicates and invalid entries are ignored');
pass('recommendation: Motor 1 first, next incomplete after a verified completion, never ahead of verification, manual choice and retest, combined only when eligible');

// ---- scene description: what both renderers draw
const spin = resolveSpin({ mixerMode: 3, yawMotorsReversed: false });
const spec = buildSceneSpec({ motors: guidedPlan(view({ completedMotors: [0] })).motors, mounts: ['up', 'down', 'up', 'up'], spin, fc: { upsideDown: true, yaw: 90 }, telemetry: null });
assert.deepEqual(spec.motors.map((m) => m.mount), ['up', 'down', 'up', 'up']); assert.equal(spec.motors[1].shaftDirection, 'CW', 'a motor facing down turns the other way seen from the shaft side');
assert.deepEqual(spec.motors.map((m) => m.status), ['completed', 'recommended', 'idle', 'idle']);
assert.ok(spec.motors.every((m) => m.aria.includes(`Motor ${m.number}`) && m.aria.includes(m.position)), 'every motor has a text label that does not depend on colour');
assert.ok(spec.motors[1].lines[2] === 'faces down · Next' && spec.motors[0].lines[2] === 'faces up · Done', 'before testing the label states mounting and test status');
assert.deepEqual([spec.fc.upsideDown, spec.fc.yaw, spec.fc.arrowToward], [true, 90, 'right']);
assert.ok(spec.motors[0].z > 0 && spec.motors[1].z < 0 && spec.motors[0].x > 0 && spec.motors[2].x < 0);
const specRun = buildSceneSpec({ motors: guidedPlan(view({ state: STATE.RUNNING, selectedMotor: 0 })).motors, mounts: null, spin, fc: null, telemetry: { rpm: [1234, 0, 0, 0], fresh: true } });
assert.equal(specRun.motors[0].rpm, 1234); assert.equal(specRun.motors[1].rpm, null); assert.match(specRun.motors[0].lines[0], /1234 RPM/);
assert.equal(buildSceneSpec({ motors: guidedPlan(view({ state: STATE.RUNNING, selectedMotor: 0 })).motors, spin, telemetry: { rpm: [1234, 0, 0, 0], fresh: false } }).motors[0].rpm, null, 'stale RPM is not shown');
assert.equal(buildSceneSpec({ motors: [], spin: resolveSpin(null, null) }).motors[0].arrow, '?');
pass('the scene description carries positions, mounting, direction source, status words and live RPM only when fresh');

// ---- local preferences: per aircraft, restore, corrupt, unavailable, privacy deletion, no raw UID
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, _m: m }; };
const st = mem(); const A = 'a1b2c3d4e5f6', B = '0f0e0d0c0b0a';
assert.equal(savePrefs(A, { fc: { upsideDown: true, yaw: 180 }, mounts: ['up', 'down', 'up', 'down'], spin: 'reversed', configSig: '3|0|0,0,0|DSHOT600|4' }, st).ok, true);
assert.equal(savePrefs(B, { fc: { upsideDown: false, yaw: 90 }, mounts: ['down', 'up', 'up', 'up'] }, st).ok, true);
const la = loadPrefs(A, st).prefs, lb = loadPrefs(B, st).prefs;
assert.deepEqual([la.fc.upsideDown, la.fc.yaw, la.mounts, la.spin, la.configSig], [true, 180, ['up', 'down', 'up', 'down'], 'reversed', '3|0|0,0,0|DSHOT600|4']);
assert.deepEqual([lb.fc.upsideDown, lb.fc.yaw, lb.mounts[0]], [false, 90, 'down'], 'per-aircraft isolation');
assert.equal(loadPrefs('ffffffffffff', st).prefs, null);
assert.equal(savePrefs('not-a-fingerprint', {}, st).reason, 'no-aircraft-id'); assert.equal(savePrefs('0123456789abcdef0123', {}, st).ok, false, 'only the 12-digit shortened fingerprint is accepted, never a UID-length value');
assert.equal(savePrefs(null, {}, st).ok, false);
const stored = st.getItem(PREFS_KEY); assert.ok(!/uid|serial/i.test(stored) && Object.keys(JSON.parse(stored).aircraft).every((k) => /^[0-9a-f]{12}$/.test(k)));
assert.equal(approxSize(st).aircraft, 2);
st.setItem(PREFS_KEY, '{not json'); assert.deepEqual([loadPrefs(A, st).corrupt, loadPrefs(A, st).prefs], [true, null]); assert.equal(savePrefs(A, { fc: { upsideDown: true } }, st).ok, true, 'a corrupt store is replaced');
st.setItem(PREFS_KEY, JSON.stringify({ v: 1, aircraft: { [A]: { fc: { upsideDown: 'yes', yaw: 45 }, mounts: ['sideways', 1, 2, 3], spin: 'x' } } }));
const bad = loadPrefs(A, st).prefs; assert.deepEqual([bad.fc, bad.mounts, bad.spin], [{ upsideDown: false, yaw: 0 }, ['up', 'up', 'up', 'up'], null], 'invalid stored values fall back to the defaults');
st.setItem(PREFS_KEY, JSON.stringify({ v: 2, aircraft: {} })); assert.equal(loadPrefs(A, st).corrupt, true, 'an unknown version is ignored');
for (let i = 0; i < 20; i++) savePrefs(i.toString(16).padStart(12, '0'), {}, st, () => `2026-01-${String(i + 10).padStart(2, '0')}`); assert.ok(approxSize(st).aircraft <= 12);
const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
assert.deepEqual([loadPrefs(A, broken).available, loadPrefs(A, broken).prefs], [false, null]); assert.equal(savePrefs(A, {}, broken).ok, false); assert.equal(deleteAll(broken), false); assert.equal(approxSize(broken).available, false);
assert.equal(deleteAll(st), true); assert.equal(st.getItem(PREFS_KEY), null); assert.equal(approxSize(st).aircraft, 0);
const dur = mem(); dur.setItem('uavzones.benchtest.unclean.v1', 'marker'); savePrefs(A, {}, dur); deleteAll(dur); assert.equal(dur.getItem('uavzones.benchtest.unclean.v1'), 'marker', 'the recovery marker is a different key and is untouched');
pass('preferences: per-aircraft, restored, sanitised, bounded, corrupt and unavailable storage handled, only a short fingerprint accepted, deletable, separate from the recovery marker');

// ---- static boundaries
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const code = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).map((l) => l.replace(/(^|[^:'"`])\/\/.*$/, '$1')).join('\n');
const VIEWER = ['viewer.js', 'viewer3d.js', 'viewer2d.js', 'camera.js', 'scene-spec.js', 'three-subset.js'].map((f) => 'src/benchtest/aircraft/' + f);
for (const f of VIEWER) {
  const c = code(f);
  assert.ok(!/controller|motor-control|MotorBoundary|sendOutput|sendStop|selectMotor|startMotor|confirmTarget|transport|\._write|\.write\(|session|localStorage|fetch\s*\(|setInterval/.test(c), `${f} has no controller, motor, transport, storage or network access`);
}
const wsCode = code('src/benchtest/aircraft/workspace.js');
assert.ok(!/controller\.(selectMotor|startMotor|confirmTarget|startCombined|stopAndZero|proceed|setAttestation|confirmChecklist|declareBatteryConnected)/.test(wsCode), 'the preview card calls no controller method of its own');
assert.ok(/setInterval|setTimeout/.test(wsCode) === false, 'the preview card owns no timer');
assert.ok(!/localStorage|sessionStorage/.test(wsCode) && /aircraft-viz-prefs/.test(wsCode), 'preferences go through the one store');
assert.ok(!/MSP_SET|ALLOWED_REQUESTS|encodeRequest/.test(wsCode + code('src/benchtest/aircraft/info-ui.js') + code('src/benchtest/aircraft/info-model.js') + code('src/benchtest/aircraft/guided.js')), 'no MSP access from the preview UI');
const prefsSrc = fs.readFileSync(path.join(ROOT, 'src/aircraft-viz-prefs.js'), 'utf8');
assert.ok(!/uid|MSP_UID/i.test(code('src/aircraft-viz-prefs.js')), 'the preference store never handles a UID');
assert.ok(/^export const PREFS_KEY = 'uavzones\.aircraftviz\.v1'/m.test(prefsSrc));
pass('static: the viewer modules cannot reach the controller, a motor command, the transport, storage or the network; the preview card calls no motor-related controller method');
