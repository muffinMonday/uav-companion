// Aircraft diagnostics Phase 2: MSP decoder fixtures, version/API gates, empty-reply handling, sensor presence flags.
// Every fixture byte sequence matches AIRCRAFT_DIAGNOSTICS_PHASE0_RESEARCH.md section 9. Synthetic only; no hardware.
import assert from 'node:assert/strict';
import { ALLOWED_REQUESTS, ALLOW_EMPTY_RESPONSE, MspError, MspParser, decode, encodeRequest, encodeResponseV1, isAllowedRequestFrame } from '../src/preflight/msp-codec.js';
import { ReadOnlySession } from '../src/preflight/session.js';
import { mockFcTransport } from '../src/preflight/mock-fc.js';
import { evaluateSensorCompatibility, parseSensorsMask, SENSOR_BITS } from '../src/diagnostics/sensor-compat.js';
import { APPROVED_FIRMWARE } from '../src/benchtest/allowlist.js';

const pass = (t) => console.log('PASS  ' + t);
const hex = (s) => Uint8Array.from(s.trim().split(/\s+/).map((x) => parseInt(x, 16)));
const parseOne = (bytes) => {
  const p = new MspParser();
  const ev = p.push(bytes);
  assert.equal(ev.length, 1, 'expected one frame event');
  assert.equal(ev[0].type, 'frame');
  return ev[0];
};

// ---------- 1. Allowlist ids and frame encoding
assert.deepEqual(
  [ALLOWED_REQUESTS.MSP_RAW_IMU, ALLOWED_REQUESTS.MSP_RAW_GPS, ALLOWED_REQUESTS.MSP_COMP_GPS, ALLOWED_REQUESTS.MSP_ALTITUDE],
  [102, 106, 107, 109],
);
for (const name of ['MSP_RAW_IMU', 'MSP_RAW_GPS', 'MSP_COMP_GPS', 'MSP_ALTITUDE']) {
  const req = encodeRequest(name);
  assert.equal(req.length, 6);
  assert.ok(isAllowedRequestFrame(req), `${name} encodes as a payload-free v1 read`);
}
// MSP v2 request stays blocked
assert.equal(isAllowedRequestFrame(hex('24 58 3c 00 0a 30 00 00 f6')), false, 'MSP v2 request frame is blocked');
assert.equal(ALLOW_EMPTY_RESPONSE.has('MSP_RAW_IMU'), false);
assert.equal(ALLOW_EMPTY_RESPONSE.has('MSP_ALTITUDE'), false);
assert.equal(ALLOW_EMPTY_RESPONSE.has('MSP_RAW_GPS'), false);
assert.equal(ALLOW_EMPTY_RESPONSE.has('MSP_COMP_GPS'), false);
pass('Phase 2 read-only MSP ids (102, 106, 107, 109) encode as payload-free v1 reads; MSP v2 stays blocked');

// ---------- 2. Phase 0 exact fixture bytes: MSP_RAW_IMU (F-IMU-1, F-IMU-2, F-IMU-3)
{
  const f1 = parseOne(hex('24 4d 3e 12 66 f4 ff 05 00 fe 07 01 00 fe ff 00 00 00 00 00 00 00 00 83'));
  assert.equal(f1.cmd, 102);
  const imu1 = decode('MSP_RAW_IMU', f1.payload);
  assert.deepEqual(imu1, { acc: [-12, 5, 2046], gyro: [1, -2, 0], mag: [0, 0, 0] });

  const f2 = parseOne(Uint8Array.from([0x24, 0x4d, 0x3e, 0x12, 0x66, ...Array(18).fill(0), 0x74]));
  assert.deepEqual(decode('MSP_RAW_IMU', f2.payload), { acc: [0, 0, 0], gyro: [0, 0, 0], mag: [0, 0, 0] });

  const f3 = parseOne(Uint8Array.from([0x24, 0x4d, 0x3e, 0x11, 0x66, ...Array(17).fill(1), 0x76]));
  assert.throws(() => decode('MSP_RAW_IMU', f3.payload), (e) => e instanceof MspError && e.code === 'short-payload');

  // Extreme int16 signed bounds (-32768 and +32767)
  const extreme = encodeResponseV1(102, [0x00, 0x80, 0xff, 0x7f, 0xff, 0xff, 0x00, 0x80, 0xff, 0x7f, 0x01, 0x00, 0, 0, 0, 0, 0, 0]);
  const imx = decode('MSP_RAW_IMU', parseOne(extreme).payload);
  assert.deepEqual(imx.acc, [-32768, 32767, -1]);
  assert.deepEqual(imx.gyro, [-32768, 32767, 1]);
  pass('MSP_RAW_IMU decodes Phase 0 fixtures F-IMU-1/2/3 and signed int16 extremes as unscaled counts');
}

