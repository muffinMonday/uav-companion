// Aircraft diagnostics Phase 2: MSP decoder fixtures, version/API gates, empty-reply handling, sensor presence flags.
// Every fixture byte sequence matches AIRCRAFT_DIAGNOSTICS_PHASE0_RESEARCH.md section 9. Synthetic only; no hardware.
import assert from 'node:assert/strict';
import { ALLOWED_REQUESTS, ALLOW_EMPTY_RESPONSE, MspError, MspParser, decode, encodeRequest, encodeResponseV1, isAllowedRequestFrame } from '../src/preflight/msp-codec.js';
import { ReadOnlySession } from '../src/preflight/session.js';
import { MockTransport } from '../src/preflight/transport.js';
import { mockFcTransport } from '../src/preflight/mock-fc.js';
import { COORD, createCoordinator } from '../src/diagnostics/coordinator.js';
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
  assert.equal(evaluateSensorCompatibility(id('BTFL', '2026.6.2', 48)).verified, true, 'BTFL 2026.6.2 / 1.48');
  // Unverified pairs fail closed
  for (const bad of [
    id('BTFL', '4.4.3', 45),
    id('BTFL', '4.5.6', 46),
    id('BTFL', '4.5.5', 47),
    id('BTFL', '2026.6.2', 47),
    id('BTFL', '2026.6.2', 49),
    id('BTFL', '2026.6.1', 48),
    id('BTFL', '2026.6.3', 48),
    id('BTFL', '2025.12.5', 48),
    id('INAV', '2026.6.2', 48),
    id('INAV', '4.5.5', 46),
    id('BTFL', '2025.12.5', 46),
    null,
    { variant: { variant: 'BTFL' } },
  ]) {
    assert.equal(evaluateSensorCompatibility(bad).verified, false);
  }
  // Confirm motor authorization list holds exactly the reviewed pairs
  assert.deepEqual(APPROVED_FIRMWARE.map((e) => `${e.firmware}/${e.api}`), ['4.5.0/1.46', '4.5.1/1.46', '4.5.2/1.46', '4.5.3/1.46', '4.5.4/1.46', '4.5.5/1.46', '2025.12.5/1.47', '2026.6.2/1.48']);
  pass('read-only firmware/API compatibility gate verifies only 4.5.0-4.5.5/1.46, 2025.12.5/1.47 and 2026.6.2/1.48; the motor list matches the same reviewed pairs');
}

