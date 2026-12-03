// Aircraft diagnostics Phase 3 (Receiver Diagnostics):
//  - Source-verified MSP decoders & Phase 0 section 9 exact fixture bytes (F-RC-1..4, F-MAP-1, F-RXC-1/2, F-SER-1..3, F-BI-1..3, F-ST-1)
//  - Firmware/API compatibility gates (4.5.0-4.5.5/1.46, 2025.12.5/1.47, 2026.6.2/1.48; unverified fail-closed)
//  - Version-specific serial port identifier formatting & receiver provider mappings
//  - Compiled receiver option parsing (SBUS vs CRSF mismatch, MAVLink API 1.47 gate, custom/incomplete builds, unknown stays Unknown)
//  - Stage A automatic configuration inspection findings & confidence levels (Confirmed mismatch, Possible cause, Unknown)
//  - No binding-ID decoding, no brand inference from protocol, no false hardware/binding verdicts
// Synthetic fixtures only; no real hardware.
import assert from 'node:assert/strict';
import {
  ALLOWED_REQUESTS,
  ALLOW_EMPTY_RESPONSE,
  MspError,
  MspParser,
  decode,
  encodeRequest,
  encodeResponseV1,
  isAllowedRequestFrame,
} from '../src/preflight/msp-codec.js';
import { ReadOnlySession } from '../src/preflight/session.js';
import { MockTransport } from '../src/preflight/transport.js';
import { mockFcTransport } from '../src/preflight/mock-fc.js';
import {
  RECEIVER_HARDWARE_TEXT,
  buildFcProfile,
  decodeCompiledBuildOptions,
  decodeSerialProvider,
} from '../src/preflight/fc-profile.js';
import { evaluateReceiverCompatibility } from '../src/diagnostics/sensor-compat.js';
import {
  CONFIDENCE,
  SERIAL_FUNCTION_BITS,
  analyzeReceiverConfig,
  collectReceiverConfig,
  decodeRxMap,
  evaluateCompiledSupport,
  formatSerialPortName,
  parseRxLinkState,
} from '../src/diagnostics/receiver-inspect.js';
import { createCoordinator } from '../src/diagnostics/coordinator.js';

const pass = (t) => console.log('PASS  ' + t);
const hex = (s) => Uint8Array.from(s.trim().split(/\s+/).map((x) => parseInt(x, 16)));
const parseOne = (bytes) => {
  const p = new MspParser();
  const ev = p.push(bytes);
  assert.equal(ev.length, 1, 'expected one frame event');
  assert.equal(ev[0].type, 'frame');
  return ev[0];
};
const api = (minor) => ({ protocol: 0, major: 1, minor, text: `1.${minor}` });
const idOf = (firmware, minor, variant = 'BTFL') => ({
  api: api(minor),
  variant: { variant },
  version: { text: firmware, versionString: firmware, calver: minor >= 47 },
  status: 'complete',
});

// ---------- 1. Allowlist IDs, empty-response rules, and frame guard
{
  assert.deepEqual(
    [ALLOWED_REQUESTS.MSP_CF_SERIAL_CONFIG, ALLOWED_REQUESTS.MSP_RX_MAP, ALLOWED_REQUESTS.MSP_RC],
    [54, 64, 105],
  );
  for (const name of ['MSP_CF_SERIAL_CONFIG', 'MSP_RX_MAP', 'MSP_RC', 'MSP_RX_CONFIG', 'MSP_FEATURE_CONFIG', 'MSP_BUILD_INFO', 'MSP_STATUS_EX']) {
    const req = encodeRequest(name);
    assert.equal(req.length, 6);
    assert.ok(isAllowedRequestFrame(req), `${name} encodes as payload-free v1 read`);
  }
  assert.equal(ALLOW_EMPTY_RESPONSE.has('MSP_RC'), true);
  assert.equal(ALLOW_EMPTY_RESPONSE.has('MSP_CF_SERIAL_CONFIG'), true);
  assert.equal(ALLOW_EMPTY_RESPONSE.has('MSP_RX_MAP'), false);
  assert.equal(ALLOW_EMPTY_RESPONSE.has('MSP_RX_CONFIG'), false);
  assert.equal(ALLOW_EMPTY_RESPONSE.has('MSP_BUILD_INFO'), false);
  // Write/config/binding/v2 IDs remain blocked
  for (const bad of [55, 65, 45, 200, 214, 245, 250, 68]) {
    assert.throws(() => encodeRequest(bad), (e) => e instanceof MspError && e.code === 'not-allowlisted');
  }
  pass('Phase 3 read-only receiver MSP IDs (54, 64, 105) encode safely; empty-response rules match Phase 0; write IDs stay blocked');
}

