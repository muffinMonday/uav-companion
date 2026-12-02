// Aircraft diagnostics Phase 2: read-only firmware compatibility gate and sensor presence parsing.
//
// Read-only Flight Sensor diagnostics use only payload layouts verified in Betaflight tagged source
// (4.5.0 to 4.5.5 with MSP API 1.46, and 2025.12.5 with MSP API 1.47; see AIRCRAFT_DIAGNOSTICS_PHASE0_RESEARCH.md).
// This table is completely separate from powered motor-test authorization: supporting read-only sensor reads
// never authorizes nonzero motor output.
//
// Fail-closed rule: any other firmware variant, version or MSP API pair is marked "unverified" so the UI
// never decodes or presents unverified payload layouts as valid measurements.
export const SENSOR_VERIFIED_PAIRS = Object.freeze([
  ...['4.5.0', '4.5.1', '4.5.2', '4.5.3', '4.5.4', '4.5.5'].map((fw) => Object.freeze({ variant: 'BTFL', firmware: fw, api: '1.46' })),
  Object.freeze({ variant: 'BTFL', firmware: '2025.12.5', api: '1.47' }),
]);

export const SENSOR_BITS = Object.freeze({
  ACC: 1 << 0,
  BARO: 1 << 1,
  MAG: 1 << 2,
  GPS: 1 << 3,
  RANGEFINDER: 1 << 4,
  GYRO: 1 << 5,
  OPTICALFLOW: 1 << 6, // Betaflight 2025.12.5 (API 1.47+)
});

const clip = (v, n = 32) => (typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, '').trim().slice(0, n) : '');

export function extractIdentityFields(identity) {
  if (!identity) return { variant: null, firmware: null, api: null, apiMinor: null };
  const variant = identity.variant ? clip(identity.variant.variant, 4) || null : null;
  const firmware = identity.version ? (clip(identity.version.versionString) || clip(identity.version.text) || null) : null;
  const apiOk = identity.api && Number.isInteger(identity.api.major) && Number.isInteger(identity.api.minor);
  const api = apiOk ? `${identity.api.major}.${identity.api.minor}` : null;
  const apiMinor = apiOk ? identity.api.minor : null;
  return { variant, firmware, api, apiMinor };
}

// Evaluates whether read-only Flight Sensor MSP layouts (102, 106, 107, 108, 109, 150) are source-verified for this FC.
export function evaluateSensorCompatibility(identity) {
  const { variant, firmware, api, apiMinor } = extractIdentityFields(identity);
  if (!variant || !firmware || !api) {
    return Object.freeze({
      verified: false,
      status: 'unknown',
      variant, firmware, api, apiMinor,
      label: 'Firmware identity incomplete',
      reason: 'Could not read the flight controller variant, version and MSP API version. Flight Sensor checks require a verified Betaflight firmware and API pair.',
    });
  }
  const hit = SENSOR_VERIFIED_PAIRS.find((p) => p.variant === variant && p.firmware === firmware && p.api === api);
  if (hit) {
    return Object.freeze({
      verified: true,
      status: 'verified',
      variant, firmware, api, apiMinor,
      label: `Source-verified read-only layouts (Betaflight ${firmware}, MSP API ${api})`,
      reason: '',
    });
  }
  return Object.freeze({
    verified: false,
    status: 'unverified',
    variant, firmware, api, apiMinor,
    label: `Unverified firmware (${variant} ${firmware}, MSP API ${api})`,
    reason: `Flight Sensor MSP layouts are source-verified only for Betaflight 4.5.0–4.5.5 (API 1.46) and 2025.12.5 (API 1.47). This controller reports ${variant} ${firmware} (API ${api}), so sensor decoding is disabled to avoid misinterpreting unverified payloads.`,
  });
}

// Decodes MSP_STATUS_EX sensors bitmask independently of any fused estimate.
// Returns boolean per sensor when mask is a valid integer, or null when unread/unknown.
export function parseSensorsMask(sensors, apiMinor = null) {
  if (!Number.isInteger(sensors) || sensors < 0) {
    return { known: false, raw: null, acc: null, baro: null, mag: null, gps: null, rangefinder: null, gyro: null, opticalflow: null };
  }
  return {
    known: true,
    raw: sensors,
    acc: (sensors & SENSOR_BITS.ACC) !== 0,
    baro: (sensors & SENSOR_BITS.BARO) !== 0,
    mag: (sensors & SENSOR_BITS.MAG) !== 0,
    gps: (sensors & SENSOR_BITS.GPS) !== 0,
    rangefinder: (sensors & SENSOR_BITS.RANGEFINDER) !== 0,
    gyro: (sensors & SENSOR_BITS.GYRO) !== 0,
    opticalflow: Number.isInteger(apiMinor) && apiMinor >= 47 ? (sensors & SENSOR_BITS.OPTICALFLOW) !== 0 : null,
  };
}

// Computes a privacy-safe 12-hex local aircraft fingerprint from MSP_UID words (same hash rule as the aircraft preview store; raw UID never kept).
export function fingerprintFromUid(uid) {
  if (!uid || typeof uid.hex !== 'string' || !/^[0-9a-f]{24}$/i.test(uid.hex)) return null;
  let h1 = 0x811c9dc5 >>> 0, h2 = 0x9e3779b9 >>> 0;
  for (let i = 0; i < uid.hex.length; i++) {
    const c = uid.hex.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, 12);
}