// ---------- 8. Realistic Betaflight 2025.12.5 / API 1.47 CalVer & malformed identity payloads
{
  const ctx47 = { apiMajor: 1, apiMinor: 47 };
  const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
  // Full PString payload: [25, 12, 5, 9, ...'2025.12.5']
  const calFull = decode('MSP_FC_VERSION', Uint8Array.from([25, 12, 5, 9, ...ascii('2025.12.5')]), ctx47);
  assert.deepEqual([calFull.calver, calFull.text, calFull.versionString, calFull.stringMatches], [true, '2025.12.5', '2025.12.5', true]);
  assert.equal(evaluateSensorCompatibility({ api: { major: 1, minor: 47 }, variant: { variant: 'BTFL' }, version: calFull }).verified, true);

  // PString with trailing NUL byte inside length: still strips NUL and verifies exact 2025.12.5
  const calNul = decode('MSP_FC_VERSION', Uint8Array.from([25, 12, 5, 10, ...ascii('2025.12.5'), 0]), ctx47);
  assert.deepEqual([calNul.text, calNul.versionString, calNul.stringMatches], ['2025.12.5', '2025.12.5', true]);
  assert.equal(evaluateSensorCompatibility({ api: { major: 1, minor: 47 }, variant: { variant: 'BTFL' }, version: calNul }).verified, true);

  // 3-byte CalVer payload (no PString): valid with API 1.47 context
  const cal3 = decode('MSP_FC_VERSION', Uint8Array.from([25, 12, 5]), ctx47);
  assert.deepEqual([cal3.calver, cal3.text, cal3.versionString], [true, '2025.12.5', null]);
  assert.equal(evaluateSensorCompatibility({ api: { major: 1, minor: 47 }, variant: { variant: 'BTFL' }, version: cal3 }).verified, true);

  // Pre-release PString (2025.12.5-RC1) must NOT match exact 2025.12.5 (fail closed as unverified)
  const calRc = decode('MSP_FC_VERSION', Uint8Array.from([25, 12, 5, 13, ...ascii('2025.12.5-RC1')]), ctx47);
  const rcEval = evaluateSensorCompatibility({ api: { major: 1, minor: 47 }, variant: { variant: 'BTFL' }, version: calRc });
  assert.deepEqual([rcEval.verified, rcEval.status], [false, 'unverified']);

  // Malformed truncated PString (declares 9 bytes, only 2 bytes follow) -> throws short-payload
  assert.throws(
    () => decode('MSP_FC_VERSION', Uint8Array.from([25, 12, 5, 9, 0x32, 0x30]), ctx47),
    (e) => e instanceof MspError && e.code === 'short-payload',
  );

  // Version decoded without API context (calver: false, text: '25.12.5', no versionString) is treated as incomplete, not mislabelled unsupported
  const misdecoded = decode('MSP_FC_VERSION', Uint8Array.from([25, 12, 5]), {});
  assert.equal(misdecoded.text, '25.12.5');
  const misEval = evaluateSensorCompatibility({ api: { major: 1, minor: 47 }, variant: { variant: 'BTFL' }, version: misdecoded });
  assert.deepEqual([misEval.verified, misEval.status, misEval.missingFields], [false, 'incomplete', ['version']]);

  // Distinct compatibility statuses: identifying, incomplete (names missing fields + error codes), transport-error, unverified
  const incApi = evaluateSensorCompatibility({
    api: null, variant: { variant: 'BTFL' }, version: calFull,
    errors: { api: { code: 'timeout' }, variant: null, version: null },
    status: 'incomplete',
  });
  assert.deepEqual([incApi.verified, incApi.status, incApi.missingFields, incApi.fieldErrors], [false, 'incomplete', ['api'], { api: 'timeout' }]);
  assert.ok(/MSP API version/i.test(incApi.reason) && /timeout/i.test(incApi.reason) && /Retry identification/i.test(incApi.reason));

  const txErr = evaluateSensorCompatibility({
    api: null, variant: null, version: null,
    errors: { api: { code: 'transport-closed' }, variant: null, version: null },
    status: 'transport-error',
  });
  assert.deepEqual([txErr.verified, txErr.status], [false, 'transport-error']);

  const iding = evaluateSensorCompatibility({
    api: null, variant: null, version: null,
    errors: { api: { code: 'timeout' }, variant: null, version: null },
    status: 'retrying', attempts: 1, maxAttempts: 3,
  });
  assert.deepEqual([iding.verified, iding.status], [false, 'identifying']);
  assert.ok(/Retrying/i.test(iding.label));

  pass('realistic API 1.47 CalVer payloads, malformed PString rejection, and distinct identifying/incomplete/transport-error/unverified states');
}

