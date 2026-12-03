// Motor bench test (Phase 3): the controller. It connects the transport, the read-only session, the guarded motor
// boundary, the recovery marker and the state machine. It makes NO safety decision of its own: it reports facts to the
// machine (events and observations) and executes the effects the machine returns (send external 1000, run the sweep,
// clear the marker). The machine is the single authority; the UI reads machine.capabilities().
//
// Time and timers come from an injectable clock so the tests are deterministic. The only timers are setTimeout chains.
// The sweep (ramp, validation, plateau) is driven from the poll loop, which also runs the watchdog.
import { ReadOnlySession } from '../preflight/session.js';
import { evaluateReadiness } from '../preflight/readiness.js';
import { PROTOCOL_NAMES } from '../preflight/versions.js';
import { armedFromStatus } from '../preflight/msp-codec.js';
import { BENCH_TIMINGS, EXPECTED_POSITIONS, MOTOR } from './constants.js';
import { createLiveCollector } from './live-collector.js';
import { buildBenchResult } from './result.js';
import { buildEvidenceExport, buildHistoryRecord, approxBytes } from './history.js';
import { combinedEligibility, createCombinedRecorder, summarizeCombined } from './combined.js';
import { buildAircraftElectronics } from './electronics.js';
import { deleteAll as deleteStoredDiagnostics, listRecords as listStoredDiagnostics, saveRecord as saveStoredDiagnostic, approxSize as storedDiagnosticsSize } from '../aircraft-diag-data.js';
import { APPROVED_FIRMWARE, SYNTHETIC_ALLOWLIST, matchAllowlist } from './allowlist.js';
import { MotorBoundary } from './motor-control.js';
import { fourwayEnabledFor } from './flag.js';
import { deriveFingerprint } from './fingerprint.js';
import { interpretAttitude } from './aircraft/attitude.js';
import { getPerfProbe } from './aircraft/perf.js';
import { createMarkerStore } from './recovery-marker.js';
import { STATE, createMachine } from './state-machine.js';

const MARKER_CLEAR_FAILED_TEXT = 'The recovery marker could not be deleted. Keep the flight battery disconnected: ordinary testing cannot resume until the marker is confirmed removed. Retry the deletion; if it keeps failing, clear this site\'s browser data by hand and reload.';

const realClock = { now: () => Date.now(), mono: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h) };
const n = BENCH_TIMINGS;

