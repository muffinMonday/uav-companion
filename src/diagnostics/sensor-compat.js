// Aircraft diagnostics Phase 2: read-only firmware compatibility gate and sensor presence parsing.
//
// Read-only Flight Sensor diagnostics use only payload layouts verified in Betaflight tagged source
// (4.5.0 to 4.5.5 with MSP API 1.46, 2025.12.5 with MSP API 1.47, and 2026.6.2 with MSP API 1.48; see AIRCRAFT_DIAGNOSTICS_PHASE0_RESEARCH.md).
// This table is completely separate from powered motor-test authorization: supporting read-only sensor reads
// never authorizes nonzero motor output.
//
// Fail-closed rule: any other firmware variant, version or MSP API pair is marked "unverified" so the UI
// never decodes or presents unverified payload layouts as valid measurements.
export const SENSOR_VERIFIED_PAIRS = Object.freeze([
  ...['4.5.0', '4.5.1', '4.5.2', '4.5.3', '4.5.4', '4.5.5'].map((fw) => Object.freeze({ variant: 'BTFL', firmware: fw, api: '1.46' })),
  Object.freeze({ variant: 'BTFL', firmware: '2025.12.5', api: '1.47' }),
  Object.freeze({ variant: 'BTFL', firmware: '2026.6.2', api: '1.48' }),
]);

export const SENSOR_BITS = Object.freeze({
  ACC: 1 << 0,
  BARO: 1 << 1,
  MAG: 1 << 2,
  GPS: 1 << 3,
  RANGEFINDER: 1 << 4,
  GYRO: 1 << 5,
  OPTICALFLOW: 1 << 6, // Betaflight 2025.12.5 (API 1.47+), unchanged in 2026.6.2
});

const clip = (v, n = 32) => (typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, '').trim().slice(0, n) : '');

const FIELD_LABELS = Object.freeze({
  api: 'MSP API version (MSP_API_VERSION)',
  variant: 'FC variant (MSP_FC_VARIANT)',
  version: 'firmware version (MSP_FC_VERSION)',
});

const FIELD_SHORT = Object.freeze({
  api: 'MSP API version',
  variant: 'FC variant',
  version: 'firmware version',
});

const ERROR_CODE_TEXT = Object.freeze({
  timeout: 'timeout',
  'fc-rejected': 'rejected by FC',
  'unsupported-by-build': 'unsupported by build',
  'short-payload': 'malformed/short reply',
  'malformed-response': 'malformed reply',
  'transport-closed': 'USB connection closed',
  'msp-error': 'MSP error',
});

function sanitizeFieldErrors(identity) {
  const src = identity && identity.errors && typeof identity.errors === 'object' ? identity.errors : {};
  const out = {};
  for (const k of ['api', 'variant', 'version']) {
    const code = src[k] && typeof src[k].code === 'string' && ERROR_CODE_TEXT[src[k].code] ? src[k].code : null;
    if (code) out[k] = code;
  }
  return Object.freeze(out);
}

export function extractIdentityFields(identity) {
  if (!identity) return { variant: null, firmware: null, api: null, apiMinor: null, versionNeedsApi: false };
  const variant = identity.variant ? clip(identity.variant.variant, 4) || null : null;
  const apiOk = identity.api && Number.isInteger(identity.api.major) && Number.isInteger(identity.api.minor);
  const api = apiOk ? `${identity.api.major}.${identity.api.minor}` : null;
  const apiMinor = apiOk ? identity.api.minor : null;
  const verObj = identity.version || null;
  const verStr = verObj ? clip(verObj.versionString) || null : null;
  const verText = verObj ? clip(verObj.text) || null : null;
  const calverMismatch = !!(verObj && apiOk && identity.api.major === 1 && apiMinor >= 47 && verObj.calver === false && !verStr);
  const firmware = verObj ? (verStr || (calverMismatch ? null : verText) || null) : null;
  return { variant, firmware, api, apiMinor, versionNeedsApi: calverMismatch };
}

function describeMissing(missing, fieldErrors, short = false) {
  return missing.map((k) => {
    const name = short ? FIELD_SHORT[k] : FIELD_LABELS[k];
    const code = fieldErrors[k];
    return code ? `${name}: ${ERROR_CODE_TEXT[code]} (${code})` : name;
  }).join(', ');
}