// ---------- 9. Coordinator identity retry, per-field errors, cancellation, stale discard, reconnect, concurrency = 1
{
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
  const fastCoord = () => createCoordinator({
    identityRetryDelaysMs: [15, 25],
    sessionOpts: { timeoutMs: 20, retries: 0 },
  });

  // 9a. Transient timeout on MSP_API_VERSION (pass 1) while 3-byte CalVer [25,12,5] answered -> pass 2 recovers API 1.47 AND re-reads MSP_FC_VERSION with CalVer ctx + strictly 1 request in flight
  {
    let apiCalls = 0, activeReplyWaiters = 0, maxConcurrent = 0;
    const t = new MockTransport((id) => {
      if (id === 1) { // MSP_API_VERSION
        apiCalls++;
        return apiCalls === 1 ? null : encodeResponseV1(1, [0, 1, 47]);
      }
      if (id === 2) return encodeResponseV1(2, ascii('BTFL'));
      if (id === 3) return encodeResponseV1(3, [25, 12, 5]); // 3-byte CalVer reply
      return null;
    }, { delayMs: 4 });
    const origWrite = t._write.bind(t);
    t._write = (bytes) => {
      const prevLen = t.sent.length;
      const before = activeReplyWaiters;
      // Track replies still in flight: if a second write happens while a prior response is still pending, maxConcurrent > 1.
      const res = origWrite(bytes);
      if (t.sent.length > prevLen && !(bytes[4] === 1 && apiCalls === 1)) {
        activeReplyWaiters = before + 1;
        if (activeReplyWaiters > maxConcurrent) maxConcurrent = activeReplyWaiters;
      }
      return res;
    };
    const origEmit = t._emitData.bind(t);
    t._emitData = (bytes) => { activeReplyWaiters = Math.max(0, activeReplyWaiters - 1); origEmit(bytes); };

    const co = fastCoord();
    const r = await co.connect(t);
    assert.equal(r.ok, true);
    assert.equal(co.view().identityStatus, 'retrying', 'pass 1 partial timeout enters bounded retrying state');
    assert.equal(co.view().identity.errors.api.code, 'timeout', 'per-field error records timeout');
    assert.equal(co.view().identity.variant.variant, 'BTFL', 'variant preserved across retry');
    // Wait for automatic retry pass 2
    await sleep(70);
    const v = co.view();
    assert.equal(v.identityStatus, 'complete', 'automatic bounded retry recovered complete identity');
    assert.equal(v.identity.api.text, '1.47');
    assert.equal(v.identity.version.calver, true, 'MSP_FC_VERSION re-read with API 1.47 CalVer context');
    assert.equal(v.identity.version.text, '2025.12.5');
    assert.deepEqual(v.identity.errors, { api: null, variant: null, version: null });
    assert.equal(evaluateSensorCompatibility(v.identity).verified, true);
    assert.equal(maxConcurrent, 1, 'no concurrent MSP requests during connect and retry');
    await co.disconnect();
    pass('transient API timeout followed by valid response recovers via bounded retry, re-decodes 3-byte CalVer, with strictly 1 MSP request in flight');
  }

  // 9b. Persistent timeout exhausts bounded auto-retries -> incomplete + manual retryIdentity() recovers + no sensitive identifiers in errors
  {
    let allowApi = false;
    const t = new MockTransport((id) => {
      if (id === 1) return allowApi ? encodeResponseV1(1, [0, 1, 47]) : null;
      if (id === 2) return encodeResponseV1(2, ascii('BTFL'));
      if (id === 3) return encodeResponseV1(3, [25, 12, 5, 9, ...ascii('2025.12.5')]);
      return null;
    });
    const co = fastCoord();
    await co.connect(t);
    await sleep(160);
    const stuck = co.view();
    assert.equal(stuck.identityStatus, 'incomplete', 'auto-retry stops after bounded attempts');
    assert.equal(stuck.canRetryIdentity, true, 'manual Retry identification offered after auto-retry exhaustion');
    assert.equal(stuck.identity.attempts, 3, 'bounded to 1 initial + 2 retries');
    assert.deepEqual(stuck.identity.errors, { api: { code: 'timeout' }, variant: null, version: null });
    assert.equal(JSON.stringify(stuck.identity.errors).includes('11111111'), false, 'no sensitive identifiers in errors');
    const sentBeforeWait = t.sent.length;
    await sleep(60);
    assert.equal(t.sent.length, sentBeforeWait, 'no further automatic requests after retry budget exhausted');

    // FC becomes ready -> manual retryIdentity() recovers
    allowApi = true;
    const retryRes = await co.retryIdentity();
    assert.equal(retryRes.ok, true);
    assert.equal(retryRes.complete, true);
    assert.equal(co.view().identityStatus, 'complete');
    assert.equal(evaluateSensorCompatibility(co.view().identity).verified, true);
    await co.disconnect();
    pass('bounded auto-retry stops cleanly, exposes missing field and error code, and manual retryIdentity() recovers');
  }

  // 9c. Malformed responses (truncated PString, NUL variant, fc-rejected, unsupported-by-build) fail without auto-retry spam
  {
    const tMal = new MockTransport((id) => {
      if (id === 1) return encodeResponseV1(1, [0, 1, 47]);
      if (id === 2) return encodeResponseV1(2, [0, 0, 0, 0]); // non-printable NUL variant -> malformed-response
      if (id === 3) return encodeResponseV1(3, [25, 12, 5, 9, 0x32, 0x30]); // truncated PString -> short-payload
      return null;
    });
    const co = fastCoord();
    await co.connect(tMal);
    const v = co.view();
    assert.equal(v.identityStatus, 'incomplete', 'deterministic malformed replies stop immediately without retry spam');
    assert.deepEqual(v.identity.errors, { api: null, variant: { code: 'malformed-response' }, version: { code: 'short-payload' } });
    const evalMal = evaluateSensorCompatibility(v.identity);
    assert.deepEqual([evalMal.verified, evalMal.status, evalMal.missingFields], [false, 'incomplete', ['variant', 'version']]);
    assert.equal(tMal.sent.filter((f) => f[4] === 3).length, 1, 'short-payload is not auto-retried');
    await co.disconnect();
    pass('malformed variant/version payloads fail closed with per-field MSP error codes and no auto-retry spam');
  }

  // 9d. Cancellation on disconnect, browser backgrounding (interrupt), module switch (cancelIdentityRetry), acquire(), and Motor Bench; stale replies discarded across epochs
  {
    let delayApi = true;
    let delayedSend = null;
    const t = new MockTransport((id) => {
      if (id === 1) {
        if (delayApi) return null; // timeout pass 1
        return encodeResponseV1(1, [0, 1, 47]);
      }
      if (id === 2) return encodeResponseV1(2, ascii('BTFL'));
      if (id === 3) return encodeResponseV1(3, [25, 12, 5, 9, ...ascii('2025.12.5')]);
      if (id === 119) return encodeResponseV1(119, [0, 1]); // MSP_BOXIDS
      if (id === 150) return encodeResponseV1(150, [250, 0, 0, 0, 0x21, 0, 0, 0, 0, 0, 0, 10, 0, 3, 0, 0, 32, 0, 0, 0, 0, 0]); // MSP_STATUS_EX disarmed
      return null;
    });

    // Cancel on interrupt('hidden') (backgrounding)
    const co1 = fastCoord();
    await co1.connect(t);
    assert.equal(co1.view().identityStatus, 'retrying');
    const sentAtHide = t.sent.length;
    co1.interrupt('hidden');
    assert.equal(co1.view().identityStatus, 'incomplete');
    await sleep(60);
    assert.equal(t.sent.length, sentAtHide, 'browser backgrounding cancels pending identity retry');
    await co1.disconnect();

    // Cancel on module switch (cancelIdentityRetry)
    const co2 = fastCoord();
    await co2.connect(t);
    assert.equal(co2.view().identityStatus, 'retrying');
    const sentAtSwitch = t.sent.length;
    co2.cancelIdentityRetry();
    assert.equal(co2.view().identityStatus, 'incomplete');
    await sleep(60);
    assert.equal(t.sent.length, sentAtSwitch, 'module switch cancels pending identity retry');

    // Retry refused while active lease is held (never competes with polling)
    const acq = await co2.acquire('flight-sensors');
    assert.equal(acq.ok, true);
    const busyRetry = await co2.retryIdentity();
    assert.deepEqual([busyRetry.ok, busyRetry.code], [false, 'busy'], 'retryIdentity refused while module lease is active');
    acq.lease.release();

    // Retry refused while Motor Bench owns link
    const hand = await co2.beginMotorBench();
    assert.equal(hand.ok, true);
    const motorRetry = await co2.retryIdentity();
    assert.deepEqual([motorRetry.ok, motorRetry.code], [false, 'motor-owned'], 'retryIdentity refused while Motor Bench owns link');
    co2.motorOwnerChanged('DISCONNECTED');
    assert.equal(co2.returnFromMotorBench().ok, true);

    // Reconnect after Motor Bench return succeeds and reads fresh identity
    delayApi = false;
    const re = await co2.reconnect();
    assert.equal(re.ok, true);
    assert.equal(co2.view().identityStatus, 'complete');
    assert.equal(evaluateSensorCompatibility(co2.view().identity).verified, true);
    await co2.disconnect();

    // Stale delayed identity reply arriving after disconnect is discarded (never pollutes disconnected state)
    const tSlow = new MockTransport((id) => {
      if (id === 1) {
        delayedSend = () => tSlow._emitData(encodeResponseV1(1, [0, 1, 47]));
        return null;
      }
      return null;
    });
    const co3 = createCoordinator({ identityRetryDelaysMs: [10], sessionOpts: { timeoutMs: 200, retries: 0 } });
    const connP = co3.connect(tSlow);
    await sleep(10);
    await co3.disconnect();
    if (delayedSend) delayedSend();
    await connP;
    assert.equal(co3.view().state, COORD.DISCONNECTED);
    assert.equal(co3.view().identity, null, 'late reply after disconnect never writes stale identity');

    // Unsupported firmware (4.4.3 / 1.45) completes identity cleanly and marks unverified (no retry offered)
    const tOld = mockFcTransport({ firmware: '4.4.3', api: '1.45' });
    const co4 = fastCoord();
    await co4.connect(tOld);
    const oldView = co4.view();
    assert.equal(oldView.identityStatus, 'complete');
    assert.equal(oldView.canRetryIdentity, false, 'unsupported firmware does not offer retry');
    const oldCompat = evaluateSensorCompatibility(oldView.identity);
    assert.deepEqual([oldCompat.verified, oldCompat.status], [false, 'unverified']);
    await co4.disconnect();
    pass('retries cancel on backgrounding/module switch/disconnect/Motor Bench, refuse during active lease, ignore stale replies, and distinguish unsupported firmware');
  }
}

console.log('ALL OK');
