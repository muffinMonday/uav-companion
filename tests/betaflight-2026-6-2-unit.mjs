// Betaflight 2026.6.2 / MSP API 1.48 (BTFL): exact-pair support for read-only Aircraft Diagnostics and powered Motor Diagnostics.
// Evidence: docs/MOTOR_DIAGNOSTICS_MSP_COMPARISON.md section 10 (official tag 2026.6.2 compared with 2025.12.5 and read by hand).
// Synthetic fixtures only; no hardware. Every claim below mirrors a line of that report.
import assert from 'node:assert/strict';
import { APPROVED_FIRMWARE, matchAllowlist, validateEntry } from '../src/benchtest/allowlist.js';
import { MOTOR } from '../src/benchtest/constants.js';
import { decode, ALLOWED_REQUESTS, encodeRequest } from '../src/preflight/msp-codec.js';
import { DSHOT_PROTOCOLS, PROTOCOL_NAMES, STATUS, VERSION_TABLE, lookupVersion } from '../src/preflight/versions.js';
import { decodeCompiledBuildOptions } from '../src/preflight/fc-profile.js';
import { evaluateReceiverCompatibility, evaluateSensorCompatibility, parseSensorsMask, SENSOR_BITS } from '../src/diagnostics/sensor-compat.js';
import { ARMING_DISABLE_BITS, formatSerialPortName, parseRxLinkState } from '../src/diagnostics/receiver-inspect.js';
import { defaultFc, mockFcTransport, payloadFor } from '../src/preflight/mock-fc.js';
import { ReadOnlySession } from '../src/preflight/session.js';
import { makeHarness } from './bench-helpers.mjs';
import { UNLOCK_PHRASE } from '../src/benchtest/constants.js';

const pass = (t) => console.log('PASS  ' + t);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const le32 = (v) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];
const ident = (variant, firmware, minor) => ({ variant: { variant }, version: { text: firmware, versionString: firmware }, api: { major: 1, minor } });
const A = (minor) => ({ major: 1, minor });
const ARM_SWITCH_BIT = (1 << 29) >>> 0;
const web = (firmware, api) => ({ variant: 'BTFL', firmware, api, targetName: 'T', boardId: 'B', motorProtocol: 'DSHOT600' });

// ---------- 1. identity: exact API 1.48 and CalVer firmware decoding
{
  const api = decode('MSP_API_VERSION', Uint8Array.from([0, 1, 48]));
  assert.deepEqual([api.major, api.minor, api.text], [1, 48, '1.48']);
  const ctx = { apiMajor: 1, apiMinor: 48 };
  // USB / UART reply: year-2000, month, patch, then the length-prefixed version string
  const full = decode('MSP_FC_VERSION', Uint8Array.from([26, 6, 2, 8, ...ascii('2026.6.2')]), ctx);
  assert.deepEqual([full.calver, full.text, full.versionString, full.stringMatches], [true, '2026.6.2', '2026.6.2', true]);
  // The HD VTX MSP-DisplayPort port is served the 3-byte shape (mspSrcIsVtxPort); it still decodes to the same exact text
  const three = decode('MSP_FC_VERSION', Uint8Array.from([26, 6, 2]), ctx);
  assert.deepEqual([three.calver, three.text, three.versionString], [true, '2026.6.2', null]);
  // a string that disagrees with the numbers, a pre-release string and a truncated string never verify
  for (const str of ['2026.6.2-RC1', '2026.6.1', '2026.6.3']) {
    const v = decode('MSP_FC_VERSION', Uint8Array.from([26, 6, 2, str.length, ...ascii(str)]), ctx);
    assert.equal(evaluateSensorCompatibility({ api: { major: 1, minor: 48 }, variant: { variant: 'BTFL' }, version: v }).verified, false, `${v.versionString ?? v.text} stays unverified`);
  }
  assert.throws(() => decode('MSP_FC_VERSION', Uint8Array.from([26, 6, 2, 8, ...ascii('2026.6')]), ctx), (e) => e.code === 'short-payload');
  // without the API context the three bytes would read as a 4.x-style number: the pair is rejected, never guessed
  assert.equal(evaluateSensorCompatibility({ api: { major: 1, minor: 48 }, variant: { variant: 'BTFL' }, version: decode('MSP_FC_VERSION', Uint8Array.from([26, 6, 2])) }).verified, false);
  pass('API 1.48 and the 2026.6.2 CalVer reply decode exactly; mismatching, pre-release and truncated strings never verify');
}

