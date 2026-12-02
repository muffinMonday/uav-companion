// Aircraft preview: the orbit camera. PURE math, independent of the aircraft's attitude (the camera never moves because the aircraft tilts).
// azimuth: degrees around the vertical axis, 0 = looking at the aircraft from behind (the front points away from the viewer).
// polar: degrees from straight up (0 = looking down on the top, 90 = side view, 180 = looking up at the underside).
// distance: scene units from the centre.
export const CAMERA_DEFAULT = Object.freeze({ azimuth: 0, polar: 58, distance: 7.2 });
export const CAMERA_LIMITS = Object.freeze({ polarMin: 6, polarMax: 174, distMin: 3.6, distMax: 14 });
export const METRIC_CAMERA_DEFAULT = Object.freeze({ azimuth: 0, polar: 66, distance: 1.8 });
export const METRIC_CAMERA_LIMITS = Object.freeze({ polarMin: 6, polarMax: 174, distMin: 0.4, distMax: 12 });

export const wrapAz = (a) => { let r = ((a % 360) + 360) % 360; if (r > 180) r -= 360; return r; };
export function clampCamera(c, limits = CAMERA_LIMITS, def = CAMERA_DEFAULT) {
  const d = def;
  const lim = limits;
  const f = (v, dv) => (Number.isFinite(v) ? v : dv);
  return {
    azimuth: wrapAz(f(c && c.azimuth, d.azimuth)),
    polar: Math.min(lim.polarMax, Math.max(lim.polarMin, f(c && c.polar, d.polar))),
    distance: Math.min(lim.distMax, Math.max(lim.distMin, f(c && c.distance, d.distance))),
  };
}
// a drag of (dx, dy) pixels: dragging right turns the aircraft toward the viewer's right, dragging down looks more from above
export const orbit = (c, dx, dy, degPerPx = 0.45, limits = CAMERA_LIMITS, def = CAMERA_DEFAULT) => clampCamera({ ...c, azimuth: c.azimuth - dx * degPerPx, polar: c.polar - dy * degPerPx }, limits, def);
// factor > 1 moves the camera away, < 1 closer
export const zoom = (c, factor, limits = CAMERA_LIMITS, def = CAMERA_DEFAULT) => clampCamera({ ...c, distance: c.distance * factor }, limits, def);
export const wheelFactor = (deltaY) => Math.exp(Math.max(-300, Math.min(300, deltaY)) * 0.0015);
export const pinchFactor = (prevDist, nextDist) => (prevDist > 0 && nextDist > 0 ? prevDist / nextDist : 1);
export function position(c) {
  const p = (c.polar * Math.PI) / 180, a = (c.azimuth * Math.PI) / 180;
  return [c.distance * Math.sin(p) * Math.sin(a), c.distance * Math.cos(p), c.distance * Math.sin(p) * Math.cos(a)];
}
export const KEY_STEP = 6;
export function keyAction(c, key, limits = CAMERA_LIMITS, def = CAMERA_DEFAULT) {
  switch (key) {
    case 'ArrowLeft': return orbit(c, -KEY_STEP / 0.45, 0, 0.45, limits, def);
    case 'ArrowRight': return orbit(c, KEY_STEP / 0.45, 0, 0.45, limits, def);
    case 'ArrowUp': return orbit(c, 0, -KEY_STEP / 0.45, 0.45, limits, def);
    case 'ArrowDown': return orbit(c, 0, KEY_STEP / 0.45, 0.45, limits, def);
    case '+': case '=': return zoom(c, 0.9, limits, def);
    case '-': case '_': return zoom(c, 1 / 0.9, limits, def);
    case 'Home': case '0': return { ...def };
    default: return null;
  }
}
