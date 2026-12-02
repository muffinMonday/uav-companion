// Aircraft preview, 3D renderer (three.js, procedural geometry only: no model file is downloaded). It draws the scene description from
// scene-spec.js and the attitude it is given, and it never issues a motor command: a tap only calls onMotorTap.
// Rendering is on demand: a frame is requested only when something changed (data, camera, size) or while an animation that needs frames is
// running (attitude easing toward a new reading; a spinning marker on a running motor). Idle means no requestAnimationFrame at all.
// Frame of the scene: x to the aircraft's right, y up, the aircraft's front toward -z. The camera orbits the origin and never follows the attitude.
import { CAMERA_DEFAULT, clampCamera, keyAction, orbit, pinchFactor, position, wheelFactor, zoom } from './camera.js';
import { converged, quaternionFor, smoothAttitude } from './attitude.js';
import { arcPoints, arcSignOf, spinDelta, turnOf } from './model.js';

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
  let cam = { ...CAMERA_DEFAULT };
  let target = null, display = null, spec = null, specSig = '';
  const color = (k) => { try { return new T.Color(pal[k]); } catch { return new T.Color(FALLBACK[k]); } };
  const aircraft = new T.Group(); aircraft.rotation.order = 'YXZ';
  const world = new T.Group();
  scene.add(world, aircraft);
  const motorNodes = [null, null, null, null];
  const labels = [null, null, null, null]; // per motor: { sprite, tex, draw(m), sig }: the label is redrawn in place when its text changes
  const spinNodes = [null, null, null, null]; // per motor: { group, direction, rpm, rotating, lastDelta }
  let fcGroup = null, fcSig = '';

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

  // ---- static parts: ground grid, reference marker, fuselage, FC board
  function buildStatic() {
    const grid = new T.GridHelper(12, 12, color('line'), color('line'));
    grid.position.y = -1.35; grid.material.transparent = true; grid.material.opacity = 0.5;
    const refMat = basic(color('muted'));
    const ref = new T.Mesh(new T.ConeGeometry(0.22, 0.5, 3), refMat); ref.rotation.x = -Math.PI / 2; ref.position.set(0, -1.35, -6.4); // the fixed "straight ahead" mark on the ground
    world.add(grid, ref);

    const top = textTexture((g, w, h) => { g.fillStyle = css('surface2'); g.fillRect(0, 0, w, h); g.fillStyle = css('accent'); g.beginPath(); g.moveTo(w / 2, h * 0.12); g.lineTo(w * 0.8, h * 0.5); g.lineTo(w * 0.58, h * 0.5); g.lineTo(w * 0.58, h * 0.78); g.lineTo(w * 0.42, h * 0.78); g.lineTo(w * 0.42, h * 0.5); g.lineTo(w * 0.2, h * 0.5); g.closePath(); g.fill(); g.fillStyle = css('fg'); g.font = 'bold 30px sans-serif'; g.textAlign = 'center'; g.fillText('TOP', w / 2, h * 0.94); }, 192, 192);
    const bottom = textTexture((g, w, h) => { g.fillStyle = css('fg'); g.fillRect(0, 0, w, h); g.fillStyle = css('surface'); g.font = 'bold 26px sans-serif'; g.textAlign = 'center'; g.fillText('BOTTOM', w / 2, h * 0.58); g.strokeStyle = css('surface'); g.lineWidth = 4; g.strokeRect(10, 10, w - 20, h - 20); }, 192, 192);
    fcGroup = new T.Group();
    const side = lam(color('fg'));
    const fc = new T.Mesh(new T.BoxGeometry(1.0, 0.07, 1.0), [side, side, new T.MeshBasicMaterial({ map: top }), new T.MeshBasicMaterial({ map: bottom }), side, side]);
    fcGroup.add(fc); fcGroup.position.y = 0.46; fcGroup.rotation.order = 'YXZ';
    aircraft.add(fcGroup);

    // fuselage: a recognizable body with a nose, a canopy on top and a battery pack underneath (so the top and the bottom differ)
    const body = new T.Mesh(new T.BoxGeometry(1.5, 0.42, 2.2), [lam(color('muted')), lam(color('muted')), lam(color('surface2')), lam(color('fg')), lam(color('muted')), lam(color('muted'))]);
    const nose = new T.Mesh(new T.ConeGeometry(0.5, 0.9, 4), lam(color('accent'))); nose.rotation.set(-Math.PI / 2, Math.PI / 4, 0); nose.position.set(0, 0, -1.5);
    const pack = new T.Mesh(new T.BoxGeometry(0.9, 0.28, 1.5), lam(color('fg'))); pack.position.y = -0.34;
    const canopy = new T.Mesh(new T.SphereGeometry(0.42, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), lam(color('line'))); canopy.position.set(0, 0.2, 0.55);
    aircraft.add(body, nose, pack, canopy);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const half = 2.1 / Math.SQRT2 / 2; // the arm runs from the centre to a motor, 2.1 units along the diagonal
      const arm = new T.Mesh(new T.BoxGeometry(2.1, 0.12, 0.22), lam(color('muted')));
      arm.position.set(sx * half, 0, sz * half); arm.rotation.y = -Math.atan2(sz, sx);
      aircraft.add(arm);
    }
  }

  // ---- motors
  // The arrow and the propeller animation use ONE direction mapping (model.js: turnOf / arcSignOf), so they cannot disagree.
  function arrowFor(dir, r) { // an open 270 degree arc with a cone head in the horizontal plane, seen from above (+x right, +z toward the viewer)
    const g = new T.Group();
    const pts = arcPoints(dir, r).map(([x, z]) => new T.Vector3(x, 0, z));
    const sign = arcSignOf(dir);
    g.userData.arcSign = sign;
    g.add(new T.Mesh(new T.TubeGeometry(new T.CatmullRomCurve3(pts), 48, 0.045, 6, false), basic(color('fg'))));
    const aEnd = sign * 1.5 * Math.PI;
    const tan = new T.Vector3(-Math.sin(aEnd) * sign, 0, Math.cos(aEnd) * sign).normalize();
    const head = new T.Mesh(new T.ConeGeometry(0.13, 0.3, 10), basic(color('fg')));
    head.position.set(r * Math.cos(aEnd), 0, r * Math.sin(aEnd)).addScaledVector(tan, 0.1);
    head.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), tan);
    g.add(head);
    return g;
  }
  const LABEL_W = 360, LABEL_H = 150, LABEL_UP = 1.1, LABEL_OUT = 1.15;
  function drawLabel(g, m) {
    const col = css(m.focused ? 'accent' : RING_COLOR[m.status] || 'line');
    g.clearRect(0, 0, LABEL_W, LABEL_H);
    g.fillStyle = css('surface'); g.strokeStyle = col; g.lineWidth = m.status === 'idle' && !m.focused ? 3 : 8;
    if (m.status === 'incomplete') g.setLineDash([14, 10]);
    g.beginPath(); if (g.roundRect) g.roundRect(6, 6, LABEL_W - 12, LABEL_H - 12, 18); else g.rect(6, 6, LABEL_W - 12, LABEL_H - 12); g.fill(); g.stroke(); g.setLineDash([]);
    g.fillStyle = css('fg'); g.textAlign = 'center';
    g.font = 'bold 40px sans-serif'; g.fillText(m.lines[0] || '', LABEL_W / 2, 52, LABEL_W - 28);
    g.font = '27px sans-serif'; g.fillText(m.lines[1] || '', LABEL_W / 2, 90, LABEL_W - 28);
    g.fillText(m.lines[2] || '', LABEL_W / 2, 124, LABEL_W - 28);
  }
  function labelSprite(m) {
    const c = document.createElement('canvas'); c.width = LABEL_W; c.height = LABEL_H;
    const tex = new T.CanvasTexture(c); tex.colorSpace = T.SRGBColorSpace;
    const draw = (mm) => { drawLabel(c.getContext('2d'), mm); tex.needsUpdate = true; };
    draw(m);
    const s2 = new T.Sprite(new T.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
    s2.scale.set(1.8, 0.75, 1); s2.renderOrder = 10; s2.userData.motor = m.motor; s2.userData.kind = 'label';
    s2.position.set(0, LABEL_UP, (m.z > 0 ? 1 : -1) * LABEL_OUT); // outward from the aircraft, so a rear label does not cover a front motor
    labels[m.motor] = { draw, sprite: s2 };
    return s2;
  }
  function buildMotor(m) {
    const g = new T.Group(); g.position.set(m.x, 0, m.z);
    const s = m.mount === 'down' ? -1 : 1;
    const tag = (o) => { o.userData.motor = m.motor; return o; };
    const bell = tag(new T.Mesh(new T.CylinderGeometry(0.36, 0.36, 0.34, 24), lam(color('fg')))); bell.position.y = s * 0.27;
    const cap = tag(new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.2, 10), lam(color('surface2')))); cap.position.y = s * 0.54; // the shaft end: up or down
    g.add(bell, cap);
    const ringCol = color(m.focused ? 'accent' : RING_COLOR[m.status] || 'line');
    const emph = m.focused || m.status === 'selected';
    const ringR = m.status === 'recommended' ? 0.66 : emph ? 0.62 : 0.54;
    if (m.status === 'incomplete') { // dotted
      for (let i = 0; i < 14; i++) { const d = tag(new T.Mesh(new T.SphereGeometry(0.05, 6, 6), basic(ringCol))); const a = (i / 14) * 2 * Math.PI; d.position.set(ringR * Math.cos(a), 0.02, ringR * Math.sin(a)); g.add(d); }
    } else {
      const ring = tag(new T.Mesh(new T.TorusGeometry(ringR, m.status === 'idle' && !m.focused ? 0.025 : 0.07, 8, 40), basic(ringCol))); ring.rotation.x = Math.PI / 2; ring.position.y = 0.02; g.add(ring);
      if (m.status === 'recommended' || m.focused) { const r2 = tag(new T.Mesh(new T.TorusGeometry(0.8, 0.035, 8, 40), basic(ringCol))); r2.rotation.x = Math.PI / 2; r2.position.y = 0.02; g.add(r2); }
    }
    if (m.status === 'attention') { const tri = new T.Mesh(new T.ConeGeometry(0.2, 0.34, 3), basic(color('no'))); tri.position.y = 1.2; g.add(tri); }
    // the propeller marker: three spokes, visible only for a motor reported rotating right now; it turns in the configured direction (see frame())
    const sp = new T.Group(); sp.position.y = s * 0.55; sp.visible = false;
    for (let i = 0; i < 3; i++) { const b = new T.Mesh(new T.BoxGeometry(0.9, 0.025, 0.07), basic(color('accent'))); b.rotation.y = (i * Math.PI) / 3; sp.add(b); }
    g.add(sp);
    spinNodes[m.motor] = { group: sp, direction: null, rpm: 0, rotating: false, lastDelta: 0 };
    if (m.direction) { const a = arrowFor(m.direction, 0.95); a.position.y = 0.95; g.add(a); g.userData.arcSign = a.userData.arcSign; }
    else { const q = new T.Mesh(new T.TorusGeometry(0.95, 0.025, 6, 40), basic(color('muted'))); q.rotation.x = Math.PI / 2; q.position.y = 0.95; g.add(q); g.userData.arcSign = 0; }
    g.add(labelSprite(m));
    const hit = tag(new T.Mesh(new T.SphereGeometry(0.95, 8, 8), new T.MeshBasicMaterial({ visible: false }))); g.add(hit);
    return g;
  }
  function applySpin(m) {
    const n = spinNodes[m.motor]; if (!n) return;
    n.direction = m.direction; n.rpm = m.spin ? m.spin.rpm : 0; n.rotating = !!(m.spin && m.spin.rotating);
    n.group.visible = n.rotating; // not reported rotating (zero, missing or stale RPM): hidden and frozen
  }

  function applySpec(next) {
    spec = next;
    // structure (rebuilds the motor): status, mounting, direction, completion, focus. Text (redraws the label in place): the lines. Spin: applied without either.
    const sig = JSON.stringify([next.motors.map((m) => [m.status, m.mount, m.direction, m.completed, !!m.focused]), next.fc, css('accent'), css('ok')]);
    if (sig !== specSig) {
      specSig = sig; labelSig = '';
      for (const m of next.motors) {
        if (motorNodes[m.motor]) { aircraft.remove(motorNodes[m.motor]); disposeTree(motorNodes[m.motor]); }
        motorNodes[m.motor] = buildMotor(m); aircraft.add(motorNodes[m.motor]);
      }
      const f = next.fc;
      fcGroup.rotation.set(0, -(f.yaw * Math.PI) / 180, f.upsideDown ? Math.PI : 0);
    }
    const lsig = JSON.stringify(next.motors.map((m) => m.lines));
    if (lsig !== labelSig) { labelSig = lsig; for (const m of next.motors) if (labels[m.motor]) labels[m.motor].draw(m); }
    const ssig = JSON.stringify(next.motors.map((m) => [!!(m.spin && m.spin.rotating), m.spin ? m.spin.turn : 0, m.spin ? Math.round(m.spin.rps * 10) : 0]));
    for (const m of next.motors) applySpin(m);
    if (sig !== specSig0 || lsig !== labelSig0 || ssig !== spinSig) { spinSig = ssig; requestRender(); }
    specSig0 = sig; labelSig0 = lsig;
  }
  let specSig0 = '', labelSig0 = '', spinSig = '';
  let labelSig = '';

  // ---- attitude and camera
  function setAttitude(t, yawZero) { target = t ? { ...t } : null; yawZeroDeg = yawZero || 0; if (target) requestRender(); }
  let yawZeroDeg = 0;
  function applyOrientation(a) { const q = quaternionFor(a, yawZeroDeg); aircraft.quaternion.set(q[0], q[1], q[2], q[3]); }
  function applyCamera() { const fit = Math.max(1, 1.45 / camera.aspect); const p = position(cam); camera.position.set(p[0] * fit, p[1] * fit, p[2] * fit); camera.lookAt(0, -0.1, 0); }
  function setCamera(c) { cam = clampCamera(c); requestRender(); }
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
    if (target) {
      display = display ? smoothAttitude(display, target, dt) : target;
      if (converged(display, target)) display = { ...target }; else more = true;
      applyOrientation(display);
    }
    for (const n of spinNodes) {
      if (!n || !n.rotating) { if (n) n.lastDelta = 0; continue; }
      if (reducedMotion) { n.lastDelta = 0; continue; }
      n.lastDelta = spinDelta(n.direction, n.rpm, dt); // 0 for an unknown direction: never animated the wrong way
      if (n.lastDelta !== 0) { n.group.rotation.y += n.lastDelta; more = true; }
    }
    applyCamera();
    renderer.render(scene, camera); frames++;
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
    if (ptrs.size === 1) { if (down) down.moved += Math.abs(dx) + Math.abs(dy); cam = orbit(cam, dx, dy); requestRender(); }
    else if (ptrs.size === 2) { const d = pinchDist(); cam = zoom(cam, pinchFactor(pinchPrev, d)); pinchPrev = d; requestRender(); }
  };
  const onUp = (e) => {
    const was = ptrs.has(e.pointerId); ptrs.delete(e.pointerId);
    if (was && ptrs.size === 0 && down && down.moved < 8 && performance.now() - down.t < 600) pick(e.clientX, e.clientY);
    if (ptrs.size < 2) pinchPrev = 0;
    if (ptrs.size === 0) down = null;
  };
  const onWheel = (e) => { e.preventDefault(); cam = zoom(cam, wheelFactor(e.deltaY)); requestRender(); };
  const onKey = (e) => { const n = keyAction(cam, e.key); if (n) { e.preventDefault(); cam = n; requestRender(); } };
  const ray = new T.Raycaster(); const ndc = new T.Vector2();
  function hitTest(cx, cy) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    camera.updateMatrixWorld();
    const hits = ray.intersectObjects(aircraft.children.filter((c) => c.children && c.children.length), true).filter((h) => h.object.userData && Number.isInteger(h.object.userData.motor));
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
    setCamera, getCamera: () => ({ ...cam }),
    requestRender,
    // where motor i is on the screen right now (client pixels), for tests and accessibility helpers; null when it is off screen
    projectMotor(i) { const n = motorNodes[i]; if (!n) return null; camera.updateMatrixWorld(); const v = n.getWorldPosition(new T.Vector3()).project(camera); const r = canvas.getBoundingClientRect(); return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height }; },
    hitTest, // what a tap at these client pixels would choose, for tests
    projectLabel(i) { const l = labels[i]; if (!l) return null; aircraft.updateMatrixWorld(true); camera.updateMatrixWorld(); const v = l.sprite.getWorldPosition(new T.Vector3()).project(camera); const r = canvas.getBoundingClientRect(); return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height, onScreen: Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 }; },
    // what the propellers and arrows are doing right now, for tests: the sign of the last rotation applied about +y and the arrow's arc sign
    spinInfo: () => spinNodes.map((n, i) => (n ? { rpm: n.rpm, reduced: reducedMotion, visible: n.group.visible, rotating: n.rotating, direction: n.direction, lastDelta: n.lastDelta, turn: Math.sign(n.lastDelta), expectedTurn: turnOf(n.direction), arcSign: motorNodes[i] ? motorNodes[i].userData.arcSign : null, angle: n.group.rotation.y } : null)),
    refreshPalette(p) { pal = p || FALLBACK; specSig = ''; specSig0 = ''; labelSig0 = ''; if (spec) applySpec(spec); },
    stats: () => ({ frames, rafPending: raf !== 0, disposed, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures }),
    destroy() {
      if (disposed) return;
      disposed = true; if (raf) cancelAnimationFrame(raf); raf = 0;
      canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove); canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('wheel', onWheel); canvas.removeEventListener('keydown', onKey); canvas.removeEventListener('webglcontextlost', onLost);
      if (ro) ro.disconnect();
      disposeTree(scene);
      try { renderer.dispose(); renderer.forceContextLoss(); } catch { /* already gone */ }
      canvas.remove();
    },
  };
}
