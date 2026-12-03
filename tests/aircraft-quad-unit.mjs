// The 5-inch freestyle quad scene, label tags and attitude smoothing. No browser and no WebGL: the real viewer3d.js and three.js run against a stub renderer
// and a minimal DOM, so the scene graph, geometry budget, tag placement, disposal and idle behaviour are checked directly. Synthetic data only.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { DECOR, FRAME_PARTS, MOTOR_HARDWARE, PROP, TRIANGLE_BUDGET, decorTriangles, frameTriangles, motorTriangles, totalTriangles } from '../src/benchtest/aircraft/quad-geometry.js';
import { ARM_XZ } from '../src/benchtest/aircraft/model-constants.js';
import { TAG, tagClearance, tagPlacement, tagText } from '../src/benchtest/aircraft/labels.js';
import { buildSceneSpec } from '../src/benchtest/aircraft/scene-spec.js';
import { resolveSpin, turnOf } from '../src/benchtest/aircraft/model.js';
import { SNAP_DEG, qangleDeg, qslerp, quaternionFor, smoothQuat } from '../src/benchtest/aircraft/attitude.js';
import { createPerfProbe, perfEnabled } from '../src/benchtest/aircraft/perf.js';

const pass = (t) => console.log('PASS  ' + t);

// ---------- geometry budget (descriptors only)
assert.ok(frameTriangles() <= TRIANGLE_BUDGET.frame, `frame ${frameTriangles()} triangles within ${TRIANGLE_BUDGET.frame}`);
assert.ok(motorTriangles() <= TRIANGLE_BUDGET.perMotorHardware, `motor + propeller ${motorTriangles()} within ${TRIANGLE_BUDGET.perMotorHardware}`);
assert.ok(totalTriangles(true) <= TRIANGLE_BUDGET.total, `worst-case scene ${totalTriangles(true)} within ${TRIANGLE_BUDGET.total}`);
assert.equal(PROP.blades, 3, 'three-blade propellers');
const ids = FRAME_PARTS.map((p) => p.id);
for (const need of ['top-plate', 'bottom-plate', 'camera', 'lens', 'camera-plate-l', 'camera-plate-r', 'antenna-mount', 'antenna', 'esc-board', 'battery']) assert.ok(ids.includes(need), `frame has ${need}`);
assert.equal(ids.filter((i) => i.startsWith('arm-')).length, 4);
const camPart = FRAME_PARTS.find((p) => p.id === 'camera'), antPart = FRAME_PARTS.find((p) => p.id === 'antenna-mount');
assert.ok(camPart.pos[2] < 0 && antPart.pos[2] > 0, 'camera at the front (-z), antenna mount at the rear (+z)');
assert.ok(FRAME_PARTS.find((p) => p.id === 'top-plate').pos[1] > FRAME_PARTS.find((p) => p.id === 'bottom-plate').pos[1] && FRAME_PARTS.find((p) => p.id === 'battery').pos[1] < 0, 'top plate above, battery below');
pass(`geometry budget: frame ${frameTriangles()}, motor+prop ${motorTriangles()} each, scene ${totalTriangles()} typical / ${totalTriangles(true)} worst (budget ${TRIANGLE_BUDGET.total})`);

// ---------- tag placement: outside the arrow and the propeller on every motor, whatever the position
const spec0 = buildSceneSpec({ motors: [], spin: resolveSpin({ mixerMode: 3, yawMotorsReversed: false }) });
for (const m of spec0.motors) {
  const p = tagPlacement(m);
  assert.ok(Math.sign(p.x) === Math.sign(m.x) && Math.sign(p.z) === Math.sign(m.z), `M${m.number}: the tag is on the motor's outward side`);
  assert.ok(tagClearance(p, { arrowR: DECOR.arrowR, propR: PROP.radius }) > 0.1, `M${m.number}: the tag clears the spin arrow (${DECOR.arrowR}) and the propeller (${PROP.radius})`);
  assert.ok(Math.abs(m.x) === Math.abs(ARM_XZ) || Math.abs(Math.abs(m.x) - ARM_XZ) < 1e-9, 'motor positions are the unchanged quad-X positions');
}
assert.deepEqual(spec0.motors.map((m) => [m.position, Math.sign(m.x), Math.sign(m.z)]), [['rear right', 1, 1], ['front right', 1, -1], ['rear left', -1, 1], ['front left', -1, -1]], 'motor numbering and positions unchanged');
assert.equal(tagText({ number: 3, glyph: '✓' }), 'M3 ✓'); assert.equal(tagText({ number: 1, glyph: '' }), 'M1');
assert.ok(TAG.w < 0.7 && TAG.h < 0.4, 'the tag is compact (no information card)');
pass('tags: compact M1-M4, outside the arrow and propeller on all four motors');

