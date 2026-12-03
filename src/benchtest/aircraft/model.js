// Aircraft preview: the Quad-X model data. PURE. Motor numbering and positions come from the workspace's own convention
// (EXPECTED_POSITIONS in ../constants.js: Betaflight's default quad-X order, which the app does NOT verify against the aircraft's real mixer
// or motor resources). Nothing here reads or writes the flight controller.
//
// Frame of the model: x to the right of the aircraft, y up, z toward the REAR (the front is -z, as in three.js).
import { EXPECTED_POSITIONS } from '../constants.js';

export const MOTORS = Object.freeze(EXPECTED_POSITIONS.map((position, motor) => Object.freeze({
  motor, number: motor + 1, position,
  x: position.includes('right') ? 1 : -1,
  z: position.includes('front') ? -1 : 1,
})));

// ---- configured spin direction (seen from ABOVE the aircraft)
// Betaflight's default quad-X mixer (yaw_motors_reversed off, the "props in" layout): motor 1 rear right CW, 2 front right CCW, 3 rear left CCW,
// 4 front left CW. Source: the configurator's motor-order diagram for Quad X (resources/motor_order/quad_x.svg) and mixer_init.c (mixerQuadX).
// "Motor direction is reversed" (MSP_MIXER_CONFIG, second byte) turns all four around. Only the plain quad-X mixer (mode 3) is mapped: any other
// mixer, or a quad-X variant with another motor order, is reported as unknown instead of guessed.
export const MIXER_QUAD_X = 3;
export const DEFAULT_DIRECTIONS = Object.freeze(['CW', 'CCW', 'CCW', 'CW']);
const flip = (d) => (d === 'CW' ? 'CCW' : 'CW');
export const SPIN_SOURCE = Object.freeze({ configured: 'Configured direction', declared: 'User-declared', unknown: 'Unknown' });

// config: { mixerMode, yawMotorsReversed } as read from the FC (or null/undefined when it could not be read)
// declared: the user's fallback, 'default' | 'reversed' | null
export function resolveSpin(config, declared) {
  const read = !!config && Number.isInteger(config.mixerMode) && typeof config.yawMotorsReversed === 'boolean';
  if (read && config.mixerMode === MIXER_QUAD_X) {
    const directions = config.yawMotorsReversed ? DEFAULT_DIRECTIONS.map(flip) : [...DEFAULT_DIRECTIONS];
    return { source: 'configured', label: SPIN_SOURCE.configured, directions, reversed: config.yawMotorsReversed, note: 'Read from the flight controller’s mixer setting. It is not proof of how the ESCs and motors actually turn.' };
  }
  if (declared === 'default' || declared === 'reversed') {
    const directions = declared === 'reversed' ? DEFAULT_DIRECTIONS.map(flip) : [...DEFAULT_DIRECTIONS];
    return { source: 'declared', label: SPIN_SOURCE.declared, directions, reversed: declared === 'reversed', note: read ? 'The flight controller reports a mixer this preview cannot map, so this is your own declaration.' : 'The flight controller’s setting could not be read, so this is your own declaration.' };
  }
  return { source: 'unknown', label: SPIN_SOURCE.unknown, directions: [null, null, null, null], reversed: null, note: read ? 'The mixer reported is not the plain quad-X layout this preview can map.' : 'The flight controller’s motor direction setting could not be read.' };
}

// A motor facing down is the same motor seen from the other side: the sense of rotation seen from the prop (shaft) side is the opposite of the one
// seen from above the aircraft. The configured direction itself is a statement about the aircraft seen from above and does not change.
export function seenFromShaft(direction, mount) {
  if (direction !== 'CW' && direction !== 'CCW') return null;
  return mount === 'down' ? flip(direction) : direction;
}

// ---- visualization alignment of the FC board graphic (a drawing aid only; it never changes an FC setting and never changes how attitude is applied)
export const DEFAULT_FC = Object.freeze({ upsideDown: false, yaw: 0 }); // yaw: the board arrow's direction in 90 degree steps, clockwise from the front
export const ARROW_WORDS = Object.freeze(['the front', 'the right', 'the rear', 'the left']);
export const normalizeFc = (fc) => ({ upsideDown: !!(fc && fc.upsideDown), yaw: fc && [0, 90, 180, 270].includes(fc.yaw) ? fc.yaw : 0 });
export const describeFc = (fc) => { const f = normalizeFc(fc); return `${f.upsideDown ? 'Upside down (components down)' : 'Upright (components up)'}, arrow toward ${ARROW_WORDS[f.yaw / 90]}`; };

// What Betaflight's own board alignment says, compared with what the user declared for the drawing. Reported alignment is not proof of the physical
// mounting, and a difference can be a real configuration problem. The text keeps those two cases apart.
export function compareAlignment(fc, board) {
  const f = normalizeFc(fc);
  if (!board || ![board.rollDeg, board.pitchDeg, board.yawDeg].every(Number.isFinite)) {
    return { kind: 'unknown', text: 'The flight controller\u2019s board alignment could not be read. The drawing follows your declaration only.' };
  }
  const mod = (d) => ((d % 360) + 360) % 360;
  const boardZero = mod(board.rollDeg) === 0 && mod(board.pitchDeg) === 0 && mod(board.yawDeg) === 0;
  const declaredPlain = !f.upsideDown && f.yaw === 0;
  const report = `Betaflight board alignment: roll ${board.rollDeg}\u00b0, pitch ${board.pitchDeg}\u00b0, yaw ${board.yawDeg}\u00b0.`;
  // Only "zero or not" is compared: the sign and axis conventions of an alignment offset are not interpreted here, and an upside-down board is often
  // handled by the gyro (sensor) alignment instead, which this preview does not read.
  if (declaredPlain === boardZero) return { kind: 'consistent', text: report + ' Nothing here contradicts what you declared. It is not proof of the physical mounting: check the aircraft itself.' };
  return { kind: 'differs', text: report + (declaredPlain ? ' You declared a plain mounting, but an alignment is set.' : ' You declared a rotated or upside-down mounting, but no board alignment is set (an upside-down board may be handled by the gyro alignment, which is not read here).')
    + ' If the model follows the aircraft correctly when you tilt it, your choice only changes the drawing. If it does not (for example the nose goes down but the model tips up), the alignment in Betaflight needs inspecting in the Betaflight App. This page never changes it.' };
}

