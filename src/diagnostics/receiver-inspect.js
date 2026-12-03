// Aircraft diagnostics Phase 3: automatic read-only Receiver Configuration inspection and troubleshooting report.
//
// Pure analysis + serialized read-only collection through the shared USB coordinator lease.
// Verifies receiver mode, configured serial provider, serial RX UART assignment, compiled protocol support
// (MSP_BUILD_INFO option list for API 1.46/1.47), channel map (MSP_RX_MAP), failsafe/link state (MSP_STATUS_EX),
// and initial channel availability (MSP_RC).
//
// Strict rules (AIRCRAFT_DIAGNOSTICS_PHASE0_RESEARCH.md section 4):
//  - Read-only: zero configuration writes, UART changes, CLI commands, binding or motor commands.
//  - Never infer receiver brand/model from wire protocol (CRSF != specific hardware).
//  - Never claim a receiver is unbound, miswired or physically defective solely because channels are inactive.
//  - Never declare the aircraft safe to arm or fly.
//  - Distinguish three confidence levels: Confirmed mismatch, Possible cause, Unknown.
import {
  BUILD_OPTION_RECEIVER_MAP,
  RECEIVER_HARDWARE_TEXT,
  decodeCompiledBuildOptions,
  decodeSerialProvider,
  decodeSpiProtocol,
  receiverModeOf,
} from '../preflight/fc-profile.js';
import { evaluateReceiverCompatibility } from './sensor-compat.js';

export const CONFIDENCE = Object.freeze({
  CONFIRMED_MISMATCH: 'confirmed-mismatch',
  POSSIBLE_CAUSE: 'possible-cause',
  UNKNOWN: 'unknown',
});

export const CONFIDENCE_LABEL = Object.freeze({
  [CONFIDENCE.CONFIRMED_MISMATCH]: 'Confirmed mismatch',
  [CONFIDENCE.POSSIBLE_CAUSE]: 'Possible cause',
  [CONFIDENCE.UNKNOWN]: 'Unknown',
});

// MSP_CF_SERIAL_CONFIG v1 16-bit function mask bits (Betaflight io/serial.h)
export const SERIAL_FUNCTION_BITS = Object.freeze({
  MSP: 1 << 0,
  GPS: 1 << 1,
  TELEMETRY_FRSKY: 1 << 2,
  TELEMETRY_HOTT: 1 << 3,
  TELEMETRY_LTM: 1 << 4,
  TELEMETRY_SMARTPORT: 1 << 5,
  RX_SERIAL: 1 << 6,
  BLACKBOX: 1 << 7,
  TELEMETRY_MAVLINK: 1 << 9,
  ESC_SENSOR: 1 << 10,
  VTX_SMARTAUDIO: 1 << 11,
  TELEMETRY_IBUS: 1 << 12,
  VTX_TRAMP: 1 << 13,
  RCDEVICE: 1 << 14,
  LIDAR_TF: 1 << 15,
});

const SERIAL_FUNCTION_LABELS = Object.freeze([
  [SERIAL_FUNCTION_BITS.MSP, 'MSP'],
  [SERIAL_FUNCTION_BITS.GPS, 'GPS'],
  [SERIAL_FUNCTION_BITS.TELEMETRY_FRSKY, 'FrSky Telemetry'],
  [SERIAL_FUNCTION_BITS.TELEMETRY_HOTT, 'HoTT Telemetry'],
  [SERIAL_FUNCTION_BITS.TELEMETRY_LTM, 'LTM Telemetry'],
  [SERIAL_FUNCTION_BITS.TELEMETRY_SMARTPORT, 'SmartPort'],
  [SERIAL_FUNCTION_BITS.RX_SERIAL, 'Serial RX'],
  [SERIAL_FUNCTION_BITS.BLACKBOX, 'Blackbox'],
  [SERIAL_FUNCTION_BITS.TELEMETRY_MAVLINK, 'MAVLink Telemetry'],
  [SERIAL_FUNCTION_BITS.ESC_SENSOR, 'ESC Sensor'],
  [SERIAL_FUNCTION_BITS.VTX_SMARTAUDIO, 'VTX SmartAudio'],
  [SERIAL_FUNCTION_BITS.TELEMETRY_IBUS, 'IBUS Telemetry'],
  [SERIAL_FUNCTION_BITS.VTX_TRAMP, 'VTX Tramp'],
  [SERIAL_FUNCTION_BITS.RCDEVICE, 'RC Device'],
  [SERIAL_FUNCTION_BITS.LIDAR_TF, 'LiDAR'],
]);

// MSP_STATUS_EX armingDisableFlags bits (bits 1, 2 and 4 are identical in 4.5.0..4.5.5 API 1.46, 2025.12.5 API 1.47 and 2026.6.2 API 1.48; 2026.6.2 inserts AUTOPILOT at bit 28 and moves ARM_SWITCH to bit 29, so no higher bit is read here)
export const ARMING_DISABLE_BITS = Object.freeze({
  FAILSAFE: 1 << 1,
  RX_FAILSAFE: 1 << 2,
  BOXFAILSAFE: 1 << 4,
});

