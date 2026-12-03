// Aircraft diagnostics Phase 2: guided Flight Sensors workflow state machine (in-memory only; no persistence).
//
// Stages:
//   1. accelerometer  (stationary 15 s target + 5 guided physical tilts with explicit confirmation)
//   2. gyroscope      (stationary 20 s target + guided rotation check with explicit confirmation)
//   3. altitude       (general Reported Altitude Monitor 60 s target + optional 0.5–1 m raise/hold/lower exercise;
//                      barometer-specific stability verdict gated per D-1 / Phase 0 B-1)
//   4. gps            (optional, enabled by default; 60 s target; 2D relative position-drift plot; excluded -> 3-stage flow)
//
// Per-stage states (backlog section 2):
//   not-started | preparing | collecting | reviewing | completed | skipped | unavailable | interrupted | error
// Plus excluded (when GPS is toggled off before starting).
//
// Rules enforced here:
//  - Never auto-advances past a step requiring physical confirmation.
//  - Revisiting a completed stage shows its review screen without restarting or repeating measurements.
//  - Skipped stages are recorded as skipped, never passed/completed.
//  - Pausing stops sampling without fabricating continuity; interrupting (hidden tab, disconnect, armed) never auto-resumes.
//  - Bounded in-memory sample buffers (MAX_SAMPLES = 600).
//  - Display-only altitude zero offset never alters raw recorded altitude samples or FC calibration.
import {
  FINDING_STATUS,
  TILT_STEPS,
  analyzeAccelerometer,
  analyzeAltitude,
  analyzeGps,
  analyzeGyroscope,
  classifyAltitudeProvenance,
  evaluateHeightExercise,
  evaluateTiltStep,
  summarizeRotationSamples,
} from './sensor-metrics.js';

export const STAGE_IDS = Object.freeze(['accelerometer', 'gyroscope', 'altitude', 'gps']);
export const STAGE_META = Object.freeze({
  accelerometer: {
    id: 'accelerometer',
    title: 'Accelerometer',
    shortTitle: 'Accel',
    stationaryTargetS: 15,
    help: 'Observes filtered accelerometer counts while stationary, then guides gentle physical tilts compared against the live 3D attitude model. Uses unscaled filtered counts (not raw ADC or calibrated g).',
  },
  gyroscope: {
    id: 'gyroscope',
    title: 'Gyroscope',
    shortTitle: 'Gyro',
    stationaryTargetS: 20,
    help: 'Observes stationary filtered gyro count offset, variation and drift, followed by a gentle manual rotation check. Gyro counts are kept separate from fused 3D attitude.',
  },
  altitude: {
    id: 'altitude',
    title: 'Barometer & Altitude',
    shortTitle: 'Altitude',
    stationaryTargetS: 60,
    help: 'Monitors Betaflight\'s reported altitude estimate (MSP_ALTITUDE) with provenance and discontinuity tracking, plus an optional 0.5–1 m height-change exercise. Raw barometric pressure is not exposed over MSP.',
  },
  gps: {
    id: 'gps',
    title: 'GPS',
    shortTitle: 'GPS',
    stationaryTargetS: 60,
    help: 'Optional stationary GPS observation showing fix status, satellites used, freshness toggle and a 2D relative position-drift plot. Lack of an indoor fix is not a hardware fault, and no absolute coordinates are stored.',
  },
});

export const STAGE_STATE = Object.freeze({
  NOT_STARTED: 'not-started',
  PREPARING: 'preparing',
  COLLECTING: 'collecting',
  REVIEWING: 'reviewing',
  COMPLETED: 'completed',
  SKIPPED: 'skipped',
  UNAVAILABLE: 'unavailable',
  INTERRUPTED: 'interrupted',
  ERROR: 'error',
  EXCLUDED: 'excluded',
});

export const MAX_SAMPLES = 600;

function pushBounded(arr, item, max = MAX_SAMPLES) {
  arr.push(item);
  if (arr.length > max) arr.shift();
}