// ---------- 2. Phase 0 exact fixture bytes: MSP_RC (F-RC-1..4)
{
  const rc1 = decode('MSP_RC', parseOne(hex('24 4d 3e 10 69 dc 05 dc 05 dc 05 75 03 e8 03 e8 03 e8 03 e8 03 d6')).payload);
  assert.deepEqual(rc1, { channelCount: 8, channels: [1500, 1500, 1500, 885, 1000, 1000, 1000, 1000] });

  const rc2 = decode('MSP_RC', parseOne(hex('24 4d 3e 10 69 df 05 d9 05 dc 05 e8 03 e8 03 d0 07 e8 03 dc 05 43')).payload);
  assert.deepEqual(rc2, { channelCount: 8, channels: [1503, 1497, 1500, 1000, 1000, 2000, 1000, 1500] });

  const rc3 = decode('MSP_RC', parseOne(hex('24 4d 3e 00 69 69')).payload);
  assert.deepEqual(rc3, { channelCount: 0, channels: [] });

  const rc4 = parseOne(Uint8Array.from([0x24, 0x4d, 0x3e, 0x07, 0x69, 0, 0, 0, 0, 0, 0, 0, 0x6e]));
  assert.throws(() => decode('MSP_RC', rc4.payload), (e) => e instanceof MspError && e.code === 'malformed-response');
  pass('MSP_RC decodes Phase 0 fixtures F-RC-1/2/3 (failsafe values, live values, empty 0 channels) and rejects odd length F-RC-4');
}

// ---------- 3. Phase 0 exact fixture bytes: MSP_RX_MAP (F-MAP-1) & channel map validation
{
  const m1 = decode('MSP_RX_MAP', parseOne(hex('24 4d 3e 08 40 00 01 03 02 04 05 06 07 48')).payload);
  assert.deepEqual(m1, { map: [0, 1, 3, 2, 4, 5, 6, 7] });
  const dec = decodeRxMap(m1);
  assert.equal(dec.valid, true);
  assert.equal(dec.orderString, 'AETR1234');
  assert.deepEqual([dec.internalToReceived.roll, dec.internalToReceived.pitch, dec.internalToReceived.yaw, dec.internalToReceived.throttle], [0, 1, 3, 2]);

  const taer = decodeRxMap({ map: [1, 2, 3, 0, 4, 5, 6, 7] });
  assert.equal(taer.valid, true);
  assert.equal(taer.orderString, 'TAER1234');

  const dup = decodeRxMap({ map: [0, 0, 2, 3, 4, 5, 6, 7] });
  assert.equal(dup.valid, false);
  assert.equal(dup.orderString, null);

  assert.throws(() => decode('MSP_RX_MAP', new Uint8Array(7)), (e) => e instanceof MspError && e.code === 'short-payload');
  assert.throws(() => decode('MSP_RX_MAP', new Uint8Array(9)), (e) => e instanceof MspError && e.code === 'malformed-response');
  pass('MSP_RX_MAP decodes Phase 0 fixture F-MAP-1 (AETR1234), TAER1234, invalid duplicates, and rejects wrong lengths');
}

