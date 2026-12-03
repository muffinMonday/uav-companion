// Motor diagnostics: a synthetic flight controller for tests and the lab page.
// It answers allowlisted READ requests only. All values are SYNTHETIC: this is not a record of any real aircraft.
// HARDWARE-UNVERIFIED: real boards may differ (backlog section 19).
import { ALLOWED_REQUESTS, encodeResponseV1 } from './msp-codec.js';
import { MockTransport } from './transport.js';

const le16 = (v) => [v & 0xff, (v >> 8) & 0xff];
const le32 = (v) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];

export function defaultFc() {
  return {
    firmware: '2025.12.5', api: '1.47', variant: 'BTFL', uid: [0x11111111, 0x22222222, 0x33333333],
    threeD: false, motorCount: 4, poleCount: 14, dshotTelemetry: true, protocol: 7, debugMode: 0,
    blackbox: { supported: true, device: 1, rateDenom: 1, pRatio: 1, sampleRate: 0, mask: 0, maskPresent: true },
    dataflash: { ready: true, supported: true, sectors: 256, total: 16777216, used: 0 },
    sdcard: null,
    analog: { v_cV: 0, mAh: 0, amp_cA: 0 },
    armed: false, boxIds: [0, 1, 2, 3, 4], armingDisableFlags: 0,
    motors: [1000, 1000, 1000, 1000, 0, 0, 0, 0],
    telemetry: [0, 1, 2, 3].map(() => ({ rpm: 0, invalidPct: 0, temp: 0, volt: 0, cur: 0, cons: 0 })),
    silent: [], // message names that get no reply (timeout)
    rejected: [], // message names answered with an MSP error frame
    unsupported: [], // message names answered with an empty normal '>' frame (MSP_RESULT_CMD_UNKNOWN)
    imu: { acc: [-8, 4, 2048], gyro: [1, -1, 0], mag: [0, 0, 0] },
    altitude: { altitudeCm: 0, varioCmS: 0 },
    gps: { fix: false, numSat: 0, latE7: 0, lonE7: 0, altitudeM: 0, groundSpeedCmS: 0, groundCourseDeciDeg: 0, pdopCenti: 9999 },
    compGps: { updateToggle: false },
    // Phase 3 Receiver Diagnostics synthetic defaults (HARDWARE-UNVERIFIED)
    buildOptions: null, // null = 26-byte MSP_BUILD_INFO (default); set array of uint16 option IDs to simulate cloud build options
    rxConfig: { maxcheck: 1900, midrc: 1500, mincheck: 1050, rxMinUsec: 885, rxMaxUsec: 2115 },
    serialPorts: null, // null = API-appropriate default (VCP MSP + UART1 Serial RX); set array of { identifier, functionMask, ... }
    rxMap: [0, 1, 3, 2, 4, 5, 6, 7], // AETR1234
    rcChannels: [1500, 1500, 1500, 1000, 1000, 1500, 1000, 1000],
  };
}

