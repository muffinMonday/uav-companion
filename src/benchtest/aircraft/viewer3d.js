// Aircraft preview, 3D renderer (three.js, procedural geometry only: no model file is downloaded). It draws the scene description from
// scene-spec.js and the attitude it is given, and it never issues a motor command: a tap only calls onMotorTap.
// Rendering is on demand: a frame is requested only when something changed (data, camera, size) or while an animation that needs frames is
// running (attitude easing toward a new reading; a spinning marker on a running motor). Idle means no requestAnimationFrame at all.
// Frame of the scene: x to the aircraft's right, y up, the aircraft's front toward -z. The camera orbits the origin and never follows the attitude.
import { CAMERA_DEFAULT, CAMERA_LIMITS, METRIC_CAMERA_DEFAULT, METRIC_CAMERA_LIMITS, clampCamera, keyAction, orbit, pinchFactor, position, wheelFactor, zoom } from './camera.js';
import { quaternionFor, smoothQuat } from './attitude.js';
import { arcPoints, arcSignOf, spinDelta, turnOf } from './model.js';
import { DECOR, FC_PART, FRAME_PARTS, MATERIALS, MOTOR_HARDWARE, PROP } from './quad-geometry.js';
import { TAG, tagPlacement, tagText } from './labels.js';
import { getPerfProbe } from './perf.js';
import { aircraftScaleForDiagonal, altitudeConverged, formatMetres, resolveDiagonalMm, rulerStepForDistance, rulerTicks, stepAltitudeFollower, worldOffsetY } from './altitude-scale.js';

const FALLBACK = { fg: '#1b1f24', muted: '#6b7280', ok: '#1a7f37', no: '#b42318', unk: '#9a6700', accent: '#2563eb', surface: '#ffffff', surface2: '#eef1f5', line: '#c8ced6' };
const RING_COLOR = { idle: 'line', recommended: 'accent', selected: 'accent', running: 'accent', verifying: 'unk', completed: 'ok', incomplete: 'unk', attention: 'no' };