export function createBenchController(opts = {}) {
  const clock = opts.clock || realClock;
  const marker = opts.marker || createMarkerStore();
  const lists = opts.allowlist ? { mock: opts.allowlist, real: opts.allowlist } : { mock: SYNTHETIC_ALLOWLIST, real: APPROVED_FIRMWARE };
  const mstatus = marker.status();
  const machine = createMachine({ markerPresent: mstatus === 'present', markerAvailable: mstatus !== 'unavailable', fourway: opts.fourway || fourwayEnabledFor });

  let transport = null, session = null, boundary = null, snapshot = null, boxIds = null, identityKey = null;
  let attestations = {}, fingerprint = null;
  // 4-way identification: fwBusy is true from just before 4-way starts until ordinary MSP has answered again (or the session faulted). While it is true
  // the controller sends NO MSP at all (polling, stop loops and the motor boundary are all gated), because the FC parses 4-way frames, not MSP.
  let fwBusy = false, scanRun = 0, scanAbort = false;
  const fwView = { phase: 'idle', channels: [0, 1, 2, 3].map((i) => ({ channel: i + 1, state: 'waiting' })) };
  let polling = false, loopTimer = null, graceTimer = null, escTimer = null, disposed = false, tickCount = 0;
  let proofRun = 0;
  const obs = { telemetry: null, telemetryAt: null, armed: null, armedAt: null, voltage_cV: null, voltageAt: null, readback: null, lastSendAt: -1, lastAck: null };
  // Passive analysis layer: it only records what the loop already observed. It never feeds back into the machine or the boundary.
  const collector = createLiveCollector({ clockNow: () => clock.now(), mono: typeof clock.mono === 'function' ? () => clock.mono() : undefined });
  const diagStorage = opts.diagStorage; // undefined: the browser's local storage; tests pass an in-memory one
  let resultCache = { version: -1, value: null };
  const inflight = { tel: false, status: false, motor: false, analog: false, att: false };
  const last = { statusAt: -Infinity, analogAt: -Infinity, attAt: -Infinity };
  // Aircraft preview data (read only, observation only). Attitude is the LOWEST priority read: it is requested only in the states listed in
  // ATTITUDE_GAP_MS, only when the session queue is empty at the start of a tick, and after this tick's safety reads in the same queue. It never feeds
  // the machine, the boundary or the sweep. `sessionEpoch` counts fresh connections: identity and ESC data of an older epoch are historical.
  const att = { value: null, at: null, supported: null, failures: 0, disabled: false, sensors: null };
  const aircraftCfg = { status: 'idle', mixerMode: null, yawMotorsReversed: null, boardAlignment: null, errors: {}, readAt: null };
  let sessionEpoch = 0, identityEpoch = -1, cfgRun = 0;
  let sweep = null, combinedTarget = null;
  // the combined four-motor confirmation: samples while it runs, and its finished result (set once, at its stop proof or its abort)
  const combinedRec = createCombinedRecorder();
  let combinedRun = null;
  const notes = { message: '', error: '', markerError: '', proofFailed: false };
  const listeners = new Set();

  const now = () => clock.now();
  const sleep = (ms) => new Promise((r) => clock.setTimeout(r, ms));
  const emit = () => { for (const l of listeners) { try { l(); } catch { /* a UI listener error never touches the safety path */ } } };

  // ---- dispatching and effects
  function dispatch(event, payload = {}) {
    const r = machine.dispatch(event, { ...payload, now: now() });
    for (const fx of r.effects || []) runEffect(fx);
    syncTimers();
    settleTransport();
    analysisAfterDispatch(event, payload, r); // after every effect: the stop path never waits for analysis
    if (!['OBSERVE', 'STOP_SENT', 'STOP_ACKED', 'READBACK', 'ACK_RESULT'].includes(event) || r.effects.length) emit();
    return r;
  }

  // Analysis hooks. Every one is wrapped: a failure here can only lose analysis data.
  function finalizeCombined(end, stopProofComplete, target) {
    try {
      if (combinedRun || !combinedRec.active()) return;
      combinedRun = { result: summarizeCombined({ rec: combinedRec.snapshot(), end, stopProofComplete, targetCommand: target }) };
      combinedRec.clear();
    } catch { /* analysis only */ }
  }
  function analysisAfterDispatch(event, payload, r) {
    try {
      if (machine.state === STATE.LOCKED_FAULT && machine.ctx.fault && machine.ctx.fault.combined === true && combinedRec.active()) finalizeCombined({ completed: false, reason: machine.ctx.fault.reason }, false, combinedTarget);
    } catch { /* analysis only */ }
    try {
      if (!collector.isActive()) return;
      if (event === 'POSITION_REPORTED') collector.setReportedPosition(payload && payload.physical);
      if (event === 'POSITION_REPORTED' && r.ok) { collector.end('completed', { stopProofComplete: true, reportedPosition: payload.physical }); return; }
      const st = machine.state;
      if (st !== STATE.RUNNING && st !== STATE.VERIFYING_STOP) {
        const reason = st === STATE.LOCKED_FAULT && machine.ctx.fault ? machine.ctx.fault.reason : String(event).toLowerCase();
        collector.end('incomplete', { reason, reportedPosition: collector.pendingPosition() });
      }
    } catch { /* analysis never touches the safety path */ }
  }
  function collectSample() {
    try {
      if (!collector.isActive()) return;
      const phase = sweep ? sweep.phase : (machine.state === STATE.VERIFYING_STOP ? 'stop' : null);
      if (!phase) return;
      collector.sample({ phase, commands: boundary ? boundary.commandedValues() : null, readback: obs.readback ? { values: obs.readback.values, at: obs.readback.at, current: obs.readback.requestedAt > obs.lastSendAt } : null,
        telemetry: obs.telemetry, telemetryAt: obs.telemetryAt, armed: obs.armed, armedAt: obs.armedAt, voltage_cV: obs.voltage_cV, voltageAt: obs.voltageAt, ack: obs.lastAck });
    } catch { /* analysis never touches the safety path */ }
  }

  function runEffect(fx) {
    switch (fx.type) {
      case 'stop-and-prove':
        if (fwBusy) { scanAbort = true; break; } // in 4-way mode no zero command can be delivered: the scan finishes by leaving 4-way, then the stop proof runs
        immediateStop(); runStopLoop('proof', true); break;
      case 'start-fourway-scan': runFourWayScan(); break;
      case 'start-restore': runRestore(); break;
      case 'start-stop-proof': immediateStop(); runStopLoop('proof', true); break;
      case 'start-stop-validation': runStopLoop('proof'); break;
      case 'start-safe-state': runStopLoop('safe-state'); break;
      case 'start-sweep': beginSweep(); break;
      case 'clear-marker': { // a verified transition: the machine stays locked until it is told the marker is confirmed absent
        const ok = marker.clear() === true && marker.status() === 'absent';
        notes.markerError = ok ? '' : MARKER_CLEAR_FAILED_TEXT;
        dispatch('MARKER_CLEAR_RESULT', { ok });
        break;
      }
      default: break;
    }
  }

  function syncTimers() {
    const st = machine.state;
    if (st === STATE.POWER_CONNECT_RECONNECT) {
      if (graceTimer === null) {
        graceTimer = clock.setTimeout(() => { graceTimer = null; dispatch('GRACE_EXPIRED'); }, n.reconnectGraceMs + 1);
      }
    } else if (graceTimer !== null) { clock.clearTimeout(graceTimer); graceTimer = null; }
    if (escTimer !== null && st !== STATE.READY_TO_CONNECT_POWER && st !== STATE.POWER_CONNECT_RECONNECT) { clock.clearTimeout(escTimer); escTimer = null; }
  }

  // ---- stop path
  function transportAlive() { return !!(transport && session && !session.closed && !fwBusy && machine.capabilities().transportAvailable); }

  function sendStopTracked() {
    if (!boundary || fwBusy) return false;
    try {
      obs.lastSendAt = now();
      boundary.sendStop().catch(() => {});
      dispatch('STOP_SENT');
      return true;
    } catch { return false; } // refused: the machine has no motor path in this state
  }
  function immediateStop() { if (transportAlive()) sendStopTracked(); }

  async function runStopLoop(goal, alreadySentFirst = false) {
    const id = ++proofRun;
    let skipSend = alreadySentFirst;
    const t0 = now();
    let readbackBusy = false;
    notes.proofFailed = false;
    while (id === proofRun && !disposed) {
      const st = machine.state;
      if (!transportAlive()) return; // no transport: never claim the motor is stopped
      const caps = machine.capabilities(now());
      if (goal === 'safe-state') {
        if (st !== STATE.SAFE_STATE_INIT && st !== STATE.POWER_CONNECT_RECONNECT) return;
        if (caps.proof.attempts >= n.stopMinAttempts && caps.proof.acks >= 1 && caps.proof.readbackOk) {
          const r = dispatch('SAFE_STATE_DONE');
          if (r.ok && st === STATE.POWER_CONNECT_RECONNECT) armEscTimer();
          return;
        }
      } else {
        if (![STATE.VERIFYING_STOP, STATE.LOCKED_FAULT, STATE.STOP_VALIDATION_ONLY, STATE.POWERED_STOP_VALIDATION, STATE.BATTERY_REMOVAL_RECOVERY].includes(st)) return;
        if (caps.proof.complete) return;
      }
      if (now() - t0 > n.stopProofTimeoutMs && !(goal === 'proof' && caps.proof.partsDone)) {
        if (goal === 'safe-state') dispatch('FAULT', { reason: 'safe-state-incomplete' });
        else { notes.proofFailed = true; if (st === STATE.VERIFYING_STOP || st === STATE.POWERED_STOP_VALIDATION) dispatch('FAULT', { reason: 'stop-proof-incomplete' }); else emit(); }
        return;
      }
      const slow = goal === 'proof' && caps.proof.partsDone;
      if (skipSend) skipSend = false; else sendStopTracked(); // a refusal is retried until the timeout
      if (caps.proof.attempts >= n.stopMinAttempts && !caps.proof.partsDone && !readbackBusy && session) {
        readbackBusy = true;
        session.request('MSP_MOTOR').then((v) => { dispatch('READBACK', { values: v.values.slice(0, MOTOR.enabledMotors) }); }).catch(() => { dispatch('READBACK', { values: null }); }).finally(() => { readbackBusy = false; });
      }
      await sleep(slow ? n.stopCadenceMs * 10 : n.stopCadenceMs);
    }
  }

  // ---- ESC identification (read-only 4-way scan) and the proof that ordinary MSP is back. Every decision is the machine's; this only drives I/O.
  const MOTORS_STOPPED = (v) => Array.isArray(v) && v.length === MOTOR.enabledMotors && v.every((x) => x === MOTOR.stopValue);
  async function mspAnswers() { // the strongest available proof that the FC is NOT in 4-way mode: it answers an MSP read
    for (let a = 0; a < 3; a++) { try { if (!session || session.closed) return false; await session.request('MSP_API_VERSION'); return true; } catch { await sleep(200); } }
    return false;
  }
  async function runFourWayScan() {
    const id = ++scanRun;
    scanAbort = false; fwBusy = true; fwView.phase = 'preparing'; fwView.channels = [0, 1, 2, 3].map((i) => ({ channel: i + 1, state: 'waiting' })); emit();
    const finish = async (result, entered) => {
      // restoration is proven by MSP answering, not by 4-way's own exit reply
      const alive = id === scanRun && !disposed && (await mspAnswers());
      if (id !== scanRun || disposed) return;
      if (boundary && typeof boundary.resetParser === 'function') boundary.resetParser();
      fwBusy = false; fwView.phase = 'idle';
      if (machine.state === STATE.ESC_IDENTIFICATION) {
        dispatch(alive ? 'FOURWAY_FINISHED' : 'FOURWAY_UNPROVEN', { result, exitProven: alive, reason: 'fourway-exit-unproven', entered });
      } else if (machine.state === STATE.LOCKED_FAULT) { // the user stopped (or something faulted) during the scan: prove the stop now, or say the link is unusable
        if (alive) runStopLoop('proof', true); else dispatch('TRANSPORT_LOST', { reason: 'fourway-exit-unproven' });
      }
      emit();
    };
    let result = null, entered = false;
    try {
      const [{ FourWayBoundary }, scan] = await Promise.all([import('../fourway/boundary.js'), import('../fourway/scan-result.js')]);
      // let in-flight MSP requests finish, then require the preconditions: every command so far was external 1000, disarmed
      for (let i = 0; i < 40 && Object.values(inflight).some(Boolean); i++) await sleep(25);
      const pre = boundary && MOTORS_STOPPED(boundary.commandedValues()) && obs.armed === false && !Object.values(inflight).some(Boolean);
      if (!pre || scanAbort || id !== scanRun) {
        result = scan.buildScanResult({ reportedCount: null, channels: [], entered: false, exit: { ok: true, reason: 'not entered' }, error: scanAbort ? 'aborted-before-start' : 'preconditions-not-met' });
        return await finish(result, false);
      }
      const fb = new FourWayBoundary({ transport, clock });
      fwView.phase = 'scanning'; emit();
      const ent = await fb.enter();
      entered = ent.ok;
      let raw = [];
      if (ent.ok && !scanAbort && id === scanRun) {
        raw = await fb.identifyAll({
          count: ent.escCount, shouldAbort: () => scanAbort || id !== scanRun,
          onProgress: ({ phase, channel, result: r }) => {
            const c = fwView.channels[channel];
            if (!c) return;
            if (phase === 'init') { c.state = 'connecting'; emit(); } // shown as Reading
            else if (phase === 'channel' && r) { const d = scan.buildScanResult({ channels: [r], entered: true }).channels[channel]; Object.assign(c, { state: d.state === 'identified' ? 'identified' : 'unavailable', family: d.family, version: d.version, target: d.target }); emit(); }
          },
        });
        if (raw.some((r) => r && r.init)) await fb.resetChannels(raw.filter((r) => r && r.init).map((r) => r.channel));
      }
      fwView.phase = 'leaving'; emit();
      const exit = fb.active ? await fb.exit() : { ok: true, reason: 'not entered' };
      result = scan.buildScanResult({ reportedCount: ent.ok ? ent.escCount : null, channels: raw, entered: ent.ok, exit, error: ent.ok ? null : ent.reason });
      const entry = machine.ctx.combo && machine.ctx.combo.entry;
      if (entry && entry.referenceEscFamily) result.warnings.push(...scan.compareToReference(result, entry.referenceEscFamily));
      return await finish(result, entered);
    } catch (e) {
      result = result || { status: 'unavailable', expected: 4, reportedCount: null, channels: [], consistent: null, warnings: ['The scan stopped on an internal error.'], exit: { ok: false, reason: 'error' }, note: 'Retail model cannot be independently verified' };
      return finish(result, entered);
    }
  }
  function tryFinishRestore() { if (machine.state === STATE.POST_SCAN_RESTORE) dispatch('RESTORE_COMPLETE'); }
  // After 4-way: re-read the identity (a different board is a fault), then external 1000 with read-back and valid zero RPM until proven.
  async function runRestore() {
    const id = ++proofRun;
    let ok = false;
    try {
      const names = ['MSP_API_VERSION', 'MSP_FC_VARIANT', 'MSP_FC_VERSION', 'MSP_BOARD_INFO', 'MSP_UID', 'MSP_MOTOR_CONFIG', 'MSP_ADVANCED_CONFIG'];
      const snap = await session.collectSnapshot(names);
      const same = (n, f) => { const a = snapshot && snapshot.reads[n] && snapshot.reads[n].ok ? f(snapshot.reads[n].value) : null; const b = snap.reads[n] && snap.reads[n].ok ? f(snap.reads[n].value) : null; return a !== null && a === b; };
      ok = rawKey(snap) === identityKey && same('MSP_FC_VERSION', (v) => v.text) && same('MSP_FC_VARIANT', (v) => v.variant) && same('MSP_API_VERSION', (v) => v.text) && same('MSP_BOARD_INFO', (v) => v.boardId);
    } catch { ok = false; }
    if (id !== proofRun || disposed) return;
    dispatch('RESTORE_IDENTITY', { ok });
    if (!ok || machine.state !== STATE.POST_SCAN_RESTORE) return;
    let t0 = now(), proven = false, readbackBusy = false;
    immediateStop();
    while (id === proofRun && !disposed) {
      if (machine.state !== STATE.POST_SCAN_RESTORE || !transportAlive()) return;
      const caps = machine.capabilities(now());
      if (caps.proof.partsDone) {
        t0 = now();
        if (!proven) { const r = dispatch('SAFE_STATE_DONE'); proven = r.ok; }
        tryFinishRestore();
        if (machine.state !== STATE.POST_SCAN_RESTORE) return;
      } else if (now() - t0 > n.stopProofTimeoutMs) { dispatch('FAULT', { reason: 'restore-incomplete' }); return; }
      sendStopTracked();
      if (caps.proof.attempts >= n.stopMinAttempts && !caps.proof.partsDone && !readbackBusy && session) {
        readbackBusy = true;
        session.request('MSP_MOTOR').then((v) => { dispatch('READBACK', { values: v.values.slice(0, MOTOR.enabledMotors) }); }).catch(() => { dispatch('READBACK', { values: null }); }).finally(() => { readbackBusy = false; });
      }
      await sleep(caps.proof.partsDone ? n.stopCadenceMs * 10 : n.stopCadenceMs);
    }
  }

  // ---- sweep: ramp, candidate validation, plateau. Driven by the poll loop; every output goes through the boundary.
  function beginCombined() {
    // the common target: the highest plateau command any motor used in its own sweep, never above the cap
    const res = api.analysisResult();
    const plateaus = res ? res.motors.map((m) => m.metrics && m.metrics.plateauCommand).filter((v) => Number.isInteger(v)) : [];
    const target = plateaus.length === MOTOR.enabledMotors ? Math.min(MOTOR.cap, Math.max(...plateaus)) : null;
    combinedRun = null; combinedTarget = target;
    try { combinedRec.begin({ at: now(), voltageBefore_cV: obs.voltage_cV }); } catch { /* analysis only */ }
    sweep = { combined: true, motor: null, phase: 'ramp', value: null, lastChange: now(), settleAt: null, plateauAt: null, startedAt: now(), output: MOTOR.stopValue, target };
  }
  function beginSweep() {
    if (machine.ctx.combined === true) { beginCombined(); return; }
    try { collector.begin({ motor: machine.ctx.selectedMotor, voltageBefore_cV: obs.voltage_cV, voltageBeforeAgeMs: obs.voltageAt === null ? null : now() - obs.voltageAt, expectedPosition: EXPECTED_POSITIONS[machine.ctx.selectedMotor] }); } catch { /* analysis only */ }
    sweep = { motor: machine.ctx.selectedMotor, phase: 'ramp', value: null, lastChange: now(), windowStart: null, threshold: null, plateauAt: null, startedAt: now(), output: MOTOR.stopValue };
  }
  function out(value) {
    obs.lastSendAt = now();
    sweep.output = value; sweep.lastChange = now();
    (sweep.combined ? boundary.sendOutputAll(value) : boundary.sendOutput(sweep.motor, value)).catch(() => {});
  }
  function advanceSweep() {
    if (!sweep) return;
    if (machine.state !== STATE.RUNNING) { sweep = null; return; }
    const t = now();
    if (t - sweep.startedAt > n.runTimeoutMs) { dispatch('TIMEOUT', { reason: 'run-timeout' }); return; }
    if (sweep.combined) { advanceCombined(t); return; }
    const rpm = obs.telemetry && obs.telemetryAt !== null && t - obs.telemetryAt <= n.staleTelemetryFaultMs ? obs.telemetry.motors[sweep.motor] : null;
    const spinning = !!rpm && rpm.rpm > 0;
    const stepUp = () => {
      const next = sweep.value + MOTOR.step;
      if (next > MOTOR.cap) { try { boundary.sendStop().catch(() => {}); } catch { /* machine decides */ } dispatch('RUN_ABORTED', { reason: 'no-stable-rotation-by-cap' }); sweep = null; return; }
      sweep.value = next; sweep.phase = 'ramp'; sweep.windowStart = null; out(next);
    };
    if (sweep.phase === 'ramp') {
      if (sweep.value === null) { sweep.value = MOTOR.startValue; out(sweep.value); return; }
      if (t - sweep.lastChange >= MOTOR.dwellMs) {
        if (spinning) { sweep.phase = 'validate'; sweep.windowStart = t; } else stepUp();
      }
    } else if (sweep.phase === 'validate') {
      if (!spinning) { stepUp(); return; }
      if (t - sweep.windowStart >= MOTOR.candidateValidationMs) {
        sweep.threshold = sweep.value;
        try { collector.setControllerThreshold(sweep.threshold); } catch { /* analysis only */ }
        const target = Math.min(MOTOR.cap, sweep.threshold + MOTOR.plateauOffset);
        sweep.phase = 'plateau'; sweep.plateauAt = t; sweep.value = target; out(target);
      }
    } else if (sweep.phase === 'plateau') {
      if (t - sweep.plateauAt >= Math.min(MOTOR.plateauMs, MOTOR.plateauMaxMs)) {
        try { boundary.sendStop().catch(() => {}); } catch { /* machine decides */ }
        sweep.output = MOTOR.stopValue; sweep.phase = 'done';
        dispatch('RUN_COMPLETE', { result: 'completed' });
        sweep = null;
      }
    }
  }

  // Combined confirmation: all four motors get the same command, stepped by the same cadence up to the common target, held for the
  // plateau time, then external 1000. Every output goes through boundary.sendOutputAll (machine permission, cap 1100).
  function advanceCombined(t) {
    const target = sweep.target;
    if (!Number.isInteger(target) || target < MOTOR.startValue) { dispatch('RUN_ABORTED', { reason: 'combined-no-target' }); sweep = null; return; }
    const fresh = obs.telemetry && obs.telemetryAt !== null && t - obs.telemetryAt <= n.staleTelemetryFaultMs;
    const allTurning = !!fresh && obs.telemetry.motors.length === MOTOR.enabledMotors && obs.telemetry.motors.every((m) => m.rpm > 0);
    if (sweep.phase === 'ramp') {
      if (sweep.value === null) { sweep.value = MOTOR.startValue; out(sweep.value); return; }
      if (t - sweep.lastChange >= MOTOR.dwellMs) {
        if (sweep.value >= target) { sweep.phase = 'settle'; sweep.settleAt = t; }
        else { sweep.value = Math.min(target, sweep.value + MOTOR.step); out(sweep.value); }
      }
    } else if (sweep.phase === 'settle') {
      if (t - sweep.settleAt >= MOTOR.candidateValidationMs) {
        if (!allTurning) { try { boundary.sendStop().catch(() => {}); } catch { /* machine decides */ } dispatch('RUN_ABORTED', { reason: 'combined-not-rotating' }); sweep = null; return; }
        sweep.phase = 'plateau'; sweep.plateauAt = t;
      }
    } else if (sweep.phase === 'plateau') {
      if (t - sweep.plateauAt >= Math.min(MOTOR.plateauMs, MOTOR.plateauMaxMs)) {
        try { boundary.sendStop().catch(() => {}); } catch { /* machine decides */ }
        sweep.output = MOTOR.stopValue; sweep.phase = 'done';
        dispatch('RUN_COMPLETE', { result: 'completed' });
        sweep = null;
      }
    }
  }
  function collectCombinedSample() {
    try { if (sweep && sweep.combined && combinedRec.active()) combinedRec.sample({ at: now(), phase: sweep.phase, cmd: sweep.output, telemetry: obs.telemetry, telemetryAt: obs.telemetryAt, voltage_cV: obs.voltage_cV }); } catch { /* analysis only */ }
  }

  // ---- attitude polling policy (the preview). Minimum gap between readings per state; a state that is not listed never polls.
  // About 18 Hz while only USB power is connected (readiness and the checklist), 4 Hz with the battery connected. The effective rate also adapts to the link:
  // see attitudeGap (round trip) and attitudeTick (telemetry lateness, queue, the next safety tick).
  const ATTITUDE_GAP_MS = { [STATE.READ_ONLY_READINESS]: 55, [STATE.SAFETY_CHECKLIST]: 70, [STATE.MOTOR_READY]: 250 };
  const ATT_RETRY_MS = 2000, ATT_GUARD_MS = 8, ATT_RTT_FACTOR = 3, ATT_MAX_TELEMETRY_LATE_MS = 120;
  let attTimer = null, attRtt = 0, lastLoopAt = -Infinity;
  const attListeners = new Set();
  const attitudeGap = () => {
    if (att.supported === false || fwBusy) return null;
    const st = machine.state;
    let gap = null;
    if (st === STATE.READY_TO_CONNECT_POWER && !machine.ctx.batteryDeclared) gap = ATTITUDE_GAP_MS[STATE.SAFETY_CHECKLIST];
    else if (Object.prototype.hasOwnProperty.call(ATTITUDE_GAP_MS, st)) gap = ATTITUDE_GAP_MS[st];
    if (gap === null) return null;
    if (att.disabled) return ATT_RETRY_MS; // repeated failures: one slow retry now and then (a success clears it), instead of giving up for the whole session
    return Math.max(gap, Math.round(attRtt * ATT_RTT_FACTOR)); // a slow link lowers the rate instead of queueing
  };
  function attitudePollInfo() {
    if (att.supported === false) return { state: 'unsupported', reason: 'The flight controller rejected the attitude request.' };
    if (!session || session.closed) return { state: 'unknown', reason: '' };
    if (att.disabled) return { state: 'unavailable', reason: 'Repeated attitude reads failed.' };
    if (fwBusy) return { state: 'paused', reason: 'Paused while the ESCs are being read.' };
    if (attitudeGap() !== null) return { state: 'active', reason: '' };
    const st = machine.state;
    if (st === STATE.RUNNING || st === STATE.VERIFYING_STOP) return { state: 'paused', reason: 'Paused while a motor runs and its stop is verified, so the link stays free for the safety readings.' };
    return { state: 'paused', reason: 'Paused in this step to keep the link free for the safety readings.' };
  }
  // One request at a time, on its own timer (not on the 25 Hz safety tick, which would cap it at that rate and tie it to the tick's work).
  // Lowest priority: it is sent only when the session queue is empty, never when telemetry is late, and never within ATT_GUARD_MS of the next safety tick,
  // so an RPM read, a status read or a stop proof never waits behind more than one short attitude answer. The viewer is told at once through
  // onAttitude instead of waiting for the controller's slow general redraw (every 5th tick), which was the real limit of the model's responsiveness.
  function scheduleAttitude(delay) { if (attTimer === null && polling && !disposed) attTimer = clock.setTimeout(attitudeTick, Math.max(0, delay)); }
  function attitudeTick() {
    attTimer = null;
    if (!polling || disposed) return;
    const gap = attitudeGap();
    if (gap === null || !session || session.closed) { scheduleAttitude(50); return; } // not polling in this step: look again shortly
    const t = now();
    if (inflight.att) { scheduleAttitude(gap); return; }
    if (obs.telemetryAt !== null && t - obs.telemetryAt > ATT_MAX_TELEMETRY_LATE_MS) { scheduleAttitude(gap); return; } // the safety reads are late: do not add load
    const untilMain = lastLoopAt + n.telemetryPollMs - t;
    const guard = ATT_GUARD_MS + attRtt; // an answer still in flight when the next safety tick is due would delay that tick's read
    if (untilMain < guard) { scheduleAttitude(Math.max(1, untilMain + 1)); return; }
    if (!session.idle()) { scheduleAttitude(4); return; }
    pollAttitude(gap);
  }
  function pollAttitude(gap) {
    inflight.att = true;
    const startedAt = now();
    session.request('MSP_ATTITUDE').then((v) => {
      const a = interpretAttitude(v);
      if (a) {
        att.value = a; att.at = now(); att.supported = true; att.failures = 0; att.disabled = false;
        attRtt = attRtt ? attRtt * 0.7 + (att.at - startedAt) * 0.3 : att.at - startedAt;
        { const pf = getPerfProbe(); if (pf) pf.sample(att.at, att.at - startedAt, 'bench'); } // optional timing probe (?perf=1): milliseconds only
        for (const l of attListeners) { try { l({ ...a, at: att.at }); } catch { /* a viewer error never touches the link */ } }
      } else if (++att.failures >= 5) att.disabled = true; // an out-of-range reading is rejected, never shown
    }).catch((e) => {
      if (e && e.code === 'fc-rejected') att.supported = false;
      else if (!e || e.code !== 'transport-closed') { if (++att.failures >= 5) att.disabled = true; }
    }).finally(() => { inflight.att = false; scheduleAttitude(Math.max(0, gap - (now() - startedAt))); });
  }

  // ---- read-only configuration reads for the preview: mixer mode, motor-direction flag and board alignment (Betaflight only; anything else is "unsupported")
  async function readAircraftConfig() {
    const id = ++cfgRun;
    Object.assign(aircraftCfg, { status: 'reading', mixerMode: null, yawMotorsReversed: null, boardAlignment: null, errors: {}, readAt: null });
    emit();
    const ident = identity();
    if (ident.variant !== 'BTFL') { aircraftCfg.status = 'unsupported'; emit(); return; }
    const steps = [
      ['MSP_MIXER_CONFIG', (v) => { aircraftCfg.mixerMode = v.mixerMode; aircraftCfg.yawMotorsReversed = v.yawMotorsReversed; }],
      ['MSP_BOARD_ALIGNMENT_CONFIG', (v) => { aircraftCfg.boardAlignment = { rollDeg: v.rollDeg, pitchDeg: v.pitchDeg, yawDeg: v.yawDeg }; }],
    ];
    for (const [name, assign] of steps) {
      if (id !== cfgRun || disposed || !session || session.closed || fwBusy || machine.state !== STATE.READ_ONLY_READINESS) { if (id === cfgRun) { aircraftCfg.status = 'partial'; } return; }
      try { assign(await session.request(name)); } catch (e) { aircraftCfg.errors[name] = (e && e.code) || 'error'; }
    }
    if (id !== cfgRun) return;
    aircraftCfg.status = 'done'; aircraftCfg.readAt = now();
    emit();
  }

  // ---- polling and watchdog
  function pollOnce() {
    if (!session || session.closed) return;
    const t = now();
    lastLoopAt = t;
    if (!inflight.tel) {
      inflight.tel = true;
      session.request('MSP_MOTOR_TELEMETRY').then((v) => { if (v.count === MOTOR.enabledMotors) { obs.telemetry = v; obs.telemetryAt = now(); } }).catch(() => {}).finally(() => { inflight.tel = false; });
    }
    if (t - last.statusAt >= n.statusPollMs) {
      last.statusAt = t;
      if (!inflight.status) {
        inflight.status = true;
        session.request('MSP_STATUS_EX').then((v) => { const a = armedFromStatus(v, boxIds); obs.armed = a; obs.armedAt = now(); att.sensors = v.sensors; }).catch(() => {}).finally(() => { inflight.status = false; });
      }
      if (!inflight.motor) {
        inflight.motor = true;
        const requestedAt = now();
        session.request('MSP_MOTOR').then((v) => { obs.readback = { values: v.values.slice(0, MOTOR.enabledMotors), at: now(), requestedAt }; }).catch(() => {}).finally(() => { inflight.motor = false; });
      }
    }
    if (t - last.analogAt >= n.analogPollMs && !inflight.analog) {
      last.analogAt = t; inflight.analog = true;
      session.request('MSP_ANALOG').then((v) => { obs.voltage_cV = v.voltage_cV; obs.voltageAt = now(); }).catch(() => {}).finally(() => { inflight.analog = false; });
    }
  }

  function observe() {
    const rb = obs.readback ? { values: obs.readback.values, at: obs.readback.at, current: obs.readback.requestedAt > obs.lastSendAt } : null;
    dispatch('OBSERVE', {
      telemetryAt: obs.telemetryAt, rpm: obs.telemetry ? obs.telemetry.motors.map((m) => m.rpm) : null,
      tempsC: obs.telemetry ? obs.telemetry.motors.map((m) => m.temperatureC) : [],
      dshotInvalidPct_centi: obs.telemetry ? obs.telemetry.motors.map((m) => m.invalidPct_centi) : null, // the machine classifies these (usable, excessive, unavailable)
      armed: obs.armed, armedAt: obs.armedAt, voltage_cV: obs.voltage_cV,
      commanded: boundary ? boundary.commandedValues() : null, readback: rb,
    });
  }

  function loop() {
    loopTimer = null;
    if (!polling || disposed) return;
    try {
      if (!fwBusy) pollOnce(); // never MSP while the FC speaks 4-way
      if (machine.state !== STATE.DISCONNECTED && machine.state !== STATE.READ_ONLY_READINESS) observe();
      collectCombinedSample();
      collectSample(); // records the observation as the machine just saw it, before this tick changes the output
      advanceSweep();
      if (++tickCount % 5 === 0) emit();
    } catch (e) {
      notes.error = 'Internal error: ' + (e && e.message ? e.message : e);
      dispatch('COMMAND_PATH_ERROR', { reason: 'uncaught-command-path-error' });
    }
    loopTimer = clock.setTimeout(loop, n.telemetryPollMs);
  }
  function startPolling() { if (!polling) { polling = true; loopTimer = clock.setTimeout(loop, n.telemetryPollMs); scheduleAttitude(n.telemetryPollMs); } }
  function stopPolling() { polling = false; if (loopTimer !== null) { clock.clearTimeout(loopTimer); loopTimer = null; } if (attTimer !== null) { clock.clearTimeout(attTimer); attTimer = null; } }

  // ---- transport and readiness
  function identity() {
    const r = (name) => (snapshot && snapshot.reads[name] && snapshot.reads[name].ok ? snapshot.reads[name].value : null);
    const api = r('MSP_API_VERSION'), fv = r('MSP_FC_VERSION'), vr = r('MSP_FC_VARIANT'), bi = r('MSP_BOARD_INFO'), adv = r('MSP_ADVANCED_CONFIG'), uid = r('MSP_UID'), bd = r('MSP_BUILD_INFO');
    return {
      variant: vr && vr.variant, firmware: fv && fv.text, api: api && api.text, targetName: bi && bi.targetName, boardId: bi && bi.boardId,
      motorProtocol: adv ? PROTOCOL_NAMES[adv.motorProtocol] : null, fcFingerprint: fingerprint,
      // build metadata: recorded and exported with every result, never matched (authorization is by firmware and API only)
      buildDate: bd && bd.buildDate, buildTime: bd && bd.buildTime, gitRevision: bd && bd.gitRevision,
    };
  }
  // The raw UID is used here, in memory, only to notice a different board after a reconnect or a scan. It is never part of identity(), the view, a record or an export.
  function rawKey(snap = snapshot) {
    const r = (name) => (snap && snap.reads[name] && snap.reads[name].ok ? snap.reads[name].value : null);
    const uid = r('MSP_UID'), bi = r('MSP_BOARD_INFO');
    return JSON.stringify([uid ? uid.hex : null, bi && bi.targetName]);
  }

  // the view (what the UI can reach) never carries the raw UID
  function redactedSnapshot() {
    if (!snapshot) return snapshot;
    const reads = { ...snapshot.reads };
    if (reads.MSP_UID) reads.MSP_UID = reads.MSP_UID.ok ? { ok: true, value: { redacted: true } } : reads.MSP_UID;
    return { ...snapshot, reads };
  }

  function refreshReadiness() {
    if (!snapshot || machine.state !== STATE.READ_ONLY_READINESS) return;
    const kind = transport ? transport.kind : 'unknown';
    const report = evaluateReadiness({ snapshot, attestations, transportKind: kind });
    const id = identity();
    const combo = matchAllowlist(id, kind === 'mock' ? 'mock' : 'real', lists[kind === 'mock' ? 'mock' : 'real']);
    const mc = snapshot.reads.MSP_MOTOR_CONFIG;
    dispatch('READINESS_UPDATE', { report, combo, motorCount: mc && mc.ok ? mc.value.motorCount : null });
  }

  function attach(t) {
    transport = t;
    session = new ReadOnlySession(t, { retries: 0 });
    boundary = new MotorBoundary({
      transport: t, clock,
      authorize: (req) => machine.motorCommandPermission(req),
      onAck: (a) => {
        obs.lastAck = { ok: a.ok === true, kind: a.kind };
        if (a.kind === 'stop' && a.ok) dispatch('STOP_ACKED');
        dispatch('ACK_RESULT', { ok: a.ok, consecutiveFailures: a.consecutiveFailures });
      },
    });
    resetObservations();
    t.onClose((reason) => onTransportClosed(t, reason));
  }
  function resetObservations() {
    obs.telemetry = null; obs.telemetryAt = null; obs.armed = null; obs.armedAt = null; obs.voltage_cV = null; obs.voltageAt = null; obs.readback = null; obs.lastSendAt = -1; obs.lastAck = null;
    Object.assign(att, { value: null, at: null, supported: null, failures: 0, disabled: false, sensors: null }); last.attAt = -Infinity; inflight.att = false;
  }

  // ---- transport ownership. The controller owns the one open transport. Whenever the machine is back in DISCONNECTED while a transport is still
  // attached (a finished recovery, a reset, a refused connection), that transport is detached and closed here, and the next connect waits for the
  // close. Before this, only a user disconnect closed the port: the SerialPort stayed open with its locks held and the next open() failed with
  // "already open" until the cable was unplugged.
  let closing = null;
  function closeTransport(t) {
    const run = (async () => {
      try { await t.close(); return true; } catch (e) {
        notes.error = 'The USB connection could not be closed cleanly (' + (e && e.message ? e.message : e) + '). If connecting again fails, unplug and reconnect the USB cable.';
        return false;
      } finally { emit(); }
    })();
    closing = run;
    run.then(() => { if (closing === run) closing = null; });
    return run;
  }
  function detachTransport(t) {
    if (t !== transport) return;
    stopPolling(); proofRun++; scanRun++; fwBusy = false; sweep = null;
    transport = null; session = null; boundary = null;
  }
  function settleTransport() {
    if (transport && machine.state === STATE.DISCONNECTED) { const t = transport; detachTransport(t); closeTransport(t); }
  }

  function onTransportClosed(t, reason) {
    if (t !== transport) return; // a late event from an old transport
    stopPolling(); proofRun++; scanRun++; fwBusy = false; sweep = null;
    notes.message = `The connection closed (${reason}).`;
    dispatch('TRANSPORT_LOST', { reason: String(reason) });
    emit();
  }

  async function connect(t) {
    notes.error = ''; notes.message = '';
    if (closing) await closing; // a previous connection is still being released: never open the port before that has finished
    if (transport && transport !== t) { const old = transport; await closeTransport(old); } // a lost connection is released before its port is opened again (idempotent)
    const st = machine.state;
    try {
      if (st === STATE.DISCONNECTED || st === STATE.UNCLEAN_EXIT_RECOVERY) {
        await t.open();
        if (st === STATE.DISCONNECTED) { try { collector.clear(); combinedRec.clear(); combinedRun = null; combinedTarget = null; } catch { /* analysis only */ } } // a new session starts with no analysis data
        sessionEpoch++; cfgRun++; Object.assign(aircraftCfg, { status: 'idle', mixerMode: null, yawMotorsReversed: null, boardAlignment: null, errors: {}, readAt: null });
        fwView.phase = 'idle'; fwView.channels = [0, 1, 2, 3].map((i) => ({ channel: i + 1, state: 'waiting' })); // ESC data of an older connection is never shown as this aircraft's
        attach(t);
        const r = dispatch('CONNECT', { transportKind: t.kind });
        if (!r.ok) { notes.error = r.reason; return r; }
        startPolling();
        if (machine.state === STATE.READ_ONLY_READINESS) await readIdentity();
        emit();
        return r;
      }
      if (st === STATE.POWER_CONNECT_RECONNECT || st === STATE.BATTERY_REMOVAL_RECOVERY) {
        await t.open();
        attach(t);
        const r = dispatch('RECONNECTED', { transportKind: t.kind });
        if (!r.ok) { try { await t.close(); } catch { /* closing */ } return r; }
        startPolling();
        if (st === STATE.POWER_CONNECT_RECONNECT) {
          const snap = await session.collectSnapshot(); const b = snap.reads.MSP_BOXIDS; boxIds = b && b.ok ? b.value : boxIds;
          snapshot = snap;
          if (rawKey() !== identityKey) dispatch('FAULT', { reason: 'different-flight-controller-after-reconnect' });
        }
        emit();
        return r;
      }
      const r = dispatch('RECONNECTED', { transportKind: t.kind }); // outside the grace state: the machine faults
      try { await t.close(); } catch { /* closing */ }
      return r;
    } catch (e) {
      notes.error = 'Could not connect: ' + (e && e.message ? e.message : e);
      emit();
      return { ok: false, reason: notes.error };
    }
  }

  async function readIdentity() {
    snapshot = await session.collectSnapshot(); identityEpoch = sessionEpoch; const b = snapshot.reads.MSP_BOXIDS; boxIds = b && b.ok ? b.value : null; identityKey = rawKey(); fingerprint = await deriveFingerprint(((snapshot.reads.MSP_UID && snapshot.reads.MSP_UID.ok && snapshot.reads.MSP_UID.value.hex) || null), identity().targetName); refreshReadiness(); readAircraftConfig();
  }

  function armEscTimer() {
    if (escTimer !== null) clock.clearTimeout(escTimer);
    escTimer = clock.setTimeout(() => { escTimer = null; dispatch('ESC_READY'); }, n.escReadyWaitMs);
  }

  // ---- public API (each method maps to one machine event; none decides)
  const api = {
    machine,
    subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
    // the viewer's fast path: called for every valid attitude reading as it arrives (read-only data; never a command)
    subscribeAttitude(l) { attListeners.add(l); return () => attListeners.delete(l); },
    connect,
    async reread() { if (session && machine.state === STATE.READ_ONLY_READINESS) { snapshot = await session.collectSnapshot(); identityEpoch = sessionEpoch; refreshReadiness(); readAircraftConfig(); } },
    setAttestation(p) { attestations = { ...attestations, ...p }; for (const k of Object.keys(attestations)) if (attestations[k] === undefined) delete attestations[k]; refreshReadiness(); },
    // The user accepts that ESC identification was incomplete (warning path). Only meaningful in POST_SCAN_RESTORE; the machine decides.
    acknowledgeEscWarning() { const r = dispatch('ESC_ACK'); if (r.ok) tryFinishRestore(); return r; },
    unlock(phrase, acknowledged) { const r = dispatch('UNLOCK', { phrase, acknowledged }); refreshReadiness(); if (!r.ok) notes.error = r.reason; return r; },
    lock() { const r = dispatch('LOCK'); refreshReadiness(); return r; },
    proceed() { return dispatch('READINESS_OK'); },
    startStopValidation() { return dispatch('ENTER_STOP_VALIDATION'); }, // USB-only (battery disconnected): FC command and read-back check
    startPoweredStopValidation() { return dispatch('ENTER_POWERED_STOP_VALIDATION'); }, // the full safety flow, then external 1000 with the battery connected
    finishPoweredStopValidation() { return dispatch('POWERED_STOP_VALIDATION_DONE'); },
    retryMarkerClear() { return dispatch('RETRY_MARKER_CLEAR'); },
    leaveStopValidation() { return dispatch('LEAVE_STOP_VALIDATION'); },
    finishStopValidation() { return dispatch('STOP_VALIDATION_DONE'); },
    setChecklistItem(key, value) { return dispatch('CHECKLIST_ITEM', { key, value }); },
    confirmChecklist(holdMs) {
      notes.markerError = '';
      const h = dispatch('FINAL_HOLD_DONE', { holdMs });
      if (!h.ok) return h;
      const ok = marker.set(now());
      dispatch('MARKER_RESULT', { ok });
      if (!ok) { notes.markerError = 'The recovery marker could not be written and verified, so powered testing is not allowed.'; emit(); return { ok: false, reason: notes.markerError }; }
      return dispatch('CHECKLIST_COMPLETE');
    },
    declareBatteryConnected() { const r = dispatch('BATTERY_DECLARED'); if (r.ok) armEscTimer(); return r; },
    selectMotor(motor) { return dispatch('SELECT_MOTOR', { motor }); },
    confirmTarget(motor) { return dispatch('CONFIRM_TARGET', { motor }); },
    startMotor(holdMs) { return dispatch('START_HOLD_COMPLETE', { holdMs }); },
    stopAndZero() { return dispatch('USER_STOP', { reason: 'user-stop' }); },
    confirmNoRotation() { return dispatch('USER_CONFIRMS_NO_ROTATION'); },
    reportPosition(physical) { try { collector.setReportedPosition(physical); } catch { /* analysis only */ } return dispatch('POSITION_REPORTED', { physical }); }, // noted first: a mismatch faults inside this dispatch and ends the sweep record
    finishBench() { return dispatch('FINISH_BENCH'); },
    completeFinish() { return dispatch('FINISH_STOP_DONE'); },
    beginBatteryRemoval() { return dispatch('BEGIN_BATTERY_REMOVAL'); },
    confirmBatteryRemoved() { return dispatch('BATTERY_REMOVED_CONFIRMED'); },
    completeRecovery() { return dispatch('RECOVERY_COMPLETE'); },
    reset() { return dispatch('RESET'); },
    // page lifecycle: visibility hidden, pagehide, window blur, freeze. A hidden page may still attempt a stop; never relied on.
    notifyVisibilityLoss(kind = 'visibility') { return dispatch('VISIBILITY_LOST', { reason: `visibility-or-focus-lost:${kind}` }); },
    // The USB connection is closed by the user only where nothing is powered and no output path is armed (the machine's canDisconnectUsb): in the
    // readiness step, or after a normally completed session whose battery removal and marker deletion are confirmed. The close is awaited, and a
    // failure to release the port is reported in notes.error, never swallowed.
    async disconnect() {
      if (!machine.capabilities().canDisconnectUsb) return { ok: false, reason: 'The USB connection can only be closed before power is connected, or after a finished session with the battery removed.' };
      const t = transport;
      if (!t) return { ok: true };
      const wasComplete = machine.state === STATE.BENCH_COMPLETE;
      const closed = await closeTransport(t);
      onTransportClosed(t, 'closed by user');
      if (wasComplete && machine.state === STATE.BENCH_COMPLETE) dispatch('RESET');
      return { ok: closed, reason: closed ? '' : notes.error };
    },
    // A new test on the connection that is still open, after a normally completed session. The machine rebuilds its whole context (see NEW_SESSION),
    // and everything the controller kept for the old session is dropped here: readiness confirmations, observations, results, ESC and aircraft data.
    async newSession() {
      if (!machine.capabilities().canNewSession || !session || session.closed) return { ok: false, reason: 'A new test on this connection needs a finished session with the battery removal confirmed and the link alive.' };
      notes.error = ''; notes.message = ''; notes.markerError = ''; notes.proofFailed = false;
      const r = dispatch('NEW_SESSION', {});
      if (!r.ok) { notes.error = r.reason; emit(); return r; }
      proofRun++; scanRun++; fwBusy = false; sweep = null; combinedTarget = null; combinedRun = null; resultCache = { version: -1, value: null };
      try { collector.clear(); combinedRec.clear(); } catch { /* analysis only */ }
      attestations = {}; snapshot = null; boxIds = null; identityKey = null; fingerprint = null;
      sessionEpoch++; cfgRun++; Object.assign(aircraftCfg, { status: 'idle', mixerMode: null, yawMotorsReversed: null, boardAlignment: null, errors: {}, readAt: null });
      fwView.phase = 'idle'; fwView.channels = [0, 1, 2, 3].map((i) => ({ channel: i + 1, state: 'waiting' }));
      resetObservations();
      startPolling();
      emit();
      try { await readIdentity(); } catch (e) { notes.error = 'The flight controller could not be read: ' + (e && e.message ? e.message : e); }
      emit();
      return r;
    },
    view() {
      const t = now();
      return {
        caps: machine.capabilities(t), trace: machine.trace, attestations, escScan: { busy: fwBusy, phase: fwView.phase, channels: fwView.channels.map((c) => ({ ...c })) }, notes: { ...notes }, snapshot: redactedSnapshot(), identity: identity(),
        telemetry: obs.telemetry, telemetryAgeMs: obs.telemetryAt === null ? null : t - obs.telemetryAt, armed: obs.armed, voltage_cV: obs.voltage_cV, voltageAgeMs: obs.voltageAt === null ? null : t - obs.voltageAt,
        readiness: machine.ctx.readinessReport, markerStatus: marker.status(),
        combined: { eligibility: api.combinedEligibility(), result: combinedRun ? combinedRun.result : null, running: !!(sweep && sweep.combined), target: combinedTarget },
        sweep: sweep ? { combined: sweep.combined === true, motor: sweep.motor, phase: sweep.phase, output: sweep.output, elapsedMs: t - sweep.startedAt, threshold: sweep.threshold } : null,
        analysis: api.analysisSummary(), commanded: boundary ? boundary.commandedValues() : null, transportKind: transport ? transport.kind : null,
        // the aircraft preview and the aircraft information panel read only this: observations the controller already holds, never the raw UID
        aircraft: {
          epoch: sessionEpoch, identityCurrent: !!snapshot && identityEpoch === sessionEpoch,
          attitude: att.value ? { ...att.value, ageMs: att.at === null ? null : t - att.at } : null, attitudePoll: attitudePollInfo(), sensors: att.sensors,
          config: { status: aircraftCfg.status, mixerMode: aircraftCfg.mixerMode, yawMotorsReversed: aircraftCfg.yawMotorsReversed, boardAlignment: aircraftCfg.boardAlignment ? { ...aircraftCfg.boardAlignment } : null, errors: { ...aircraftCfg.errors } },
        },
      };
    },
    dispose() { disposed = true; stopPolling(); proofRun++; cfgRun++; if (graceTimer !== null) clock.clearTimeout(graceTimer); if (escTimer !== null) clock.clearTimeout(escTimer); },
    // ---- combined four-motor confirmation: the machine decides every start; the controller only supplies eligibility and runs the ramp
    combinedEligibility() { try { return combinedEligibility({ result: api.analysisResult(), completedMotors: machine.ctx.completedMotors, alreadyRan: machine.ctx.combinedDone }); } catch { return { ok: false, reasons: ['The individual results could not be read.'] }; } },
    startCombined(holdMs) { return dispatch('START_COMBINED_HOLD_COMPLETE', { holdMs, eligible: api.combinedEligibility().ok }); },
    completeCombined() {
      const r = dispatch('COMBINED_STOP_DONE');
      if (r.ok) finalizeCombined({ completed: true, reason: null }, true, combinedTarget);
      emit();
      return r;
    },
    combinedResult() { return combinedRun ? combinedRun.result : null; },
    // the aircraft electronics profile (flight controller + ESCs): derived from reads already made; carries no UID or serial number
    electronics() { try { return buildAircraftElectronics({ snapshot, scan: machine.ctx.esc.scanned ? machine.ctx.esc.result : null }); } catch { return null; } },
    // ---- live MSP/DShot analysis (passive; none of these touch the machine or the boundary)
    analysisResult() {
      try {
        const sw = collector.sweeps();
        const key = sw.filter((x) => x.status !== 'collecting').map((x) => x.id + ':' + x.status).join(',') + '|' + (combinedRun ? combinedRun.result.status : '');
        if (!sw.some((x) => x.status !== 'collecting')) return null;
        if (resultCache.key !== key) resultCache = { key, value: buildBenchResult(sw, { sessionNotes: [], combined: combinedRun ? combinedRun.result : null }) };
        return resultCache.value;
      } catch { return null; }
    },
    analysisSummary() { const sw = collector.sweeps(); return { sweeps: sw.length, collecting: collector.isActive(), samples: sw.reduce((n, x) => n + x.samples.length, 0), truncated: sw.some((x) => x.truncated) }; },
    // The derived record is stored only when the user asks. Live samples are kept only with retainSamples:true (default off).
    saveAnalysis({ retainSamples = false } = {}) {
      try {
        const result = api.analysisResult();
        if (!result) return { ok: false, reason: 'no-result' };
        const record = buildHistoryRecord({ result, identity: identity(), now: Date.now(), samplesRetained: retainSamples === true, esc: machine.ctx.esc.result, electronics: api.electronics(), combined: api.combinedResult() });
        const set = retainSamples === true ? buildEvidenceExport({ sweeps: collector.sweeps(), result, identity: identity(), now: Date.now(), esc: machine.ctx.esc.result, electronics: api.electronics(), combined: api.combinedResult() }) : null;
        const r = saveStoredDiagnostic(record, set, diagStorage);
        return { ...r, id: record.id, recordBytes: approxBytes(record), sampleBytes: set ? approxBytes(set) : 0 };
      } catch { return { ok: false, reason: 'error' }; }
    },
    // Approximate size of the live samples, shown before the user chooses to keep them.
    approxSampleBytes() { try { const result = api.analysisResult(); return result ? approxBytes(buildEvidenceExport({ sweeps: collector.sweeps(), result, identity: identity(), esc: machine.ctx.esc.result, electronics: api.electronics(), combined: api.combinedResult() })) : 0; } catch { return 0; } },
    exportEvidence() { try { const result = api.analysisResult(); return result ? buildEvidenceExport({ sweeps: collector.sweeps(), result, identity: identity(), esc: machine.ctx.esc.result, electronics: api.electronics(), combined: api.combinedResult() }) : null; } catch { return null; } },
    savedDiagnostics() { return { ...listStoredDiagnostics(diagStorage), size: storedDiagnosticsSize(diagStorage) }; },
    deleteSavedDiagnostics() { return deleteStoredDiagnostics(diagStorage); },
    // test access
    _collector: collector,
    _obs: obs,
    _rawUidHexForTests: () => (snapshot && snapshot.reads.MSP_UID && snapshot.reads.MSP_UID.ok ? snapshot.reads.MSP_UID.value.hex : null),
    _sweepForTests: () => sweep,
  };
  return api;
}