// ---------- attitude smoothing
const q0 = quaternionFor({ rollDeg: 0, pitchDeg: 0, headingDeg: 0 });
const qT = quaternionFor({ rollDeg: 30, pitchDeg: 20, headingDeg: 40 });
let cur = q0, last = qangleDeg(q0, qT), steps = 0;
for (; steps < 400; steps++) { const r = smoothQuat(cur, qT, 16); cur = r.q; const a = qangleDeg(cur, qT); assert.ok(a <= last + 1e-9, 'the angular error never grows (no overshoot)'); last = a; if (r.done) break; }
assert.ok(steps < 60 && qangleDeg(cur, qT) < 0.2, `converges in ${steps} frames`);
// a 60 degree compound change is NOT snapped (the old per-axis rule applied it at once above 20 degrees): the first frame moves part of the way
const big = quaternionFor({ rollDeg: 60, pitchDeg: 0, headingDeg: 0 });
const r1 = smoothQuat(q0, big, 16); assert.ok(!r1.snapped && qangleDeg(r1.q, big) > 1 && qangleDeg(r1.q, big) < qangleDeg(q0, big), 'a large change is eased, not snapped');
assert.ok(qangleDeg(r1.q, q0) > 8, 'a large change still catches up quickly (shorter time constant), not lagging');
// a jump this large cannot be a physical motion in one reading: shown at once
const flip = quaternionFor({ rollDeg: 0, pitchDeg: 0, headingDeg: 180 });
assert.ok(qangleDeg(q0, flip) >= SNAP_DEG && smoothQuat(q0, flip, 16).snapped, 'an implausible discontinuity is applied at once');
// shortest path, unit length, no extrapolation beyond the target
const h1 = quaternionFor({ rollDeg: 0, pitchDeg: 0, headingDeg: 170 }), h2 = quaternionFor({ rollDeg: 0, pitchDeg: 0, headingDeg: -170 + 360 });
assert.ok(qangleDeg(h1, h2) < 25, 'heading wraps the short way round');
for (const t of [0, 0.3, 1]) assert.ok(Math.abs(Math.hypot(...qslerp(q0, qT, t)) - 1) < 1e-9, 'slerp stays a unit quaternion');
assert.ok(qangleDeg(qslerp(q0, qT, 1), qT) < 1e-6 && qangleDeg(qslerp(q0, qT, 0), q0) < 1e-6);
// compound motion stays on one path: halfway in slerp is halfway in angle (independent axis easing is not)
assert.ok(Math.abs(qangleDeg(q0, qslerp(q0, qT, 0.5)) - qangleDeg(q0, qT) / 2) < 0.01, 'slerp is constant-speed along the shortest rotation');
// the same final tau for the first frames as before for small steps (no extra latency for jitter)
const small = quaternionFor({ rollDeg: 2, pitchDeg: 0, headingDeg: 0 }); const rs = smoothQuat(q0, small, 55);
assert.ok(Math.abs(qangleDeg(rs.q, q0) - 2 * (1 - Math.exp(-1))) < 0.15, 'small changes use the 55 ms time constant');
assert.equal(smoothQuat(null, qT, 16).snapped, true); assert.equal(smoothQuat(cur, null, 16).q, cur);
pass('smoothing: quaternion slerp, no overshoot, large changes eased faster instead of snapped, only a discontinuity snaps');

