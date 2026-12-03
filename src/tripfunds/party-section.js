// Trip Funds on a shared trip's own screens (src/party-ui.js hands them to src/trips-ui.js): on the trip's detail page the owner's "Enable Trip Funds" and, for
// every joined member, the manager, currency, the cash left in the fund and the button that opens the window (`fundsSection`); on each card of the Trips list a
// compact read-only line with the manager and the cash left, only for a trip whose fund is on (`fundsCard`). Phase 7 moved these out of the Party Members section.
// Both read the same per-trip summary cache, so a list of cards and the open detail page make one request per trip per 20 seconds at most, never one per repaint.
// Present only in a build made with VITE_TRIP_FUNDS=1; in any other build both are constants returning null and this file is dropped from the bundle. While the
// answer is loading or unavailable nothing pretends to be a balance. The database decides what each person can do; this only shows the result.
import { createTripFundsApi } from './api.js';
import { CURRENCIES, formatMinor } from './core.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const STALE_MS = 20000;
const cache = new Map();   // trip id -> { state: 'loading' | 'error' | 'ready', summary, at }
const choice = new Map();  // trip id -> { currency, manager } kept across repaints of the Party section
let api = null, apiFor = null;

/** The address of the Trip Funds window for a trip. */
export const fundsUrl = (tripId) => new URL(`trip-funds/?trip=${encodeURIComponent(tripId)}`, document.baseURI).href;

// A repaint of the trips screen can follow every answer; answers are merged into one repaint, and held back while someone is typing in a field.
let pinging = 0, latest = null;
function ping(fn, tries = 0) {
  latest = fn;
  if (pinging) return;
  pinging = setTimeout(function again() {
    pinging = 0;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '') && tries++ < 8) { pinging = setTimeout(again, 1500); return; }
    latest?.();
  }, 50);
}

/** The cache entry for a trip, started or refreshed (at most every STALE_MS, never twice at once). */
function ensure(client, trip, onChange) {
  if (apiFor !== client) { api = createTripFundsApi(client); apiFor = client; }
  const entry = cache.get(trip);
  const load = () => {
    const prev = cache.get(trip);
    cache.set(trip, { state: prev?.state === 'ready' ? 'ready' : 'loading', summary: prev?.summary, at: Date.now(), busy: true });
    api.summary(trip).then((s) => { const before = JSON.stringify(cache.get(trip)?.summary); cache.set(trip, { state: 'ready', summary: s, at: Date.now() }); if (before !== JSON.stringify(s) || prev?.state !== 'ready') ping(onChange); })
      .catch(() => { cache.set(trip, { state: 'error', summary: prev?.summary ?? null, at: Date.now() }); ping(onChange); }); // what was known stays known; it is marked unavailable
  };
  if (!entry || (!entry.busy && Date.now() - entry.at > STALE_MS)) { if (!entry || entry.state !== 'loading') load(); }
  return cache.get(trip);
}

