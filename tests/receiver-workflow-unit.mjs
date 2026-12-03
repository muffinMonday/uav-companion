// Aircraft diagnostics Phase 3 (Receiver Diagnostics):
//  - Stage B guided live receiver input workflow (safety gate, tx-link, Roll/Pitch/Yaw/Throttle, AUX, Report)
//  - Correct channel movement (never auto-advances), wrong channel mapping, ambiguous movement, static failsafe values,
//    static non-zero throttle with failsafe clear, zero channels, AUX switches, Retry, Skip, Back, Interruption
//  - Delayed, out-of-order and cross-epoch telemetry rejection
//  - Troubleshooting report evidence & safety wording
//  - Shared USB ownership, single in-flight MSP request, polling cleanup, timeouts/dropouts, disconnect/reconnect,
//    browser backgrounding, armed-state interruption, Motor Bench handoff, and static no-write/no-claim checks
// Synthetic fixtures only; no real hardware or motor output.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWED_REQUESTS, isAllowedRequestFrame } from '../src/preflight/msp-codec.js';
import { WebSerialTransport } from '../src/preflight/transport.js';
import { mockFcTransport } from '../src/preflight/mock-fc.js';
import { COORD, createCoordinator } from '../src/diagnostics/coordinator.js';
import { createSensorPoller } from '../src/diagnostics/poller.js';
import {
  CONFIDENCE,
  analyzeReceiverConfig,
  buildReceiverReport,
} from '../src/diagnostics/receiver-inspect.js';
import { createReceiverWorkflow } from '../src/diagnostics/receiver-workflow.js';
import { STATE, makeHarness } from './bench-helpers.mjs';

const pass = (t) => console.log('PASS  ' + t);
const tick = (n = 4) => new Promise((r) => { let i = 0; const f = () => (++i >= n ? r() : setImmediate(f)); setImmediate(f); });

const statusOk = { armingDisableFlags: 0, sensors: 0x21 };
const statusRxFailsafe = { armingDisableFlags: 0x04, sensors: 0x21 };
const statusBoxFailsafe = { armingDisableFlags: 0x10, sensors: 0x21 };

function makeInspection(over = {}) {
  return analyzeReceiverConfig({
    identity: {
      api: { protocol: 0, major: 1, minor: 47, text: '1.47' },
      variant: { variant: 'BTFL' },
      version: { text: '2025.12.5', versionString: '2025.12.5', calver: true },
      status: 'complete',
    },
    reads: {
      MSP_STATUS_EX: { ok: true, value: statusOk },
      MSP_FEATURE_CONFIG: { ok: true, value: { raw: 1 << 3 } },
      MSP_RX_CONFIG: { ok: true, value: { serialProvider: 9, maxcheck: 1900, midrc: 1500, mincheck: 1050, rxMinUsec: 885, rxMaxUsec: 2115, spiProtocol: 0 } },
      MSP_CF_SERIAL_CONFIG: { ok: true, value: { ports: [{ identifier: 20, functionMask: 1 }, { identifier: 51, functionMask: 64 }] } },
      MSP_RX_MAP: { ok: true, value: { map: [0, 1, 3, 2, 4, 5, 6, 7] } },
      MSP_BUILD_INFO: { ok: true, value: { buildDate: 'Dec 2 2026', buildTime: '12:00:00', gitRevision: 'abc1234', extraBytes: 2, buildOptions: [4097], buildOptionsStatus: 'present' } },
      MSP_RC: { ok: true, value: { channelCount: 8, channels: [1500, 1500, 1500, 1000, 1000, 1500, 1000, 1000] } },
      ...over,
    },
  });
}

