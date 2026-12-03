// Flight Sensors / Receiver presentation parts (DOM). Lightweight inline SVG built with createElementNS; colours come from CSS tokens through the
// classes in sensors.css / receiver.css (no inline colours), every drawing is decorative (aria-hidden) and sits next to text that says the same thing.
import { el, icon } from '../preflight/ui-parts.js';
import { ROTATION_CUES, STICK_MODE_OPTIONS, altPhase, channelCarrier, parseStickMode, resultVisual, stateVisual, stickCue, tiltCue, tiltProgressItems } from './visual-model.js';

const NS = 'http://www.w3.org/2000/svg';
function svgEl(w, h, cls) {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', `0 0 ${w} ${h}`); s.setAttribute('class', `dv-svg ${cls || ''}`.trim()); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
  return s;
}
function add(parent, tag, attrs) { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); parent.append(n); return n; }
const arrowHead = (g, x, y, dir) => { // dir: 'up'|'down'|'left'|'right'
  const d = { up: `M${x - 5} ${y + 6}L${x} ${y}L${x + 5} ${y + 6}`, down: `M${x - 5} ${y - 6}L${x} ${y}L${x + 5} ${y - 6}`, left: `M${x + 6} ${y - 5}L${x} ${y}L${x + 6} ${y + 5}`, right: `M${x - 6} ${y - 5}L${x} ${y}L${x - 6} ${y + 5}` }[dir];
  add(g, 'path', { d, class: 'dv-stroke dv-accent' });
};

// ---- a small status chip: icon + word + tone (the word always carries the meaning)
export function toneChip(text, { icon: ic, tone = 'neutral', cls = '' } = {}) {
  const c = el('span', `dv-chip ${cls}`.trim()); c.dataset.tone = tone;
  if (ic) c.append(icon(ic));
  c.append(document.createTextNode(text));
  return c;
}
export function stateChip(state, labelOverride) { const v = stateVisual(state); return toneChip(labelOverride || v.label, { icon: v.icon, tone: v.tone }); }
export function resultChip(status, label) { const v = resultVisual(status); const c = toneChip(label || status, { icon: v.icon, tone: v.tone }); c.dataset.kind = v.kind; return c; }

// ---- metric card: label, value, optional sub-line; tone = icon + data-tone (never colour alone)
export function metricCard(label, value, { tone = 'neutral', icon: ic, sub, id } = {}) {
  const c = el('div', 'dv-metric'); c.dataset.tone = tone; if (id) c.id = id;
  const k = el('span', 'dv-metric-k'); if (ic) k.append(icon(ic)); k.append(document.createTextNode(label));
  c.append(k, el('span', 'dv-metric-v', value));
  if (sub) c.append(el('span', 'dv-metric-sub', sub));
  return c;
}
export function metricGrid(cards, { id, cls = '' } = {}) { const g = el('div', `dv-metric-grid ${cls}`.trim()); if (id) g.id = id; g.append(...cards); return g; }

// ---- accelerometer tilt cue (side view for pitch, front view for roll, flat for level). The tilted drawing shows the target; text repeats it.
export function tiltCueSvg(stepId) {
  const cue = tiltCue(stepId);
  const s = svgEl(120, 72, 'dv-tilt');
  add(s, 'line', { x1: 12, y1: 62, x2: 108, y2: 62, class: 'dv-ground' });
  const g = add(s, 'g', { transform: `rotate(${cue.tilt} 60 42)` });
  if (cue.view === 'side') {
    add(g, 'rect', { x: 28, y: 34, width: 64, height: 16, rx: 6, class: 'dv-body' });
    add(g, 'rect', { x: 82, y: 37, width: 14, height: 10, rx: 3, class: 'dv-nose' }); // the nose (front of the aircraft)
    add(g, 'circle', { cx: 44, cy: 56, r: 5, class: 'dv-motor' }); add(g, 'circle', { cx: 78, cy: 56, r: 5, class: 'dv-motor' });
  } else {
    add(g, 'rect', { x: 34, y: 36, width: 52, height: 12, rx: 5, class: 'dv-body' });
    add(g, 'circle', { cx: 28, cy: 34, r: 7, class: 'dv-motor' }); add(g, 'circle', { cx: 92, cy: 34, r: 7, class: 'dv-motor' });
  }
  if (cue.view === 'level') add(s, 'path', { d: 'M20 22h80M20 28h80', class: 'dv-stroke dv-muted dv-dash' });
  else if (cue.view === 'side') { add(s, 'path', { d: cue.tilt > 0 ? 'M96 24a40 40 0 0 1 8 22' : 'M96 52a40 40 0 0 0 8-22', class: 'dv-stroke dv-accent' }); arrowHead(s, 104, cue.tilt > 0 ? 46 : 30, cue.tilt > 0 ? 'down' : 'up'); }
  else { add(s, 'path', { d: cue.tilt > 0 ? 'M100 20a40 40 0 0 1 10 22' : 'M20 20a40 40 0 0 0-10 22', class: 'dv-stroke dv-accent' }); arrowHead(s, cue.tilt > 0 ? 110 : 10, 42, 'down'); }
  const t = el('span', 'dv-sr', cue.arrow);
  const wrap = el('div', 'dv-cue'); wrap.append(s, t); wrap.dataset.cue = stepId;
  return wrap;
}