export function payloadFor(name, fc) {
  const [maj, min, pat] = fc.firmware.split('.').map(Number);
  const [amaj, amin] = fc.api.split('.').map(Number);
  switch (name) {
    case 'MSP_API_VERSION': return [0, amaj, amin];
    case 'MSP_FC_VARIANT': return [...fc.variant].map((c) => c.charCodeAt(0));
    case 'MSP_FC_VERSION': {
      if (amaj === 1 && amin >= 47) { const s = [...fc.firmware].map((c) => c.charCodeAt(0)); return [maj - 2000, min, pat, s.length, ...s]; }
      return [maj, min, pat];
    }
    case 'MSP_BOARD_INFO': {
      const a = (x) => [...x].map((c) => c.charCodeAt(0));
      const t = a(fc.target || 'SYNTH');
      const base = [...a(fc.boardId || 'SYN1'), 0, 0, 0, 1, t.length, ...t];
      if (fc.mcuTypeId === undefined && !fc.manufacturer && !fc.boardName) return base;
      const bn = a(fc.boardName || ''), mf = a(fc.manufacturer || '');
      return [...base, bn.length, ...bn, mf.length, ...mf, ...Array(32).fill(0), fc.mcuTypeId ?? 0];
    }
    case 'MSP_UID': return fc.uid.flatMap(le32);
    case 'MSP_FEATURE_CONFIG': return le32(((fc.threeD ? 1 << 12 : 0) | (fc.rxFeatureBits ?? (1 << 3))) >>> 0);
    case 'MSP_BUILD_INFO': {
      const base = [...(fc.buildDate || 'Nov 18 2025'), ...(fc.buildTime || '12:00:00'), ...(fc.gitRevision || 'abc1234')].map((c) => c.charCodeAt(0));
      if (Array.isArray(fc.buildOptions) && fc.buildOptions.length > 0) return [...base, ...fc.buildOptions.flatMap(le16)];
      return base;
    }
    case 'MSP_RX_CONFIG': {
      const len = amaj === 1 && amin >= 47 ? 39 : 38;
      const o = Array(len).fill(0);
      const rc = fc.rxConfig || { maxcheck: 1900, midrc: 1500, mincheck: 1050, rxMinUsec: 885, rxMaxUsec: 2115 };
      o[0] = fc.rxProvider ?? 9;
      [o[1], o[2]] = le16(rc.maxcheck ?? 1900);
      [o[3], o[4]] = le16(rc.midrc ?? 1500);
      [o[5], o[6]] = le16(rc.mincheck ?? 1050);
      [o[8], o[9]] = le16(rc.rxMinUsec ?? 885);
      [o[10], o[11]] = le16(rc.rxMaxUsec ?? 2115);
      o[16] = fc.rxSpiProtocol ?? 0;
      return o;
    }
    case 'MSP_CF_SERIAL_CONFIG': {
      const ports = Array.isArray(fc.serialPorts)
        ? fc.serialPorts
        : [{ identifier: 20, functionMask: 1 }, { identifier: amaj === 1 && amin >= 47 ? 51 : 0, functionMask: 64 }];
      return ports.flatMap((p) => [p.identifier & 0xff, ...le16(p.functionMask & 0xffff), p.mspBaudIndex ?? 5, p.gpsBaudIndex ?? 0, p.telemetryBaudIndex ?? 0, p.blackboxBaudIndex ?? 0]);
    }
    case 'MSP_RX_MAP': return Array.isArray(fc.rxMap) ? fc.rxMap.slice(0, 8) : [0, 1, 3, 2, 4, 5, 6, 7];
    case 'MSP_RC': return (Array.isArray(fc.rcChannels) ? fc.rcChannels : []).flatMap((v) => le16(v & 0xffff));
    case 'MSP_MOTOR_CONFIG': return [...le16(1070), ...le16(2000), ...le16(1000), fc.motorCount, fc.poleCount, fc.dshotTelemetry ? 1 : 0, 0];
    case 'MSP_ADVANCED_CONFIG': return [1, 1, 0, fc.protocol, ...le16(0), ...le16(0), 0, 0, 0, 0, 0, ...le16(0), ...le16(0), 0, fc.debugMode, 100].slice(0, 20);
    case 'MSP_MOTOR_3D_CONFIG': return [...le16(1406), ...le16(1514), ...le16(1460)];
    case 'MSP_ANALOG': return [0, ...le16(fc.analog.mAh), ...le16(0), ...le16(fc.analog.amp_cA & 0xffff), ...le16(fc.analog.v_cV)];
    case 'MSP_BLACKBOX_CONFIG': {
      const b = fc.blackbox;
      const head = [b.supported ? 1 : 0, b.device, 1, b.rateDenom, ...le16(b.pRatio), b.sampleRate];
      return b.maskPresent ? [...head, ...le32(b.mask >>> 0)] : head;
    }
    case 'MSP_DATAFLASH_SUMMARY': { const d = fc.dataflash; return [(d.ready ? 1 : 0) | (d.supported ? 2 : 0), ...le32(d.sectors), ...le32(d.total), ...le32(d.used)]; }
    case 'MSP_SDCARD_SUMMARY': { const s = fc.sdcard; return s ? [1, s.state, 0, ...le32(s.freeKB), ...le32(s.totalKB)] : [0, 0, 0, ...le32(0), ...le32(0)]; }
    case 'MSP_BOXIDS': return fc.boxIds;
    // aircraft preview reads (synthetic values; HARDWARE-UNVERIFIED like the rest of this fixture)
    case 'MSP_ATTITUDE': { const a = fc.attitude || { rollDeci: 0, pitchDeci: 0, headingDeg: 0 }; return [...le16(a.rollDeci & 0xffff), ...le16(a.pitchDeci & 0xffff), ...le16(a.headingDeg)]; }
    case 'MSP_BOARD_ALIGNMENT_CONFIG': { const b = fc.boardAlignment || { rollDeg: 0, pitchDeg: 0, yawDeg: 0 }; return [...le16(b.rollDeg & 0xffff), ...le16(b.pitchDeg & 0xffff), ...le16(b.yawDeg & 0xffff)]; }
    case 'MSP_MIXER_CONFIG': return [fc.mixerMode ?? 3, fc.yawMotorsReversed ? 1 : 0];
    // Phase 2 Flight Sensors reads (synthetic values; HARDWARE-UNVERIFIED)
    case 'MSP_RAW_IMU': {
      const m = fc.imu || { acc: [0, 0, 2048], gyro: [0, 0, 0], mag: [0, 0, 0] };
      return [...m.acc, ...m.gyro, ...(m.mag || [0, 0, 0])].flatMap((v) => le16(v & 0xffff));
    }
    case 'MSP_ALTITUDE': {
      const a = fc.altitude || { altitudeCm: 0, varioCmS: 0 };
      return [...le32(a.altitudeCm | 0), ...le16(a.varioCmS & 0xffff)];
    }
    case 'MSP_RAW_GPS': {
      const g = fc.gps || { fix: false, numSat: 0, latE7: 0, lonE7: 0, altitudeM: 0, groundSpeedCmS: 0, groundCourseDeciDeg: 0, pdopCenti: 9999 };
      const base = [g.fix ? 1 : 0, g.numSat & 0xff, ...le32(g.latE7 | 0), ...le32(g.lonE7 | 0), ...le16(g.altitudeM & 0xffff), ...le16(g.groundSpeedCmS & 0xffff), ...le16(g.groundCourseDeciDeg & 0xffff)];
      return g.pdopCenti === null ? base : [...base, ...le16(g.pdopCenti & 0xffff)];
    }
    case 'MSP_COMP_GPS': {
      const c = fc.compGps || { updateToggle: false };
      return [0, 0, 0, 0, c.updateToggle ? 1 : 0];
    }
    case 'MSP_STATUS_EX': {
      const i = fc.boxIds.indexOf(0);
      const flags = fc.armed && i >= 0 ? (1 << i) >>> 0 : 0;
      return [...le16(fc.cycleTimeUs ?? 250), ...le16(0), ...le16(fc.sensors ?? 0x21), ...le32(flags), 0, ...le16(10), 3, 0, 0, 32, ...le32(fc.armingDisableFlags), 0, ...(amaj === 1 && amin >= 48 ? [1, 0] : [])]; // API 1.48 appends the battery profile count and index
    }
    case 'MSP_MOTOR': return fc.motors.flatMap(le16);
    case 'MSP_MOTOR_TELEMETRY': return [fc.telemetry.length, ...fc.telemetry.flatMap((t) => [...le32(t.rpm), ...le16(t.invalidPct), t.temp, ...le16(t.volt), ...le16(t.cur), ...le16(t.cons)])];
    default: return null;
  }
}

export function mockFcTransport(fcIn = {}, opts = {}) {
  const fc = { ...defaultFc(), ...fcIn };
  const idToName = Object.fromEntries(Object.entries(ALLOWED_REQUESTS).map(([k, v]) => [v, k]));
  const t = new MockTransport((id) => {
    const name = idToName[id];
    if (!name || fc.silent.includes(name)) return null;
    if (fc.rejected.includes(name)) return 'error';
    if (fc.unsupported && fc.unsupported.includes(name)) return encodeResponseV1(id, []);
    const p = payloadFor(name, fc);
    return p ? encodeResponseV1(id, p) : null;
  }, opts);
  t.fc = fc;
  return t;
}