// ---------- 1. Safety gate & full guided flow with correct stick movement (never auto-advances)
{
  const wf = createReceiverWorkflow();
  wf.start(1);
  assert.equal(wf.snapshot().step, 'safety');
  assert.equal(wf.confirmStep().ok, false, 'cannot advance without confirming propellers removed');
  assert.equal(wf.goToStep('roll'), false, 'cannot jump past safety confirmation');
  wf.setPropsConfirmed(true);
  assert.equal(wf.confirmStep().step, 'tx-link');

  // Link check: failsafe clears
  let seq = 0;
  let ts = 100;
  wf.pushStatusSample({ statusEx: statusRxFailsafe, ts: ts += 50, epoch: 1, seq: ++seq });
  assert.equal(wf.snapshot().txLinkState, 'failsafe-active');
  wf.pushStatusSample({ statusEx: statusOk, ts: ts += 50, epoch: 1, seq: ++seq });
  assert.equal(wf.snapshot().txLinkState, 'ready');
  assert.equal(wf.snapshot().step, 'tx-link', 'never auto-advances when failsafe clears');
  assert.equal(wf.confirmStep().step, 'roll');

  // Roll, Pitch, Yaw, Throttle deliberate movements
  const moves = [
    ['roll', [1500, 1500, 1500, 1000, 1000, 1000, 1000, 1000], [1820, 1500, 1500, 1000, 1000, 1000, 1000, 1000]],
    ['pitch', [1500, 1500, 1500, 1000, 1000, 1000, 1000, 1000], [1500, 1180, 1500, 1000, 1000, 1000, 1000, 1000]],
    ['yaw', [1500, 1500, 1500, 1000, 1000, 1000, 1000, 1000], [1500, 1500, 1900, 1000, 1000, 1000, 1000, 1000]],
    ['throttle', [1500, 1500, 1500, 1000, 1000, 1000, 1000, 1000], [1500, 1500, 1500, 1650, 1000, 1000, 1000, 1000]],
  ];
  for (const [axisId, base, moved] of moves) {
    assert.equal(wf.snapshot().step, axisId);
    wf.pushRcSample({ channels: base, ts: ts += 40, epoch: 1, seq: ++seq });
    assert.equal(wf.snapshot().currentAxis.outcome, 'no-response', `${axisId}: baseline alone is no-response`);
    wf.pushRcSample({ channels: moved, ts: ts += 40, epoch: 1, seq: ++seq });
    assert.equal(wf.snapshot().currentAxis.outcome, 'matched', `${axisId}: deliberate move matches expected channel`);
    assert.equal(wf.snapshot().step, axisId, `${axisId}: NEVER auto-advances on channel change`);
    wf.confirmStep();
  }

  // AUX switches
  assert.equal(wf.snapshot().step, 'aux');
  wf.pushRcSample({ channels: [1500, 1500, 1500, 1000, 1000, 1500, 1000, 1000], ts: ts += 40, epoch: 1, seq: ++seq });
  wf.pushRcSample({ channels: [1500, 1500, 1500, 1000, 2000, 1500, 1000, 1000], ts: ts += 40, epoch: 1, seq: ++seq });
  assert.equal(wf.snapshot().aux.outcome, 'observed');
  assert.equal(wf.snapshot().aux.changedChannels.length, 1);
  assert.equal(wf.snapshot().aux.changedChannels[0].label, 'AUX 1');
  assert.equal(wf.confirmStep().step, 'report');

  const rep = buildReceiverReport({ inspection: makeInspection(), guided: wf.snapshot() });
  assert.match(rep.headline, /live stick response observed/i);
  assert.equal(rep.confirmedCount, 0);
  assert.ok(!/safe to fly|safe to arm|ready to fly/i.test(JSON.stringify(rep)));
  pass('Guided workflow: safety gate, all 4 sticks matched without auto-advance, AUX switch observed, clean report');
}

