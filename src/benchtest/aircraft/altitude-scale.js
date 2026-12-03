// Aircraft preview: physically scaled 1:1 metric altitude math (Phase 2). PURE (no DOM, no three.js, no I/O).
//
// World convention in metric mode:
//  - 1 world unit = 1 physical metre (no vertical exaggeration, no altitude clamping).
//  - In schematic geometry (scene-spec.js), each motor sits ARM = 2.1 model units from the centre, so opposite motors are
//    4.2 model units apart. Scaling the aircraft group by (diagonalMm / 1000) / 4.2 makes the model match the physical
//    motor-to-motor diagonal in metres.
//  - The aircraft stays centred at y = 0 in scene space and the world (grid + vertical metre ruler) shifts by -displayAltM
//    in double precision, which is visually identical to an aircraft-following camera and avoids float jitter at large altitudes.
//  - Visual smoothing (stepAltitudeFollower) is strictly renderer-only and never alters recorded samples or metrics.

export const MODEL_DIAGONAL_UNITS = 4.2; // 2 * ARM (scene-spec.js)
export const DEFAULT_DIAGONAL_MM = 225; // explicitly labelled assumed default (5-inch class)
export const DIAGONAL_MIN_MM = 50;
export const DIAGONAL_MAX_MM = 2500;

export function resolveDiagonalMm(diagonalMm) {
  const n = Number(diagonalMm);
  if (Number.isFinite(n) && n >= DIAGONAL_MIN_MM && n <= DIAGONAL_MAX_MM) {
    return { mm: Math.round(n), assumed: false };
  }
  return { mm: DEFAULT_DIAGONAL_MM, assumed: true };
}

export function aircraftScaleForDiagonal(diagonalMm) {
  const { mm } = resolveDiagonalMm(diagonalMm);
  return (mm / 1000) / MODEL_DIAGONAL_UNITS;
}

// World offset that keeps the aircraft centred while the camera follows its vertical position.
export const worldOffsetY = (displayAltM) => (Number.isFinite(displayAltM) ? (displayAltM === 0 ? 0 : -displayAltM) : 0);

// Renderer-only critically damped / exponential follower (tau 110 ms). Snaps on discontinuities, zero reset, large jumps, or reduced motion.
export function stepAltitudeFollower(prevM, targetM, dtMs, { tauMs = 110, snapM = 2.5, reducedMotion = false, snap = false } = {}) {
  if (!Number.isFinite(targetM)) return Number.isFinite(prevM) ? prevM : 0;
  if (!Number.isFinite(prevM) || reducedMotion || snap) return targetM;
  const delta = targetM - prevM;
  if (Math.abs(delta) >= snapM || Math.abs(delta) < 0.002) return targetM;
  const alpha = 1 - Math.exp(-Math.max(0, dtMs) / tauMs);
  return prevM + delta * alpha;
}

export const altitudeConverged = (a, b, eps = 0.002) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;

// Clean metre-ruler spacing based on camera distance (0.1, 0.5, 1, 5, 10 m).
export function rulerStepForDistance(distanceM) {
  const d = Number.isFinite(distanceM) ? distanceM : 1.8;
  if (d <= 1.2) return 0.1;
  if (d <= 3.0) return 0.5;
  if (d <= 6.5) return 1;
  if (d <= 20) return 5;
  return 10;
}

// Returns unclamped ruler tick values (in metres) centred around centreAltM.
export function rulerTicks(centreAltM, stepM, halfCount = 8) {
  const c = Number.isFinite(centreAltM) ? centreAltM : 0;
  const s = stepM > 0 ? stepM : 0.5;
  const base = Math.round(c / s) * s;
  const ticks = [];
  for (let i = -halfCount; i <= halfCount; i++) {
    const v = Math.round((base + i * s) * 1000) / 1000;
    ticks.push(v);
  }
  return ticks;
}

export function formatMetres(m, stepM = 0.5) {
  if (!Number.isFinite(m)) return '–';
  const decimals = stepM < 0.5 ? 1 : stepM < 1 ? 1 : 0;
  const clean = Math.abs(m) < 0.0005 ? 0 : m;
  return `${clean > 0 ? '+' : ''}${clean.toFixed(decimals)} m`;
}
