// Trip Funds window: overview, requests, expenditure, ledger and settings for one shared trip. Bookkeeping only: nothing here moves or verifies money.
// All data comes from the database through `api` (api.js) and is never stored on the device. What a person sees is decided by the summary the server
// returns; the server checks every action again. Built once: only the data areas are repainted on a refresh, and never while a field inside them has
// focus, so a phone keyboard opening (a window resize) cannot destroy what someone is typing. DOM is built with el()/textContent only.
import { parseAmount, formatMinor, minorToInput, splitExpense, redistribute, evenWeights, expenseProblem, abilities, newKey, CURRENCIES } from './core.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const btn = (text, cls = 'btn', onClick) => { const b = el('button', cls, text); b.type = 'button'; if (onClick) b.addEventListener('click', onClick); return b; };
const field = (label, input, id) => { const f = el('div', 'field'); const l = el('label', '', label); input.id = id; l.htmlFor = id; f.append(l, input); return f; };
const input = (type = 'text', attrs = {}) => { const i = el('input'); i.type = type; for (const [k, v] of Object.entries(attrs)) i.setAttribute(k, v); return i; };
const when = (iso) => { try { return new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); } catch { return ''; } };
const TABS = [['overview', 'Overview'], ['requests', 'Requests'], ['expense', 'Expenditure'], ['ledger', 'Ledger'], ['settings', 'Settings']];
const POLL_MS = 15000;

