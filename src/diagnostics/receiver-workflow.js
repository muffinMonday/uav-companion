// Aircraft diagnostics Phase 3: Guided Live Receiver Input Test state machine (Stage B).
//
// Pure workflow engine (no DOM, no Transport, no timers). Consumes epoch- and sequence-stamped
// MSP_RC and MSP_STATUS_EX samples from the shared coordinator poller.
//
// Invariants:
//  - Never auto-advances when a channel moves: explicit user confirmation (or Skip/Retry) is required.
//  - Static MSP_RC values (centred 1500 or non-zero throttle) never count as verified live input.
//  - Active RX_FAILSAFE / FAILSAFE / BOXFAILSAFE prevents crediting channel values as live input.
//  - Out-of-order, cross-epoch or backwards-timestamped samples are discarded.
//  - Interruptions (armed, disconnect, lease lost, background tab) halt live capture immediately and
//    preserve completed observations without silent auto-resume.
import { parseRxLinkState } from './receiver-inspect.js';

export const GUIDED_STEPS = Object.freeze([
  'safety',
  'tx-link',
  'roll',
  'pitch',
  'yaw',
  'throttle',
  'aux',
  'report',
]);

export const STICK_AXES = Object.freeze([
  Object.freeze({ id: 'roll', index: 0, label: 'Roll', letter: 'A', prompt: 'Move the Roll stick gently left and right, then return to centre.' }),
  Object.freeze({ id: 'pitch', index: 1, label: 'Pitch', letter: 'E', prompt: 'Move the Pitch stick gently forward and back, then return to centre.' }),
  Object.freeze({ id: 'yaw', index: 2, label: 'Yaw', letter: 'R', prompt: 'Move the Yaw stick gently left and right, then return to centre.' }),
  Object.freeze({ id: 'throttle', index: 3, label: 'Throttle', letter: 'T', prompt: 'Raise the Throttle stick smoothly and return it to minimum.' }),
]);

export const STEP_META = Object.freeze({
  safety: Object.freeze({ title: 'Safety confirmation', short: 'Safety', help: 'Receiver live testing is read-only and never sends motor commands, but the flight controller may still react if armed with a transmitter. Remove all propellers and confirm motors are inactive before powering the transmitter.' }),
  'tx-link': Object.freeze({ title: 'Transmitter & link check', short: 'Link', help: 'Power on your transmitter and watch the FC failsafe indicator (MSP_STATUS_EX RX_FAILSAFE). Static channel values while failsafe is active are failsafe substitutes, not a live radio link.' }),
  roll: Object.freeze({ title: 'Roll stick check', short: 'Roll', help: 'Move only the Roll stick while watching the channel bars. A deliberate change of at least 80 µs on channel 1 (internal Roll) confirms expected Roll mapping.' }),
  pitch: Object.freeze({ title: 'Pitch stick check', short: 'Pitch', help: 'Move only the Pitch stick while watching the channel bars. If another axis moves instead, your Betaflight channel map or transmitter order differs.' }),
  yaw: Object.freeze({ title: 'Yaw stick check', short: 'Yaw', help: 'Move only the Yaw stick while watching the channel bars. Moving two sticks together can produce an ambiguous reading — retry with one axis at a time.' }),
  throttle: Object.freeze({ title: 'Throttle stick check', short: 'Throttle', help: 'With propellers confirmed removed and the FC disarmed, raise Throttle smoothly and return to minimum. A static non-zero throttle value alone does not prove live input.' }),
  aux: Object.freeze({ title: 'AUX switches (optional)', short: 'AUX', help: 'Toggle any configured AUX switches (channels 5+) one at a time to observe which AUX channels respond. You may skip this step if you do not need switch verification.' }),
  report: Object.freeze({ title: 'Troubleshooting report', short: 'Report', help: 'Evidence-based summary combining automatic configuration inspection and any live channel observations. No settings were modified on the flight controller.' }),
});

export const DELIBERATE_DELTA_US = 80;
export const AMBIGUOUS_SECONDARY_RATIO = 0.6;

export function channelName(index) {
  if (index === 0) return 'Roll';
  if (index === 1) return 'Pitch';
  if (index === 2) return 'Yaw';
  if (index === 3) return 'Throttle';
  return `AUX ${index - 3}`;
}

export function isLiveStep(stepId) {
  return stepId === 'tx-link' || stepId === 'roll' || stepId === 'pitch' || stepId === 'yaw' || stepId === 'throttle' || stepId === 'aux';
}

