// Aircraft diagnostics Phase 3: Receiver Diagnostics workspace UI.
//
// Two stages:
//  Stage A — Automatic Receiver Configuration Inspection (runs automatically when entering with a compatible FC).
//  Stage B — Optional Guided Live Receiver Input Test (explicitly initiated by the user; never auto-advances).
//
// Architectural boundaries:
//  - Uses ONLY the shared USB coordinator (coordinator.acquire -> lease) and createSensorPoller.
//  - Read-only: zero configuration writes, UART changes, CLI, binding or motor commands.
//  - Progressive disclosure: automatic inspection near the top, one active guided step, one prominent primary CTA,
//    contextual "?" help collapsed by default, Advanced MSP details collapsed by default.
//  - Incremental DOM updates during live MSP_RC polling: preserves scroll position, keyboard focus and open disclosures.
//  - Text goes through textContent (el() builder); never claims binding success, hardware faults or flight readiness.
import { button, callout, confirmRow, el, icon } from '../preflight/ui-parts.js';
import { toneChip, transmitterCue } from './diag-visuals.js';
import { confidenceVisual, outcomeVisual } from './visual-model.js';
import { COORD } from './coordinator.js';
import { identityText } from './hub-ui.js';
import { evaluateReceiverCompatibility } from './sensor-compat.js';
import { createSensorPoller } from './poller.js';
import {
  CONFIDENCE,
  CONFIDENCE_LABEL,
  analyzeReceiverConfig,
  buildReceiverReport,
  collectReceiverConfig,
} from './receiver-inspect.js';
import {
  GUIDED_STEPS,
  STEP_META,
  STICK_AXES,
  channelName,
  createReceiverWorkflow,
  isLiveStep,
} from './receiver-workflow.js';

const FRESH_MS = 1000;
const BAR_MIN_US = 750;
const BAR_MAX_US = 2250;

const OUTCOME_BADGE = Object.freeze({
  'not-tested': { label: 'Waiting', cls: '' },
  waiting: { label: 'Waiting', cls: 'info' },
  ready: { label: 'Available', cls: 'ok' },
  matched: { label: 'Completed', cls: 'ok' },
  observed: { label: 'Completed', cls: 'ok' },
  completed: { label: 'Completed', cls: 'ok' },
  'wrong-channel': { label: 'Mismatch', cls: 'no' },
  ambiguous: { label: 'Ambiguous', cls: '' },
  'no-response': { label: 'No response', cls: '' },
  'failsafe-active': { label: 'Failsafe active', cls: 'no' },
  skipped: { label: 'Skipped', cls: '' },
  unavailable: { label: 'Unavailable', cls: '' },
  interrupted: { label: 'Interrupted', cls: 'no' },
});

const clampPct = (us) => Math.max(0, Math.min(100, ((us - BAR_MIN_US) / (BAR_MAX_US - BAR_MIN_US)) * 100));

function confidenceBadgeClass(confidence) {
  if (confidence === CONFIDENCE.CONFIRMED_MISMATCH) return 'badge dg-state no';
  if (confidence === CONFIDENCE.POSSIBLE_CAUSE) return 'badge dg-state info';
  return 'badge dg-state';
}

function makeHelpToggle(id, noteId, text, isOpen, onToggle) {
  const btn = button('?', () => onToggle(), { id, cls: 'rx-help-btn dg-help-btn', small: true });
  btn.setAttribute('aria-label', 'Toggle contextual help');
  btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  btn.setAttribute('aria-controls', noteId);
  const note = el('p', 'rx-help-note dg-help-note', text);
  note.id = noteId;
  note.hidden = !isOpen;
  return { btn, note };
}

// Sets a status badge to an icon and a word; the DOM is touched only when the text or tone changes (never on every telemetry tick).
function setBadge(node, cls, label, iconName) {
  const key = `${cls}|${label}|${iconName || ''}`;
  if (node.dataset.k === key) return;
  node.dataset.k = key;
  node.className = cls;
  node.replaceChildren(...(iconName ? [icon(iconName)] : []), document.createTextNode(label));
}
const TONE_ICON = { ok: 'check', info: 'observe', no: 'alert' };

