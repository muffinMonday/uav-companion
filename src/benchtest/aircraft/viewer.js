// Aircraft preview: the viewer facade. It chooses the 3D renderer (three.js, loaded on demand) or the 2D fallback, keeps the data the renderers
// draw (scene description, attitude), and owns the lifecycle. It never calls the controller and never issues a motor command: a tap on a motor
// is reported through onMotorTap and the workspace decides what the controller's own rules allow.
import { createViewer2d } from './viewer2d.js';
import { createViewer3d } from './viewer3d.js';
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
  const stage = document.createElement('div'); stage.className = 'av-stage'; host.append(stage);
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
    syncScaleAndAlt();
    pushAttitude(true);
  }
  (async () => {
    try {
      const T = await loadThree();
      if (destroyed) return;
      const v = createViewer3d(stage, T, {
        onMotorTap, reducedMotion, palette: () => readPalette(host),
        onContextLost: () => start2d('context-lost'),
      });
      if (destroyed) { v.destroy(); return; }
      impl = v; setMode('3d');
      if (spec) impl.update(spec);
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
      if (impl) impl.update(spec);
      pushAttitude(false);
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
    projectLabel: (i) => (impl && impl.projectLabel ? impl.projectLabel(i) : null),
    hitTest: (x, y) => (impl && impl.hitTest ? impl.hitTest(x, y) : null),
    spinInfo: () => (impl && impl.spinInfo ? impl.spinInfo() : null),
    mode: () => mode,
    stats: () => (impl && impl.stats ? impl.stats() : { frames: 0, rafPending: false, disposed: destroyed }),
    destroy() { destroyed = true; if (impl) { try { impl.destroy(); } catch { /* ignore */ } impl = null; } stage.remove(); setMode('destroyed'); },
  };
}
