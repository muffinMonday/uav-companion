// Aircraft preview: the viewer facade. It chooses the 3D renderer (three.js, loaded on demand) or the 2D fallback, keeps the data the renderers
// draw (scene description, attitude), and owns the lifecycle. It never calls the controller and never issues a motor command: a tap on a motor
// is reported through onMotorTap and the workspace decides what the controller's own rules allow.
import { createViewer2d } from './viewer2d.js';
import { createViewer3d } from './viewer3d.js';
import { createLabelCards } from './label-cards.js';
import { wrap180 } from './attitude.js';
import { CAMERA_DEFAULT, METRIC_CAMERA_DEFAULT } from './camera.js';

const TOKENS = { fg: '--fg', muted: '--muted', ok: '--ok', no: '--no', unk: '--unk', accent: '--accent', surface: '--surface', surface2: '--surface-2', line: '--line' };

// The app's own tokens, resolved to real colours (custom properties are not resolved by getComputedStyle until they are used as a colour).
export function readPalette(host) {
  const probe = document.createElement('span'); probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden;pointer-events:none';
  host.append(probe);
  const out = {};
  for (const [k, v] of Object.entries(TOKENS)) { probe.style.color = `var(${v})`; out[k] = getComputedStyle(probe).color; }
  probe.remove();
  return out;
}