// ---------- 2. Wrong channel mapping & ambiguous dual-axis movement
{
  const wf = createReceiverWorkflow();
  wf.start(2);
  wf.setPropsConfirmed(true);
  wf.confirmStep(); // tx-link
  wf.pushStatusSample({ statusEx: statusOk, ts: 100, epoch: 2, seq: 1 });
  wf.confirmStep(); // roll

  // User asked to move Roll, but Pitch (index 1) responds
  wf.pushRcSample({ channels: [1500, 1500, 1500, 1000, 1000, 1000, 1000, 1000], ts: 140, epoch: 2, seq: 2 });
  wf.pushRcSample({ channels: [1500, 1900, 1500, 1000, 1000, 1000, 1000, 1000], ts: 180, epoch: 2, seq: 3 });
  assert.equal(wf.snapshot().currentAxis.outcome, 'wrong-channel');
  assert.equal(wf.snapshot().currentAxis.observedIndex, 1);
  assert.equal(wf.snapshot().currentAxis.observedLabel, 'Pitch');
  wf.confirmStep(); // pitch

  // Ambiguous: both Pitch and Yaw move by ~400 us
  wf.pushRcSample({ channels: [1500, 1500, 1500, 1000, 1000, 1000, 1000, 1000], ts: 220, epoch: 2, seq: 4 });
  wf.pushRcSample({ channels: [1500, 1900, 1850, 1000, 1000, 1000, 1000, 1000], ts: 260, epoch: 2, seq: 5 });
  assert.equal(wf.snapshot().currentAxis.outcome, 'ambiguous');
  // Retry clears baseline and succeeds cleanly
  wf.retryStep();
  wf.pushRcSample({ channels: [1500, 1500, 1500, 1000, 1000, 1000, 1000, 1000], ts: 300, epoch: 2, seq: 6 });
  wf.pushRcSample({ channels: [1500, 1850, 1500, 1000, 1000, 1000, 1000, 1000], ts: 340, epoch: 2, seq: 7 });
  assert.equal(wf.snapshot().currentAxis.outcome, 'matched');
  wf.confirmStep(); // yaw -> Skip
  wf.skipStep(); // throttle -> Skip
  wf.skipStep(); // aux -> Skip
  wf.skipStep(); // report

  const snap = wf.snapshot();
  assert.equal(snap.axes[2].outcome, 'skipped');
  assert.equal(snap.axes[3].outcome, 'skipped');
  assert.equal(snap.aux.outcome, 'skipped');
  const rep = buildReceiverReport({ inspection: makeInspection(), guided: snap });
  assert.ok(rep.findings.some((f) => f.id === 'channel-mapping-mismatch' && f.confidence === CONFIDENCE.CONFIRMED_MISMATCH));
  pass('Guided workflow: detects wrong channel mapping, ambiguous dual-axis move, Retry reset, and Skip semantics');
}

// ---------- 3. Failsafe interpretation: static failsafe values & static non-zero throttle NEVER prove active link
{
  const wf = createReceiverWorkflow();
  wf.start(3);
  wf.setPropsConfirmed(true);
  wf.confirmStep(); // tx-link
  wf.pushStatusSample({ statusEx: statusRxFailsafe, ts: 100, epoch: 3, seq: 1 });
  wf.confirmStep(); // roll

  // Even if channel 0 changes while RX_FAILSAFE is active, it MUST NOT report matched!
  wf.pushRcSample({ channels: [1500, 1500, 1500, 885, 1000, 1000, 1000, 1000], ts: 140, epoch: 3, seq: 2 });
  wf.pushRcSample({ channels: [1900, 1500, 1500, 885, 1000, 1000, 1000, 1000], ts: 180, epoch: 3, seq: 3 });
  assert.equal(wf.snapshot().currentAxis.outcome, 'failsafe-active', 'RX_FAILSAFE prevents crediting channel changes as live');

  // BOXFAILSAFE also blocks crediting
  wf.pushStatusSample({ statusEx: statusBoxFailsafe, ts: 220, epoch: 3, seq: 4 });
  wf.pushRcSample({ channels: [1100, 1500, 1500, 1000, 1000, 1000, 1000, 1000], ts: 260, epoch: 3, seq: 5 });
  assert.equal(wf.snapshot().currentAxis.outcome, 'failsafe-active');

  // Now failsafe clears: static values (including non-zero throttle 1350 and centred 1500) still yield no-response!
  wf.pushStatusSample({ statusEx: statusOk, ts: 300, epoch: 3, seq: 6 });
  for (let i = 0; i < 6; i++) {
    wf.pushRcSample({ channels: [1500, 1500, 1500, 1350, 1000, 1000, 1000, 1000], ts: 340 + i * 40, epoch: 3, seq: 7 + i });
  }
  assert.equal(wf.snapshot().currentAxis.outcome, 'no-response', 'static centred sticks & non-zero throttle never prove live response');

  // Zero channels -> unavailable
  wf.retryStep();
  wf.pushRcSample({ channels: [], channelCount: 0, ts: 600, epoch: 3, seq: 20 });
  assert.equal(wf.snapshot().currentAxis.outcome, 'unavailable');

  // AUX with only 4 channels -> unavailable
  wf.goToStep('aux');
  wf.pushRcSample({ channels: [1500, 1500, 1500, 1000], channelCount: 4, ts: 640, epoch: 3, seq: 21 });
  assert.equal(wf.snapshot().aux.outcome, 'unavailable');
  pass('Failsafe interpretation: RX_FAILSAFE/BOXFAILSAFE, static values, non-zero throttle, and 0/4-channel limits handled honestly');
}

