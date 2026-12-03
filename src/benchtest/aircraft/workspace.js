// The aircraft preview card of the motor diagnostics workspace: the 3D (or 2D) aircraft, its attitude status, the battery indicator, the selected
// motor's details and the "Configure aircraft" panel that makes the drawing match the person's build. It reads controller.view() and the local
// preferences store; it calls nothing on the controller except through the callbacks it is given (onMotorRequest), so the controller's own rules
// decide what a tap may do. It never issues a motor command, never writes a flight-controller setting, and its preferences never influence a
// readiness or safety decision. The battery indicator is observational only.
import { el, icon, button } from '../../preflight/ui-parts.js';
import { STATE } from '../state-machine.js';
import { EXPECTED_POSITIONS } from '../constants.js';
import { createAircraftViewer } from './viewer.js';
import { buildSceneSpec } from './scene-spec.js';
import { guidedPlan } from './guided.js';
import { ARROW_WORDS, compareAlignment, configSignature, describeFc, normalizeFc, normalizeMounts, resolveSpin } from './model.js';
import { accelerometerMissing, describeAttitude, headingKind } from './attitude.js';
import { batteryView, LIMITS as BATTERY_LIMITS, MAX_CELL_PRESETS, sanitizeBattery } from './battery.js';
import { motorDetail } from './labels.js';
import { defaultPrefs, loadPrefs, savePrefs } from '../../aircraft-viz-prefs.js';

// No preview while the emergency or recovery instruction owns the screen, and none before a connection exists.
const HIDDEN = new Set([STATE.DISCONNECTED, STATE.LOCKED_FAULT, STATE.BATTERY_REMOVAL_RECOVERY, STATE.UNCLEAN_EXIT_RECOVERY]);
const fmt = (n) => (Math.abs(n) < 0.05 ? '0.0' : (n > 0 ? '+' : '') + n.toFixed(1));
const reducedMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