// ---- guided tilt progress: one compact item per step (done / skipped / current / pending), word + icon
const PROG_ICON = { done: 'check', skipped: 'action', current: 'observe', pending: 'clock' };
const PROG_WORD = { done: 'Done', skipped: 'Skipped', current: 'Now', pending: 'To do' };
export function tiltProgress(steps, results, currentIndex) {
  const ol = el('ol', 'dv-progress'); ol.id = 'fs-tilt-progress'; ol.setAttribute('aria-label', 'Guided tilt progress');
  for (const it of tiltProgressItems(steps, results, currentIndex)) {
    const li = el('li', 'dv-prog-item'); li.dataset.state = it.state; li.dataset.step = it.id;
    if (it.state === 'current') li.setAttribute('aria-current', 'step');
    li.append(icon(PROG_ICON[it.state]), el('span', 'dv-prog-name', it.short), el('span', 'dv-prog-word', PROG_WORD[it.state]));
    ol.append(li);
  }
  return ol;
}

// ---- gyroscope rotation cues: roll / pitch / yaw, each a small drawing with its word
export function rotationCues() {
  const row = el('ul', 'dv-rotations'); row.id = 'fs-rotation-cues'; row.setAttribute('aria-label', 'Rotations to perform');
  for (const c of ROTATION_CUES) {
    const li = el('li', 'dv-rot'); li.dataset.axis = c.axis;
    const s = svgEl(64, 52, 'dv-rot-svg');
    if (c.view === 'front') { add(s, 'rect', { x: 18, y: 24, width: 28, height: 8, rx: 4, class: 'dv-body' }); add(s, 'path', { d: 'M12 18a24 24 0 0 1 40 0', class: 'dv-stroke dv-accent' }); arrowHead(s, 12, 20, 'down'); arrowHead(s, 52, 20, 'down'); }
    else if (c.view === 'side') { add(s, 'rect', { x: 14, y: 24, width: 36, height: 8, rx: 4, class: 'dv-body' }); add(s, 'rect', { x: 44, y: 26, width: 8, height: 4, rx: 2, class: 'dv-nose' }); add(s, 'path', { d: 'M54 12a26 26 0 0 1 4 24', class: 'dv-stroke dv-accent' }); arrowHead(s, 58, 38, 'down'); }
    else { add(s, 'rect', { x: 20, y: 22, width: 24, height: 10, rx: 4, class: 'dv-body' }); add(s, 'rect', { x: 40, y: 24, width: 8, height: 6, rx: 2, class: 'dv-nose' }); add(s, 'path', { d: 'M12 14a22 14 0 0 1 40 0', class: 'dv-stroke dv-accent' }); arrowHead(s, 52, 15, 'down'); }
    li.append(s, el('b', '', c.label), el('span', 'dv-rot-hint', c.hint));
    row.append(li);
  }
  return row;
}

// ---- altitude: a vertical reference illustration (ground, starting reference, aircraft marker, move arrow). Reported altitude is an estimate.
export function altitudeReference(phase) {
  const p = altPhase(phase);
  const s = svgEl(64, 120, 'dv-alt-svg');
  add(s, 'line', { x1: 8, y1: 108, x2: 56, y2: 108, class: 'dv-ground' });
  add(s, 'line', { x1: 8, y1: 88, x2: 56, y2: 88, class: 'dv-stroke dv-muted dv-dash' }); // the starting reference height
  add(s, 'line', { x1: 32, y1: 20, x2: 32, y2: 108, class: 'dv-stroke dv-muted' });
  const y = p.level ? 34 : 80;
  add(s, 'rect', { x: 20, y, width: 24, height: 8, rx: 4, class: 'dv-body' });
  add(s, 'circle', { cx: 18, cy: y + 2, r: 3, class: 'dv-motor' }); add(s, 'circle', { cx: 46, cy: y + 2, r: 3, class: 'dv-motor' });
  if (p.arrow === 'up') { add(s, 'line', { x1: 54, y1: 80, x2: 54, y2: 46, class: 'dv-stroke dv-accent' }); arrowHead(s, 54, 44, 'up'); }
  if (p.arrow === 'down') { add(s, 'line', { x1: 54, y1: 46, x2: 54, y2: 80, class: 'dv-stroke dv-accent' }); arrowHead(s, 54, 82, 'down'); }
  const wrap = el('div', 'dv-alt'); wrap.id = 'fs-alt-reference'; wrap.dataset.phase = phase;
  const phases = el('ol', 'dv-alt-phases'); phases.setAttribute('aria-label', 'Height exercise phases');
  for (const [key, n] of [['set-ref', '1 Reference'], ['raise', '2 Raise and hold'], ['lower', '3 Lower back']]) {
    const li = el('li', ''); li.dataset.phase = key; li.dataset.now = String(key === phase); if (key === phase) li.setAttribute('aria-current', 'step');
    li.append(icon(altPhase(key).icon), document.createTextNode(n)); phases.append(li);
  }
  wrap.append(s, phases);
  return wrap;
}