// ---------- 4. Delayed, out-of-order & cross-epoch telemetry rejection + Interruption
{
  const wf = createReceiverWorkflow();
  wf.start(5);
  wf.setPropsConfirmed(true);
  wf.confirmStep(); // tx-link
  wf.pushStatusSample({ statusEx: statusOk, ts: 100, epoch: 5, seq: 10 });
  wf.confirmStep(); // roll

  assert.equal(wf.pushRcSample({ channels: [1500, 1500, 1500, 1000], ts: 200, epoch: 5, seq: 11 }), true);
  // Cross-epoch rejected
  assert.equal(wf.pushRcSample({ channels: [2000, 1500, 1500, 1000], ts: 240, epoch: 4, seq: 12 }), false);
  // Out-of-order seq rejected
  assert.equal(wf.pushRcSample({ channels: [2000, 1500, 1500, 1000], ts: 250, epoch: 5, seq: 9 }), false);
  // Backwards timestamp rejected
  assert.equal(wf.pushRcSample({ channels: [2000, 1500, 1500, 1000], ts: 150, epoch: 5, seq: 13 }), false);
  assert.equal(wf.snapshot().droppedOutOfOrder, 3);
  assert.equal(wf.snapshot().currentAxis.outcome, 'no-response', 'rejected stale samples did not trigger matched');

  // Interruption preserves prior state and blocks further samples
  wf.interrupt('armed');
  assert.equal(wf.snapshot().interrupted, true);
  assert.equal(wf.snapshot().currentAxis.outcome, 'interrupted');
  assert.equal(wf.pushRcSample({ channels: [1900, 1500, 1500, 1000], ts: 300, epoch: 5, seq: 14 }), false);
  pass('Delayed, cross-epoch, out-of-order telemetry is rejected and interruption freezes workflow state');
}