const USB_VCP_PORT_ID = 20;
const INTERNAL_MAP_LETTERS = Object.freeze(['A', 'E', 'R', 'T', '1', '2', '3', '4']);
const INTERNAL_AXIS_KEYS = Object.freeze(['roll', 'pitch', 'yaw', 'throttle', 'aux1', 'aux2', 'aux3', 'aux4']);

// Formats a Betaflight serial port identifier strictly according to the firmware's own MSP API version.
// Identifiers are NEVER translated between API 1.46 (UART1 = 0) and API 1.47/1.48 (UART1 = 51; 1.48 adds UART11..UART15 as 61..65).
export function formatSerialPortName(identifier, apiMinor) {
  if (!Number.isInteger(identifier) || identifier < 0) return 'Unknown port';
  if (identifier === USB_VCP_PORT_ID) return 'USB VCP';
  if (identifier === 30) return 'SOFTSERIAL1';
  if (identifier === 31) return 'SOFTSERIAL2';
  if (identifier === 40) return 'LPUART1';
  if (apiMinor === 46) {
    if (identifier >= 0 && identifier <= 9) return `UART${identifier + 1}`;
    return `Port ${identifier} (id ${identifier})`;
  }
  if (apiMinor === 47 || apiMinor === 48) {
    if (identifier === 50) return 'UART0';
    if (identifier >= 51 && identifier <= (apiMinor === 48 ? 65 : 60)) return `UART${identifier - 50}`;
    if (identifier >= 70 && identifier <= 79) return `PIO UART ${identifier - 70}`;
    return `Port ${identifier} (id ${identifier})`;
  }
  return `Port ${identifier}`;
}

export function describeSerialFunctions(mask) {
  if (!Number.isInteger(mask) || mask < 0) return [];
  const names = [];
  let knownBits = 0;
  for (const [bit, label] of SERIAL_FUNCTION_LABELS) {
    knownBits |= bit;
    if ((mask & bit) !== 0) names.push(label);
  }
  const extra = mask & ~knownBits;
  if (extra !== 0) names.push(`Other (0x${extra.toString(16)})`);
  return names;
}

export function decodeRxMap(rxMap) {
  if (!rxMap || !Array.isArray(rxMap.map) || rxMap.map.length !== 8) {
    return { available: false, valid: false, orderString: null, internalToReceived: null, raw: null };
  }
  const raw = rxMap.map.slice(0, 8);
  const seen = new Set();
  let valid = true;
  const letters = Array(8).fill('?');
  const internalToReceived = {};
  for (let i = 0; i < 8; i++) {
    const ch = raw[i];
    internalToReceived[INTERNAL_AXIS_KEYS[i]] = ch;
    if (!Number.isInteger(ch) || ch < 0 || ch > 7 || seen.has(ch)) {
      valid = false;
    } else {
      seen.add(ch);
      letters[ch] = INTERNAL_MAP_LETTERS[i];
    }
  }
  return {
    available: true,
    valid,
    orderString: valid ? letters.join('') : null,
    internalToReceived,
    raw,
  };
}

export function parseRxLinkState(statusEx) {
  if (!statusEx || !Number.isInteger(statusEx.armingDisableFlags)) {
    return {
      known: false,
      rxFailsafe: null,
      failsafe: null,
      boxFailsafe: null,
      anyFailsafe: null,
      armingDisableFlags: null,
      label: 'Link / failsafe state unavailable',
    };
  }
  const flags = statusEx.armingDisableFlags >>> 0;
  const rxFailsafe = (flags & ARMING_DISABLE_BITS.RX_FAILSAFE) !== 0;
  const failsafe = (flags & ARMING_DISABLE_BITS.FAILSAFE) !== 0;
  const boxFailsafe = (flags & ARMING_DISABLE_BITS.BOXFAILSAFE) !== 0;
  const anyFailsafe = rxFailsafe || failsafe || boxFailsafe;
  let label = 'No active RX failsafe reported';
  if (rxFailsafe && failsafe) label = 'Receiver failsafe active (RX_FAILSAFE + FAILSAFE)';
  else if (rxFailsafe) label = 'Receiver failsafe active (RX_FAILSAFE)';
  else if (boxFailsafe) label = 'Failsafe switch active (BOXFAILSAFE)';
  else if (failsafe) label = 'Failsafe active (FAILSAFE)';
  return { known: true, rxFailsafe, failsafe, boxFailsafe, anyFailsafe, armingDisableFlags: flags, label };
}

function findExpectedBuildOption({ mode, serialProvider, apiMinor }) {
  const a = Number.isInteger(apiMinor) ? 1000 + apiMinor : null;
  if (a === null) return null;
  if (mode === 'ppm') {
    const e = BUILD_OPTION_RECEIVER_MAP[4102];
    return e && a >= e.apiMin && a <= e.apiMax ? e : null;
  }
  if (mode === 'serial' && Number.isInteger(serialProvider)) {
    for (const entry of Object.values(BUILD_OPTION_RECEIVER_MAP)) {
      if (entry.kind === 'serial' && a >= entry.apiMin && a <= entry.apiMax && entry.providers.includes(serialProvider)) {
        return entry;
      }
    }
  }
  return null;
}

