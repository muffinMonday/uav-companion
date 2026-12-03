// Aircraft diagnostics Phase 2: guided, progressively disclosed Flight Sensors workspace UI.
//
// Architectural boundaries:
//  - Uses ONLY the shared USB coordinator (coordinator.acquire -> lease) via createSensorPoller.
//  - Imports NOTHING from the Motor Bench; the shared 3D/2D viewer factory and local diagonal preference store
//    are injected via opts from motor-diagnostics/user.js.
//  - Progressive disclosure: reveals one stage and one sub-step at a time with one prominent primary action,
//    contextual "?" help, collapsed "Advanced telemetry", and incremental in-place updates (never rebuilds the
//    workspace DOM during polling, preserving scroll, focus, open disclosures, and 3D camera orientation).
//  - Persistent 3D viewer instance is created once and switched between schematic (Acc/Gyro) and metric (Altitude)
//    without destroying and recreating the WebGL context between stages.
//  - Text goes through textContent (el() builder); no health/fault/airworthiness/GPS-Rescue-Ready claims.
import { button, el, icon } from '../preflight/ui-parts.js';
import { COORD } from './coordinator.js';
import { identityText } from './hub-ui.js';
import { evaluateSensorCompatibility, fingerprintFromUid, parseSensorsMask } from './sensor-compat.js';
import { createSensorPoller } from './poller.js';
import { FINDING_LABEL, FINDING_STATUS, PROVENANCE_LABEL, TILT_STEPS } from './sensor-metrics.js';
import { STAGE_IDS, STAGE_META, STAGE_STATE, createSensorWorkflow } from './sensor-workflow.js';
import { createGpsPlot, createLineChart } from './charts.js';

const DEFAULT_DIAG_MM = 225;
const DIAG_MIN = 50;
const DIAG_MAX = 2500;
const FRESH_MS = 1000;

const STAGE_BADGE = Object.freeze({
  'not-started': { label: 'Not started', cls: '' },
  preparing: { label: 'Preparing', cls: 'info' },
  collecting: { label: 'Observing', cls: 'info' },
  reviewing: { label: 'Review', cls: 'info' },
  completed: { label: 'Done', cls: 'ok' },
  skipped: { label: 'Skipped', cls: '' },
  unavailable: { label: 'Unavailable', cls: '' },
  interrupted: { label: 'Interrupted', cls: 'no' },
  error: { label: 'Error', cls: 'no' },
  excluded: { label: 'Excluded', cls: '' },
});

const fmt1 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : v.toFixed(1));
const fmt2 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : v.toFixed(2));
const fmtSigned = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : `${v >= 0 ? '+' : ''}${v.toFixed(d)}`);