// ---------- 2. read-only gates: exact pair only, for the sensors and the receiver
{
  assert.equal(evaluateSensorCompatibility(ident('BTFL', '2026.6.2', 48)).verified, true);
  assert.equal(evaluateReceiverCompatibility(ident('BTFL', '2026.6.2', 48)).verified, true);
  for (const bad of [ident('BTFL', '2026.6.2', 47), ident('BTFL', '2026.6.2', 49), ident('BTFL', '2026.6.1', 48), ident('BTFL', '2026.6.3', 48), ident('BTFL', '2026.7.0', 48),
    ident('BTFL', '2026.6.2-rc1', 48), ident('BTFL', '2026.6.x', 48), ident('BTFL', '2025.12.5', 48), ident('BTFL', '4.5.5', 48), ident('INAV', '2026.6.2', 48), ident('BTFL', '2026.6.2', 0)]) {
    assert.equal(evaluateSensorCompatibility(bad).verified, false, JSON.stringify(bad));
    assert.equal(evaluateReceiverCompatibility(bad).verified, false, JSON.stringify(bad));
  }
  pass('Flight Sensors and Receiver gates verify exactly BTFL 2026.6.2 with API 1.48: no wildcard, pre-release, newer or older rule');
}

// ---------- 3. powered motor authorization: exact pair, same rules
{
  const e = APPROVED_FIRMWARE.find((x) => x.firmware === '2026.6.2');
  assert.ok(e && validateEntry(e) === null);
  assert.deepEqual([e.variant, e.api, e.sourceTag, e.sourceVerifiedOn], ['BTFL', '1.48', '2026.6.2', '2026-12-03']);
  assert.ok(matchAllowlist(web('2026.6.2', '1.48'), 'web-serial').entry);
  for (const p of ['DSHOT150', 'DSHOT300', 'DSHOT600']) assert.ok(matchAllowlist({ ...web('2026.6.2', '1.48'), motorProtocol: p }, 'web-serial').entry, p);
  for (const bad of [web('2026.6.2', '1.47'), web('2026.6.2', '1.49'), web('2026.6.1', '1.48'), web('2026.6.3', '1.48'), web('2026.6.2-rc1', '1.48'), web('2026.6.2 ', '1.48'), web('2026.6', '1.48'),
    web('2026.*', '1.48'), web('>=2026.6.2', '1.48'), web('2025.12.5', '1.48'), { ...web('2026.6.2', '1.48'), variant: 'INAV' }, { ...web('2026.6.2', '1.48'), motorProtocol: 'PWM' }, { ...web('2026.6.2', '1.48'), motorProtocol: 'DRONECAN' }]) {
    assert.equal(matchAllowlist(bad, 'web-serial').entry, null, JSON.stringify(bad));
  }
  assert.equal(matchAllowlist(web('2026.6.2', '1.48'), 'mock').entry, null, 'a real entry never authorizes the mock transport');
  pass('powered motor authorization covers exactly BTFL 2026.6.2 / 1.48 on DShot150/300/600');
}

// ---------- 4. DShot enum, mask bits and the stop conversion (values read from the tagged source)
{
  assert.deepEqual(DSHOT_PROTOCOLS, { 5: 'DSHOT150', 6: 'DSHOT300', 7: 'DSHOT600' });
  assert.equal(PROTOCOL_NAMES[10], 'DRONECAN', 'API 1.48 adds MOTOR_PROTOCOL_DRONECAN = 10');
  assert.equal(DSHOT_PROTOCOLS[10], undefined, 'DroneCAN is not a DShot protocol');
  const row = lookupVersion('2026.6.2', '1.48');
  assert.equal(row.status, STATUS.CANDIDATE);
  assert.deepEqual({ ...row.maskBits }, { GYRO: 7, MOTOR: 11, RPM: 13, GYROUNFILT: 14 });
  assert.deepEqual({ ...row.maskBits }, { ...lookupVersion('2025.12.5', '1.47').maskBits });
  assert.equal(VERSION_TABLE.filter((r) => r.firmware === '2026.6.2').length, 1);
  assert.equal(lookupVersion('2026.6.2', '1.47').status, STATUS.UNSUPPORTED);
  assert.equal(lookupVersion('2026.6.2', '1.49').status, STATUS.UNSUPPORTED);
  // dshotConvertFromExternal (drivers/dshot.c, 2026.6.2), non-3D branch, for MSP_SET_MOTOR external values
  const DSHOT_MIN = 48, DSHOT_MAX = 2047, CMD_STOP = 0;
  const scale = (v) => DSHOT_MIN + ((v - 1001) * (DSHOT_MAX - DSHOT_MIN)) / (2000 - 1001); // DEFINE_SCALE_FN(PWM_RANGE_MIN + 1 .. PWM_RANGE_MAX -> 48 .. 2047)
  const fromExternal = (v) => { const c = Math.min(2000, Math.max(1000, v)); return c === 1000 ? CMD_STOP : scale(c); };
  assert.equal(MOTOR.stopValue, 1000);
  assert.equal(fromExternal(MOTOR.stopValue), CMD_STOP, 'external 1000 is DSHOT_CMD_MOTOR_STOP');
  assert.equal(fromExternal(1001), DSHOT_MIN);
  assert.equal(fromExternal(2000), DSHOT_MAX);
  assert.ok(fromExternal(MOTOR.cap) < 260 && fromExternal(MOTOR.cap) > DSHOT_MIN, 'the 1100 ceiling is about 10% of the DShot range');
  assert.equal(MOTOR.cap, 1100, 'the output ceiling is unchanged');
  pass('DShot150/300/600 = 5/6/7, mask bits equal 2025.12.5, external 1000 stays motor stop, the 1100 ceiling and the stop value are unchanged');
}

