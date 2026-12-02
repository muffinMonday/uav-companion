// Aircraft preview: the orbit camera. PURE math, independent of the aircraft's attitude (the camera never moves because the aircraft tilts).
// azimuth: degrees around the vertical axis, 0 = looking at the aircraft from behind (the front points away from the viewer).
// polar: degrees from straight up (0 = looking down on the top, 90 = side view, 180 = looking up at the underside).
// distance: scene units from the centre.
export const CAMERA_DEFAULT = Object.freeze({ azimuth: 0, polar: 58, distance: 7.2 });
export const CAMERA_LIMITS = Object.freeze({ polarMin: 6, polarMax: 174, distMin: 3.6, distMax: 14 });

export const wrapAz = (a) => { let r = ((a % 360) + 360) % 360; if (r > 180) r -= 360; return r; };
export function clampCamera(c) {
  const d = CAMERA_DEFAULT;
  const f = (v, dv) => (Number.isFinite(v) ? v : dv);
  return {
    azimuth: wrapAz(f(c && c.azimuth, d.azimuth)),
    polar: Math.min(CAMERA_LIMITS.polarMax, Math.max(CAMERA_LIMITS.polarMin, f(c && c.polar, d.polar))),
    distance: Math.min(CAMERA_LIMITS.distMax, Math.max(CAMERA_LIMITS.distMin, f(c && c.distance, d.distance))),
  };
}
// a drag of (dx, dy) pixels: dragging right turns the aircraft toward the viewer's right, dragging down looks more from above
export const orbit = (c, dx, dy, degPerPx = 0.45) => clampCamera({ ...c, azimuth: c.azimuth - dx * degPerPx, polar: c.polar - dy * degPerPx });
// factor > 1 moves the camera away, < 1 closer
export const zoom = (c, factor) => clampCamera({ ...c, distance: c.distance * factor });
export const wheelFactor = (deltaY) => Math.exp(Math.max(-300, Math.min(300, deltaY)) * 0.0015);
export const pinchFactor = (prevDist, nextDist) => (prevDist > 0 && nextDist > 0 ? prevDist / nextDist : 1);
export function position(c) {
  const p = (c.polar * Math.PI) / 180, a = (c.azimuth * Math.PI) / 180;
  return [c.distance * Math.sin(p) * Math.sin(a), c.distance * Math.cos(p), c.distance * Math.sin(p) * Math.cos(a)];
}
export const KEY_STEP = 6;
export function keyAction(c, key) {
  switch (key) {
    case 'ArrowLeft': return orbit(c, -KEY_STEP / 0.45, 0);
    case 'ArrowRight': return orbit(c, KEY_STEP / 0.45, 0);
    case 'ArrowUp': return orbit(c, 0, -KEY_STEP / 0.45);
    case 'ArrowDown': return orbit(c, 0, KEY_STEP / 0.45);
    case '+': case '=': return zoom(c, 0.9);
    case '-': case '_': return zoom(c, 1 / 0.9);
    case 'Home': case '0': return { ...CAMERA_DEFAULT };
    default: return null;
  }
}