export function mountTripFunds({ root, api, tripId, tripName = '', poll = true, onAccessLost = () => {}, onBack = null }) {
  let summary = null, activity = { transactions: [], requests: [], has_more: false }, tab = 'overview', busy = false, rev = null, destroyed = false, timer = null, members = [];
  const keys = new Map(); // one idempotency key per attempt, kept until it succeeds or the inputs change
  const cur = () => summary?.fund?.currency ?? '';
  const fmt = (n) => formatMinor(n, cur());
  const ab = () => abilities(summary);

  // ---------- shell (built once)
  const shell = el('div', 'tf');
  const head = el('div', 'tf-head');
  if (onBack) head.append(btn('← Back', 'btn small', onBack));
  const title = el('h1', 'tf-title', 'Trip Funds'); head.append(title);
  const sub = el('p', 'hint tf-sub', tripName ? `${tripName}` : ''); sub.id = 'tf-trip';
  const notice = el('p', 'hint tf-notice', 'Bookkeeping only. This app records who paid in and what was spent; it does not move, hold or check any money. The ledger is shared with everyone in the trip.');
  const nav = el('div', 'tf-tabs'); nav.setAttribute('role', 'tablist'); nav.setAttribute('aria-label', 'Trip Funds sections');
  const status = el('p', 'hint tf-status'); status.setAttribute('role', 'status'); status.id = 'tf-status';
  const alertBox = el('p', 'tf-alert'); alertBox.setAttribute('role', 'alert'); alertBox.id = 'tf-alert'; alertBox.hidden = true;
  const pages = {};
  const tabBtns = {};
  for (const [id, label] of TABS) {
    const b = btn(label, 'btn tf-tab', () => show(id)); b.setAttribute('role', 'tab'); b.dataset.tab = id; b.id = 'tf-tab-' + id; tabBtns[id] = b; nav.append(b);
    const p = el('section', 'tf-page'); p.id = 'tf-page-' + id; p.setAttribute('role', 'tabpanel'); p.setAttribute('aria-labelledby', 'tf-tab-' + id); p.hidden = true; pages[id] = p;
  }
  const loading = el('p', 'hint', 'Loading…'); loading.id = 'tf-loading';
  const body = el('div', 'tf-body'); body.hidden = true;
  body.append(nav, ...Object.values(pages));
  shell.append(head, sub, notice, status, alertBox, loading, body);
  root.replaceChildren(shell);

  const say = (t, err = false) => { if (err) { alertBox.textContent = t; alertBox.hidden = !t; status.textContent = ''; } else { status.textContent = t || ''; alertBox.hidden = true; alertBox.textContent = ''; } };
  const focused = (node) => node.contains(document.activeElement) && document.activeElement !== node && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);

  /** Runs an action: one at a time, with the buttons off, the server's own message on failure, and a refresh after. */
  async function run(fn, okText) {
    if (busy || destroyed) return false;
    busy = true; shell.classList.add('is-busy'); say('Working…');
    try { await fn(); say(okText || ''); return true; }
    catch (e) { if (isGone(e)) return false; say(String(e.message || e), true); return false; }
    finally { busy = false; shell.classList.remove('is-busy'); if (!destroyed) await refresh(true); }
  }
  const isGone = (e) => { if (/trip not found|not signed in/i.test(String(e.message || e))) { lost(String(e.message || e)); return true; } return false; };
  function lost(reason) {
    destroy();
    const p = el('p', 'tf-gone', /not signed in/i.test(reason) ? 'You are signed out. Sign in again to see this fund.' : 'You no longer have access to this trip\'s fund.');
    p.id = 'tf-gone'; p.setAttribute('role', 'alert');
    root.replaceChildren(p); onAccessLost(reason);
  }

  /** An inline "are you sure" next to the action. Resolves true on Confirm. */
  function ask(host, text, confirmLabel, extra = null) {
    return new Promise((resolve) => {
      host.querySelector('.tf-confirm')?.remove();
      const box = el('div', 'tf-confirm'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Please confirm');
      const msg = el('p', '', text); const row = el('div', 'btn-row');
      const done = (v) => { box.remove(); resolve(v); };
      const yes = btn(confirmLabel, 'btn primary', () => done(true)), no = btn('Cancel', 'btn', () => done(false));
      box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } });
      row.append(yes, no); box.append(msg); if (extra) box.append(extra); box.append(row); host.append(box); yes.focus();
    });
  }

  // ---------- overview
  const ov = pages.overview;
  const ovCash = el('div', 'tf-big'); ovCash.id = 'tf-cash';
  const ovTotals = el('small', 'hint'); ovTotals.id = 'tf-totals';
  const ovMembers = el('div', 'tf-list'); ovMembers.id = 'tf-members';
  const ovRecent = el('div', 'tf-list'); ovRecent.id = 'tf-recent';
  const ovMsg = el('p', 'hint tf-recon'); ovMsg.id = 'tf-recon';
  const ovActions = el('div', 'btn-row');
  const goExpense = btn('Record expenditure', 'btn', () => show('expense')), goRequest = btn('Request or offer funds', 'btn', () => show('requests'));
  ovActions.append(goExpense, goRequest);
  const cashCard = el('div', 'card tf-card'); cashCard.append(el('small', 'hint', 'Available common fund'), ovCash, ovTotals, ovMsg);
  ov.append(cashCard, ovActions, el('h2', 'tf-h', 'Member balances'), ovMembers, el('h2', 'tf-h', 'Recent activity'), ovRecent);

  const entryRow = (title, detail, value, cls = '') => {
    const r = el('div', 'tf-row'); const l = el('div', 'tf-row-main'); l.append(el('b', '', title)); if (detail) l.append(el('div', 'hint', detail));
    const v = el('b', 'tf-money ' + cls, value); r.append(l, v); return r;
  };
  function paintOverview() {
    const f = summary.fund;
    ovCash.textContent = fmt(f.cash_minor);
    ovTotals.textContent = `Paid in ${fmt(f.contributed_minor)} · Spent ${fmt(f.spent_minor)}${f.state === 'closed' ? ' · Closed' : ''}`;
    ovMembers.replaceChildren(...f.members.map((m) => {
      const tags = [m.is_me ? 'you' : '', m.is_manager ? 'manager' : '', m.joined ? '' : 'left the trip'].filter(Boolean).join(' · ');
      const r = entryRow(m.name + (tags ? ` (${tags})` : ''), `Paid in ${fmt(m.contributed_minor)} · Share of spending ${fmt(m.allocated_minor)}`, fmt(m.net_minor), m.net_minor < 0 ? 'neg' : m.net_minor > 0 ? 'pos' : '');
      r.dataset.participant = m.participant_id; return r;
    }));
    ovRecent.replaceChildren(...(activity.transactions.slice(0, 3).map((t) => txRow(t, false))), ...(activity.transactions.length ? [] : [el('p', 'hint', 'No activity yet.')]));
    const a = ab(); goExpense.hidden = !a.canManage; goRequest.hidden = !a.canRequest;
  }

  // ---------- requests
  const rq = pages.requests;
  const rqForm = el('div', 'card tf-card'); rqForm.id = 'tf-request-form';
  const rqIntro = el('p', 'hint'); const rqTarget = el('select'); const rqAmount = input('text', { inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00' }); const rqNote = input('text', { maxlength: '200' });
  const rqTargetField = field('Ask this member', rqTarget, 'tf-req-member'); const rqSend = btn('Send request', 'btn primary');
  const rqErr = el('p', 'tf-field-error'); rqErr.id = 'tf-req-error'; rqErr.setAttribute('role', 'status');
  const rqAmountLabel = field('Amount', rqAmount, 'tf-req-amount');
  rqForm.append(rqIntro, rqTargetField, rqAmountLabel, field('Note (optional)', rqNote, 'tf-req-note'), rqErr, rqSend, el('p', 'hint', 'A request changes no balance. Only the fund manager can post a contribution, after confirming the money was actually received outside this app.'));
  const rqList = el('div', 'tf-list'); rqList.id = 'tf-request-list';
  rq.append(el('h2', 'tf-h', 'Funding requests'), rqForm, rqList);
  for (const i of [rqAmount, rqNote, rqTarget]) i.addEventListener('input', () => { keys.delete('request'); rqErr.textContent = ''; });
  rqSend.addEventListener('click', async () => {
    const amount = parseAmount(rqAmount.value);
    if (!Number.isInteger(amount) || amount <= 0) { rqErr.textContent = 'Enter an amount above zero, with at most two decimals.'; rqAmount.focus(); return; }
    const target = ab().canManage ? rqTarget.value || null : null;
    if (ab().canManage && !target) { rqErr.textContent = 'Choose a member.'; return; }
    if (!keys.has('request')) keys.set('request', newKey());
    const ok = await run(() => api.request(tripId, target, amount, rqNote.value.trim(), keys.get('request')), 'Request sent.');
    if (ok) { keys.delete('request'); rqAmount.value = ''; rqNote.value = ''; }
  });
  function paintRequests() {
    const f = summary.fund, a = ab();
    rqForm.hidden = !a.canRequest;
    rqIntro.textContent = a.canManage ? 'Ask a member to pay in, or record a deposit of your own.' : 'Offer a deposit you have paid to the fund manager. They confirm when they have received it.';
    rqSend.textContent = a.canManage ? 'Send request' : 'Offer deposit';
    rqTargetField.hidden = !a.canManage;
    if (!focused(rqForm)) {
      const want = f.members.filter((m) => m.joined).map((m) => [m.participant_id, m.is_me ? 'Myself (record my own deposit)' : m.name]);
      const have = [...rqTarget.options].map((o) => o.value + '|' + o.textContent).join();
      if (have !== want.map(([v, t]) => v + '|' + t).join()) { const keep = rqTarget.value; rqTarget.replaceChildren(...want.map(([v, t]) => { const o = el('option', '', t); o.value = v; return o; })); if (want.some(([v]) => v === keep)) rqTarget.value = keep; else { const other = f.members.find((m) => m.joined && !m.is_me); if (other) rqTarget.value = other.participant_id; } }
    }
    const rows = activity.requests.map((r) => {
      const mineAsker = f.members.find((m) => m.participant_id === r.requester.participant_id)?.is_me, mineMember = f.members.find((m) => m.participant_id === r.member.participant_id)?.is_me;
      const block = el('div', 'tf-req'); block.dataset.request = r.id; block.dataset.status = r.status;
      const text = r.direction === 'manager_to_member' ? `${r.requester.name} asks ${r.member.name} to contribute` : `${r.member.name} offers a deposit`;
      block.append(entryRow(`${fmt(r.amount_minor)} · ${text}`, [r.note, when(r.created_at)].filter(Boolean).join(' · '), r.status, 'tf-status-' + r.status));
      if (r.acknowledged_at && r.status === 'pending') block.append(el('small', 'hint', `${r.member.name} has seen this request.`));
      if (r.status === 'pending' && a.active) {
        const row = el('div', 'btn-row');
        if (a.canManage) {
          row.append(btn('Confirm received', 'btn primary', async () => {
            const self = f.members.find((m) => m.participant_id === r.member.participant_id)?.is_manager;
            const ok = await ask(block, `Confirm that you have received ${fmt(r.amount_minor)} from ${r.member.name}${self ? ' (your own deposit: it will be marked self-confirmed)' : ''}? This adds it to the fund and to their balance. It cannot be edited, only reversed.`, 'Confirm received');
            if (!ok) return;
            const k = keys.get(r.id) ?? newKey(); keys.set(r.id, k);
            if (await run(() => api.resolve(r.id, 'approve', k), 'Contribution recorded.')) keys.delete(r.id);
          }), btn('Reject', 'btn', () => run(() => api.resolve(r.id, 'reject', newKey()), 'Request rejected.')));
        }
        if (mineAsker) row.append(btn('Cancel request', 'btn', () => run(() => api.resolve(r.id, 'cancel', newKey()), 'Request cancelled.')));
        if (mineMember && r.direction === 'manager_to_member' && !r.acknowledged_at) row.append(btn('I have seen this', 'btn', () => run(() => api.acknowledge(r.id), 'Acknowledged. No money has moved.')));
        if (row.children.length) block.append(row);
      }
      return block;
    });
    rqList.replaceChildren(...rows, ...(rows.length ? [] : [el('p', 'hint', 'No requests yet.')]));
  }

  // ---------- expenditure
  const ex = pages.expense;
  const exDesc = input('text', { maxlength: '120' }), exAmount = input('text', { inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00' }), exDate = input('date');
  const exMode = el('select'); for (const [v, t] of [['equal', 'Equal'], ['manual', 'Manual amounts'], ['weights', 'Proportional sliders']]) { const o = el('option', '', t); o.value = v; exMode.append(o); }
  const exRows = el('div', 'tf-alloc'); exRows.id = 'tf-alloc';
  const exSum = el('div', 'tf-row'); const exSumVal = el('b', 'tf-money'); exSumVal.id = 'tf-allocated'; exSum.append(el('b', '', 'Allocated'), exSumVal);
  const exErr = el('p', 'tf-field-error'); exErr.id = 'tf-exp-error'; exErr.setAttribute('role', 'status');
  const exPost = btn('Review and record', 'btn primary'); exPost.id = 'tf-exp-post';
  const exOnly = el('p', 'hint', 'Only the fund manager records expenditure.'); exOnly.id = 'tf-exp-only';
  const exForm = el('div', 'card tf-card'); exForm.id = 'tf-expense-form';
  exForm.append(field('Description', exDesc, 'tf-exp-desc'), field('Amount', exAmount, 'tf-exp-amount'), field('Date', exDate, 'tf-exp-date'), field('Split method', exMode, 'tf-exp-mode'),
    el('p', 'hint', 'Choose who shares it. Everyone is included by default. Shares are worked out again on the server in whole cents.'), exRows, exSum, exErr, exPost);
  ex.append(el('h2', 'tf-h', 'Record expenditure'), exOnly, exForm);
  const inc = new Map(), manual = new Map(), weights = new Map(); let exSig = '';
  const joinedMembers = () => summary.fund.members.filter((m) => m.joined);
  function exItems() {
    const list = joinedMembers().filter((m) => inc.get(m.participant_id) !== false), mode = exMode.value;
    return list.map((m) => ({ id: m.participant_id, name: m.name, ...(mode === 'manual' ? { amount: (manual.get(m.participant_id) ?? '') === '' ? 0 : parseAmount(manual.get(m.participant_id)) } : {}), ...(mode === 'weights' ? { weight: weights.get(m.participant_id) ?? 0 } : {}) }));
  }
  function exCompute() {
    const amount = parseAmount(exAmount.value), items = exItems(), split = splitExpense(amount, exMode.value, items);
    return { amount, items, split, problem: expenseProblem({ description: exDesc.value, amount, split, cash: summary.fund.cash_minor }) };
  }
  function exPaint(rebuild) {
    const all = joinedMembers();
    if (rebuild) {
      exRows.replaceChildren(...all.map((m) => {
        const id = m.participant_id, row = el('div', 'tf-alloc-row'); row.dataset.participant = id;
        const cb = input('checkbox'); cb.checked = inc.get(id) !== false; cb.setAttribute('aria-label', 'Include ' + m.name); cb.addEventListener('change', () => { inc.set(id, cb.checked); if (exMode.value === 'weights') balanceWeights(); keys.delete('expense'); exPaint(true); });
        const name = el('span', 'tf-alloc-name', m.name + (m.is_me ? ' (you)' : '')); const amt = el('b', 'tf-money tf-alloc-amt'); amt.dataset.amt = id;
        row.append(cb, name, amt);
        if (exMode.value === 'manual') { const i = input('text', { inputmode: 'decimal', autocomplete: 'off' }); i.value = manual.get(id) ?? ''; i.disabled = !cb.checked; i.setAttribute('aria-label', m.name + ' amount'); i.addEventListener('input', () => { manual.set(id, i.value.trim()); keys.delete('expense'); exPaint(false); }); row.append(i); }
        if (exMode.value === 'weights') { const s = input('range', { min: '0', max: '100', step: '1' }); s.value = String(weights.get(id) ?? 0); s.disabled = !cb.checked; s.setAttribute('aria-label', m.name + ' share'); const pct = el('span', 'tf-pct', (weights.get(id) ?? 0) + '%'); pct.dataset.pct = id;
          s.addEventListener('input', () => { const ids = all.map((x) => x.participant_id); const next = redistribute(ids.map((x) => weights.get(x) ?? 0), ids.map((x) => inc.get(x) !== false), ids.indexOf(id), Number(s.value)); ids.forEach((x, k) => weights.set(x, next[k])); keys.delete('expense'); exSyncSliders(); exPaint(false); });
          row.append(s, pct); }
        return row;
      }));
    }
    const c = exCompute();
    for (const m of all) { const a = exRows.querySelector(`[data-amt="${m.participant_id}"]`); if (a) a.textContent = c.split.ok && c.split.shares.has(m.participant_id) ? fmt(c.split.shares.get(m.participant_id)) : c.split.ok && inc.get(m.participant_id) !== false ? fmt(0) : '—'; }
    const total = c.split.ok ? [...c.split.shares.values()].reduce((a, b) => a + b, 0) : null;
    exSumVal.textContent = total === null ? '—' : `${fmt(total)} / ${fmt(Number.isInteger(c.amount) ? c.amount : 0)}`;
    exErr.textContent = (exAmount.value || exDesc.value) ? c.problem : '';
    exPost.disabled = !!c.problem || busy;
    return c;
  }
  function exSyncSliders() { for (const [id, v] of weights) { const s = exRows.querySelector(`[data-participant="${id}"] input[type=range]`); if (s) s.value = String(v); const p = exRows.querySelector(`[data-pct="${id}"]`); if (p) p.textContent = v + '%'; } }
  function balanceWeights() { const all = joinedMembers(), next = evenWeights(all.map((m) => inc.get(m.participant_id) !== false)); all.forEach((m, k) => weights.set(m.participant_id, next[k])); }
  for (const i of [exDesc, exAmount, exDate]) i.addEventListener('input', () => { keys.delete('expense'); exPaint(false); });
  exMode.addEventListener('change', () => { if (exMode.value === 'weights') balanceWeights(); keys.delete('expense'); exPaint(true); });
  exPost.addEventListener('click', async () => {
    const c = exPaint(false); if (c.problem) { exErr.textContent = c.problem; return; }
    const body = el('div'); body.append(...[...c.split.shares].map(([id, v]) => el('div', 'hint', `${summary.fund.members.find((m) => m.participant_id === id)?.name ?? ''}: ${fmt(v)}`)));
    const yes = await ask(exForm, `Record ${fmt(c.amount)} for "${exDesc.value.trim()}"? It is taken from the fund and shared as shown. It cannot be edited, only reversed.`, 'Record expense', body);
    if (!yes) return;
    if (!keys.has('expense')) keys.set('expense', newKey());
    const alloc = c.items.map((i) => ({ participant_id: i.id, ...(exMode.value === 'manual' ? { amount_minor: i.amount } : exMode.value === 'weights' ? { weight: i.weight } : {}) }));
    if (await run(() => api.expense(tripId, c.amount, exDesc.value.trim(), exDate.value || null, exMode.value, alloc, keys.get('expense')), 'Expenditure recorded.')) {
      keys.delete('expense'); exDesc.value = ''; exAmount.value = ''; manual.clear(); show('overview');
    }
  });
  function paintExpense() {
    const a = ab(); exForm.hidden = !a.canManage; exOnly.hidden = a.canManage; exOnly.textContent = a.active ? 'Only the fund manager records expenditure.' : 'This fund is closed.';
    const sig = joinedMembers().map((m) => m.participant_id + m.name).join() + '|' + exMode.value;
    if (sig !== exSig && !focused(exForm)) {
      for (const m of joinedMembers()) if (!weights.has(m.participant_id)) weights.set(m.participant_id, 0);
      if (exMode.value === 'weights' && ![...weights.values()].some(Boolean)) balanceWeights();
      exSig = sig; exPaint(true);
    } else exPaint(false);
  }

  // ---------- ledger
  const lg = pages.ledger;
  const lgList = el('div', 'tf-list'); lgList.id = 'tf-ledger';
  const lgMore = btn('Load older entries', 'btn', async () => { const last = activity.transactions[activity.transactions.length - 1]; await run(async () => { const p = await api.activity(tripId, 30, last); activity.transactions = activity.transactions.concat(p.transactions); activity.has_more = p.has_more; }, ''); paintLedger(); });
  lgMore.id = 'tf-more';
  lg.append(el('h2', 'tf-h', 'Ledger'), lgList, lgMore, el('p', 'hint', 'Entries are never edited or deleted. A correction is a new reversal linked to the original.'));
  function txRow(t, withActions = true) {
    const kindLabel = t.kind === 'contribution' ? 'Contribution' : t.kind === 'expense' ? 'Expenditure' : 'Reversal';
    const art = el('article', 'tf-entry'); art.dataset.tx = t.id; art.dataset.kind = t.kind;
    const detail = [t.kind === 'reversal' ? 'Reversal' : kindLabel, t.occurred_on, 'by ' + t.by, t.self_confirmed ? 'self-confirmed' : '', t.reversed ? 'reversed' : '', t.reason ? 'Reason: ' + t.reason : ''].filter(Boolean).join(' · ');
    art.append(entryRow(t.description, detail, (t.cash_delta_minor > 0 ? '+' : '') + fmt(t.cash_delta_minor).replace(/^−/, '−'), t.cash_delta_minor < 0 ? 'neg' : 'pos'));
    if (withActions) {
      const d = el('details', 'tf-alloc-details'); d.append(el('summary', '', 'Shares'));
      for (const a of t.allocations) d.append(el('div', 'hint', `${a.name}: ${a.delta_minor > 0 ? '+' : ''}${fmt(a.delta_minor)}`));
      art.append(d);
      if (ab().canManage && t.kind !== 'reversal' && !t.reversed) {
        const b = btn('Reverse…', 'btn small', async () => {
          const reason = input('text', { maxlength: '200', 'aria-label': 'Reason for the reversal', placeholder: 'Reason' });
          const yes = await ask(art, `Reverse "${t.description}"? A new entry will undo it. The original stays.`, 'Reverse entry', reason);
          if (!yes) return; if (!reason.value.trim()) { say('Give a reason for the reversal.', true); return; }
          const k = keys.get(t.id) ?? newKey(); keys.set(t.id, k);
          if (await run(() => api.reverse(t.id, reason.value.trim(), k), 'Entry reversed.')) keys.delete(t.id);
        }); b.dataset.reverse = t.id; art.append(b);
      }
    }
    return art;
  }
  function paintLedger() {
    if (focused(lgList)) return;
    lgList.replaceChildren(...activity.transactions.map((t) => txRow(t)), ...(activity.transactions.length ? [] : [el('p', 'hint', 'No entries yet.')]));
    lgMore.hidden = !activity.has_more;
  }

  // ---------- settings
  const st = pages.settings;
  function paintSettings() {
    if (focused(st) || st.querySelector('.tf-confirm')) return;
    const f = summary.fund, a = ab(), mgr = f.members.find((m) => m.is_manager);
    const card = el('div', 'card tf-card');
    card.append(entryRow('Currency', 'Fixed for the life of the fund', f.currency), entryRow('Manager', 'Records expenditure and confirms contributions', mgr ? mgr.name : '—'), entryRow('Status', '', f.state === 'active' ? 'Active' : 'Closed'));
    st.replaceChildren(el('h2', 'tf-h', 'Settings'), card);
    if (!f.is_owner) { st.append(el('p', 'hint', 'Only the trip owner can change the manager or close the fund.')); return; }
    if (a.canAdmin) {
      const sel = el('select'); for (const m of members.filter((x) => x.status === 'joined')) { const o = el('option', '', m.display_name + (m.is_me ? ' (you)' : '')); o.value = m.member_id; sel.append(o); }
      const cur = members.find((m) => m.display_name === mgr?.name && m.status === 'joined'); if (cur) sel.value = cur.member_id;
      const f1 = field('Appoint manager', sel, 'tf-set-manager'); const go = btn('Appoint', 'btn', () => run(() => api.setManager(tripId, sel.value), 'Manager updated.'));
      const box = el('div', 'card tf-card'); box.append(f1, go, el('p', 'hint', 'The manager does not need to be the owner. The new manager takes over at once; the previous one keeps their balance.'));
      const settled = input('checkbox'); settled.id = 'tf-settled'; const sl = el('label', 'switch'); sl.append(el('span', '', 'Any money left has been settled between people outside this app'), settled);
      const close = btn('Close fund…', 'btn danger', async () => {
        const yes = await ask(danger, 'Close the fund? It becomes read-only for good. Open requests are cancelled. The ledger stays visible to everyone in the trip.', 'Close fund');
        if (yes) await run(() => api.close(tripId, settled.checked), 'Fund closed.');
      });
      const danger = el('div', 'card tf-card'); danger.append(el('h3', 'tf-h', 'Close the fund'), el('p', 'hint', 'If the fund still holds cash or someone has a balance, tick the box below. The app records no refunds: settle up outside the app first.'), sl, close);
      st.append(box, danger);
    }
  }

  // ---------- loading, showing, polling
  function show(id) {
    tab = id;
    for (const [k, p] of Object.entries(pages)) p.hidden = k !== id;
    for (const [k, b] of Object.entries(tabBtns)) { b.setAttribute('aria-selected', String(k === id)); b.tabIndex = k === id ? 0 : -1; }
    if (summary?.fund) paint();
  }
  function paint() { paintOverview(); paintRequests(); paintExpense(); paintLedger(); paintSettings(); }
  async function refresh(force = false) {
    if (destroyed) return;
    try {
      const s = await api.summary(tripId);
      if (destroyed) return;
      if (!s.fund) { summary = s; loading.hidden = false; loading.textContent = 'Trip Funds is not set up for this trip. The trip owner can turn it on from the Party Members section.'; body.hidden = true; return; }
      const changed = force || rev !== s.fund.revision || !summary?.fund;
      summary = s;
      if (changed) {
        activity = await api.activity(tripId, 30);
        if (s.is_owner) { try { members = await api.members(tripId); } catch { /* the settings list stays as it was */ } }
        rev = s.fund.revision;
        if (destroyed) return;
      }
      loading.hidden = true; body.hidden = false;
      if (changed || !pages[tab].dataset.painted) { paint(); pages[tab].dataset.painted = '1'; }
      if (changed) { show(tab); try { const r = await api.reconciliation(tripId); ovMsg.textContent = r.ok ? 'The books balance: the members\' balances add up to the cash in the fund.' : 'Warning: the books do not balance. Do not rely on these figures.'; } catch { ovMsg.textContent = ''; } }
    } catch (e) {
      if (isGone(e)) return;
      if (!summary) { loading.hidden = false; loading.textContent = 'Trip Funds could not be loaded: ' + String(e.message || e); }
      else say('Could not refresh: ' + String(e.message || e), true);
    }
  }
  const tick = () => { if (!destroyed && !busy && document.visibilityState !== 'hidden' && !shell.querySelector('.tf-confirm')) refresh(); };
  const onVis = () => { if (document.visibilityState === 'visible') tick(); };
  function destroy() { destroyed = true; if (timer) clearInterval(timer); document.removeEventListener('visibilitychange', onVis); }
  if (poll) { timer = setInterval(tick, POLL_MS); document.addEventListener('visibilitychange', onVis); }
  show('overview');
  const ready = refresh(true);
  return { refresh: () => refresh(true), destroy, ready, show, get summary() { return summary; } };
}

export { minorToInput, CURRENCIES };
