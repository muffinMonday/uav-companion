// Aircraft preview: attitude interpretation. PURE (no DOM, no I/O). Everything here is about turning the three numbers of MSP_ATTITUDE into an
// orientation of the 3D model, and about saying honestly how fresh and how trustworthy those numbers are.
//
// Betaflight convention (imu.c in 4.5.0, 4.5.5 and 2025.12.5; the configurator's model view applies the same signs):
//   roll    tenths of a degree, positive = RIGHT side down
//   pitch   tenths of a degree, positive = NOSE DOWN
//   heading degrees 0..359, grows CLOCKWISE seen from above (yaw = -atan2(...), wrapped to 0..3599 tenths)
// The viewer's frame is the three.js one: x to the right of the aircraft, y up, the aircraft's front toward -z.
// Rotation order is yaw (about y), then pitch (about x), then roll (about z), i.e. three.js Euler order 'YXZ':
//   y = -heading, x = -pitch, z = -roll   (radians)
// MSP attitude already includes Betaflight's board alignment and sensor orientation, so NO second alignment is applied here.
export const ROLL_LIMIT_DECI = 1800;
export const PITCH_LIMIT_DECI = 900;
export const FRESH_MS = 1000; // an attitude reading older than this is not shown as live

const RAD = Math.PI / 180;

// raw: the decoder output { rollDeci, pitchDeci, headingDeg }. Anything out of range is rejected, never clamped into a believable value.
export function interpretAttitude(raw) {
  if (!raw || !Number.isInteger(raw.rollDeci) || !Number.isInteger(raw.pitchDeci) || !Number.isInteger(raw.headingDeg)) return null;
  if (Math.abs(raw.rollDeci) > ROLL_LIMIT_DECI || Math.abs(raw.pitchDeci) > PITCH_LIMIT_DECI || raw.headingDeg < 0 || raw.headingDeg > 359) return null;
  return { rollDeg: raw.rollDeci / 10, pitchDeg: raw.pitchDeci / 10, headingDeg: raw.headingDeg };
}

// ---- small quaternion helpers [x, y, z, w] (kept here so the transformation is testable without three.js)
const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const axisQ = (axis, rad) => { const s = Math.sin(rad / 2); return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(rad / 2)]; };

// The three Euler angles of the model, in radians, for three.js order 'YXZ'. yawZeroDeg is the heading taken as "straight ahead" (relative yaw).
export function eulerFor(att, yawZeroDeg = 0) {
  return { x: -att.pitchDeg * RAD, y: -wrap180(att.headingDeg - yawZeroDeg) * RAD, z: -att.rollDeg * RAD, order: 'YXZ' };
}

export function quaternionFor(att, yawZeroDeg = 0) {
  const e = eulerFor(att, yawZeroDeg);
  return qmul(qmul(axisQ([0, 1, 0], e.y), axisQ([1, 0, 0], e.x)), axisQ([0, 0, 1], e.z)); // R = Ry * Rx * Rz
}