export function createViewer3d(host, T, { onMotorTap = () => {}, onContextLost = () => {}, reducedMotion = false, palette = () => FALLBACK, label = '' } = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'av-canvas'; canvas.tabIndex = 0; canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', label || '3D aircraft preview. Drag to orbit, scroll or pinch to zoom, Home resets the view. The motor list gives the same information in words.');
  host.replaceChildren(canvas);
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' }); // throws when WebGL is unavailable
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(38, 1, 0.1, 80);
  scene.add(new T.HemisphereLight(0xffffff, 0x8892a0, 1.15), new T.DirectionalLight(0xffffff, 1.3));
  scene.children[1].position.set(3, 6, 4);

  let pal = null; let disposed = false; let raf = 0; let lastTs = 0; let frames = 0;
  let scaleMode = 'schematic';
  let diagInfo = resolveDiagonalMm(null);
  let targetAltM = 0, displayAltM = 0, snapNextAlt = true;
  let cam = { ...CAMERA_DEFAULT };
  let targetQ = null, displayQ = null, snapNextAtt = false, spec = null, specSig = '';
  const perf = getPerfProbe(); // null unless ?perf=1 / the localStorage flag: then frame pacing is recorded (milliseconds only)
  const color = (k) => { try { return new T.Color(pal[k]); } catch { return new T.Color(FALLBACK[k]); } };
  const aircraft = new T.Group(); aircraft.rotation.order = 'YXZ';
  const frameGroup = new T.Group(); frameGroup.userData.skipHit = true; // the static airframe: built once
  const world = new T.Group();
  const schematicWorld = new T.Group();
  const metricWorld = new T.Group(); metricWorld.visible = false;
  world.add(schematicWorld, metricWorld);
  scene.add(world, aircraft);
  const motorNodes = [null, null, null, null];
  const labels = [null, null, null, null]; // per motor: { sprite, tex, draw(m), sig }: the compact M-tag is redrawn in place when its text changes
  const spinNodes = [null, null, null, null]; // per motor: { group, direction, rpm, rotating, lastDelta }
  let fcGroup = null, fcSig = '';
  let rulerMast = null;
  const rulerSlots = []; // reusable tick + label sprites for unclamped vertical metre ruler
  let lastRulerSig = '';
  const activeCamLimits = () => (scaleMode === 'metric' ? METRIC_CAMERA_LIMITS : CAMERA_LIMITS);
  const activeCamDefault = () => (scaleMode === 'metric' ? METRIC_CAMERA_DEFAULT : CAMERA_DEFAULT);

  // ---- helpers
  const lam = (c) => new T.MeshLambertMaterial({ color: c });
  const basic = (c) => new T.MeshBasicMaterial({ color: c });
  function disposeTree(o) {
    o.traverse((n) => {
      if (n.geometry) n.geometry.dispose();
      const ms = n.material ? [].concat(n.material) : [];
      for (const m of ms) { if (m.map) m.map.dispose(); m.dispose(); }
    });
  }
  function textTexture(draw, w, h) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const tex = new T.CanvasTexture(c); tex.colorSpace = T.SRGBColorSpace; return tex;
  }
  const css = (k) => pal[k] || FALLBACK[k];

  // ---- static parts: ground grid, reference marker, metric world + vertical ruler, fuselage, FC board
  function buildMetricWorld() {
    // World-space ground/zero-reference grid (1 world unit = 1 metre, fixed at world y = 0)
    const mGrid = new T.GridHelper(10, 20, color('accent'), color('line'));
    mGrid.position.y = 0; mGrid.material.transparent = true; mGrid.material.opacity = 0.55;
    // Distinct zero-reference plane outline (1 m x 1 m square around origin)
    const zeroRing = new T.Mesh(new T.TorusGeometry(0.55, 0.008, 6, 48), basic(color('accent')));
    zeroRing.rotation.x = Math.PI / 2; zeroRing.position.y = 0.002;
    const zeroRefCone = new T.Mesh(new T.ConeGeometry(0.05, 0.14, 3), basic(color('muted')));
    zeroRefCone.rotation.x = -Math.PI / 2; zeroRefCone.position.set(0, 0.005, -1.6);
    metricWorld.add(mGrid, zeroRing, zeroRefCone);

    // Vertical metre ruler mast + reusable tick sprites (re-centred around displayAltM so range is unclamped)
    rulerMast = new T.Mesh(new T.BoxGeometry(0.012, 40, 0.012), basic(color('muted')));
    rulerMast.position.set(-0.55, 0, 0);
    metricWorld.add(rulerMast);
    for (let i = 0; i < 17; i++) {
      const bar = new T.Mesh(new T.BoxGeometry(0.09, 0.01, 0.01), basic(color('muted')));
      bar.position.set(-0.51, 0, 0);
      const c = document.createElement('canvas'); c.width = 160; c.height = 48;
      const tex = new T.CanvasTexture(c); tex.colorSpace = T.SRGBColorSpace;
      const sp = new T.Sprite(new T.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
      sp.scale.set(0.36, 0.11, 1); sp.renderOrder = 8;
      sp.position.set(-0.78, 0, 0);
      metricWorld.add(bar, sp);
      rulerSlots.push({ bar, sprite: sp, canvas: c, tex, lastText: '' });
    }
  }
  function updateRuler() {
    if (scaleMode !== 'metric' || !rulerMast) return;
    const step = rulerStepForDistance(cam.distance);
    const ticks = rulerTicks(displayAltM, step, 8);
    const mastH = Math.max(20, step * 24);
    const sig = `${step}|${ticks[0]}|${css('fg')}|${css('accent')}`;
    rulerMast.position.y = displayAltM;
    rulerMast.scale.y = mastH / 40;
    const lblScale = Math.max(0.24, Math.min(2.2, cam.distance * 0.2));
    const offsetX = Math.max(0.45, Math.min(2.4, cam.distance * 0.34));
    rulerMast.position.x = -offsetX;
    for (let i = 0; i < rulerSlots.length; i++) {
      const slot = rulerSlots[i];
      const val = ticks[i];
      const isZero = Math.abs(val) < 0.0005;
      slot.bar.position.set(-offsetX + 0.045, val, 0);
      slot.sprite.position.set(-offsetX - lblScale * 0.65, val, 0);
      slot.sprite.scale.set(lblScale, lblScale * 0.3, 1);
      if (sig !== lastRulerSig) {
        const text = isZero ? '0 m (ref)' : formatMetres(val, step);
        if (slot.lastText !== text || sig !== lastRulerSig) {
          slot.lastText = text;
          const g = slot.canvas.getContext('2d');
          g.clearRect(0, 0, 160, 48);
          g.fillStyle = isZero ? css('accent') : css('surface');
          g.strokeStyle = isZero ? css('accent') : css('line');
          g.lineWidth = 3;
          g.fillRect(3, 4, 154, 40); g.strokeRect(3, 4, 154, 40);
          g.fillStyle = isZero ? css('surface') : css('fg');
          g.font = 'bold 24px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
          g.fillText(text, 80, 25, 144);
          slot.tex.needsUpdate = true;
        }
      }
    }
    lastRulerSig = sig;
  }
  // ---- shared registries: every geometry and material is created once and reused (frame, motors, props, rings, arrows). A motor's status change
  // re-places meshes that point at these; nothing is created or disposed per attitude or telemetry tick, and destroy() disposes the registries.
  const geoCache = new Map(); const matCache = new Map();
  const cached = (k, make) => { if (!geoCache.has(k)) geoCache.set(k, make()); return geoCache.get(k); };
  const geo = (kind, args, key) => cached(key || kind + args.join(','), () => (kind === 'box' ? new T.BoxGeometry(...args) : kind === 'cyl' ? new T.CylinderGeometry(...args) : new T.ConeGeometry(args[0], args[1], args[2])));
  const partColor = (key) => { const d = MATERIALS[key]; return d && d.hex !== undefined ? new T.Color(d.hex) : color(d ? d.token : key); };
  const lamKey = (key) => { const k = 'l:' + key; if (!matCache.has(k)) matCache.set(k, { m: lam(partColor(key)), key }); return matCache.get(k).m; };
  const basicKey = (token) => { const k = 'b:' + token; if (!matCache.has(k)) matCache.set(k, { m: basic(color(token)), key: token }); return matCache.get(k).m; };
  function recolor() { for (const { m, key } of matCache.values()) m.color.copy(partColor(key)); } // a theme change recolours in place
  function addPart(parent, p) {
    const mesh = new T.Mesh(geo(p.kind, p.args), lamKey(p.mat));
    mesh.position.set(...p.pos); mesh.rotation.set(...p.rot); mesh.userData.part = p.id; parent.add(mesh); return mesh;
  }

  function buildStatic() {
    const grid = new T.GridHelper(12, 12, color('line'), color('line'));
    grid.position.y = -1.35; grid.material.transparent = true; grid.material.opacity = 0.5;
    const refMat = basic(color('muted'));
    const ref = new T.Mesh(new T.ConeGeometry(0.22, 0.5, 3), refMat); ref.rotation.x = -Math.PI / 2; ref.position.set(0, -1.35, -6.4); // the fixed "straight ahead" mark on the ground
    schematicWorld.add(grid, ref);
    buildMetricWorld();

    const top = textTexture((g, w, h) => { g.fillStyle = css('surface2'); g.fillRect(0, 0, w, h); g.fillStyle = css('accent'); g.beginPath(); g.moveTo(w / 2, h * 0.12); g.lineTo(w * 0.8, h * 0.5); g.lineTo(w * 0.58, h * 0.5); g.lineTo(w * 0.58, h * 0.78); g.lineTo(w * 0.42, h * 0.78); g.lineTo(w * 0.42, h * 0.5); g.lineTo(w * 0.2, h * 0.5); g.closePath(); g.fill(); g.fillStyle = css('fg'); g.font = 'bold 30px sans-serif'; g.textAlign = 'center'; g.fillText('TOP', w / 2, h * 0.94); }, 192, 192);
    const bottom = textTexture((g, w, h) => { g.fillStyle = css('fg'); g.fillRect(0, 0, w, h); g.fillStyle = css('surface'); g.font = 'bold 26px sans-serif'; g.textAlign = 'center'; g.fillText('BOTTOM', w / 2, h * 0.58); g.strokeStyle = css('surface'); g.lineWidth = 4; g.strokeRect(10, 10, w - 20, h - 20); }, 192, 192);
    // the whole static airframe is built here, once: carbon plates and arms, standoffs, stack, battery, camera with side plates, antenna mount
    for (const p of FRAME_PARTS) addPart(frameGroup, p);
    fcGroup = new T.Group();
    const side = lamKey('stack');
    const fc = new T.Mesh(new T.BoxGeometry(...FC_PART.size), [side, side, new T.MeshBasicMaterial({ map: top }), new T.MeshBasicMaterial({ map: bottom }), side, side]);
    fcGroup.add(fc); fcGroup.position.set(...FC_PART.position); fcGroup.rotation.order = 'YXZ';
    frameGroup.add(fcGroup);
    aircraft.add(frameGroup);
  }

  // ---- motors
  // The arrow and the propeller animation use ONE direction mapping (model.js: turnOf / arcSignOf), so they cannot disagree.
  function arrowFor(dir, r) { // an open 270 degree arc with a cone head in the horizontal plane, seen from above (+x right, +z toward the viewer)
    const g = new T.Group();
    const sign = arcSignOf(dir);
    g.userData.arcSign = sign;
    const tube = cached(`arrow:${dir}:${r}`, () => new T.TubeGeometry(new T.CatmullRomCurve3(arcPoints(dir, r).map(([x, z]) => new T.Vector3(x, 0, z))), DECOR.arrowTube[0], 0.04, DECOR.arrowTube[1], false));
    g.add(new T.Mesh(tube, basicKey('fg')));
    const aEnd = sign * 1.5 * Math.PI;
    const tan = new T.Vector3(-Math.sin(aEnd) * sign, 0, Math.cos(aEnd) * sign).normalize();
    const head = new T.Mesh(geo('cone', [0.13, 0.3, 10]), basicKey('fg'));
    head.position.set(r * Math.cos(aEnd), 0, r * Math.sin(aEnd)).addScaledVector(tan, 0.1);
    head.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), tan);
    g.add(head);
    return g;
  }
  // a dotted ring: the direction is NOT known, so no arrow, no head and no turning sense is drawn (a solid arc with a head always means a known direction)
  function unknownRing(r) {
    const g = new T.Group(); g.userData.arcSign = 0;
    const dot = geo('box', [0.12, 0.03, 0.05]);
    for (let i = 0; i < 14; i++) { const a = (i / 14) * 2 * Math.PI; const d = new T.Mesh(dot, basicKey('muted')); d.position.set(r * Math.cos(a), 0, r * Math.sin(a)); d.rotation.y = -a + Math.PI / 2; g.add(d); }
    return g;
  }
  // compact tag: "M1" and a status glyph in a small rounded plate, beside the motor and outside the arrow and propeller (labels.js: tagPlacement)
  function drawTag(g, m) {
    const w = TAG.canvasW, h = TAG.canvasH;
    const col = css(m.focused ? 'accent' : RING_COLOR[m.status] || 'line');
    g.clearRect(0, 0, w, h);
    g.fillStyle = css('surface'); g.strokeStyle = col; g.lineWidth = m.status === 'idle' && !m.focused ? 4 : 8;
    if (m.status === 'incomplete') g.setLineDash([12, 8]);
    g.beginPath(); if (g.roundRect) g.roundRect(5, 5, w - 10, h - 10, 16); else g.rect(5, 5, w - 10, h - 10); g.fill(); g.stroke(); g.setLineDash([]);
    g.fillStyle = css('fg'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = 'bold 38px sans-serif'; g.fillText(tagText(m), w / 2, h / 2 + 2, w - 24);
  }
  function tagSprite(m) {
    const c = document.createElement('canvas'); c.width = TAG.canvasW; c.height = TAG.canvasH;
    const tex = new T.CanvasTexture(c); tex.colorSpace = T.SRGBColorSpace;
    const draw = (mm) => { drawTag(c.getContext('2d'), mm); tex.needsUpdate = true; };
    draw(m);
    const sp = new T.Sprite(new T.SpriteMaterial({ map: tex, depthTest: true, depthWrite: false, transparent: true }));
    sp.scale.set(TAG.w, TAG.h, 1); sp.renderOrder = 2; sp.userData.motor = m.motor; sp.userData.kind = 'label';
    const p = tagPlacement(m); sp.position.set(p.x, p.y, p.z);
    labels[m.motor] = { draw, sprite: sp, tex, sig: '' };
    return sp;
  }
  function buildHardware(m, g) { // the motor, shaft and three-blade propeller; rebuilt only when the mounting side changes
    const hw = new T.Group(); hw.userData.mount = m.mount;
    const s = m.mount === 'down' ? -1 : 1;
    const tag = (o) => { o.userData.motor = m.motor; return o; };
    for (const key of ['stator', 'bell', 'shaft']) { const h = MOTOR_HARDWARE[key]; const me = tag(new T.Mesh(geo(h.kind, h.args), lamKey(h.mat))); me.position.y = s * h.y; hw.add(me); }
    const prev = spinNodes[m.motor];
    const pg = new T.Group(); pg.position.y = s * PROP.y;
    const hubd = MOTOR_HARDWARE.hub; const hub = tag(new T.Mesh(geo(hubd.kind, hubd.args), lamKey(hubd.mat))); pg.add(hub);
    for (let i = 0; i < PROP.blades; i++) {
      const arm = new T.Group(); arm.rotation.y = (i * 2 * Math.PI) / PROP.blades;
      const b = tag(new T.Mesh(geo(PROP.blade.kind, PROP.blade.args), lamKey(PROP.blade.mat))); b.position.x = PROP.blade.offset;
      const t = tag(new T.Mesh(geo(PROP.tip.kind, PROP.tip.args), lamKey(PROP.tip.mat))); t.position.x = PROP.tip.offset;
      arm.add(b, t); pg.add(arm);
    }
    hw.add(pg);
    spinNodes[m.motor] = { group: pg, direction: prev ? prev.direction : null, rpm: prev ? prev.rpm : 0, rotating: prev ? prev.rotating : false, lastDelta: 0, visible: prev ? prev.visible : false };
    if (prev) pg.rotation.y = prev.group.rotation.y; // the blade angle survives a rebuild
    g.add(hw); return hw;
  }
  function buildDecor(m) { // ring(s), spin arrow and attention marker; rebuilt only when this motor's status, focus or direction changes
    const d = new T.Group();
    const tag = (o) => { o.userData.motor = m.motor; return o; };
    const role = m.focused ? 'accent' : RING_COLOR[m.status] || 'line';
    const emph = m.focused || m.status === 'selected';
    const ringR = m.status === 'recommended' ? 0.66 : emph ? 0.62 : 0.54;
    const ringGeo = (r, t) => cached(`ring:${r}:${t}`, () => new T.TorusGeometry(r, t, DECOR.ring[0], DECOR.ring[1]));
    if (m.status === 'incomplete') { // dotted
      const dot = geo('box', [0.1, 0.05, 0.05]);
      for (let i = 0; i < 12; i++) { const a = (i / 12) * 2 * Math.PI; const dd = tag(new T.Mesh(dot, basicKey(role))); dd.position.set(ringR * Math.cos(a), 0.02, ringR * Math.sin(a)); dd.rotation.y = -a + Math.PI / 2; d.add(dd); }
    } else {
      const ring = tag(new T.Mesh(ringGeo(ringR, m.status === 'idle' && !m.focused ? 0.025 : 0.07), basicKey(role))); ring.rotation.x = Math.PI / 2; ring.position.y = 0.02; d.add(ring);
      if (m.status === 'recommended' || m.focused) { const r2 = tag(new T.Mesh(ringGeo(0.8, 0.035), basicKey(role))); r2.rotation.x = Math.PI / 2; r2.position.y = 0.02; d.add(r2); }
    }
    if (m.status === 'attention') { const tri = new T.Mesh(geo('cone', [0.2, 0.34, 3]), basicKey('no')); tri.position.y = 1.5; d.add(tri); }
    const a = m.direction ? arrowFor(m.direction, DECOR.arrowR) : unknownRing(DECOR.arrowR); a.position.y = DECOR.arrowY; d.add(a);
    d.userData.arcSign = a.userData.arcSign;
    return d;
  }
  function updateMotor(m) {
    let g = motorNodes[m.motor];
    if (!g) {
      g = new T.Group(); g.position.set(m.x, 0, m.z); g.userData.motor = m.motor; g.userData.arcSign = 0; g.userData.hw = null; g.userData.decor = null; g.userData.decorSig = '';
      const hit = new T.Mesh(geo('cyl', [1.1, 1.1, 1.6, 10], 'hit'), new T.MeshBasicMaterial({ visible: false })); hit.userData.motor = m.motor; hit.userData.kind = 'hit'; g.add(hit);
      motorNodes[m.motor] = g; aircraft.add(g);
    }
    if (!g.userData.hw || g.userData.hw.userData.mount !== m.mount) { if (g.userData.hw) g.remove(g.userData.hw); g.userData.hw = buildHardware(m, g); }
    const dsig = [m.status, m.direction, !!m.focused, m.completed].join('|') + css('accent') + css('ok');
    if (dsig !== g.userData.decorSig) {
      g.userData.decorSig = dsig;
      if (g.userData.decor) g.remove(g.userData.decor);
      g.userData.decor = buildDecor(m); g.add(g.userData.decor); g.userData.arcSign = g.userData.decor.userData.arcSign;
    }
    syncTag(m, g);
  }
  function syncTag(m, g = motorNodes[m.motor]) { // the compact tag: created once per motor, redrawn in place only when its own text or status changes
    const L = labels[m.motor];
    if (spec && spec.hideLabels) { if (L) { g.remove(L.sprite); L.sprite.material.dispose(); L.tex.dispose(); labels[m.motor] = null; } return; }
    if (!L) g.add(tagSprite(m));
    const lab = labels[m.motor]; const tsig = [tagText(m), m.status, !!m.focused, css('accent'), css('surface')].join('|');
    if (lab.sig !== tsig) { lab.sig = tsig; lab.draw(m); }
  }
  function applySpin(m) {
    const n = spinNodes[m.motor]; if (!n) return;
    n.direction = m.direction; n.rpm = m.spin ? m.spin.rpm : 0; n.rotating = !!(m.spin && m.spin.rotating);
    n.visible = n.rotating; // "spinning" marker state: not reported rotating (zero, missing or stale RPM) = frozen
  }

  function applySpec(next) {
    spec = next;
    // structure (per motor: hardware on a mounting change, decor on a status/direction change; the airframe never). Text (the tag redrawn in place). Spin: applied without either.
    const sig = JSON.stringify([next.motors.map((m) => [m.status, m.mount, m.direction, m.completed, !!m.focused]), next.fc, !!next.hideLabels, css('accent'), css('ok')]);
    if (sig !== specSig) {
      specSig = sig;
      for (const m of next.motors) updateMotor(m);
      const f = next.fc;
      fcGroup.rotation.set(0, -(f.yaw * Math.PI) / 180, f.upsideDown ? Math.PI : 0);
    }
    const lsig = JSON.stringify(next.motors.map((m) => [m.label, m.glyph]));
    if (lsig !== labelSig) { labelSig = lsig; for (const m of next.motors) if (motorNodes[m.motor]) syncTag(m); }
    const ssig = JSON.stringify(next.motors.map((m) => [!!(m.spin && m.spin.rotating), m.spin ? m.spin.turn : 0, m.spin ? Math.round(m.spin.rps * 10) : 0]));
    for (const m of next.motors) applySpin(m);
    if (sig !== specSig0 || lsig !== labelSig0 || ssig !== spinSig) { spinSig = ssig; requestRender(); }
    specSig0 = sig; labelSig0 = lsig;
  }
  let specSig0 = '', labelSig0 = '', spinSig = '';
  let labelSig = '';

  // ---- scale mode, altitude, attitude and camera
  function setScaleMode(nextMode, opts = {}) {
    const mode = nextMode === 'metric' ? 'metric' : 'schematic';
    const nextDiag = resolveDiagonalMm(opts.diagonalMm);
    const modeChanged = mode !== scaleMode;
    scaleMode = mode;
    diagInfo = nextDiag;
    schematicWorld.visible = scaleMode === 'schematic';
    metricWorld.visible = scaleMode === 'metric';
    const s = scaleMode === 'metric' ? aircraftScaleForDiagonal(diagInfo.mm) : 1;
    aircraft.scale.set(s, s, s);
    camera.near = scaleMode === 'metric' ? 0.01 : 0.1;
    camera.far = scaleMode === 'metric' ? 600 : 80;
    camera.updateProjectionMatrix();
    if (modeChanged) {
      cam = { ...activeCamDefault() };
      lastRulerSig = '';
      snapNextAlt = true;
    }
    if (scaleMode === 'metric') {
      metricWorld.position.y = worldOffsetY(displayAltM);
      updateRuler();
    } else {
      metricWorld.position.y = 0;
    }
    requestRender();
  }
  function setAltitude(altM, { snap = false } = {}) {
    if (altM === null || altM === undefined || !Number.isFinite(altM)) return; // freeze at last display altitude when stale/missing
    targetAltM = altM;
    if (snap || reducedMotion) {
      displayAltM = altM;
      snapNextAlt = false;
      if (scaleMode === 'metric') { metricWorld.position.y = worldOffsetY(displayAltM); updateRuler(); }
    }
    requestRender();
  }
  // the target is the latest MEASURED reading as a quaternion; the display follows it by slerp (attitude.js smoothQuat). Nothing is extrapolated.
  function setAttitude(t, yawZero) {
    const z = yawZero || 0;
    if (z !== yawZeroDeg) snapNextAtt = true; // "Zero yaw" re-bases the view: shown at once, not as a swing
    yawZeroDeg = z;
    targetQ = t ? quaternionFor(t, yawZeroDeg) : null;
    if (targetQ) requestRender();
  }
  let yawZeroDeg = 0;
  function applyOrientation(q) { aircraft.quaternion.set(q[0], q[1], q[2], q[3]); }
  function applyCamera() {
    const fit = Math.max(1, 1.45 / camera.aspect);
    const p = position(cam);
    camera.position.set(p[0] * fit, p[1] * fit, p[2] * fit);
    camera.lookAt(0, scaleMode === 'metric' ? 0 : -0.1, 0);
  }
  function setCamera(c) { cam = clampCamera(c, activeCamLimits(), activeCamDefault()); if (scaleMode === 'metric') updateRuler(); requestRender(); }
  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); requestRender();
  }

  // ---- frame loop
  function requestRender() { if (!disposed && !raf) raf = requestAnimationFrame(frame); }
  function frame(ts) {
    raf = 0; if (disposed) return;
    const dt = lastTs ? Math.min(100, ts - lastTs) : 16; lastTs = ts;
    let more = false;
    if (targetQ) {
      if (reducedMotion || snapNextAtt || !displayQ) { displayQ = targetQ; snapNextAtt = false; }
      else { const r = smoothQuat(displayQ, targetQ, dt); displayQ = r.q; if (!r.done) more = true; }
      applyOrientation(displayQ);
    }
    if (scaleMode === 'metric') {
      displayAltM = stepAltitudeFollower(displayAltM, targetAltM, dt, { reducedMotion, snap: snapNextAlt });
      snapNextAlt = false;
      if (!altitudeConverged(displayAltM, targetAltM)) more = true;
      else displayAltM = targetAltM;
      metricWorld.position.y = worldOffsetY(displayAltM);
      updateRuler();
    }
    for (const n of spinNodes) {
      if (!n || !n.rotating) { if (n) n.lastDelta = 0; continue; }
      if (reducedMotion) { n.lastDelta = 0; continue; }
      n.lastDelta = spinDelta(n.direction, n.rpm, dt); // 0 for an unknown direction: never animated the wrong way
      if (n.lastDelta !== 0) { n.group.rotation.y += n.lastDelta; more = true; }
    }
    applyCamera();
    renderer.render(scene, camera); frames++; if (perf) perf.frame(ts);
    if (more) raf = requestAnimationFrame(frame); else lastTs = 0;
  }

  // ---- input: one pointer orbits, two pinch, the wheel zooms, keys orbit/zoom/reset. Taps pick a motor.
  const ptrs = new Map(); let pinchPrev = 0; let down = null;
  const onDown = (e) => {
    canvas.setPointerCapture?.(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 1) down = { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 }; else { down = null; pinchPrev = pinchDist(); }
  };
  const pinchDist = () => { const [a, b] = [...ptrs.values()]; return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0; };
  const onMove = (e) => {
    const p = ptrs.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
    if (ptrs.size === 1) { if (down) down.moved += Math.abs(dx) + Math.abs(dy); cam = orbit(cam, dx, dy, 0.45, activeCamLimits(), activeCamDefault()); requestRender(); }
    else if (ptrs.size === 2) { const d = pinchDist(); cam = zoom(cam, pinchFactor(pinchPrev, d), activeCamLimits(), activeCamDefault()); pinchPrev = d; if (scaleMode === 'metric') updateRuler(); requestRender(); }
  };
  const onUp = (e) => {
    const was = ptrs.has(e.pointerId); ptrs.delete(e.pointerId);
    if (was && ptrs.size === 0 && down && down.moved < 8 && performance.now() - down.t < 600) pick(e.clientX, e.clientY);
    if (ptrs.size < 2) pinchPrev = 0;
    if (ptrs.size === 0) down = null;
  };
  const onWheel = (e) => { e.preventDefault(); cam = zoom(cam, wheelFactor(e.deltaY), activeCamLimits(), activeCamDefault()); if (scaleMode === 'metric') updateRuler(); requestRender(); };
  const onKey = (e) => { const n = keyAction(cam, e.key, activeCamLimits(), activeCamDefault()); if (n) { e.preventDefault(); cam = n; if (scaleMode === 'metric') updateRuler(); requestRender(); } };
  const ray = new T.Raycaster(); const ndc = new T.Vector2();
  function hitTest(cx, cy) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    camera.updateMatrixWorld();
    const hits = ray.intersectObjects(aircraft.children.filter((c) => c.children && c.children.length && !c.userData.skipHit), true).filter((h) => h.object.userData && Number.isInteger(h.object.userData.motor));
    const label = hits.find((h) => h.object.userData.kind === 'label'); // the label is drawn on top of everything, so it wins where it overlaps
    const hit = label || hits[0];
    return hit ? { motor: hit.object.userData.motor, kind: hit.object.userData.kind || 'geometry', all: hits.map((h) => [h.object.userData.motor, h.object.userData.kind || 'geometry']) } : null;
  }
  function pick(cx, cy) { const h = hitTest(cx, cy); if (h) onMotorTap(h.motor); }
  const onLost = (e) => { e.preventDefault(); onContextLost(); };
  canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove); canvas.addEventListener('pointerup', onUp); canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false }); canvas.addEventListener('keydown', onKey); canvas.addEventListener('webglcontextlost', onLost);
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null; if (ro) ro.observe(host);

  pal = palette() || FALLBACK;
  buildStatic(); applyCamera(); resize();

  return {
    kind: '3d',
    update: applySpec,
    setAttitude,
    setScaleMode,
    setAltitude,
    altitudeState: () => ({
      scaleMode,
      diagonalMm: diagInfo.mm,
      assumed: diagInfo.assumed,
      aircraftScale: aircraft.scale.x,
      targetAltM,
      displayAltM,
      worldOffsetY: metricWorld.position.y,
    }),
    setCamera, getCamera: () => ({ ...cam }),
    requestRender,
    // where motor i is on the screen right now (client pixels), for tests and accessibility helpers; null when it is off screen
    projectMotor(i) { const n = motorNodes[i]; if (!n) return null; camera.updateMatrixWorld(); const v = n.getWorldPosition(new T.Vector3()).project(camera); const r = canvas.getBoundingClientRect(); return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height }; },
    hitTest, // what a tap at these client pixels would choose, for tests
    projectLabel(i) { const l = labels[i]; if (!l) return null; aircraft.updateMatrixWorld(true); camera.updateMatrixWorld(); const v = l.sprite.getWorldPosition(new T.Vector3()).project(camera); const r = canvas.getBoundingClientRect(); return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height, onScreen: Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 }; },
    // what the propellers and arrows are doing right now, for tests: the sign of the last rotation applied about +y and the arrow's arc sign
    spinInfo: () => spinNodes.map((n, i) => (n ? { rpm: n.rpm, reduced: reducedMotion, visible: n.visible, rotating: n.rotating, direction: n.direction, lastDelta: n.lastDelta, turn: Math.sign(n.lastDelta), expectedTurn: turnOf(n.direction), arcSign: motorNodes[i] ? motorNodes[i].userData.arcSign : null, angle: n.group.rotation.y } : null)),
    refreshPalette(p) { pal = p || FALLBACK; recolor(); specSig = ''; specSig0 = ''; labelSig0 = ''; lastRulerSig = ''; for (const L of labels) if (L) L.sig = ''; if (spec) applySpec(spec); if (scaleMode === 'metric') updateRuler(); },
    stats: () => ({ frames, rafPending: raf !== 0, disposed, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, sharedGeometries: geoCache.size }),
    // the displayed and the latest measured orientation as quaternions [x, y, z, w], for tests
    orientationState: () => ({ display: displayQ ? [...displayQ] : null, target: targetQ ? [...targetQ] : null }),
    destroy() {
      if (disposed) return;
      disposed = true; if (raf) cancelAnimationFrame(raf); raf = 0;
      canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove); canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('wheel', onWheel); canvas.removeEventListener('keydown', onKey); canvas.removeEventListener('webglcontextlost', onLost);
      if (ro) ro.disconnect();
      disposeTree(scene); for (const g of geoCache.values()) g.dispose(); for (const { m } of matCache.values()) m.dispose(); geoCache.clear(); matCache.clear();
      try { renderer.dispose(); renderer.forceContextLoss(); } catch { /* already gone */ }
      canvas.remove();
    },
  };
}
