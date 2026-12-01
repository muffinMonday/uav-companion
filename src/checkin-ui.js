// Check-in in the panel: the position watcher (opt-in, only while the panel shows markers) and the little control at the right of a marker row.
// The position never leaves the browser. See privacy.js (checkIn) and checkin.js for the rules.
import { log } from './log.js';
import { getPrivacy, onPrivacyChange } from './privacy.js';
import { checkinState, checkinTitle, checkinLabel } from './checkin.js';
import { getDistanceSettings } from './units.js';
import { fmtDistance } from './distance.js';

// Before: a map pin with a tick (outline, in the accent colour). After: a filled check-circle (green). Built from constants only.
const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6-5.4-6-10a6 6 0 0 1 12 0c0 4.6-6 10-6 10z"/><path d="M9.2 10.8l2 2 3.6-3.8"/></svg>';
const DONE_ICON = '<svg class="ci-filled" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M7.5 12.4l3 3 6-6.4"/></svg>';
const SPIN_ICON = '<svg class="ci-spin" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9"/></svg>';

/** The green "Checked in" indicator (not a control). `text` is the visible word; `label` the accessible name; `title` the tooltip. */
export function checkedBadge({ text = 'Checked in', label = 'Checked in', title = '', pop = false } = {}) {
  const b = el('span', 'checkin-done' + (pop ? ' pop' : '')); b.setAttribute('role', 'img'); b.setAttribute('aria-label', label); if (title) b.title = title;
  b.innerHTML = DONE_ICON; // built from a constant only
  b.append(el('span', 'ci-text', text));
  return b;
}
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

