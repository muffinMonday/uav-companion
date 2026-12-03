// Motor bench test (Phase 3): the reviewed APPROVED-FIRMWARE table. Motor-test authorization is by FIRMWARE, not by board.
//
// A real aircraft may be considered for a NONZERO motor output only when its Betaflight firmware version and MSP API version
// are one exact pair in APPROVED_FIRMWARE. The flight controller target name and board id are still read, shown, recorded and
// exported, but they are NOT matched: requiring a separate approval for every firmware x board x protocol permutation does not
// scale, and the per-board powered-stop trace never proved anything about another board.
//
// What this table claims, and what it does not:
//   - It claims SOURCE-VERIFIED firmware compatibility: the official tagged source was compared with the comparison script
//     (scripts/motor-msp-compare.mjs, report docs/MOTOR_DIAGNOSTICS_MSP_COMPARISON.md) and every message layout the diagnostic
//     consumes, the MSP_SET_MOTOR behaviour, the external-1000 stop semantics, the DShot enum and the telemetry path matched.
//   - It does NOT claim that any aircraft is safe, certified or hardware-validated. Whether THIS aircraft may be tested is decided
//     per session by the readiness gates, the physical and runtime interlocks and the powered-zero verification
//     (src/benchtest/interlocks.js, state-machine.js). An aircraft that cannot prove a required runtime fact stays blocked.
//
// Rules for a new firmware entry (a reviewed code change only; nothing adds an entry at run time):
//   1. The official tagged source was compared and its exact MSP API is recorded.
//   2. Every MSP layout the diagnostic consumes is verified, or explicitly implemented in src/preflight/msp-codec.js.
//   3. MSP_SET_MOTOR and the external-1000 stop semantics (DSHOT_CMD_MOTOR_STOP, non-3D) are verified.
//   4. The DShot enum, the telemetry path and the Blackbox field-mask bits are recorded in src/preflight/versions.js.
//   5. Focused regression tests pass.
// Matching is exact: no wildcard, no "4.5.x", no "or newer", no pre-release, no modified version string.
//
// Synthetic entries exist only for the mock transport: they are rejected for any other transport kind, and a real entry never
// authorizes the mock transport, so the two worlds stay apart.
import { lookupVersion, STATUS } from '../preflight/versions.js';

// Per-session facts that are NOT in this table and always apply: see interlocks.js (startInterlocks) for the full list.
export const PER_SESSION_REQUIREMENTS = Object.freeze([
  'every existing read-only readiness gate',
  'every physical and runtime safety interlock',
  'a successful per-session powered-zero verification before any nonzero motor command',
]);

export const REQUIRED_FIELDS = Object.freeze([
  'variant', // MSP_FC_VARIANT, "BTFL"
  'firmware', // MSP_FC_VERSION text, e.g. "2025.12.5"
  'api', // MSP_API_VERSION text, e.g. "1.47"
  'sourceTag', // the official Betaflight Git tag that was compared; must equal firmware
  'sourceVerifiedOn', // calendar date (YYYY-MM-DD) the comparison report was produced
  'reviewedBy', // owner name or handle who reviewed the comparison
  'reviewedOn', // calendar date (YYYY-MM-DD) of the review; not before sourceVerifiedOn
]);

// Every one must be boolean true on a real entry: these are the facts the source comparison establishes.
export const VERIFIED_FACT_FIELDS = Object.freeze([
  'apiRecorded', // the exact MSP API of the tag
  'layoutsVerified', // every MSP reply layout the diagnostic consumes
  'motorWriteVerified', // MSP_SET_MOTOR stores motorConvertFromExternal(u16) per motor
  'externalStopVerified', // external 1000 is DSHOT_CMD_MOTOR_STOP (non-3D); 1001..2000 scale to DSHOT_MIN_THROTTLE..DSHOT_MAX_THROTTLE
  'dshotEnumVerified', // DSHOT150/300/600 = 5/6/7
  'telemetryVerified', // MSP_MOTOR_TELEMETRY and MSP_STATUS_EX semantics used by the live checks
  'fieldMasksRecorded', // Blackbox field-mask bits recorded in versions.js
]);