// ---------- the probe
{
  const p = createPerfProbe({ size: 5 });
  for (let i = 0; i < 10; i++) p.sample(i * 50, 10 + (i % 2));
  p.frame(0); p.frame(16); p.frame(33); p.frame(1000); p.frame(1016);
  const s = p.summary();
  assert.equal(s.sampling.bench.hz, 20); assert.equal(s.sampling.bench.meanRttMs, 10.6); assert.equal(s.rendering.frames, 5); assert.equal(s.rendering.over33ms, 0, 'an idle gap is not a dropped frame');
  assert.ok(!JSON.stringify(s).match(/serial|uid|name|id"/i), 'timings only');
  assert.equal(perfEnabled({ location: { search: '' }, localStorage: { getItem: () => null } }), false);
  assert.equal(perfEnabled({ location: { search: '?x=1&perf=1' }, localStorage: { getItem: () => null } }), true);
  assert.equal(perfEnabled({ location: { search: '' }, localStorage: { getItem: () => '1' } }), false, 'a stored flag no longer enables it: nothing touches storage');
  assert.equal(perfEnabled({ get location() { throw new Error('x'); } }), false);
}
pass('perf probe: optional, bounded, timings only');

// ---------- the real viewer3d against a stub renderer and a minimal DOM
const ctx2d = new Proxy({}, { get: (t, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => {}), set: () => true });
const mkEl = () => ({ style: {}, className: '', width: 0, height: 0, clientWidth: 400, clientHeight: 300, tabIndex: 0, children: [], attrs: {}, getContext: () => ctx2d, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {}, removeEventListener() {}, setPointerCapture() {}, remove() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }), append() {}, replaceChildren() {} });
let raf = 0; const rafQ = [];
Object.assign(globalThis, { document: { createElement: mkEl }, requestAnimationFrame: (f) => { rafQ.push(f); return ++raf; }, cancelAnimationFrame: () => {}, devicePixelRatio: 1, performance: globalThis.performance });
let renders = 0, rendererDisposed = false;
class StubRenderer { constructor() { this.info = { memory: { geometries: 0, textures: 0 } }; } setPixelRatio() {} setSize() {} render() { renders++; } dispose() { rendererDisposed = true; } forceContextLoss() {} }
const T = { ...THREE, WebGLRenderer: StubRenderer };
const { createViewer3d } = await import('../src/benchtest/aircraft/viewer3d.js');
const triOf = (o) => { let n = 0; o.traverse((c) => { if (c.isMesh && c.material && c.material.visible !== false) n += (c.geometry.index ? c.geometry.index.count : c.geometry.attributes.position.count) / 3; }); return n; };
const palette = () => ({ fg: '#111111', muted: '#777777', ok: '#00aa00', no: '#cc0000', unk: '#aa7700', accent: '#0077aa', surface: '#ffffff', surface2: '#eeeeee', line: '#cccccc' });
let lost = 0;
const host = mkEl(); const v = createViewer3d(host, T, { palette, onContextLost: () => { lost++; } });
const motors = (over = []) => [0, 1, 2, 3].map((i) => ({ status: 'idle', completed: false, attention: null, incomplete: false, ...(over[i] || {}) }));
const mk = (over, tele, spin) => buildSceneSpec({ motors: motors(over), spin: spin || resolveSpin({ mixerMode: 3, yawMotorsReversed: false }), mounts: null, fc: null, telemetry: tele || null });
v.update(mk());
// reach the scene through the stub renderer's render args
let sceneRef = null; StubRenderer.prototype.render = function (sc) { sceneRef = sc; renders++; };
v.requestRender(); rafQ.shift()(16);
assert.ok(sceneRef, 'rendered once');
const aircraft = sceneRef.children.find((c) => c.rotation && c.children.some((k) => k.userData && k.userData.skipHit));
assert.ok(aircraft, 'the aircraft group holds the static airframe group');
const frameGroup = aircraft.children.find((c) => c.userData.skipHit);
const frameMeshes = frameGroup.children.length; const frameTris = triOf(frameGroup);
assert.ok(frameTris <= TRIANGLE_BUDGET.frame, `built airframe ${frameTris} triangles`);
assert.equal(Math.round(frameTris), frameTriangles(), 'the built frame matches its descriptors');
const motorGroups = aircraft.children.filter((c) => Number.isInteger(c.userData.motor));
assert.equal(motorGroups.length, 4);
motorGroups.forEach((g) => { const m = spec0.motors[g.userData.motor]; assert.ok(Math.abs(g.position.x - m.x) < 1e-9 && Math.abs(g.position.z - m.z) < 1e-9, 'motor group at its quad-X position'); });
const totalNow = triOf(aircraft);
assert.ok(totalNow <= TRIANGLE_BUDGET.total, `whole aircraft ${Math.round(totalNow)} triangles within ${TRIANGLE_BUDGET.total}`);
const geoBefore = v.stats().sharedGeometries;
const frameIds = frameGroup.children.map((c) => c.uuid).join();
// attitude and telemetry ticks never rebuild the airframe or create geometry
for (let i = 0; i < 200; i++) { v.setAttitude({ rollDeg: i % 30, pitchDeg: 5, headingDeg: i % 360 }, 0); v.update(mk([{}, { status: 'running' }], { rpm: [0, 3000 + i, 0, 0], dshot: [0, 10, 0, 0], fresh: true })); if (rafQ.length) rafQ.shift()(16 * i + 1000); }
assert.equal(frameGroup.children.map((c) => c.uuid).join(), frameIds, 'the airframe objects are the same after 200 attitude/telemetry updates');
assert.equal(frameGroup.children.length, frameMeshes);
pass(`scene: airframe built once (${frameMeshes} meshes, ${Math.round(frameTris)} triangles), aircraft ${Math.round(totalNow)} triangles, unchanged by 200 ticks`);
// a status change touches only that motor's decor; shared geometry is reused
const geoMid = v.stats().sharedGeometries;
v.update(mk([{ status: 'selected' }, {}, {}, {}])); v.update(mk([{ status: 'idle' }, {}, {}, {}])); v.update(mk([{ status: 'selected' }, {}, {}, {}]));
assert.ok(v.stats().sharedGeometries - geoMid <= 3, 'status changes reuse the geometry registry');
assert.ok(geoMid - geoBefore <= 3, 'ticks did not grow the registry');
// tags: depth tested (never drawn over the arrows), compact, one per motor
const tags = []; aircraft.traverse((o) => { if (o.isSprite && o.userData.kind === 'label') tags.push(o); });
assert.equal(tags.length, 4);
for (const t of tags) { assert.equal(t.material.depthTest, true, 'a tag does not ignore depth (it cannot cover an arrow)'); assert.ok(t.scale.x <= 0.7 && t.scale.y <= 0.4); assert.ok(t.renderOrder <= 2); }
// direction: a known direction has an arc + head, an unknown one only dots
const arrowsOf = (g) => { const out = []; g.userData.decor.children.forEach((c) => { if (c.isGroup) out.push(c); }); return out; };
const knownGroup = motorGroups.find((g) => g.userData.motor === 0);
assert.ok(knownGroup.userData.arcSign === -turnOf('CW') || knownGroup.userData.arcSign === 1, 'motor 1 (CW) draws an arrow');
v.update(mk([], null, resolveSpin(null, null)));
const unk = motorGroups.find((g) => g.userData.motor === 0);
assert.equal(unk.userData.arcSign, 0, 'unknown direction: no arrow sense is drawn');
let cones = 0; unk.userData.decor.traverse((o) => { if (o.isMesh && o.geometry.type === 'ConeGeometry') cones++; });
assert.equal(cones, 0, 'unknown direction: no arrow head, so it is never shown as a confirmed CW/CCW');
assert.equal(v.spinInfo()[0].direction, null);
v.update(mk([{ status: 'running' }], { rpm: [4000, 0, 0, 0], dshot: [0, 0, 0, 0], fresh: true }, resolveSpin(null, null)));
v.requestRender(); for (let i = 0; i < 5 && rafQ.length; i++) rafQ.shift()(5000 + i * 16);
assert.equal(v.spinInfo()[0].lastDelta, 0, 'unknown direction: the propeller is not animated either way');
// mounting: down mirrors the hardware to the underside; propellers keep three blades
v.update(mk([], null, resolveSpin({ mixerMode: 3, yawMotorsReversed: false })));
const specDown = buildSceneSpec({ motors: motors(), spin: resolveSpin({ mixerMode: 3, yawMotorsReversed: false }), mounts: ['down', 'up', 'up', 'up'] });
v.update(specDown);
const hw0 = motorGroups.find((g) => g.userData.motor === 0).userData.hw; const pgY = (hw) => hw.children.find((c) => c.isGroup).position.y;
assert.ok(pgY(hw0) < 0, 'a motor mounted facing down has its propeller below'); assert.ok(pgY(motorGroups.find((g) => g.userData.motor === 1).userData.hw) > 0);
assert.equal(hw0.children.find((c) => c.isGroup).children.filter((c) => c.isGroup).length, 3, 'three blades');
// idle: no frame loop
{ let k = 0; while (rafQ.length && k++ < 300) rafQ.shift()(7000 + k * 16); } v.update(specDown); assert.equal(rafQ.length, 0, 'no requestAnimationFrame is pending when nothing changed');
// attitude easing needs frames only until it converges, then stops
v.setAttitude({ rollDeg: 20, pitchDeg: 0, headingDeg: 0 }, 0); let n = 0; while (rafQ.length && n < 200) { rafQ.shift()(9000 + n * 16); n++; }
assert.ok(n > 1 && n < 120 && rafQ.length === 0, `eases for ${n} frames and then stops requesting them`);
const os = v.orientationState(); assert.ok(qangleDeg(os.display, os.target) < 0.2, 'the display converges on the measured target (no extrapolation)');
// destroy: registries disposed, no frames
const geos = []; aircraft.traverse((o) => { if (o.geometry) geos.push(o.geometry); });
let disposed = 0; for (const g of geos) { const d = g.dispose.bind(g); g.dispose = () => { disposed++; d(); }; }
v.destroy(); assert.ok(rendererDisposed && disposed >= geos.length / 2, 'geometry and renderer are disposed');
v.requestRender(); assert.equal(rafQ.length, 0, 'no frames after destroy'); v.destroy();
pass('scene lifecycle: unknown direction not drawn as CW/CCW, mounting mirrors, idle has no render loop, easing stops, cleanup disposes');
