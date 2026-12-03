// Aircraft preview: the motor cards. One HTML card per motor, laid out by CSS grid AROUND the aircraft stage (never over it), so a card cannot
// overlap the aircraft, a spin arrow, another card or the edge of the preview: the stage is its own grid cell and the cards own the other cells.
// Both renderers (3D and 2D fallback) draw into the same stage cell and share these cards. DOM is built with createElement/textContent only.
//
// Layouts (chosen from the preview's width; data-layout / data-size on the layout element):
//   sides  (width >= 520 px): two cards left and two right of the stage, bottom-aligned (the top of the preview stays free for the battery indicator)
//   stack  (narrower):        the four cards in a 2 x 2 grid below the stage, front pair above the rear pair
// Sizes: full (width >= 720 px) shows id, position, state, headline and three detail lines; compact drops the position and trims the details.
//
// Association: a card's quadrant (tl, tr, bl, br) is the quadrant of ITS motor on the screen right now (assignQuadrants), re-evaluated when the
// camera orbits. The motor's number is the first thing on the card, and the card is a button that selects that motor like the legend does.
import { MOTORS } from './model.js';

export const CARD_LAYOUT = Object.freeze({ sidesMinWidth: 520, shortSidesMinWidth: 400, shortViewport: 520, fullMinWidth: 720, compactBelowHeight: 250 });
// viewportHeight: a short window (phone landscape) cannot afford the tall stacked layout, so side cards are used from a narrower width
export function layoutModeFor(width, height = Infinity, viewportHeight = Infinity) {
  const w = Number.isFinite(width) ? width : 0;
  const sidesMin = viewportHeight <= CARD_LAYOUT.shortViewport ? CARD_LAYOUT.shortSidesMinWidth : CARD_LAYOUT.sidesMinWidth;
  return { layout: w >= sidesMin ? 'sides' : 'stack', size: w >= CARD_LAYOUT.fullMinWidth && height >= CARD_LAYOUT.compactBelowHeight ? 'full' : 'compact' };
}

// anchors: per motor index { x, y } in screen pixels (or null when unknown). Returns { [motor]: 'tl' | 'tr' | 'bl' | 'br' }.
// The two motors higher on the screen are the top pair; inside a pair the one further left is on the left. Unknown positions fall back to the
// motor's place on the aircraft (front = top, right = right), which is what the default camera shows.
export function assignQuadrants(anchors) {
  const ok = Array.isArray(anchors) && anchors.length === 4 && anchors.every((a) => a && Number.isFinite(a.x) && Number.isFinite(a.y));
  const pos = MOTORS.map((m) => (ok ? anchors[m.motor] : { x: m.x, y: m.z }));
  const order = MOTORS.map((m) => m.motor).sort((a, b) => pos[a].y - pos[b].y || a - b);
  const top = order.slice(0, 2), bottom = order.slice(2);
  const out = {};
  for (const [pair, row] of [[top, 't'], [bottom, 'b']]) {
    const [first, second] = [...pair].sort((a, b) => pos[a].x - pos[b].x || a - b);
    out[first] = row + 'l'; out[second] = row + 'r';
  }
  return out;
}

const mk = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };
const setText = (e, t) => { if (e.textContent !== t) e.textContent = t; };

export function createLabelCards(layout, { onMotorTap = () => {} } = {}) {
  const layer = mk('div', 'av-cards'); layer.setAttribute('aria-hidden', 'true'); // the legend below the preview already gives the same facts to assistive tools
  layout.append(layer);
  const cards = MOTORS.map((m) => {
    const b = mk('button', 'av-card'); b.type = 'button'; b.tabIndex = -1; b.dataset.motor = String(m.motor);
    const head = mk('span', 'av-card-head'), id = mk('span', 'av-card-id'), place = mk('span', 'av-card-place'), state = mk('span', 'av-card-state');
    head.append(id, place, state);
    const headline = mk('span', 'av-card-headline');
    const details = [mk('span', 'av-card-detail'), mk('span', 'av-card-detail'), mk('span', 'av-card-detail')];
    b.append(head, headline, ...details);
    b.addEventListener('click', () => onMotorTap(m.motor));
    layer.append(b);
    return { b, id, place, state, headline, details, sig: '' };
  });
  let hidden = false;

  function update(spec) {
    hidden = !!(spec && spec.hideLabels);
    layer.hidden = hidden;
    if (!spec || !Array.isArray(spec.motors)) return;
    for (const m of spec.motors) {
      const c = cards[m.motor]; if (!c || !m.card) continue;
      const k = m.card;
      const sig = JSON.stringify([k, m.status, !!m.focused, !!m.completed]);
      if (sig === c.sig) continue;
      c.sig = sig;
      setText(c.id, k.id); setText(c.place, k.place); setText(c.state, k.state); setText(c.headline, k.headline);
      c.details.forEach((d, i) => { setText(d, k.details[i] || ''); d.hidden = !k.details[i]; });
      c.b.dataset.tone = k.tone; c.b.dataset.status = m.status; c.b.dataset.focused = m.focused ? 'true' : 'false';
    }
  }
  function place(anchors) {
    const q = assignQuadrants(anchors);
    for (const m of MOTORS) { const c = cards[m.motor]; if (c.b.dataset.slot !== q[m.motor]) c.b.dataset.slot = q[m.motor]; }
  }
  function mode(width, height, viewportHeight) {
    const m = layoutModeFor(width, height, viewportHeight);
    if (layout.dataset.layout !== m.layout) layout.dataset.layout = m.layout;
    if (layout.dataset.size !== m.size) layout.dataset.size = m.size;
    return m;
  }
  // the card's centre in client pixels (tests and tap helpers); null while hidden or not laid out
  function centre(i) {
    const c = cards[i]; if (!c || hidden) return null;
    const r = c.b.getBoundingClientRect();
    return r.width && r.height ? { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null;
  }
  return { update, place, mode, centre, cards: () => cards.map((c) => c.b), destroy() { layer.remove(); } };
}