export function createSensorWorkflow({ includeGps = true, durations = {} } = {}) {
  const targetS = {
    accelerometer: durations.accelerometer ?? STAGE_META.accelerometer.stationaryTargetS,
    gyroscope: durations.gyroscope ?? STAGE_META.gyroscope.stationaryTargetS,
    altitude: durations.altitude ?? STAGE_META.altitude.stationaryTargetS,
    gps: durations.gps ?? STAGE_META.gps.stationaryTargetS,
  };

  let screen = 'setup'; // setup | stage | summary
  let activeStageId = null;
  let gpsIncluded = !!includeGps;
  let started = false;
  let sensors = { known: false, raw: null, acc: null, baro: null, mag: null, gps: null, rangefinder: null, gyro: null, opticalflow: null };
  let altitudeZeroCm = 0; // display-only baseline offset
  let lastAltitudeCm = null;
  let lastAttitude = null;
  let lastGps = null;
  let lastCompGpsToggle = null;
  let sameToggleCount = 0;
  let prevFix = null;
  let pollsSinceFixChange = Infinity;
  let zeroPlateauStartTs = null;

  const makeStage = (id) => ({
    id,
    state: id === 'gps' && !gpsIncluded ? STAGE_STATE.EXCLUDED : STAGE_STATE.NOT_STARTED,
    substep: 'prepare', // prepare | stationary | movement | exercise | review
    paused: false,
    startedAt: null,
    elapsedMs: 0,
    lastTickAt: null,
    interruptedReason: '',
    errorReason: '',
    // bounded raw buffers
    imuSamples: [],
    attSamples: [],
    altSamples: [],
    gpsSamples: [],
    // guided movement / exercise substate
    tiltIndex: 0,
    tiltBaselineAtt: null,
    tiltBaselineAcc: null,
    tiltResults: [],
    rotationGyroSamples: [],
    rotationAttSamples: [],
    rotationCheck: null,
    exercisePhase: 'set-ref', // set-ref | raise | lower | done
    exerciseRefCm: null,
    exerciseRaised: [],
    exerciseLowered: [],
    heightExercise: null,
    unsupported: false,
    result: null,
  });

  const stages = Object.fromEntries(STAGE_IDS.map((id) => [id, makeStage(id)]));
  const listeners = new Set();
  const emit = () => { for (const fn of listeners) { try { fn(view()); } catch { /* listener never breaks workflow */ } } };

  const activeSequence = () => (gpsIncluded ? [...STAGE_IDS] : ['accelerometer', 'gyroscope', 'altitude']);

  function isStageSensorAvailable(id) {
    if (!sensors.known) return true; // not yet known; checked once MSP_STATUS_EX arrives
    if (id === 'accelerometer') return sensors.acc !== false;
    if (id === 'gyroscope') return sensors.gyro !== false;
    if (id === 'altitude') return !!(sensors.baro || sensors.gps);
    if (id === 'gps') return sensors.gps !== false && !stages.gps.unsupported;
    return true;
  }

  function nextStageId(fromId) {
    const seq = activeSequence();
    const idx = seq.indexOf(fromId);
    if (idx < 0 || idx + 1 >= seq.length) return null;
    return seq[idx + 1];
  }

  function prevStageId(fromId) {
    const seq = activeSequence();
    const idx = seq.indexOf(fromId);
    if (idx <= 0) return null;
    return seq[idx - 1];
  }

  function setIncludeGps(on) {
    if (started) return false;
    gpsIncluded = !!on;
    stages.gps.state = gpsIncluded ? STAGE_STATE.NOT_STARTED : STAGE_STATE.EXCLUDED;
    emit();
    return true;
  }

  function updateSensors(nextSensors) {
    if (!nextSensors) return;
    sensors = { ...nextSensors };
    for (const id of activeSequence()) {
      const st = stages[id];
      if (!isStageSensorAvailable(id) && (st.state === STAGE_STATE.NOT_STARTED || st.state === STAGE_STATE.PREPARING)) {
        st.state = STAGE_STATE.UNAVAILABLE;
        st.result = computeResult(st);
      } else if (isStageSensorAvailable(id) && st.state === STAGE_STATE.UNAVAILABLE && !st.unsupported) {
        st.state = STAGE_STATE.NOT_STARTED;
        st.result = null;
      }
    }
    emit();
  }

  function markStreamUnsupported(stageId) {
    const st = stages[stageId];
    if (!st) return;
    st.unsupported = true;
    st.state = STAGE_STATE.UNAVAILABLE;
    st.substep = 'review';
    st.paused = false;
    st.result = computeResult(st);
    emit();
  }

  function startWorkflow(firstId = null) {
    started = true;
    const target = firstId && activeSequence().includes(firstId) ? firstId : activeSequence()[0];
    openStage(target);
  }

  // Opens a stage. Revisiting a completed, skipped or unavailable stage shows its review without repeating measurements!
  function openStage(id) {
    if (!activeSequence().includes(id)) return false;
    activeStageId = id;
    screen = 'stage';
    const st = stages[id];
    if (!isStageSensorAvailable(id)) {
      st.state = STAGE_STATE.UNAVAILABLE;
      st.substep = 'review';
      st.result = computeResult(st);
    } else if (st.state === STAGE_STATE.COMPLETED || st.state === STAGE_STATE.SKIPPED || st.state === STAGE_STATE.UNAVAILABLE) {
      st.substep = 'review';
    } else if (st.state === STAGE_STATE.NOT_STARTED) {
      st.state = STAGE_STATE.PREPARING;
      st.substep = 'prepare';
    }
    emit();
    return true;
  }

  function openSetup() {
    screen = 'setup';
    activeStageId = null;
    emit();
  }

  function openSummary() {
    screen = 'summary';
    activeStageId = null;
    emit();
  }

  function beginStationary(nowMs = Date.now()) {
    const st = stages[activeStageId];
    if (!st || !isStageSensorAvailable(st.id)) return false;
    st.state = STAGE_STATE.COLLECTING;
    st.substep = 'stationary';
    st.paused = false;
    st.interruptedReason = '';
    st.errorReason = '';
    st.startedAt = nowMs;
    st.elapsedMs = 0;
    st.lastTickAt = nowMs;
    st.imuSamples = [];
    st.attSamples = [];
    st.altSamples = [];
    st.gpsSamples = [];
    st.tiltResults = [];
    st.rotationGyroSamples = [];
    st.rotationAttSamples = [];
    st.rotationCheck = null;
    st.heightExercise = null;
    st.result = null;
    zeroPlateauStartTs = null;
    lastCompGpsToggle = null;
    sameToggleCount = 0;
    emit();
    return true;
  }

  function pauseCollection(nowMs = Date.now()) {
    const st = stages[activeStageId];
    if (!st || st.state !== STAGE_STATE.COLLECTING || st.paused) return false;
    if (st.lastTickAt !== null) st.elapsedMs += Math.max(0, nowMs - st.lastTickAt);
    st.lastTickAt = null;
    st.paused = true;
    emit();
    return true;
  }

  function resumeCollection(nowMs = Date.now()) {
    const st = stages[activeStageId];
    if (!st || !st.paused) return false;
    if (st.state === STAGE_STATE.INTERRUPTED) return false; // interrupted requires explicit user restart/resume action
    st.paused = false;
    st.lastTickAt = nowMs;
    emit();
    return true;
  }

  function interruptActive(reason = 'interrupted', nowMs = Date.now()) {
    const st = activeStageId ? stages[activeStageId] : null;
    if (!st) return false;
    if (st.state !== STAGE_STATE.COLLECTING) return false;
    if (!st.paused && st.lastTickAt !== null) st.elapsedMs += Math.max(0, nowMs - st.lastTickAt);
    st.lastTickAt = null;
    st.paused = true;
    st.state = STAGE_STATE.INTERRUPTED;
    st.interruptedReason = reason;
    st.result = computeResult(st, { nowMs, interrupted: true });
    emit();
    return true;
  }

  function failStage(stageId, reason) {
    const st = stages[stageId];
    if (!st) return;
    st.state = STAGE_STATE.ERROR;
    st.errorReason = String(reason || 'Telemetry error');
    st.paused = true;
    emit();
  }

  function skipStage(stageId = activeStageId) {
    const st = stages[stageId];
    if (!st) return false;
    st.state = STAGE_STATE.SKIPPED;
    st.substep = 'review';
    st.paused = false;
    st.result = {
      status: FINDING_STATUS.SKIPPED,
      statusLabel: 'Skipped',
      available: isStageSensorAvailable(st.id),
      findings: ['This stage was skipped by the user and is not recorded as passed.'],
      limitations: [],
    };
    const next = nextStageId(st.id);
    if (next) openStage(next);
    else openSummary();
    return true;
  }

  // Explicit retest clears previous stage result and returns to prepare (never runs automatically on revisit).
  function retestStage(stageId = activeStageId) {
    if (!stages[stageId]) return false;
    const prevUnsupported = stages[stageId].unsupported;
    stages[stageId] = makeStage(stageId);
    stages[stageId].unsupported = prevUnsupported;
    openStage(stageId);
    return true;
  }

  // Finishes stationary stage: transitions to guided movement/exercise (or review for GPS) — NEVER skips physical confirmation!
  function finishStationary(nowMs = Date.now(), { dropouts = 0 } = {}) {
    const st = stages[activeStageId];
    if (!st || (st.state !== STAGE_STATE.COLLECTING && st.state !== STAGE_STATE.INTERRUPTED)) return false;
    if (!st.paused && st.lastTickAt !== null) st.elapsedMs += Math.max(0, nowMs - st.lastTickAt);
    st.lastTickAt = null;
    st.paused = false;

    if (st.id === 'accelerometer') {
      st.substep = 'movement';
      st.tiltIndex = 0;
      st.tiltResults = [];
      st.tiltBaselineAtt = lastAttitude ? { ...lastAttitude } : null;
      st.tiltBaselineAcc = st.imuSamples.length ? [...st.imuSamples[st.imuSamples.length - 1].acc] : null;
      st.state = STAGE_STATE.COLLECTING;
      emit();
      return true;
    }
    if (st.id === 'gyroscope') {
      st.substep = 'movement';
      st.rotationGyroSamples = [];
      st.rotationAttSamples = [];
      st.state = STAGE_STATE.COLLECTING;
      emit();
      return true;
    }
    if (st.id === 'altitude') {
      st.substep = 'exercise';
      st.exercisePhase = 'set-ref';
      st.exerciseRefCm = null;
      st.exerciseRaised = [];
      st.exerciseLowered = [];
      st.state = STAGE_STATE.COLLECTING;
      emit();
      return true;
    }
    // GPS goes directly to review
    st.substep = 'review';
    st.state = STAGE_STATE.REVIEWING;
    st.result = computeResult(st, { nowMs, dropouts });
    emit();
    return true;
  }

  // ---- Accelerometer guided tilt confirmations (never auto-advances!)
  function confirmTiltStep({ skip = false, nowMs = Date.now(), dropouts = 0 } = {}) {
    const st = stages.accelerometer;
    if (activeStageId !== 'accelerometer' || st.substep !== 'movement') return false;
    const def = TILT_STEPS[st.tiltIndex];
    if (!def) return false;
    const latestAcc = st.imuSamples.length ? st.imuSamples[st.imuSamples.length - 1].acc : null;
    const res = evaluateTiltStep(def, st.tiltBaselineAtt, lastAttitude, st.tiltBaselineAcc, latestAcc, !skip);
    st.tiltResults.push(res);
    st.tiltIndex++;
    if (st.tiltIndex >= TILT_STEPS.length) {
      st.substep = 'review';
      st.state = STAGE_STATE.REVIEWING;
      st.result = computeResult(st, { nowMs, dropouts });
    }
    emit();
    return true;
  }

  function skipAccelerometerMovement(nowMs = Date.now(), dropouts = 0) {
    const st = stages.accelerometer;
    if (activeStageId !== 'accelerometer' || st.substep !== 'movement') return false;
    st.substep = 'review';
    st.state = STAGE_STATE.REVIEWING;
    st.result = computeResult(st, { nowMs, dropouts });
    emit();
    return true;
  }

  // ---- Gyroscope guided rotation confirmation (never auto-advances!)
  function confirmGyroRotation({ skip = false, nowMs = Date.now(), dropouts = 0 } = {}) {
    const st = stages.gyroscope;
    if (activeStageId !== 'gyroscope' || st.substep !== 'movement') return false;
    st.rotationCheck = summarizeRotationSamples(st.rotationGyroSamples, st.rotationAttSamples, { userConfirmed: !skip, skipped: !!skip });
    st.substep = 'review';
    st.state = STAGE_STATE.REVIEWING;
    st.result = computeResult(st, { nowMs, dropouts });
    emit();
    return true;
  }

  // ---- Altitude optional height-change exercise (never auto-advances!)
  function advanceHeightExercise({ skip = false, nowMs = Date.now(), dropouts = 0 } = {}) {
    const st = stages.altitude;
    if (activeStageId !== 'altitude' || st.substep !== 'exercise') return false;
    if (skip) {
      st.heightExercise = evaluateHeightExercise({ skipped: true });
      st.substep = 'review';
      st.state = STAGE_STATE.REVIEWING;
      st.result = computeResult(st, { nowMs, dropouts });
      emit();
      return true;
    }
    if (st.exercisePhase === 'set-ref') {
      if (lastAltitudeCm === null) return false;
      st.exerciseRefCm = lastAltitudeCm;
      altitudeZeroCm = lastAltitudeCm; // display-only zero aligned to reference height
      st.exerciseRaised = [];
      st.exercisePhase = 'raise';
    } else if (st.exercisePhase === 'raise') {
      st.exerciseLowered = [];
      st.exercisePhase = 'lower';
    } else if (st.exercisePhase === 'lower') {
      st.exercisePhase = 'done';
      st.heightExercise = evaluateHeightExercise({
        referenceCm: st.exerciseRefCm,
        raisedSamples: st.exerciseRaised,
        loweredSamples: st.exerciseLowered,
      });
      st.substep = 'review';
      st.state = STAGE_STATE.REVIEWING;
      st.result = computeResult(st, { nowMs, dropouts });
    }
    emit();
    return true;
  }

  // Completes the currently reviewed stage and moves to the next stage (or summary).
  function continueFromReview() {
    const st = stages[activeStageId];
    if (!st) return false;
    if (st.state === STAGE_STATE.REVIEWING) {
      st.state = STAGE_STATE.COMPLETED;
    }
    const next = nextStageId(st.id);
    if (next) openStage(next);
    else openSummary();
    return true;
  }

  function goBack() {
    if (screen === 'summary') {
      const seq = activeSequence();
      openStage(seq[seq.length - 1]);
      return;
    }
    if (screen === 'stage') {
      const prev = prevStageId(activeStageId);
      if (prev) openStage(prev);
      else openSetup();
    }
  }

  // Display-only altitude zero control (NEVER alters recorded raw samples or FC calibration!)
  function setAltitudeZero(cm = lastAltitudeCm) {
    if (!Number.isFinite(cm)) return false;
    altitudeZeroCm = cm;
    emit();
    return true;
  }

  function resetAltitudeZero() {
    altitudeZeroCm = 0;
    emit();
  }

  // ---- telemetry sample ingestion (from poller)
  function recordSample(name, value, ts) {
    if (name === 'MSP_ATTITUDE') {
      lastAttitude = { rollDeg: value.rollDeci / 10, pitchDeg: value.pitchDeci / 10, headingDeg: value.headingDeg, ts };
      const st = activeStageId ? stages[activeStageId] : null;
      if (st && st.state === STAGE_STATE.COLLECTING && !st.paused) {
        if (st.id === 'accelerometer' || st.id === 'gyroscope') {
          pushBounded(st.attSamples, lastAttitude);
          if (st.id === 'gyroscope' && st.substep === 'movement') pushBounded(st.rotationAttSamples, lastAttitude);
        }
      }
      return;
    }

    if (name === 'MSP_RAW_IMU') {
      const st = activeStageId ? stages[activeStageId] : null;
      if (st && st.state === STAGE_STATE.COLLECTING && !st.paused) {
        if (st.id === 'accelerometer' || st.id === 'gyroscope') {
          const rec = { ts, acc: value.acc, gyro: value.gyro };
          if (st.substep === 'stationary') {
            if (st.lastTickAt !== null) st.elapsedMs += Math.max(0, ts - st.lastTickAt);
            st.lastTickAt = ts;
            pushBounded(st.imuSamples, rec);
          } else if (st.id === 'accelerometer' && st.substep === 'movement') {
            pushBounded(st.imuSamples, rec);
          } else if (st.id === 'gyroscope' && st.substep === 'movement') {
            pushBounded(st.rotationGyroSamples, rec);
          }
        }
      }
      return;
    }

    if (name === 'MSP_COMP_GPS') {
      const tog = !!value.updateToggle;
      if (lastCompGpsToggle === null || lastCompGpsToggle !== tog) {
        lastCompGpsToggle = tog;
        sameToggleCount = 0;
      } else {
        sameToggleCount++;
      }
      return;
    }

    if (name === 'MSP_RAW_GPS') {
      const prevGps = lastGps;
      const changed = !prevGps || prevGps.numSat !== value.numSat || prevGps.latE7 !== value.latE7 || prevGps.lonE7 !== value.lonE7;
      const freshUpdate = sameToggleCount < 2 || changed;
      const fixChanged = prevFix !== null && prevFix !== value.fix;
      if (fixChanged) pollsSinceFixChange = 0;
      else if (Number.isFinite(pollsSinceFixChange)) pollsSinceFixChange++;
      prevFix = value.fix;
      lastGps = { ...value, ts, freshUpdate };

      const st = activeStageId ? stages[activeStageId] : null;
      if (st && st.id === 'gps' && st.state === STAGE_STATE.COLLECTING && !st.paused && st.substep === 'stationary') {
        if (st.lastTickAt !== null) st.elapsedMs += Math.max(0, ts - st.lastTickAt);
        st.lastTickAt = ts;
        pushBounded(st.gpsSamples, { ...value, ts, freshUpdate, stale: false });
      }
      return;
    }

    if (name === 'MSP_ALTITUDE') {
      const prevAlt = lastAltitudeCm;
      if (value.altitudeCm === 0) {
        if (zeroPlateauStartTs === null) zeroPlateauStartTs = ts;
      } else {
        zeroPlateauStartTs = null;
      }
      const zeroPlateauMs = zeroPlateauStartTs !== null ? Math.max(0, ts - zeroPlateauStartTs) : 0;
      const st = activeStageId ? stages[activeStageId] : null;
      const lastRecorded = st && st.id === 'altitude' && st.altSamples.length ? st.altSamples[st.altSamples.length - 1] : null;
      const dtMs = lastRecorded ? Math.max(0, ts - lastRecorded.ts) : null;
      const cls = classifyAltitudeProvenance({
        sensors,
        gps: lastGps,
        altitudeCm: value.altitudeCm,
        prevFix,
        pollsSinceFixChange,
        prevAltCm: prevAlt,
        dtMs,
        zeroPlateauMs,
      });
      lastAltitudeCm = value.altitudeCm;

      const sample = {
        ts,
        altitudeCm: value.altitudeCm,
        varioCmS: value.varioCmS,
        provenance: cls.provenance,
        provenanceLabel: cls.label,
        uncertainty: cls.uncertainty,
        sourceSwitch: cls.sourceSwitch,
        jump: cls.jump,
        gpsAltM: lastGps && lastGps.fix ? lastGps.altitudeM : null,
      };
      if (st && st.id === 'altitude' && st.state === STAGE_STATE.COLLECTING && !st.paused) {
        if (st.substep === 'stationary') {
          if (st.lastTickAt !== null) st.elapsedMs += Math.max(0, ts - st.lastTickAt);
          st.lastTickAt = ts;
          pushBounded(st.altSamples, sample);
        } else if (st.substep === 'exercise') {
          if (st.exercisePhase === 'raise') pushBounded(st.exerciseRaised, sample, 200);
          else if (st.exercisePhase === 'lower') pushBounded(st.exerciseLowered, sample, 200);
        }
      }
      return sample;
    }
  }

  function computeResult(st, { nowMs = null, dropouts = 0, interrupted = false } = {}) {
    if (st.id === 'accelerometer') {
      return analyzeAccelerometer(st.imuSamples, { accPresent: sensors.known ? sensors.acc : true, tiltResults: st.tiltResults, dropouts, nowMs, interrupted });
    }
    if (st.id === 'gyroscope') {
      return analyzeGyroscope(st.imuSamples, { gyroPresent: sensors.known ? sensors.gyro : true, rotationCheck: st.rotationCheck, dropouts, nowMs, interrupted });
    }
    if (st.id === 'altitude') {
      return analyzeAltitude(st.altSamples, { sensors, heightExercise: st.heightExercise, dropouts, nowMs, interrupted });
    }
    if (st.id === 'gps') {
      return analyzeGps(st.gpsSamples, { gpsPresent: sensors.known ? sensors.gps : true, unsupported: st.unsupported, dropouts, nowMs, interrupted });
    }
    return null;
  }

  function view() {
    const seq = activeSequence();
    const cur = activeStageId ? stages[activeStageId] : null;
    const stepIndex = cur ? seq.indexOf(cur.id) : -1;
    const targetDurationMs = cur ? targetS[cur.id] * 1000 : 0;
    return {
      screen,
      started,
      includeGps: gpsIncluded,
      sequence: seq,
      activeStageId,
      stepIndex,
      stepCount: seq.length,
      sensors,
      altitudeZeroCm,
      lastAltitudeCm,
      displayAltitudeM: lastAltitudeCm !== null ? (lastAltitudeCm - altitudeZeroCm) / 100 : null,
      lastAttitude,
      lastGps,
      stage: cur ? {
        ...cur,
        meta: STAGE_META[cur.id],
        targetDurationMs,
        stationaryReady: cur.substep === 'stationary' && cur.elapsedMs >= targetDurationMs,
        currentTiltStep: cur.id === 'accelerometer' && cur.substep === 'movement' ? TILT_STEPS[cur.tiltIndex] || null : null,
        tiltTotal: TILT_STEPS.length,
      } : null,
      stages: Object.fromEntries(STAGE_IDS.map((id) => [id, {
        id,
        title: STAGE_META[id].title,
        shortTitle: STAGE_META[id].shortTitle,
        state: stages[id].state,
        substep: stages[id].substep,
        result: stages[id].result,
      }])),
    };
  }

  return {
    view,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    setIncludeGps,
    updateSensors,
    markStreamUnsupported,
    startWorkflow,
    openStage,
    openSetup,
    openSummary,
    beginStationary,
    pauseCollection,
    resumeCollection,
    interruptActive,
    failStage,
    skipStage,
    retestStage,
    finishStationary,
    confirmTiltStep,
    skipAccelerometerMovement,
    confirmGyroRotation,
    advanceHeightExercise,
    continueFromReview,
    goBack,
    setAltitudeZero,
    resetAltitudeZero,
    recordSample,
  };
}
