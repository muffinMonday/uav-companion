// Aircraft preview, MSP and polling: the three read-only requests (attitude, mixer config, board alignment), their decoders, and the controller's
// handling against the SYNTHETIC flight controller: priority, suspension during motor activity, unsupported and malformed answers, historical
// identity after a disconnect, and no write other than allowlisted reads and the guarded motor frames. No hardware, no browser.
import assert from 'node:assert/strict';
import { ALLOWED_REQUESTS, DECODERS, MspError, decode, encodeRequest, isAllowedRequestFrame } from '../src/preflight/msp-codec.js';
import { parseMotorFrame } from '../src/benchtest/motor-control.js';
import { EXPECTED_POSITIONS } from '../src/benchtest/constants.js';
import { STATE } from '../src/benchtest/state-machine.js';
import { makeHarness } from './bench-helpers.mjs';

const pass = (t) => console.log('PASS  ' + t);
const le16 = (v) => [v & 0xff, (v >> 8) & 0xff];

// ---- ids and decoders (ids and layouts checked against Betaflight 4.5.0, 4.5.5 and 2025.12.5, docs/MOTOR_DIAGNOSTICS_MSP_COMPARISON.md section 9)
assert.deepEqual([ALLOWED_REQUESTS.MSP_BOARD_ALIGNMENT_CONFIG, ALLOWED_REQUESTS.MSP_MIXER_CONFIG, ALLOWED_REQUESTS.MSP_ATTITUDE], [38, 42, 108]);
for (const n of ['MSP_BOARD_ALIGNMENT_CONFIG', 'MSP_MIXER_CONFIG', 'MSP_ATTITUDE']) { const f = encodeRequest(n); assert.ok(isAllowedRequestFrame(f)); assert.equal(f.length, 6); }
assert.deepEqual(decode('MSP_ATTITUDE', Uint8Array.from([...le16(-125 & 0xffff), ...le16(300), ...le16(359)])), { rollDeci: -125, pitchDeci: 300, headingDeg: 359 });
assert.deepEqual(decode('MSP_BOARD_ALIGNMENT_CONFIG', Uint8Array.from([...le16(180), ...le16(-90 & 0xffff), ...le16(45)])), { rollDeg: 180, pitchDeg: -90, yawDeg: 45 });
assert.deepEqual(decode('MSP_MIXER_CONFIG', Uint8Array.from([3, 1])), { mixerMode: 3, yawMotorsReversed: true });
assert.deepEqual(decode('MSP_MIXER_CONFIG', Uint8Array.from([3, 0])), { mixerMode: 3, yawMotorsReversed: false });
for (const [n, len] of [['MSP_ATTITUDE', 6], ['MSP_BOARD_ALIGNMENT_CONFIG', 6], ['MSP_MIXER_CONFIG', 2]]) {
  for (let k = 0; k < len; k++) assert.throws(() => decode(n, new Uint8Array(k)), (e) => e instanceof MspError && e.code === 'short-payload');
}
const sx = new Uint8Array(16 + 0 + 5 + 4).fill(0); sx[4] = 0x05; assert.equal(decode('MSP_STATUS_EX', Uint8Array.from([...sx])).sensors, 5, 'the sensors bit field is read from STATUS_EX');
assert.ok(!Object.keys(ALLOWED_REQUESTS).some((k) => /SET|ERASE|WRITE|REBOOT|4WAY|PASSTHROUGH/.test(k)));
pass('the three new read requests encode as payload-free reads; decoders read signed values and fail closed on short payloads');

// ---- every frame this app wrote is an allowlisted read or a guarded motor frame
const writesOk = (h) => h.t.sent.every((b) => isAllowedRequestFrame(b) || parseMotorFrame(b) !== null);
const count = (h, id) => h.t.sent.filter((b) => isAllowedRequestFrame(b) && b[4] === id).length;
const ATT = ALLOWED_REQUESTS.MSP_ATTITUDE;

// ---- attitude and configuration observation in readiness
{
  const h = await makeHarness({ fc: { attitude: { rollDeci: 123, pitchDeci: -45, headingDeg: 270 }, sensors: 4, boardAlignment: { rollDeg: 0, pitchDeg: 0, yawDeg: 90 }, yawMotorsReversed: true, mixerMode: 3 } });
  await h.toReadiness(); await h.adv(1500);
  const a = h.c.view().aircraft;
  assert.deepEqual([a.attitude.rollDeg, a.attitude.pitchDeg, a.attitude.headingDeg], [12.3, -4.5, 270]);
  assert.equal(a.attitudePoll.state, 'active'); assert.equal(a.sensors, 4);
  assert.deepEqual([a.config.status, a.config.mixerMode, a.config.yawMotorsReversed], ['done', 3, true]); assert.deepEqual(a.config.boardAlignment, { rollDeg: 0, pitchDeg: 0, yawDeg: 90 });
  assert.equal(a.identityCurrent, true); assert.equal(a.epoch, 1);
  assert.ok(a.attitude.ageMs >= 0 && a.attitude.ageMs < 1000);
  assert.ok(count(h, ATT) >= 20 && count(h, ATT) <= 30, `attitude is read at about 18 Hz in the USB-only readiness step (${count(h, ATT)} reads in 1.5 s)`);
  assert.ok(writesOk(h));
  assert.ok(!JSON.stringify(h.c.view()).includes('11111111'), 'the view never carries the raw UID');
  const fc = h.c.view().identity.fcFingerprint; assert.match(fc, /^[0-9a-f]{12}$/);
  pass('readiness reads attitude at about 18 Hz plus mixer and board alignment; the view has a short derived id and no raw UID; only allowlisted reads were written');
}

