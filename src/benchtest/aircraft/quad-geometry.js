// Aircraft preview: the procedural 5-inch freestyle quad (squashed-X carbon frame, stylistically in the manner of a TITAN X5-class aircraft; not a branded replica).
// PURE data: part descriptors in scene units (the frame of viewer3d.js: x right, y up, front -z). The renderer builds each descriptor ONCE, with shared geometry and
// material registries, and disposes them with the viewer; nothing here changes with attitude or telemetry. The tests count triangles from these descriptors, so
// the Android budget is checked without WebGL.
//   kind 'box' args [w, h, d] | 'cyl' args [radiusTop, radiusBottom, height, radialSegments] | 'cone' args [radius, height, radialSegments]
//   mat: a key of MATERIALS. pos/rot: [x, y, z] (rot is Euler 'XYZ' radians).
import { ARM_XZ } from './model-constants.js';

// fixed neutral "carbon" tones read on both themes; roles with a token follow the app palette (recoloured in place on a theme change)
export const MATERIALS = Object.freeze({
  carbonTop: { hex: 0x59616c }, carbonBottom: { hex: 0x2a2f36 }, carbonArm: { hex: 0x3f464f }, stack: { hex: 0x1d2127 }, battery: { hex: 0x232830 }, strap: { hex: 0xc9ced6 },
  metal: { hex: 0xaab2bd }, motorBell: { hex: 0x2f353d }, lens: { hex: 0x0b1118 }, camera: { hex: 0x1d2127 }, antenna: { hex: 0xe8eaed },
  accent: { token: 'accent' }, front: { token: 'accent' }, rear: { token: 'unk' }, prop: { token: 'fg' }, propTip: { token: 'accent' },
});

const R = (n) => Math.round(n * 1000) / 1000;
// squashed X: the arms start at the corners of the narrow, long centre body and run out to the motors, so the front pair and the rear pair are not at 45 degrees
const BODY_X = 0.42, BODY_Z = 0.62;
function arm(sx, sz) {
  const x0 = sx * BODY_X, z0 = sz * BODY_Z, x1 = sx * ARM_XZ, z1 = sz * ARM_XZ;
  const dx = x1 - x0, dz = z1 - z0, len = Math.hypot(dx, dz);
  return { id: `arm-${sx > 0 ? 'r' : 'l'}${sz < 0 ? 'f' : 'r'}`, kind: 'box', args: [R(len), 0.1, 0.3], pos: [R((x0 + x1) / 2), 0.03, R((z0 + z1) / 2)], rot: [0, R(-Math.atan2(dz, dx)), 0], mat: 'carbonArm' };
}

export const FRAME_PARTS = Object.freeze([
  { id: 'bottom-plate', kind: 'box', args: [1.1, 0.07, 2.0], pos: [0, -0.02, 0], rot: [0, 0, 0], mat: 'carbonBottom' },
  { id: 'top-plate', kind: 'box', args: [0.96, 0.05, 1.7], pos: [0, 0.6, 0.05], rot: [0, 0, 0], mat: 'carbonTop' },
  arm(1, -1), arm(-1, -1), arm(1, 1), arm(-1, 1),
  ...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sz], i) => ({ id: `standoff-${i}`, kind: 'cyl', args: [0.05, 0.05, 0.56, 6], pos: [sx * 0.4, 0.29, sz * 0.7], rot: [0, 0, 0], mat: 'metal' })),
  { id: 'esc-board', kind: 'box', args: [0.78, 0.06, 0.78], pos: [0, 0.16, 0.08], rot: [0, 0, 0], mat: 'stack' },
  // the flight controller board (textured TOP / BOTTOM faces and its orientation arrow) is added by the renderer at fcPosition
  { id: 'battery', kind: 'box', args: [0.86, 0.3, 1.5], pos: [0, -0.24, 0.1], rot: [0, 0, 0], mat: 'battery' },
  { id: 'battery-strap', kind: 'box', args: [0.92, 0.34, 0.12], pos: [0, -0.24, 0.1], rot: [0, 0, 0], mat: 'strap' },
  // front: the FPV camera with its lens, flanked by two protective side plates, and an accent bar that marks the nose
  { id: 'camera', kind: 'box', args: [0.34, 0.34, 0.3], pos: [0, 0.26, -1.0], rot: [0, 0, 0], mat: 'camera' },
  { id: 'lens', kind: 'cyl', args: [0.11, 0.11, 0.08, 10], pos: [0, 0.26, -1.18], rot: [Math.PI / 2, 0, 0], mat: 'lens' },
  { id: 'camera-plate-l', kind: 'box', args: [0.045, 0.44, 0.42], pos: [-0.24, 0.26, -0.98], rot: [0, 0, 0], mat: 'carbonTop' },
  { id: 'camera-plate-r', kind: 'box', args: [0.045, 0.44, 0.42], pos: [0.24, 0.26, -0.98], rot: [0, 0, 0], mat: 'carbonTop' },
  { id: 'nose-bar', kind: 'box', args: [0.7, 0.06, 0.07], pos: [0, 0.02, -1.04], rot: [0, 0, 0], mat: 'front' },
  // rear: the antenna mount on top of the tail and a short antenna (so the back differs from the front)
  { id: 'antenna-mount', kind: 'box', args: [0.2, 0.14, 0.16], pos: [0, 0.7, 0.86], rot: [0, 0, 0], mat: 'rear' },
  { id: 'antenna', kind: 'cyl', args: [0.025, 0.025, 0.7, 5], pos: [0, 1.0, 0.98], rot: [0.5, 0, 0], mat: 'antenna' },
]);
export const FC_PART = Object.freeze({ size: [0.78, 0.06, 0.78], position: [0, 0.38, 0.08] }); // the flight controller board between the ESC board and the top plate

