// Trip Funds inside the Party Members section of a shared trip (src/party-ui.js): the owner's "Enable Trip Funds", and for every joined member the
// manager, currency, the cash left in the fund and the button that opens the window. Present only in a build made with VITE_TRIP_FUNDS=1; in any other
// build `fundsSection` is a constant null and this file is dropped from the bundle. While the answer is loading or unavailable the section says so: it
// never shows a balance it does not have. The database decides what each person can do; this only shows the result.
import { createTripFundsApi } from './api.js';
import { CURRENCIES, formatMinor } from './core.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const STALE_MS = 20000;
const cache = new Map();   // trip id -> { state: 'loading' | 'error' | 'ready', summary, at }
const choice = new Map();  // trip id -> { currency, manager } kept across repaints of the Party section
let api = null, apiFor = null;

/** The address of the Trip Funds window for a trip. */
export const fundsUrl = (tripId) => new URL(`trip-funds/?trip=${encodeURIComponent(tripId)}`, document.baseURI).href;

function build({ client, trip, owner, members, onChange }) {
  if (apiFor !== client) { api = createTripFundsApi(client); apiFor = client; }
  const entry = cache.get(trip);
  const load = () => {
    const prev = cache.get(trip);
    cache.set(trip, { state: prev?.state === 'ready' ? 'ready' : 'loading', summary: prev?.summary, at: Date.now(), busy: true });
    api.summary(trip).then((s) => { const before = JSON.stringify(cache.get(trip)?.summary); cache.set(trip, { state: 'ready', summary: s, at: Date.now() }); if (before !== JSON.stringify(s) || prev?.state !== 'ready') onChange?.(); })
      .catch(() => { cache.set(trip, { state: 'error', summary: null, at: Date.now() }); onChange?.(); });
  };
  if (!entry || (!entry.busy && Date.now() - entry.at > STALE_MS)) { if (!entry || entry.state !== 'loading') load(); }

  const box = el('div', 'tf-party'); box.dataset.tripFunds = trip;
  const cur = cache.get(trip);
  const s = cur?.summary;
  if (!cur || cur.state === 'loading') { box.append(el('small', 'hint', 'Trip Funds: checking…')); return box; }
  if (cur.state === 'error') { box.append(el('small', 'hint', 'Trip Funds is unavailable right now.')); return box; }
  if (!s.fund) {
    if (!owner) return null;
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
  const row = (a, b, id) => { const r = el('div', 'tf-row'); const v = el('b', 'tf-money', b); if (id) v.dataset.fund = id; r.append(el('span', '', a), v); return r; };
  box.append(row('Fund manager', mgr ? mgr.name + (mgr.is_me ? ' (you)' : '') : '—', 'manager'), row('Common fund remaining', formatMinor(f.cash_minor, f.currency), 'cash'));
  if (f.is_manager && f.pending_requests > 0) box.append(el('small', 'hint', `${f.pending_requests} open request${f.pending_requests === 1 ? '' : 's'} waiting for you.`));
  const open = el('a', 'btn small primary', 'Open Trip Funds ↗'); open.href = fundsUrl(trip); open.dataset.openFunds = '1'; open.rel = 'noopener';
  box.append(open);
  return box;
}

/** `null` in a build without Trip Funds. Otherwise an element for the trip (or null when there is nothing to show). */
export const fundsSection = import.meta.env.VITE_TRIP_FUNDS === '1' ? build : () => null;

/** Forget what was loaded (when someone signs out). */
export const clearFunds = () => { cache.clear(); choice.clear(); };
