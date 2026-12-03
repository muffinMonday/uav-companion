// Aircraft visualization preferences: the local store for the choices a person makes about how the 3D aircraft preview is DRAWN (how the
// flight-controller board is mounted in the drawing, whether each motor faces up or down, or a declared motor-direction fallback).
// They are user-declared drawing choices only. They are not flight-controller settings, never change one, never decide a readiness or safety
// check, and are never sent anywhere: not part of trip export, sharing or sync, and not the durable safety recovery marker (a different key
// owned by a different module).
//
// Key (shape change = version bump + docs/DATABASE.md note):
//   uavzones.aircraftviz.v1   { v: 1, aircraft: { [id]: { fc, mounts, spin, battery, diagonalMm, configSig, savedAt } } }
// `battery` ({ maxCellV: 3.7..4.5, cells: 1..8 or null for automatic }) and `diagonalMm` (50..2500 mm motor-to-motor diagonal, or null for the
// labelled assumed default of 225 mm) were added without a version bump: both are optional, every reader falls back to defaults, and an older build
// simply drops them. They only scale/label the drawing; neither is a flight-controller setting.
// `id` is the shortened, privacy-safe flight-controller fingerprint (12 hex digits of a hash; the raw UID is never stored). Without an id
// nothing is saved. This module knows nothing about the flight controller itself, so the main app (Privacy panel) can depend on it.
export const PREFS_KEY = 'uavzones.aircraftviz.v1';
export const STORE_VERSION = 1;
export const LIMITS = Object.freeze({ maxAircraft: 12, maxBytes: 24000 });
export const DEFAULT_DIAGONAL_MM = 225; // explicitly labelled assumed default (5-inch class) when the user has not entered a size
export const DIAGONAL_LIMITS = Object.freeze({ min: 50, max: 2500 });
const ID_RE = /^[0-9a-f]{12}$/;

function pick(storage) {
  if (storage) return storage;
  try { return globalThis.localStorage || null; } catch { return null; } // even reading the property can throw when site data is blocked
}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// maximum per-cell voltage (4.20 LiPo, 4.35 LiHV or a custom value) and the cell count the user chose (null: automatic)
function sanitizeBattery(b) {
  const o = isObj(b) ? b : {};
  const mv = Number(o.maxCellV), cells = Number(o.cells);
  return { maxCellV: Number.isFinite(mv) && mv >= 3.7 && mv <= 4.5 ? Math.round(mv * 100) / 100 : 4.2, cells: Number.isInteger(cells) && cells >= 1 && cells <= 8 ? cells : null };
}

export function sanitizeDiagonalMm(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= DIAGONAL_LIMITS.min && n <= DIAGONAL_LIMITS.max ? Math.round(n) : null;
}

// Stored data is untrusted: every field is checked and anything unexpected falls back to the default.
export function sanitize(p) {
  if (!isObj(p)) return null;
  const fc = isObj(p.fc) ? p.fc : {};
  return {
    fc: { upsideDown: fc.upsideDown === true, yaw: [0, 90, 180, 270].includes(fc.yaw) ? fc.yaw : 0 },
    mounts: Array.isArray(p.mounts) && p.mounts.length === 4 && p.mounts.every((m) => m === 'up' || m === 'down') ? [...p.mounts] : ['up', 'up', 'up', 'up'],
    spin: p.spin === 'default' || p.spin === 'reversed' ? p.spin : null,
    battery: sanitizeBattery(p.battery),
    diagonalMm: sanitizeDiagonalMm(p.diagonalMm),
    configSig: typeof p.configSig === 'string' && p.configSig.length <= 80 ? p.configSig : null,
    savedAt: typeof p.savedAt === 'string' && p.savedAt.length <= 40 ? p.savedAt : null,
  };
}

export const defaultPrefs = () => sanitize({});

function readStore(st) {
  let text;
  try { text = st.getItem(PREFS_KEY); } catch { return { ok: false, reason: 'unavailable' }; }
  if (text === null) return { ok: true, value: { v: STORE_VERSION, aircraft: {} }, bytes: 0 };
  try {
    const v = JSON.parse(text);
    if (!isObj(v) || v.v !== STORE_VERSION || !isObj(v.aircraft)) return { ok: false, reason: 'unreadable', bytes: text.length };
    return { ok: true, value: v, bytes: text.length };
  } catch { return { ok: false, reason: 'unreadable', bytes: text.length }; }
}

// -> { available, corrupt, prefs } ; prefs is null when nothing is saved for this aircraft
export function loadPrefs(id, storage) {
  const st = pick(storage);
  if (!st) return { available: false, corrupt: false, prefs: null };
  if (typeof id !== 'string' || !ID_RE.test(id)) return { available: true, corrupt: false, prefs: null };
  const r = readStore(st);
  if (!r.ok) return { available: r.reason !== 'unavailable', corrupt: r.reason === 'unreadable', prefs: null };
  return { available: true, corrupt: false, prefs: sanitize(r.value.aircraft[id]) };
}

// Writes and reads back. Returns { ok, reason }. Never throws. A corrupt store is replaced by a fresh one holding only this aircraft.
export function savePrefs(id, prefs, storage, now = () => new Date().toISOString()) {
  const st = pick(storage);
  if (!st) return { ok: false, reason: 'unavailable' };
  if (typeof id !== 'string' || !ID_RE.test(id)) return { ok: false, reason: 'no-aircraft-id' };
  const clean = sanitize(prefs);
  if (!clean) return { ok: false, reason: 'invalid' };
  const r = readStore(st);
  if (!r.ok && r.reason === 'unavailable') return { ok: false, reason: 'unavailable' };
  const cur = r.ok ? r.value.aircraft : {};
  const all = {};
  for (const [k, v] of Object.entries(cur)) { const s = ID_RE.test(k) ? sanitize(v) : null; if (s && k !== id) all[k] = s; }
  all[id] = { ...clean, savedAt: now() };
  const ids = Object.keys(all).sort((a, b) => String(all[a].savedAt).localeCompare(String(all[b].savedAt)));
  while (ids.length > LIMITS.maxAircraft) delete all[ids.shift()];
  const text = JSON.stringify({ v: STORE_VERSION, aircraft: all });
  if (text.length > LIMITS.maxBytes) return { ok: false, reason: 'too-large' };
  try { st.setItem(PREFS_KEY, text); return st.getItem(PREFS_KEY) === text ? { ok: true } : { ok: false, reason: 'verify-failed' }; } catch { return { ok: false, reason: 'storage-failed' }; }
}

export function clearPrefs(id, storage) {
  const st = pick(storage);
  if (!st) return false;
  const r = readStore(st);
  if (!r.ok) return false;
  const all = { ...r.value.aircraft }; delete all[id];
  try { st.setItem(PREFS_KEY, JSON.stringify({ v: STORE_VERSION, aircraft: all })); return true; } catch { return false; }
}

// Privacy panel: delete everything this module stored.
export function deleteAll(storage) {
  const st = pick(storage);
  if (!st) return false;
  try { st.removeItem(PREFS_KEY); return st.getItem(PREFS_KEY) === null; } catch { return false; }
}

export function approxSize(storage) {
  const st = pick(storage);
  if (!st) return { available: false, aircraft: 0, bytes: 0 };
  const r = readStore(st);
  if (!r.ok) return { available: r.reason !== 'unavailable', aircraft: 0, bytes: r.bytes || 0 };
  return { available: true, aircraft: Object.keys(r.value.aircraft).length, bytes: r.bytes };
}
