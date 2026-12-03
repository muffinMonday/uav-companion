// Aircraft diagnostics: the page behind /motor-diagnostics/. It opens on the hub (four cards and one USB status). The Motors & ESCs card opens the
// Motor Bench workspace, which reuses the bench controller, state machine and analysis modules UNCHANGED; only the presentation differs from the developer lab
// (tools/motor-bench-lab/). The USB connection has one owner at a time (src/diagnostics/coordinator.js): entering the Motor Bench closes the hub's read-only
// session and reopens the port through the Bench's own connect path; leaving it needs the Bench's own disconnect. The page exists in the build only when
// VITE_BENCH_PHASE3=1, which is also the kill switch for the dashboard entry. No synthetic or fault-injection control is offered here; a simulated flight
// controller is available only to tests and local development (never in a production build).
import '../src/styles.css'; // the main app's own stylesheet: tokens, buttons, badges, cards, alerts, form controls
import '../src/preflight/ui-parts.css'; // arrangement of the shared parts only (same tokens)
import '../src/benchtest/aircraft/aircraft.css'; // the aircraft information panel, the aircraft preview and the guided motor steps (same tokens)
import '../src/diagnostics/hub.css'; // the hub's arrangement (same tokens)
import '../src/diagnostics/sensors.css'; // Flight Sensors guided workspace arrangement (same tokens)
import '../src/diagnostics/receiver.css'; // Receiver Diagnostics workspace arrangement (same tokens)
import { applyTheme } from '../src/theme.js';
import { benchEnabled, fourwayEnabledFor } from '../src/benchtest/flag.js';
import { installLifecycle } from '../src/benchtest/lifecycle.js';
import { createCoordinator } from '../src/diagnostics/coordinator.js';
import { mountHub } from '../src/diagnostics/hub-ui.js';
import { mountFlightSensors } from '../src/diagnostics/sensors-ui.js';
import { mountReceiverDiagnostics } from '../src/diagnostics/receiver-ui.js';
import { loadPrefs, savePrefs } from '../src/aircraft-viz-prefs.js';
import { button, el } from '../src/preflight/ui-parts.js';

applyTheme(); // the app's light/dark choice (the same preference the main app writes)
const root = document.getElementById('bench'); // the Motor Bench workspace
const hubRoot = document.getElementById('hub');
const status = document.getElementById('bench-status');