// ---- suspension: no attitude read while motors run, while stopping, during the zero check or safe-state initialization
{
  const h = await makeHarness();
  await h.toReadiness(); h.c.proceed();
  const mark = () => count(h, ATT);
  const n0 = mark(); let sawSafe = 0;
  for (let i = 0; i < 30; i++) { const s0 = h.state(), c0 = mark(); await h.adv(50); if (s0 === STATE.SAFE_STATE_INIT && h.state() === STATE.SAFE_STATE_INIT) { sawSafe++; assert.equal(mark(), c0, 'none during the safe-state initialization'); } }
  assert.ok(sawSafe > 0, 'the safe-state initialization was observed'); assert.equal(h.state(), STATE.SAFETY_CHECKLIST);
  await h.adv(500); assert.ok(mark() > n0, 'it resumes in the checklist step');
  const { CHECKLIST_ITEMS } = await import('../src/benchtest/constants.js');
  for (const i of CHECKLIST_ITEMS) h.c.setChecklistItem(i.key, true); h.c.confirmChecklist(1000);
  await h.adv(500); const n1 = mark(); assert.ok(n1 > n0);
  h.c.declareBatteryConnected();
  let sawZero = 0, sawPowered = 0;
  for (let i = 0; i < 180 && h.state() !== STATE.MOTOR_READY; i++) {
    const s0 = h.state(), c0 = mark(); await h.adv(50);
    if (s0 === STATE.READY_TO_CONNECT_POWER && h.state() === s0) { sawPowered++; assert.equal(mark(), c0, 'none once the battery is declared connected'); }
    if (s0 === STATE.POWERED_ZERO_VERIFICATION && h.state() === s0) { sawZero++; assert.equal(mark(), c0, 'none during the powered zero check'); }
  }
  assert.ok(sawPowered > 0 && sawZero > 0); assert.equal(h.state(), STATE.MOTOR_READY);
  const n2 = mark();
  await h.adv(2000); assert.ok(mark() > n2, 'it resumes, slowly, when a motor can be chosen');
  const gapReady = (() => { const t0 = mark(); return t0; })();
  h.c.selectMotor(0); h.c.confirmTarget(0); h.c.startMotor(1000);
  const n3 = mark(); await h.adv(1800); assert.equal(h.state(), STATE.RUNNING); assert.equal(mark(), n3, 'none while a motor runs');
  assert.equal(h.c.view().aircraft.attitudePoll.state, 'paused'); assert.match(h.c.view().aircraft.attitudePoll.reason, /motor runs/);
  await h.adv(3500); assert.equal(h.state(), STATE.VERIFYING_STOP); assert.equal(mark(), n3, 'none while the stop is verified');
  await h.finishStopProof(EXPECTED_POSITIONS[0]); assert.equal(h.state(), STATE.MOTOR_READY);
  const n4 = mark(); await h.adv(2000); assert.ok(mark() > n4, 'it resumes after the verified stop');
  assert.ok(writesOk(h)); assert.deepEqual(h.caps().completedMotors, [0], 'the completion record is the machine’s, untouched by the preview');
  void gapReady;
  pass('attitude polling is suspended during safe-state init, the powered zero check, a running motor and stop verification, and resumes afterwards');
}

// ---- it must never delay a safety read: telemetry keeps its cadence and no extra fault appears
{
  const h = await makeHarness({ fc: { attitude: { rollDeci: 5, pitchDeci: 5, headingDeg: 5 } } });
  await h.toMotorReady();
  const tel0 = count(h, ALLOWED_REQUESTS.MSP_MOTOR_TELEMETRY), att0 = count(h, ATT);
  await h.adv(5000);
  assert.equal(h.state(), STATE.MOTOR_READY, h.faultReason());
  const tel = count(h, ALLOWED_REQUESTS.MSP_MOTOR_TELEMETRY) - tel0, att = count(h, ATT) - att0;
  assert.ok(att < tel / 3, `with the battery connected attitude (${att} in 5 s) is far rarer than telemetry (${tel})`);
  assert.ok(h.c.view().telemetryAgeMs < 200, 'telemetry stays fresh');
  pass('with attitude polling on, telemetry stays fresh and there is no fault');
}