// Evaluates whether read-only diagnostic MSP layouts are source-verified for this FC.
// Distinguishes: verified, identifying (in progress / auto-retrying), transport-error, incomplete, and unverified.
export function evaluateSensorCompatibility(identity, { moduleName = 'Flight Sensor' } = {}) {
  const { variant, firmware, api, apiMinor } = extractIdentityFields(identity);
  const fieldErrors = sanitizeFieldErrors(identity);
  const missingFields = Object.freeze([
    ...(!api ? ['api'] : []),
    ...(!variant ? ['variant'] : []),
    ...(!firmware ? ['version'] : []),
  ]);
  const idStatus = identity && typeof identity.status === 'string' ? identity.status : null;

  if (missingFields.length > 0) {
    if (idStatus === 'identifying' || idStatus === 'retrying') {
      const attempts = Number.isInteger(identity.attempts) ? identity.attempts : 0;
      const maxAttempts = Number.isInteger(identity.maxAttempts) ? identity.maxAttempts : 1;
      const label = idStatus === 'retrying'
        ? `Retrying flight controller identification (attempt ${attempts} of ${maxAttempts})…`
        : 'Identifying flight controller…';
      const detail = idStatus === 'retrying'
        ? `Waiting for missing identity field(s): ${describeMissing(missingFields, fieldErrors, true)}. Retrying automatically…`
        : 'Reading MSP API version, FC variant and firmware version over the read-only USB session.';
      return Object.freeze({
        verified: false,
        status: 'identifying',
        variant, firmware, api, apiMinor,
        missingFields, fieldErrors,
        label,
        reason: detail,
      });
    }

    const hasTransportErr = idStatus === 'transport-error' || Object.values(fieldErrors).includes('transport-closed');
    if (hasTransportErr) {
      return Object.freeze({
        verified: false,
        status: 'transport-error',
        variant, firmware, api, apiMinor,
        missingFields, fieldErrors,
        label: 'USB transport error during identification',
        reason: `The USB connection ended or failed while reading flight controller identity (${describeMissing(missingFields, fieldErrors, true)}). Disconnect and reconnect USB, then try again.`,
      });
    }

    const received = [variant, firmware, api ? `MSP API ${api}` : null].filter(Boolean);
    const missingShort = missingFields.map((k) => FIELD_SHORT[k]).join(', ');
    const missingDetail = describeMissing(missingFields, fieldErrors, false);
    const recvNote = received.length ? ` Received: ${received.join(' · ')}.` : '';
    const hasTimeout = missingFields.some((k) => fieldErrors[k] === 'timeout');
    const recovery = hasTimeout
      ? 'Close any other configurator using this port, wait a moment for USB to settle, and click Retry identification or reconnect USB.'
      : 'Click Retry identification, or disconnect and reconnect USB to re-read flight controller identity.';

    return Object.freeze({
      verified: false,
      status: 'incomplete',
      variant, firmware, api, apiMinor,
      missingFields, fieldErrors,
      label: `Firmware identity incomplete (missing: ${missingShort})`,
      reason: `Could not read required flight controller identity field(s): ${missingDetail}.${recvNote} ${moduleName} checks require a verified Betaflight firmware and API pair. ${recovery}`,
    });
  }

  const hit = SENSOR_VERIFIED_PAIRS.find((p) => p.variant === variant && p.firmware === firmware && p.api === api);
  if (hit) {
    return Object.freeze({
      verified: true,
      status: 'verified',
      variant, firmware, api, apiMinor,
      missingFields, fieldErrors,
      label: `Source-verified read-only layouts (Betaflight ${firmware}, MSP API ${api})`,
      reason: '',
    });
  }
  return Object.freeze({
    verified: false,
    status: 'unverified',
    variant, firmware, api, apiMinor,
    missingFields, fieldErrors,
    label: `Unverified firmware (${variant} ${firmware}, MSP API ${api})`,
    reason: `${moduleName} MSP layouts are source-verified only for Betaflight 4.5.0–4.5.5 (API 1.46), 2025.12.5 (API 1.47) and 2026.6.2 (API 1.48). This controller reports ${variant} ${firmware} (API ${api}), so decoding is disabled to avoid misinterpreting unverified payloads.`,
  });
}

export function evaluateReceiverCompatibility(identity) {
  return evaluateSensorCompatibility(identity, { moduleName: 'Receiver Diagnostics' });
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