export function rotate(q, v) { // v rotated by the unit quaternion q
  const [x, y, z, w] = q; const [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}

export const wrap180 = (d) => { let r = ((d % 360) + 360) % 360; if (r > 180) r -= 360; return r; };

// One smoothing step toward the target. Ordinary jitter is eased (time constant tauMs); a change of snapDeg or more on an axis is applied at
// once, so a real tilt is never hidden behind a lag. Heading takes the short way round.
export function smoothAttitude(prev, target, dtMs, { tauMs = 55, snapDeg = 20 } = {}) { // 55 ms: about one reading interval at 18 Hz, so the model neither lags a reading nor steps visibly
  if (!prev || !target) return target || null;
  const a = 1 - Math.exp(-Math.max(0, dtMs) / tauMs);
  const ease = (from, to, delta) => (Math.abs(delta) >= snapDeg ? to : from + delta * a);
  const out = {
    rollDeg: ease(prev.rollDeg, target.rollDeg, target.rollDeg - prev.rollDeg),
    pitchDeg: ease(prev.pitchDeg, target.pitchDeg, target.pitchDeg - prev.pitchDeg),
  };
  const dh = wrap180(target.headingDeg - prev.headingDeg);
  out.headingDeg = Math.abs(dh) >= snapDeg ? target.headingDeg : ((prev.headingDeg + dh * a) % 360 + 360) % 360;
  return out;
}

export const converged = (a, b, eps = 0.15) => !!a && !!b && Math.abs(a.rollDeg - b.rollDeg) < eps && Math.abs(a.pitchDeg - b.pitchDeg) < eps && Math.abs(wrap180(a.headingDeg - b.headingDeg)) < eps;

// What the heading means. The sensors bit (STATUS_EX) says only that a magnetometer is REPORTED; neither case is an absolute, verified heading,
// and the model always shows yaw relative to the heading at the first reading (or the last "Zero yaw").
export function headingKind(sensors) {
  if (!Number.isInteger(sensors)) return { kind: 'unverified', label: 'Relative yaw (no sensor information)' };
  return (sensors & 4) ? { kind: 'mag-reported', label: 'Heading (magnetometer reported, not verified)' } : { kind: 'relative', label: 'Relative yaw (no magnetometer reported)' };
}

// Attitude is computed from the accelerometer (and gyro); without a reported accelerometer it is not live information. STATUS_EX sensors bit 0 = ACC.
// Reported presence only: an unknown value (status not read yet) is not treated as missing.
export const accelerometerMissing = (sensors) => Number.isInteger(sensors) && (sensors & 1) === 0;

// How the preview should talk about the attitude right now.
//   attitude: the last valid reading or null; ageMs: its age or null; connected: transport available; poll: the controller's polling state;
//   sensors: the STATUS_EX sensors mask or null
export function describeAttitude({ attitude, ageMs, connected, poll, sensors }) {
  const state = poll && poll.state;
  if (connected && accelerometerMissing(sensors)) return { status: 'unsupported', live: false, noAccelerometer: true, label: 'No accelerometer is reported by the flight controller, so the attitude is not live and the model is not driven.' };
  if (state === 'unsupported') return { status: 'unsupported', live: false, label: 'Live attitude is not available from this flight controller.' };
  if (!attitude) {
    if (state === 'paused') return { status: 'paused', live: false, label: 'Live attitude is paused (see the reason below). No reading yet.' };
    if (state === 'unavailable') return { status: 'unavailable', live: false, label: 'Live attitude could not be read.' };
    return { status: 'waiting', live: false, label: connected ? 'Waiting for the first attitude reading…' : 'Not connected: no attitude.' };
  }
  const age = Number.isFinite(ageMs) ? ageMs : Infinity;
  if (!connected) return { status: 'lost', live: false, label: 'Connection lost: the model is frozen at the last reading, not live.' };
  if (state === 'paused') return { status: 'paused', live: false, label: 'Paused while motors may run: the model shows the last reading, not live.' };
  if (age > FRESH_MS) return { status: 'stale', live: false, label: `No fresh attitude for ${age === Infinity ? 'a while' : (age / 1000).toFixed(1) + ' s'}: the model shows the last reading, not live.` };
  return { status: 'live', live: true, label: 'Live from the flight controller.' };
}

// ---- quaternion smoothing for the renderer (display only: never changes what was measured, never extrapolates beyond the latest reading).
// The displayed orientation moves toward the latest reading along the SHORTEST rotation (slerp), so compound roll + pitch + yaw motion stays on one path
// instead of three independent axis easings. The step fraction is 1 - exp(-dt / tau), always < 1, so it cannot overshoot. A large angular error shortens
// tau (it catches up faster) instead of being cut off by a snap; only an implausible jump (SNAP_DEG, e.g. after "Zero yaw") is applied at once.
export const SMOOTH_TAU_MS = 55, SMOOTH_FAST_DEG = 45, SNAP_DEG = 170;
export const qdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
export const qangleDeg = (a, b) => (2 * Math.acos(Math.min(1, Math.abs(qdot(a, b)))) * 180) / Math.PI;
export function qslerp(a, b, t) {
  let d = qdot(a, b); let bb = b;
  if (d < 0) { d = -d; bb = [-b[0], -b[1], -b[2], -b[3]]; }
  let ka, kb;
  if (d > 0.9995) { ka = 1 - t; kb = t; } else { const th = Math.acos(d), sn = Math.sin(th); ka = Math.sin((1 - t) * th) / sn; kb = Math.sin(t * th) / sn; }
  const out = [ka * a[0] + kb * bb[0], ka * a[1] + kb * bb[1], ka * a[2] + kb * bb[2], ka * a[3] + kb * bb[3]];
  const n = Math.hypot(out[0], out[1], out[2], out[3]) || 1;
  return [out[0] / n, out[1] / n, out[2] / n, out[3] / n];
}
// returns { q, snapped, done }: done = within eps degrees of the target (no further frames are needed)
export function smoothQuat(prev, target, dtMs, { tauMs = SMOOTH_TAU_MS, snapDeg = SNAP_DEG, fastDeg = SMOOTH_FAST_DEG, epsDeg = 0.15 } = {}) {
  if (!target) return { q: prev || null, snapped: false, done: true };
  if (!prev) return { q: target, snapped: true, done: true };
  const ang = qangleDeg(prev, target);
  if (ang >= snapDeg) return { q: target, snapped: true, done: true };
  if (ang < epsDeg) return { q: target, snapped: false, done: true };
  const tau = tauMs / (1 + ang / fastDeg);
  const a = 1 - Math.exp(-Math.max(0, dtMs) / tau);
  const q = qslerp(prev, target, a);
  return qangleDeg(q, target) < epsDeg ? { q: target, snapped: false, done: true } : { q, snapped: false, done: false };
}