// ---------- 4. Phase 0 exact fixture bytes: MSP_RX_CONFIG (F-RXC-1/2) & binding-ID exclusion
{
  const head = [0x09, 0x6c, 0x07, 0xdc, 0x05, 0x1a, 0x04, 0x00, 0x75, 0x03, 0x43, 0x08, 0x00, 0x00, 0xe2, 0x04];
  // Put non-zero synthetic bytes in SPI ID (17..20) and ELRS UID (32..37) + model id (38) and verify none are decoded
  const p38 = [...head, 0x09, 0xde, 0xad, 0xbe, 0xef, ...Array(11).fill(0), 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff];
  const p39 = [...p38, 0x07];
  const f38 = encodeResponseV1(44, p38);
  const f39 = encodeResponseV1(44, p39);
  const d38 = decode('MSP_RX_CONFIG', parseOne(f38).payload);
  const d39 = decode('MSP_RX_CONFIG', parseOne(f39).payload);
  for (const d of [d38, d39]) {
    assert.deepEqual(d, {
      serialProvider: 9,
      maxcheck: 1900,
      midrc: 1500,
      mincheck: 1050,
      rxMinUsec: 885,
      rxMaxUsec: 2115,
      spiProtocol: 9,
    });
    const j = JSON.stringify(d);
    assert.ok(!/dead|beef|aabb|uid|model/i.test(j), 'no binding identifier leaks');
  }
  assert.throws(() => decode('MSP_RX_CONFIG', new Uint8Array(0)), (e) => e instanceof MspError && e.code === 'short-payload');
  pass('MSP_RX_CONFIG decodes 38-byte (4.5.x) and 39-byte (2025.12.5) payloads without decoding SPI ID or ELRS UID/model ID');
}

// ---------- 5. Phase 0 exact fixture bytes: MSP_CF_SERIAL_CONFIG (F-SER-1/2/3) & version-specific port names
{
  const s1 = decode('MSP_CF_SERIAL_CONFIG', parseOne(hex('24 4d 3e 15 36 14 01 00 05 00 00 00 00 40 00 05 00 00 00 01 02 00 05 00 00 00 70')).payload);
  assert.equal(s1.ports.length, 3);
  assert.deepEqual(s1.ports.map((p) => [p.identifier, p.functionMask]), [[20, 1], [0, 64], [1, 2]]);
  assert.deepEqual(s1.ports.map((p) => formatSerialPortName(p.identifier, 46)), ['USB VCP', 'UART1', 'UART2']);

  const s2 = decode('MSP_CF_SERIAL_CONFIG', parseOne(hex('24 4d 3e 0e 36 14 01 00 05 00 00 00 33 40 00 05 00 00 00 5e')).payload);
  assert.equal(s2.ports.length, 2);
  assert.deepEqual(s2.ports.map((p) => [p.identifier, p.functionMask]), [[20, 1], [51, 64]]);
  assert.deepEqual(s2.ports.map((p) => formatSerialPortName(p.identifier, 47)), ['USB VCP', 'UART1']);
  assert.equal(formatSerialPortName(50, 47), 'UART0');
  assert.equal(formatSerialPortName(70, 47), 'PIO UART 0');
  assert.equal(formatSerialPortName(30, 46), 'SOFTSERIAL1');
  assert.equal(formatSerialPortName(40, 47), 'LPUART1');
  // Never translate between versions: id 0 on API 1.47 is NOT called UART1
  assert.notEqual(formatSerialPortName(0, 47), 'UART1');
  assert.notEqual(formatSerialPortName(51, 46), 'UART1');

  // Empty 0-byte payload is valid
  assert.deepEqual(decode('MSP_CF_SERIAL_CONFIG', new Uint8Array(0)), { ports: [] });
  // F-SER-3: 17 bytes rejected
  const f3 = parseOne(Uint8Array.from([0x24, 0x4d, 0x3e, 0x11, 0x36, ...Array(17).fill(0), 0x27]));
  assert.throws(() => decode('MSP_CF_SERIAL_CONFIG', f3.payload), (e) => e instanceof MspError && e.code === 'malformed-response');
  pass('MSP_CF_SERIAL_CONFIG decodes Phase 0 fixtures F-SER-1 (4.5.x), F-SER-2 (2025.12.5), empty payload, and rejects F-SER-3 (17 bytes)');
}