// opts: { coordinator, realAvailable, onConnectReal, onConnectMock, onReconnect, createViewer, loadPrefs, savePrefs, reducedMotion, durations }
export function mountFlightSensors(root, opts) {
  const { coordinator } = opts;
  const wf = createSensorWorkflow({ includeGps: true, durations: opts.durations || {} });

  let lease = null;
  let poller = null;
  let viewer = null;
  let destroyed = false;
  let visible = false;
  let fingerprint = null;
  let diagonalMm = null; // null => assumed default (225 mm)
  let compat = evaluateSensorCompatibility(null);
  let lastStructureKey = '';
  let helpOpen = false;
  let lastSampleTs = { imu: null, att: null, alt: null, gps: null, status: null };
  let lastLiveRaw = { imu: null, att: null, alt: null, gps: null };
  let staleTimer = null;
  let acquiring = false;
  let lastLeaseError = '';
  let lastAltitudeProvenance = null;
  let lastAltWasDiscontinuity = false;

  // ---- persistent DOM skeleton (never rebuilt on telemetry ticks!)
  const shell = el('div', 'dg-app fs-shell'); shell.id = 'fs-shell';

  const header = el('header', 'dg-header'); header.id = 'fs-header';
  const hRow = el('div', 'dg-header-row');
  const title = el('h1', 'dg-title', 'Flight Sensors '); title.append(el('span', 'badge', 'Read-only'));
  const connBadge = el('span', 'badge dg-conn'); connBadge.id = 'fs-conn-badge';
  hRow.append(title, connBadge);
  const compatLine = el('p', 'hint'); compatLine.id = 'fs-compat-line';
  const stepper = el('ol', 'fs-stepper'); stepper.id = 'fs-stepper'; stepper.setAttribute('aria-label', 'Flight Sensor stages');
  header.append(hRow, compatLine, stepper);

  // Persistent status banner (interrupted / armed / disconnected / error / stale)
  const banner = el('div', 'fs-banner'); banner.id = 'fs-banner'; banner.setAttribute('role', 'status'); banner.hidden = true;
  const bannerText = el('p', ''); banner.append(bannerText);

  // Stage-specific progressive disclosure card (rebuilt ONLY on discrete screen/stage/substep transitions!)
  const stageCard = el('section', 'dash-card dg-section'); stageCard.id = 'fs-stage-card';

  // Persistent live telemetry strip (updated incrementally in place!)
  const liveCard = el('section', 'dash-card dg-section'); liveCard.id = 'fs-live-card'; liveCard.hidden = true;
  const liveHead = el('div', 'fs-card-head');
  const liveTitle = el('h2', 'section-title', 'Live telemetry');
  const freshBadge = el('span', 'badge dg-state'); freshBadge.id = 'fs-fresh-badge';
  liveHead.append(liveTitle, freshBadge);
  const liveGrid = el('div', 'fs-live-grid'); liveGrid.id = 'fs-live-grid';
  const metricSlots = Array.from({ length: 4 }, (_, i) => {
    const box = el('div', 'fs-metric'); box.id = `fs-metric-${i}`;
    const k = el('span', 'fs-metric-k', '');
    const v = el('span', 'fs-metric-v', '–');
    box.append(k, v);
    liveGrid.append(box);
    return { box, k, v };
  });
  const provBox = el('div', 'fs-provenance'); provBox.id = 'fs-provenance'; provBox.hidden = true;
  const provTitle = el('b', '', '');
  const provNote = el('p', '', '');
  provBox.append(provTitle, provNote);
  liveCard.append(liveHead, liveGrid, provBox);

  // Persistent 3D aircraft viewer card (created ONCE, reused across Acc/Gyro/Altitude!)
  const viewerCard = el('section', 'dash-card dg-section fs-viewer-card'); viewerCard.id = 'fs-viewer-card'; viewerCard.hidden = true;
  const viewerHead = el('div', 'fs-card-head');
  const viewerTitle = el('h2', 'section-title', 'Aircraft view');
  const viewerBadge = el('span', 'badge dg-state'); viewerBadge.id = 'fs-viewer-badge';
  viewerHead.append(viewerTitle, viewerBadge);
  const viewerHost = el('div', 'av-host'); viewerHost.id = 'fs-viewer-stage';
  const viewerReadout = el('p', 'dg-viz-numbers'); viewerReadout.id = 'fs-viewer-readout';
  const viewerScaleNote = el('p', 'hint'); viewerScaleNote.id = 'fs-viewer-scale-note';
  const viewerBar = el('div', 'fs-viewer-bar');
  const btnResetView = button('Reset view', () => viewer && viewer.resetCamera(), { id: 'fs-btn-reset-view', small: true });
  const btnZeroYaw = button('Zero yaw', () => viewer && viewer.zeroYaw(), { id: 'fs-btn-zero-yaw', small: true });
  const btnSetAltZero = button('Set altitude zero here', () => {
    if (wf.setAltitudeZero()) {
      if (viewer && viewer.setAltitude) viewer.setAltitude(0, { snap: true });
      paintLive();
    }
  }, { id: 'fs-btn-zero-alt', small: true });
  viewerBar.append(btnResetView, btnZeroYaw, btnSetAltZero);
  // Inline per-aircraft diagonal scale control (visible in Altitude metric mode)
  const diagRow = el('div', 'fs-diag-inline'); diagRow.id = 'fs-diag-row'; diagRow.hidden = true;
  const diagLabel = el('label', '', 'Aircraft diagonal (mm): '); diagLabel.htmlFor = 'fs-diag-input';
  const diagInput = el('input'); diagInput.id = 'fs-diag-input'; diagInput.type = 'number'; diagInput.min = String(DIAG_MIN); diagInput.max = String(DIAG_MAX); diagInput.placeholder = String(DEFAULT_DIAG_MM);
  const diagApply = button('Apply scale', () => applyDiagonalInput(), { id: 'fs-btn-apply-diag', small: true });
  const diagClear = button('Use assumed (225 mm)', () => saveDiagonal(null), { id: 'fs-btn-clear-diag', small: true });
  diagRow.append(diagLabel, diagInput, diagApply, diagClear);
  viewerCard.append(viewerHead, viewerHost, viewerReadout, viewerScaleNote, viewerBar, diagRow);

  // Persistent live chart card (line chart for Acc/Gyro/Altitude, 2D plot for GPS; canvases created lazily only while visible)
  const chartCard = el('section', 'dash-card dg-section'); chartCard.id = 'fs-chart-card'; chartCard.hidden = true;
  const chartTitle = el('h2', 'section-title', 'Live trace');
  const lineWrap = el('div', 'fs-chart-wrap'); lineWrap.id = 'fs-line-wrap';
  const gpsWrap = el('div', 'fs-chart-wrap fs-gps-wrap'); gpsWrap.id = 'fs-gps-wrap'; gpsWrap.hidden = true;
  const chartNote = el('p', 'hint'); chartNote.id = 'fs-chart-note';
  chartCard.append(chartTitle, lineWrap, gpsWrap, chartNote);
  let lineChart = null;
  let gpsPlot = null;
  function ensureLineChart() { if (!lineChart && !destroyed) lineChart = createLineChart(lineWrap); return lineChart; }
  function ensureGpsPlot() { if (!gpsPlot && !destroyed) gpsPlot = createGpsPlot(gpsWrap); return gpsPlot; }
  function releaseCharts() {
    if (lineChart) { lineChart.destroy(); lineChart = null; }
    if (gpsPlot) { gpsPlot.destroy(); gpsPlot = null; }
  }

  // Collapsed Advanced telemetry disclosure (persists open/closed state across telemetry updates!)
  const advCard = el('section', 'dash-card dg-section'); advCard.id = 'fs-adv-card'; advCard.hidden = true;
  const advDetails = el('details', 'dg-evidence'); advDetails.id = 'fs-adv-details';
  advDetails.append(el('summary', '', 'Advanced telemetry'));
  const advDl = el('dl'); advDl.id = 'fs-adv-dl';
  const advRows = {};
  for (const [k, label] of [
    ['firmware', 'Firmware / API'],
    ['sensors', 'MSP_STATUS_EX sensors'],
    ['latest', 'Latest raw reading'],
    ['quality', 'Sampling & RTT'],
    ['epoch', 'Coordinator epoch'],
  ]) {
    const dt = el('dt', '', label);
    const dd = el('dd', '', '–'); dd.id = `fs-adv-${k}`;
    advDl.append(dt, dd);
    advRows[k] = dd;
  }
  advDetails.append(advDl);
  advCard.append(advDetails);

  shell.append(header, banner, stageCard, liveCard, viewerCard, chartCard, advCard);
  root.replaceChildren(shell);

  // ---- viewer lifecycle (mounted once, reused across Acc/Gyro/Altitude)
  function ensureViewer() {
    if (viewer || destroyed || !opts.createViewer) return;
    viewer = opts.createViewer(viewerHost, {
      reducedMotion: opts.reducedMotion ? opts.reducedMotion() : false,
      onMode: (m) => { viewerCard.dataset.mode = m; },
    });
  }

  function applyDiagonalInput() {
    const raw = diagInput.value.trim();
    if (raw === '') { saveDiagonal(null); return; }
    const n = Number(raw);
    if (!Number.isFinite(n) || n < DIAG_MIN || n > DIAG_MAX) {
      viewerScaleNote.textContent = `Enter a motor-to-motor diagonal between ${DIAG_MIN} and ${DIAG_MAX} mm.`;
      return;
    }
    saveDiagonal(Math.round(n));
  }

  function saveDiagonal(mm) {
    diagonalMm = mm;
    diagInput.value = mm !== null ? String(mm) : '';
    if (fingerprint && opts.loadPrefs && opts.savePrefs) {
      const existing = opts.loadPrefs(fingerprint);
      const base = (existing && existing.prefs) || {};
      opts.savePrefs(fingerprint, { ...base, diagonalMm: mm });
    }
    syncViewerMode();
    paintLive();
  }

  function loadAircraftDiagonal() {
    if (!fingerprint || !opts.loadPrefs) { diagonalMm = null; return; }
    const r = opts.loadPrefs(fingerprint);
    diagonalMm = r && r.prefs && Number.isFinite(r.prefs.diagonalMm) ? r.prefs.diagonalMm : null;
    diagInput.value = diagonalMm !== null ? String(diagonalMm) : '';
  }

  function syncViewerMode() {
    const v = wf.view();
    const st = v.stage;
    const showForStage = visible && v.screen === 'stage' && st && st.substep !== 'prepare' && st.state !== STAGE_STATE.UNAVAILABLE && st.state !== STAGE_STATE.SKIPPED && (st.id === 'accelerometer' || st.id === 'gyroscope' || st.id === 'altitude');
    viewerCard.hidden = !showForStage;
    if (!showForStage) return;
    ensureViewer();
    if (!viewer) return;
    const isAlt = st.id === 'altitude';
    viewerTitle.textContent = isAlt ? '3D physically scaled altitude view' : '3D aircraft attitude view';
    btnSetAltZero.hidden = !isAlt;
    btnZeroYaw.hidden = isAlt;
    diagRow.hidden = !isAlt;
    if (viewer.setScaleMode) {
      viewer.setScaleMode(isAlt ? 'metric' : 'schematic', { diagonalMm });
    }
    if (isAlt && v.displayAltitudeM !== null && viewer.setAltitude) {
      viewer.setAltitude(v.displayAltitudeM, { snap: true });
    }
    const mm = diagonalMm ?? DEFAULT_DIAG_MM;
    const assumed = diagonalMm === null;
    viewerScaleNote.textContent = isAlt
      ? `1:1 physical scale (1 m grid) · Aircraft diagonal: ${mm} mm${assumed ? ' (assumed default)' : ' (saved for this aircraft)'}. Zero reference changes display only.`
      : '3D orientation follows MSP_ATTITUDE (processed estimate, not raw sensor health).';
  }

  // ---- USB lease & poller orchestration
  function stopPolling() {
    if (poller) { poller.stop(); poller = null; }
    if (staleTimer !== null) { clearTimeout(staleTimer); staleTimer = null; }
  }

  function releaseLease() {
    stopPolling();
    if (lease) { lease.release(); lease = null; }
  }

  async function ensureLease() {
    const cv = coordinator.view();
    if (cv.state !== COORD.READ_ONLY) { lastLeaseError = ''; return false; }
    if (acquiring) return false;
    acquiring = true;
    if (!lease || !lease.active) {
      const r = await coordinator.acquire('flight-sensors');
      if (!r.ok) {
        acquiring = false;
        lastLeaseError = r.reason || 'Could not acquire read-only USB session.';
        paintAll();
        return false;
      }
      lease = r.lease;
    }
    lastLeaseError = '';
    // Always verify disarmed state (D-3) and refresh sensor presence before starting any workflow or observation
    try {
      const stRes = await lease.readStatus();
      if (stRes.ok && stRes.status) {
        const apiMinor = cv.identity && cv.identity.api ? cv.identity.api.minor : null;
        wf.updateSensors(parseSensorsMask(stRes.status.sensors, apiMinor));
        lastSampleTs.status = performance.now();
      } else {
        acquiring = false;
        lastLeaseError = stRes.reason === 'armed' ? 'The aircraft reports that it is armed. Disarm it before running Flight Sensor diagnostics.' : 'Could not verify disarmed state.';
        lease = null;
        paintAll();
        return false;
      }
      if (!fingerprint && lease && lease.active) {
        try {
          const uid = await lease.request('MSP_UID');
          fingerprint = fingerprintFromUid(uid);
          loadAircraftDiagonal();
        } catch { /* UID optional; assumed diagonal default still works */ }
      }
    } catch {
      acquiring = false;
      lastLeaseError = 'Could not verify disarmed state.';
      lease = null;
      paintAll();
      return false;
    }
    acquiring = false;
    paintAll();
    return !!(lease && lease.active);
  }

  function streamsForStage(stageId, sensors) {
    const list = [{ name: 'MSP_STATUS_EX', priority: 1, intervalMs: 750 }];
    if (stageId === 'accelerometer' || stageId === 'gyroscope') {
      list.push({ name: 'MSP_RAW_IMU', priority: 2, intervalMs: 40 });
      if (!sensors.known || sensors.acc) list.push({ name: 'MSP_ATTITUDE', priority: 3, intervalMs: 80 });
    } else if (stageId === 'altitude') {
      list.push({ name: 'MSP_ALTITUDE', priority: 2, intervalMs: 80 });
      if (!sensors.known || sensors.gps) list.push({ name: 'MSP_RAW_GPS', priority: 3, intervalMs: 220 });
    } else if (stageId === 'gps') {
      list.push({ name: 'MSP_RAW_GPS', priority: 2, intervalMs: 200 });
      list.push({ name: 'MSP_COMP_GPS', priority: 3, intervalMs: 500 });
    }
    return list;
  }

  function startPollerForActiveStage() {
    stopPolling();
    const v = wf.view();
    if (!visible || !compat.verified || !lease || !lease.active) return;
    const st = v.stage;
    if (!st || st.state !== STAGE_STATE.COLLECTING || st.paused) return;

    poller = createSensorPoller({
      lease,
      onSample: handleSample,
      onStreamState: handleStreamState,
      onInterrupted: handleInterrupted,
    });
    poller.configure(streamsForStage(st.id, v.sensors));
    poller.start();
    scheduleStaleWatch();
  }

  function scheduleStaleWatch() {
    if (staleTimer !== null) clearTimeout(staleTimer);
    if (!poller || !poller.isRunning() || destroyed) return;
    staleTimer = setTimeout(() => {
      staleTimer = null;
      paintLive();
      scheduleStaleWatch();
    }, 500);
  }

  function handleSample({ name, value, ts }) {
    if (destroyed) return;
    if (name === 'MSP_STATUS_EX') {
      lastSampleTs.status = ts;
      const cv = coordinator.view();
      const apiMinor = cv.identity && cv.identity.api ? cv.identity.api.minor : null;
      wf.updateSensors(parseSensorsMask(value.sensors, apiMinor));
    } else if (name === 'MSP_RAW_IMU') {
      lastSampleTs.imu = ts;
      lastLiveRaw.imu = value;
      wf.recordSample(name, value, ts);
    } else if (name === 'MSP_ATTITUDE') {
      lastSampleTs.att = ts;
      lastLiveRaw.att = value;
      wf.recordSample(name, value, ts);
      const att = { rollDeg: value.rollDeci / 10, pitchDeg: value.pitchDeci / 10, headingDeg: value.headingDeg };
      if (viewer && !viewerCard.hidden && wf.view().sensors.acc !== false) {
        viewer.liveAttitude(att);
      }
    } else if (name === 'MSP_ALTITUDE') {
      lastSampleTs.alt = ts;
      const rec = wf.recordSample(name, value, ts);
      lastLiveRaw.alt = rec;
      lastAltitudeProvenance = rec;
      lastAltWasDiscontinuity = !!(rec && (rec.sourceSwitch || rec.jump));
      const v = wf.view();
      if (viewer && !viewerCard.hidden && v.stage && v.stage.id === 'altitude' && v.displayAltitudeM !== null) {
        viewer.setAltitude(v.displayAltitudeM, { snap: lastAltWasDiscontinuity });
      }
    } else if (name === 'MSP_RAW_GPS') {
      lastSampleTs.gps = ts;
      lastLiveRaw.gps = value;
      wf.recordSample(name, value, ts);
    } else if (name === 'MSP_COMP_GPS') {
      wf.recordSample(name, value, ts);
    }
    paintLive();
  }

  function handleStreamState(name, state) {
    if (destroyed) return;
    const v = wf.view();
    if (state === 'unsupported') {
      if (name === 'MSP_RAW_GPS' && v.stage && v.stage.id === 'gps') {
        stopPolling();
        wf.markStreamUnsupported('gps');
      } else if (name === 'MSP_ALTITUDE' && v.stage && v.stage.id === 'altitude') {
        stopPolling();
        wf.markStreamUnsupported('altitude');
      } else if (name === 'MSP_RAW_IMU' && v.stage && (v.stage.id === 'accelerometer' || v.stage.id === 'gyroscope')) {
        stopPolling();
        wf.markStreamUnsupported(v.stage.id);
      }
    }
    paintLive();
  }

  function handleInterrupted(reason) {
    stopPolling();
    lease = null;
    const human = reason === 'armed'
      ? 'Observation interrupted: the flight controller reported ARMED. Disarm it before restarting.'
      : reason === 'hidden' || reason === 'pagehide'
        ? 'Observation interrupted because the tab moved to the background. Resume or retest manually when ready.'
        : reason === 'connection-ended' || reason === 'transport-closed'
          ? 'Observation interrupted: the USB connection ended. Readings below are frozen and stale.'
          : `Observation interrupted (${reason}).`;
    lastLeaseError = human;
    wf.interruptActive(human, performance.now());
    paintAll();
  }

  // ---- rendering: discrete structure vs incremental live updates
  function paintHeader() {
    const cv = coordinator.view();
    compat = evaluateSensorCompatibility(cv.identity);
    const idStr = identityText(cv.identity);
    const badgeTail = idStr
      ? (cv.identityStatus === 'retrying' ? `Connected · ${idStr} (retrying…)` : cv.identityStatus === 'incomplete' ? `Connected · ${idStr} (incomplete)` : `Connected · ${idStr}`)
      : (cv.identityStatus === 'identifying' || cv.identityStatus === 'retrying' ? 'Connected · Identifying…' : cv.identityStatus === 'incomplete' ? 'Connected · Identity incomplete' : 'Connected');
    connBadge.className = `badge dg-conn ${cv.state === COORD.READ_ONLY ? (compat.status === 'transport-error' ? 'no' : 'ok') : cv.state === COORD.RECOVERY ? 'no' : ''}`.trim();
    connBadge.replaceChildren(icon('usb'), document.createTextNode(cv.state === COORD.READ_ONLY ? badgeTail : 'Not connected'));
    compatLine.textContent = cv.state === COORD.READ_ONLY
      ? (compat.verified || compat.status === 'identifying' ? compat.label : compat.reason)
      : 'Connect a flight controller over USB to run read-only Flight Sensor diagnostics.';

    const v = wf.view();
    stepper.replaceChildren();
    v.sequence.forEach((id, idx) => {
      const info = v.stages[id];
      const badge = STAGE_BADGE[info.state] || STAGE_BADGE['not-started'];
      const li = el('li');
      const btn = el('button', 'fs-step-btn'); btn.type = 'button'; btn.id = `fs-step-${id}`;
      btn.dataset.stage = id; btn.dataset.state = info.state;
      if (v.screen === 'stage' && v.activeStageId === id) btn.setAttribute('aria-current', 'step');
      btn.disabled = !v.started && info.state === STAGE_STATE.NOT_STARTED;
      btn.append(el('span', '', `${idx + 1}. ${info.shortTitle}`), el('span', 'fs-step-sub', badge.label));
      btn.addEventListener('click', () => {
        stopPolling();
        wf.openStage(id);
      });
      li.append(btn);
      stepper.append(li);
    });
  }

  function paintBanner() {
    const cv = coordinator.view();
    const v = wf.view();
    const st = v.stage;
    let msg = '';
    let kind = 'unk';
    if (cv.state !== COORD.READ_ONLY) {
      msg = cv.error || 'Flight controller is not connected in read-only mode. Connect USB below or from the hub.';
      kind = 'no';
    } else if (compat.status === 'identifying') {
      msg = compat.reason || compat.label;
      kind = 'unk';
    } else if (!compat.verified) {
      msg = compat.reason;
      kind = 'no';
    } else if (lastLeaseError) {
      msg = lastLeaseError;
      kind = 'no';
    } else if (st && st.state === STAGE_STATE.INTERRUPTED) {
      msg = st.interruptedReason || 'Observation was interrupted. Use Retest to begin a fresh observation.';
      kind = 'no';
    } else if (st && st.paused) {
      msg = 'Observation is paused. Sampling is stopped; no continuity is fabricated during a pause.';
      kind = 'unk';
    }
    banner.hidden = !msg;
    banner.dataset.kind = kind;
    if (bannerText.textContent !== msg) bannerText.textContent = msg;
  }

  function makeCardHeader(titleText, helpText) {
    const head = el('div', 'fs-card-head');
    head.append(el('h2', 'section-title', titleText));
    const q = el('button', 'btn small fs-help-btn', '?');
    q.type = 'button'; q.id = 'fs-help-toggle';
    q.setAttribute('aria-label', `About ${titleText}`);
    q.setAttribute('aria-expanded', String(helpOpen));
    q.setAttribute('aria-controls', 'fs-help-note');
    const note = el('p', 'fs-help-note', helpText);
    note.id = 'fs-help-note';
    note.hidden = !helpOpen;
    q.addEventListener('click', () => {
      helpOpen = !helpOpen;
      note.hidden = !helpOpen;
      q.setAttribute('aria-expanded', String(helpOpen));
    });
    head.append(q);
    return { head, note };
  }

  function renderSetupScreen(cv, v) {
    const { head, note } = makeCardHeader('Prepare Flight Sensor checks', 'Guides read-only observation of Accelerometer, Gyroscope, Barometer & Reported Altitude, and optional GPS. Uses the shared read-only USB session, refuses while armed, and never sends motor or configuration writes.');
    stageCard.append(head, note);

    if (cv.state !== COORD.READ_ONLY) {
      stageCard.append(el('p', '', 'Connect your flight controller over USB power only (remove propellers and keep the aircraft disarmed).'));
      const acts = el('div', 'fs-actions');
      if (cv.canConnect && opts.realAvailable && opts.onConnectReal) acts.append(button('Connect USB', () => opts.onConnectReal(), { id: 'fs-connect-real', primary: true }));
      if (cv.canConnect && opts.onConnectMock) acts.append(button('Connect simulated aircraft', () => opts.onConnectMock(), { id: 'fs-connect-mock', primary: !opts.realAvailable }));
      if (cv.canReconnect && opts.onReconnect) acts.append(button('Reconnect USB', () => opts.onReconnect(), { id: 'fs-reconnect' }));
      stageCard.append(acts);
      return;
    }

    stageCard.append(el('p', '', 'Recommended sequence: Accelerometer → Gyroscope → Barometer & Altitude' + (v.includeGps ? ' → GPS.' : ' (GPS excluded).')));
    stageCard.append(el('p', 'hint', 'Place the aircraft on a flat, stationary surface with propellers removed and USB power only. Read-only diagnostics do not run while armed.'));

    // Detected sensor summary (independent MSP_STATUS_EX flags)
    const s = v.sensors;
    const sText = s.known
      ? `Reported sensors (MSP_STATUS_EX): ACC ${s.acc ? 'yes' : 'no'} · GYRO ${s.gyro ? 'yes' : 'no'} · BARO ${s.baro ? 'yes' : 'no'} · GPS ${s.gps ? 'yes' : 'no'}.`
      : 'Sensor presence flags will be verified when checks start.';
    stageCard.append(el('p', 'hint', sText));

    // Optional GPS toggle (enabled by default, toggleable before starting)
    const gpsRow = el('label', 'dg-switch-row');
    const gpsCb = el('input'); gpsCb.type = 'checkbox'; gpsCb.id = 'fs-include-gps'; gpsCb.checked = v.includeGps; gpsCb.disabled = v.started;
    gpsCb.addEventListener('change', () => { wf.setIncludeGps(gpsCb.checked); });
    gpsRow.append(gpsCb, el('span', '', 'Include optional GPS stage (enabled by default; uncheck for a 3-stage bench flow)'));
    stageCard.append(gpsRow);

    const acts = el('div', 'fs-actions');
    const canRetryId = !compat.verified && compat.status !== 'unverified' && cv.canRetryIdentity && coordinator.retryIdentity;
    if (canRetryId) {
      acts.append(button('Retry identification', async () => {
        releaseLease();
        lastLeaseError = '';
        await coordinator.retryIdentity();
        const nextCv = coordinator.view();
        if (visible && nextCv.state === COORD.READ_ONLY && evaluateSensorCompatibility(nextCv.identity).verified) {
          await ensureLease();
        }
        paintAll();
      }, { id: 'fs-btn-retry-id', primary: true }));
    }
    const startBtn = button('Start Flight Sensor checks', async () => {
      const ok = await ensureLease();
      if (!ok) return;
      wf.startWorkflow();
    }, { id: 'fs-btn-start', primary: !canRetryId, disabled: !compat.verified });
    acts.append(startBtn);
    stageCard.append(acts);
  }

  function renderStagePrepare(st, v) {
    const meta = st.meta;
    const { head, note } = makeCardHeader(`${v.stepIndex + 1} of ${v.stepCount} · ${meta.title}`, meta.help);
    stageCard.append(head, note);

    if (st.id === 'accelerometer') {
      stageCard.append(el('p', '', 'Place the aircraft flat and completely still for the stationary observation (suggested 15–20 s), then follow five gentle physical tilts while watching the 3D model.'));
      stageCard.append(el('p', 'hint', 'Displays aligned, low-pass filtered accelerometer counts (not raw ADC or calibrated g).'));
    } else if (st.id === 'gyroscope') {
      stageCard.append(el('p', '', 'Keep the aircraft completely still on a stable surface for the stationary observation (suggested 20–30 s), then gently rotate it around its axes.'));
      stageCard.append(el('p', 'hint', 'Displays filtered gyro counts (not unverified degrees per second) separately from fused 3D attitude.'));
    } else if (st.id === 'altitude') {
      stageCard.append(el('p', '', 'Monitors Betaflight’s general Reported Altitude Estimate (MSP_ALTITUDE) for 60 s, with an optional gentle 0.5–1 m raise/hold/lower exercise afterwards.'));
      const b1Note = el('div', 'fs-provenance');
      b1Note.append(
        el('b', '', 'Barometer-specific stability test: unavailable'),
        el('p', '', 'Standard MSP does not expose raw barometric pressure or Betaflight’s altitude_source setting (Phase 0 blocker B-1). The general Reported Altitude Monitor remains available with provenance tracking and discontinuity separation.'),
      );
      stageCard.append(b1Note);
    } else if (st.id === 'gps') {
      stageCard.append(el('p', '', 'Keep the aircraft stationary (suggested 60–120 s, preferably outdoors with clear sky) to observe fix status, satellites used, freshness toggle and relative horizontal drift.'));
      stageCard.append(el('p', 'hint', 'Lack of an indoor fix is normal and not a hardware fault. Coordinates without a 3D fix are never plotted, absolute coordinates are never stored, and this check never declares GPS Rescue Ready.'));
    }

    const acts = el('div', 'fs-actions');
    const primary = button('Start observation', async () => {
      const ok = await ensureLease();
      if (!ok) return;
      wf.beginStationary(performance.now());
      startPollerForActiveStage();
    }, { id: 'fs-btn-begin', primary: true, disabled: !compat.verified });
    acts.append(primary);
    acts.append(button('Skip stage', () => { stopPolling(); wf.skipStage(); }, { id: 'fs-btn-skip' }));
    acts.append(button('Back', () => { stopPolling(); wf.goBack(); }, { id: 'fs-btn-back' }));
    stageCard.append(acts);
  }

  function renderStageStationary(st, v) {
    const meta = st.meta;
    const { head, note } = makeCardHeader(`${v.stepIndex + 1} of ${v.stepCount} · ${meta.title} — Stationary observation`, meta.help);
    stageCard.append(head, note);

    const instr = st.id === 'accelerometer' ? 'Keep the aircraft flat and completely still while stationary filtered accelerometer counts are recorded.'
      : st.id === 'gyroscope' ? 'Keep the aircraft completely still while stationary filtered gyro count offset, variation and drift are recorded.'
        : st.id === 'altitude' ? 'Keep the aircraft at a steady height while the general Reported Altitude Monitor records raw samples and provenance.'
          : 'Keep the aircraft stationary while GPS fix, satellite count, update toggle and relative horizontal drift are observed.';
    stageCard.append(el('p', '', instr));

    const timerLine = el('p', 'dg-step-now'); timerLine.id = 'fs-timer-line';
    const progBar = el('progress', 'dg-bar'); progBar.id = 'fs-obs-progress'; progBar.max = Math.max(1, st.targetDurationMs); progBar.value = Math.min(st.elapsedMs, st.targetDurationMs);
    stageCard.append(timerLine, progBar);

    const acts = el('div', 'fs-actions');
    if (st.state === STAGE_STATE.INTERRUPTED) {
      acts.append(button('Retest stage', async () => {
        const ok = await ensureLease();
        if (!ok) return;
        wf.retestStage(st.id);
      }, { id: 'fs-btn-retest', primary: true }));
      acts.append(button('Review partial data', () => {
        stopPolling();
        wf.finishStationary(performance.now(), { dropouts: totalDropouts() });
      }, { id: 'fs-btn-finish-obs' }));
    } else {
      const nextLabel = st.id === 'accelerometer' ? 'Continue to guided tilts'
        : st.id === 'gyroscope' ? 'Continue to guided rotation'
          : st.id === 'altitude' ? 'Continue to height exercise'
            : 'Finish & review';
      acts.append(button(nextLabel, () => {
        const keepPolling = st.id !== 'gps';
        if (!keepPolling) stopPolling();
        wf.finishStationary(performance.now(), { dropouts: totalDropouts() });
        if (keepPolling && (!poller || !poller.isRunning())) startPollerForActiveStage();
      }, { id: 'fs-btn-finish-obs', primary: true }));
      if (st.paused) {
        acts.append(button('Resume', async () => {
          const ok = await ensureLease();
          if (!ok) return;
          wf.resumeCollection(performance.now());
          startPollerForActiveStage();
        }, { id: 'fs-btn-resume' }));
      } else {
        acts.append(button('Pause', () => {
          stopPolling();
          wf.pauseCollection(performance.now());
        }, { id: 'fs-btn-pause' }));
      }
    }
    acts.append(button('Skip stage', () => { stopPolling(); wf.skipStage(); }, { id: 'fs-btn-skip' }));
    stageCard.append(acts);
  }

  function renderAccMovement(st, v) {
    const step = st.currentTiltStep;
    const { head, note } = makeCardHeader(`${v.stepIndex + 1} of ${v.stepCount} · Accelerometer — Guided tilts (${st.tiltIndex + 1} of ${st.tiltTotal})`, 'Gently tilt the aircraft in each prompted direction and confirm once you have tilted it and compared it with the 3D model. This step never advances automatically.');
    stageCard.append(head, note);
    if (step) {
      const promptBox = el('div', 'dg-next');
      promptBox.append(el('h3', 'dg-next-title', step.label), el('p', '', 'Watch the 3D aircraft model below as you hold this gentle tilt, then confirm.'));
      stageCard.append(promptBox);
    }
    if (st.tiltResults.length) {
      const ul = el('ul', 'fs-tilt-list');
      for (const r of st.tiltResults) {
        const li = el('li');
        li.append(el('span', '', r.label), el('b', '', r.userConfirmed ? (r.directional === 'consistent' ? 'Confirmed · direction matched' : r.directional === 'inconsistent' ? 'Confirmed · check direction' : 'Confirmed') : 'Skipped'));
        ul.append(li);
      }
      stageCard.append(ul);
    }
    const acts = el('div', 'fs-actions');
    if (step) {
      acts.append(button(`Confirm: ${step.id.replace('-', ' ')}`, () => {
        const isLast = st.tiltIndex + 1 >= TILT_STEPS.length;
        if (isLast) stopPolling();
        wf.confirmTiltStep({ skip: false, nowMs: performance.now(), dropouts: totalDropouts() });
      }, { id: 'fs-btn-confirm-tilt', primary: true }));
      acts.append(button('Skip this tilt', () => {
        const isLast = st.tiltIndex + 1 >= TILT_STEPS.length;
        if (isLast) stopPolling();
        wf.confirmTiltStep({ skip: true, nowMs: performance.now(), dropouts: totalDropouts() });
      }, { id: 'fs-btn-skip-tilt' }));
    }
    acts.append(button('Finish to review', () => { stopPolling(); wf.skipAccelerometerMovement(performance.now(), totalDropouts()); }, { id: 'fs-btn-finish-move' }));
    stageCard.append(acts);
  }

  function renderGyroMovement(st, v) {
    const { head, note } = makeCardHeader(`${v.stepIndex + 1} of ${v.stepCount} · Gyroscope — Guided rotation`, 'Gently rotate the aircraft around roll, pitch and yaw, then let it settle back still. Filtered gyro count excursions are recorded separately from processed 3D attitude movement.');
    stageCard.append(head, note);
    const promptBox = el('div', 'dg-next');
    promptBox.append(
      el('h3', 'dg-next-title', 'Gently rotate the aircraft around roll, pitch and yaw'),
      el('p', '', 'Observe filtered gyro count spikes while moving and return to quiet counts when still, alongside the separate processed 3D attitude view. Confirm when finished.'),
    );
    stageCard.append(promptBox);
    const acts = el('div', 'fs-actions');
    acts.append(button('Confirm rotation observed', () => {
      stopPolling();
      wf.confirmGyroRotation({ skip: false, nowMs: performance.now(), dropouts: totalDropouts() });
    }, { id: 'fs-btn-confirm-rot', primary: true }));
    acts.append(button('Skip rotation check', () => {
      stopPolling();
      wf.confirmGyroRotation({ skip: true, nowMs: performance.now(), dropouts: totalDropouts() });
    }, { id: 'fs-btn-skip-rot' }));
    stageCard.append(acts);
  }

  function renderAltitudeExercise(st, v) {
    const { head, note } = makeCardHeader(`${v.stepIndex + 1} of ${v.stepCount} · Optional height-change exercise`, 'Guides setting a reference height, gently raising the aircraft ~0.5–1 m, holding still, and lowering it back to observe return-to-baseline repeatability. Zero reference is display-only.');
    stageCard.append(head, note);
    const phaseInfo = {
      'set-ref': { title: '1. Set reference height', body: 'Keep the aircraft at its starting bench height and set the display reference height.', cta: 'Set reference height' },
      raise: { title: '2. Raise gently by ~0.5–1 m and hold', body: 'Gently lift the aircraft by about 0.5–1 metre, hold it steady for a few seconds, then confirm.', cta: 'Confirm raised & holding' },
      lower: { title: '3. Lower back to the starting height', body: 'Gently return the aircraft to its original reference height, hold steady, then finish to review repeatability.', cta: 'Confirm returned to baseline' },
    }[st.exercisePhase] || { title: 'Height-change exercise', body: '', cta: 'Finish' };

    const promptBox = el('div', 'dg-next');
    promptBox.append(el('h3', 'dg-next-title', phaseInfo.title), el('p', '', phaseInfo.body));
    stageCard.append(promptBox);

    const acts = el('div', 'fs-actions');
    acts.append(button(phaseInfo.cta, () => {
      const wasSetRef = st.exercisePhase === 'set-ref';
      const willFinish = st.exercisePhase === 'lower';
      if (willFinish) stopPolling();
      wf.advanceHeightExercise({ skip: false, nowMs: performance.now(), dropouts: totalDropouts() });
      if (wasSetRef && viewer && viewer.setAltitude) viewer.setAltitude(0, { snap: true });
    }, { id: 'fs-btn-alt-exercise', primary: true }));
    acts.append(button('Skip height exercise', () => {
      stopPolling();
      wf.advanceHeightExercise({ skip: true, nowMs: performance.now(), dropouts: totalDropouts() });
    }, { id: 'fs-btn-skip-exercise' }));
    stageCard.append(acts);
  }

  function renderStageReview(st, v) {
    const meta = st.meta;
    const res = st.result || { status: FINDING_STATUS.INSUFFICIENT, statusLabel: FINDING_LABEL[FINDING_STATUS.INSUFFICIENT], findings: [], limitations: [] };
    const { head, note } = makeCardHeader(`${v.stepIndex + 1} of ${v.stepCount} · ${meta.title} — Review`, meta.help);
    stageCard.append(head, note);

    const badgeKind = res.status === FINDING_STATUS.COMPLETED ? 'ok' : (res.status === FINDING_STATUS.REVIEW || res.status === FINDING_STATUS.INTERRUPTED) ? 'no' : '';
    const statusRow = el('p', '');
    statusRow.append(el('span', `badge dg-state ${badgeKind}`.trim(), res.statusLabel || res.status));
    if (res.unit) statusRow.append(document.createTextNode(` · Units: ${res.unit}`));
    stageCard.append(statusRow);

    if (res.quality && res.quality.count > 0) {
      stageCard.append(el('p', 'hint', `Samples: ${res.quality.count} over ${res.quality.durationS} s (~${res.quality.effectiveHz} Hz) · Timeouts: ${res.quality.dropouts} · Gaps > 1 s: ${res.quality.staleCount}.`));
    }

    // Structured stats table per sensor
    if (st.id === 'accelerometer' && res.axes) {
      const dl = el('dl', 'dg-readout');
      dl.append(el('dt', '', 'Derived stationary |a|'), el('dd', '', `${res.magnitudeMedianCounts} counts (SD ${res.magnitudeStdCounts})`));
      for (const a of res.axes) {
        dl.append(el('dt', '', `Axis ${a.axis.toUpperCase()} (filtered counts)`), el('dd', '', `mean ${a.mean} · SD ${a.stdDev} · span ${a.span}`));
      }
      stageCard.append(dl);
    } else if (st.id === 'gyroscope' && res.axes) {
      const dl = el('dl', 'dg-readout');
      for (const a of res.axes) {
        dl.append(el('dt', '', `Gyro ${a.axis.toUpperCase()} (filtered counts)`), el('dd', '', `offset ${a.meanOffset} · SD ${a.stdDev} · drift ${a.drift ?? '–'}`));
      }
      stageCard.append(dl);
    } else if (st.id === 'altitude') {
      if (res.barometerSpecificTest) {
        const bBox = el('div', 'fs-provenance');
        bBox.append(el('b', '', `Barometer-specific stability test: ${res.barometerSpecificTest.statusLabel}`), el('p', '', res.barometerSpecificTest.reason));
        stageCard.append(bBox);
      }
      if (res.stats) {
        const dl = el('dl', 'dg-readout');
        dl.append(
          el('dt', '', 'Probable source'), el('dd', '', res.stats.dominantProvenanceLabel),
          el('dt', '', 'Median / Variation (SD)'), el('dd', '', `${res.stats.medianM} m · SD ${res.stats.stdDevM} m`),
          el('dt', '', 'Continuous drift / Jumps'), el('dd', '', `${res.stats.driftM ?? '–'} m · ${res.stats.jumps} jump(s), ${res.stats.sourceSwitches} source switch(es)`),
        );
        stageCard.append(dl);
      }
    } else if (st.id === 'gps' && res.stats) {
      const dl = el('dl', 'dg-readout');
      dl.append(
        el('dt', '', '3D fix samples'), el('dd', '', `${res.stats.validFixSamples} of ${res.stats.totalSamples}`),
        el('dt', '', 'Satellites used'), el('dd', '', `${res.stats.minSat}–${res.stats.maxSat} (latest ${res.stats.latestSat})`),
        el('dt', '', 'Horizontal drift (relative)'), el('dd', '', res.stats.displacement ? `median ${res.stats.displacement.medianM} m · p95 ${res.stats.displacement.p95M} m · max ${res.stats.displacement.maxM} m` : 'No valid 3D fix plotted'),
      );
      if (res.stats.latestPdop !== null) dl.append(el('dt', '', 'Latest pDOP'), el('dd', '', String(res.stats.latestPdop)));
      stageCard.append(dl);
    }

    if (res.findings && res.findings.length) {
      const ul = el('ul', 'fs-findings');
      for (const f of res.findings) ul.append(el('li', '', f));
      stageCard.append(ul);
    }
    if (res.limitations && res.limitations.length) {
      const lim = el('details', 'dg-evidence');
      lim.append(el('summary', '', 'Measurement limitations & provenance notes'));
      const ul = el('ul', 'fs-limits');
      for (const l of res.limitations) ul.append(el('li', '', l));
      lim.append(ul);
      stageCard.append(lim);
    }

    const acts = el('div', 'fs-actions');
    const isLast = v.stepIndex === v.stepCount - 1;
    acts.append(button(isLast ? 'View session summary' : `Continue to ${STAGE_META[v.sequence[v.stepIndex + 1]].title}`, () => {
      wf.continueFromReview();
    }, { id: 'fs-btn-continue', primary: true }));
    if (st.state !== STAGE_STATE.UNAVAILABLE || st.id === 'gps') {
      acts.append(button('Retest stage', () => {
        stopPolling();
        wf.retestStage(st.id);
      }, { id: 'fs-btn-retest' }));
    }
    acts.append(button('Back', () => { stopPolling(); wf.goBack(); }, { id: 'fs-btn-back' }));
    stageCard.append(acts);
  }

  function renderSummaryScreen(v) {
    const { head, note } = makeCardHeader('Flight Sensors — Session summary', 'In-memory summary for this session only. Persistent sensor history will be added in a later phase; Motor Bench history is untouched.');
    stageCard.append(head, note);
    stageCard.append(el('p', 'hint', 'Select any stage below to revisit its review without repeating measurements. Observations are evidence-based and never declare flight readiness or component health.'));

    const ul = el('ul', 'fs-summary-list'); ul.id = 'fs-summary-list';
    for (const id of STAGE_IDS) {
      const info = v.stages[id];
      const li = el('li', 'fs-summary-row'); li.dataset.stage = id; li.dataset.state = info.state;
      const left = el('div');
      const statusText = info.result ? info.result.statusLabel : (STAGE_BADGE[info.state]?.label || info.state);
      left.append(el('b', '', `${info.title} `), el('span', 'badge dg-state', statusText));
      if (info.result && info.result.findings && info.result.findings[0]) {
        left.append(el('p', 'hint', info.result.findings[0]));
      } else if (info.state === STAGE_STATE.EXCLUDED) {
        left.append(el('p', 'hint', 'Excluded before starting (3-stage sequence).'));
      }
      li.append(left);
      if (info.state !== STAGE_STATE.EXCLUDED) {
        li.append(button('Review', () => wf.openStage(id), { id: `fs-summary-open-${id}`, small: true }));
      }
      ul.append(li);
    }
    stageCard.append(ul);

    const acts = el('div', 'fs-actions');
    acts.append(button('Back to setup', () => wf.openSetup(), { id: 'fs-btn-setup' }));
    stageCard.append(acts);
  }

  function totalDropouts() {
    if (!poller) return 0;
    const stats = poller.stats();
    return Object.values(stats).reduce((a, s) => a + (s.dropouts || 0), 0);
  }

  // Rebuilds ONLY the discrete stage card when screen / stage / substep / tiltIndex / exercisePhase / connection / identity changes!
  function paintStructure() {
    const cv = coordinator.view();
    // Always evaluate fresh compatibility from current coordinator identity BEFORE comparing lastStructureKey
    // so identity completion or retry transitions are never dropped by a stale cached compat.verified value.
    compat = evaluateSensorCompatibility(cv.identity);
    const v = wf.view();
    const st = v.stage;
    const key = [
      cv.state, cv.identityStatus, cv.canRetryIdentity,
      compat.verified, compat.status, compat.label,
      v.screen, v.includeGps, v.started,
      v.sensors.known, v.sensors.raw,
      st ? st.id : '', st ? st.state : '', st ? st.substep : '',
      st ? st.paused : '', st ? st.tiltIndex : '', st ? st.exercisePhase : '',
    ].join('|');
    if (key === lastStructureKey) return;
    lastStructureKey = key;

    paintHeader();
    stageCard.replaceChildren();
    if (v.screen === 'setup' || cv.state !== COORD.READ_ONLY) {
      renderSetupScreen(cv, v);
    } else if (v.screen === 'summary') {
      renderSummaryScreen(v);
    } else if (st) {
      if (st.state === STAGE_STATE.UNAVAILABLE || st.state === STAGE_STATE.SKIPPED || st.substep === 'review') {
        renderStageReview(st, v);
      } else if (st.substep === 'prepare') {
        renderStagePrepare(st, v);
      } else if (st.substep === 'stationary') {
        renderStageStationary(st, v);
      } else if (st.id === 'accelerometer' && st.substep === 'movement') {
        renderAccMovement(st, v);
      } else if (st.id === 'gyroscope' && st.substep === 'movement') {
        renderGyroMovement(st, v);
      } else if (st.id === 'altitude' && st.substep === 'exercise') {
        renderAltitudeExercise(st, v);
      } else {
        renderStageReview(st, v);
      }
    }

    syncViewerMode();
    const showLive = visible && cv.state === COORD.READ_ONLY && v.screen === 'stage' && st && st.substep !== 'prepare' && st.state !== STAGE_STATE.UNAVAILABLE && st.state !== STAGE_STATE.SKIPPED;
    liveCard.hidden = !showLive;
    advCard.hidden = !showLive;
    const showChart = showLive && (st.substep === 'stationary' || st.substep === 'exercise' || st.substep === 'review');
    chartCard.hidden = !showChart;
    if (showChart) {
      const isGps = st.id === 'gps';
      lineWrap.hidden = isGps;
      gpsWrap.hidden = !isGps;
      if (isGps) {
        if (lineChart) { lineChart.destroy(); lineChart = null; }
        ensureGpsPlot();
      } else {
        if (gpsPlot) { gpsPlot.destroy(); gpsPlot = null; }
        ensureLineChart();
      }
      chartTitle.textContent = st.id === 'accelerometer' ? 'Filtered accelerometer counts (X / Y / Z)'
        : st.id === 'gyroscope' ? 'Filtered gyroscope counts (X / Y / Z)'
          : st.id === 'altitude' ? 'Reported altitude estimate (raw, unsmoothed)'
            : '2D relative position drift (metres from first 3D fix)';
      chartNote.textContent = st.id === 'altitude'
        ? 'Graph and statistics use raw recorded MSP_ALTITUDE samples (never smoothed). Dashed red markers indicate source switches or sudden jumps.'
        : st.id === 'gps'
          ? 'Origin (0, 0) is the first valid 3D fix. Coordinates without a valid fix or stale samples are never plotted.'
          : 'Unscaled filtered counts from MSP_RAW_IMU (bounded in-memory trace).';
    } else {
      releaseCharts();
    }
  }

  // Incremental in-place telemetry paint (NEVER rebuilds DOM, never touches scroll/focus/camera!)
  function paintLive() {
    paintBanner();
    const cv = coordinator.view();
    const v = wf.view();
    const st = v.stage;
    if (!st || liveCard.hidden) return;

    const now = performance.now();
    const primaryTs = st.id === 'altitude' ? lastSampleTs.alt : st.id === 'gps' ? lastSampleTs.gps : lastSampleTs.imu;
    const ageMs = primaryTs !== null ? Math.max(0, now - primaryTs) : Infinity;
    const isFresh = cv.state === COORD.READ_ONLY && !st.paused && st.state === STAGE_STATE.COLLECTING && ageMs <= FRESH_MS;

    freshBadge.className = `badge dg-state ${isFresh ? 'ok' : st.state === STAGE_STATE.INTERRUPTED ? 'no' : ''}`.trim();
    freshBadge.textContent = st.state === STAGE_STATE.INTERRUPTED ? 'Interrupted (frozen)'
      : st.paused ? 'Paused'
        : st.substep === 'review' ? 'Recorded'
          : ageMs === Infinity ? 'Waiting'
            : isFresh ? 'Live' : `Stale (${(ageMs / 1000).toFixed(1)} s)`;

    // Update stationary timer/progress bar in place
    const timerLine = document.getElementById('fs-timer-line');
    const progBar = document.getElementById('fs-obs-progress');
    if (timerLine && progBar && st.substep === 'stationary') {
      const sec = (st.elapsedMs / 1000).toFixed(1);
      const tgt = (st.targetDurationMs / 1000).toFixed(0);
      const cnt = st.id === 'altitude' ? st.altSamples.length : st.id === 'gps' ? st.gpsSamples.length : st.imuSamples.length;
      timerLine.textContent = `Elapsed: ${sec} s / ${tgt} s suggested · ${cnt} sample(s)${st.stationaryReady ? ' · Target duration reached' : ''}`;
      progBar.value = Math.min(st.elapsedMs, st.targetDurationMs);
    }

    const setSlot = (idx, k, val) => {
      metricSlots[idx].k.textContent = k;
      metricSlots[idx].v.textContent = val;
    };

    provBox.hidden = st.id !== 'altitude';
    if (st.id === 'accelerometer') {
      const imu = lastLiveRaw.imu;
      const att = v.lastAttitude;
      setSlot(0, 'Acc X / Y / Z (filtered counts)', imu ? `${imu.acc[0]} / ${imu.acc[1]} / ${imu.acc[2]}` : '–');
      setSlot(1, 'Vector |a| (counts)', imu ? fmt1(Math.hypot(imu.acc[0], imu.acc[1], imu.acc[2])) : '–');
      setSlot(2, 'Attitude Roll / Pitch', att ? `${fmt1(att.rollDeg)}° / ${fmt1(att.pitchDeg)}°` : '–');
      setSlot(3, 'Samples recorded', String(st.imuSamples.length));
      viewerReadout.textContent = att ? `Reported attitude — Roll ${fmtSigned(att.rollDeg, 1)}° · Pitch ${fmtSigned(att.pitchDeg, 1)}° · Heading ${att.headingDeg}°` : 'Waiting for MSP_ATTITUDE…';
      viewerBadge.textContent = v.sensors.acc === false ? 'No accelerometer' : (isFresh ? 'Attitude: live' : 'Attitude: paused/stale');
      if (!chartCard.hidden) {
        ensureLineChart().update({
          unit: 'filtered counts',
          series: [
            { label: 'Acc X', colorKey: 'accent', values: st.imuSamples.map((s) => ({ ts: s.ts, v: s.acc[0] })) },
            { label: 'Acc Y', colorKey: 'ok', values: st.imuSamples.map((s) => ({ ts: s.ts, v: s.acc[1] })) },
            { label: 'Acc Z', colorKey: 'unk', values: st.imuSamples.map((s) => ({ ts: s.ts, v: s.acc[2] })) },
          ],
        });
      }
    } else if (st.id === 'gyroscope') {
      const imu = lastLiveRaw.imu;
      const att = v.lastAttitude;
      setSlot(0, 'Gyro X / Y / Z (filtered counts)', imu ? `${imu.gyro[0]} / ${imu.gyro[1]} / ${imu.gyro[2]}` : '–');
      setSlot(1, 'Peak |gyro| latest (counts)', imu ? String(Math.max(Math.abs(imu.gyro[0]), Math.abs(imu.gyro[1]), Math.abs(imu.gyro[2]))) : '–');
      setSlot(2, 'Processed attitude (separate)', att ? `R ${fmt1(att.rollDeg)}° · P ${fmt1(att.pitchDeg)}°` : '–');
      setSlot(3, 'Samples recorded', String(st.imuSamples.length));
      viewerReadout.textContent = att ? `Processed attitude (separate from gyro counts) — Roll ${fmtSigned(att.rollDeg, 1)}° · Pitch ${fmtSigned(att.pitchDeg, 1)}°` : 'Waiting for MSP_ATTITUDE…';
      viewerBadge.textContent = v.sensors.gyro === false ? 'No gyroscope' : (isFresh ? 'Live counts' : 'Paused/stale');
      if (!chartCard.hidden) {
        ensureLineChart().update({
          unit: 'filtered counts',
          series: [
            { label: 'Gyro X', colorKey: 'accent', values: st.imuSamples.map((s) => ({ ts: s.ts, v: s.gyro[0] })) },
            { label: 'Gyro Y', colorKey: 'ok', values: st.imuSamples.map((s) => ({ ts: s.ts, v: s.gyro[1] })) },
            { label: 'Gyro Z', colorKey: 'unk', values: st.imuSamples.map((s) => ({ ts: s.ts, v: s.gyro[2] })) },
          ],
        });
      }
    } else if (st.id === 'altitude') {
      const alt = lastAltitudeProvenance;
      const relM = v.displayAltitudeM;
      setSlot(0, 'Reported altitude (rel. to zero)', relM !== null ? `${fmtSigned(relM, 2)} m` : '–');
      setSlot(1, 'Raw MSP_ALTITUDE', alt ? `${fmt2(alt.altitudeCm / 100)} m (${alt.altitudeCm} cm)` : '–');
      setSlot(2, 'Vario (MSP)', alt ? `${fmt2(alt.varioCmS / 100)} m/s` : '–');
      setSlot(3, 'Samples recorded', String(st.altSamples.length));
      provBox.dataset.kind = alt ? alt.provenance : 'unknown';
      provTitle.textContent = `Probable source: ${alt ? alt.provenanceLabel : PROVENANCE_LABEL.unknown}`;
      provNote.textContent = alt ? alt.uncertainty : 'Waiting for MSP_ALTITUDE and MSP_STATUS_EX…';
      viewerReadout.textContent = relM !== null
        ? `Relative display altitude: ${fmtSigned(relM, 2)} m (display zero: ${fmt2(v.altitudeZeroCm / 100)} m)`
        : 'Waiting for MSP_ALTITUDE…';
      viewerBadge.textContent = isFresh ? 'Metric 1:1 · live' : 'Metric 1:1 · frozen';
      if (!chartCard.hidden) {
        const markers = st.altSamples.filter((s) => s.sourceSwitch || s.jump).map((s) => ({ ts: s.ts, label: s.sourceSwitch ? 'source' : 'jump' }));
        const series = [
          { label: 'Reported alt (m)', colorKey: 'accent', values: st.altSamples.map((s) => ({ ts: s.ts, v: s.altitudeCm / 100, breakBefore: s.sourceSwitch || s.jump })) },
        ];
        if (st.altSamples.some((s) => s.gpsAltM !== null)) {
          series.push({ label: 'GPS MSL (m)', colorKey: 'ok', values: st.altSamples.map((s) => ({ ts: s.ts, v: s.gpsAltM === null ? NaN : s.gpsAltM })) });
        }
        ensureLineChart().update({ unit: 'metres (raw)', series, markers });
      }
    } else if (st.id === 'gps') {
      const g = v.lastGps;
      const validPts = st.gpsSamples.filter((s) => s.fix && s.positionValid && !s.stale);
      let relPts = [];
      let latestDisp = null;
      if (validPts.length > 0) {
        const o = validPts[0];
        const cosLat = Math.cos((o.latE7 / 1e7) * Math.PI / 180);
        relPts = validPts.map((s) => {
          const northM = ((s.latE7 - o.latE7) / 1e7) * 111320;
          const eastM = ((s.lonE7 - o.lonE7) / 1e7) * 111320 * cosLat;
          return { eastM, northM, distM: Math.hypot(eastM, northM) };
        });
        latestDisp = relPts[relPts.length - 1].distM;
      }
      setSlot(0, 'Fix status', g ? (g.fix ? '3D fix' : 'No 3D fix') : '–');
      setSlot(1, 'Satellites used', g ? String(g.numSat) : '–');
      setSlot(2, 'Relative displacement', latestDisp !== null ? `${fmt2(latestDisp)} m` : 'Not plotted (no fix)');
      setSlot(3, 'Position freshness', g ? (g.freshUpdate ? 'Updating' : 'No new GPS update') : '–');
      if (!chartCard.hidden) {
        ensureGpsPlot().update({
          points: relPts,
          emptyText: g && !g.fix ? 'No 3D fix — coordinates are not plotted.' : 'Waiting for valid 3D GPS fix…',
        });
      }
    }

    // Update collapsed Advanced telemetry in place
    advRows.firmware.textContent = compat.label;
    advRows.sensors.textContent = v.sensors.known ? `0x${v.sensors.raw.toString(16).padStart(4, '0')} (ACC:${v.sensors.acc ? 1 : 0} BARO:${v.sensors.baro ? 1 : 0} GPS:${v.sensors.gps ? 1 : 0} GYRO:${v.sensors.gyro ? 1 : 0})` : 'Unknown';
    advRows.latest.textContent = st.id === 'altitude' && lastLiveRaw.alt
      ? `altitudeCm=${lastLiveRaw.alt.altitudeCm}, varioCmS=${lastLiveRaw.alt.varioCmS}`
      : st.id === 'gps' && v.lastGps
        ? `fix=${v.lastGps.fix ? 1 : 0}, numSat=${v.lastGps.numSat}, altM=${v.lastGps.altitudeM}${v.lastGps.altitudeClipped ? ' (<=0 clipped)' : ''}, pdop=${v.lastGps.pdopCenti ?? 'n/a'}`
        : lastLiveRaw.imu
          ? `acc=[${lastLiveRaw.imu.acc.join(',')}], gyro=[${lastLiveRaw.imu.gyro.join(',')}]`
          : '–';
    const rtt = poller ? poller.rttMs() : null;
    advRows.quality.textContent = `RTT ${rtt !== null ? rtt + ' ms' : '–'} · Dropouts ${totalDropouts()} · Age ${ageMs === Infinity ? '–' : Math.round(ageMs) + ' ms'}`;
    advRows.epoch.textContent = String(cv.epoch);
  }

  function paintAll() {
    if (destroyed) return;
    paintStructure();
    paintLive();
  }

  const offWf = wf.subscribe(() => {
    paintAll();
    const v = wf.view();
    if (visible && v.screen === 'stage' && v.stage && v.stage.state === STAGE_STATE.COLLECTING && !v.stage.paused) {
      if (!poller || !poller.isRunning()) startPollerForActiveStage();
    } else if (!v.stage || v.stage.state !== STAGE_STATE.COLLECTING || v.stage.paused) {
      stopPolling();
    }
  });

  const offCoord = coordinator.subscribe((cv) => {
    compat = evaluateSensorCompatibility(cv.identity);
    if (cv.state !== COORD.READ_ONLY) {
      if (poller && poller.isRunning()) handleInterrupted('connection-ended');
      else { stopPolling(); lease = null; }
      fingerprint = null;
      wf.updateSensors(parseSensorsMask(null));
    } else if (visible && compat.verified && !lease && !acquiring && wf.view().screen === 'setup') {
      // Refresh sensor presence only after firmware/API identity is verified (never competes with identity reads/retries).
      ensureLease();
    }
    paintAll();
  });

  paintAll();

  return {
    el: shell,
    async enter() {
      visible = true;
      lastLeaseError = '';
      const cv = coordinator.view();
      compat = evaluateSensorCompatibility(cv.identity);
      if (cv.state === COORD.READ_ONLY && compat.verified) {
        await ensureLease();
      }
      paintAll();
    },
    leave() {
      visible = false;
      const v = wf.view();
      if (v.stage && v.stage.state === STAGE_STATE.COLLECTING && !v.stage.paused) {
        wf.pauseCollection(performance.now());
      }
      if (coordinator.cancelIdentityRetry) coordinator.cancelIdentityRetry();
      releaseLease();
      releaseCharts();
      if (viewer) { viewer.destroy(); viewer = null; }
      lastStructureKey = '';
      paintAll();
    },
    interrupt(reason) {
      if (!visible) return;
      handleInterrupted(reason || 'interrupted');
    },
    destroy() {
      destroyed = true;
      offWf();
      offCoord();
      releaseLease();
      if (viewer) { viewer.destroy(); viewer = null; }
      releaseCharts();
      shell.remove();
    },
    // test inspection hooks (read-only)
    _workflow: wf,
    _viewer: () => viewer,
    _poller: () => poller,
  };
}
