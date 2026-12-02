// The aircraft preview card of the motor diagnostics workspace: the 3D (or 2D) aircraft, its attitude status, the legend and the controls that
// make the drawing match the person's build. It reads controller.view() and the local preferences store; it calls nothing on the controller
// except through the callbacks it is given (onMotorRequest), so the controller's own rules decide what a tap may do. It never issues a motor
// command, never writes a flight-controller setting, and its preferences never influence a readiness or safety decision.
import { el, icon, button } from '../../preflight/ui-parts.js';
import { STATE } from '../state-machine.js';
import { EXPECTED_POSITIONS } from '../constants.js';
import { createAircraftViewer } from './viewer.js';
import { buildSceneSpec } from './scene-spec.js';
import { guidedPlan, STATUS_WORDS } from './guided.js';
import { ARROW_WORDS, compareAlignment, configSignature, describeFc, normalizeFc, normalizeMounts, resolveSpin, seenFromShaft } from './model.js';
import { describeAttitude, headingKind } from './attitude.js';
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
  head.append(attBadge);
  const review = el('div', 'dg-viz-review'); review.id = 'bt-viz-review'; review.hidden = true; review.setAttribute('role', 'status');
  const stageHost = el('div', 'av-host'); stageHost.id = 'bt-viz-stage';
  const attNote = el('p', 'hint dg-viz-attnote'); attNote.id = 'bt-viz-attnote'; attNote.setAttribute('role', 'status');
  const numbers = el('p', 'dg-viz-numbers'); numbers.id = 'bt-viz-numbers';
  const actions = el('div', 'dg-viz-actions');
  const bReset = button('Reset view', () => viewer && viewer.resetCamera(), { id: 'btn-viz-reset', small: true });
  const bZero = button('Zero yaw', () => viewer && viewer.zeroYaw(), { id: 'btn-viz-zero-yaw', small: true });
  actions.append(bReset, bZero);
  const legend = el('ul', 'dg-viz-legend'); legend.id = 'bt-viz-legend'; legend.setAttribute('aria-label', 'Motors, front at the top of the model');
  const legendItems = [0, 1, 2, 3].map((m) => { const li = el('li', 'dg-viz-leg'); li.dataset.motor = String(m); legend.append(li); return li; });
  const spinLine = el('p', 'hint dg-viz-spin'); spinLine.id = 'bt-viz-spin';

  // ---- setup: make the drawing match the build (drawing choices only)
  const setup = el('details', 'dg-viz-setup'); setup.id = 'bt-viz-setup';
  setup.append(el('summary', '', 'Match the drawing to your build'));
  const guide = el('p', 'hint'); guide.id = 'bt-viz-guide';
  setup.append(guide);
  setup.append(el('p', 'hint', 'These choices only change the drawing. They are kept on this device for this aircraft, are never sent anywhere, never change a flight-controller setting and never unlock or skip any safety check.'));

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
  const storeNote = el('p', 'hint'); storeNote.id = 'bt-viz-store';
  setup.append(storeNote);
  yawSel.addEventListener('change', () => { prefs.fc = { ...normalizeFc(prefs.fc), yaw: Number(yawSel.value) }; persist(); push(); });
  rUp.input.addEventListener('change', () => { if (rUp.input.checked) { prefs.fc = { ...normalizeFc(prefs.fc), upsideDown: false }; persist(); push(); } });
  rDown.input.addEventListener('change', () => { if (rDown.input.checked) { prefs.fc = { ...normalizeFc(prefs.fc), upsideDown: true }; persist(); push(); } });
  spinSel.addEventListener('change', () => { prefs.spin = spinSel.value === '' ? null : spinSel.value; persist(); push(); });

  root.append(head, review, stageHost, attNote, numbers, actions, legend, spinLine, setup);

  // ---- state
  let viewer = null, prefs = defaultPrefs(), loadedKey = '', lastView = null, destroyedFlag = false;
  let fingerprint = null, savedSig = null, reviewShown = false, reviewKey = '', storeStatus = 'unsaved';
  let lastLegend = '', lastBadge = '', lastNum = '', lastGuide = '', lastSpin = '', lastCompare = '';

  function radio(name, id, text) {
    const row = el('label', 'dg-viz-radio'); const input = el('input'); input.type = 'radio'; input.name = name; input.id = id;
    row.append(input, document.createTextNode(' ' + text));
    return { row, input };
  }
  function refreshForm() {
    const f = normalizeFc(prefs.fc);
    rUp.input.checked = !f.upsideDown; rDown.input.checked = f.upsideDown; yawSel.value = String(f.yaw);
    const mt = normalizeMounts(prefs.mounts);
    mountRadios.forEach((r, m) => { r.up.checked = mt[m] === 'up'; r.down.checked = mt[m] === 'down'; });
    spinSel.value = prefs.spin || '';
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
    const t = { saved: 'Saved on this device for this aircraft only.', 'no-id': 'Not saved: no aircraft identifier could be derived, so these choices last for this session only.', unavailable: 'Not saved: browser storage is unavailable. These choices last for this session only.', failed: 'Could not save these choices. They last for this session only.', unsaved: 'Changes are saved on this device for this aircraft only.', corrupt: 'Earlier saved choices could not be read and were ignored. New choices will replace them.' }[storeStatus];
    storeNote.textContent = t; storeNote.dataset.store = storeStatus;
  }

  function syncPrefs(v) {
    const a = v.aircraft || {};
    const fp = a.identityCurrent ? (v.identity && v.identity.fcFingerprint) || null : null;
    const key = `${a.epoch}|${a.identityCurrent ? 1 : 0}|${fp}`;
    if (key === loadedKey) return;
    const newEpoch = !loadedKey.startsWith(`${a.epoch}|`);
    loadedKey = key; fingerprint = fp;
    if (newEpoch && viewer) viewer.resetYaw();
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
        button('Review below', () => { setup.open = true; setup.scrollIntoView({ block: 'nearest' }); }, { id: 'btn-viz-review-open', small: true }));
      review.append(row);
    }
  }

  function ensureViewer() {
    if (viewer || destroyedFlag) return;
    viewer = createAircraftViewer(stageHost, { onMotorTap: (m) => onMotorRequest(m), reducedMotion: reducedMotion(), onMode: (m) => { root.dataset.mode = m; } });
  }
  function releaseViewer() { if (viewer) { viewer.destroy(); viewer = null; } }

  function push() {
    const v = lastView; if (!v) return;
    const a = v.aircraft || {};
    const plan = guidedPlan(v, safeAnalysis());
    const cfg = a.config && (a.config.status === 'done' || a.config.status === 'partial') ? a.config : null;
    const spin = resolveSpin(cfg, prefs.spin);
    const tel = v.telemetry && Array.isArray(v.telemetry.motors) ? { rpm: v.telemetry.motors.map((x) => x.rpm), fresh: v.telemetryAgeMs !== null && v.telemetryAgeMs <= 500 } : null;
    const spec = buildSceneSpec({ motors: plan.motors, mounts: prefs.mounts, spin, fc: prefs.fc, telemetry: tel });
    const connected = !!v.caps.transportAvailable && v.caps.state !== STATE.DISCONNECTED;
    const st = describeAttitude({ attitude: a.attitude, ageMs: a.attitude ? a.attitude.ageMs : null, connected, poll: a.attitudePoll });
    const att = a.attitude ? { rollDeg: a.attitude.rollDeg, pitchDeg: a.attitude.pitchDeg, headingDeg: a.attitude.headingDeg } : null;
    if (viewer) viewer.update(spec, att);
    paint(v, spec, spin, st, att, a, plan);
  }
  let analysisFn = () => null;
  const safeAnalysis = () => { try { return analysisFn(); } catch { return null; } };

  function paint(v, spec, spin, st, att, a, plan) {
    root.dataset.attitude = st.status;
    const badgeText = { live: 'Attitude: live', stale: 'Attitude: stale', lost: 'Attitude: frozen', paused: 'Attitude: paused', unsupported: 'Attitude: unavailable', unavailable: 'Attitude: unavailable', waiting: 'Attitude: waiting' }[st.status];
    if (badgeText !== lastBadge) { lastBadge = badgeText; attBadge.className = `badge dg-viz-att ${st.live ? 'ok' : st.status === 'lost' ? 'no' : ''}`.trim(); attBadge.replaceChildren(icon(st.live ? 'check' : 'clock'), document.createTextNode(badgeText)); }
    const note = st.label + (a.attitudePoll && a.attitudePoll.state === 'paused' && a.attitudePoll.reason ? ' ' + a.attitudePoll.reason : '');
    if (attNote.textContent !== note) attNote.textContent = note;
    const hk = headingKind(a.sensors);
    const yr = viewer ? viewer.relativeYaw() : null;
    const num = att ? `Roll ${fmt(att.rollDeg)}\u00b0 \u00b7 Pitch ${fmt(att.pitchDeg)}\u00b0 \u00b7 Yaw ${fmt(yr === null ? 0 : yr)}\u00b0` : 'Roll \u2013 \u00b7 Pitch \u2013 \u00b7 Yaw \u2013';
    if (num !== lastNum) { lastNum = num; numbers.textContent = num; }
    const legendText = spec.motors.map((m) => `${m.number}|${m.status}|${m.completed}|${m.direction}|${m.mount}|${m.rpm}`).join(';');
    if (legendText !== lastLegend) {
      lastLegend = legendText;
      spec.motors.forEach((m, i) => {
        const li = legendItems[i]; li.dataset.status = m.status; li.replaceChildren();
        const g = m.glyph ? m.glyph + ' ' : '';
        li.append(el('b', '', `Motor ${m.number}`), document.createTextNode(` (${m.position}): ${g}${m.statusWord || 'Not tested'}${m.completed && m.status !== 'completed' ? ' · done' : ''} · ${m.direction ? m.direction + ' from above' : 'direction unknown'}${m.mount === 'down' ? ' · faces down' : ''}${m.rpm !== null ? ' · ' + m.rpm + ' RPM' : ''}`));
      });
    }
    const spinText = spin.source === 'unknown' ? `Rotation direction: Unknown. ${spin.note}` : `${spin.label}: ${spin.directions.map((d, i) => `M${i + 1} ${d}`).join(', ')} (seen from above${spin.reversed ? ', motor direction reversed' : ''}). ${spin.note}`;
    if (spinText !== lastSpin) { lastSpin = spinText; spinLine.textContent = spinText; spinSource.textContent = spinText + ' RPM telemetry alone does not show which way a motor turns.'; spinBox.dataset.source = spin.source; }
    spinLabel.hidden = spin.source === 'configured';
    const cmp = compareAlignment(prefs.fc, a.config ? a.config.boardAlignment : null);
    const cmpText = `${describeFc(prefs.fc)}. ${cmp.text} Heading: ${hk.label}. Yaw is drawn relative to the first reading.`;
    if (cmpText !== lastCompare) { lastCompare = cmpText; fcCompare.textContent = cmpText; fcCompare.dataset.kind = cmp.kind; }
    const powered = v.caps.batteryState === 'declared-connected' || v.caps.batteryState === 'unknown';
    const g = powered ? 'The aircraft must stay secured on the bench during powered tests. Do not tilt or move it now.' : 'While the battery is still disconnected (USB power only), tilt the aircraft by hand and watch the drawing: nose down should tip the model’s nose down, and a tilt to the right should lower its right side. Do this before connecting the battery.';
    if (g !== lastGuide) { lastGuide = g; guide.textContent = g; }
    bZero.hidden = !att;
  }
  return {
    el: root,
    setAnalysis(fn) { analysisFn = fn; },
    update(v) {
      if (destroyedFlag) return;
      lastView = v;
      const visible = !HIDDEN.has(v.caps.state);
      root.hidden = !visible;
      if (!visible) { releaseViewer(); return; }
      ensureViewer();
      syncPrefs(v); checkReview(v);
      push();
    },
    plan: () => (lastView ? guidedPlan(lastView, safeAnalysis()) : null),
    destroy() { destroyedFlag = true; releaseViewer(); root.remove(); },
    // test access
    _viewer: () => viewer, _prefs: () => prefs,
  };
}