if (!benchEnabled()) {
  const p = document.createElement('p');
  p.className = 'dg-disabled'; p.dataset.disabled = 'true';
  p.textContent = 'Motor diagnostics is not available in this build.';
  hubRoot.append(p);
} else {
  const [{ createBenchController }, { mountBench }, { WebSerialTransport, hasWebSerial }, { createAircraftViewer }, { buildSceneSpec }, { resolveSpin }] = await Promise.all([
    import('../src/benchtest/controller.js'), import('../src/benchtest/bench-ui.js'), import('../src/preflight/transport.js'),
    import('../src/benchtest/aircraft/viewer.js'), import('../src/benchtest/aircraft/scene-spec.js'), import('../src/benchtest/aircraft/model.js'),
  ]);
  const controller = createBenchController();
  const coordinator = createCoordinator();
  const say = (t) => { status.textContent = t || ''; };
  let notice = '';

  // ---- the five views: hub, Flight Sensors, Receiver, Motor Bench, saved results. Exactly one is visible.
  const sensorsRoot = el('main', ''); sensorsRoot.id = 'hub-sensors'; sensorsRoot.setAttribute('aria-label', 'Flight Sensors'); sensorsRoot.hidden = true;
  const receiverRoot = el('main', ''); receiverRoot.id = 'hub-receiver'; receiverRoot.setAttribute('aria-label', 'Receiver Diagnostics'); receiverRoot.hidden = true;
  const histRoot = el('main', ''); histRoot.id = 'hub-history'; histRoot.setAttribute('aria-label', 'Saved results'); histRoot.hidden = true;
  const bar = el('nav', 'hub-bar'); bar.id = 'hub-bar'; bar.setAttribute('aria-label', 'Diagnostics navigation'); bar.hidden = true;
  const returnBtn = button('Diagnostics hub', () => leaveCurrent(), { id: 'hub-return' });
  const returnNote = el('p', 'hint'); returnNote.id = 'hub-return-note';
  bar.append(returnBtn, returnNote);
  root.before(bar); root.before(sensorsRoot); root.before(receiverRoot); root.after(histRoot);
  let view = 'hub', historyDestroy = null;

  function paintBar() {
    if (view === 'motors') {
      const ok = coordinator.view().canReturnFromMotorBench;
      returnBtn.disabled = !ok;
      returnNote.textContent = ok ? '' : 'To return to the hub, disconnect USB in the Motor Bench first. It cannot be skipped while anything may be powered.';
    } else { returnBtn.disabled = false; returnNote.textContent = ''; }
  }
  function show(next) {
    const switching = view !== next;
    if (view === 'sensors' && next !== 'sensors') sensorsUi.leave();
    if (view === 'receiver' && next !== 'receiver') receiverUi.leave();
    if (switching && coordinator.cancelIdentityRetry) coordinator.cancelIdentityRetry();
    view = next;
    hubRoot.hidden = next !== 'hub';
    sensorsRoot.hidden = next !== 'sensors';
    receiverRoot.hidden = next !== 'receiver';
    root.hidden = next !== 'motors';
    histRoot.hidden = next !== 'history';
    bar.hidden = next === 'hub';
    if (next !== 'history' && historyDestroy) { historyDestroy(); historyDestroy = null; histRoot.replaceChildren(); }
    const label = next === 'hub' ? 'Aircraft diagnostics' : next === 'sensors' ? 'Flight Sensors' : next === 'receiver' ? 'Receiver Diagnostics' : next === 'motors' ? 'Motors & ESCs' : 'Saved results';
    document.title = label + ' — UAV Companion';
    paintBar();
  }

  // ---- connecting from the hub (a user gesture: the port is requested inside the click)
  const connectReal = async () => {
    say('');
    try { const t = await WebSerialTransport.request(navigator); const r = await coordinator.connect(t); if (!r.ok) say(r.reason || ''); } catch (e) { say('Could not connect: ' + (e && e.message ? e.message : e)); }
  };
  const reconnectHub = async () => { say(''); const r = await coordinator.reconnect(); if (!r.ok) say(r.reason || ''); };
  // Tests and local development only: ?synthetic=1 on a non-production build starts the simulated flight controller.
  let makeMock = null;
  if (!import.meta.env.PROD && new URLSearchParams(location.search).get('synthetic') === '1') {
    const { benchFcTransport } = await import('../src/benchtest/mock-bench-fc.js');
    makeMock = async () => {
      const t = benchFcTransport();
      window.__synthFc = t.fc; // tests and local development only (this branch does not exist in a production build)
      if (fourwayEnabledFor('mock')) { const { attachFourWay } = await import('../src/fourway/mock-fourway-fc.js'); attachFourWay(t, { escCount: 4, channels: [{ kind: 'bluejay' }, { kind: 'bluejay' }, { kind: 'bluejay' }, { kind: 'bluejay' }], exit: 'ok', afterExit: { motorsDisabled: false } }); }
      return t;
    };
  }
  // The Motor Bench's own Connect step (it requests the port in its click, exactly as before).
  const connectBenchReal = async () => {
    say('');
    try { const t = await WebSerialTransport.request(navigator); await controller.connect(t); } catch (e) { say('Could not connect: ' + (e && e.message ? e.message : e)); }
  };
  const connectBenchMock = makeMock ? async () => { say(''); await controller.connect(await makeMock()); } : undefined;
  const hubMock = makeMock ? async () => { say(''); const r = await coordinator.connect(await makeMock()); if (!r.ok) say(r.reason || ''); } : undefined;

  // ---- Flight Sensors (Phase 2): uses the shared read-only coordinator + injected 3D/2D viewer (zero Motor Bench coupling in src/diagnostics/)
  const reducedMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
  const sensorSceneSpec = () => {
    const spec = buildSceneSpec({ motors: [], spin: resolveSpin({ mixerMode: 3, yawMotorsReversed: false }) });
    spec.hideLabels = true;
    return spec;
  };
  const createSensorViewer = (host, vOpts = {}) => {
    const v = createAircraftViewer(host, { reducedMotion: vOpts.reducedMotion ?? reducedMotion(), onMode: vOpts.onMode });
    v.update(sensorSceneSpec(), null);
    return v;
  };
  const fastDurations = !import.meta.env.PROD && new URLSearchParams(location.search).get('fast') === '1'
    ? { accelerometer: 0.4, gyroscope: 0.4, altitude: 0.4, gps: 0.4 }
    : undefined;
  const sensorsUi = mountFlightSensors(sensorsRoot, {
    coordinator,
    realAvailable: hasWebSerial(),
    onConnectReal: connectReal,
    onConnectMock: hubMock,
    onReconnect: reconnectHub,
    createViewer: createSensorViewer,
    loadPrefs: (id) => loadPrefs(id),
    savePrefs: (id, p) => savePrefs(id, p),
    reducedMotion,
    durations: fastDurations,
  });

  // ---- Receiver Diagnostics (Phase 3): read-only automatic configuration inspection + optional guided live input test
  const receiverUi = mountReceiverDiagnostics(receiverRoot, {
    coordinator,
    realAvailable: hasWebSerial(),
    onConnectReal: connectReal,
    onConnectMock: hubMock,
    onReconnect: reconnectHub,
  });

  const ui = mountBench(root, { controller, onConnectReal: connectBenchReal, onConnectMock: connectBenchMock, realAvailable: hasWebSerial(), user: true, backHref: '../', notice: () => notice });
  if (connectBenchMock) { window.__benchUi = ui; window.__benchController = controller; window.__diagCoordinator = coordinator; window.__sensorsUi = sensorsUi; window.__receiverUi = receiverUi; } // tests and local development only
  installLifecycle(controller, { guardHistory: true, onBlockedNavigation: () => { notice = 'Going back is blocked while anything may be powered. Use Stop & zero, confirm the motors are still, then disconnect the battery.'; ui.render(); } });

  // ---- Motors & ESCs: close the hub's session, await the release, reopen through the Bench's own controller
  async function openMotors() {
    say('');
    const r = await coordinator.beginMotorBench();
    if (!r.ok) { say(r.reason || 'The Motor Bench could not be opened.'); return false; }
    coordinator.motorOwnerChanged(controller.machine.state);
    show('motors');
    if (r.transport) await controller.connect(r.transport);
    return true;
  }
  async function openSensors() {
    say('');
    show('sensors');
    await sensorsUi.enter();
  }
  async function openReceiver() {
    say('');
    show('receiver');
    await receiverUi.enter();
  }
  function leaveCurrent() {
    if (view === 'history' || view === 'sensors' || view === 'receiver') { say(''); show('hub'); return; }
    const r = coordinator.returnFromMotorBench();
    if (!r.ok) { say(r.reason); paintBar(); return; }
    say(''); show('hub');
  }
  controller.subscribe(() => { coordinator.motorOwnerChanged(controller.machine.state); });
  coordinator.subscribe(() => { if (view === 'motors') paintBar(); });

  // ---- saved results: read-only, no USB, no controller; available without a flight controller
  async function openHistory() {
    const { drawHistory } = await import('../src/benchtest/history-ui.js');
    histRoot.replaceChildren();
    const wrap = el('div', 'dg-app'); wrap.id = 'hub-history-view';
    const sec = drawHistory(wrap, {});
    historyDestroy = sec._destroy || null;
    histRoot.append(wrap);
    show('history');
  }

  mountHub(hubRoot, { coordinator, backHref: '../', realAvailable: hasWebSerial(), onConnectReal: connectReal, onConnectMock: hubMock, onReconnect: reconnectHub, onOpenSensors: openSensors, onOpenReceiver: openReceiver, onOpenMotors: openMotors, onOpenHistory: openHistory });

  // A hidden page ends any read-only lease and is never resumed silently (the Motor Bench has its own handling in installLifecycle).
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { coordinator.interrupt('hidden'); sensorsUi.interrupt('hidden'); receiverUi.interrupt('hidden'); } });
  window.addEventListener('pagehide', () => { coordinator.interrupt('pagehide'); sensorsUi.interrupt('pagehide'); receiverUi.interrupt('pagehide'); });

  // ---- entry: a recovery state is never reachable through the hub, so an unclean-exit marker opens the Motor Bench at once. The #history link of the
  // dashboard card and ?view=motors (bookmarks, tests) open the Motor Bench directly, as before the hub existed.
  const viewParam = new URLSearchParams(location.search).get('view');
  const wantsMotors = controller.machine.state !== 'DISCONNECTED' || location.hash === '#history' || viewParam === 'motors';
  if (wantsMotors) {
    await openMotors();
    if (location.hash === '#history') setTimeout(() => { ui.openHistory(); }, 0); // the dashboard card's "View history" link opens the read-only history view
  } else if (viewParam === 'sensors') {
    await openSensors();
  } else if (viewParam === 'receiver') {
    await openReceiver();
  } else show('hub');
}