export function createAircraftViewer(host, { onMotorTap = () => {}, loadThree = () => import('./three-subset.js'), reducedMotion = false, onMode = () => {} } = {}) {
  host.replaceChildren();
  // the grid: the stage (3D canvas or 2D drawing) is one cell, the four motor cards own the others (label-cards.js), so a card never overlaps the aircraft
  const layout = document.createElement('div'); layout.className = 'av-layout'; host.append(layout);
  const stage = document.createElement('div'); stage.className = 'av-stage'; layout.append(stage);
  const cards = createLabelCards(layout, { onMotorTap });
  let relayoutQueued = false;
  function relayout() {
    if (destroyed) return;
    const r = host.getBoundingClientRect();
    const m = cards.mode(r.width, r.height, window.innerHeight);
    if (host.dataset.cardLayout !== m.layout) host.dataset.cardLayout = m.layout; // a narrow preview stacks the cards below the stage and is taller
    cards.place(impl && impl.projectLocal ? [0, 1, 2, 3].map((i) => impl.projectLocal(i)) : null);
  }
  const queueRelayout = () => { if (relayoutQueued || destroyed) return; relayoutQueued = true; requestAnimationFrame(() => { relayoutQueued = false; relayout(); }); };
  const hostObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(queueRelayout) : null; if (hostObserver) hostObserver.observe(host);
  let impl = null, destroyed = false, mode = 'loading';
  let spec = null, attitude = null, yawZero = null, lastSent = '';
  let scaleMode = 'schematic', scaleOpts = {}, lastAltM = null;
  let themeKey = document.documentElement.dataset.theme || '';

  const setMode = (m) => { mode = m; host.dataset.mode = m; onMode(m); };
  setMode('loading');

  function syncScaleAndAlt() {
    if (!impl) return;
    if (impl.setScaleMode) impl.setScaleMode(scaleMode, scaleOpts);
    if (lastAltM !== null && impl.setAltitude) impl.setAltitude(lastAltM, { snap: true });
  }
  function start2d(why) {
    if (destroyed) return;
    if (impl) { try { impl.destroy(); } catch { /* ignore */ } }
    impl = createViewer2d(stage, { onMotorTap });
    setMode('2d'); host.dataset.why = why || '';
    if (spec) impl.update(spec);
    relayout();
    syncScaleAndAlt();
    pushAttitude(true);
  }
  (async () => {
    try {
      const T = await loadThree();
      if (destroyed) return;
      const v = createViewer3d(stage, T, {
        onMotorTap, reducedMotion, palette: () => readPalette(host), onCamera: queueRelayout,
        onContextLost: () => start2d('context-lost'),
      });
      if (destroyed) { v.destroy(); return; }
      impl = v; setMode('3d');
      if (spec) impl.update(spec);
      relayout();
      syncScaleAndAlt();
      pushAttitude(true);
    } catch (e) { start2d(e && e.message ? String(e.message).slice(0, 80) : 'webgl-unavailable'); }
  })();

  function pushAttitude(force) {
    if (!impl) return;
    const rel = attitude ? wrap180(attitude.headingDeg - (yawZero ?? attitude.headingDeg)) : null;
    const key = attitude ? [attitude.rollDeg, attitude.pitchDeg, attitude.headingDeg, yawZero].join('|') : 'none';
    if (!force && key === lastSent) return; // the same reading again needs no frame
    lastSent = key;
    if (mode === '3d') impl.setAttitude(attitude, yawZero ?? 0);
    else impl.setAttitude(attitude ? { yawRel: rel } : null);
  }

  return {
    // spec: scene-spec.js output; att: the last valid reading { rollDeg, pitchDeg, headingDeg } or null
    update(nextSpec, att) {
      if (destroyed) return;
      spec = nextSpec; attitude = att || null;
      if (attitude && yawZero === null) yawZero = attitude.headingDeg; // relative yaw: the first reading is "straight ahead"
      const th = document.documentElement.dataset.theme || '';
      if (impl && th !== themeKey) { themeKey = th; if (impl.refreshPalette) impl.refreshPalette(readPalette(host)); }
      cards.update(spec);
      if (impl) impl.update(spec);
      pushAttitude(false);
      queueRelayout();
    },
    // the fast path: a new valid attitude reading, without a scene update
    liveAttitude(att) { if (destroyed || !att) return; attitude = att; if (yawZero === null) yawZero = att.headingDeg; pushAttitude(false); },
    setScaleMode(nextMode, opts = {}) {
      if (destroyed) return;
      scaleMode = nextMode === 'metric' ? 'metric' : 'schematic';
      scaleOpts = { ...opts };
      if (impl && impl.setScaleMode) impl.setScaleMode(scaleMode, scaleOpts);
    },
    setAltitude(altM, opts = {}) {
      if (destroyed) return;
      if (altM !== null && altM !== undefined && Number.isFinite(altM)) lastAltM = altM;
      if (impl && impl.setAltitude) impl.setAltitude(altM, opts);
    },
    altitudeState: () => (impl && impl.altitudeState ? impl.altitudeState() : null),
    zeroYaw() { yawZero = attitude ? attitude.headingDeg : null; pushAttitude(true); },
    resetYaw() { yawZero = null; lastSent = ''; },
    resetCamera() { if (impl && impl.setCamera) impl.setCamera(scaleMode === 'metric' ? { ...METRIC_CAMERA_DEFAULT } : { ...CAMERA_DEFAULT }); },
    getCamera() { return impl && impl.getCamera ? impl.getCamera() : null; },
    setCamera(c) { if (impl && impl.setCamera) impl.setCamera(c); },
    relativeYaw: () => (attitude && yawZero !== null ? wrap180(attitude.headingDeg - yawZero) : null),
    projectMotor: (i) => (impl && impl.projectMotor ? impl.projectMotor(i) : null),
    // the motor card's centre in client pixels (the card is an HTML button that selects the motor), null while the cards are hidden
    projectLabel: (i) => cards.centre(i),
    motorAnchors: () => [0, 1, 2, 3].map((i) => (impl && impl.projectLocal ? impl.projectLocal(i) : null)),
    cardRects: () => [0, 1, 2, 3].map((i) => cards.centre(i)),
    cardsLayout: () => ({ layout: layout.dataset.layout || null, size: layout.dataset.size || null, slots: cards.cards().map((c) => c.dataset.slot || null) }),
    hitTest: (x, y) => (impl && impl.hitTest ? impl.hitTest(x, y) : null),
    spinInfo: () => (impl && impl.spinInfo ? impl.spinInfo() : null),
    mode: () => mode,
    stats: () => (impl && impl.stats ? impl.stats() : { frames: 0, rafPending: false, disposed: destroyed }),
    destroy() { destroyed = true; if (hostObserver) hostObserver.disconnect(); cards.destroy(); if (impl) { try { impl.destroy(); } catch { /* ignore */ } impl = null; } stage.remove(); setMode('destroyed'); },
  };
}