// opts: { coordinator, realAvailable, onConnectReal, onConnectMock, onReconnect }
export function mountReceiverDiagnostics(root, opts) {
  const { coordinator } = opts;
  const wf = createReceiverWorkflow();

  let visible = false;
  let destroyed = false;
  let lease = null;
  let poller = null;
  let staleTimer = null;
  let inspecting = false;
  let acquiring = false;
  let inspectedEpoch = null;
  let inspection = null;
  let inspectStatus = 'waiting'; // waiting | checking | completed | unavailable | interrupted
  let mode = 'inspect'; // inspect | guided | report-only
  let inspectHelpOpen = false;
  let guidedHelpOpen = false;
  let stickMode = null; // instructional only: the user's own statement of their transmitter stick mode; null = not established
  let lastStructureKey = '';
  let lastError = '';
  let lastRcTs = null;
  let lastStatusTs = null;
  let rcStreamState = 'idle';
  let compat = evaluateReceiverCompatibility(null);
  let barRows = [];

  // ---- persistent DOM skeleton (never rebuilt on live MSP_RC ticks!)
  const shell = el('div', 'dg-app rx-shell'); shell.id = 'rx-shell';

  const header = el('header', 'dg-header'); header.id = 'rx-header';
  const hRow = el('div', 'dg-header-row');
  const title = el('h1', 'dg-title', 'Receiver Diagnostics '); title.append(el('span', 'badge', 'Read-only'));
  const connBadge = el('span', 'badge dg-conn'); connBadge.id = 'rx-conn-badge';
  hRow.append(title, connBadge);
  const compatLine = el('p', 'hint'); compatLine.id = 'rx-compat-line';
  const stepper = el('ol', 'rx-stepper'); stepper.id = 'rx-stepper'; stepper.setAttribute('aria-label', 'Receiver guided steps'); stepper.hidden = true;
  header.append(hRow, compatLine, stepper);

  const banner = el('div', 'rx-banner'); banner.id = 'rx-banner'; banner.setAttribute('role', 'status'); banner.hidden = true;
  const bannerText = el('p', ''); banner.append(icon('alert'), bannerText);

  // Stage A card: Automatic Configuration Inspection
  const inspectCard = el('section', 'dash-card dg-section'); inspectCard.id = 'rx-inspect-card';

  // Stage B card: Progressive Guided Step / Troubleshooting Report
  const guidedCard = el('section', 'dash-card dg-section'); guidedCard.id = 'rx-guided-card'; guidedCard.hidden = true;
  // Persistent live observation sub-elements updated in place during stick/link/AUX polling
  const stepObsBox = el('div', 'rx-obs-box'); stepObsBox.id = 'rx-step-obs';
  const stepObsBadge = el('span', 'badge dg-state'); stepObsBadge.id = 'rx-step-obs-badge';
  const stepObsTitle = el('b', '', '');
  const stepObsText = el('p', '', ''); stepObsText.id = 'rx-step-obs-text';
  const stepObsHead = el('div', 'rx-finding-head'); stepObsHead.append(stepObsBadge, stepObsTitle);
  const stepObsKicker = el('p', 'dg-callout-kicker'); stepObsKicker.append(icon('observe'), el('span', '', 'Live observation'));
  stepObsBox.append(stepObsKicker, stepObsHead, stepObsText);

  // Persistent Live Channel Bars card (updated incrementally in place!)
  const barsCard = el('section', 'dash-card dg-section'); barsCard.id = 'rx-bars-card'; barsCard.hidden = true;
  const barsHead = el('div', 'rx-card-head');
  const barsTitle = el('h2', 'section-title', 'Live receiver channels');
  const barsHeadRight = el('div', 'rx-head-right');
  const freshBadge = el('span', 'badge dg-state'); freshBadge.id = 'rx-fresh-badge';
  const failsafeBadge = el('span', 'badge dg-state'); failsafeBadge.id = 'rx-failsafe-badge';
  barsHeadRight.append(freshBadge, failsafeBadge);
  barsHead.append(barsTitle, barsHeadRight);
  const barsNote = el('p', 'hint'); barsNote.id = 'rx-bars-note';
  const barsList = el('ul', 'rx-bars-list'); barsList.id = 'rx-bars-list'; barsList.setAttribute('aria-label', 'Receiver channel bars');
  barsCard.append(barsHead, barsNote, barsList);

  // Collapsed Advanced MSP information disclosure (persists open/closed state across live updates!)
  const advCard = el('section', 'dash-card dg-section'); advCard.id = 'rx-adv-card'; advCard.hidden = true;
  const advDetails = el('details', 'dg-evidence'); advDetails.id = 'rx-adv-details';
  advDetails.append(el('summary', '', 'Advanced MSP details'));
  const advDl = el('dl'); advDl.id = 'rx-adv-dl';
  const advRows = {};
  for (const [k, label] of [
    ['firmware', 'Firmware / API'],
    ['feature', 'MSP_FEATURE_CONFIG'],
    ['rxConfig', 'MSP_RX_CONFIG'],
    ['serial', 'MSP_CF_SERIAL_CONFIG'],
    ['rxMap', 'MSP_RX_MAP'],
    ['buildInfo', 'MSP_BUILD_INFO options'],
    ['status', 'MSP_STATUS_EX flags'],
    ['rc', 'MSP_RC live & RTT'],
    ['epoch', 'Coordinator epoch'],
  ]) {
    const dt = el('dt', '', label);
    const dd = el('dd', '', '–'); dd.id = `rx-adv-${k}`;
    advDl.append(dt, dd);
    advRows[k] = dd;
  }
  advDetails.append(advDl);
  advCard.append(advDetails);

  shell.append(header, banner, inspectCard, guidedCard, barsCard, advCard);
  root.replaceChildren(shell);

  // ---- polling & lease lifecycle
  function clearStaleTimer() {
    if (staleTimer !== null) { clearTimeout(staleTimer); staleTimer = null; }
  }
  function scheduleStaleCheck() {
    clearStaleTimer();
    if (!visible || !poller || !poller.isRunning()) return;
    staleTimer = setTimeout(() => {
      staleTimer = null;
      paintLive();
      scheduleStaleCheck();
    }, 350);
  }
  function stopPoller() {
    clearStaleTimer();
    if (poller) { poller.stop(); poller = null; }
    rcStreamState = 'idle';
  }
  function releaseLease() {
    stopPoller();
    if (lease) { lease.release(); lease = null; }
  }

  async function ensureLease() {
    const cv = coordinator.view();
    if (cv.state !== COORD.READ_ONLY) { lastError = 'Connect a flight controller over USB first.'; return null; }
    if (!compat.verified) { lastError = compat.reason || 'Firmware compatibility is not verified.'; return null; }
    if (lease && lease.active) return lease;
    if (acquiring) return null;
    acquiring = true;
    try {
      const r = await coordinator.acquire('receiver');
      if (!r.ok) {
        lastError = r.reason || 'Could not acquire read-only USB lease.';
        return null;
      }
      lease = r.lease;
      lastError = '';
      return lease;
    } finally {
      acquiring = false;
    }
  }

  function formatInterruptReason(reason) {
    if (reason === 'armed') return 'The aircraft reported armed. Live receiver testing stopped immediately.';
    if (reason === 'armed-unknown') return 'The armed state could not be verified. Live receiver testing stopped.';
    if (reason === 'hidden' || reason === 'pagehide') return 'This tab moved to the background, so live receiver polling stopped. Resume explicitly when ready.';
    if (reason === 'connection-ended' || reason === 'transport-closed') return 'The USB connection ended. Displayed channel values are frozen and stale.';
    return `Live receiver polling stopped (${reason}).`;
  }

  function startLivePolling() {
    stopPoller();
    if (!visible || !lease || !lease.active || mode !== 'guided') return;
    const snap = wf.snapshot();
    if (!isLiveStep(snap.step) || snap.interrupted) return;
    wf.setEpoch(lease.epoch);
    poller = createSensorPoller({
      lease,
      onSample(sample) {
        if (destroyed || !visible) return;
        if (sample.name === 'MSP_STATUS_EX') {
          lastStatusTs = sample.ts;
          wf.pushStatusSample({ statusEx: sample.value, ts: sample.ts, epoch: sample.epoch, seq: sample.seq });
        } else if (sample.name === 'MSP_RC') {
          lastRcTs = sample.ts;
          wf.pushRcSample({
            channels: sample.value.channels,
            channelCount: sample.value.channelCount,
            ts: sample.ts,
            epoch: sample.epoch,
            seq: sample.seq,
          });
        }
        paintLive();
      },
      onStreamState(name, state) {
        if (name === 'MSP_RC') rcStreamState = state;
        paintLive();
      },
      onInterrupted(reason) {
        stopPoller();
        lease = null;
        wf.interrupt(reason);
        lastError = formatInterruptReason(reason);
        paintStructure(true);
        paintLive();
      },
    });
    poller.configure([
      { name: 'MSP_STATUS_EX', priority: 1, intervalMs: 250 },
      { name: 'MSP_RC', priority: 2, intervalMs: 40 },
    ]);
    poller.start();
    scheduleStaleCheck();
    paintLive();
  }

  async function runAutomaticInspection({ force = false } = {}) {
    if (destroyed || !visible) return;
    const cv = coordinator.view();
    compat = evaluateReceiverCompatibility(cv.identity);
    if (cv.state !== COORD.READ_ONLY || !compat.verified) {
      paintStructure(true);
      return;
    }
    if (inspecting) return;
    if (!force && inspectedEpoch === cv.epoch && inspection) {
      paintStructure();
      return;
    }
    inspecting = true;
    inspectStatus = 'checking';
    lastError = '';
    stopPoller();
    paintStructure(true);
    try {
      const l = await ensureLease();
      if (!l || !visible || destroyed) {
        inspectStatus = 'interrupted';
        paintStructure(true);
        return;
      }
      const res = await collectReceiverConfig(l);
      if (destroyed || !visible) return;
      if (!res.ok) {
        inspectStatus = 'interrupted';
        lastError = formatInterruptReason(res.reason);
        lease = null;
        paintStructure(true);
        return;
      }
      const latestCv = coordinator.view();
      compat = evaluateReceiverCompatibility(latestCv.identity);
      inspection = analyzeReceiverConfig({ identity: latestCv.identity, compat, reads: res.reads });
      inspectedEpoch = latestCv.epoch;
      inspectStatus = inspection.status === 'unavailable' ? 'unavailable' : 'completed';
      // Release lease when idle on Stage A so nothing holds USB unnecessarily until user starts Stage B
      releaseLease();
      paintStructure(true);
      paintAdvanced();
    } finally {
      inspecting = false;
    }
  }

  async function startGuidedFlow() {
    lastError = '';
    const cv = coordinator.view();
    compat = evaluateReceiverCompatibility(cv.identity);
    if (cv.state !== COORD.READ_ONLY || !compat.verified) {
      paintStructure(true);
      return;
    }
    const l = await ensureLease();
    if (!l) {
      paintStructure(true);
      return;
    }
    wf.start(l.epoch);
    // Seed initial link/channels from Stage A inspection if available so tx-link starts informed (still requires live confirmation)
    mode = 'guided';
    guidedHelpOpen = false;
    paintStructure(true);
    paintLive();
  }

  async function syncPollingForCurrentStep() {
    if (mode !== 'guided' || !visible) {
      releaseLease();
      return;
    }
    const snap = wf.snapshot();
    if (isLiveStep(snap.step) && !snap.interrupted) {
      const l = await ensureLease();
      if (!l) {
        wf.interrupt('lease-unavailable');
        paintStructure(true);
        return;
      }
      if (!poller || !poller.isRunning()) startLivePolling();
      else {
        wf.setEpoch(l.epoch);
        paintLive();
      }
    } else {
      stopPoller();
      if (snap.step === 'report') releaseLease();
    }
  }

  // ---- rendering helpers
  function paintHeader(cv) {
    if (cv.state === COORD.READ_ONLY) {
      const id = identityText(cv.identity);
      connBadge.className = 'badge dg-conn ok';
      connBadge.textContent = id ? `Connected · ${id}` : 'Connected';
    } else if (cv.state === COORD.MOTOR_OWNED) {
      connBadge.className = 'badge dg-conn';
      connBadge.textContent = 'USB in Motor Bench';
    } else if (cv.state === COORD.RECOVERY) {
      connBadge.className = 'badge dg-conn no';
      connBadge.textContent = 'Motor Bench recovery';
    } else {
      connBadge.className = 'badge dg-conn';
      connBadge.textContent = cv.connecting ? 'Connecting…' : 'Not connected';
    }

    if (cv.state === COORD.READ_ONLY) {
      compatLine.textContent = compat.verified ? compat.label : `${compat.label}. ${compat.reason}`;
    } else {
      compatLine.textContent = 'Connect a compatible Betaflight flight controller over USB to inspect receiver configuration and test live input.';
    }

    // Banner
    let bText = '';
    let bKind = '';
    if (lastError) { bText = lastError; bKind = 'no'; }
    else if (cv.error) { bText = cv.error; bKind = 'no'; }
    else if (cv.refusal && cv.refusal.reason) { bText = cv.refusal.reason; bKind = 'no'; }
    else if (cv.state === COORD.READ_ONLY && !compat.verified) {
      bText = compat.reason;
      bKind = compat.status === 'identifying' ? '' : 'no';
    }
    banner.hidden = !bText;
    if (bText) {
      banner.dataset.kind = bKind;
      bannerText.textContent = bText;
    }
  }

  function paintStepper() {
    if (mode !== 'guided') { stepper.hidden = true; return; }
    stepper.hidden = false;
    const snap = wf.snapshot();
    stepper.replaceChildren();
    for (const sid of GUIDED_STEPS) {
      const li = el('li');
      const meta = STEP_META[sid];
      let st = 'not-started';
      let sub = 'Waiting';
      if (sid === 'safety') {
        st = snap.propsConfirmed ? 'completed' : 'not-started';
        sub = snap.propsConfirmed ? 'Done' : 'Waiting';
      } else if (sid === 'tx-link') {
        st = snap.txLinkState;
        sub = (OUTCOME_BADGE[st] || { label: 'Waiting' }).label;
      } else if (sid === 'aux') {
        st = snap.aux.outcome === 'observed' ? 'completed' : snap.aux.state;
        sub = (OUTCOME_BADGE[snap.aux.outcome] || { label: 'Optional' }).label;
      } else if (sid === 'report') {
        st = snap.step === 'report' ? 'completed' : 'not-started';
        sub = snap.step === 'report' ? 'Ready' : 'Summary';
      } else {
        const ax = snap.axes.find((a) => a.id === sid);
        st = ax ? ax.outcome : 'not-started';
        sub = ax ? (OUTCOME_BADGE[ax.outcome] || { label: 'Waiting' }).label : 'Waiting';
      }
      const b = el('button', 'rx-step-btn');
      b.type = 'button';
      b.dataset.step = sid;
      b.dataset.state = st;
      if (snap.step === sid) b.setAttribute('aria-current', 'step');
      b.disabled = sid !== 'safety' && !snap.propsConfirmed;
      const subEl = el('span', 'rx-step-sub'); subEl.append(icon(outcomeVisual(st).icon), document.createTextNode(sub));
      b.append(document.createTextNode(meta.short), subEl);
      b.addEventListener('click', () => {
        if (wf.goToStep(sid)) {
          guidedHelpOpen = false;
          paintStructure(true);
          syncPollingForCurrentStep();
        }
      });
      li.append(b);
      stepper.append(li);
    }
  }

  function renderFindingsList(findings, idPrefix) {
    const ul = el('ul', 'rx-findings');
    ul.id = `${idPrefix}-findings`;
    const order = { 'confirmed-mismatch': 0, 'possible-cause': 1, unknown: 2 };
    for (const f of [...findings].sort((a, b) => (order[a.confidence] ?? 3) - (order[b.confidence] ?? 3))) {
      const li = el('li', 'rx-finding');
      li.dataset.finding = f.id;
      li.dataset.confidence = f.confidence;
      const head = el('div', 'rx-finding-head');
      const cv2 = confidenceVisual(f.confidence);
      const badge = el('span', confidenceBadgeClass(f.confidence)); badge.append(icon(cv2.icon), document.createTextNode(f.confidenceLabel));
      head.append(badge, el('span', 'rx-finding-title', f.title));
      li.append(head, el('p', '', f.explanation));
      if (f.suggestedAction) {
        const act = el('p', 'rx-finding-action', `Suggested action: ${f.suggestedAction}`);
        li.append(act);
      }
      ul.append(li);
    }
    return ul;
  }

  function paintInspectCard(cv) {
    inspectCard.replaceChildren();
    const head = el('div', 'rx-card-head');
    const titleEl = el('h2', 'section-title', 'Automatic receiver configuration inspection');
    const right = el('div', 'rx-head-right');
    const statusBadge = el('span', 'badge dg-state');
    statusBadge.id = 'rx-inspect-status';
    if (cv.state !== COORD.READ_ONLY) {
      statusBadge.textContent = 'Waiting';
    } else if (!compat.verified) {
      statusBadge.textContent = compat.status === 'identifying' ? 'Waiting' : 'Unavailable';
    } else if (inspectStatus === 'checking') {
      statusBadge.className = 'badge dg-state info';
      statusBadge.textContent = 'Checking';
    } else if (inspectStatus === 'interrupted') {
      statusBadge.className = 'badge dg-state no';
      statusBadge.textContent = 'Interrupted';
    } else if (inspectStatus === 'unavailable') {
      statusBadge.textContent = 'Unavailable';
    } else if (inspection) {
      statusBadge.className = 'badge dg-state ok';
      statusBadge.textContent = 'Completed';
    } else {
      statusBadge.textContent = 'Available';
    }

    const help = makeHelpToggle(
      'rx-inspect-help-toggle',
      'rx-inspect-help-note',
      'Reads receiver mode, serial provider, UART assignments, channel map, compiled firmware options (MSP_BUILD_INFO), failsafe flags and initial RC channels. Strictly read-only: no FC settings are ever changed.',
      inspectHelpOpen,
      () => { inspectHelpOpen = !inspectHelpOpen; paintInspectCard(coordinator.view()); },
    );
    right.append(statusBadge, help.btn);
    head.append(titleEl, right);
    inspectCard.append(head, help.note);

    // Disconnected or non-read-only state
    if (cv.state !== COORD.READ_ONLY) {
      const msg = cv.state === COORD.DISCONNECTED
        ? 'Connect your flight controller over USB to inspect its receiver configuration automatically.'
        : 'Finish and disconnect the Motor Bench before running read-only Receiver Diagnostics.';
      inspectCard.append(el('p', '', msg));
      const actions = el('div', 'rx-actions');
      if (cv.canConnect) {
        if (opts.realAvailable) actions.append(button('Connect USB', () => opts.onConnectReal && opts.onConnectReal(), { id: 'rx-connect-real', primary: true }));
        if (opts.onConnectMock) actions.append(button('Connect simulated aircraft', () => opts.onConnectMock && opts.onConnectMock(), { id: 'rx-connect-mock', primary: !opts.realAvailable }));
      }
      if (cv.canReconnect) actions.append(button('Reconnect USB', () => opts.onReconnect && opts.onReconnect(), { id: 'rx-reconnect' }));
      if (actions.childNodes.length) inspectCard.append(actions);
      return;
    }

    // Connected, waiting for identity or incompatible
    if (!compat.verified) {
      inspectCard.append(el('p', '', compat.reason));
      const actions = el('div', 'rx-actions');
      if ((compat.status === 'incomplete' || compat.status === 'transport-error') && cv.canRetryIdentity && coordinator.retryIdentity) {
        actions.append(button('Retry identification', () => coordinator.retryIdentity(), { id: 'rx-btn-retry-id', primary: true }));
      }
      if (cv.canDisconnect) actions.append(button('Disconnect USB', () => coordinator.disconnect(), { id: 'rx-btn-disconnect' }));
      if (actions.childNodes.length) inspectCard.append(actions);
      return;
    }

    if (inspectStatus === 'checking') {
      inspectCard.append(el('p', '', 'Reading receiver mode, serial ports, channel map, build options, failsafe state and channels…'));
      return;
    }

    if (!inspection) {
      inspectCard.append(el('p', '', inspectStatus === 'interrupted' ? 'Inspection was interrupted before completing.' : 'Ready to inspect receiver configuration.'));
      const actions = el('div', 'rx-actions');
      actions.append(button('Inspect receiver configuration', () => runAutomaticInspection({ force: true }), { id: 'rx-btn-reinspect', primary: true }));
      inspectCard.append(actions);
      return;
    }

    // Concise summary grid
    // Existing facts, grouped: Connection, Signal and Controls. A card says whether the value was read or is unavailable; reading a value is not a verdict.
    const groups = el('div', 'rx-fact-groups'); groups.id = 'rx-inspect-facts';
    const FACT_GROUPS = [
      ['Connection', 'usb', [
        ['Receiver mode', inspection.mode.label || 'Unavailable'],
        ['Configured protocol', inspection.configuredProtocol.label],
        ['Serial RX UART', inspection.serialPorts.summary],
        ['Compiled support', inspection.compiledSupport.label],
      ]],
      ['Signal', 'radio', [
        ['Link / failsafe', inspection.linkState.label],
        ['Channels', inspection.channels.available ? String(inspection.channels.channelCount) : 'Unavailable'],
      ]],
      ['Controls', 'settings', [
        ['Channel map', inspection.channelMap.orderString || (inspection.channelMap.available ? 'Invalid' : 'Unavailable')],
        ['Receiver hardware', inspection.hardwareIdentification],
      ]],
    ];
    for (const [gTitle, gIcon, items] of FACT_GROUPS) {
      const g = el('section', 'rx-fact-group'); g.dataset.group = gTitle.toLowerCase();
      const gh = el('h3', 'rx-group-title'); gh.append(icon(gIcon), document.createTextNode(gTitle));
      const grid = el('div', 'rx-facts-grid');
      for (const [k, v] of items) {
        const missing = /^(unavailable|invalid|unknown)\b/i.test(String(v));
        const box = el('div', 'rx-fact'); box.dataset.state = missing ? 'unavailable' : 'read';
        const st = el('span', 'rx-fact-state'); st.append(icon(missing ? 'help' : 'info'), document.createTextNode(missing ? 'Unavailable' : 'Read from the flight controller'));
        box.append(el('span', 'rx-fact-k', k), el('span', 'rx-fact-v', v), st);
        grid.append(box);
      }
      g.append(gh, grid); groups.append(g);
    }
    inspectCard.append(groups);

    // Findings
    inspectCard.append(renderFindingsList(inspection.findings, 'rx-inspect'));

    // Actions (when in Stage A inspect mode)
    if (mode === 'inspect') {
      const actions = el('div', 'rx-actions');
      actions.append(button('Start guided live input test', () => startGuidedFlow(), { id: 'rx-btn-start-live', primary: true }));
      actions.append(button('Re-inspect configuration', () => runAutomaticInspection({ force: true }), { id: 'rx-btn-reinspect' }));
      actions.append(button('Troubleshooting summary', () => { mode = 'report-only'; paintStructure(true); }, { id: 'rx-btn-view-report' }));
      inspectCard.append(actions);
    }
  }

  function paintReportContent(container, report) {
    container.append(el('h3', 'section-title', report.headline));
    const grid = el('div', 'rx-facts-grid'); grid.id = 'rx-report-facts';
    for (const f of report.summaryFacts) {
      const box = el('div', 'rx-fact');
      box.append(el('span', 'rx-fact-k', f.label), el('span', 'rx-fact-v', f.value));
      grid.append(box);
    }
    container.append(grid);

    if (report.findings.length > 0) {
      container.append(renderFindingsList(report.findings, 'rx-report'));
    }

    if (report.axes && report.axes.length > 0) {
      const axHeading = el('h3', 'section-title', 'Guided stick & switch verification');
      const axList = el('ul', 'rx-axis-table'); axList.id = 'rx-report-axes';
      for (const a of report.axes) {
        const li = el('li', 'rx-axis-row');
        li.dataset.axis = a.id;
        li.dataset.outcome = a.outcome;
        const badgeInfo = OUTCOME_BADGE[a.outcome] || { label: a.outcome, cls: '' };
        const left = el('div', 'rx-axis-row-main');
        const ov = outcomeVisual(a.outcome);
        left.append(el('b', '', `${a.label} (${a.letter})`), toneChip(badgeInfo.label, { icon: ov.icon, tone: ov.tone }));
        const detail = el('span', 'rx-axis-detail', a.summary);
        li.append(left, detail);
        axList.append(li);
      }
      if (report.auxSummary) {
        const li = el('li', 'rx-axis-row');
        li.dataset.axis = 'aux';
        li.dataset.outcome = report.auxSummary.outcome;
        const badgeInfo = OUTCOME_BADGE[report.auxSummary.outcome] || { label: report.auxSummary.outcome, cls: '' };
        const left = el('div', 'rx-axis-row-main');
        const ovx = outcomeVisual(report.auxSummary.outcome);
        left.append(el('b', '', 'AUX switches'), toneChip(badgeInfo.label, { icon: ovx.icon, tone: ovx.tone }));
        li.append(left, el('span', 'rx-axis-detail', report.auxSummary.summary));
        axList.append(li);
      }
      container.append(axHeading, axList);
    }

    const lim = el('ul', 'rx-limits');
    for (const line of report.limitations) lim.append(el('li', '', line));
    container.append(lim);
  }

  function paintGuidedCard() {
    guidedCard.replaceChildren();
    if (mode === 'inspect') {
      guidedCard.hidden = true;
      return;
    }
    guidedCard.hidden = false;

    if (mode === 'report-only') {
      const head = el('div', 'rx-card-head');
      head.append(el('h2', 'section-title', 'Troubleshooting report'));
      guidedCard.append(head);
      const report = buildReceiverReport({ inspection, guided: null });
      paintReportContent(guidedCard, report);
      const actions = el('div', 'rx-actions');
      actions.append(button('Start guided live input test', () => startGuidedFlow(), { id: 'rx-btn-start-live-from-report', primary: true }));
      actions.append(button('Back to inspection', () => { mode = 'inspect'; paintStructure(true); }, { id: 'rx-btn-back-inspect' }));
      guidedCard.append(actions);
      return;
    }

    const snap = wf.snapshot();
    const meta = STEP_META[snap.step];
    const head = el('div', 'rx-card-head');
    const titleEl = el('h2', 'section-title', `Step ${snap.stepIndex + 1} of ${snap.totalSteps}: ${meta.title}`);
    const right = el('div', 'rx-head-right');
    const stBadge = el('span', 'badge dg-state');
    stBadge.id = 'rx-guided-status';
    if (snap.interrupted) { stBadge.className = 'badge dg-state no'; stBadge.textContent = 'Interrupted'; }
    else if (snap.step === 'report') { stBadge.className = 'badge dg-state ok'; stBadge.textContent = 'Completed'; }
    else { stBadge.className = 'badge dg-state info'; stBadge.textContent = isLiveStep(snap.step) ? 'Available' : 'Waiting'; }

    const help = makeHelpToggle(
      'rx-guided-help-toggle',
      'rx-guided-help-note',
      meta.help,
      guidedHelpOpen,
      () => { guidedHelpOpen = !guidedHelpOpen; paintGuidedCard(); paintLive(); },
    );
    right.append(stBadge, help.btn);
    head.append(titleEl, right);
    guidedCard.append(head, help.note);

    if (snap.step === 'safety') {
      guidedCard.append(callout('safety', { title: 'Before powering on your transmitter for live channel verification, confirm that the aircraft is physically safe on the bench.' }));
      guidedCard.append(confirmRow({
        id: 'rx-props-confirm',
        label: 'Propellers are removed and motors are inactive',
        help: 'Receiver Diagnostics is read-only and never sends motor commands, but an armed flight controller can spin motors if a transmitter switch is toggled.',
        checked: snap.propsConfirmed,
        onChange: (checked) => {
          wf.setPropsConfirmed(checked);
          const btn = document.getElementById('rx-btn-confirm');
          if (btn) btn.disabled = !checked;
          paintStepper();
        },
      }));
      const actions = el('div', 'rx-actions');
      actions.append(button('Continue to transmitter & link check', () => {
        const r = wf.confirmStep();
        if (r.ok) { guidedHelpOpen = false; paintStructure(true); syncPollingForCurrentStep(); }
      }, { id: 'rx-btn-confirm', primary: true, disabled: !snap.propsConfirmed }));
      actions.append(button('Cancel guided test', () => {
        releaseLease();
        mode = 'inspect';
        paintStructure(true);
      }, { id: 'rx-btn-cancel-guided' }));
      guidedCard.append(actions);
      return;
    }

    if (snap.step === 'report') {
      const report = buildReceiverReport({ inspection, guided: snap });
      paintReportContent(guidedCard, report);
      const actions = el('div', 'rx-actions');
      actions.append(button('Run live input test again', () => startGuidedFlow(), { id: 'rx-btn-restart-live', primary: true }));
      actions.append(button('Re-inspect configuration', () => { mode = 'inspect'; runAutomaticInspection({ force: true }); }, { id: 'rx-btn-report-reinspect' }));
      actions.append(button('Back to inspection', () => { mode = 'inspect'; paintStructure(true); }, { id: 'rx-btn-back-inspect' }));
      guidedCard.append(actions);
      return;
    }

    // Live steps: tx-link, roll, pitch, yaw, throttle, aux
    let instruction = '';
    if (snap.step === 'tx-link') {
      instruction = 'Power on your transmitter and verify that receiver failsafe clears below. Static values alone do not confirm a live link.';
    } else if (snap.step === 'aux') {
      instruction = 'Optionally toggle your AUX switches one at a time and check which AUX channels move below.';
    } else {
      const axMeta = STICK_AXES.find((a) => a.id === snap.step);
      instruction = axMeta ? axMeta.prompt : '';
    }
    const ac = callout('action', { id: 'rx-instruction', title: instruction });
    guidedCard.append(ac);
    // Stick checks: a stylized transmitter above the live bars (instruction only; never changes what is measured or when a step passes)
    const axMeta2 = STICK_AXES.find((a) => a.id === snap.step);
    if (axMeta2 && !snap.interrupted) {
      guidedCard.append(transmitterCue({ axisKey: axMeta2.id, axisLabel: axMeta2.label, stickMode, channelMap: inspection ? inspection.channelMap : null, onMode: (v) => { stickMode = v === '' ? null : Number(v); paintGuidedCard(); paintLive(); const sel = document.getElementById('rx-stick-mode'); if (sel) sel.focus({ preventScroll: true }); } }));
    }
    // Re-attach persistent live observation box (updated in place on every tick!)
    guidedCard.append(stepObsBox);

    const actions = el('div', 'rx-actions');
    if (snap.interrupted) {
      actions.append(button('Resume / Retry step', async () => {
        lastError = '';
        wf.retryStep();
        paintStructure(true);
        await syncPollingForCurrentStep();
      }, { id: 'rx-btn-retry', primary: true }));
      actions.append(button('View partial report', () => {
        stopPoller();
        releaseLease();
        wf.goToStep('report');
        paintStructure(true);
      }, { id: 'rx-btn-partial-report' }));
    } else {
      const primaryLabel = snap.step === 'tx-link'
        ? 'Continue to stick check'
        : snap.step === 'aux'
          ? 'Finish & view report'
          : 'Confirm & continue';
      actions.append(button(primaryLabel, () => {
        const r = wf.confirmStep();
        if (r.ok) { guidedHelpOpen = false; paintStructure(true); syncPollingForCurrentStep(); }
      }, { id: 'rx-btn-confirm', primary: true }));
      if (snap.step !== 'tx-link') {
        actions.append(button('Retry', () => {
          wf.retryStep();
          paintLive();
        }, { id: 'rx-btn-retry' }));
      }
      actions.append(button(snap.step === 'aux' ? 'Skip AUX check' : 'Skip', () => {
        const r = wf.skipStep();
        if (r.ok) { guidedHelpOpen = false; paintStructure(true); syncPollingForCurrentStep(); }
      }, { id: 'rx-btn-skip' }));
      actions.append(button('Back', () => {
        if (wf.back()) { guidedHelpOpen = false; paintStructure(true); syncPollingForCurrentStep(); }
      }, { id: 'rx-btn-back' }));
    }
    guidedCard.append(actions);
  }

  // Ensures exactly `count` persistent channel bar DOM rows exist; never rebuilds rows while count is unchanged!
  function ensureBarRows(count) {
    if (barRows.length === count) return;
    barsList.replaceChildren();
    barRows = [];
    for (let i = 0; i < count; i++) {
      const li = el('li', 'rx-bar-row');
      li.id = `rx-ch-${i}`;
      li.dataset.channel = String(i);
      const nameWrap = el('div', 'rx-bar-name');
      const labelEl = el('span', '', channelName(i));
      const subEl = el('span', 'rx-bar-sub', `Ch ${i + 1}`);
      nameWrap.append(labelEl, subEl);

      const track = el('div', 'rx-bar-track');
      track.setAttribute('role', 'meter');
      track.setAttribute('aria-label', `${channelName(i)} channel value`);
      track.setAttribute('aria-valuemin', String(BAR_MIN_US));
      track.setAttribute('aria-valuemax', String(BAR_MAX_US));
      const center = el('span', 'rx-bar-center');
      const range = el('span', 'rx-bar-range'); range.hidden = true;
      const fill = el('span', 'rx-bar-fill');
      track.append(center, range, fill);

      const valEl = el('span', 'rx-bar-val', '–');
      li.append(nameWrap, track, valEl);
      barsList.append(li);
      barRows.push({ li, labelEl, subEl, track, range, fill, valEl });
    }
  }

  function paintLive() {
    const snap = wf.snapshot();
    const showBars = mode === 'guided' && isLiveStep(snap.step);
    barsCard.hidden = !showBars;

    if (showBars) {
      const now = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
      const stale = lastRcTs !== null && (now - lastRcTs) > FRESH_MS;
      const channels = snap.latestChannels;
      const failsafeActive = !!(snap.latestLinkState && snap.latestLinkState.known && snap.latestLinkState.anyFailsafe);

      // Freshness badge
      if (snap.interrupted) setBadge(freshBadge, 'badge dg-state no', 'Interrupted', 'alert');
      else if (rcStreamState === 'not-answering') setBadge(freshBadge, 'badge dg-state no', 'Not answering', 'alert');
      else if (lastRcTs === null) setBadge(freshBadge, 'badge dg-state info', 'Waiting', 'clock');
      else if (stale) setBadge(freshBadge, 'badge dg-state no', 'Stale', 'alert');
      else setBadge(freshBadge, 'badge dg-state ok', 'Live', 'observe');

      // Failsafe badge
      if (!snap.latestLinkState || !snap.latestLinkState.known) setBadge(failsafeBadge, 'badge dg-state', 'Link unknown', 'help');
      else if (failsafeActive) setBadge(failsafeBadge, 'badge dg-state no', snap.latestLinkState.boxFailsafe && !snap.latestLinkState.rxFailsafe ? 'BOXFAILSAFE active' : 'RX_FAILSAFE active', 'alert');
      else setBadge(failsafeBadge, 'badge dg-state ok', 'No active RX failsafe', 'check');

      if (channels.length === 0) {
        ensureBarRows(0);
        barsNote.textContent = snap.latestChannelCount === 0
          ? 'Flight controller reported 0 receiver channels (MSP_RC empty).'
          : 'Waiting for MSP_RC channel telemetry…';
      } else {
        const expectedIdx = snap.currentAxis ? snap.currentAxis.index : -1;
        const respondingIdx = snap.currentAxis && (snap.currentAxis.outcome === 'matched' || snap.currentAxis.outcome === 'wrong-channel')
          ? snap.currentAxis.observedIndex
          : -1;
        const auxChanged = new Set(snap.step === 'aux' ? snap.aux.changedChannels.map((c) => c.index) : []);
        const recMin = snap.currentAxis ? snap.currentAxis.min : snap.step === 'aux' ? snap.aux.min : null;
        const recMax = snap.currentAxis ? snap.currentAxis.max : snap.step === 'aux' ? snap.aux.max : null;

        barsNote.textContent = failsafeActive
          ? 'MSP_RC values below are failsafe-processed substitutes and do not prove a live radio link.'
          : 'MSP_RC shows internal channel order (Roll, Pitch, Yaw, Throttle, AUX) on a 750–2250 µs scale.';

        ensureBarRows(channels.length);
        for (let i = 0; i < channels.length; i++) {
          const r = barRows[i];
          const v = channels[i];
          const pct = clampPct(v);
          r.fill.style.width = `${pct.toFixed(1)}%`;
          r.valEl.textContent = `${v} µs`;
          r.track.setAttribute('aria-valuenow', String(v));
          r.li.dataset.expected = i === expectedIdx ? 'true' : 'false';
          r.li.dataset.responding = (i === respondingIdx || auxChanged.has(i)) ? 'true' : 'false';
          r.li.dataset.failsafe = failsafeActive ? 'true' : 'false';
          r.li.dataset.stale = stale || snap.interrupted ? 'true' : 'false';
          if (recMin && recMax && recMin[i] !== undefined && recMax[i] !== undefined && recMax[i] > recMin[i]) {
            const lo = clampPct(recMin[i]);
            const hi = clampPct(recMax[i]);
            r.range.hidden = false;
            r.range.style.left = `${lo.toFixed(1)}%`;
            r.range.style.width = `${Math.max(1, hi - lo).toFixed(1)}%`;
          } else {
            r.range.hidden = true;
          }
        }
      }

      // Update live step observation box IN PLACE (never rebuilding guidedCard!)
      let obsOutcome = 'waiting';
      let obsHeading = '';
      let obsBody = '';
      if (snap.interrupted) {
        obsOutcome = 'interrupted';
        obsHeading = 'Interrupted';
        obsBody = formatInterruptReason(snap.interruptedReason);
      } else if (snap.step === 'tx-link') {
        obsOutcome = snap.txLinkState;
        obsHeading = snap.latestLinkState.label;
        obsBody = snap.latestLinkState.known
          ? snap.latestLinkState.anyFailsafe
            ? 'Static or substitute values while failsafe is active do not prove a live radio link. Power on your transmitter, or continue/skip if troubleshooting a link issue.'
            : 'No active receiver failsafe reported. Proceed to move each stick in the next steps to verify responsive input.'
          : 'Waiting for MSP_STATUS_EX link state…';
      } else if (snap.currentAxis) {
        obsOutcome = snap.currentAxis.outcome;
        obsHeading = `${snap.currentAxis.label} observation`;
        obsBody = snap.currentAxis.summary;
      } else if (snap.step === 'aux') {
        obsOutcome = snap.aux.outcome;
        obsHeading = 'AUX switch observation';
        obsBody = snap.aux.summary;
      }
      const badgeInfo = OUTCOME_BADGE[obsOutcome] || { label: obsOutcome, cls: '' };
      stepObsBox.dataset.outcome = obsOutcome;
      setBadge(stepObsBadge, `badge dg-state ${badgeInfo.cls}`.trim(), badgeInfo.label, outcomeVisual(obsOutcome).icon);
      stepObsTitle.textContent = obsHeading;
      stepObsText.textContent = obsBody;
    }

    paintAdvanced();
  }

  function paintAdvanced() {
    const cv = coordinator.view();
    const showAdv = cv.state === COORD.READ_ONLY && (inspection !== null || mode === 'guided');
    advCard.hidden = !showAdv;
    if (!showAdv) return;
    const snap = wf.snapshot();
    advRows.firmware.textContent = compat.variant ? `${compat.variant} ${compat.firmware || '?'} · API ${compat.api || '?'}` : '–';
    if (inspection) {
      const featRaw = inspection.rawReads && inspection.rawReads.MSP_FEATURE_CONFIG && inspection.rawReads.MSP_FEATURE_CONFIG.ok
        ? `0x${(inspection.rawReads.MSP_FEATURE_CONFIG.value.raw >>> 0).toString(16).padStart(8, '0')} (${inspection.mode.label})`
        : 'unavailable';
      advRows.feature.textContent = featRaw;
      const th = inspection.rxThresholds;
      advRows.rxConfig.textContent = `provider=${inspection.configuredProtocol.code ?? '–'} (${inspection.configuredProtocol.label}) · min=${th.mincheck ?? '–'} mid=${th.midrc ?? '–'} max=${th.maxcheck ?? '–'} · valid=[${th.rxMinUsec ?? '–'}..${th.rxMaxUsec ?? '–'}]`;
      advRows.serial.textContent = inspection.serialPorts.available
        ? (inspection.serialPorts.ports.map((p) => `${p.name}[id=${p.identifier}, mask=0x${p.functionMask.toString(16)}:${p.functions.join('+') || 'none'}]`).join('; ') || '0 ports')
        : 'unavailable';
      advRows.rxMap.textContent = inspection.channelMap.available
        ? `${inspection.channelMap.orderString || 'invalid'} [${inspection.channelMap.raw.join(',')}]`
        : 'unavailable';
      advRows.buildInfo.textContent = inspection.compiledSupport.optionIds.length
        ? `ids=[${inspection.compiledSupport.optionIds.join(', ')}] -> ${inspection.compiledSupport.compiledProtocols.join(', ') || 'none'}`
        : inspection.compiledSupport.label;
      const stFlags = snap.latestLinkState.known
        ? snap.latestLinkState.armingDisableFlags
        : inspection.linkState.known
          ? inspection.linkState.armingDisableFlags
          : null;
      advRows.status.textContent = stFlags !== null ? `armingDisableFlags=0x${(stFlags >>> 0).toString(16)} (${(snap.latestLinkState.known ? snap.latestLinkState : inspection.linkState).label})` : 'unavailable';
    }
    const stats = poller ? poller.stats() : null;
    const rcStats = stats && stats.MSP_RC ? stats.MSP_RC : null;
    const rcArr = snap.latestChannels.length ? snap.latestChannels : (inspection && inspection.channels.available ? inspection.channels.values : []);
    advRows.rc.textContent = rcStats
      ? `[${rcArr.join(', ')}] · samples=${rcStats.samples} · dropouts=${rcStats.dropouts} · rtt=${rcStats.rttMs} ms · droppedOOO=${snap.droppedOutOfOrder}`
      : (rcArr.length ? `[${rcArr.join(', ')}]` : '0 channels');
    advRows.epoch.textContent = `epoch ${cv.epoch} · lease=${cv.leaseHolder || 'none'}`;
  }

  function paintStructure(force = false) {
    if (destroyed) return;
    const cv = coordinator.view();
    compat = evaluateReceiverCompatibility(cv.identity);
    paintHeader(cv);
    const snap = wf.snapshot();
    const key = [
      cv.state, cv.epoch, cv.connecting, cv.identityStatus, cv.canRetryIdentity,
      compat.status, compat.verified,
      inspectStatus, !!inspection, mode,
      snap.step, snap.interrupted, snap.propsConfirmed,
    ].join('|');
    if (!force && key === lastStructureKey) return;
    lastStructureKey = key;
    paintStepper();
    paintInspectCard(cv);
    paintGuidedCard();
    paintLive();
  }

  const offCoord = coordinator.subscribe((cv) => {
    if (destroyed) return;
    if (cv.state !== COORD.READ_ONLY) {
      if (poller && poller.isRunning()) {
        stopPoller();
        wf.interrupt('connection-ended');
      }
      lease = null;
      inspection = null;
      inspectedEpoch = null;
      inspectStatus = 'waiting';
      if (mode !== 'inspect') mode = 'inspect';
      paintStructure(true);
      return;
    }
    const nextCompat = evaluateReceiverCompatibility(cv.identity);
    compat = nextCompat;
    paintStructure();
    // Auto-run Stage A inspection once identification completes while Receiver Diagnostics is visible
    if (visible && nextCompat.verified && !inspecting && inspectedEpoch !== cv.epoch && mode === 'inspect') {
      runAutomaticInspection();
    }
  });

  paintStructure(true);

  return {
    el: shell,
    async enter() {
      visible = true;
      lastError = '';
      paintStructure(true);
      const cv = coordinator.view();
      compat = evaluateReceiverCompatibility(cv.identity);
      if (cv.state === COORD.READ_ONLY && compat.verified) {
        if (inspectedEpoch !== cv.epoch || !inspection) {
          await runAutomaticInspection();
        } else if (mode === 'guided') {
          await syncPollingForCurrentStep();
        }
      }
    },
    leave() {
      visible = false;
      releaseLease();
      const snap = wf.snapshot();
      if (mode === 'guided' && isLiveStep(snap.step) && !snap.interrupted) {
        wf.interrupt('left-module');
      }
    },
    interrupt(reason = 'hidden') {
      stopPoller();
      if (lease) { lease.release(); lease = null; }
      const snap = wf.snapshot();
      if (mode === 'guided' && isLiveStep(snap.step) && !snap.interrupted) {
        wf.interrupt(reason);
        lastError = formatInterruptReason(reason);
      }
      if (visible) paintStructure(true);
    },
    destroy() {
      destroyed = true;
      visible = false;
      releaseLease();
      offCoord();
    },
    // Test inspection hooks (read-only)
    _state: () => ({
      mode,
      inspectStatus,
      inspection,
      guided: wf.snapshot(),
      polling: !!(poller && poller.isRunning()),
      compat,
    }),
  };
}
