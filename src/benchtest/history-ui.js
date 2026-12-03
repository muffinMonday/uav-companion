// Motor bench test: the saved-results history (user-facing workspace). Reads only the local store of
// ../aircraft-diag-data.js, groups results by the flight-controller identity (the temporary aircraft association) and renders each one
// with the same result view as a live result, as a timeline. Stored data is untrusted: every record is rendered inside its own
// try/catch and everything goes through el() and textContent.
import { deleteAll, listRecords } from '../aircraft-diag-data.js';
import { renderResult } from './result-ui.js';
import { DISCLAIMER, REMINDER } from './result.js';
import { sanitizeEscObservation } from '../fourway/scan-result.js';
import { sanitizeElectronics } from './electronics.js';
import { sanitizeCombined } from './combined.js';
import { button, el, emptyState } from '../preflight/ui-parts.js';
import { createAircraftViewer } from './aircraft/viewer.js';
import { buildSceneSpec } from './aircraft/scene-spec.js';
import { resolveSpin } from './aircraft/model.js';
import { motorDetail } from './aircraft/labels.js';

const text = (v, n = 80) => (typeof v === 'string' ? v.slice(0, n) : '');
const when = (iso) => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : text(iso, 24); };

// A stored record back into the shape the result view renders.
export function resultFromRecord(rec) {
  return {
    ...rec.result,
    reasons: Array.isArray(rec.result.reasons) ? rec.result.reasons : [], notes: Array.isArray(rec.result.notes) ? rec.result.notes : [],
    motors: rec.motors.map((m) => ({ ...m, hard: Array.isArray(m.hard) ? m.hard : [], gaps: Array.isArray(m.gaps) ? m.gaps : [], differences: Array.isArray(m.differences) ? m.differences : [], metrics: m.metrics && typeof m.metrics === 'object' ? m.metrics : null })),
    comparison: { classified: false, sharedCommand: null, reason: '', differences: [], ...(rec.comparison || {}) },
    range: rec.range, disclaimer: DISCLAIMER, reminder: REMINDER,
  };
}

// Records saved before the ESC scan existed carry the typed ESC family in their identity; newer ones carry the scanned observation instead.
export const aircraftLabel = (rec) => {
  const f = rec.firmware || {};
  return [text(f.variant, 8), text(f.firmware, 20), text(f.targetName, 24) && `${text(f.targetName, 24)}${f.boardId ? ' / ' + text(f.boardId, 8) : ''}`, f.escFamily && `ESC ${text(f.escFamily, 24)}`].filter(Boolean).join(' · ') || 'Unidentified aircraft';
};

export function latestRecord(storage) {
  const { records } = listRecords(storage);
  return records.length ? records[records.length - 1] : null;
}

// The saved motor results as the aircraft preview shows them. Only what the record holds is used: the status and the observed values of each motor.
// Direction, mounting and live readings are NOT stored with a result, so the drawing shows the direction as unknown, the mounting as the default, and
// nothing as live.
const SPEC_STATUS = Object.freeze({ completed: 'completed', difference: 'attention', inspect: 'attention', incomplete: 'incomplete' });
export function historicalSpec(rec) {
  const result = resultFromRecord(rec);
  const motors = result.motors.map((m) => ({ motor: m.motor, status: SPEC_STATUS[m.status] || 'idle', completed: m.status === 'completed' || m.status === 'difference' || m.status === 'inspect', attention: m.status === 'difference' || m.status === 'inspect' ? m.status : null, incomplete: m.status === 'incomplete' }));
  return { spec: buildSceneSpec({ motors, mounts: null, spin: resolveSpin(null, null), fc: null, telemetry: null, analysis: result }), result };
}

// The aircraft information stored with a result (firmware identity only; never the flight controller's UID, which is not stored at all).
function aircraftInfo(rec) {
  const f = rec.firmware || {};
  const dl = el('dl', 'dg-readout dg-hist-info');
  const row = (k, v) => { if (v) dl.append(el('dt', '', k), el('dd', '', v)); };
  row('Firmware', [text(f.variant, 8), text(f.firmware, 20)].filter(Boolean).join(' '));
  row('MSP API', text(f.api, 12));
  row('Board', [text(f.targetName, 24), f.boardId && text(f.boardId, 8)].filter(Boolean).join(' / '));
  row('Motor protocol', text(f.motorProtocol, 16));
  row('Firmware build', [text(f.buildDate, 11), text(f.buildTime, 8)].filter(Boolean).join(' '));
  return dl;
}

