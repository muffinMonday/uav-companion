// Motor diagnostics: the firmware version table as data. Backlog section 19.
// Lookup is by EXACT firmware version and MSP API pair. No row is "supported" (hardware-promoted) yet. This table is the
// readiness and field-mask reference only: whether a pair may receive a motor command is decided by the separate reviewed
// APPROVED_FIRMWARE list in the bench module (allowlist.js), which also requires an entry here with recorded mask bits.
// A row here does NOT authorize anything on its own.
//
// Field-mask bit positions come from scripts/motor-msp-compare.mjs (docs/MOTOR_DIAGNOSTICS_MSP_COMPARISON.md),
// read from each tag's source, NOT from hardware. They differ between tags (4.5.x vs 2025.12.5 and later),
// so the readiness code must always look them up by version and never use one fixed number.
export const STATUS = Object.freeze({ SUPPORTED: 'supported', CANDIDATE: 'candidate', UNSUPPORTED: 'unsupported' });

// bit = index into blackboxConfig.fields_disabled_mask; a SET bit means that field group is DISABLED.
const row = (fw, api, status, gyroUnfiltBit, bits, note) => Object.freeze({ firmware: fw, api, status, hasGyroUnfilt: gyroUnfiltBit != null, maskBits: bits ? Object.freeze(bits) : null, note });

export const VERSION_TABLE = Object.freeze([
  row('4.3.2', '1.44', STATUS.UNSUPPORTED, null, null, 'No fields_disabled_mask in MSP_BLACKBOX_CONFIG; no gyroUnfilt field (needs GYRO_SCALED debug).'),
  row('4.4.3', '1.45', STATUS.UNSUPPORTED, null, null, 'Mask present; no gyroUnfilt field (needs GYRO_SCALED debug).'),
  // 4.5.0 to 4.5.5: msp_protocol.h, blackbox.c, blackbox.h and blackbox_fielddefs.h are byte-identical across the six tags and the
  // MSP_SET_MOTOR case is identical (docs/MOTOR_DIAGNOSTICS_MSP_COMPARISON.md), so one mask table is shared. Exact pairs only.
  ...['4.5.0', '4.5.1', '4.5.2', '4.5.3', '4.5.4', '4.5.5'].map((fw) => row(fw, '1.46', STATUS.CANDIDATE, 13, { GYRO: 7, MOTOR: 10, RPM: 12, GYROUNFILT: 13 }, 'Candidate only; hardware pending.')),
  row('2025.12.5', '1.47', STATUS.CANDIDATE, 14, { GYRO: 7, MOTOR: 11, RPM: 13, GYROUNFILT: 14 }, 'Candidate only; hardware pending.'),
  // 2026.6.2 (API 1.48): the mask enum is textually identical to 2025.12.5 (docs/MOTOR_DIAGNOSTICS_MSP_COMPARISON.md section 10).
  row('2026.6.2', '1.48', STATUS.CANDIDATE, 14, { GYRO: 7, MOTOR: 11, RPM: 13, GYROUNFILT: 14 }, 'Candidate only; hardware pending.'),
]);

// Look up by exact pair. Anything else (any 4.5.x not listed, pre-release, master, unknown API) is unsupported: fail closed.
export function lookupVersion(firmware, api) {
  const r = VERSION_TABLE.find((x) => x.firmware === firmware && x.api === api);
  if (r) return r;
  return Object.freeze({ firmware, api, status: STATUS.UNSUPPORTED, hasGyroUnfilt: false, maskBits: null, note: 'Not in the version table (exact version and API pair required).' });
}

// The CLI-compatible Blackbox mode tokens. ALWAYS_ON is the internal C enum name and is NEVER a token.
export const BLACKBOX_MODE_TOKENS = Object.freeze(['NORMAL', 'MOTOR_TEST', 'ALWAYS']);
export const BLACKBOX_MODES_ALLOWED_FOR_BENCH = Object.freeze(['MOTOR_TEST', 'ALWAYS']);

export function parseBlackboxModeToken(text) {
  const t = typeof text === 'string' ? text.trim() : '';
  return BLACKBOX_MODE_TOKENS.includes(t) ? t : null; // case-sensitive on purpose; unknown fails closed
}

// motorProtocol values for DShot (identical across the candidate tags, per the comparison, 2026.6.2 included): 5, 6, 7.
export const DSHOT_PROTOCOLS = Object.freeze({ 5: 'DSHOT150', 6: 'DSHOT300', 7: 'DSHOT600' });
export const PROTOCOL_NAMES = Object.freeze({ 0: 'PWM', 1: 'ONESHOT125', 2: 'ONESHOT42', 3: 'MULTISHOT', 4: 'BRUSHED', 5: 'DSHOT150', 6: 'DSHOT300', 7: 'DSHOT600', 8: 'PROSHOT1000', 9: 'DISABLED', 10: 'DRONECAN' });

export const ESC_FIRMWARE_FAMILIES = Object.freeze(['BLHeli_S', 'Bluejay', 'BLHeli_32', 'AM32', 'BLHeli (other)', 'Other', 'Unknown']);