// ---------- 6. Phase 0 exact fixture bytes: MSP_BUILD_INFO (F-BI-1/2/3), MSP_STATUS_EX (F-ST-1), and compiled receiver options
{
  const b1 = decode('MSP_BUILD_INFO', parseOne(hex('24 4d 3e 20 05 44 65 63 20 20 32 20 32 30 32 36 31 32 3a 30 30 3a 30 30 61 62 63 64 65 66 30 01 10 07 10 1c 40 1d')).payload);
  assert.equal(b1.buildDate, 'Dec  2 2026');
  assert.equal(b1.buildTime, '12:00:00');
  assert.equal(b1.gitRevision, 'abcdef0');
  assert.equal(b1.extraBytes, 6);
  assert.equal(b1.buildOptionsStatus, 'present');
  assert.deepEqual(b1.buildOptions, [4097, 4103, 16412]);

  const opt46 = decodeCompiledBuildOptions(b1, api(46), 'BTFL');
  assert.equal(opt46.status, 'reported');
  assert.deepEqual(opt46.protocols, ['CRSF', 'SBUS']);
  assert.equal(opt46.hasGpsOption, true);

  // MAVLink (4109) valid on API 1.47, ignored on API 1.46
  const mav = { buildOptions: [4097, 4109, 9999], buildOptionsStatus: 'present' };
  assert.deepEqual(decodeCompiledBuildOptions(mav, api(47), 'BTFL').protocols, ['CRSF', 'MAVLink']);
  assert.deepEqual(decodeCompiledBuildOptions(mav, api(47), 'BTFL').unknownOptionIds, [9999]);
  assert.deepEqual(decodeCompiledBuildOptions(mav, api(46), 'BTFL').protocols, ['CRSF']);

  // F-BI-2 (26 bytes absent) & F-BI-3 (27 bytes odd tail)
  const b2 = decode('MSP_BUILD_INFO', new Uint8Array(26).fill(0x41));
  assert.equal(b2.buildOptionsStatus, 'absent');
  assert.equal(b2.buildOptions, null);
  assert.equal(decodeCompiledBuildOptions(b2, api(47), 'BTFL').status, 'not-reported');

  const b3 = decode('MSP_BUILD_INFO', new Uint8Array(27).fill(0x41));
  assert.equal(b3.buildOptionsStatus, 'malformed-odd-tail');
  assert.equal(b3.buildOptions, null);
  assert.equal(decodeCompiledBuildOptions(b3, api(47), 'BTFL').status, 'not-reported');

  // API < 1.46 or non-BTFL -> not-reported
  assert.equal(decodeCompiledBuildOptions(b1, api(45), 'BTFL').status, 'not-reported');
  assert.equal(decodeCompiledBuildOptions(b1, api(47), 'INAV').status, 'not-reported');

  // buildFcProfile exposes compiled protocols when buildOptions exist, without inferring hardware brand
  const snap = {
    reads: {
      MSP_API_VERSION: { ok: true, value: api(47) },
      MSP_FC_VARIANT: { ok: true, value: { variant: 'BTFL' } },
      MSP_FC_VERSION: { ok: true, value: { text: '2025.12.5', versionString: '2025.12.5' } },
      MSP_BUILD_INFO: { ok: true, value: b1 },
      MSP_FEATURE_CONFIG: { ok: true, value: { raw: 1 << 3 } },
      MSP_RX_CONFIG: { ok: true, value: { serialProvider: 9, spiProtocol: 0 } },
    },
  };
  const prof = buildFcProfile(snap);
  assert.equal(prof.receiver.compiledProtocolsStatus, 'reported');
  assert.deepEqual(prof.receiver.compiledProtocols, ['CRSF', 'SBUS']);
  assert.equal(prof.receiver.hardwareIdentification, RECEIVER_HARDWARE_TEXT);
  assert.ok(!/ExpressLRS|ELRS|Crossfire|FrSky|RadioMaster/i.test(JSON.stringify(prof)), 'never infers receiver hardware brand');

  // F-ST-1: MSP_STATUS_EX RX_FAILSAFE bit 2
  const st1 = decode('MSP_STATUS_EX', parseOne(hex('24 4d 3e 18 96 7d 00 00 00 23 00 00 00 00 00 00 0a 00 03 00 00 1a 04 00 00 00 00 00 00 c7')).payload);
  const link = parseRxLinkState(st1);
  assert.deepEqual([link.known, link.rxFailsafe, link.failsafe, link.boxFailsafe, link.anyFailsafe], [true, true, false, false, true]);
  assert.equal(parseRxLinkState({ armingDisableFlags: 0x10 }).boxFailsafe, true);
  assert.equal(parseRxLinkState({ armingDisableFlags: 0x02 }).failsafe, true);
  assert.equal(parseRxLinkState({ armingDisableFlags: 0x00 }).anyFailsafe, false);
  pass('MSP_BUILD_INFO (F-BI-1/2/3), compiled receiver options (API 1.46/1.47) and MSP_STATUS_EX (F-ST-1) decode accurately');
}