// ---------- 3. Phase 0 exact fixture bytes: MSP_ALTITUDE (F-ALT-1, F-ALT-2, F-ALT-3)
{
  const a1 = decode('MSP_ALTITUDE', parseOne(hex('24 4d 3e 06 6d db ff ff ff 00 00 4f')).payload);
  assert.deepEqual(a1, { altitudeCm: -37, varioCmS: 0 });

  const a2 = decode('MSP_ALTITUDE', parseOne(hex('24 4d 3e 06 6d f3 05 00 00 0c 00 91')).payload);
  assert.deepEqual(a2, { altitudeCm: 1523, varioCmS: 12 });

  const a3 = decode('MSP_ALTITUDE', parseOne(hex('24 4d 3e 06 6d c0 1d fe ff fb ff b3')).payload);
  assert.deepEqual(a3, { altitudeCm: -123456, varioCmS: -5 });

  for (let len = 0; len < 6; len++) {
    assert.throws(() => decode('MSP_ALTITUDE', new Uint8Array(len)), (e) => e instanceof MspError && e.code === 'short-payload');
  }
  pass('MSP_ALTITUDE decodes Phase 0 fixtures F-ALT-1/2/3 (negative/positive cm and vario) and rejects short payloads');
}

// ---------- 4. Phase 0 exact fixture bytes: MSP_RAW_GPS (F-GPS-1..4) and MSP_COMP_GPS (F-GPS-5)
{
  const g1 = decode('MSP_RAW_GPS', parseOne(hex('24 4d 3e 12 6a 01 0c 15 cd 5b 07 4f 97 21 c5 0f 00 03 00 84 03 78 00 3e')).payload);
  assert.deepEqual(g1, {
    fix: true, fixRaw: 1, positionValid: true, numSat: 12,
    latE7: 123456789, lonE7: -987654321,
    altitudeM: 15, altitudeClipped: false,
    groundSpeedCmS: 3, groundCourseDeciDeg: 900, pdopCenti: 120,
  });

  // F-GPS-2: no fix, stale coordinates flagged unusable
  const g2 = decode('MSP_RAW_GPS', parseOne(hex('24 4d 3e 12 6a 00 00 15 cd 5b 07 4f 97 21 c5 0f 00 00 00 00 00 0f 27 e7')).payload);
  assert.equal(g2.fix, false);
  assert.equal(g2.positionValid, false);
  assert.equal(g2.numSat, 0);
  assert.equal(g2.pdopCenti, 9999);

  // F-GPS-3: 16 bytes without pDOP (decided by length, not API number)
  const g3 = decode('MSP_RAW_GPS', parseOne(hex('24 4d 3e 10 6a 01 08 01 00 00 00 02 00 00 00 03 00 04 00 05 00 72')).payload);
  assert.equal(g3.fix, true);
  assert.equal(g3.numSat, 8);
  assert.equal(g3.altitudeM, 3);
  assert.equal(g3.groundSpeedCmS, 4);
  assert.equal(g3.groundCourseDeciDeg, 5);
  assert.equal(g3.pdopCenti, null);

  // F-GPS-4: altitude 0 flagged as clipped (<= 0 m)
  const g4 = decode('MSP_RAW_GPS', parseOne(hex('24 4d 3e 12 6a 01 09 01 00 00 00 02 00 00 00 00 00 00 00 00 00 96 00 e5')).payload);
  assert.equal(g4.altitudeM, 0);
  assert.equal(g4.altitudeClipped, true);
  assert.equal(g4.pdopCenti, 150);

  for (let len = 0; len < 16; len++) {
    assert.throws(() => decode('MSP_RAW_GPS', new Uint8Array(len)), (e) => e instanceof MspError && e.code === 'short-payload');
  }

  // F-GPS-5: MSP_COMP_GPS toggle only; home distance and direction are discarded
  const c5 = decode('MSP_COMP_GPS', parseOne(hex('24 4d 3e 05 6b 00 00 00 00 01 6f')).payload);
  assert.deepEqual(c5, { updateToggle: true });
  const c5WithHome = decode('MSP_COMP_GPS', Uint8Array.from([0x22, 0x01, 0x5a, 0x00, 0x00]));
  assert.deepEqual(c5WithHome, { updateToggle: false });
  assert.equal('distanceToHome' in c5WithHome, false, 'home distance is never exposed');
  assert.throws(() => decode('MSP_COMP_GPS', new Uint8Array(4)), (e) => e instanceof MspError && e.code === 'short-payload');
  pass('MSP_RAW_GPS (F-GPS-1..4) and MSP_COMP_GPS (F-GPS-5) decode signed coords, optional pDOP by length, clipped alt and discard home distance');
}