function makeAxisRecord(axis) {
  return {
    id: axis.id,
    index: axis.index,
    label: axis.label,
    letter: axis.letter,
    state: 'not-started', // not-started | waiting | observing | completed | skipped | unavailable | interrupted
    outcome: 'not-tested', // not-tested | waiting | matched | wrong-channel | ambiguous | no-response | failsafe-active | skipped | unavailable | interrupted
    baseline: null,
    min: null,
    max: null,
    latest: null,
    sampleCount: 0,
    validLinkSamples: 0,
    failsafeSamples: 0,
    observedIndex: null,
    observedLabel: null,
    observedDelta: 0,
    expectedMin: null,
    expectedMax: null,
    expectedDelta: 0,
    summary: 'Not tested yet.',
  };
}

function makeAuxRecord() {
  return {
    state: 'not-started',
    outcome: 'not-tested', // not-tested | observing | observed | no-response | failsafe-active | skipped | unavailable | interrupted
    baseline: null,
    min: null,
    max: null,
    latest: null,
    sampleCount: 0,
    validLinkSamples: 0,
    changedChannels: [], // [{ index, label, baseline, min, max, latest, delta }]
    summary: 'Not tested yet.',
  };
}

// Pure evaluation of a stick axis observation from baseline/min/max and link state.
export function evaluateStickObservation(rec, linkState, deltaThreshold = DELIBERATE_DELTA_US) {
  if (rec.sampleCount === 0) {
    return {
      outcome: 'waiting',
      observedIndex: null,
      observedLabel: null,
      observedDelta: 0,
      expectedMin: null,
      expectedMax: null,
      expectedDelta: 0,
      summary: 'Waiting for MSP_RC telemetry…',
    };
  }
  const chCount = rec.latest ? rec.latest.length : 0;
  if (chCount < 4) {
    return {
      outcome: 'unavailable',
      observedIndex: null,
      observedLabel: null,
      observedDelta: 0,
      expectedMin: null,
      expectedMax: null,
      expectedDelta: 0,
      summary: `Flight controller reported ${chCount} channel(s); at least 4 are required.`,
    };
  }
  const failsafeNow = !!(linkState && linkState.known && linkState.anyFailsafe);
  if (failsafeNow || rec.validLinkSamples === 0) {
    const reason = linkState && linkState.boxFailsafe && !linkState.rxFailsafe
      ? 'Failsafe switch (BOXFAILSAFE) is active; channel values are failsafe-processed and cannot verify stick input.'
      : 'Receiver failsafe (RX_FAILSAFE) is active; MSP_RC values are failsafe substitutes and do not prove live stick input.';
    return {
      outcome: 'failsafe-active',
      observedIndex: null,
      observedLabel: null,
      observedDelta: 0,
      expectedMin: rec.min ? rec.min[rec.index] : null,
      expectedMax: rec.max ? rec.max[rec.index] : null,
      expectedDelta: rec.min && rec.max ? rec.max[rec.index] - rec.min[rec.index] : 0,
      summary: reason,
    };
  }

  const deltas = [];
  for (let i = 0; i < chCount; i++) {
    const d = rec.max[i] - rec.min[i];
    const fromBase = Math.max(Math.abs(rec.max[i] - rec.baseline[i]), Math.abs(rec.min[i] - rec.baseline[i]));
    deltas.push({ index: i, delta: d, fromBase, min: rec.min[i], max: rec.max[i] });
  }
  deltas.sort((a, b) => b.delta - a.delta);
  const expected = deltas.find((x) => x.index === rec.index) || { min: null, max: null, delta: 0 };
  const primary = deltas[0];
  const secondary = deltas[1];

  if (!primary || primary.delta < deltaThreshold) {
    return {
      outcome: 'no-response',
      observedIndex: null,
      observedLabel: null,
      observedDelta: primary ? primary.delta : 0,
      expectedMin: expected.min,
      expectedMax: expected.max,
      expectedDelta: expected.delta,
      summary: `No deliberate ${rec.label} movement observed yet (max variation ${primary ? primary.delta : 0} µs). Static values do not prove responsive input.`,
    };
  }

  if (secondary && secondary.delta >= deltaThreshold && secondary.delta >= primary.delta * AMBIGUOUS_SECONDARY_RATIO) {
    return {
      outcome: 'ambiguous',
      observedIndex: primary.index,
      observedLabel: channelName(primary.index),
      observedDelta: primary.delta,
      expectedMin: expected.min,
      expectedMax: expected.max,
      expectedDelta: expected.delta,
      summary: `Ambiguous response: both ${channelName(primary.index)} (Δ ${primary.delta} µs) and ${channelName(secondary.index)} (Δ ${secondary.delta} µs) moved significantly. Move only ${rec.label} and retry.`,
    };
  }

  if (primary.index === rec.index) {
    return {
      outcome: 'matched',
      observedIndex: primary.index,
      observedLabel: channelName(primary.index),
      observedDelta: primary.delta,
      expectedMin: expected.min,
      expectedMax: expected.max,
      expectedDelta: expected.delta,
      summary: `Observed deliberate ${rec.label} movement (Δ ${primary.delta} µs, range ${primary.min}–${primary.max}). Confirm to continue or retry.`,
    };
  }

  return {
    outcome: 'wrong-channel',
    observedIndex: primary.index,
    observedLabel: channelName(primary.index),
    observedDelta: primary.delta,
    expectedMin: expected.min,
    expectedMax: expected.max,
    expectedDelta: expected.delta,
    summary: `Expected ${rec.label} (channel ${rec.index + 1}), but ${channelName(primary.index)} (channel ${primary.index + 1}) responded (Δ ${primary.delta} µs, range ${primary.min}–${primary.max}).`,
  };
}