export function createCheckin({ store, panel, toast }) {
  let fix = null, watchId = null, status = 'off'; // off | waiting | ready | denied | unavailable
  let shared = null;                               // the marker photo journal's hook (only in a build with VITE_MARKER_PHOTOS=1): { handles(item), done(id), record(item, fix) -> Promise<{ ok, at?, message? }> }
  const pending = new Set();                       // markers whose shared check-in is on its way to the server
  const notes = new Map();                         // marker id -> what the server said about XP for this device's shared check-in (tooltip and window line)
  const subs = new Set();
  const bound = new Map(); // namespace -> Set of refresh functions of the cells now on screen
  const emit = () => { for (const fn of subs) { try { fn(); } catch (e) { log.error('checkin', 'a listener failed', e); } } for (const set of bound.values()) for (const fn of set) fn(); };

  const enabled = () => !!getPrivacy().checkIn;
  const extra = []; // other screens that show check-in buttons (the dashboard)
  const panelShows = () => panel.isOpen() && ['poi', 'trips'].includes(panel.getTab());
  const wanted = () => enabled() && status !== 'denied' && status !== 'unavailable' && !document.hidden && (panelShows() || extra.some((fn) => fn()));

  function stop() {
    if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
    fix = null;
    if (status === 'waiting' || status === 'ready') status = 'off';
  }
  function start() {
    if (!navigator.geolocation) { status = 'unavailable'; return; }
    status = 'waiting';
    watchId = navigator.geolocation.watchPosition(
      (pos) => { fix = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy, t: pos.timestamp }; status = 'ready'; emit(); },
      (err) => {
        if (err.code === 1) { stop(); status = 'denied'; toast?.('Location is blocked for this page, so check-in cannot work. Allow it in the browser settings.', 7000); emit(); }
        // a timeout or a lost signal: keep the last position and keep trying
      },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 },
    );
  }
  function sync() {
    const want = wanted();
    if (want && watchId === null) start();
    else if (!want && watchId !== null) stop();
    emit();
  }
  onPrivacyChange(() => { if (status === 'denied' || status === 'unavailable') status = 'off'; sync(); });
  document.addEventListener('visibilitychange', sync);
  panel.onChange?.(sync);
  sync();

  return {
    enabled,
    /** What this position says about a marker, with the watcher's status. */
    state: (item) => ({ ...checkinState(fix, item), status }),
    /** Shared-trip markers check in on the SERVER (permanent, no Clear); everything else is the personal, local check-in as before. */
    setShared(hook) { shared = hook; emit(); },
    isShared: (item) => !!shared?.handles(item),
    sharedDone: (id) => !!shared?.done(id),
    isPending: (id) => pending.has(id),
    note: (id) => notes.get(id) ?? '',
    /** Why the button is not available (or what it does), in words; also shown as a message when a person taps the unavailable button. */
    explain: (item) => checkinTitle({ ...checkinState(fix, item) }, getDistanceSettings().units, status),
    notify: (message) => toast?.(message, 6000),
    /** Saves a check-in on the marker if the position allows it. Returns true if it did (for a shared marker: true once the request has started). */
    record(id) {
      const item = store.get(id);
      if (!item || item.type === 'residence' || !fix) return false;
      if (!checkinState(fix, item).can) return false;
      if (shared?.handles(item)) {
        if (shared.done(id)) return false; // a shared check-in is permanent: a second one is never sent (the server refuses it too)
        if (pending.has(id)) return true;
        const sent = { ...fix };
        pending.add(id); emit();
        shared.record(item, sent).then((r) => {
          pending.delete(id);
          if (r?.ok) { if (r.note) notes.set(id, r.note); store.update(id, { checkin: { at: r.at || new Date().toISOString(), lat: sent.lat, lon: sent.lon, acc: Math.round(sent.accuracy) } }); }
          else toast?.(r?.message || 'The check-in could not be recorded. Try again.', 6000);
          emit();
        }, () => { pending.delete(id); toast?.('The check-in could not be recorded. Try again.', 6000); emit(); });
        return true;
      }
      return !!store.update(id, { checkin: { at: new Date().toISOString(), lat: fix.lat, lon: fix.lon, acc: Math.round(fix.accuracy) } }).item;
    },
    clear(id) { const it = store.get(id); if (it && shared?.handles(it)) return false; return !!store.update(id, { checkin: null }).item; }, // a shared check-in is permanent
    onChange(fn) { subs.add(fn); },
    /** Another screen that shows check-in buttons says when it is on show (fn returns true), and calls sync() when that changes. */
    also(fn) { extra.push(fn); },
    sync,
    /** Cells register to be refreshed on every new position; a screen unbinds its namespace before it redraws. */
    bind(ns, fn) { if (!bound.has(ns)) bound.set(ns, new Set()); bound.get(ns).add(fn); },
    unbind(ns) { bound.delete(ns); },
  };
}

/**
 * The control for one marker, to sit at the right of its row: "Check in" (disabled until you are close), or what was recorded and a small
 * button to clear it. Returns null when there is nothing to show (check-in is off and the marker has no check-in, or it is the Home marker).
 */