// ---------- 5. MSP_STATUS_EX at API 1.48: two trailing bytes, ARM_SWITCH moved to bit 29, AUTOPILOT inserted at bit 28
{
  // msp.c 2026.6.2 MSP_STATUS_EX: cycle u16, i2c u16, sensors u16, mode flags u32, pid profile u8, load u16, pid profile count u8, rate profile u8,
  // extra mode-flag byte count u8 (+ bytes), arming-disable count u8, flags u32, reboot flag u8, cpu temp u16, rate profile count u8,
  // then (API 1.48) battery profile count u8 and current battery profile u8.
  const statusEx = (flags, tail) => Uint8Array.from([0xfa, 0, 0, 0, 0x23, 0, ...le32(0), 0, 10, 0, 3, 0, 0, 30, ...le32(flags), 0, 0, 0, 6, ...tail]);
  const st = decode('MSP_STATUS_EX', statusEx(0x4, [1, 0]));
  assert.equal(st.sensors, 0x23);
  assert.equal(st.armingDisableCount, 30, 'API 1.48 has 30 arming-disable flags');
  assert.equal(st.armingDisableFlags, 0x4);
  assert.deepEqual(decode('MSP_STATUS_EX', statusEx(0x4, [])), st, 'a reply without the 1.48 tail decodes the same');
  assert.equal(decode('MSP_STATUS_EX', statusEx(ARM_SWITCH_BIT, [1, 0])).armingDisableFlags, ARM_SWITCH_BIT);
  // the flags the receiver workflow reads (FAILSAFE bit 1, RX_FAILSAFE bit 2, BOXFAILSAFE bit 4) keep their positions
  assert.deepEqual([ARMING_DISABLE_BITS.FAILSAFE, ARMING_DISABLE_BITS.RX_FAILSAFE, ARMING_DISABLE_BITS.BOXFAILSAFE], [2, 4, 16]);
  const AUTOPILOT = 1 << 28, ARM_SWITCH = ARM_SWITCH_BIT;
  for (const flags of [AUTOPILOT, ARM_SWITCH, AUTOPILOT | ARM_SWITCH]) {
    const link = parseRxLinkState({ armingDisableFlags: flags });
    assert.equal(link.known, true);
    assert.equal(link.anyFailsafe, false, `bits 28/29 are never read as a failsafe (0x${flags.toString(16)})`);
  }
  assert.equal(parseRxLinkState({ armingDisableFlags: ARM_SWITCH | ARMING_DISABLE_BITS.RX_FAILSAFE }).rxFailsafe, true);
  // sensors bits are unchanged in API 1.48 (optical flow is still bit 6)
  const m = parseSensorsMask(SENSOR_BITS.ACC | SENSOR_BITS.GYRO | SENSOR_BITS.OPTICALFLOW, 48);
  assert.deepEqual([m.acc, m.baro, m.gyro, m.opticalflow], [true, false, true, true]);
  pass('MSP_STATUS_EX with the API 1.48 tail decodes; the failsafe bits keep their positions and bits 28 and 29 are never read as a failsafe');
}