// ---- one motor: the same hardware four times. y offsets are for a motor whose shaft faces UP; a motor mounted facing down mirrors them (renderer: sign s).
export const MOTOR_HARDWARE = Object.freeze({
  stator: { kind: 'cyl', args: [0.17, 0.17, 0.12, 10], y: 0.12, mat: 'metal' },
  bell: { kind: 'cyl', args: [0.22, 0.22, 0.2, 14], y: 0.28, mat: 'motorBell' },
  shaft: { kind: 'cyl', args: [0.05, 0.05, 0.16, 6], y: 0.46, mat: 'metal' },
  hub: { kind: 'cyl', args: [0.08, 0.08, 0.05, 8], y: 0.54, mat: 'prop' },
});
// three-blade propeller: each blade is a thin tapered slab; blades are 120 degrees apart (propeller turns in the direction of model.js turnOf)
export const PROP = Object.freeze({ blades: 3, radius: 0.95, y: 0.54, blade: { kind: 'box', args: [0.78, 0.014, 0.17], offset: 0.5, mat: 'prop' }, tip: { kind: 'box', args: [0.1, 0.016, 0.17], offset: 0.89, mat: 'propTip' } });
// spin arrow and rings drawn around each motor (decor; rebuilt only when a motor's status/direction changes, never per telemetry tick)
export const DECOR = Object.freeze({ arrowR: 1.08, arrowY: 0.95, arrowTube: [24, 5], ring: [6, 28], propR: PROP.radius });

const trisOf = (kind, args) => (kind === 'box' ? 12 : kind === 'cyl' ? args[3] * 4 : kind === 'cone' ? args[2] * 2 : 0);
export function frameTriangles() { return FRAME_PARTS.reduce((n, p) => n + trisOf(p.kind, p.args), 0) + 12; } // + the flight controller board
export function motorTriangles() {
  const h = Object.values(MOTOR_HARDWARE).reduce((n, p) => n + trisOf(p.kind, p.args), 0);
  const prop = PROP.blades * (trisOf(PROP.blade.kind, PROP.blade.args) + trisOf(PROP.tip.kind, PROP.tip.args));
  return h + prop;
}
export const torusTriangles = ([tube, radial]) => tube * radial * 2;
export function decorTriangles({ withDirection = true, doubleRing = false } = {}) {
  const [seg, rad] = DECOR.arrowTube;
  return torusTriangles(DECOR.ring) * (doubleRing ? 2 : 1) + (withDirection ? seg * rad * 2 + 20 : torusTriangles(DECOR.ring));
}
// the budget the renderer is held to (static scene + four motors with typical decor); an Android phone GPU is comfortable at an order of magnitude more
export const TRIANGLE_BUDGET = Object.freeze({ frame: 900, perMotorHardware: 400, total: 6000 });
export const totalTriangles = (worstDecor = false) => frameTriangles() + 4 * (motorTriangles() + decorTriangles({ doubleRing: worstDecor }) + 12); // + the hit volume is invisible and not drawn