// ---------- 7. Empty-reply handling in ReadOnlySession
{
  const t = new MockTransport((id) => encodeResponseV1(id, []));
  await t.open();
  const s = new ReadOnlySession(t, { retries: 0 });
  assert.deepEqual(await s.request('MSP_RC'), { channelCount: 0, channels: [] });
  assert.deepEqual(await s.request('MSP_CF_SERIAL_CONFIG'), { ports: [] });
  await assert.rejects(s.request('MSP_RX_MAP'), (e) => e instanceof MspError && e.code === 'unsupported-by-build');
  await assert.rejects(s.request('MSP_RX_CONFIG'), (e) => e instanceof MspError && e.code === 'unsupported-by-build');
  s.dispose();
  pass('ReadOnlySession accepts empty MSP_RC and MSP_CF_SERIAL_CONFIG and classifies empty MSP_RX_MAP/MSP_RX_CONFIG as unsupported-by-build');
}

// ---------- 8. Firmware/API compatibility gate for Receiver Diagnostics
{
  for (const fw of ['4.5.0', '4.5.1', '4.5.2', '4.5.3', '4.5.4', '4.5.5']) {
    assert.equal(evaluateReceiverCompatibility(idOf(fw, 46)).verified, true, `BTFL ${fw} / 1.46 verified`);
  }
  assert.equal(evaluateReceiverCompatibility(idOf('2025.12.5', 47)).verified, true, 'BTFL 2025.12.5 / 1.47 verified');
  // Fail closed on version/API mismatches, unverified versions, and other variants
  assert.equal(evaluateReceiverCompatibility(idOf('4.5.5', 47)).verified, false);
  assert.equal(evaluateReceiverCompatibility(idOf('2025.12.5', 46)).verified, false);
  assert.equal(evaluateReceiverCompatibility(idOf('4.4.3', 45)).verified, false);
  assert.equal(evaluateReceiverCompatibility(idOf('2026.6.2', 48)).verified, true, 'BTFL 2026.6.2 / 1.48 verified');
  for (const [fw, minor] of [['2026.6.2', 47], ['2026.6.2', 46], ['2026.6.2', 49], ['2026.6.1', 48], ['2026.6.3', 48], ['2026.6.0', 48], ['2025.12.5', 48], ['4.5.5', 48]]) {
    assert.equal(evaluateReceiverCompatibility(idOf(fw, minor)).verified, false, `${fw}/1.${minor} stays unverified`);
  }
  assert.equal(evaluateReceiverCompatibility(idOf('2025.12.5', 47, 'INAV')).verified, false);
  assert.equal(evaluateReceiverCompatibility(idOf('2026.6.2', 48, 'INAV')).verified, false);
  pass('Receiver firmware/API compatibility gate verifies only exact source-verified pairs and fails closed');
}