export function checkinCell({ cin, store, id, ns }) {
  const first = store.get(id);
  if (!first || first.type === 'residence' || (!cin.enabled() && !first.checkin)) return null;
  const wrap = el('span', 'checkin');
  let shape = null, btn = null, label = null;
  const paint = () => {
    const it = store.get(id);
    if (!it) return;
    const units = getDistanceSettings().units;
    const sharedMarker = cin.isShared(it);
    if (sharedMarker ? cin.sharedDone(id) : it.checkin) {
      const when = it.checkin?.at ?? 'shared';
      if (shape !== 'done:' + when) {
        shape = 'done:' + when;
        wrap.replaceChildren();
        // A green "Checked in" pill with a filled check-circle: not a control. The time is in the tooltip and in the marker window, where a private check-in can also be cleared.
        const pop = !!it.checkin && Date.now() - Date.parse(it.checkin.at) < 3000; // just recorded: a short pop
        let done;
        if (sharedMarker || !it.checkin) { // a shared check-in is the party's record: permanent, and no position is shown
          const note = cin.note(id);
          done = checkedBadge({ label: 'Checked in with the party', title: 'Checked in with the party. This check-in is permanent.' + (note ? ' ' + note : ''), pop });
        } else {
          const from = it.checkin.acc !== undefined ? ` (GPS accuracy about ${fmtDistance(it.checkin.acc, units)})` : '';
          done = checkedBadge({ label: 'Checked in ' + checkinLabel(it.checkin), title: `Checked in ${checkinLabel(it.checkin)} at ${it.checkin.lat.toFixed(5)}, ${it.checkin.lon.toFixed(5)}${from}`, pop });
        }
        wrap.append(done);
        btn = null; label = null;
      }
      return;
    }
    const st = cin.state(it);
    const busy = cin.isPending(id);
    if (shape !== 'button') {
      shape = 'button';
      wrap.replaceChildren();
      // A pill in the accent colour: the pin-with-tick icon and the words "Check in". Filled when you are close enough, outlined when not.
      btn = el('button', 'checkin-btn'); btn.type = 'button';
      btn.innerHTML = ICON; // built from a constant only
      label = el('span', 'ci-text', 'Check in'); btn.append(label);
      btn.setAttribute('aria-label', 'Check in at ' + it.name);
      // aria-disabled, not disabled: it stays focusable and a tap says why it is not available (a disabled button is silent on a phone)
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (btn.getAttribute('aria-busy') === 'true') return;
        if (btn.getAttribute('aria-disabled') === 'true') { const cur = store.get(id); if (cur) cin.notify(cin.explain(cur)); return; }
        cin.record(id);
      });
      wrap.append(btn);
    }
    btn.setAttribute('aria-disabled', String(!st.can || busy));
    btn.setAttribute('aria-busy', String(busy));
    btn.classList.toggle('near', st.can && !busy); // within reach: the filled state
    btn.classList.toggle('pending', busy);
    const icon = btn.querySelector('svg');
    if (icon.classList.contains('ci-spin') !== busy) icon.outerHTML = busy ? SPIN_ICON : ICON;
    label.textContent = busy ? 'Checking in…' : 'Check in';
    btn.title = busy ? 'Sending your check-in to the party…' : checkinTitle(st, units, st.status);
  };
  paint();
  cin.bind(ns, paint);
  return wrap;
}

/**
 * The line in a marker's window that says when it was checked in, with a small ✕ to clear it (it asks first: the second press clears).
 * Returns null when the marker has no check-in. The line removes itself once cleared.
 */
export function checkinStamp({ cin, store, id }) {
  const it = store.get(id);
  const sharedMarker = it && cin.isShared(it);
  if (sharedMarker ? !cin.sharedDone(id) : !it?.checkin) return null;
  if (sharedMarker) {
    const line = el('div', 'pop-checkin');
    line.append(checkedBadge({ text: 'Checked in with the party' + (it.checkin ? ' ' + checkinLabel(it.checkin) : '') + ' (permanent)', label: 'Checked in with the party, permanent' }));
    const note = cin.note(id); if (note) line.append(el('span', 'ci-note', note));
    return line;
  }
  const line = el('div', 'pop-checkin');
  line.append(checkedBadge({ text: 'Checked in ' + checkinLabel(it.checkin), label: 'Checked in ' + checkinLabel(it.checkin) }), ' ');
  const clear = el('button', 'icon-btn checkin-clear', '✕'); clear.type = 'button';
  clear.setAttribute('aria-label', 'Clear the check-in of ' + it.name); clear.title = 'Clear this check-in';
  let armed = null;
  clear.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!armed) { clear.textContent = 'Clear?'; clear.classList.add('armed'); armed = setTimeout(() => { clear.textContent = '✕'; clear.classList.remove('armed'); armed = null; }, 4000); return; }
    clearTimeout(armed);
    if (cin.clear(id)) line.remove();
  });
  line.append(clear);
  return line;
}