// A short, non-identifying signature of the configuration the saved choices were made against (no UID, no serial).
export function configSignature(cfg) {
  if (!cfg) return null;
  const b = cfg.boardAlignment;
  const parts = [cfg.mixerMode, cfg.yawMotorsReversed === null || cfg.yawMotorsReversed === undefined ? '?' : cfg.yawMotorsReversed ? 1 : 0, b ? `${b.rollDeg},${b.pitchDeg},${b.yawDeg}` : '?', cfg.motorProtocol || '?', cfg.motorCount ?? '?'];
  if (parts.every((p) => p === '?' || p === undefined || p === null)) return null;
  return parts.map((p) => (p === undefined || p === null ? '?' : String(p))).join('|');
}

export const MOUNTS = Object.freeze(['up', 'down']);
export const DEFAULT_MOUNTS = Object.freeze(['up', 'up', 'up', 'up']);
export const normalizeMounts = (m) => (Array.isArray(m) && m.length === 4 && m.every((x) => MOUNTS.includes(x)) ? [...m] : [...DEFAULT_MOUNTS]);

// ---- ONE direction mapping for everything that draws a rotation (the arrows in 3D and 2D, and the animated propellers)
// Convention: CW and CCW are seen from ABOVE the aircraft (its top-facing side), independent of the camera and of how a motor is mounted.
// In the scene (three.js frame: x right, y up, front -z) a positive rotation about +y turns counter-clockwise when seen from above, so:
//   turnOf('CCW') = +1 (positive rotation about +y)   turnOf('CW') = -1   unknown = 0 (never guessed)
// The arrow arc is parametrised as (cos a, sin a) in (x, z), where z points toward the viewer when seen from above: increasing a runs
// clockwise on that view, so the arc's parameter sign is -turn (CW -> +1).
export const turnOf = (direction) => (direction === 'CCW' ? 1 : direction === 'CW' ? -1 : 0);
export const arcSignOf = (direction) => -turnOf(direction);

// The spin arrow: ONE 270 degree open arc whose gap is centred on the aircraft's front (-z, the top of the 2D drawing). The CW arrow is the canonical
// path; the CCW arrow is its exact mirror image across the aircraft's front-rear axis (x -> -x), so the arrowheads sit on opposite sides of the gap and the
// two glyphs can never be mistaken for each other. Both renderers (3D tube and cone, 2D SVG) take their geometry from here and nowhere else.
export const ARROW_SWEEP = 1.5 * Math.PI;
export const ARROW_CW_START = -Math.PI / 4; // angle in the (x, z) plane; z points toward the viewer when seen from above, so increasing angle is clockwise
// -> { sign, a0, a1, start:[x,z], end:[x,z], tangent:[x,z] } with the unit tangent at the END (the way the arrowhead points), or null for an unknown direction
export function arrowPath(direction, r = 1) {
  const sign = arcSignOf(direction);
  if (sign === 0) return null;
  const cwEnd = ARROW_CW_START + ARROW_SWEEP;
  const a0 = sign > 0 ? ARROW_CW_START : Math.PI - ARROW_CW_START; // the mirror: angle -> PI - angle
  const a1 = sign > 0 ? cwEnd : Math.PI - cwEnd;
  const pt = (a) => [r * Math.cos(a), r * Math.sin(a)];
  return { sign, a0, a1, start: pt(a0), end: pt(a1), tangent: [-Math.sin(a1) * sign, Math.cos(a1) * sign] };
}

// The arrow's points as [x, z] pairs along arrowPath, from its start to its head.
export function arcPoints(direction, r, n = 36) {
  const path = arrowPath(direction, r);
  if (!path) return [];
  const pts = [];
  for (let i = 0; i <= n; i++) { const a = path.a0 + (i / n) * (path.a1 - path.a0); pts.push([r * Math.cos(a), r * Math.sin(a)]); }
  return pts;
}

// Visual propeller speed. It is a picture of "turning, faster or slower", not the real speed: the real one (10 000+ RPM) is far above what a
// display can show without aliasing. 0 for zero, missing or stale RPM; otherwise between 0.25 and 1.5 turns per second (at most 9 degrees per
// frame at 60 Hz, well below the 60 degree symmetry of a three-spoke marker, so it never appears to run backwards).
export const VISUAL_RPS = Object.freeze({ min: 0.25, max: 1.5, rpmPerRps: 6000, maxStepMs: 50 });
export function visualRps(rpm) {
  if (!Number.isFinite(rpm) || rpm <= 0) return 0;
  return Math.min(VISUAL_RPS.max, Math.max(VISUAL_RPS.min, rpm / VISUAL_RPS.rpmPerRps));
}
// radians to add to the propeller's rotation about +y after dtMs: signed by the direction, zero when the direction is unknown or the motor is not turning
export const spinDelta = (direction, rpm, dtMs) => turnOf(direction) * visualRps(rpm) * 2 * Math.PI * Math.min(Math.max(0, dtMs), VISUAL_RPS.maxStepMs) / 1000;