// ---------- 9. Stage A Automatic Configuration Inspection scenarios
function makeReads(over = {}) {
  const base = {
    MSP_STATUS_EX: { ok: true, value: { sensors: 0x21, armingDisableFlags: 0 } },
    MSP_FEATURE_CONFIG: { ok: true, value: { raw: 1 << 3 } }, // Serial RX
    MSP_RX_CONFIG: { ok: true, value: { serialProvider: 9, maxcheck: 1900, midrc: 1500, mincheck: 1050, rxMinUsec: 885, rxMaxUsec: 2115, spiProtocol: 0 } },
    MSP_CF_SERIAL_CONFIG: { ok: true, value: { ports: [{ identifier: 20, functionMask: 1 }, { identifier: 51, functionMask: SERIAL_FUNCTION_BITS.RX_SERIAL }] } },
    MSP_RX_MAP: { ok: true, value: { map: [0, 1, 3, 2, 4, 5, 6, 7] } },
    MSP_BUILD_INFO: { ok: true, value: { buildDate: 'Dec 2 2026', buildTime: '12:00:00', gitRevision: 'abc1234', extraBytes: 4, buildOptions: [4097, 16412], buildOptionsStatus: 'present' } },
    MSP_RC: { ok: true, value: { channelCount: 8, channels: [1500, 1500, 1500, 1000, 1000, 1500, 1000, 1000] } },
  };
  return { ...base, ...over };
}

// 9a. Healthy CRSF configuration
{
  const res = analyzeReceiverConfig({ identity: idOf('2025.12.5', 47), reads: makeReads() });
  assert.equal(res.status, 'completed');
  assert.equal(res.configuredProtocol.label, 'CRSF');
  assert.equal(res.serialPorts.summary, 'UART1');
  assert.equal(res.compiledSupport.status, 'verified-compiled');
  assert.equal(res.channelMap.orderString, 'AETR1234');
  assert.equal(res.findings.filter((f) => f.confidence === CONFIDENCE.CONFIRMED_MISMATCH).length, 0);
  assert.ok(res.findings.some((f) => f.id === 'live-input-unverified' && f.confidence === CONFIDENCE.UNKNOWN));
  pass('Stage A: valid CRSF + UART1 + compiled CRSF yields zero confirmed mismatches and marks live input unverified');
}

// 9b. SBUS configured without Serial RX UART AND without SBUS compiled in firmware (CRSF-only build)
{
  const res = analyzeReceiverConfig({
    identity: idOf('2025.12.5', 47),
    reads: makeReads({
      MSP_RX_CONFIG: { ok: true, value: { serialProvider: 2, maxcheck: 1900, midrc: 1500, mincheck: 1050, rxMinUsec: 885, rxMaxUsec: 2115, spiProtocol: 0 } },
      MSP_CF_SERIAL_CONFIG: { ok: true, value: { ports: [{ identifier: 20, functionMask: 1 }, { identifier: 51, functionMask: 0 }] } },
      MSP_BUILD_INFO: { ok: true, value: { buildDate: 'Dec 2 2026', buildTime: '12:00:00', gitRevision: 'abc1234', extraBytes: 2, buildOptions: [4097], buildOptionsStatus: 'present' } },
      MSP_STATUS_EX: { ok: true, value: { sensors: 0x21, armingDisableFlags: 0x04 } },
    }),
  });
  const byId = Object.fromEntries(res.findings.map((f) => [f.id, f]));
  assert.equal(byId['no-serial-rx-uart'].confidence, CONFIDENCE.CONFIRMED_MISMATCH);
  assert.equal(byId['compiled-protocol-mismatch'].confidence, CONFIDENCE.CONFIRMED_MISMATCH);
  assert.match(byId['compiled-protocol-mismatch'].explanation, /SBUS.*CRSF/);
  assert.equal(byId['rx-failsafe-active'].confidence, CONFIDENCE.POSSIBLE_CAUSE);
  pass('Stage A: SBUS without Serial RX UART and CRSF-only build produces Confirmed mismatches for both + Possible cause for RX_FAILSAFE');
}