// Evaluates compiled receiver support strictly from MSP_BUILD_INFO uint16 option IDs.
// Preserves the distinction between configured protocol, compiled firmware support, and physical receiver hardware.
export function evaluateCompiledSupport({ buildInfo, api, variant, compatVerified, mode, serialProvider, serialProviderLabel }) {
  const apiMinor = api && Number.isInteger(api.minor) ? api.minor : null;
  const decoded = decodeCompiledBuildOptions(buildInfo, api, variant);

  if (mode === 'none' || mode === 'multiple' || mode === null) {
    return {
      status: decoded.status === 'reported' ? 'not-applicable' : 'unavailable',
      label: decoded.status === 'reported' ? 'Not applicable (no single receiver mode selected)' : 'Unknown (not reported)',
      compiledProtocols: decoded.protocols,
      optionIds: decoded.optionIds,
      unknownOptionIds: decoded.unknownOptionIds,
      expectedOption: null,
      note: decoded.note || '',
    };
  }
  if (mode === 'serial' && serialProvider === 0 && apiMinor !== null && apiMinor >= 46) {
    return {
      status: 'not-applicable',
      label: 'Not applicable (serial provider set to None)',
      compiledProtocols: decoded.protocols,
      optionIds: decoded.optionIds,
      unknownOptionIds: decoded.unknownOptionIds,
      expectedOption: null,
      note: '',
    };
  }

  // Modes and providers not represented in Betaflight's MSP_BUILD_INFO option list stay Unknown.
  if (mode === 'spi' || mode === 'msp' || mode === 'parallel-pwm' || (mode === 'serial' && (serialProvider === 11 || serialProviderLabel === 'Unknown'))) {
    return {
      status: 'not-covered-by-options',
      label: 'Unknown (not listed in MSP_BUILD_INFO options)',
      compiledProtocols: decoded.protocols,
      optionIds: decoded.optionIds,
      unknownOptionIds: decoded.unknownOptionIds,
      expectedOption: null,
      note: 'Betaflight MSP_BUILD_INFO build options cover standard serial receiver protocols and PPM only; SPI, MSP, parallel PWM and custom receiver options are not listed.',
    };
  }

  if (decoded.status !== 'reported') {
    const why = !buildInfo
      ? 'MSP_BUILD_INFO was not available.'
      : buildInfo.buildOptionsStatus === 'malformed-odd-tail'
        ? 'MSP_BUILD_INFO had an invalid odd-length option tail and was not interpreted.'
        : 'This firmware build did not report a build-option list in MSP_BUILD_INFO.';
    return {
      status: 'unavailable',
      label: 'Unknown (not reported by firmware)',
      compiledProtocols: [],
      optionIds: [],
      unknownOptionIds: [],
      expectedOption: null,
      note: why,
    };
  }

  const expected = findExpectedBuildOption({ mode, serialProvider, apiMinor });
  if (!expected) {
    return {
      status: 'not-covered-by-options',
      label: 'Unknown (protocol has no verified build-option mapping)',
      compiledProtocols: decoded.protocols,
      optionIds: decoded.optionIds,
      unknownOptionIds: decoded.unknownOptionIds,
      expectedOption: null,
      note: 'No verified MSP_BUILD_INFO option mapping exists for this protocol and API pair.',
    };
  }

  const present = decoded.optionIds.includes(expected.id);
  if (present) {
    return {
      status: 'verified-compiled',
      label: `Verified compiled (${expected.option})`,
      compiledProtocols: decoded.protocols,
      optionIds: decoded.optionIds,
      unknownOptionIds: decoded.unknownOptionIds,
      expectedOption: expected,
      note: `MSP_BUILD_INFO includes option ${expected.id} (${expected.option}). Compiled support confirms firmware capability only, not receiver wiring or binding.`,
    };
  }

  // Only declare a confirmed mismatch when the exact firmware/API pair is source-verified and the build option list is non-empty.
  if (compatVerified) {
    return {
      status: 'confirmed-not-compiled',
      label: `Not compiled in firmware (${expected.option} absent)`,
      compiledProtocols: decoded.protocols,
      optionIds: decoded.optionIds,
      unknownOptionIds: decoded.unknownOptionIds,
      expectedOption: expected,
      note: `Verified Betaflight build options (${decoded.protocols.length ? decoded.protocols.join(', ') : 'no receiver protocols listed'}) do not include ${expected.option} (${expected.id}).`,
    };
  }

  return {
    status: 'not-listed-unverified',
    label: `Not listed in build options (unverified/custom build)`,
    compiledProtocols: decoded.protocols,
    optionIds: decoded.optionIds,
    unknownOptionIds: decoded.unknownOptionIds,
    expectedOption: expected,
    note: `Option ${expected.id} (${expected.option}) was not in MSP_BUILD_INFO, but this firmware/API pair is not on the source-verified list, so custom or differing option semantics cannot be ruled out.`,
  };
}

export const INSPECT_READS = Object.freeze([
  'MSP_FEATURE_CONFIG',
  'MSP_RX_CONFIG',
  'MSP_CF_SERIAL_CONFIG',
  'MSP_RX_MAP',
  'MSP_BUILD_INFO',
  'MSP_RC',
]);