// ---- receiver: stylized transmitter for a guided stick check. Instructional only.
// It names a physical stick (left/right) ONLY when the user has stated their stick mode in this session; the flight controller never reports it.
// With no mode it shows the movement DIRECTION and the wording "the stick that controls <axis>", never a guessed stick.
export function transmitterCue({ axisKey, axisLabel, stickMode, channelMap, onMode }) {
  const mode = parseStickMode(stickMode === null || stickMode === undefined ? '' : String(stickMode));
  const cue = stickCue(axisKey, mode);
  const wrap = el('div', 'rx-tx'); wrap.id = 'rx-tx-cue'; wrap.dataset.axis = axisKey;
  if (!cue) return wrap;
  wrap.dataset.motion = cue.motion; wrap.dataset.stick = cue.stick || 'unknown';

  const s = svgEl(240, 120, 'rx-tx-svg');
  add(s, 'rect', { x: 8, y: 14, width: 224, height: 98, rx: 30, class: 'dv-body' });
  add(s, 'rect', { x: 96, y: 6, width: 48, height: 10, rx: 5, class: 'dv-motor' }); // antenna stub
  const wells = { left: 66, right: 174 };
  for (const side of ['left', 'right']) {
    const on = cue.stick === side;
    const cx = wells[side];
    add(s, 'circle', { cx, cy: 66, r: 28, class: on ? 'rx-tx-well rx-tx-on' : 'rx-tx-well' });
    if (on) {
      if (cue.motion === 'vertical') { add(s, 'line', { x1: cx, y1: 44, x2: cx, y2: 88, class: 'dv-stroke dv-accent' }); arrowHead(s, cx, 40, 'up'); arrowHead(s, cx, 92, 'down'); }
      else { add(s, 'line', { x1: cx - 22, y1: 66, x2: cx + 22, y2: 66, class: 'dv-stroke dv-accent' }); arrowHead(s, cx - 26, 66, 'left'); arrowHead(s, cx + 26, 66, 'right'); }
      add(s, 'circle', { cx, cy: 66, r: 7, class: 'dv-nose' });
    } else add(s, 'circle', { cx, cy: 66, r: 6, class: 'dv-motor' });
  }
  if (!cue.stickKnown) { // neutral: one direction marker between the sticks, no stick highlighted
    if (cue.motion === 'vertical') { add(s, 'line', { x1: 120, y1: 48, x2: 120, y2: 84, class: 'dv-stroke dv-accent' }); arrowHead(s, 120, 44, 'up'); arrowHead(s, 120, 88, 'down'); }
    else { add(s, 'line', { x1: 102, y1: 66, x2: 138, y2: 66, class: 'dv-stroke dv-accent' }); arrowHead(s, 98, 66, 'left'); arrowHead(s, 142, 66, 'right'); }
  }
  wrap.append(s);

  const lines = el('div', 'rx-tx-text');
  const stickName = cue.stickKnown ? `the ${cue.stick} stick` : `the stick that controls ${axisLabel}`;
  lines.append(el('p', 'rx-tx-line', `${axisLabel}: move ${stickName} ${cue.label}.`));
  if (!cue.stickKnown) lines.append(el('p', 'rx-tx-sub', 'Which physical stick that is depends on your transmitter’s stick mode, which the flight controller does not report. Choose your mode below to see the stick highlighted.'));
  const carrier = channelCarrier(channelMap, axisKey);
  if (carrier !== null) lines.append(el('p', 'rx-tx-sub', `Channel map${channelMap.orderString ? ` ${channelMap.orderString}` : ''}: ${axisLabel} is read from receiver input channel ${carrier}.`));
  wrap.append(lines);

  const lab = el('label', 'rx-tx-mode'); lab.append(el('span', '', 'Transmitter stick mode (optional, this session only)'));
  const sel = el('select'); sel.id = 'rx-stick-mode';
  for (const o of STICK_MODE_OPTIONS) { const op = el('option', '', o.label); op.value = o.value; if (o.value === (mode === null ? '' : String(mode))) op.selected = true; sel.append(op); }
  sel.addEventListener('change', () => { if (onMode) onMode(sel.value); });
  lab.append(sel);
  wrap.append(lab);
  return wrap;
}