// ---- unsupported and malformed answers degrade gracefully and never block the workflow
{
  const h = await makeHarness({ fc: { rejected: ['MSP_ATTITUDE'] } });
  await h.toReadiness(); await h.adv(2000);
  const a = h.c.view().aircraft; assert.equal(a.attitude, null); assert.equal(a.attitudePoll.state, 'unsupported');
  assert.ok(count(h, ATT) <= 2, 'an FC that rejects the request is not asked again and again');
  assert.equal(h.caps().canProceed, true, 'the diagnostic workflow is not blocked');
  const h2 = await makeHarness({ fc: { attitude: { rollDeci: 5000, pitchDeci: 0, headingDeg: 0 } } });
  await h2.toReadiness(); await h2.adv(2000);
  assert.equal(h2.c.view().aircraft.attitude, null, 'an out-of-range reading is never shown'); assert.equal(h2.c.view().aircraft.attitudePoll.state, 'unavailable'); assert.equal(h2.caps().canProceed, true);
  const h3 = await makeHarness({ fc: { silent: ['MSP_ATTITUDE', 'MSP_MIXER_CONFIG', 'MSP_BOARD_ALIGNMENT_CONFIG'] } });
  await h3.toReadiness(); await h3.adv(8000);
  const a3 = h3.c.view().aircraft; assert.equal(a3.attitude, null); assert.equal(a3.config.mixerMode, null); assert.ok(['done', 'reading'].includes(a3.config.status));
  assert.equal(h3.caps().canProceed, true);
  const h4 = await makeHarness({ fc: { variant: 'INAV' } });
  await h4.toReadiness(); await h4.adv(500);
  assert.equal(h4.c.view().aircraft.config.status, 'unsupported', 'configuration reads are made only for Betaflight');
  assert.equal(count(h4, ALLOWED_REQUESTS.MSP_MIXER_CONFIG), 0);
  const h5 = await makeHarness({ fc: { rejected: ['MSP_MIXER_CONFIG', 'MSP_BOARD_ALIGNMENT_CONFIG'] } });
  await h5.toReadiness(); await h5.adv(500);
  const c5 = h5.c.view().aircraft.config; assert.deepEqual([c5.mixerMode, c5.boardAlignment, c5.status], [null, null, 'done']); assert.ok(c5.errors.MSP_MIXER_CONFIG);
  pass('rejected, out-of-range, silent and non-Betaflight answers leave attitude and configuration unavailable without blocking the workflow');
}

// ---- disconnect: values stay as the last connection's, polling and timers stop; a new connection starts a new epoch
{
  const h = await makeHarness();
  await h.toReadiness(); await h.adv(800);
  const before = count(h, ATT); const epoch = h.c.view().aircraft.epoch;
  h.t.disconnect('cable pulled'); await h.adv(500);
  assert.equal(h.state(), STATE.DISCONNECTED);
  const v = h.c.view(); assert.equal(v.aircraft.identityCurrent, true, 'identity of the last connection is still there (marked historical by the panel)'); assert.equal(v.caps.transportAvailable, false);
  await h.adv(3000); assert.equal(count(h, ATT), before, 'no read after the connection is gone');
  assert.equal(h.clock.timers.length, 0, 'no timer is left running');
  const t2 = (await import('../src/benchtest/mock-bench-fc.js')).benchFcTransport({ target: 'OTHER' });
  const seen = []; const unsub = h.c.subscribe(() => { const a = h.c.view(); seen.push([a.aircraft.epoch, a.aircraft.identityCurrent, a.escScan.channels.every((c) => c.state === 'waiting')]); });
  const p = h.c.connect(t2); await p; unsub();
  const first = seen.find((x) => x[0] === epoch + 1);
  assert.ok(first, 'a new epoch was announced'); assert.equal(first[1], false, 'the earlier aircraft is not shown as this one while the new one is being read'); assert.equal(first[2], true, 'ESC data of the earlier connection is cleared');
  await p; await h.adv(800); assert.equal(h.c.view().aircraft.identityCurrent, true); assert.equal(h.c.view().identity.targetName, 'OTHER');
  h.c.dispose(); await h.adv(100); assert.equal(h.clock.timers.length, 0);
  pass('after a disconnect nothing is polled and no timer lingers; a new connection starts a new epoch and the old aircraft is not shown as the new one');
}

// ---- no attitude read while the ESCs are read or restored (the FC speaks 4-way, not MSP, then re-proves zero), and the scan completes normally
{
  const h = await makeHarness({ fourway: {} });
  await h.toReadyToPower(); h.c.declareBatteryConnected();
  let sawScan = 0, sawRestore = 0;
  for (let i = 0; i < 600 && h.state() !== STATE.MOTOR_READY; i++) {
    const s0 = h.state(), c0 = count(h, ATT); await h.adv(25);
    if (s0 === STATE.ESC_IDENTIFICATION && h.state() === s0) { sawScan++; assert.equal(count(h, ATT), c0, 'no attitude read during the ESC identification'); }
    if (s0 === STATE.POST_SCAN_RESTORE && h.state() === s0) { sawRestore++; assert.equal(count(h, ATT), c0, 'none while normal control is restored'); }
  }
  assert.equal(h.state(), STATE.MOTOR_READY); assert.ok(sawRestore > 0, 'the restore step was observed'); void sawScan;
  assert.equal(h.c.view().escScan.channels.filter((c) => c.state === 'identified').length, 4, 'ESC results are available progressively from the controller view');
  pass('attitude is not read during ESC identification or the restore, and the scan completes as before');
}
