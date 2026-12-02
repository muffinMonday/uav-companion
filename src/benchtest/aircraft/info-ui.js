// Aircraft information panel: the persistent, compact panel under the workspace header. It is built once and updated in place (so an open
// "Aircraft details" section, the scroll position and focus survive the updates), from the data model in info-model.js. It never reads or
// writes the flight controller. Text goes in through textContent only.
import { el, icon } from '../../preflight/ui-parts.js';
import { buildAircraftInfo } from './info-model.js';
import { RETAIL_NOTE } from '../esc-ui.js';

const BADGE = { connected: ['Connected', 'ok'], last: ['Last connection', ''], reconnecting: ['Reconnecting', 'no'], none: ['Not connected', ''] };

export function createInfoPanel() {
  const root = el('section', 'dash-card dg-info'); root.id = 'bt-aircraft'; root.setAttribute('aria-label', 'Aircraft information');
  const head = el('div', 'dg-info-head');
  head.append(el('h2', 'section-title dg-info-title', 'Aircraft'));
  const badge = el('span', 'badge dg-info-badge'); badge.id = 'bt-aircraft-conn';
  head.append(badge);
  const note = el('p', 'hint dg-info-note'); note.id = 'bt-aircraft-note'; note.setAttribute('role', 'status');
  const dl = el('dl', 'dg-info-summary'); dl.id = 'bt-aircraft-summary';
  const more = el('details', 'dg-info-more'); more.id = 'bt-aircraft-more';
  more.append(el('summary', '', 'Aircraft details'));
  const body = el('div', 'dg-info-body'); more.append(body);
  root.append(head, note, dl, more);
  let sig = '';

  function render(m) {
    const s = JSON.stringify(m);
    if (s === sig) return;
    sig = s;
    root.dataset.conn = m.connection.kind; root.dataset.historical = m.historical ? 'true' : 'false';
    const [word, kind] = BADGE[m.connection.kind] || BADGE.none;
    badge.className = `badge dg-info-badge ${kind}`.trim(); badge.replaceChildren(icon(m.connection.kind === 'connected' ? 'usb' : 'clock'), document.createTextNode(word));
    note.textContent = m.connection.text;
    const show = m.hasIdentity || m.historical;
    dl.hidden = !show; more.hidden = !show;
    dl.replaceChildren();
    for (const [k, v] of m.summary) { const row = el('div', 'dg-info-row'); row.append(el('dt', '', k), el('dd', '', v)); dl.append(row); }
    body.replaceChildren();
    if (m.historical) body.append(el('p', 'hint', 'Historical: these values were read earlier and are not currently verified.'));
    for (const sec of m.sections) {
      const h = el('h3', 'dg-sub-title', sec.title); const d = el('dl', 'dg-readout');
      for (const [k, v] of sec.rows) d.append(el('dt', '', k), el('dd', '', v));
      body.append(h, d);
    }
    body.append(el('h3', 'dg-sub-title', 'ESCs (read only)'), el('p', 'hint', m.esc.text));
    if (m.esc.enabled) {
      const list = el('ul', 'dg-info-esc'); list.id = 'bt-aircraft-esc';
      for (const r of m.esc.rows) {
        const li = el('li', `dg-info-esc-row dg-esc-${r.state}`); li.dataset.channel = String(r.channel);
        const sub = r.state === 'identified' ? [r.family, r.version && 'v' + r.version].filter(Boolean).join(' ') : '';
        li.append(el('b', '', `ESC ${r.channel}`), document.createTextNode(` (${r.position}): ${r.text}${sub ? ' · ' + sub : ''}`));
        if (r.state === 'identified') {
          const d = el('details', 'dg-info-esc-more'); d.append(el('summary', '', 'Details'));
          const dd = el('dl', 'dg-readout');
          for (const [k, v] of [['Reported firmware', r.family || 'unavailable'], ['Firmware version', r.version || 'unavailable'], ['Firmware target', r.target || 'unavailable'], ['MCU family (as reported)', r.mcu || 'unavailable'], ['Signature', r.signature || 'unavailable']]) dd.append(el('dt', '', k), el('dd', '', v));
          d.append(dd); li.append(d);
        }
        list.append(li);
      }
      body.append(list, el('p', 'hint', RETAIL_NOTE));
    }
  }
  return { el: root, update(view) { render(buildAircraftInfo(view)); }, detailsOpen: () => more.open };
}