// ---------- 5. Troubleshooting report example case (SBUS + no Serial RX UART + verified firmware + no live response)
{
  const insp = makeInspection({
    MSP_RX_CONFIG: { ok: true, value: { serialProvider: 2, maxcheck: 1900, midrc: 1500, mincheck: 1050, rxMinUsec: 885, rxMaxUsec: 2115, spiProtocol: 0 } },
    MSP_CF_SERIAL_CONFIG: { ok: true, value: { ports: [{ identifier: 20, functionMask: 1 }] } },
    MSP_BUILD_INFO: { ok: true, value: { buildOptions: [4097, 4103], buildOptionsStatus: 'present' } },
  });
  const wf = createReceiverWorkflow();
  wf.start(1);
  wf.setPropsConfirmed(true);
  wf.confirmStep();
  wf.pushStatusSample({ statusEx: statusOk, ts: 100, epoch: 1, seq: 1 });
  wf.confirmStep(); // roll
  wf.pushRcSample({ channels: [1500, 1500, 1500, 1000, 1000, 1000, 1000, 1000], ts: 140, epoch: 1, seq: 2 });
  wf.confirmStep(); // pitch -> skip rest
  wf.skipStep(); wf.skipStep(); wf.skipStep(); wf.skipStep();
  const rep = buildReceiverReport({ inspection: insp, guided: wf.snapshot() });
  assert.match(rep.headline, /Receiver input not detected/);
  const facts = Object.fromEntries(rep.summaryFacts.map((f) => [f.label, f.value]));
  assert.equal(facts['Configured protocol'], 'SBUS');
  assert.equal(facts['Serial RX UART'], 'None enabled');
  assert.match(facts['Firmware protocol support'], /Verified compiled/);
  assert.equal(facts['Live channel response'], 'Not observed');
  assert.equal(rep.findings[0].id, 'no-serial-rx-uart');
  assert.equal(rep.findings[0].confidence, CONFIDENCE.CONFIRMED_MISMATCH);
  assert.match(rep.findings[0].suggestedAction, /Betaflight Configurator/);
  pass('Troubleshooting report produces exact evidence-based SBUS / missing UART summary and suggested action');
}

// ---------- 6. USB coordinator, single in-flight poller, dropouts, armed interruption, disconnect/reconnect & Motor Bench handoff
{
  const h = await makeHarness();
  const co = createCoordinator();
  await co.connect(h.t);
  await tick();

  // Verify single in-flight request & poller cleanup
  const acq = await co.acquire('receiver');
  assert.equal(acq.ok, true);
  let samples = 0;
  let interruptedReason = null;
  const wf = createReceiverWorkflow();
  wf.start(acq.lease.epoch);
  wf.setPropsConfirmed(true);
  wf.confirmStep(); // tx-link
  const poller = createSensorPoller({
    lease: acq.lease,
    onSample(s) {
      samples++;
      if (s.name === 'MSP_STATUS_EX') wf.pushStatusSample({ statusEx: s.value, ts: s.ts, epoch: s.epoch, seq: s.seq });
      if (s.name === 'MSP_RC') wf.pushRcSample({ channels: s.value.channels, channelCount: s.value.channelCount, ts: s.ts, epoch: s.epoch, seq: s.seq });
    },
    onInterrupted(r) { interruptedReason = r; wf.interrupt(r); },
  });
  poller.configure([
    { name: 'MSP_STATUS_EX', priority: 1, intervalMs: 40 },
    { name: 'MSP_RC', priority: 2, intervalMs: 25 },
  ]);
  poller.start();
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(samples >= 2, 'poller delivered MSP_STATUS_EX and MSP_RC samples');
  // Competing module cannot acquire while receiver holds lease
  assert.equal((await co.acquire('sensors')).code, 'busy', 'no competing MSP reader can acquire lease');

  // Armed state revokes lease and stops poller immediately!
  h.fc.inject.armed = true;
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(interruptedReason, 'armed', 'armed state interrupted poller');
  assert.equal(poller.isRunning(), false, 'poller stopped on armed');
  assert.equal(acq.lease.active, false, 'lease revoked on armed');
  assert.equal(wf.snapshot().interrupted, true, 'workflow marked interrupted on armed');
  h.fc.inject.armed = false;

  // Browser backgrounding stops lease
  const acq2 = await co.acquire('receiver');
  assert.equal(acq2.ok, true);
  co.interrupt('hidden');
  assert.equal(acq2.lease.active, false);
  assert.equal(acq2.lease.endedBecause, 'hidden');

  // Channel dropout / timeout backoff
  const tDrop = mockFcTransport({ silent: ['MSP_RC'] }, { delayMs: 0 });
  const coDrop = createCoordinator({ sessionOpts: { timeoutMs: 25, retries: 0 } });
  await coDrop.connect(tDrop);
  const { lease: dropLease } = await coDrop.acquire('receiver');
  let rcState = 'idle';
  const pDrop = createSensorPoller({
    lease: dropLease,
    onStreamState(name, st) { if (name === 'MSP_RC') rcState = st; },
  });
  pDrop.configure([{ name: 'MSP_RC', priority: 2, intervalMs: 20 }]);
  pDrop.start();
  await new Promise((r) => setTimeout(r, 320));
  pDrop.stop();
  const stDrop = pDrop.stats().MSP_RC;
  assert.ok(stDrop.dropouts >= 5, `recorded timeouts as dropouts (${stDrop.dropouts})`);
  assert.equal(rcState, 'not-answering', 'backs off to not-answering after 5 timeouts');
  dropLease.release();
  await coDrop.disconnect();

  // Motor Bench handoff: Receiver -> Motor Bench -> Bench Disconnect -> Reconnect -> Receiver
  const hand = await co.beginMotorBench();
  assert.equal(hand.ok, true);
  assert.equal(co.view().state, COORD.MOTOR_OWNED);
  assert.equal((await co.acquire('receiver')).code, 'motor-owned', 'cannot acquire receiver lease while Motor Bench owns USB');
  await h.c.connect(hand.transport);
  await h.adv(300);
  assert.equal(h.state(), STATE.READ_ONLY_READINESS);
  co.motorOwnerChanged(h.state());
  assert.equal(co.returnFromMotorBench().ok, false);
  await h.c.disconnect();
  co.motorOwnerChanged(h.state());
  assert.equal(co.returnFromMotorBench().ok, true);
  assert.equal((await co.reconnect()).ok, true);
  await tick();
  const acqAfter = await co.acquire('receiver');
  assert.equal(acqAfter.ok, true, 'receiver lease works again after Motor Bench round trip');
  acqAfter.lease.release();
  assert.equal(h.sentMotorFrames().length, 0, 'zero motor commands ever sent');
  assert.ok(h.t.sent.every((b) => isAllowedRequestFrame(b)), 'every frame sent was an allowlisted read');
  await co.disconnect();
  pass('USB & safety: single lease, armed interruption, backgrounding, dropout backoff, Motor Bench round trip, zero writes');
}