// 9c. Multiple Serial RX UARTs & conflicting port functions & USB VCP conflict
{
  const res = analyzeReceiverConfig({
    identity: idOf('4.5.5', 46),
    reads: makeReads({
      MSP_CF_SERIAL_CONFIG: {
        ok: true,
        value: {
          ports: [
            { identifier: 20, functionMask: SERIAL_FUNCTION_BITS.MSP | SERIAL_FUNCTION_BITS.RX_SERIAL },
            { identifier: 0, functionMask: SERIAL_FUNCTION_BITS.RX_SERIAL | SERIAL_FUNCTION_BITS.GPS },
            { identifier: 1, functionMask: SERIAL_FUNCTION_BITS.RX_SERIAL },
          ],
        },
      },
    }),
  });
  const ids = res.findings.map((f) => f.id);
  assert.ok(ids.includes('multiple-serial-rx-uarts'));
  assert.ok(ids.includes('serial-rx-on-usb-vcp'));
  assert.ok(ids.includes('conflicting-serial-rx-port'));
  assert.ok(res.findings.filter((f) => ['multiple-serial-rx-uarts', 'serial-rx-on-usb-vcp', 'conflicting-serial-rx-port'].includes(f.id)).every((f) => f.confidence === CONFIDENCE.CONFIRMED_MISMATCH));
  pass('Stage A: detects multiple Serial RX UARTs, USB VCP Serial RX, and conflicting port functions as Confirmed mismatches');
}

// 9d. Mode / provider inconsistencies & custom/unverified compiled capabilities
{
  const noneMode = analyzeReceiverConfig({ identity: idOf('2025.12.5', 47), reads: makeReads({ MSP_FEATURE_CONFIG: { ok: true, value: { raw: 0 } } }) });
  assert.ok(noneMode.findings.some((f) => f.id === 'mode-none' && f.confidence === CONFIDENCE.CONFIRMED_MISMATCH));

  const multiMode = analyzeReceiverConfig({ identity: idOf('2025.12.5', 47), reads: makeReads({ MSP_FEATURE_CONFIG: { ok: true, value: { raw: (1 << 0) | (1 << 3) } } }) });
  assert.ok(multiMode.findings.some((f) => f.id === 'mode-multiple' && f.confidence === CONFIDENCE.CONFIRMED_MISMATCH));

  const provNone = analyzeReceiverConfig({ identity: idOf('2025.12.5', 47), reads: makeReads({ MSP_RX_CONFIG: { ok: true, value: { serialProvider: 0, spiProtocol: 0 } } }) });
  assert.ok(provNone.findings.some((f) => f.id === 'serial-provider-none' && f.confidence === CONFIDENCE.CONFIRMED_MISMATCH));

  const spiMode = analyzeReceiverConfig({ identity: idOf('2025.12.5', 47), reads: makeReads({ MSP_FEATURE_CONFIG: { ok: true, value: { raw: 1 << 25 } } }) });
  assert.equal(spiMode.compiledSupport.status, 'not-covered-by-options');
  assert.ok(spiMode.findings.some((f) => f.id === 'compiled-support-unknown' && f.confidence === CONFIDENCE.UNKNOWN));
  assert.ok(spiMode.findings.some((f) => f.id === 'serial-rx-uart-non-serial-mode' && f.confidence === CONFIDENCE.POSSIBLE_CAUSE));

  // Unverified/custom build with absent option MUST NOT produce confirmed mismatch
  const customComp = evaluateCompiledSupport({
    buildInfo: { buildOptions: [4097], buildOptionsStatus: 'present' },
    api: api(47),
    variant: 'BTFL',
    compatVerified: false,
    mode: 'serial',
    serialProvider: 2,
    serialProviderLabel: 'SBUS',
  });
  assert.equal(customComp.status, 'not-listed-unverified');
  const unverifiedRes = analyzeReceiverConfig({
    identity: idOf('2025.12.99-custom', 47),
    reads: makeReads({
      MSP_RX_CONFIG: { ok: true, value: { serialProvider: 2, spiProtocol: 0 } },
      MSP_BUILD_INFO: { ok: true, value: { buildOptions: [4097], buildOptionsStatus: 'present' } },
    }),
  });
  assert.ok(!unverifiedRes.findings.some((f) => f.id === 'compiled-protocol-mismatch'));
  assert.ok(unverifiedRes.findings.some((f) => f.id === 'compiled-protocol-unverified-build' && f.confidence === CONFIDENCE.POSSIBLE_CAUSE));
  pass('Stage A: handles mode/provider inconsistencies, SPI/unknown compiled options, and refuses confirmed mismatch on unverified builds');
}