// Sequentially reads Stage A receiver configuration through the coordinator's active lease (one request at a time).
export async function collectReceiverConfig(lease) {
  if (!lease || !lease.active) {
    return { ok: false, interrupted: true, reason: (lease && lease.endedBecause) || 'lease-ended', reads: {} };
  }
  const reads = {};
  const st = await lease.readStatus();
  if (!st.ok) {
    return { ok: false, interrupted: true, reason: st.reason || 'armed', reads };
  }
  reads.MSP_STATUS_EX = { ok: true, value: st.status };

  for (const name of INSPECT_READS) {
    if (!lease.active) {
      return { ok: false, interrupted: true, reason: lease.endedBecause || 'lease-ended', reads };
    }
    try {
      const value = await lease.request(name);
      reads[name] = { ok: true, value };
    } catch (e) {
      const code = (e && e.code) || 'error';
      if (code === 'lease-ended' || code === 'transport-closed') {
        return { ok: false, interrupted: true, reason: lease.endedBecause || code, reads };
      }
      reads[name] = { ok: false, error: code };
    }
  }
  return { ok: true, interrupted: false, reason: null, reads };
}

function readVal(reads, name) {
  return reads && reads[name] && reads[name].ok ? reads[name].value : null;
}

function makeFinding(id, confidence, title, explanation, suggestedAction) {
  return Object.freeze({
    id,
    confidence,
    confidenceLabel: CONFIDENCE_LABEL[confidence] || 'Unknown',
    title,
    explanation,
    suggestedAction: suggestedAction || '',
  });
}