const SOURCE_REPORT = 'docs/MOTOR_DIAGNOSTICS_MSP_COMPARISON.md';
const entry = (firmware, api, sourceVerifiedOn, note) => Object.freeze({
  variant: 'BTFL', firmware, api, sourceTag: firmware, sourceVerifiedOn, sourceReport: SOURCE_REPORT,
  reviewedBy: 'muffinMonday', reviewedOn: sourceVerifiedOn,
  apiRecorded: true, layoutsVerified: true, motorWriteVerified: true, externalStopVerified: true, dshotEnumVerified: true, telemetryVerified: true, fieldMasksRecorded: true,
  note,
});

// The approved firmware. Exactly these eight pairs: 4.5.0 to 4.5.5 and 2025.12.5 (comparison run 2026-11-30) and 2026.6.2 (comparison
// run plus manual review of the tagged source, 2026-12-03, docs/MOTOR_DIAGNOSTICS_MSP_COMPARISON.md section 10). Every other version
// is NOT in the list.
export const APPROVED_FIRMWARE = Object.freeze([
  ...['4.5.0', '4.5.1', '4.5.2', '4.5.3', '4.5.4', '4.5.5'].map((fw) => entry(fw, '1.46', '2026-11-30',
    'msp.c, msp_protocol.h, blackbox files, dshot.c and the DShot registration are byte-identical or fact-identical across 4.5.0 to 4.5.5; motor.c differs only in the shutdown delay and a bitbang reboot condition.')),
  entry('2025.12.5', '1.47', '2026-11-30', 'Layouts and mask bits differ from 4.5.x (versions.js keeps its own row); the external-stop conversion is unchanged.'),
  entry('2026.6.2', '1.48', '2026-12-03', 'API 1.48. The DShot scaling moved into DEFINE_SCALE_FN helpers; read by hand: external 1000 is still DSHOT_CMD_MOTOR_STOP outside 3D mode and 1001..2000 scale to 48..2047. The motor-write handler still stores motorConvertFromExternal(u16) per motor (it now also rejects a short payload). The consumed layouts and mask bits equal 2025.12.5; MSP_STATUS_EX gains two trailing bytes and ARM_SWITCH moves to arming-disable bit 29 (neither is used by the motor path).'),
]);

// Historical hardware-validation evidence. ENGINEERING EVIDENCE ONLY: it is never matched, never required, and it does not widen
// or narrow authorization. It records what the owner ran (supervised, ESCs powered) before firmware-based authorization existed.
// No raw flight-controller UID is stored: the digest identifies the trace file only.
export const HARDWARE_EVIDENCE = Object.freeze([
  Object.freeze({
    variant: 'BTFL', firmware: '2025.12.5', api: '1.47', targetName: 'STM32F7X2', boardId: 'F722', motorProtocol: 'DSHOT600',
    referenceEscNote: 'Flycolor Raptor 5, BLHeli_32 Rev31.x prototype sample (Proto 31.10.1), as typed by the owner on 2026-11-17',
    validatedBy: 'muffinMonday', validatedOn: '2026-11-17',
    stopValidationTraceSha256: '902e5935046d02a5a010db1ba224bd49923a0258d52a73d5a9940675eba29225', externalStopValue: 1000, poweredStopValidated: true,
  }),
  Object.freeze({
    variant: 'BTFL', firmware: '4.5.2', api: '1.46', targetName: 'AT32F435G', boardId: 'A435', motorProtocol: 'DSHOT600',
    validatedBy: 'muffinMonday', validatedOn: '2026-11-30',
    stopValidationTraceSha256: '081cdb0f69c70b9a46d233a51446dfe559d1846815997035b832bee6144a2c23', externalStopValue: 1000, poweredStopValidated: true,
  }),
]);

// For the mock transport only (synthetic aircraft of src/preflight/mock-fc.js and src/benchtest/mock-bench-fc.js).
export const SYNTHETIC_ALLOWLIST = Object.freeze([
  Object.freeze({
    synthetic: true, variant: 'BTFL', firmware: '2025.12.5', api: '1.47', targetName: 'SYNTH', boardId: 'SYN1',
    referenceEscFamily: 'Bluejay', motorProtocol: 'DSHOT600', approvedBy: 'synthetic fixture', approvedOn: '2026-11-16',
  }),
]);