// ---------- 7. Static safety & claim wording check for Receiver Diagnostics modules
{
  const ROOT = fileURLToPath(new URL('../', import.meta.url));
  const rxFiles = ['receiver-inspect.js', 'receiver-workflow.js', 'receiver-ui.js'].map((f) => path.join(ROOT, 'src/diagnostics', f));
  const CLAIM = /safe to fly|safe to arm|ready to fly|airworth(?!iness)|certified|guarantee|receiver is bound|binding succeeded/i;
  for (const f of rxFiles) {
    const raw = fs.readFileSync(f, 'utf8');
    const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).map((l) => l.replace(/(^|[^:'"`])\/\/.*$/, '$1')).join('\n');
    const strings = [...stripped.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)].map((m) => m[2]).filter((s) => s.length > 3);
    for (const s of strings) {
      assert.ok(!CLAIM.test(s) || /never (?:declares|claim)|not prove|does not/i.test(s), `${path.basename(f)} has unsupported claim wording: ${s.slice(0, 90)}`);
    }
    assert.ok(!/MSP_SET_|MSP_EEPROM|MSP_REBOOT|SET_MOTOR|\b214\b|setInterval|localStorage|sessionStorage|fetch\s*\(/i.test(stripped), `${path.basename(f)} violates read-only static rules`);
  }
  assert.ok(Object.values(ALLOWED_REQUESTS).every((id) => id !== 214 && id !== 245 && id !== 250 && id !== 68));
  pass('Static check: Receiver Diagnostics modules contain no writes, timers, storage, network, or unsupported safety/binding claims');
}
void WebSerialTransport;

console.log('ALL OK');