// Pure analyzer for Stage A automatic receiver configuration inspection.
export function analyzeReceiverConfig({ identity = null, compat = null, reads = {} } = {}) {
  const effectiveCompat = compat || evaluateReceiverCompatibility(identity);
  const api = identity && identity.api ? identity.api : null;
  const apiMinor = api && Number.isInteger(api.minor) ? api.minor : effectiveCompat.apiMinor;
  const variant = effectiveCompat.variant;

  const featureCfg = readVal(reads, 'MSP_FEATURE_CONFIG');
  const rxCfg = readVal(reads, 'MSP_RX_CONFIG');
  const serialCfg = readVal(reads, 'MSP_CF_SERIAL_CONFIG');
  const rxMapRaw = readVal(reads, 'MSP_RX_MAP');
  const buildInfo = readVal(reads, 'MSP_BUILD_INFO');
  const statusEx = readVal(reads, 'MSP_STATUS_EX');
  const rcRaw = readVal(reads, 'MSP_RC');

  const missingReads = [];
  for (const name of ['MSP_STATUS_EX', ...INSPECT_READS]) {
    if (!reads || !reads[name] || !reads[name].ok) {
      missingReads.push({ name, error: (reads && reads[name] && reads[name].error) || 'unavailable' });
    }
  }

  const mode = receiverModeOf(featureCfg ? featureCfg.raw : null);
  const serialProv = rxCfg ? decodeSerialProvider(rxCfg.serialProvider, api) : { code: null, label: null };
  const spiProv = rxCfg && rxCfg.spiProtocol !== null ? decodeSpiProtocol(rxCfg.spiProtocol, api) : { code: null, label: null };

  let configuredProtocol = { kind: null, code: null, label: 'Unavailable' };
  if (mode.mode === 'serial') {
    configuredProtocol = rxCfg
      ? { kind: 'serial', code: serialProv.code, label: serialProv.label === 'Unknown' ? `Unknown (code ${serialProv.code})` : serialProv.label }
      : { kind: 'serial', code: null, label: 'Unavailable' };
  } else if (mode.mode === 'spi') {
    configuredProtocol = rxCfg && rxCfg.spiProtocol !== null
      ? { kind: 'spi', code: spiProv.code, label: spiProv.label === 'Unknown' ? `Unknown (code ${spiProv.code})` : spiProv.label }
      : { kind: 'spi', code: null, label: 'Unavailable' };
  } else if (mode.mode === 'ppm' || mode.mode === 'msp' || mode.mode === 'parallel-pwm') {
    configuredProtocol = { kind: mode.mode, code: null, label: mode.label };
  } else if (mode.mode === 'none') {
    configuredProtocol = { kind: null, code: null, label: 'None' };
  } else if (mode.mode === 'multiple') {
    configuredProtocol = { kind: null, code: null, label: `Multiple (${mode.activeModes.join(' + ')})` };
  }

  // Serial ports interpretation
  const portsAvailable = !!(reads && reads.MSP_CF_SERIAL_CONFIG && reads.MSP_CF_SERIAL_CONFIG.ok && serialCfg);
  const annotatedPorts = portsAvailable
    ? serialCfg.ports.map((p) => {
        const hasRxSerial = (p.functionMask & SERIAL_FUNCTION_BITS.RX_SERIAL) !== 0;
        const otherMask = p.functionMask & ~SERIAL_FUNCTION_BITS.RX_SERIAL;
        const otherFunctions = describeSerialFunctions(otherMask);
        return {
          ...p,
          name: formatSerialPortName(p.identifier, apiMinor),
          functions: describeSerialFunctions(p.functionMask),
          hasRxSerial,
          isUsbVcp: p.identifier === USB_VCP_PORT_ID,
          conflictingFunctions: hasRxSerial ? otherFunctions : [],
        };
      })
    : [];
  const serialRxPorts = annotatedPorts.filter((p) => p.hasRxSerial);
  const serialRxSummary = !portsAvailable
    ? 'Unavailable'
    : serialRxPorts.length === 0
      ? 'None enabled'
      : serialRxPorts.map((p) => p.conflictingFunctions.length ? `${p.name} (conflict: ${p.conflictingFunctions.join(', ')})` : p.isUsbVcp ? `${p.name} (invalid for Serial RX)` : p.name).join(', ');

  // Compiled receiver support
  const compiledSupport = evaluateCompiledSupport({
    buildInfo,
    api,
    variant,
    compatVerified: !!effectiveCompat.verified,
    mode: mode.mode,
    serialProvider: rxCfg ? rxCfg.serialProvider : null,
    serialProviderLabel: serialProv.label,
  });

  // Channel map
  const channelMap = decodeRxMap(rxMapRaw);

  // Link / failsafe state
  const linkState = parseRxLinkState(statusEx);

  // Initial MSP_RC snapshot
  const rcAvailable = !!(reads && reads.MSP_RC && reads.MSP_RC.ok && rcRaw);
  const rcValues = rcAvailable ? rcRaw.channels.slice() : [];
  const rcCount = rcAvailable ? rcRaw.channelCount : null;
  const allZero = rcAvailable && rcCount > 0 && rcValues.every((v) => v === 0);
  const hasUsableChannels = rcAvailable && rcCount >= 4 && !allZero;

  const rxThresholds = rxCfg
    ? { mincheck: rxCfg.mincheck, midrc: rxCfg.midrc, maxcheck: rxCfg.maxcheck, rxMinUsec: rxCfg.rxMinUsec, rxMaxUsec: rxCfg.rxMaxUsec }
    : { mincheck: null, midrc: null, maxcheck: null, rxMinUsec: null, rxMaxUsec: null };

  // ---- Build evidence-based diagnostic findings
  const findings = [];

  // 1. Mode / provider inconsistencies
  if (mode.mode === 'none') {
    findings.push(makeFinding(
      'mode-none',
      CONFIDENCE.CONFIRMED_MISMATCH,
      'No receiver mode is enabled',
      'MSP_FEATURE_CONFIG has no receiver feature enabled (Serial, PPM, SPI, MSP, or Parallel PWM are all off).',
      'Select the receiver mode that matches your receiver in Betaflight Configurator (Receiver tab).',
    ));
  } else if (mode.mode === 'multiple') {
    findings.push(makeFinding(
      'mode-multiple',
      CONFIDENCE.CONFIRMED_MISMATCH,
      'Multiple receiver modes enabled simultaneously',
      `MSP_FEATURE_CONFIG reports more than one receiver mode active at once: ${mode.activeModes.join(', ')}.`,
      'Enable only the single receiver mode matching your hardware in Betaflight Configurator.',
    ));
  } else if (mode.mode === 'serial' && rxCfg && serialProv.code === 0 && apiMinor !== null && apiMinor >= 46) {
    findings.push(makeFinding(
      'serial-provider-none',
      CONFIDENCE.CONFIRMED_MISMATCH,
      'Serial receiver mode is enabled without a serial protocol selected',
      'Receiver mode is set to Serial, but MSP_RX_CONFIG reports serial receiver provider 0 (None).',
      'Choose your serial receiver protocol (such as CRSF or SBUS) in Betaflight Configurator (Receiver tab).',
    ));
  } else if (mode.mode === 'serial' && rxCfg && serialProv.label === 'Unknown') {
    findings.push(makeFinding(
      'serial-provider-unknown',
      CONFIDENCE.UNKNOWN,
      `Unrecognized serial receiver provider (code ${serialProv.code})`,
      `MSP_RX_CONFIG reports serial provider code ${serialProv.code}, which is not in the verified table for MSP API ${effectiveCompat.api || 'unknown'}.`,
      'Check the Serial Receiver Provider setting in Betaflight Configurator and verify firmware compatibility.',
    ));
  }

  // 2. Serial RX UART missing / multiple / conflicting
  if (portsAvailable) {
    if (mode.mode === 'serial' && serialRxPorts.length === 0) {
      findings.push(makeFinding(
        'no-serial-rx-uart',
        CONFIDENCE.CONFIRMED_MISMATCH,
        'Serial receiver mode configured without an enabled Serial RX UART',
        'Receiver mode is set to Serial, but no port in MSP_CF_SERIAL_CONFIG has Serial RX enabled.',
        'Check the receiver\'s physical UART connection and enable Serial RX on the corresponding port in Betaflight Configurator (Ports tab).',
      ));
    }
    if (serialRxPorts.length > 1) {
      const names = serialRxPorts.map((p) => p.name).join(', ');
      findings.push(makeFinding(
        'multiple-serial-rx-uarts',
        CONFIDENCE.CONFIRMED_MISMATCH,
        'Multiple ports have Serial RX enabled',
        `MSP_CF_SERIAL_CONFIG shows Serial RX enabled on ${serialRxPorts.length} ports (${names}). Betaflight supports only one Serial RX port.`,
        'Keep Serial RX enabled only on the UART wired to your receiver and disable it on the other port(s) in Betaflight Configurator.',
      ));
    }
    for (const p of serialRxPorts) {
      if (p.isUsbVcp) {
        findings.push(makeFinding(
          'serial-rx-on-usb-vcp',
          CONFIDENCE.CONFIRMED_MISMATCH,
          'Serial RX is assigned to USB VCP',
          'Serial RX is enabled on USB VCP (port ID 20) instead of a hardware UART.',
          'Disable Serial RX on USB VCP and enable it on the hardware UART wired to your receiver in Betaflight Configurator.',
        ));
      } else if (p.conflictingFunctions.length > 0) {
        findings.push(makeFinding(
          'conflicting-serial-rx-port',
          CONFIDENCE.CONFIRMED_MISMATCH,
          `Conflicting port functions on ${p.name}`,
          `${p.name} has Serial RX enabled alongside ${p.conflictingFunctions.join(', ')}. Sharing a Serial RX UART with MSP, GPS, telemetry, or VTX control can prevent receiver input.`,
          `Remove the conflicting function(s) from ${p.name} or move one peripheral to a separate UART in Betaflight Configurator.`,
        ));
      }
    }
    if (mode.mode && mode.mode !== 'serial' && mode.mode !== 'none' && mode.mode !== 'multiple' && serialRxPorts.length > 0) {
      findings.push(makeFinding(
        'serial-rx-uart-non-serial-mode',
        CONFIDENCE.POSSIBLE_CAUSE,
        'Serial RX UART enabled while receiver mode is not Serial',
        `Serial RX is enabled on ${serialRxPorts.map((p) => p.name).join(', ')}, but receiver mode is set to ${mode.label}.`,
        'Confirm whether your receiver uses Serial RX or the currently selected mode in Betaflight Configurator.',
      ));
    }
  }

  // 3. Compiled firmware receiver protocol mismatch / unknown
  if (compiledSupport.status === 'confirmed-not-compiled') {
    const compiledText = compiledSupport.compiledProtocols.length
      ? compiledSupport.compiledProtocols.join(', ')
      : 'no serial/PPM receiver protocol options';
    findings.push(makeFinding(
      'compiled-protocol-mismatch',
      CONFIDENCE.CONFIRMED_MISMATCH,
      `Configured protocol (${configuredProtocol.label}) is not compiled into this firmware`,
      `The flight controller is configured for ${configuredProtocol.label}, but its verified MSP_BUILD_INFO option list (${compiledText}) does not include ${compiledSupport.expectedOption.option}.`,
      `Verify whether your receiver uses ${compiledText} instead, or flash a Betaflight firmware build compiled with ${compiledSupport.expectedOption.option} (outside this app).`,
    ));
  } else if (compiledSupport.status === 'not-listed-unverified') {
    findings.push(makeFinding(
      'compiled-protocol-unverified-build',
      CONFIDENCE.POSSIBLE_CAUSE,
      `Configured protocol (${configuredProtocol.label}) was not in build options on an unverified build`,
      compiledSupport.note,
      'Verify in Betaflight Configurator whether your custom firmware build includes support for the selected receiver protocol.',
    ));
  } else if (compiledSupport.status === 'not-covered-by-options' || compiledSupport.status === 'unavailable') {
    findings.push(makeFinding(
      'compiled-support-unknown',
      CONFIDENCE.UNKNOWN,
      'Compiled receiver protocol support could not be verified',
      compiledSupport.note,
      'Verify receiver build options in Betaflight Configurator if you suspect a firmware protocol mismatch.',
    ));
  }

  // 4. Channel map anomaly
  if (channelMap.available && !channelMap.valid) {
    findings.push(makeFinding(
      'invalid-rx-map',
      CONFIDENCE.CONFIRMED_MISMATCH,
      'Receiver channel map contains duplicate or out-of-range entries',
      `MSP_RX_MAP returned [${channelMap.raw.join(', ')}], which is not a valid 8-channel permutation.`,
      'Check the Channel Map (e.g. AETR1234 or TAER1234) in Betaflight Configurator (Receiver tab).',
    ));
  }

  // 5. No usable receiver channels
  if (rcAvailable && !hasUsableChannels) {
    const detail = rcCount === 0
      ? 'MSP_RC returned 0 receiver channels. No receiver channel slots are active.'
      : allZero
        ? `MSP_RC returned ${rcCount} channels, all reading 0.`
        : `MSP_RC returned only ${rcCount} channels (at least 4 are required for Roll, Pitch, Yaw and Throttle).`;
    findings.push(makeFinding(
      'no-usable-channels',
      CONFIDENCE.POSSIBLE_CAUSE,
      'No usable receiver channels reported',
      `${detail} Inactive or absent channels alone cannot distinguish configuration, power, wiring, or radio-link state.`,
      'Check configuration findings above first; if configuration matches your setup, confirm receiver power and transmitter link, then re-inspect.',
    ));
  }

  // 6. Receiver failsafe currently active
  if (linkState.known && linkState.anyFailsafe) {
    const explanation = linkState.boxFailsafe && !linkState.rxFailsafe
      ? 'MSP_STATUS_EX reports BOXFAILSAFE active (a failsafe switch/mode is engaged). MSP_RC values reflect failsafe output.'
      : 'MSP_STATUS_EX reports receiver failsafe active (RX_FAILSAFE). Channel values shown by MSP_RC are failsafe-processed substitutes and do not indicate a live radio link. This may simply mean the transmitter is off, the receiver is not powered over USB alone, or a configuration/wiring issue prevents signal reception.';
    findings.push(makeFinding(
      'rx-failsafe-active',
      CONFIDENCE.POSSIBLE_CAUSE,
      linkState.boxFailsafe && !linkState.rxFailsafe ? 'Failsafe switch is currently active' : 'Receiver failsafe is currently active',
      explanation,
      linkState.boxFailsafe && !linkState.rxFailsafe
        ? 'Check your transmitter failsafe switch position before running live channel verification.'
        : 'Power on your transmitter (with propellers removed), confirm receiver power, and run the optional Guided Live Input Test to observe whether failsafe clears and sticks respond.',
    ));
  }

  // 7. Firmware capability or configuration information unavailable
  if (missingReads.length > 0) {
    const list = missingReads.map((m) => `${m.name} (${m.error})`).join(', ');
    findings.push(makeFinding(
      'capability-unavailable',
      CONFIDENCE.UNKNOWN,
      'Some receiver configuration data could not be read',
      `Unavailable MSP reads: ${list}. Diagnostic conclusions are limited to the fields that were successfully retrieved.`,
      'Click Re-inspect configuration, or verify firmware compatibility and USB link stability.',
    ));
  }

  // 8. Configuration available but live input unverified
  findings.push(makeFinding(
    'live-input-unverified',
    CONFIDENCE.UNKNOWN,
    'Live receiver input has not been verified',
    'Static configuration values and static MSP_RC readings (including centred 1500 values or non-zero throttle) do not prove an active transmitter link or correct stick mapping.',
    'Remove propellers and run the optional Guided Live Input Test to observe deliberate stick and switch movement.',
  ));

  const status = missingReads.length === INSPECT_READS.length + 1
    ? 'unavailable'
    : missingReads.length > 0
      ? 'partial'
      : 'completed';

  return {
    status,
    firmware: {
      variant: effectiveCompat.variant,
      firmware: effectiveCompat.firmware,
      api: effectiveCompat.api,
      apiMinor,
      verified: effectiveCompat.verified,
    },
    mode,
    configuredProtocol,
    serialPorts: {
      available: portsAvailable,
      ports: annotatedPorts,
      serialRxPorts,
      summary: serialRxSummary,
    },
    compiledSupport,
    channelMap,
    linkState,
    channels: {
      available: rcAvailable,
      channelCount: rcCount,
      values: rcValues,
      allZero,
      hasUsableChannels,
    },
    rxThresholds,
    hardwareIdentification: RECEIVER_HARDWARE_TEXT,
    findings,
    missingReads,
    rawReads: reads,
  };
}