// One opened historical session: a banner that says what it is, the aircraft with each motor's saved result on it, the aircraft information that was
// saved, and (below, from the caller) the same result view as a live result. Read-only: it has no controller and no way to start anything.
function historicalBlock(rec, viewers) {
  const wrap = el('div', 'dg-hist-block');
  wrap.append(el('p', 'hint dg-hist-banner', 'Saved observation from ' + when(rec.savedAt) + '. It describes that session only, not the aircraft as it is now.'));
  wrap.append(aircraftInfo(rec));
  const host = el('div', 'av-host dg-hist-aircraft'); wrap.append(host);
  const detail = el('div', 'dg-viz-detail'); detail.hidden = true; wrap.append(detail);
  wrap.append(el('p', 'hint', 'Tap a motor to see what was saved for it. Rotation direction and mounting are not saved with a result, so the drawing does not claim them.'));
  let built = null;
  try { built = historicalSpec(rec); } catch { wrap.append(el('p', 'form-error', 'The aircraft view could not be built from this saved result.')); return wrap; }
  const showDetail = (m) => {
    const g = built.spec.motors[m]; const r = built.result.motors[m];
    detail.hidden = false; detail.replaceChildren();
    const head = el('div', 'dg-viz-detail-head'); head.append(el('b', '', 'Motor ' + g.number + ' (' + g.position + ') · saved result'), button('Close', () => { detail.hidden = true; }, { small: true }));
    const dl = el('dl', 'dg-readout dg-viz-detail-list');
    for (const [k, v] of motorDetail({ number: g.number, position: g.position, direction: null, source: 'unknown', mount: 'up', status: 'idle' }, {}, r && r.status !== 'not-run' ? r : null).filter(([k2]) => !/direction|Mounting|Position/i.test(k2))) dl.append(el('dt', '', k), el('dd', '', v));
    detail.append(head, dl);
  };
  const viewer = createAircraftViewer(host, { onMotorTap: showDetail }); host._viewer = viewer; // test access
  viewer.update(built.spec, null);
  viewers.add(viewer);
  return wrap;
}

// parent: element. Returns the section. Every aircraft view made for an opened session is destroyed with section._destroy().

export function drawHistory(parent, { storage } = {}) {
  const s = el('section', 'dash-card dg-section'); s.id = 'bt-sec-history'; s.dataset.kind = 'result';
  const viewers = new Set(); s._destroy = () => { for (const v of viewers) { try { v.destroy(); } catch { /* already gone */ } } viewers.clear(); };
  s.append(el('p', 'eyebrow', 'Saved results'), el('h2', 'section-title', 'Motor diagnostics history'));
  const { records, available } = listRecords(storage);
  if (!available) s.append(el('p', 'hint', 'This browser does not allow local storage, so no results can be kept or shown.'));
  else if (!records.length) s.append(emptyState({ id: 'bt-history-empty', title: 'No saved results yet', text: 'After a complete check you can save its result here, on this device only.' }));
  else {
    const groups = new Map();
    for (const r of [...records].reverse()) { const k = (r.association && typeof r.association.key === 'string' ? r.association.key : '?'); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    for (const [, list] of groups) {
      const g = el('div', 'dg-hist-group'); g.append(el('h3', '', aircraftLabel(list[0])));
      const tl = el('ol', 'dg-timeline');
      for (const r of list) {
        const li = el('li');
        const d = el('details', 'dg-card dg-hist-item'); d.dataset.recordId = text(r.id, 64);
        const sum = el('summary', ''); sum.append(el('strong', '', when(r.savedAt)), document.createTextNode(` — ${text(r.result.headline, 80) || 'Result'}`)); d.append(sum);
        let drawn = false;
        d.addEventListener('toggle', () => {
          if (!d.open || drawn) return; drawn = true;
          try { d.append(historicalBlock(r, viewers)); } catch { /* the aircraft view is an addition; the result below still shows */ }
          try { d.append(renderResult(resultFromRecord(r), false, sanitizeEscObservation(r.escObservation), { electronics: sanitizeElectronics(r.aircraftElectronics), combined: sanitizeCombined(r.combinedConfirmation) })); } catch { d.append(el('p', 'form-error', 'This saved result could not be displayed.')); }
        });
        li.append(d); tl.append(li);
      }
      g.append(tl); s.append(g);
    }
    s.append(el('p', 'hint', 'Saved results stay in this browser. They are not part of a trip export, sharing or sync. You can also delete them in Privacy, under Aircraft diagnostic data.'));
    s.append(button('Delete all saved results', () => { deleteAll(storage); s.replaceWith(drawHistory(document.createDocumentFragment(), { storage })); }, { id: 'btn-history-delete' }));
  }
  parent.append(s);
  return s;
}