const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;
// What a REAL entry is matched on: the Betaflight variant and the exact firmware and API pair. Nothing else.
const REAL_MATCH_FIELDS = Object.freeze(['variant', 'firmware', 'api']);
// What a SYNTHETIC (mock-only) entry is matched on: the fixture's full identity, as before.
const SYNTHETIC_MATCH_FIELDS = Object.freeze(['variant', 'firmware', 'api', 'targetName', 'boardId', 'motorProtocol']);
// Identity that must be PRESENT (collected) for any match, although the board is not a matching key. The DShot protocol must be
// one of the three the bench supports; the readiness protocol gate enforces the same set independently.
const COLLECTED_FIELDS = Object.freeze(['variant', 'firmware', 'api', 'targetName', 'boardId', 'motorProtocol']);
export const BENCH_DSHOT_PROTOCOLS = Object.freeze(['DSHOT150', 'DSHOT300', 'DSHOT600']);

// A real calendar date in YYYY-MM-DD form (2026-02-30 and 2026-13-01 are rejected).
export function isCalendarDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

// Returns null when valid, else the reason. A synthetic entry (synthetic: true) is identity-only and mock-only; any other entry is
// a real firmware entry and needs the identity, the source-verification record and every verified fact. A malformed entry never matches.
export function validateEntry(e) {
  if (!e || typeof e !== 'object') return 'entry is not an object';
  if (e.synthetic === true) {
    for (const f of SYNTHETIC_MATCH_FIELDS.concat(['approvedBy', 'approvedOn'])) if (!nonEmpty(e[f])) return `missing ${f}`;
    if (!isCalendarDate(e.approvedOn)) return 'approvedOn must be a calendar date, YYYY-MM-DD';
    return null;
  }
  if (e.synthetic !== undefined && e.synthetic !== false) return 'synthetic must be absent, false or true';
  for (const f of REQUIRED_FIELDS) if (!nonEmpty(e[f])) return `missing ${f}`;
  if (e.variant !== 'BTFL') return 'only Betaflight (BTFL) is in scope';
  if (!isCalendarDate(e.sourceVerifiedOn)) return 'sourceVerifiedOn must be a calendar date, YYYY-MM-DD';
  if (!isCalendarDate(e.reviewedOn)) return 'reviewedOn must be a calendar date, YYYY-MM-DD';
  if (e.reviewedOn < e.sourceVerifiedOn) return 'the review cannot precede the source comparison';
  if (e.sourceTag !== e.firmware) return 'sourceTag must be the exact tag of the firmware';
  // exact version text only: no wildcard, range, pre-release or modified string
  if (!/^(\d+\.\d+\.\d+)$/.test(e.firmware) || !/^\d+\.\d+$/.test(e.api)) return 'firmware must be an exact release number and api an exact major.minor pair';
  for (const f of VERIFIED_FACT_FIELDS) if (e[f] !== true) return `${f} must be true`;
  // the diagnostic version table must know the pair, with its mask bits recorded (rule 4)
  const row = lookupVersion(e.firmware, e.api);
  if (row.status === STATUS.UNSUPPORTED || !row.maskBits) return 'the pair is not in the diagnostic version table with recorded field masks';
  return null;
}

// identity: { variant, firmware, api, targetName, boardId, motorProtocol } read from the flight controller. Extra keys are ignored.
// A REAL entry is matched on variant, firmware and API only; targetName and boardId must be present (collected) but are never compared.
// Returns { entry } on an exact match, else { entry: null, reason }.
export function matchAllowlist(identity, transportKind, list = APPROVED_FIRMWARE) {
  if (!identity) return { entry: null, reason: 'no identity' };
  for (const f of COLLECTED_FIELDS) {
    if (!nonEmpty(identity[f])) return { entry: null, reason: `${f} is not known` };
  }
  if (!BENCH_DSHOT_PROTOCOLS.includes(identity.motorProtocol)) return { entry: null, reason: 'the motor protocol is not DSHOT150, DSHOT300 or DSHOT600' };
  for (const e of list) {
    if (validateEntry(e)) continue; // a malformed or incomplete entry never matches
    if (e.synthetic === true && transportKind !== 'mock') continue; // synthetic entries are mock-only
    if (e.synthetic !== true && transportKind === 'mock') continue; // a real entry never authorizes the mock either (keeps the two worlds apart)
    const fields = e.synthetic === true ? SYNTHETIC_MATCH_FIELDS : REAL_MATCH_FIELDS;
    if (fields.every((f) => e[f] === identity[f])) return { entry: e };
  }
  return { entry: null, reason: 'this firmware and MSP API pair is not on the reviewed approved-firmware list for motor tests' };
}