// Combines Stage A automatic inspection with optional Stage B guided live-input results into an evidence-based troubleshooting report.
export function buildReceiverReport({ inspection, guided = null } = {}) {
  if (!inspection) {
    return {
      headline: 'Receiver inspection unavailable',
      summaryFacts: [],
      findings: [makeFinding('no-inspection', CONFIDENCE.UNKNOWN, 'No inspection data collected', 'Connect a compatible disarmed flight controller to run Receiver Diagnostics.', '')],
      axes: [],
      auxSummary: null,
      limitations: ['Observational diagnostic only; does not assess arming readiness or flight readiness.'],
    };
  }

  const findings = inspection.findings.filter((f) => f.id !== 'live-input-unverified');
  const axes = guided && Array.isArray(guided.axes) ? guided.axes : [];
  const aux = guided && guided.aux ? guided.aux : null;
  const guidedRan = !!(guided && guided.started);
  const guidedInterrupted = !!(guided && guided.interrupted);

  const matchedAxes = axes.filter((a) => a.outcome === 'matched');
  const wrongChannelAxes = axes.filter((a) => a.outcome === 'wrong-channel');
  const ambiguousAxes = axes.filter((a) => a.outcome === 'ambiguous');
  const failsafeAxes = axes.filter((a) => a.outcome === 'failsafe-active');
  const noResponseAxes = axes.filter((a) => a.outcome === 'no-response');
  const skippedAxes = axes.filter((a) => a.outcome === 'skipped');

  let liveResponseLabel = 'Not tested';
  if (!guidedRan) {
    findings.push(makeFinding(
      'live-input-unverified',
      CONFIDENCE.UNKNOWN,
      'Live receiver input not verified',
      'The optional guided stick and switch test was not run. Static configuration and static MSP_RC readings do not prove a live radio link.',
      'Remove propellers and run the Guided Live Input Test to observe stick and switch movement.',
    ));
  } else {
    if (matchedAxes.length === 4 && wrongChannelAxes.length === 0 && !guidedInterrupted) {
      liveResponseLabel = 'Observed on all 4 primary axes (Roll, Pitch, Yaw, Throttle)';
    } else if (wrongChannelAxes.length > 0) {
      liveResponseLabel = `${matchedAxes.length} of 4 matched; channel mapping mismatch observed`;
    } else if (matchedAxes.length > 0) {
      liveResponseLabel = `${matchedAxes.length} of 4 primary axes matched${guidedInterrupted ? ' (interrupted)' : ''}`;
    } else if (failsafeAxes.length > 0) {
      liveResponseLabel = 'Not observed (receiver failsafe remained active)';
    } else if (noResponseAxes.length > 0) {
      liveResponseLabel = 'Not observed';
    } else if (guidedInterrupted) {
      liveResponseLabel = 'Interrupted before completion';
    } else if (skippedAxes.length === 4) {
      liveResponseLabel = 'Skipped';
    } else {
      liveResponseLabel = 'Incomplete';
    }

    if (wrongChannelAxes.length > 0) {
      const details = wrongChannelAxes
        .map((a) => `${a.label} moved ${a.observedLabel || `channel ${a.observedIndex + 1}`}`)
        .join('; ');
      findings.push(makeFinding(
        'channel-mapping-mismatch',
        CONFIDENCE.CONFIRMED_MISMATCH,
        'Observed stick movement did not match expected channel assignment',
        `${details}. Current Betaflight channel map: ${inspection.channelMap.orderString || 'unavailable'}.`,
        'Adjust the Channel Map in Betaflight Configurator (Receiver tab, e.g. AETR1234 vs TAER1234) or your transmitter channel order so each stick moves its matching axis.',
      ));
    }

    if (ambiguousAxes.length > 0) {
      findings.push(makeFinding(
        'ambiguous-channel-response',
        CONFIDENCE.UNKNOWN,
        'Ambiguous multi-channel movement observed',
        `Multiple channels moved simultaneously during: ${ambiguousAxes.map((a) => a.label).join(', ')}.`,
        'Retry moving one stick along a single axis at a time to verify channel assignment clearly.',
      ));
    }

    if (noResponseAxes.length > 0 && wrongChannelAxes.length === 0 && matchedAxes.length === 0) {
      findings.push(makeFinding(
        'no-live-response',
        CONFIDENCE.POSSIBLE_CAUSE,
        'No deliberate live channel change observed',
        'Channel values remained static (or absent) during guided stick prompts. Static values alone cannot prove whether the cause is configuration, transmitter/receiver power, link state, or wiring.',
        'Review any confirmed configuration mismatches above first; if configuration matches your setup, check transmitter power, receiver power on USB vs battery, and physical UART wiring.',
      ));
    }

    if (guidedInterrupted) {
      findings.push(makeFinding(
        'guided-interrupted',
        CONFIDENCE.UNKNOWN,
        'Live input check was interrupted',
        guided.interruptedReason ? `Interrupted: ${guided.interruptedReason}.` : 'The live channel test stopped before completion.',
        'Resolve the interruption (disarm, reconnect USB, or keep this tab visible) and retry if needed.',
      ));
    }
  }

  // Sort findings: Confirmed mismatch first, then Possible cause, then Unknown
  const order = { [CONFIDENCE.CONFIRMED_MISMATCH]: 0, [CONFIDENCE.POSSIBLE_CAUSE]: 1, [CONFIDENCE.UNKNOWN]: 2 };
  findings.sort((a, b) => (order[a.confidence] ?? 9) - (order[b.confidence] ?? 9));

  const confirmedCount = findings.filter((f) => f.confidence === CONFIDENCE.CONFIRMED_MISMATCH).length;
  let headline = 'Receiver configuration inspected (live input not verified)';
  if (guidedInterrupted) {
    headline = 'Receiver check interrupted';
  } else if (confirmedCount > 0 && (!guidedRan || matchedAxes.length === 0)) {
    headline = wrongChannelAxes.length > 0 ? 'Receiver channel mapping mismatch observed' : 'Receiver input not detected — configuration mismatch found';
  } else if (wrongChannelAxes.length > 0) {
    headline = 'Receiver channel mapping mismatch observed';
  } else if (guidedRan && matchedAxes.length === 0 && (noResponseAxes.length > 0 || failsafeAxes.length > 0)) {
    headline = 'Receiver input not detected';
  } else if (guidedRan && matchedAxes.length === 4 && confirmedCount === 0) {
    headline = 'Receiver configuration and live stick response observed';
  } else if (guidedRan && matchedAxes.length > 0) {
    headline = `Partial live receiver response observed (${matchedAxes.length} of 4 primary axes)`;
  }

  const latestLink = guided && guided.latestLinkState ? guided.latestLinkState : inspection.linkState;
  const summaryFacts = [
    { label: 'Receiver mode', value: inspection.mode.label || 'Unavailable' },
    { label: 'Configured protocol', value: inspection.configuredProtocol.label },
    { label: 'Serial RX UART', value: inspection.serialPorts.summary },
    { label: 'Firmware protocol support', value: inspection.compiledSupport.label },
    { label: 'Channel map', value: inspection.channelMap.orderString || (inspection.channelMap.available ? 'Invalid map' : 'Unavailable') },
    { label: 'Link / failsafe state', value: latestLink.label },
    { label: 'Available channels', value: inspection.channels.available ? String(inspection.channels.channelCount) : 'Unavailable' },
    { label: 'Live channel response', value: liveResponseLabel },
    { label: 'Receiver hardware', value: inspection.hardwareIdentification },
  ];

  const limitations = [
    'Read-only inspection: no UART, protocol, channel map, binding, CLI or firmware settings were modified.',
    'MSP_RC reports failsafe-processed values; static readings never prove a live radio link.',
    'Compiled build options confirm firmware capability only, not receiver hardware brand, wiring or binding.',
    'This report is observational only and does not assess arming readiness, flight readiness, or hardware condition.',
  ];

  return {
    headline,
    confirmedCount,
    summaryFacts,
    findings,
    axes,
    auxSummary: aux,
    limitations,
  };
}