export function createAircraftWorkspace({ controller, onMotorRequest = () => {}, storage }) {
  const root = el('section', 'dash-card dg-viz'); root.id = 'bt-viz'; root.setAttribute('aria-label', 'Aircraft preview'); root.hidden = true;
  const head = el('div', 'dg-viz-head');
  head.append(el('h2', 'section-title', 'Your aircraft'));
  const attBadge = el('span', 'badge dg-viz-att'); attBadge.id = 'bt-viz-att';
  const bConfig = el('button', 'btn dg-viz-config'); bConfig.type = 'button'; bConfig.id = 'btn-viz-configure';
  bConfig.setAttribute('aria-expanded', 'false'); bConfig.setAttribute('aria-controls', 'bt-viz-setup');
  bConfig.append(icon('settings'), el('span', '', 'Configure aircraft'));
  head.append(attBadge, bConfig);
  const review = el('div', 'dg-viz-review'); review.id = 'bt-viz-review'; review.hidden = true; review.setAttribute('role', 'status');
  const stageWrap = el('div', 'av-wrap'); stageWrap.id = 'bt-viz-wrap';
  const stageHost = el('div', 'av-host'); stageHost.id = 'bt-viz-stage';
  const batteryBox = el('div', 'av-battery'); batteryBox.id = 'bt-viz-battery'; batteryBox.setAttribute('role', 'group'); batteryBox.setAttribute('aria-label', 'Battery status (observation only)');
  const batTitle = el('div', 'av-battery-title'); const batDetail = el('div', 'av-battery-detail'); const batNote = el('div', 'av-battery-note');
  batteryBox.append(batTitle, batDetail, batNote);
  stageWrap.append(stageHost, batteryBox);
  const detail = el('div', 'dg-viz-detail'); detail.id = 'bt-viz-detail'; detail.hidden = true; detail.setAttribute('role', 'region'); detail.setAttribute('aria-label', 'Selected motor');
  const attNote = el('p', 'hint dg-viz-attnote'); attNote.id = 'bt-viz-attnote'; attNote.setAttribute('role', 'status');
  const numbers = el('p', 'dg-viz-numbers'); numbers.id = 'bt-viz-numbers';
  const actions = el('div', 'dg-viz-actions');
  const bReset = button('Reset view', () => viewer && viewer.resetCamera(), { id: 'btn-viz-reset', small: true });
  const bZero = button('Zero yaw', () => viewer && viewer.zeroYaw(), { id: 'btn-viz-zero-yaw', small: true });
  actions.append(bReset, bZero);
  // The accessible way to choose a motor without a pointer: one button per motor, in the page's tab order, visually hidden (the aircraft above is the visible
  // selector). Focusing a button highlights that motor on the aircraft, so keyboard focus is visible there.
  const legend = el('ul', 'dg-viz-legend'); legend.id = 'bt-viz-legend'; legend.setAttribute('aria-label', 'Motors, front at the top of the model. Choose a motor from the aircraft or from this list.');
  const legendItems = [0, 1, 2, 3].map((m) => {
    const li = el('li', 'dg-viz-leg'); li.dataset.motor = String(m);
    const text = el('span', 'dg-viz-legtext'); const b = el('button', 'dg-viz-legbtn'); b.type = 'button'; b.dataset.motor = String(m);
    b.addEventListener('click', () => tapMotor(m)); b.addEventListener('focus', () => { if (focused !== m) { focused = m; push(); } });
    li.append(text, b); legend.append(li); return { li, text, b };
  });
  const spinLine = el('p', 'hint dg-viz-spin'); spinLine.id = 'bt-viz-spin';

  // ---- Configure aircraft: make the drawing match the build (drawing choices only)
  const setup = el('div', 'dg-viz-setup'); setup.id = 'bt-viz-setup'; setup.hidden = true; setup.setAttribute('role', 'region'); setup.setAttribute('aria-label', 'Configure aircraft');
  setup.append(el('h3', 'section-title', 'Configure aircraft'));
  const guide = el('p', 'hint'); guide.id = 'bt-viz-guide';
  setup.append(guide);
  setup.append(el('p', 'hint', 'These choices only change the drawing and the battery label. They are kept on this device for this aircraft, are never sent anywhere, never change a flight-controller setting and never unlock or skip any safety check.'));

  const fcBox = el('fieldset', 'dg-viz-fieldset'); fcBox.append(el('legend', '', 'Flight-controller board'));
  const rUp = radio('bt-fc-flip', 'bt-fc-upright', 'Upright (components up)'); const rDown = radio('bt-fc-flip', 'bt-fc-inverted', 'Upside down (components down)');
  const yawSel = el('select'); yawSel.id = 'bt-fc-yaw'; ARROW_WORDS.forEach((w, i) => { const o = el('option', '', `Arrow toward ${w}`); o.value = String(i * 90); yawSel.append(o); });
  const yawLabel = el('label', 'dg-field'); yawLabel.append(el('span', '', 'Direction of the board’s forward arrow'), yawSel);
  const fcReset = button('Reset to default', () => { prefs.fc = { upsideDown: false, yaw: 0 }; refreshForm(); persist(); push(); }, { id: 'btn-fc-reset', small: true });
  const fcCompare = el('p', 'hint'); fcCompare.id = 'bt-fc-compare';
  fcBox.append(rUp.row, rDown.row, yawLabel, fcReset, fcCompare);
  setup.append(fcBox);

  const mountBox = el('fieldset', 'dg-viz-fieldset'); mountBox.append(el('legend', '', 'Motor mounting'));
  const mountRadios = EXPECTED_POSITIONS.map((pos, m) => {
    const row = el('div', 'dg-viz-mount'); row.append(el('b', '', `Motor ${m + 1} (${pos})`));
    const up = radio(`bt-mount-${m + 1}`, `bt-mount-${m + 1}-up`, 'Facing up'), down = radio(`bt-mount-${m + 1}`, `bt-mount-${m + 1}-down`, 'Facing down');
    row.append(up.row, down.row); mountBox.append(row);
    up.input.addEventListener('change', () => { if (up.input.checked) { prefs.mounts[m] = 'up'; persist(); push(); } });
    down.input.addEventListener('change', () => { if (down.input.checked) { prefs.mounts[m] = 'down'; persist(); push(); } });
    return { up: up.input, down: down.input };
  });
  setup.append(mountBox);

  const spinBox = el('fieldset', 'dg-viz-fieldset'); spinBox.append(el('legend', '', 'Motor rotation direction'));
  const spinSource = el('p', 'hint'); spinSource.id = 'bt-spin-source';
  const spinSel = el('select'); spinSel.id = 'bt-spin-declare';
  for (const [v, t] of [['', 'Not declared'], ['default', 'Betaflight default (motor direction not reversed)'], ['reversed', 'Reversed (motor direction reversed)']]) { const o = el('option', '', t); o.value = v; spinSel.append(o); }
  const spinLabel = el('label', 'dg-field'); spinLabel.append(el('span', '', 'Your declaration (used only while the flight controller’s setting cannot be read)'), spinSel);
  spinBox.append(spinSource, spinLabel);
  setup.append(spinBox);

  // battery: only labels the indicator. It never changes a flight-controller setting and never reaches a safety decision.
  const batBox = el('fieldset', 'dg-viz-fieldset'); batBox.id = 'bt-bat-box'; batBox.append(el('legend', '', 'Battery'));
  batBox.append(el('p', 'hint', 'Used only to label the battery indicator: per-cell voltage and an approximate charge estimate. Nothing here is sent to the flight controller or used by any safety check.'));
  const chem = [...MAX_CELL_PRESETS.map((c) => ({ id: c.id, text: c.label })), { id: 'custom', text: 'Custom maximum' }].map((c) => ({ ...c, ...radio('bt-bat-chem', `bt-bat-${c.id}`, c.text) }));
  const custom = el('input'); custom.type = 'number'; custom.id = 'bt-bat-custom-v'; custom.step = '0.01'; custom.min = String(BATTERY_LIMITS.maxCellMin); custom.max = String(BATTERY_LIMITS.maxCellMax); custom.inputMode = 'decimal';
  const customLabel = el('label', 'dg-field'); customLabel.append(el('span', '', `Maximum volts per cell (${BATTERY_LIMITS.maxCellMin} to ${BATTERY_LIMITS.maxCellMax})`), custom);
  const cellsSel = el('select'); cellsSel.id = 'bt-bat-cells';
  { const o = el('option', '', 'Automatic (estimated from the voltage)'); o.value = ''; cellsSel.append(o); for (let n = BATTERY_LIMITS.cellsMin; n <= BATTERY_LIMITS.cellsMax; n++) { const op = el('option', '', `${n}S`); op.value = String(n); cellsSel.append(op); } }
  const cellsLabel = el('label', 'dg-field'); cellsLabel.append(el('span', '', 'Cell count (your setting overrides the estimate)'), cellsSel);
  const batFormNote = el('p', 'hint'); batFormNote.id = 'bt-bat-note';
  batBox.append(...chem.map((c) => c.row), customLabel, cellsLabel, batFormNote);
  setup.append(batBox);

  const storeNote = el('p', 'hint'); storeNote.id = 'bt-viz-store';
  setup.append(storeNote);
  yawSel.addEventListener('change', () => { prefs.fc = { ...normalizeFc(prefs.fc), yaw: Number(yawSel.value) }; persist(); push(); });
  rUp.input.addEventListener('change', () => { if (rUp.input.checked) { prefs.fc = { ...normalizeFc(prefs.fc), upsideDown: false }; persist(); push(); } });
  rDown.input.addEventListener('change', () => { if (rDown.input.checked) { prefs.fc = { ...normalizeFc(prefs.fc), upsideDown: true }; persist(); push(); } });
  spinSel.addEventListener('change', () => { prefs.spin = spinSel.value === '' ? null : spinSel.value; persist(); push(); });
  for (const c of chem) c.input.addEventListener('change', () => {
    if (!c.input.checked) return;
    if (c.id === 'custom') { customOn = true; custom.value = String(sanitizeBattery(prefs.battery).maxCellV); refreshForm(); custom.focus(); return; } // nothing changes until a valid value is entered
    customOn = false;
    prefs.battery = { ...sanitizeBattery(prefs.battery), maxCellV: MAX_CELL_PRESETS.find((p) => p.id === c.id).volts };
    refreshForm(); persist(); push();
  });
  custom.addEventListener('input', () => {
    const v = Number(custom.value);
    const ok = Number.isFinite(v) && v >= BATTERY_LIMITS.maxCellMin && v <= BATTERY_LIMITS.maxCellMax;
    batFormNote.textContent = custom.value === '' || ok ? '' : `Enter a value between ${BATTERY_LIMITS.maxCellMin} and ${BATTERY_LIMITS.maxCellMax} volts.`;
    if (!ok) return;
    customOn = true; prefs.battery = { ...sanitizeBattery(prefs.battery), maxCellV: Math.round(v * 100) / 100 }; persist(); push();
  });
  cellsSel.addEventListener('change', () => { prefs.battery = { ...sanitizeBattery(prefs.battery), cells: cellsSel.value === '' ? null : Number(cellsSel.value) }; persist(); push(); });
  bConfig.addEventListener('click', () => { setSetupOpen(setup.hidden); });

  root.append(head, review, stageWrap, detail, attNote, numbers, actions, legend, spinLine, setup);

  // ---- state
  let viewer = null, prefs = defaultPrefs(), loadedKey = '', lastView = null, destroyedFlag = false;
  let fingerprint = null, savedSig = null, reviewShown = false, reviewKey = '', storeStatus = 'unsaved';
  let lastLegend = '', lastBadge = '', lastNum = '', lastGuide = '', lastSpin = '', lastCompare = '', lastBat = '', lastDetail = '';
  let focused = null, unsubAtt = null, lastSpec = null, customOn = false, lastSel = null;

  function radio(name, id, text) {
    const row = el('label', 'dg-viz-radio'); const input = el('input'); input.type = 'radio'; input.name = name; input.id = id;
    row.append(input, document.createTextNode(' ' + text));
    return { row, input };
  }
  function setSetupOpen(open) {
    setup.hidden = !open; bConfig.setAttribute('aria-expanded', String(open));
    if (open) { try { setup.scrollIntoView({ block: 'nearest' }); } catch { /* a convenience */ } }
  }
  function refreshForm() {
    const f = normalizeFc(prefs.fc);
    rUp.input.checked = !f.upsideDown; rDown.input.checked = f.upsideDown; yawSel.value = String(f.yaw);
    const mt = normalizeMounts(prefs.mounts);
    mountRadios.forEach((r, m) => { r.up.checked = mt[m] === 'up'; r.down.checked = mt[m] === 'down'; });
    spinSel.value = prefs.spin || '';
    const b = sanitizeBattery(prefs.battery);
    const preset = MAX_CELL_PRESETS.find((p) => Math.abs(p.volts - b.maxCellV) < 0.001);
    const showCustom = customOn || !preset;
    for (const c of chem) c.input.checked = showCustom ? c.id === 'custom' : c.id === preset.id;
    if (!preset && document.activeElement !== custom) custom.value = String(b.maxCellV);
    customLabel.hidden = !showCustom;
    cellsSel.value = b.cells === null ? '' : String(b.cells);
  }
  const currentConfig = (v) => {
    const a = v.aircraft || {};
    if (!a.config || a.config.status !== 'done') return null;
    const mc = v.snapshot && v.snapshot.reads && v.snapshot.reads.MSP_MOTOR_CONFIG && v.snapshot.reads.MSP_MOTOR_CONFIG.ok ? v.snapshot.reads.MSP_MOTOR_CONFIG.value : null;
    return { ...a.config, motorProtocol: v.identity && v.identity.motorProtocol, motorCount: mc ? mc.motorCount : null };
  };
  function persist() {
    if (!fingerprint) { storeStatus = 'no-id'; paintStore(); return; }
    const cfg = lastView ? currentConfig(lastView) : null;
    const sig = cfg ? configSignature(cfg) : savedSig;
    const r = savePrefs(fingerprint, { ...prefs, configSig: sig }, storage);
    storeStatus = r.ok ? 'saved' : r.reason === 'unavailable' ? 'unavailable' : 'failed';
    if (r.ok) savedSig = sig;
    paintStore();
  }
  function paintStore() {
    const t = { saved: 'Saved on this device for this aircraft only.', 'no-id': 'Not saved: no aircraft identifier could be derived, so these choices last for this session only.', unavailable: 'Not saved: browser storage is unavailable. These choices last for this session only.', failed: 'Could not save these choices on this device. They last for this session only.', corrupt: 'The saved choices on this device could not be read, so the defaults are used. Changing a choice replaces them.', unsaved: 'Nothing saved yet for this aircraft. Your choices are kept on this device for this aircraft only.' }[storeStatus] || '';
    storeNote.textContent = t; storeNote.dataset.store = storeStatus;
    bConfig.classList.toggle('primary', storeStatus === 'unsaved' || storeStatus === 'no-id' || storeStatus === 'corrupt');
  }

  function syncPrefs(v) {
    const a = v.aircraft || {};
    const fp = a.identityCurrent ? (v.identity && v.identity.fcFingerprint) || null : null;
    const key = `${a.epoch}|${a.identityCurrent ? 1 : 0}|${fp}`;
    if (key === loadedKey) return;
    const newEpoch = !loadedKey.startsWith(`${a.epoch}|`);
    loadedKey = key; fingerprint = fp;
    if (newEpoch && viewer) viewer.resetYaw();
    if (newEpoch) focused = null;
    if (!a.identityCurrent) { prefs = defaultPrefs(); savedSig = null; storeStatus = 'unsaved'; refreshForm(); paintStore(); return; }
    const r = fp ? loadPrefs(fp, storage) : { available: true, corrupt: false, prefs: null };
    prefs = r.prefs || defaultPrefs(); savedSig = r.prefs ? r.prefs.configSig : null;
    storeStatus = !fp ? 'no-id' : !r.available ? 'unavailable' : r.corrupt ? 'corrupt' : r.prefs ? 'saved' : 'unsaved';
    reviewShown = false; reviewKey = '';
    refreshForm(); paintStore();
  }
  function checkReview(v) {
    const cfg = currentConfig(v);
    if (!cfg || !savedSig || reviewShown) return;
    const now = configSignature(cfg);
    reviewShown = true; // decided once per connection
    if (now && now !== savedSig) {
      reviewKey = now; review.hidden = false; review.replaceChildren();
      review.append(icon('alert'), el('p', '', 'The flight controller’s configuration (mixer, motor direction, board alignment, motor protocol or motor count) is different from when you saved these drawing choices. Review them before relying on the drawing.'));
      const row = el('div', 'dg-actions');
      row.append(button('Keep my choices', () => { savedSig = reviewKey; persist(); review.hidden = true; }, { id: 'btn-viz-keep', small: true }),
        button('Reset to default', () => { prefs = defaultPrefs(); savedSig = reviewKey; refreshForm(); persist(); push(); review.hidden = true; }, { id: 'btn-viz-reset-prefs', small: true }),
        button('Review in Configure aircraft', () => { setSetupOpen(true); }, { id: 'btn-viz-review-open', small: true }));
      review.append(row);
    }
  }

  // A tap on a motor (its 3D geometry, its label, its accessible button or the 2D fallback). The workspace only forwards it: the controller's own rules (the machine
  // accepts a selection only in MOTOR_READY) decide whether it selects. Outside that state it only reveals the motor's details. It never starts anything.
  function tapMotor(m) {
    const v = lastView; if (!v) return;
    focused = m;
    if (v.caps.canSelectMotor) onMotorRequest(m);
    push();
  }
  function ensureViewer() {
    if (viewer || destroyedFlag) return;
    viewer = createAircraftViewer(stageHost, { onMotorTap: (m) => tapMotor(m), reducedMotion: reducedMotion(), onMode: (m) => { root.dataset.mode = m; } });
  }
  function releaseViewer() { if (viewer) { viewer.destroy(); viewer = null; } }

  function push() {
    const v = lastView; if (!v) return;
    const a = v.aircraft || {};
    const analysis = safeAnalysis();
    const plan = guidedPlan(v, analysis);
    const cfg = a.config && (a.config.status === 'done' || a.config.status === 'partial') ? a.config : null;
    const spin = resolveSpin(cfg, prefs.spin);
    const tel = v.telemetry && Array.isArray(v.telemetry.motors) ? { rpm: v.telemetry.motors.map((x) => x.rpm), dshot: v.telemetry.motors.map((x) => x.invalidPct_centi), fresh: v.telemetryAgeMs !== null && v.telemetryAgeMs <= 500 } : null;
    const sel = v.caps.selectedMotor === undefined ? null : v.caps.selectedMotor;
    if (sel !== lastSel) { lastSel = sel; if (sel !== null) focused = sel; } // a new controller selection becomes the inspected motor; focusing or tapping another one afterwards changes only the inspection
    const spec = buildSceneSpec({ motors: plan.motors, mounts: prefs.mounts, spin, fc: prefs.fc, telemetry: tel, analysis, phase: v.sweep ? v.sweep.phase : null, commanded: v.commanded });
    for (const m of spec.motors) m.focused = focused === m.motor;
    lastSpec = spec;
    const connected = !!v.caps.transportAvailable && v.caps.state !== STATE.DISCONNECTED;
    const st = describeAttitude({ attitude: a.attitude, ageMs: a.attitude ? a.attitude.ageMs : null, connected, poll: a.attitudePoll, sensors: a.sensors });
    const att = a.attitude && !st.noAccelerometer ? { rollDeg: a.attitude.rollDeg, pitchDeg: a.attitude.pitchDeg, headingDeg: a.attitude.headingDeg } : null;
    if (viewer) viewer.update(spec, att);
    paint(v, spec, spin, st, att, a, plan, analysis);
  }
  let analysisFn = () => null;
  const safeAnalysis = () => { try { return analysisFn(); } catch { return null; } };

  function paintBattery(v) {
    const motorsActive = v.caps.state === STATE.RUNNING || v.caps.state === STATE.VERIFYING_STOP;
    const bv = batteryView({ voltage_cV: v.voltage_cV, ageMs: v.voltageAgeMs, batteryState: v.caps.batteryState, userConfirmedDisconnected: !!(v.attestations && v.attestations.batteryDisconnected === true) && v.caps.batteryState !== 'declared-connected', detectedCells: null, prefs: prefs.battery, motorsActive });
    const sig = JSON.stringify([bv.state, bv.title, bv.detail, bv.percentNote || '']);
    batteryBox.dataset.state = bv.state;
    if (sig === lastBat) return;
    lastBat = sig;
    batTitle.replaceChildren(icon('battery'), el('b', '', bv.title));
    batDetail.textContent = bv.detail || '';
    batNote.textContent = bv.percent !== null && bv.percent !== undefined ? 'Estimate, not a measurement' : (bv.percentNote || '');
    batNote.hidden = !batNote.textContent;
  }

  function paintDetail(v, spec, analysis) {
    const m = focused;
    if (m === null || m === undefined) { if (!detail.hidden) { detail.hidden = true; detail.replaceChildren(); lastDetail = ''; } return; }
    const g = spec.motors[m];
    const result = analysis && Array.isArray(analysis.motors) ? analysis.motors[m] : null;
    const rows = motorDetail({ number: g.number, position: g.position, direction: g.direction, source: g.directionSource, mount: g.mount, status: g.status }, { rpm: g.liveRpm, dshot: g.dshotPct }, result && result.status !== 'not-run' ? result : null);
    const sig = JSON.stringify([m, rows]);
    if (sig === lastDetail) return;
    lastDetail = sig; detail.hidden = false; detail.replaceChildren();
    const h = el('div', 'dg-viz-detail-head'); h.append(el('b', '', `Motor ${g.number} (${g.position})`), button('Close', () => { focused = null; push(); }, { id: 'btn-viz-detail-close', small: true }));
    const dl = el('dl', 'dg-readout dg-viz-detail-list');
    for (const [k, val] of rows) dl.append(el('dt', '', k), el('dd', '', val));
    detail.append(h, dl);
  }

  function paint(v, spec, spin, st, att, a, plan, analysis) {
    root.dataset.attitude = st.status;
    const badgeText = { live: 'Attitude: live', stale: 'Attitude: stale', lost: 'Attitude: frozen', paused: 'Attitude: paused', unsupported: 'Attitude: unavailable', unavailable: 'Attitude: unavailable', waiting: 'Attitude: waiting' }[st.status];
    if (badgeText !== lastBadge) { lastBadge = badgeText; attBadge.className = `badge dg-viz-att ${st.live ? 'ok' : st.status === 'lost' ? 'no' : ''}`.trim(); attBadge.replaceChildren(icon(st.live ? 'check' : 'clock'), document.createTextNode(badgeText)); }
    const note = st.label + (a.attitudePoll && a.attitudePoll.state === 'paused' && a.attitudePoll.reason ? ' ' + a.attitudePoll.reason : '');
    if (attNote.textContent !== note) attNote.textContent = note;
    const hk = headingKind(a.sensors);
    const yr = viewer ? viewer.relativeYaw() : null;
    paintNumbers(att, yr);
    const selectable = v.caps.canSelectMotor;
    const legendText = spec.motors.map((m) => `${m.number}|${m.status}|${m.completed}|${m.direction}|${m.mount}|${m.rpm}|${m.focused}|${selectable}|${m.lines.join('/')}`).join(';');
    if (legendText !== lastLegend) {
      lastLegend = legendText;
      spec.motors.forEach((m, i) => {
        const it = legendItems[i]; it.li.dataset.status = m.status; it.li.dataset.selectable = String(selectable); it.li.dataset.focused = String(!!m.focused);
        const g = m.glyph ? m.glyph + ' ' : '';
        it.text.textContent = `Motor ${m.number} (${m.position}): ${g}${m.statusWord || 'Not tested'}${m.completed && m.status !== 'completed' ? ' · done' : ''} · ${m.direction ? m.direction + ' from above' : 'direction unknown'}${m.mount === 'down' ? ' · faces down' : ''}${m.rpm !== null && m.rpm !== undefined ? ` · ${m.rpm} RPM` : ''}`;
        it.b.textContent = selectable ? `Choose motor ${m.number}` : `Show details of motor ${m.number}`;
        it.b.setAttribute('aria-label', `${selectable ? 'Choose' : 'Show details of'} motor ${m.number}, ${m.position}`);
        it.b.setAttribute('aria-pressed', String(!!m.focused));
      });
    }
    const spinText = spin.source === 'unknown' ? `Rotation direction: Unknown. ${spin.note}` : `${spin.label}: ${spin.directions.map((d, i) => `M${i + 1} ${d}`).join(', ')} (seen from above${spin.reversed ? ', motor direction reversed' : ''}). ${spin.note}`;
    if (spinText !== lastSpin) { lastSpin = spinText; spinLine.textContent = spinText; spinSource.textContent = spinText + ' RPM telemetry alone does not show which way a motor turns.'; spinBox.dataset.source = spin.source; }
    spinLabel.hidden = spin.source === 'configured';
    const cmp = compareAlignment(prefs.fc, a.config ? a.config.boardAlignment : null);
    const cmpText = `${describeFc(prefs.fc)}. ${cmp.text} Heading: ${hk.label}. Yaw is drawn relative to the first reading.`;
    if (cmpText !== lastCompare) { lastCompare = cmpText; fcCompare.textContent = cmpText; fcCompare.dataset.kind = cmp.kind; }
    const powered = v.caps.batteryState === 'declared-connected' || v.caps.batteryState === 'unknown';
    const g = powered ? 'The aircraft must stay secured on the bench during powered tests. Do not tilt or move it now.' : 'While the battery is still disconnected (USB power only), tilt the aircraft by hand and watch the drawing: nose down should tip the model’s nose down, and a tilt to the right should tip its right side down. If it does not, adjust the board choices below or check the alignment in the Betaflight App.';
    if (g !== lastGuide) { lastGuide = g; guide.textContent = g; }
    bZero.hidden = !att;
    paintBattery(v); paintDetail(v, spec, analysis);
  }
  function paintNumbers(att, yr) {
    const num = att ? `Roll ${fmt(att.rollDeg)}° · Pitch ${fmt(att.pitchDeg)}° · Yaw ${fmt(yr === null || yr === undefined ? 0 : yr)}°` : 'Roll – · Pitch – · Yaw –';
    if (num !== lastNum) { lastNum = num; numbers.textContent = num; }
  }
  // The fast path: every valid attitude reading goes straight to the viewer. The general redraw (controller.subscribe) runs about 5 times a second, which
  // was the real limit of how quickly the model followed the aircraft.
  function onAtt(a) {
    if (!viewer || root.hidden || destroyedFlag) return;
    if (lastView && lastView.aircraft && accelerometerMissing(lastView.aircraft.sensors)) return; // no accelerometer reported: not live
    const att = { rollDeg: a.rollDeg, pitchDeg: a.pitchDeg, headingDeg: a.headingDeg };
    viewer.liveAttitude(att);
    paintNumbers(att, viewer.relativeYaw());
  }
  return {
    el: root,
    setAnalysis(fn) { analysisFn = fn; },
    update(v) {
      if (destroyedFlag) return;
      lastView = v;
      const visible = !HIDDEN.has(v.caps.state);
      root.hidden = !visible;
      if (!visible) { releaseViewer(); if (unsubAtt) { unsubAtt(); unsubAtt = null; } return; }
      ensureViewer();
      if (!unsubAtt && controller.subscribeAttitude) unsubAtt = controller.subscribeAttitude(onAtt);
      syncPrefs(v); checkReview(v);
      push();
    },
    plan: () => (lastView ? guidedPlan(lastView, safeAnalysis()) : null),
    destroy() { destroyedFlag = true; if (unsubAtt) { unsubAtt(); unsubAtt = null; } releaseViewer(); root.remove(); },
    // test access
    _viewer: () => viewer, _prefs: () => prefs, _focused: () => focused, _spec: () => lastSpec,
  };
}