export function createReceiverWorkflow(opts = {}) {
  const deltaThreshold = opts.deltaThreshold ?? DELIBERATE_DELTA_US;

  let started = false;
  let step = 'safety';
  let propsConfirmed = false;
  let activeEpoch = null;
  let lastRcSeq = 0;
  let lastRcTs = -Infinity;
  let lastStatusSeq = 0;
  let lastStatusTs = -Infinity;
  let droppedOutOfOrder = 0;
  let latestChannels = [];
  let latestChannelCount = null;
  let latestRcAt = null;
  let latestLinkState = parseRxLinkState(null);
  let latestStatusAt = null;
  let txLinkState = 'not-started'; // not-started | waiting | ready | failsafe-active | skipped | interrupted
  let interrupted = false;
  let interruptedReason = '';

  const axes = Object.fromEntries(STICK_AXES.map((a) => [a.id, makeAxisRecord(a)]));
  let aux = makeAuxRecord();

  function resetAxis(id) {
    const meta = STICK_AXES.find((a) => a.id === id);
    if (!meta) return;
    axes[id] = makeAxisRecord(meta);
    axes[id].state = 'observing';
  }

  function resetAux() {
    aux = makeAuxRecord();
    aux.state = 'observing';
  }

  function enterStep(next) {
    step = next;
    interrupted = false;
    interruptedReason = '';
    if (next === 'tx-link') {
      txLinkState = latestLinkState.known ? (latestLinkState.anyFailsafe ? 'failsafe-active' : 'ready') : 'waiting';
    } else if (axes[next]) {
      const rec = axes[next];
      if (rec.state === 'not-started' || rec.state === 'interrupted') {
        resetAxis(next);
      }
    } else if (next === 'aux') {
      if (aux.state === 'not-started' || aux.state === 'interrupted') {
        resetAux();
        if (latestChannelCount !== null && latestChannelCount <= 4) {
          aux.state = 'unavailable';
          aux.outcome = 'unavailable';
          aux.summary = 'No AUX channels reported beyond the 4 primary channels.';
        }
      }
    }
  }

  function start(epoch) {
    started = true;
    activeEpoch = epoch ?? null;
    lastRcSeq = 0;
    lastRcTs = -Infinity;
    lastStatusSeq = 0;
    lastStatusTs = -Infinity;
    droppedOutOfOrder = 0;
    propsConfirmed = false;
    txLinkState = 'not-started';
    interrupted = false;
    interruptedReason = '';
    for (const a of STICK_AXES) axes[a.id] = makeAxisRecord(a);
    aux = makeAuxRecord();
    step = 'safety';
  }

  function setEpoch(epoch) {
    activeEpoch = epoch;
    lastRcSeq = 0;
    lastRcTs = -Infinity;
    lastStatusSeq = 0;
    lastStatusTs = -Infinity;
  }

  function setPropsConfirmed(v) {
    propsConfirmed = !!v;
  }

  function acceptEpochAndSeq(epoch, seq, ts, lastSeq, lastTs) {
    if (activeEpoch !== null && epoch !== undefined && epoch !== activeEpoch) {
      droppedOutOfOrder++;
      return false;
    }
    if (seq !== undefined && seq <= lastSeq) {
      droppedOutOfOrder++;
      return false;
    }
    if (ts !== undefined && ts < lastTs) {
      droppedOutOfOrder++;
      return false;
    }
    return true;
  }

  function pushStatusSample({ statusEx, ts, epoch, seq }) {
    if (!started || interrupted) return false;
    if (!acceptEpochAndSeq(epoch, seq, ts, lastStatusSeq, lastStatusTs)) return false;
    if (seq !== undefined) lastStatusSeq = seq;
    if (ts !== undefined) lastStatusTs = ts;
    latestStatusAt = ts ?? Date.now();
    latestLinkState = parseRxLinkState(statusEx);

    if (step === 'tx-link') {
      txLinkState = latestLinkState.known ? (latestLinkState.anyFailsafe ? 'failsafe-active' : 'ready') : 'waiting';
    }
    if (axes[step] && axes[step].state === 'observing') {
      const ev = evaluateStickObservation(axes[step], latestLinkState, deltaThreshold);
      Object.assign(axes[step], ev);
    }
    return true;
  }

  function pushRcSample({ channels, channelCount, ts, epoch, seq }) {
    if (!started || interrupted) return false;
    if (!acceptEpochAndSeq(epoch, seq, ts, lastRcSeq, lastRcTs)) return false;
    if (seq !== undefined) lastRcSeq = seq;
    if (ts !== undefined) lastRcTs = ts;
    const arr = Array.isArray(channels) ? channels.slice() : [];
    const count = Number.isInteger(channelCount) ? channelCount : arr.length;
    latestChannels = arr;
    latestChannelCount = count;
    latestRcAt = ts ?? Date.now();

    const failsafeNow = !!(latestLinkState.known && latestLinkState.anyFailsafe);
    const linkUsable = latestLinkState.known ? !latestLinkState.anyFailsafe : false;

    if (axes[step] && axes[step].state === 'observing') {
      const rec = axes[step];
      rec.sampleCount++;
      rec.latest = arr.slice();
      if (count < 4) {
        const ev = evaluateStickObservation(rec, latestLinkState, deltaThreshold);
        Object.assign(rec, ev);
        return true;
      }
      if (failsafeNow || !linkUsable) {
        rec.failsafeSamples++;
        const ev = evaluateStickObservation(rec, latestLinkState, deltaThreshold);
        Object.assign(rec, ev);
        return true;
      }
      // Valid link sample: establish or update clean baseline/min/max (never polluted by prior failsafe substitutes)
      rec.validLinkSamples++;
      if (!rec.baseline || rec.baseline.length !== count) {
        rec.baseline = arr.slice();
        rec.min = arr.slice();
        rec.max = arr.slice();
      } else {
        for (let i = 0; i < count; i++) {
          if (arr[i] < rec.min[i]) rec.min[i] = arr[i];
          if (arr[i] > rec.max[i]) rec.max[i] = arr[i];
        }
      }
      const ev = evaluateStickObservation(rec, latestLinkState, deltaThreshold);
      Object.assign(rec, ev);
    } else if (step === 'aux' && aux.state === 'observing') {
      aux.sampleCount++;
      aux.latest = arr.slice();
      if (count <= 4) {
        aux.state = 'unavailable';
        aux.outcome = 'unavailable';
        aux.summary = 'No AUX channels reported beyond the 4 primary channels.';
        return true;
      }
      if (failsafeNow || !linkUsable) {
        aux.outcome = 'failsafe-active';
        aux.summary = 'Receiver failsafe is active; AUX values are failsafe substitutes.';
        return true;
      }
      aux.validLinkSamples++;
      if (!aux.baseline || aux.baseline.length !== count) {
        aux.baseline = arr.slice();
        aux.min = arr.slice();
        aux.max = arr.slice();
      } else {
        for (let i = 4; i < count; i++) {
          if (arr[i] < aux.min[i]) aux.min[i] = arr[i];
          if (arr[i] > aux.max[i]) aux.max[i] = arr[i];
        }
      }
      const changed = [];
      for (let i = 4; i < count; i++) {
        const delta = aux.max[i] - aux.min[i];
        if (delta >= deltaThreshold) {
          changed.push({
            index: i,
            label: channelName(i),
            baseline: aux.baseline[i],
            min: aux.min[i],
            max: aux.max[i],
            latest: arr[i],
            delta,
          });
        }
      }
      aux.changedChannels = changed;
      if (changed.length > 0) {
        aux.outcome = 'observed';
        aux.summary = `Observed movement on ${changed.map((c) => `${c.label} (${c.min}–${c.max})`).join(', ')}.`;
      } else {
        aux.outcome = 'no-response';
        aux.summary = 'Toggle an AUX switch to observe movement, or skip / finish to view the report.';
      }
    }
    return true;
  }

  function nextStepId(cur) {
    const idx = GUIDED_STEPS.indexOf(cur);
    return idx >= 0 && idx + 1 < GUIDED_STEPS.length ? GUIDED_STEPS[idx + 1] : 'report';
  }
  function prevStepId(cur) {
    const idx = GUIDED_STEPS.indexOf(cur);
    return idx > 0 ? GUIDED_STEPS[idx - 1] : GUIDED_STEPS[0];
  }

  // Explicit user confirmation to advance (never called automatically on channel movement).
  function confirmStep() {
    if (!started || interrupted) return { ok: false, reason: interrupted ? 'interrupted' : 'not-started' };
    if (step === 'safety') {
      if (!propsConfirmed) return { ok: false, reason: 'Confirm propellers are removed and motors are inactive first.' };
      enterStep('tx-link');
      return { ok: true, step };
    }
    if (step === 'tx-link') {
      enterStep('roll');
      return { ok: true, step };
    }
    if (axes[step]) {
      const rec = axes[step];
      if (rec.state === 'observing') {
        const ev = evaluateStickObservation(rec, latestLinkState, deltaThreshold);
        Object.assign(rec, ev);
        rec.state = ev.outcome === 'unavailable' ? 'unavailable' : 'completed';
      }
      enterStep(nextStepId(step));
      return { ok: true, step };
    }
    if (step === 'aux') {
      if (aux.state === 'observing') {
        aux.state = 'completed';
        if (aux.outcome === 'not-tested') aux.outcome = 'no-response';
      }
      enterStep('report');
      return { ok: true, step };
    }
    return { ok: true, step };
  }

  function retryStep() {
    if (!started) return false;
    interrupted = false;
    interruptedReason = '';
    if (step === 'tx-link') {
      txLinkState = latestLinkState.known ? (latestLinkState.anyFailsafe ? 'failsafe-active' : 'ready') : 'waiting';
      return true;
    }
    if (axes[step]) {
      resetAxis(step);
      return true;
    }
    if (step === 'aux') {
      resetAux();
      return true;
    }
    return false;
  }

  function skipStep() {
    if (!started || interrupted || step === 'safety' || step === 'report') return { ok: false };
    if (step === 'tx-link') {
      txLinkState = 'skipped';
    } else if (axes[step]) {
      axes[step].state = 'skipped';
      axes[step].outcome = 'skipped';
      axes[step].summary = 'Skipped by user.';
    } else if (step === 'aux') {
      aux.state = 'skipped';
      aux.outcome = 'skipped';
      aux.summary = 'Skipped by user.';
    }
    enterStep(nextStepId(step));
    return { ok: true, step };
  }

  function back() {
    if (!started || step === 'safety') return false;
    enterStep(prevStepId(step));
    return true;
  }

  function goToStep(target) {
    if (!started || !GUIDED_STEPS.includes(target)) return false;
    if (target !== 'safety' && !propsConfirmed) return false;
    enterStep(target);
    return true;
  }

  function interrupt(reason = 'interrupted') {
    if (!started) return;
    interrupted = true;
    interruptedReason = String(reason || 'interrupted');
    if (step === 'tx-link') {
      txLinkState = 'interrupted';
    } else if (axes[step] && axes[step].state === 'observing') {
      axes[step].state = 'interrupted';
      axes[step].outcome = 'interrupted';
      axes[step].summary = `Interrupted (${interruptedReason}).`;
    } else if (step === 'aux' && aux.state === 'observing') {
      aux.state = 'interrupted';
      aux.outcome = 'interrupted';
      aux.summary = `Interrupted (${interruptedReason}).`;
    }
  }

  function snapshot() {
    return {
      started,
      step,
      stepIndex: GUIDED_STEPS.indexOf(step),
      totalSteps: GUIDED_STEPS.length,
      propsConfirmed,
      txLinkState,
      interrupted,
      interruptedReason,
      latestChannels: latestChannels.slice(),
      latestChannelCount,
      latestRcAt,
      latestLinkState,
      latestStatusAt,
      droppedOutOfOrder,
      axes: STICK_AXES.map((a) => ({ ...axes[a.id] })),
      currentAxis: axes[step] ? { ...axes[step] } : null,
      aux: { ...aux, changedChannels: aux.changedChannels.slice() },
    };
  }

  return {
    start,
    setEpoch,
    setPropsConfirmed,
    pushStatusSample,
    pushRcSample,
    confirmStep,
    retryStep,
    skipStep,
    back,
    goToStep,
    interrupt,
    snapshot,
  };
}