// 9e. No usable channels & missing reads (never claims unbound/miswired/defective)
{
  const noCh = analyzeReceiverConfig({
    identity: idOf('2025.12.5', 47),
    reads: makeReads({
      MSP_RC: { ok: true, value: { channelCount: 0, channels: [] } },
      MSP_CF_SERIAL_CONFIG: { ok: false, error: 'timeout' },
      MSP_BUILD_INFO: { ok: true, value: { buildDate: 'Dec 2 2026', buildTime: '12:00:00', gitRevision: 'abc1234', extraBytes: 0, buildOptions: null, buildOptionsStatus: 'absent' } },
    }),
  });
  assert.equal(noCh.status, 'partial');
  assert.ok(noCh.findings.some((f) => f.id === 'no-usable-channels' && f.confidence === CONFIDENCE.POSSIBLE_CAUSE));
  assert.ok(noCh.findings.some((f) => f.id === 'capability-unavailable' && f.confidence === CONFIDENCE.UNKNOWN));
  assert.ok(noCh.findings.some((f) => f.id === 'compiled-support-unknown' && f.confidence === CONFIDENCE.UNKNOWN));
  const text = JSON.stringify(noCh.findings);
  assert.ok(!/receiver is unbound|is physically defective|safe to fly|safe to arm/i.test(text), 'never claims unbound/defective/safe to fly');
  pass('Stage A: zero channels and missing MSP reads produce honest Possible cause / Unknown findings without unsupported hardware verdicts');
}

// ---------- 10. End-to-end collectReceiverConfig through shared coordinator lease
{
  const t = mockFcTransport({ buildOptions: [4097, 4103], rxProvider: 2, serialPorts: [{ identifier: 20, functionMask: 1 }] });
  const co = createCoordinator();
  await co.connect(t);
  const { ok, lease } = await co.acquire('receiver');
  assert.equal(ok, true);
  const got = await collectReceiverConfig(lease);
  assert.equal(got.ok, true);
  const analysis = analyzeReceiverConfig({ identity: co.view().identity, reads: got.reads });
  assert.equal(analysis.configuredProtocol.label, 'SBUS');
  assert.equal(analysis.compiledSupport.status, 'verified-compiled');
  assert.ok(analysis.findings.some((f) => f.id === 'no-serial-rx-uart' && f.confidence === CONFIDENCE.CONFIRMED_MISMATCH));
  assert.ok(t.sent.every((b) => isAllowedRequestFrame(b)), 'only allowlisted read frames were transmitted');
  lease.release();
  await co.disconnect();
  pass('collectReceiverConfig runs serialized reads through coordinator lease and produces verified analysis');
}

// Verify provider lookup table edge cases
assert.equal(decodeSerialProvider(0, api(46)).label, 'None');
assert.equal(decodeSerialProvider(15, api(46)).label, 'Spektrum 1024');
assert.equal(decodeSerialProvider(16, api(46)).label, 'Unknown');
assert.equal(decodeSerialProvider(16, api(47)).label, 'MAVLink');
pass('Receiver provider mappings verified across API 1.46 and 1.47');

console.log('ALL OK');