// ---------- 5. Error frames, unsupported empty replies (F-ERR-1, F-ERR-2, F-ERR-3)
{
  const e1 = parseOne(hex('24 4d 21 00 66 66'));
  assert.equal(e1.flagError, true);
  const e2 = parseOne(hex('24 4d 3e 00 6a 6a'));
  assert.equal(e2.flagError, false);
  assert.equal(e2.payload.length, 0);

  // Bad checksum F-ERR-3
  const p = new MspParser();
  const badEv = p.push(hex('24 4d 3e 12 66 f4 ff 05 00 fe 07 01 00 fe ff 00 00 00 00 00 00 00 00 82'));
  assert.equal(badEv[0].type, 'error');
  assert.equal(badEv[0].code, 'bad-checksum');

  // Session classifies empty '>' reply to non-empty message as unsupported-by-build (not retried)
  const t = mockFcTransport({ unsupported: ['MSP_RAW_GPS', 'MSP_COMP_GPS'] });
  const s = new ReadOnlySession(t, { timeoutMs: 50, retries: 2 });
  await assert.rejects(s.request('MSP_RAW_GPS'), (e) => e instanceof MspError && e.code === 'unsupported-by-build');
  assert.equal(t.sent.filter((f) => f[4] === 106).length, 1, 'unsupported-by-build is not retried');
  // Valid messages still succeed on the same session
  const imu = await s.request('MSP_RAW_IMU');
  assert.deepEqual(imu.acc, [-8, 4, 2048]);
  // Empty MSP_BOXIDS remains valid
  const tEmptyBox = mockFcTransport({ boxIds: [] });
  const s2 = new ReadOnlySession(tEmptyBox, { timeoutMs: 50, retries: 0 });
  assert.deepEqual(await s2.request('MSP_BOXIDS'), { permanentIds: [] });
  pass('empty > reply to non-empty MSP commands is classified unsupported-by-build without retry; MSP_BOXIDS may be empty');
}

// ---------- 6. Sensor presence bitmask (F-ST-1 and 2025.12.5 optical flow bit)
{
  const st1 = decode('MSP_STATUS_EX', parseOne(hex('24 4d 3e 18 96 7d 00 00 00 23 00 00 00 00 00 00 0a 00 03 00 00 1a 04 00 00 00 00 00 00 c7')).payload);
  assert.equal(st1.sensors, 0x0023);
  assert.equal(st1.armingDisableFlags, 0x4);
  const m46 = parseSensorsMask(st1.sensors, 46);
  assert.deepEqual([m46.known, m46.acc, m46.baro, m46.mag, m46.gps, m46.gyro, m46.opticalflow], [true, true, true, false, false, true, null]);
  const m47 = parseSensorsMask(SENSOR_BITS.ACC | SENSOR_BITS.GYRO | SENSOR_BITS.GPS | SENSOR_BITS.OPTICALFLOW, 47);
  assert.deepEqual([m47.acc, m47.baro, m47.gps, m47.gyro, m47.opticalflow], [true, false, true, true, true]);
  assert.equal(parseSensorsMask(null, 47).known, false);
  assert.equal(parseSensorsMask(-1, 47).known, false);
  pass('MSP_STATUS_EX sensor presence flags parse independently per sensor and API version');
}

// ---------- 7. Firmware/API compatibility gates (and motor allowlist untouched)
{
  const id = (variant, fw, minor) => ({ variant: { variant }, version: { text: fw, versionString: fw }, api: { major: 1, minor } });
  for (const fw of ['4.5.0', '4.5.1', '4.5.2', '4.5.3', '4.5.4', '4.5.5']) {
    assert.equal(evaluateSensorCompatibility(id('BTFL', fw, 46)).verified, true, `BTFL ${fw} / 1.46`);
  }
  assert.equal(evaluateSensorCompatibility(id('BTFL', '2025.12.5', 47)).verified, true, 'BTFL 2025.12.5 / 1.47');
  // Unverified pairs fail closed
  for (const bad of [
    id('BTFL', '4.4.3', 45),
    id('BTFL', '4.5.6', 46),
    id('BTFL', '4.5.5', 47),
    id('BTFL', '2026.6.2', 48),
    id('INAV', '4.5.5', 46),
    id('BTFL', '2025.12.5', 46),
    null,
    { variant: { variant: 'BTFL' } },
  ]) {
    assert.equal(evaluateSensorCompatibility(bad).verified, false);
  }
  // Confirm motor authorization list was not widened
  assert.deepEqual(APPROVED_FIRMWARE.map((e) => `${e.firmware}/${e.api}`), ['4.5.0/1.46', '4.5.1/1.46', '4.5.2/1.46', '4.5.3/1.46', '4.5.4/1.46', '4.5.5/1.46', '2025.12.5/1.47']);
  pass('read-only firmware/API compatibility gate verifies only 4.5.0-4.5.5/1.46 and 2025.12.5/1.47 and leaves motor authorization untouched');
}

console.log('ALL OK');
