// Aircraft preview, 2D fallback: a top-down SVG of the same scene description. It is what a device without WebGL (or a failed 3D start) shows.
// It carries the same facts as the 3D view: motor numbers and positions, status words, configured/declared direction, mounting, the FC board with
// its forward arrow, TOP/BOTTOM, and the attitude as numbers. Built with createElementNS/textContent only. It never issues a motor command: a tap
// only calls onMotorTap, and the caller decides (the controller's own rules apply).
import { arcSignOf } from './model.js';
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); if (text !== undefined) e.textContent = text; return e; };
const S = 40; // pixels per scene unit in the 2D drawing

function arc(dir, r) { // an open arc of 270 degrees with the arrow head, seen from above (screen right = +x, screen down = +z)
  const sign = arcSignOf(dir); // the same mapping as the 3D arrows and the animated propellers
  const a0 = 0, a1 = sign * 1.5 * Math.PI;
  const pt = (a) => [r * Math.cos(a), r * Math.sin(a)];
  const [x0, y0] = pt(a0), [x1, y1] = pt(a1);
  const d = `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 1 ${sign > 0 ? 1 : 0} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  const tan = [-Math.sin(a1) * sign, Math.cos(a1) * sign];
  const n = [-tan[1], tan[0]];
  const h = 6;
  const head = `M ${(x1 + tan[0] * h).toFixed(1)} ${(y1 + tan[1] * h).toFixed(1)} L ${(x1 + n[0] * h * 0.6).toFixed(1)} ${(y1 + n[1] * h * 0.6).toFixed(1)} L ${(x1 - n[0] * h * 0.6).toFixed(1)} ${(y1 - n[1] * h * 0.6).toFixed(1)} Z`;
  return { d, head };
}

export function createViewer2d(host, { onMotorTap = () => {} } = {}) {
  const root = svg('svg', { viewBox: '-130 -130 260 260', class: 'av-2d', role: 'img', 'aria-label': 'Top-down aircraft diagram, front at the top. The motor list below gives the same information in words.', focusable: 'false' });
  const stage = svg('g'); const board = svg('g'); const motors = svg('g');
  root.append(stage);
  stage.append(svg('rect', { x: -26, y: -40, width: 52, height: 80, rx: 14, class: 'av2-body' }), svg('path', { d: 'M -14 -40 L 0 -62 L 14 -40 Z', class: 'av2-nose' }), svg('text', { x: 0, y: -66, class: 'av2-front', 'text-anchor': 'middle' }, 'FRONT'));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) stage.append(svg('line', { x1: 0, y1: 0, x2: sx * 2.1 / Math.SQRT2 * S, y2: sz * 2.1 / Math.SQRT2 * S, class: 'av2-arm' }));
  stage.append(board, motors);
  host.replaceChildren(root);
  let last = null;

  function draw(spec) {
    last = spec;
    // FC board: a square with the forward arrow and the face that points up (TOP or BOTTOM)
    board.replaceChildren();
    const b = spec.fc; const g = svg('g', { transform: `rotate(${b.yaw})` });
    g.append(svg('rect', { x: -15, y: -15, width: 30, height: 30, rx: 3, class: b.upsideDown ? 'av2-fc av2-fc-down' : 'av2-fc' }), svg('path', { d: 'M 0 -12 L 6 -2 L 2 -2 L 2 10 L -2 10 L -2 -2 L -6 -2 Z', class: 'av2-fc-arrow' }));
    board.append(g, svg('text', { x: 0, y: 25, class: 'av2-fc-text', 'text-anchor': 'middle' }, b.upsideDown ? 'BOTTOM up' : 'TOP up'));
    motors.replaceChildren();
    for (const m of spec.motors) {
      const x = m.x * S, z = m.z * S;
      const gm = svg('g', { transform: `translate(${x.toFixed(1)} ${z.toFixed(1)})`, class: `av2-motor av2-${m.status}${m.mount === 'down' ? ' av2-down' : ''}${m.focused ? ' av2-focused' : ''}`, 'data-spin': m.spin && m.spin.rotating ? (m.spin.turn > 0 ? 'ccw' : m.spin.turn < 0 ? 'cw' : 'unknown') : 'off', role: 'button', tabindex: '0', 'aria-label': m.aria, 'data-motor': m.motor });
      gm.append(svg('circle', { r: 17, class: 'av2-ring' }));
      if (m.status === 'recommended') gm.append(svg('circle', { r: 22, class: 'av2-ring2' }));
      if (m.direction) { const a = arc(m.direction, 26); gm.append(svg('path', { d: a.d, class: 'av2-arrow' }), svg('path', { d: a.head, class: 'av2-head' })); } else gm.append(svg('circle', { r: 26, class: 'av2-unknown' }));
      gm.append(svg('text', { y: 5, class: 'av2-num', 'text-anchor': 'middle' }, m.label + (m.glyph ? ' ' + m.glyph : '')));
      const lines = (m.lines || []).slice(1);
      lines.forEach((ln, k) => gm.append(svg('text', { y: (z < 0 ? -44 + k * 11 : 44 + k * 11), class: 'av2-sub', 'text-anchor': 'middle' }, ln)));
      const tap = () => onMotorTap(m.motor);
      gm.addEventListener('click', tap);
      gm.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tap(); } });
      motors.append(gm);
    }
  }
  return {
    kind: '2d',
    update: draw,
    // yaw only turns the drawing; roll and pitch are given as numbers by the caller (a top-down view cannot show them)
    setAttitude(att) { stage.setAttribute('transform', att && Number.isFinite(att.yawRel) ? `rotate(${att.yawRel.toFixed(1)})` : ''); },
    setCamera() {}, requestRender() {},
    destroy() { host.replaceChildren(); last = null; },
  };
}
