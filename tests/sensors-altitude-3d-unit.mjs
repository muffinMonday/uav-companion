// Aircraft diagnostics Phase 2: physically scaled 3D altitude math, metric camera limits, diagonal persistence, smoothing independence.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_DIAGONAL_MM,
  MODEL_DIAGONAL_UNITS,
  aircraftScaleForDiagonal,
  altitudeConverged,
  formatMetres,
  resolveDiagonalMm,
  rulerStepForDistance,
  rulerTicks,
  stepAltitudeFollower,
  worldOffsetY,
} from '../src/benchtest/aircraft/altitude-scale.js';
import { CAMERA_DEFAULT, CAMERA_LIMITS, METRIC_CAMERA_DEFAULT, METRIC_CAMERA_LIMITS, clampCamera, keyAction, orbit, zoom } from '../src/benchtest/aircraft/camera.js';
import { loadPrefs, sanitizeDiagonalMm, savePrefs } from '../src/aircraft-viz-prefs.js';
import { analyzeAltitude, PROVENANCE } from '../src/diagnostics/sensor-metrics.js';

const pass = (t) => console.log('PASS  ' + t);
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ~ ${b}`);

// ---------- 1. 1:1 metric aircraft scaling (1 world unit = 1 metre)
{
  const def = resolveDiagonalMm(null);
  assert.deepEqual(def, { mm: DEFAULT_DIAGONAL_MM, assumed: true });
  assert.deepEqual(resolveDiagonalMm(250), { mm: 250, assumed: false });
  assert.deepEqual(resolveDiagonalMm(10), { mm: DEFAULT_DIAGONAL_MM, assumed: true }, 'too small falls back to assumed');
  assert.deepEqual(resolveDiagonalMm(9999), { mm: DEFAULT_DIAGONAL_MM, assumed: true }, 'too large falls back to assumed');
  // Scaled opposite motor distance in world units equals physical diagonal in metres
  for (const mm of [120, 225, 450, 1000]) {
    const s = aircraftScaleForDiagonal(mm);
    near(s * MODEL_DIAGONAL_UNITS, mm / 1000);
  }
  pass('1:1 metric scaling: opposite motors match physical diagonal in metres; unknown falls back to explicitly labelled assumed default');
}

// ---------- 2. World offset, unclamped range, ruler ticks
{
  assert.equal(worldOffsetY(0), 0);
  assert.equal(worldOffsetY(1.25), -1.25);
  assert.equal(worldOffsetY(-42.5), 42.5);
  assert.equal(worldOffsetY(5000), -5000, 'altitude range is unclamped');
  assert.equal(rulerStepForDistance(0.8), 0.1);
  assert.equal(rulerStepForDistance(1.8), 0.5);
  assert.equal(rulerStepForDistance(5.0), 1);
  assert.equal(rulerStepForDistance(11.0), 5);
  const ticksHigh = rulerTicks(500.2, 1, 4);
  assert.ok(ticksHigh.includes(500) && ticksHigh.length === 9, 'ruler centres around large unclamped altitudes');
  const ticksNeg = rulerTicks(-35.4, 0.5, 4);
  assert.ok(ticksNeg.includes(-35.5), 'ruler works below zero');
  assert.equal(formatMetres(0, 0.5), '0.0 m');
  assert.equal(formatMetres(1.5, 0.5), '+1.5 m');
  pass('camera-follow world offset is exact -displayAltM, altitude range is unclamped, and metre ruler adapts cleanly');
}

// ---------- 3. Visual smoothing snaps on reduced motion, discontinuities, and never alters recorded metrics
{
  const s1 = stepAltitudeFollower(0, 1.0, 16, { reducedMotion: false });
  assert.ok(s1 > 0 && s1 < 1.0, 'small move eases smoothly');
  assert.equal(stepAltitudeFollower(0, 1.0, 16, { reducedMotion: true }), 1.0, 'reduced motion steps immediately');
  assert.equal(stepAltitudeFollower(0, 1.0, 16, { snap: true }), 1.0, 'explicit snap (zero-set / source-switch) jumps immediately');
  assert.equal(stepAltitudeFollower(0, 10.0, 16, { reducedMotion: false }), 10.0, 'large jump snaps instead of flying across metres');
  let cur = 0;
  for (let i = 0; i < 200; i++) cur = stepAltitudeFollower(cur, 0.85, 16);
  assert.ok(altitudeConverged(cur, 0.85), 'follower converges');

  // Recorded metrics are identical with or without viewer smoothing (computed strictly from raw altitudeCm)
  const rawSamples = Array.from({ length: 30 }, (_, i) => ({
    ts: i * 100, altitudeCm: 100 + ((i % 4) - 1) * 8, varioCmS: 0, provenance: PROVENANCE.PROBABLE_BARO_RELATIVE, sourceSwitch: false, jump: false,
  }));
  const m1 = analyzeAltitude(rawSamples, { nowMs: 3000 });
  // Simulate viewer smoothing separately — raw samples untouched
  let vis = 0;
  for (const s of rawSamples) vis = stepAltitudeFollower(vis, s.altitudeCm / 100, 100);
  assert.ok(Number.isFinite(vis));
  const m2 = analyzeAltitude(rawSamples, { nowMs: 3000 });
  assert.deepEqual(m1.stats, m2.stats, 'visual smoothing never alters recorded altitude metrics');
  pass('renderer follower eases jitter, snaps on reduced motion/jumps/zero-set, and never alters recorded altitude metrics');
}

// ---------- 4. Metric camera limits vs schematic camera limits
{
  assert.equal(clampCamera({ distance: 0.1 }, METRIC_CAMERA_LIMITS, METRIC_CAMERA_DEFAULT).distance, 0.4);
  assert.equal(clampCamera({ distance: 50 }, METRIC_CAMERA_LIMITS, METRIC_CAMERA_DEFAULT).distance, 12);
  assert.deepEqual(keyAction(orbit(METRIC_CAMERA_DEFAULT, 40, 20, 0.45, METRIC_CAMERA_LIMITS, METRIC_CAMERA_DEFAULT), 'Home', METRIC_CAMERA_LIMITS, METRIC_CAMERA_DEFAULT), METRIC_CAMERA_DEFAULT);
  // Schematic defaults completely untouched
  assert.deepEqual(CAMERA_DEFAULT, { azimuth: 0, polar: 58, distance: 7.2 });
  assert.deepEqual(CAMERA_LIMITS, { polarMin: 6, polarMax: 174, distMin: 3.6, distMax: 14 });
  assert.equal(zoom(METRIC_CAMERA_DEFAULT, 0.1, METRIC_CAMERA_LIMITS, METRIC_CAMERA_DEFAULT).distance, 0.4);
  pass('metric camera uses 0.4–12 m zoom limits and resets cleanly while preserving schematic camera limits');
}

// ---------- 5. Per-aircraft diagonalMm stored safely in uavzones.aircraftviz.v1
{
  const m = new Map();
  const st = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  assert.equal(sanitizeDiagonalMm(225.4), 225);
  assert.equal(sanitizeDiagonalMm(30), null);
  assert.equal(sanitizeDiagonalMm(5000), null);
  assert.equal(sanitizeDiagonalMm(''), null);
  assert.equal(savePrefs('a1b2c3d4e5f6', { diagonalMm: 310 }, st).ok, true);
  assert.equal(loadPrefs('a1b2c3d4e5f6', st).prefs.diagonalMm, 310);
  // Old records without diagonalMm load cleanly with null (assumed default)
  st.setItem('uavzones.aircraftviz.v1', JSON.stringify({ v: 1, aircraft: { a1b2c3d4e5f6: { fc: { upsideDown: false, yaw: 0 }, mounts: ['up', 'up', 'up', 'up'] } } }));
  assert.equal(loadPrefs('a1b2c3d4e5f6', st).prefs.diagonalMm, null);
  pass('per-aircraft diagonalMm persists in uavzones.aircraftviz.v1 with backward compatibility for older records');
}

// ---------- 6. Static boundary check on altitude-scale.js
{
  const ROOT = fileURLToPath(new URL('../', import.meta.url));
  const c = fs.readFileSync(path.join(ROOT, 'src/benchtest/aircraft/altitude-scale.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).map((l) => l.replace(/(^|[^:'"`])\/\/.*$/, '$1')).join('\n');
  assert.ok(!/controller|motor-control|MotorBoundary|transport|\._write|\.write\(|session|localStorage|fetch\s*\(|setInterval/.test(c), 'altitude-scale.js is pure');
  pass('static: altitude-scale.js is pure with no transport, controller, storage, network or timer access');
}

console.log('ALL OK');