// ---------- 6. receiver: serial port identifiers and build options at API 1.48
{
  assert.equal(formatSerialPortName(20, 48), 'USB VCP');
  assert.equal(formatSerialPortName(51, 48), 'UART1');
  assert.equal(formatSerialPortName(52, 48), 'UART2');
  assert.equal(formatSerialPortName(60, 48), 'UART10');
  assert.equal(formatSerialPortName(61, 48), 'UART11');
  assert.equal(formatSerialPortName(65, 48), 'UART15');
  assert.equal(formatSerialPortName(66, 48), 'Port 66 (id 66)');
  assert.equal(formatSerialPortName(61, 47), 'Port 61 (id 61)', 'UART11..15 exist only from API 1.48');
  assert.equal(formatSerialPortName(0, 48), 'Port 0 (id 0)', 'identifiers are never translated from the API 1.46 numbering');
  // build options: the SERIALRX ids 4097..4109 are unchanged; 16427..16429 (flight plan, optical flow, rangefinder) are new and stay unknown
  const bi = (ids) => ({ buildOptions: ids, buildOptionsStatus: 'present' });
  const r = decodeCompiledBuildOptions(bi([4097, 4103, 4109, 16412, 16415, 16427, 16428, 16429]), A(48));
  assert.equal(r.status, 'reported');
  assert.deepEqual(r.protocols.sort(), ['CRSF', 'MAVLink', 'SBUS']);
  assert.deepEqual(r.unknownOptionIds, [16427, 16428, 16429]);
  assert.deepEqual([r.hasGpsOption, r.hasMagOption], [true, true]);
  assert.equal(decodeCompiledBuildOptions(bi([4097]), A(49)).status, 'not-reported', 'API 1.49 is not interpreted');
  assert.equal(decodeCompiledBuildOptions(bi([4097]), A(46)).protocols[0], 'CRSF');
  pass('API 1.48 serial identifiers and compiled build options decode; new option ids stay unknown; API 1.49 is not interpreted');
}

// ---------- 7. the synthetic aircraft at 2026.6.2 / 1.48 end to end through the codec
{
  const fc = { ...defaultFc(), firmware: '2026.6.2', api: '1.48' };
  const status = payloadFor('MSP_STATUS_EX', fc);
  const status147 = payloadFor('MSP_STATUS_EX', { ...fc, firmware: '2025.12.5', api: '1.47' });
  assert.equal(status.length, status147.length + 2, 'MSP_STATUS_EX carries the two API 1.48 bytes');
  assert.deepEqual(status.slice(-2), [1, 0]);
  const t = mockFcTransport(fc); await t.open();
  const s = new ReadOnlySession(t, { retries: 0 });
  const api = await s.request('MSP_API_VERSION');
  assert.equal(api.text, '1.48');
  const ver = await s.request('MSP_FC_VERSION');
  assert.equal(ver.text, '2026.6.2');
  assert.equal((await s.request('MSP_STATUS_EX')).armingDisableCount, 32, 'the decoder reads the flag count the firmware sends (the mock sends 32)');
  assert.equal(Object.keys(ALLOWED_REQUESTS).includes('MSP_SET_MOTOR'), false, 'the read-only codec still cannot encode a motor write');
  assert.throws(() => encodeRequest(214), (e) => e.code === 'not-allowlisted');
  s.dispose();
  pass('the mock aircraft at 2026.6.2 / 1.48 answers identity and status through the unchanged read-only codec');
}

// ---------- 8. through the controller: every per-session interlock still applies at 2026.6.2
{
  const nonzero = (h) => h.fc.received.filter((v) => v.some((x) => x !== 1000));
  const h = await makeHarness({ fc: { firmware: '2026.6.2', api: '1.48', target: 'ANYBOARD', boardId: 'A1B2' } });
  h.t.kind = 'web-serial';
  await h.toReadiness();
  assert.equal(h.caps().policy.nonzeroOk, false, 'locked until the session unlock');
  assert.equal(h.c.proceed().ok, false);
  h.c.unlock(UNLOCK_PHRASE, true);
  assert.equal(h.caps().policy.nonzeroOk, true);
  assert.deepEqual([h.c.view().identity.firmware, h.c.view().identity.api], ['2026.6.2', '1.48']);
  assert.equal(nonzero(h).length, 0, 'no nonzero motor frame was sent while deciding');
  // the interlocks that block other firmware block this one too
  for (const [over, why] of [[{ threeD: true }, '3D mode'], [{ motorCount: 3 }, 'three motors'], [{ dshotTelemetry: false }, 'bidirectional DShot off'], [{ protocol: 0 }, 'PWM protocol'], [{ armed: true }, 'armed']]) {
    const x = await makeHarness({ fc: { firmware: '2026.6.2', api: '1.48', ...over } }); x.t.kind = 'web-serial'; if (over.armed) x.fc.inject.armed = true; await x.toReadiness(); x.c.unlock(UNLOCK_PHRASE, true);
    assert.equal(x.caps().policy.nonzeroOk && x.c.proceed().ok, false, `${why} still blocks at 2026.6.2`);
  }
  const wrongApi = await makeHarness({ fc: { firmware: '2026.6.2', api: '1.47' } }); wrongApi.t.kind = 'web-serial'; await wrongApi.toReadiness(); wrongApi.c.unlock(UNLOCK_PHRASE, true);
  assert.equal(wrongApi.caps().policy.nonzeroOk, false, '2026.6.2 reported with another API stays blocked');
  pass('2026.6.2 is locked until the session unlock and every interlock (3D, motor count, bidirectional DShot, PWM, armed) still blocks it');
}

console.log('ALL OK');