function build({ client, trip, owner, members, onChange, inTab = false }) {
  const cur = ensure(client, trip, onChange);
  const box = el('div', 'tf-party'); box.dataset.tripFunds = trip;
  const s = cur?.summary;
  if (!cur || cur.state === 'loading') { box.append(el('small', 'hint', 'Trip Funds: checking…')); return box; }
  if (cur.state === 'error') { box.append(el('small', 'hint', 'Trip Funds is unavailable right now.')); return box; }
  if (!s.fund) {
    if (!owner) {
      if (!inTab) return null;
      box.append(el('p', 'hint', 'Trip Funds is not enabled for this trip yet. Only the trip owner can enable it.'));
      return box;
    }
    const c = choice.get(trip) ?? { currency: 'SGD', manager: '' };
    box.append(el('b', '', 'Trip Funds'), el('p', 'hint', 'Keep a shared record of money the party pays in and spends. Bookkeeping only: the app does not move or check any money. Everyone in the trip can read it.'));
    const cs = el('select'); cs.setAttribute('aria-label', 'Currency'); for (const k of CURRENCIES) { const o = el('option', '', k); o.value = k; cs.append(o); } cs.value = c.currency;
    const ms = el('select'); ms.setAttribute('aria-label', 'Fund manager');
    for (const m of members.filter((x) => x.status === 'joined')) { const o = el('option', '', m.display_name + (m.is_me ? ' (you)' : '')); o.value = m.member_id; ms.append(o); }
    ms.value = c.manager && [...ms.options].some((o) => o.value === c.manager) ? c.manager : (members.find((m) => m.is_me)?.member_id ?? ms.value);
    const keep = () => choice.set(trip, { currency: cs.value, manager: ms.value });
    cs.addEventListener('change', keep); ms.addEventListener('change', keep); keep();
    const err = el('small', 'hint'); err.setAttribute('role', 'status');
    const go = el('button', 'btn small primary', 'Enable Trip Funds'); go.type = 'button'; go.dataset.enableFunds = '1';
    go.addEventListener('click', async () => {
      if (!confirm(`Turn on Trip Funds in ${cs.value}? The currency cannot be changed later. The manager records spending and confirms money received.`)) return;
      go.disabled = true;
      try { cache.set(trip, { state: 'ready', summary: await api.enable(trip, cs.value, ms.value), at: Date.now() }); choice.delete(trip); onChange?.(); }
      catch (e) { err.textContent = String(e.message || e); go.disabled = false; }
    });
    const f1 = el('label', 'field'); f1.append(el('span', '', 'Currency'), cs); const f2 = el('label', 'field'); f2.append(el('span', '', 'Fund manager'), ms);
    box.append(f1, f2, go, ' ', err);
    return box;
  }
  const f = s.fund, mgr = f.members.find((m) => m.is_manager);
  box.append(el('b', '', 'Trip Funds'), el('small', 'hint', f.state === 'closed' ? ' · closed' : ''));
  const row = (a, b, id) => { const r = el('div', 'tf-kv'); const v = el('b', 'tf-kv-value tf-money', b); if (id) v.dataset.fund = id; r.append(el('span', 'tf-kv-label', a), v); return r; };
  box.append(row('Fund manager', mgr ? mgr.name + (mgr.is_me ? ' (you)' : '') : '—', 'manager'), row('Common fund remaining', formatMinor(f.cash_minor, f.currency), 'cash'));
  if (f.is_manager && f.pending_requests > 0) box.append(el('small', 'hint', `${f.pending_requests} open request${f.pending_requests === 1 ? '' : 's'} waiting for you.`));
  const open = el('a', 'btn small primary', 'Open Trip Funds ↗'); open.href = fundsUrl(trip); open.dataset.openFunds = '1'; open.rel = 'noopener';
  box.append(open);
  return box;
}

/** The compact read-only line on a trip's card in the Trips list: manager and cash left. Null unless the fund is on (and known to be: while the first answer is
 * loading, or failed with nothing known, there is no line). A fund the last refresh could not reach keeps its line, marked unavailable, with no figure. */
function card({ client, trip, onChange }) {
  const cur = ensure(client, trip, onChange);
  const f = cur?.summary?.fund;
  if (!f) return null;
  const mgr = f.members.find((m) => m.is_manager);
  const line = el('div', 'trip-card-sub tf-card-line'); line.dataset.tripFundsCard = trip;
  const lead = el('span', 'tf-card-lead', '💰 Trip Funds' + (f.state === 'closed' ? ' (closed)' : '')); line.append(lead);
  if (cur.state === 'error') { line.dataset.state = 'unavailable'; line.append(' · ', el('span', 'tf-card-part', 'unavailable right now')); return line; }
  const part = (label, value, id) => { const w = el('span', 'tf-card-part'); const b = el('b', id === 'cash' ? 'tf-money' : '', value); b.dataset.fund = id; w.append(label + ' ', b); return w; };
  line.dataset.state = cur.state === 'ready' ? 'ready' : 'refreshing';
  line.append(' · ', part('Manager', mgr ? mgr.name + (mgr.is_me ? ' (you)' : '') : '—', 'manager'), ' · ', part('Remaining', formatMinor(f.cash_minor, f.currency), 'cash'));
  return line;
}

const ON = import.meta.env.VITE_TRIP_FUNDS === '1';
/** `null`-returning in a build without Trip Funds. Otherwise an element for the trip's detail page (or null when there is nothing to show). */
export const fundsSection = ON ? build : () => null;
/** Same rule: the card line for the Trips list, or null. */
export const fundsCard = ON ? card : () => null;

/** Forget what was loaded (when someone signs out). */
export const clearFunds = () => { cache.clear(); choice.clear(); };
