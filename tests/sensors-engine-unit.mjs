// Aircraft diagnostics Phase 2: unit tests for the read-only poller, sensor metrics, provenance classification, and guided workflow.
// Synthetic fixtures only; no browser, no WebGL, no real hardware.
import assert from 'node:assert/strict';
import { createCoordinator } from '../src/diagnostics/coordinator.js';
import { createSensorPoller } from '../src/diagnostics/poller.js';
import {
  FINDING_STATUS,
  PROVENANCE,
  TILT_STEPS,
  analyzeAccelerometer,
  analyzeAltitude,
  analyzeGps,
  analyzeGyroscope,
  classifyAltitudeProvenance,
  evaluateHeightExercise,
  evaluateTiltStep,
  projectRelativeMeters,
  summarizeRotationSamples,
} from '../src/diagnostics/sensor-metrics.js';
import { MAX_SAMPLES, STAGE_STATE, createSensorWorkflow } from '../src/diagnostics/sensor-workflow.js';
import { parseSensorsMask, SENSOR_BITS } from '../src/diagnostics/sensor-compat.js';
import { mockFcTransport } from '../src/preflight/mock-fc.js';

const pass = (t) => console.log('PASS  ' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 1. Poller: priority, one-in-flight, unsupported disables stream, backoff, armed/hidden/disconnect interruption
{
  const t = mockFcTransport({ sensors: SENSOR_BITS.ACC | SENSOR_BITS.GYRO | SENSOR_BITS.BARO, unsupported: ['MSP_RAW_GPS'] });
  const co = createCoordinator();
  assert.equal((await co.connect(t)).ok, true);
  const { ok, lease } = await co.acquire('sensors');
  assert.equal(ok, true);

  const samples = [];
  const states = [];
  const interrupted = [];
  const poller = createSensorPoller({
    lease,
    onSample: (s) => samples.push(s),
    onStreamState: (name, st) => states.push([name, st]),
    onInterrupted: (r) => interrupted.push(r),
  });
  poller.configure([
    { name: 'MSP_STATUS_EX', priority: 1, intervalMs: 60 },
    { name: 'MSP_RAW_IMU', priority: 2, intervalMs: 30 },
    { name: 'MSP_RAW_GPS', priority: 3, intervalMs: 40 },
  ]);
  poller.start();
  await sleep(160);
  poller.stop();

  assert.ok(samples.some((s) => s.name === 'MSP_STATUS_EX'), 'status stream collected');
  assert.ok(samples.some((s) => s.name === 'MSP_RAW_IMU'), 'IMU stream collected');
  assert.ok(!samples.some((s) => s.name === 'MSP_RAW_GPS'), 'unsupported GPS produced no samples');
  assert.ok(states.some(([n, s]) => n === 'MSP_RAW_GPS' && s === 'unsupported'), 'unsupported stream marked unsupported');
  const gpsSent = t.sent.filter((f) => f[4] === 106).length;
  assert.equal(gpsSent, 1, 'unsupported stream is disabled immediately and never retried');
  assert.equal(interrupted.length, 0);
  // No motor frames ever sent
  assert.ok(t.sent.every((f) => f[4] !== 214), 'no motor write sent');

  // Armed detection interrupts immediately and revokes lease (D-3)
  t.fc.armed = true;
  poller.start();
  await sleep(120);
  assert.equal(poller.isRunning(), false, 'poller stopped when FC armed');
  assert.equal(lease.active, false, 'lease revoked on arming');
  assert.equal(interrupted[0], 'armed');

  // Re-acquire when disarmed, then test hidden-tab interruption
  t.fc.armed = false;
  const acq2 = await co.acquire('sensors');
  assert.equal(acq2.ok, true);
  const int2 = [];
  const poller2 = createSensorPoller({ lease: acq2.lease, onInterrupted: (r) => int2.push(r) });
  poller2.configure([{ name: 'MSP_RAW_IMU', priority: 2, intervalMs: 25 }]);
  poller2.start();
  await sleep(40);
  co.interrupt('hidden');
  await sleep(60);
  assert.equal(poller2.isRunning(), false, 'poller stopped on hidden-tab interrupt');
  assert.equal(int2[0], 'hidden');
  const sentAfterHide = t.sent.length;
  await sleep(80);
  assert.equal(t.sent.length, sentAfterHide, 'no polling continues after hidden-tab interruption');

  // Timeout backoff (5 consecutive timeouts -> not-answering)
  const tSilent = mockFcTransport({ silent: ['MSP_ALTITUDE'] }, { delayMs: 1 });
  const co2 = createCoordinator();
  await co2.connect(tSilent);
  const { lease: lSilent } = await co2.acquire('sensors');
  // Patch session timeout via fast transport test using a tiny fake lease
  let failCalls = 0;
  const fakeLease = {
    active: true, epoch: 7, endedBecause: null,
    async request() { failCalls++; const e = new Error('timeout'); e.code = 'timeout'; throw e; },
    async readStatus() { return { ok: true, status: { sensors: 0x21 } }; },
  };
  const backStates = [];
  const pBack = createSensorPoller({ lease: fakeLease, onStreamState: (n, s) => backStates.push([n, s]) });
  pBack.configure([{ name: 'MSP_ALTITUDE', priority: 2, intervalMs: 20 }]);
  pBack.start();
  await sleep(320);
  pBack.stop();
  assert.ok(failCalls >= 5 && failCalls <= 7, `backed off after 5 timeouts (${failCalls} calls)`);
  assert.ok(backStates.some(([n, s]) => n === 'MSP_ALTITUDE' && s === 'not-answering'), 'marked not-answering');
  lSilent.release();
  await co2.disconnect();
  await co.disconnect();
  pass('poller: serialized priority polling, unsupported disables stream, backoff after 5 timeouts, armed and hidden-tab interruption stop all traffic');
}

// ---------- 2. Accelerometer & Gyroscope metrics
{
  // Accelerometer stationary + tilts
  const accSamples = Array.from({ length: 30 }, (_, i) => ({ ts: i * 50, acc: [-10 + (i % 3) - 1, 5 + (i % 2), 2048 + (i % 5) - 2] }));
  const baseAtt = { rollDeg: 0, pitchDeg: 0, headingDeg: 0 };
  const tiltResults = [
    evaluateTiltStep(TILT_STEPS[0], baseAtt, { rollDeg: 1, pitchDeg: 25, headingDeg: 0 }, [-10, 5, 2048], [850, 5, 1850], true),
    evaluateTiltStep(TILT_STEPS[1], baseAtt, { rollDeg: -1, pitchDeg: -24, headingDeg: 0 }, [-10, 5, 2048], [-820, 5, 1860], true),
    evaluateTiltStep(TILT_STEPS[2], baseAtt, { rollDeg: -22, pitchDeg: 0, headingDeg: 0 }, [-10, 5, 2048], [-10, -760, 1890], true),
    evaluateTiltStep(TILT_STEPS[3], baseAtt, { rollDeg: 23, pitchDeg: 1, headingDeg: 0 }, [-10, 5, 2048], [-10, 780, 1880], true),
    evaluateTiltStep(TILT_STEPS[4], baseAtt, { rollDeg: 1, pitchDeg: -1, headingDeg: 0 }, [-10, 5, 2048], [-10, 5, 2048], true),
  ];
  assert.ok(tiltResults.every((r) => r.directional === 'consistent'), 'all 5 tilt directions matched');
  const aRes = analyzeAccelerometer(accSamples, { accPresent: true, tiltResults, nowMs: 1500 });
  assert.equal(aRes.status, FINDING_STATUS.COMPLETED);
  assert.equal(aRes.unit, 'filtered counts (unscaled)');
  assert.ok(aRes.magnitudeMedianCounts > 2040 && aRes.magnitudeMedianCounts < 2055);
  assert.ok(aRes.limitations.some((l) => /not raw ADC/i.test(l)));
  assert.ok(!/healthy|faulty|safe to fly/i.test(JSON.stringify(aRes)));

  // Wrong tilt direction -> review-recommended
  const badTilt = evaluateTiltStep(TILT_STEPS[0], baseAtt, { rollDeg: 0, pitchDeg: -25, headingDeg: 0 }, [-10, 5, 2048], [-800, 5, 1850], true);
  assert.equal(badTilt.directional, 'inconsistent');
  const aReview = analyzeAccelerometer(accSamples, { accPresent: true, tiltResults: [badTilt] });
  assert.equal(aReview.status, FINDING_STATUS.REVIEW);

  // Missing ACC
  const aUnavail = analyzeAccelerometer([], { accPresent: false });
  assert.equal(aUnavail.status, FINDING_STATUS.UNAVAILABLE);

  // Gyroscope stationary + rotation (kept distinct from attitude)
  const gyroSamples = Array.from({ length: 40 }, (_, i) => ({ ts: i * 50, gyro: [1 + (i % 3) - 1, -2, 0] }));
  const rotCheck = summarizeRotationSamples([{ gyro: [0, 0, 0] }, { gyro: [120, -45, 30] }], [{ rollDeg: 0, pitchDeg: 0 }, { rollDeg: 35, pitchDeg: 5 }], { userConfirmed: true });
  assert.equal(rotCheck.peakGyroCounts, 120);
  assert.equal(rotCheck.attitudeSpanDeg, 35);
  const gRes = analyzeGyroscope(gyroSamples, { gyroPresent: true, rotationCheck: rotCheck, nowMs: 2000 });
  assert.equal(gRes.status, FINDING_STATUS.COMPLETED);
  assert.equal(gRes.unit, 'filtered counts (unscaled)');
  assert.ok(gRes.findings.some((f) => /separate processed attitude change 35/.test(f)));
  assert.equal(analyzeGyroscope([], { gyroPresent: false }).status, FINDING_STATUS.UNAVAILABLE);
  pass('accelerometer and gyroscope metrics use unscaled filtered counts, separate gyro from attitude, flag tilt mismatches, and never claim healthy/faulty');
}

// ---------- 3. Altitude provenance (D-1 & B-1), discontinuity separation, height-change exercise
{
  const baroAndGps = parseSensorsMask(SENSOR_BITS.ACC | SENSOR_BITS.GYRO | SENSOR_BITS.BARO | SENSOR_BITS.GPS, 47);
  const baroOnly = parseSensorsMask(SENSOR_BITS.ACC | SENSOR_BITS.GYRO | SENSOR_BITS.BARO, 47);
  const noAlt = parseSensorsMask(SENSOR_BITS.ACC | SENSOR_BITS.GYRO, 47);

  // No baro & no gps
  assert.equal(classifyAltitudeProvenance({ sensors: noAlt, altitudeCm: 0 }).provenance, PROVENANCE.NONE);
  // GPS fix matching MSP_ALTITUDE -> likely GPS MSL
  const pGps = classifyAltitudeProvenance({ sensors: baroAndGps, gps: { fix: true, altitudeM: 42 }, altitudeCm: 4210 });
  assert.equal(pGps.provenance, PROVENANCE.LIKELY_GPS_MSL);
  assert.equal(pGps.barometerTestEligible, false);
  // GPS fix active, value differs -> ambiguous
  const pAmb = classifyAltitudeProvenance({ sensors: baroAndGps, gps: { fix: true, altitudeM: 120 }, altitudeCm: 15 });
  assert.equal(pAmb.provenance, PROVENANCE.AMBIGUOUS_GPS_ACTIVE);
  assert.equal(pAmb.barometerTestEligible, false);
  // Baro present, no GPS fix -> probable relative baro, STILL barometerTestEligible=false per B-1!
  const pBaro = classifyAltitudeProvenance({ sensors: baroOnly, gps: null, altitudeCm: 35 });
  assert.equal(pBaro.provenance, PROVENANCE.PROBABLE_BARO_RELATIVE);
  assert.equal(pBaro.barometerTestEligible, false, 'B-1: do not assume barometer-specific test eligibility when altitude_source is unreadable via MSP');
  // Calibrating plateau
  const pCal = classifyAltitudeProvenance({ sensors: baroOnly, gps: null, altitudeCm: 0, zeroPlateauMs: 3000 });
  assert.equal(pCal.provenance, PROVENANCE.PROBABLE_BARO_CALIBRATING);

  // Source-switch discontinuity (e.g. GPS fix pops in and jumps 0.1 m -> 42.0 m) MUST NOT inflate physical variation!
  const altSamples = [
    ...Array.from({ length: 20 }, (_, i) => ({ ts: i * 100, altitudeCm: 10 + (i % 3), varioCmS: 0, provenance: PROVENANCE.PROBABLE_BARO_RELATIVE, sourceSwitch: false, jump: false })),
    { ts: 2000, altitudeCm: 4200, varioCmS: 0, provenance: PROVENANCE.LIKELY_GPS_MSL, sourceSwitch: true, jump: true },
    ...Array.from({ length: 5 }, (_, i) => ({ ts: 2100 + i * 100, altitudeCm: 4205, varioCmS: 0, provenance: PROVENANCE.LIKELY_GPS_MSL, sourceSwitch: false, jump: false })),
  ];
  const altRes = analyzeAltitude(altSamples, { sensors: baroAndGps, nowMs: 2600 });
  assert.equal(altRes.status, FINDING_STATUS.REVIEW, 'source switch + jump flagged for review');
  assert.equal(altRes.stats.jumps, 1);
  assert.equal(altRes.stats.sourceSwitches, 1);
  assert.ok(altRes.stats.stdDevM < 0.05, `continuous segment SD (${altRes.stats.stdDevM} m) is unaffected by the 42 m source-switch jump`);
  assert.equal(altRes.barometerSpecificTest.status, FINDING_STATUS.UNAVAILABLE, 'barometer-specific stability verdict stays unavailable per B-1');

  // Optional height-change exercise
  const ex = evaluateHeightExercise({
    referenceCm: 20,
    raisedSamples: [{ altitudeCm: 95 }, { altitudeCm: 100 }, { altitudeCm: 105 }],
    loweredSamples: [{ altitudeCm: 24 }, { altitudeCm: 22 }, { altitudeCm: 20 }],
  });
  assert.equal(ex.completed, true);
  assert.equal(ex.riseM, 0.8);
  assert.equal(ex.returnOffsetM, 0.02);
  pass('altitude provenance separates GPS/baro discontinuities from physical variation, keeps B-1 barometer test unavailable, and evaluates height exercise');
}

// ---------- 4. GPS relative displacement, fix gating, no Rescue Ready claims
{
  const p = projectRelativeMeters(135210000, 1038198000, 135210900, 1038198000);
  assert.ok(p.northM > 9 && p.northM < 11 && Math.abs(p.eastM) < 0.1, `~10 m north (${p.northM} m)`);

  // No-fix samples: ZERO plotted points, insufficient-data (not failure)
  const noFix = Array.from({ length: 10 }, (_, i) => ({ ts: i * 200, fix: false, positionValid: false, numSat: 3, latE7: 123456789, lonE7: -987654321, altitudeM: 15, altitudeClipped: false, pdopCenti: 9999, freshUpdate: false, stale: false }));
  const gNoFix = analyzeGps(noFix, { gpsPresent: true, nowMs: 2000 });
  assert.equal(gNoFix.status, FINDING_STATUS.INSUFFICIENT);
  assert.equal(gNoFix.relativePoints.length, 0, 'never plots coordinates without a valid fix');
  assert.ok(gNoFix.findings.some((f) => /not indicate a hardware fault/i.test(f)));

  // Valid fix mixed with stale & no-fix samples
  const mixed = [
    { ts: 0, fix: false, positionValid: false, numSat: 2, latE7: 999999999, lonE7: 999999999, altitudeM: 0, altitudeClipped: true, pdopCenti: 9999, freshUpdate: true, stale: false },
    { ts: 200, fix: true, positionValid: true, numSat: 10, latE7: 135210000, lonE7: 1038198000, altitudeM: 15, altitudeClipped: false, pdopCenti: 120, freshUpdate: true, stale: false },
    { ts: 400, fix: true, positionValid: true, numSat: 11, latE7: 135210090, lonE7: 1038198000, altitudeM: 16, altitudeClipped: false, pdopCenti: 115, freshUpdate: true, stale: false },
    { ts: 600, fix: true, positionValid: true, numSat: 11, latE7: 135250000, lonE7: 1038198000, altitudeM: 16, altitudeClipped: false, pdopCenti: 115, freshUpdate: false, stale: true },
  ];
  const gMix = analyzeGps(mixed, { gpsPresent: true, nowMs: 700 });
  assert.equal(gMix.relativePoints.length, 2, 'only valid, non-stale fix samples are plotted');
  assert.ok(gMix.stats.displacement.maxM < 2, 'outlier stale and no-fix coordinates were excluded');
  assert.ok(!/rescue ready/i.test(gMix.findings.join(' ')));
  assert.equal(analyzeGps([], { gpsPresent: true, unsupported: true }).status, FINDING_STATUS.UNAVAILABLE);
  pass('GPS metrics exclude no-fix and stale samples, compute relative displacement in metres, and never claim hardware fault or GPS Rescue Ready');
}

// ---------- 5. Guided workflow: 4-stage vs 3-stage, skip, revisit, retest, pause, interrupt, physical confirmation, bounded buffers, display zero
{
  // GPS excluded before starting -> 3 stages
  const wf3 = createSensorWorkflow({ includeGps: true, durations: { accelerometer: 1, gyroscope: 1, altitude: 1, gps: 1 } });
  assert.deepEqual(wf3.view().sequence, ['accelerometer', 'gyroscope', 'altitude', 'gps']);
  assert.equal(wf3.setIncludeGps(false), true);
  assert.deepEqual(wf3.view().sequence, ['accelerometer', 'gyroscope', 'altitude']);
  assert.equal(wf3.view().stages.gps.state, STAGE_STATE.EXCLUDED);

  // Full guided flow with GPS enabled
  const wf = createSensorWorkflow({ includeGps: true, durations: { accelerometer: 1, gyroscope: 1, altitude: 1, gps: 1 } });
  wf.updateSensors(parseSensorsMask(SENSOR_BITS.ACC | SENSOR_BITS.GYRO | SENSOR_BITS.BARO | SENSOR_BITS.GPS, 47));
  wf.startWorkflow();
  assert.equal(wf.setIncludeGps(false), false, 'GPS inclusion locked once started');
  assert.equal(wf.view().activeStageId, 'accelerometer');
  assert.equal(wf.view().stage.substep, 'prepare');

  // Begin stationary + exceed MAX_SAMPLES to verify bounded buffer
  wf.beginStationary(0);
  for (let i = 0; i < MAX_SAMPLES + 50; i++) {
    wf.recordSample('MSP_RAW_IMU', { acc: [0, 0, 2048], gyro: [0, 0, 0], mag: [0, 0, 0] }, i * 10);
  }
  assert.equal(wf.view().stage.imuSamples.length, MAX_SAMPLES, 'in-memory trace buffer is bounded to MAX_SAMPLES');
  assert.equal(wf.view().stage.stationaryReady, true);
  // Does NOT auto-advance out of stationary!
  assert.equal(wf.view().stage.substep, 'stationary');

  // Pause and resume
  assert.equal(wf.pauseCollection(6500), true);
  assert.equal(wf.view().stage.paused, true);
  assert.equal(wf.resumeCollection(7000), true);
  assert.equal(wf.view().stage.paused, false);

  // Finish stationary -> enters guided tilt movement (5 steps; requires explicit confirmation each time)
  wf.finishStationary(7100);
  assert.equal(wf.view().stage.substep, 'movement');
  for (let k = 0; k < TILT_STEPS.length; k++) {
    assert.equal(wf.view().stage.substep, 'movement', `does not auto-advance past tilt step ${k}`);
    wf.confirmTiltStep({ nowMs: 7200 + k * 100 });
  }
  assert.equal(wf.view().stage.substep, 'review');
  assert.equal(wf.view().stage.state, STAGE_STATE.REVIEWING);
  wf.continueFromReview();
  assert.equal(wf.view().stages.accelerometer.state, STAGE_STATE.COMPLETED);
  assert.equal(wf.view().activeStageId, 'gyroscope');

  // Revisit completed accelerometer stage -> shows review, does NOT restart measurements!
  wf.openStage('accelerometer');
  assert.equal(wf.view().stage.state, STAGE_STATE.COMPLETED);
  assert.equal(wf.view().stage.substep, 'review');

  // Explicit retest resets it to prepare
  wf.retestStage('accelerometer');
  assert.equal(wf.view().stage.state, STAGE_STATE.PREPARING);
  assert.equal(wf.view().stage.substep, 'prepare');

  // Skip gyroscope -> recorded as SKIPPED, never COMPLETED
  wf.openStage('gyroscope');
  wf.skipStage();
  assert.equal(wf.view().stages.gyroscope.state, STAGE_STATE.SKIPPED);
  assert.equal(wf.view().activeStageId, 'altitude');

  // Altitude display-only zero NEVER alters raw recorded samples
  wf.beginStationary(0);
  for (let i = 0; i < 10; i++) wf.recordSample('MSP_ALTITUDE', { altitudeCm: 250, varioCmS: 0 }, i * 100);
  wf.setAltitudeZero(250);
  assert.equal(wf.view().displayAltitudeM, 0, 'display altitude shifted to 0');
  assert.ok(wf.view().stage.altSamples.every((s) => s.altitudeCm === 250), 'raw recorded altitude samples are untouched by display zero');

  // Interrupt during collection -> interrupted, resumeCollection refused (no silent resume)
  assert.equal(wf.interruptActive('hidden', 1200), true);
  assert.equal(wf.view().stage.state, STAGE_STATE.INTERRUPTED);
  assert.equal(wf.resumeCollection(1500), false, 'interrupted stage cannot silently resume');

  // Missing GPS sensor -> unavailable
  wf.updateSensors(parseSensorsMask(SENSOR_BITS.ACC | SENSOR_BITS.GYRO | SENSOR_BITS.BARO, 47));
  wf.openStage('gps');
  assert.equal(wf.view().stages.gps.state, STAGE_STATE.UNAVAILABLE);
  pass('workflow: 3/4-stage sequence, skip != passed, revisit without repeating, explicit retest, pause, interrupt, physical confirmation, display-only zero, bounded buffers');
}

console.log('ALL OK');
