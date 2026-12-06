// Trip Funds window: overview, requests, expenditure, ledger and settings for one shared trip. Bookkeeping only: nothing here moves or verifies money.
// All data comes from the database through `api` (api.js) and is never stored on the device. What a person sees is decided by the summary the server
// returns; the server checks every action again. Built once: only the data areas are repainted on a refresh, and never while a field inside them has
// focus, so a phone keyboard opening (a window resize) cannot destroy what someone is typing. DOM is built with el()/textContent only.
// Ledger, requests and one member's ledger are read 30 rows at a time with Previous / Next (pager.js): the page is fetched by the cursor of the page before it, so new entries never shift or repeat a page.
// Phase 7 added the balance chart (overview), "Everyone in party" requests (requests) and one member's read-only ledger, opened from the chart inside this window.
import { PAGE_SIZE, newPager, pagerCursor, pagerNext, pagerPrev, pagerBar } from './pager.js';
import { parseAmount, formatMinor, minorToInput, splitExpense, redistribute, evenWeights, expenseProblem, abilities, newKey, CURRENCIES, balanceBars, batchPlan, EVERYONE } from './core.js';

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
  const backBtn = onBack ? btn('← Back', 'btn small', onBack) : null;
  if (backBtn) head.append(backBtn);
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
  const ovGraph = el('div', 'card tf-card tf-graph'); ovGraph.id = 'tf-graph';
  const graphList = el('ol', 'tf-bars'); graphList.setAttribute('aria-label', 'Balance of each member; select a member to open their ledger');
  ovGraph.append(graphList, el('small', 'hint tf-graph-note', 'Each bar is the balance the server calculated. To the right of the line: the member has paid in more than their share of the spending. To the left: their share is more than they paid in. Select a member to see their ledger.'));
  ov.append(cashCard, ovActions, el('h2', 'tf-h', 'Balance by member'), ovGraph, el('h2', 'tf-h', 'Member balances'), ovMembers, el('h2', 'tf-h', 'Recent activity'), ovRecent);
  const signed = (n) => (n > 0 ? '+' : '') + fmt(n);
  const barRows = new Map(); // participant id -> the row's elements, kept between repaints so a focused bar is never replaced
  const memberTags = (m) => [m.is_me ? 'you' : '', m.is_manager ? 'manager' : '', m.joined ? '' : 'left the trip'].filter(Boolean).join(' · ');
  function paintGraph(list) {
    const g = balanceBars(list), want = new Set(g.bars.map((b) => b.id));
    for (const [id, r] of barRows) if (!want.has(id)) { r.li.remove(); barRows.delete(id); }
    g.bars.forEach((b, i) => {
      let r = barRows.get(b.id);
      if (!r) {
        const li = el('li', 'tf-bar-item'), bt = btn('', 'tf-bar'), name = el('span', 'tf-bar-name'), track = el('span', 'tf-bar-track'), fill = el('i', 'tf-bar-fill'), zero = el('i', 'tf-bar-zero'), val = el('span', 'tf-bar-val tf-money');
        track.append(fill, zero); bt.append(name, track, val); li.append(bt); bt.dataset.participant = b.id;
        bt.addEventListener('click', () => openMember(b.id));
        r = { li, bt, name, fill, zero, val }; barRows.set(b.id, r);
      }
      const m = list[i], tags = memberTags(m), label = m.name + (tags ? ` (${tags})` : '');
      r.name.textContent = label; r.val.textContent = signed(b.net); r.val.className = 'tf-bar-val tf-money ' + (b.side === 'pos' ? 'pos' : b.side === 'neg' ? 'neg' : '');
      r.fill.className = 'tf-bar-fill ' + b.side; r.fill.style.left = b.leftPct + '%'; r.fill.style.width = b.widthPct + '%'; r.zero.style.left = g.zeroPct + '%';
      r.bt.setAttribute('aria-label', `${label}: balance ${fmt(b.net)}. Open this member's ledger.`);
      r.li.dataset.side = b.side;
      if (graphList.children[i] !== r.li) graphList.insertBefore(r.li, graphList.children[i] ?? null);
    });
  }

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
    paintGraph(f.members);
    ovRecent.replaceChildren(...(activity.transactions.slice(0, 3).map((t) => txRow(t, false))), ...(activity.transactions.length ? [] : [el('p', 'hint', 'No activity yet.')]));
    const a = ab(); goExpense.hidden = !a.canManage; goRequest.hidden = !a.canRequest;
  }

  // ---------- requests
  const rq = pages.requests;
  const rqForm = el('div', 'card tf-card'); rqForm.id = 'tf-request-form';
  const rqIntro = el('p', 'hint'); const rqTarget = el('select'); const rqAmount = input('text', { inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00' }); const rqNote = input('text', { maxlength: '200' });
  const rqTargetField = field('Ask this member', rqTarget, 'tf-req-member'); const rqSend = btn('Send request', 'btn primary');
  const rqInclude = input('checkbox'); rqInclude.id = 'tf-req-include'; const rqIncludeRow = el('label', 'switch tf-include'); rqIncludeRow.append(el('span', '', 'Include my own contribution in this request'), rqInclude);
  const rqPreview = el('div', 'tf-batch-preview'); rqPreview.id = 'tf-batch-preview'; rqPreview.setAttribute('role', 'status'); rqPreview.setAttribute('aria-live', 'polite');
  const pvCount = el('div'), pvEach = el('div'), pvTotal = el('b'), pvSkip = el('div', 'hint'); pvCount.id = 'tf-batch-count'; pvEach.id = 'tf-batch-each'; pvTotal.id = 'tf-batch-total'; pvSkip.id = 'tf-batch-skipped';
  rqPreview.append(pvCount, pvEach, pvTotal, pvSkip);
  const rqErr = el('p', 'tf-field-error'); rqErr.id = 'tf-req-error'; rqErr.setAttribute('role', 'status');
  const rqAmountLabel = field('Amount', rqAmount, 'tf-req-amount'); const rqAmountText = rqAmountLabel.querySelector('label');
  rqForm.append(rqIntro, rqTargetField, rqIncludeRow, rqAmountLabel, field('Note (optional)', rqNote, 'tf-req-note'), rqPreview, rqErr, rqSend, el('p', 'hint', 'A request changes no balance. Only the fund manager or trip owner can post a contribution, after confirming the money was actually received outside this app.'));
  const rqList = el('div', 'tf-list'); rqList.id = 'tf-request-list';
  const rqHead = el('h2', 'tf-h', 'Funding requests'); rqHead.tabIndex = -1;
  let rqp = { pager: newPager(), rows: null, hasMore: false, total: null, loading: false, error: '', pendingOnly: false };
  const rqOpenOnly = input('checkbox'); rqOpenOnly.id = 'tf-req-open-only'; const rqOpenRow = el('label', 'switch tf-include'); rqOpenRow.append(el('span', '', 'Show open requests only'), rqOpenOnly);
  rqOpenOnly.addEventListener('change', () => { if (rqp.loading) { rqOpenOnly.checked = rqp.pendingOnly; return; } rqp = { ...rqp, pager: newPager(), pendingOnly: rqOpenOnly.checked }; rqFetch(); });
  const rqBar = pagerBar('tf-request-pager', { onPrev: () => rqGo(-1), onNext: () => rqGo(1) });
  const rqListErr = el('div', 'tf-alert'); rqListErr.id = 'tf-request-list-error'; rqListErr.setAttribute('role', 'alert'); rqListErr.hidden = true;
  const rqListErrText = el('span'), rqRetry = btn('Try again', 'btn small', () => rqFetch()); rqListErr.append(rqListErrText, ' ', rqRetry);
  rq.append(rqHead, rqForm, rqOpenRow, rqBar.node, rqListErr, rqList);
  async function rqFetch(scroll = false) {
    const pg = rqp.pager; rqp.loading = true; rqp.error = ''; paintRequests();
    try {
      const p = await api.requests(tripId, PAGE_SIZE, pagerCursor(pg), rqp.pendingOnly);
      if (destroyed || rqp.pager !== pg) return;
      rqp.rows = p.requests; rqp.hasMore = p.has_more; rqp.total = Number.isFinite(p.total) ? p.total : null;
    } catch (e) { if (isGone(e)) return; rqp.error = String(e.message || e); }
    finally { if (rqp.pager === pg) { rqp.loading = false; paintRequests(); if (scroll) rqHead.scrollIntoView({ block: 'start' }); } }
  }
  function rqGo(dir) {
    if (rqp.loading) return;
    if (dir > 0) { if (!rqp.hasMore || !rqp.rows?.length) return; rqp = { ...rqp, pager: pagerNext(rqp.pager, rqp.rows[rqp.rows.length - 1]) }; }
    else { if (rqp.pager.index === 0) return; rqp = { ...rqp, pager: pagerPrev(rqp.pager) }; }
    rqFetch(true);
  }
  let lastBatch = null; // the plan of the batch attempt whose key is held
  const everyone = () => ab().canManage && rqTarget.value === EVERYONE;
  const openIds = () => { const me = summary.fund.members.find((m) => m.is_me)?.participant_id; return activity.requests.filter((r) => r.status === 'pending' && r.requester.participant_id === me).map((r) => r.member.participant_id); };
  const rqPlan = () => batchPlan({ members: summary.fund.members, amount: parseAmount(rqAmount.value), includeManager: rqInclude.checked, openIds: openIds() });
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  function paintBatch() {
    const on = !!summary?.fund && everyone();
    rqIncludeRow.hidden = !on; rqPreview.hidden = !on;
    rqAmountText.textContent = on ? 'Amount for each member' : 'Amount';
    rqSend.textContent = on ? 'Review and send' : ab().canManage ? 'Send request' : 'Offer deposit';
    if (!on) return;
    const plan = rqPlan();
    pvCount.textContent = plan.recipients.length ? `Recipients: ${plural(plan.asked.length, 'member')}` : 'Nobody else is in the trip yet.';
    pvEach.textContent = plan.perMember ? `Each is asked for ${fmt(plan.perMember)}. The amount is not split between them.` : 'Enter the amount each member is asked for.';
    pvTotal.textContent = plan.perMember && plan.asked.length ? `${plural(plan.asked.length, 'member')} × ${fmt(plan.perMember)} = ${fmt(plan.aggregate)} requested in total` : '';
    pvSkip.textContent = plan.skipped.length ? `${plan.skipped.map((m) => m.name).join(', ')} already ${plan.skipped.length === 1 ? 'has' : 'have'} an open request from you and will be skipped.` : '';
  }
  for (const i of [rqAmount, rqNote, rqTarget, rqInclude]) i.addEventListener('input', () => { keys.delete('request'); keys.delete('request-batch'); rqErr.textContent = ''; paintBatch(); });
  rqSend.addEventListener('click', async () => {
    const amount = parseAmount(rqAmount.value);
    if (!Number.isInteger(amount) || amount <= 0) { rqErr.textContent = 'Enter an amount above zero, with at most two decimals.'; rqAmount.focus(); return; }
    if (everyone()) {
      // A send whose answer was lost (the key is still held) is sent again as it was: the server returns what it already created. Its own requests
      // would otherwise make the preview say "everyone already has an open request" and block exactly the retry that is safe.
      const retry = keys.has('request-batch') && lastBatch ? lastBatch : null;
      const plan = retry ?? rqPlan();
      if (!plan.asked.length) { rqErr.textContent = plan.recipients.length ? 'Everyone already has an open request from you.' : 'Nobody else is in the trip.'; return; }
      const list = el('div'); list.append(...plan.asked.map((m) => el('div', 'hint', `${m.name}: ${fmt(amount)}`)));
      const yes = await ask(rqForm, `Ask ${plural(plan.asked.length, 'member')} for ${fmt(amount)} each (${fmt(plan.aggregate)} in total)? Each member gets a request of their own. No balance changes until you confirm that money was received.`, `Send ${plural(plan.asked.length, 'request')}`, list);
      if (!yes) return;
      if (!keys.has('request-batch')) keys.set('request-batch', newKey());
      lastBatch = plan;
      let result = null;
      const sent = await run(async () => { result = await api.requestBatch(tripId, amount, rqNote.value.trim(), rqInclude.checked, keys.get('request-batch')); }, '');
      if (sent && result) { keys.delete('request-batch'); rqAmount.value = ''; rqNote.value = ''; paintBatch(); say(`${result.replayed ? 'Already sent: ' : 'Sent: '}${plural(result.created, 'request')} of ${fmt(amount)}, one for each member.${result.skipped.length ? ` ${plural(result.skipped.length, 'member')} skipped (already had an open request).` : ''}`); }
      return;
    }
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
      const want = [...(a.canManage ? [[EVERYONE, 'Everyone in party']] : []), ...f.members.filter((m) => m.joined).map((m) => [m.participant_id, m.is_me ? 'Myself (record my own deposit)' : m.name])];
      const have = [...rqTarget.options].map((o) => o.value + '|' + o.textContent).join();
      if (have !== want.map(([v, t]) => v + '|' + t).join()) { const keep = rqTarget.value; rqTarget.replaceChildren(...want.map(([v, t]) => { const o = el('option', '', t); o.value = v; return o; })); if (want.some(([v]) => v === keep)) rqTarget.value = keep; else { const other = f.members.find((m) => m.joined && !m.is_me); if (other) rqTarget.value = other.participant_id; } }
    }
    const rows = (rqp.rows ?? []).map((r) => {
      const mineAsker = f.members.find((m) => m.participant_id === r.requester.participant_id)?.is_me, mineMember = f.members.find((m) => m.participant_id === r.member.participant_id)?.is_me;
      const block = el('div', 'tf-req'); block.dataset.request = r.id; block.dataset.status = r.status;
      const text = r.direction === 'manager_to_member' ? `${r.requester.name} asks ${r.member.name} to contribute` : `${r.member.name} offers a deposit`;
      block.append(entryRow(`${fmt(r.amount_minor)} · ${text}`, [r.note, when(r.created_at)].filter(Boolean).join(' · '), r.status, 'tf-status-' + r.status));
      if (r.acknowledged_at && r.status === 'pending') block.append(el('small', 'hint', `${r.member.name} has seen this request.`));
      if (r.status === 'pending' && a.active) {
        const row = el('div', 'btn-row');
        if (a.canManage) {
          row.append(btn('Confirm received', 'btn primary', async () => {
            const self = f.members.find((m) => m.participant_id === r.member.participant_id)?.is_me;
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
    paintBatch();
    rqBar.set({ index: rqp.pager.index, total: rqp.total, hasMore: rqp.hasMore, loading: rqp.loading, noun: ['request', 'requests'] });
    rqListErr.hidden = !rqp.error; rqListErrText.textContent = rqp.error ? 'The requests could not be loaded: ' + rqp.error : '';
    rqList.setAttribute('aria-busy', String(rqp.loading));
    rqList.replaceChildren(...rows, ...(rows.length ? [] : [el('p', 'hint', rqp.rows === null || rqp.loading ? 'Loading…' : rqp.error ? '' : rqp.pendingOnly ? 'No open requests.' : 'No requests yet.')]));
  }

  // ---------- expenditure
  const ex = pages.expense;
  const exDesc = input('text', { maxlength: '120' }), exAmount = input('text', { inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00' }), exDate = input('date');
  const exMode = el('select'); for (const [v, t] of [['equal', 'Equal'], ['manual', 'Manual amounts'], ['weights', 'Proportional sliders']]) { const o = el('option', '', t); o.value = v; exMode.append(o); }
  const exRows = el('div', 'tf-alloc'); exRows.id = 'tf-alloc';
  const exSum = el('div', 'tf-row'); const exSumVal = el('b', 'tf-money'); exSumVal.id = 'tf-allocated'; exSum.append(el('b', '', 'Allocated'), exSumVal);
  const exErr = el('p', 'tf-field-error'); exErr.id = 'tf-exp-error'; exErr.setAttribute('role', 'status');
  const exPost = btn('Review and record', 'btn primary'); exPost.id = 'tf-exp-post';
  const exOnly = el('p', 'hint', 'Only the fund manager or trip owner records expenditure.'); exOnly.id = 'tf-exp-only';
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
    const a = ab(); exForm.hidden = !a.canManage; exOnly.hidden = a.canManage; exOnly.textContent = a.active ? 'Only the fund manager or trip owner records expenditure.' : 'This fund is closed.';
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
  const lgHead = el('h2', 'tf-h', 'Ledger'); lgHead.tabIndex = -1;
  let lgp = { pager: newPager(), rows: null, hasMore: false, total: null, loading: false, error: '', sig: '' };
  const lgOpen = new Set(); // transactions whose "Shares" are open: kept across repaints and pages
  const lgBar = pagerBar('tf-ledger-pager', { onPrev: () => lgGo(-1), onNext: () => lgGo(1) });
  const lgErr = el('div', 'tf-alert'); lgErr.id = 'tf-ledger-error'; lgErr.setAttribute('role', 'alert'); lgErr.hidden = true;
  const lgErrText = el('span'), lgRetry = btn('Try again', 'btn small', () => lgFetch()); lgErr.append(lgErrText, ' ', lgRetry);
  lg.append(lgHead, lgBar.node, lgErr, lgList, el('p', 'hint', 'Entries are never edited or deleted. A correction is a new reversal linked to the original.'));
  /** Reads the page the pager is on (page 1 is the activity already loaded). */
  async function lgFetch(scroll = false) {
    const pg = lgp.pager; lgp.loading = true; lgp.error = ''; paintLedger();
    try {
      const p = pg.index === 0 ? activity : await api.activity(tripId, PAGE_SIZE, pagerCursor(pg));
      if (destroyed || lgp.pager !== pg) return;
      lgp.rows = p.transactions; lgp.hasMore = p.has_more; lgp.total = Number.isFinite(p.transaction_count) ? p.transaction_count : null;
    } catch (e) { if (isGone(e)) return; lgp.error = String(e.message || e); }
    finally { if (lgp.pager === pg) { lgp.loading = false; paintLedger(); if (scroll) lgHead.scrollIntoView({ block: 'start' }); } }
  }
  function lgGo(dir) {
    if (lgp.loading) return;
    if (dir > 0) { if (!lgp.hasMore || !lgp.rows?.length) return; lgp = { ...lgp, pager: pagerNext(lgp.pager, lgp.rows[lgp.rows.length - 1]) }; }
    else { if (lgp.pager.index === 0) return; lgp = { ...lgp, pager: pagerPrev(lgp.pager) }; }
    lgFetch(true);
  }
  function txRow(t, withActions = true) {
    const kindLabel = t.kind === 'contribution' ? 'Contribution' : t.kind === 'expense' ? 'Expenditure' : 'Reversal';
    const art = el('article', 'tf-entry'); art.dataset.tx = t.id; art.dataset.kind = t.kind;
    const detail = [t.kind === 'reversal' ? 'Reversal' : kindLabel, t.occurred_on, 'by ' + t.by, t.self_confirmed ? 'self-confirmed' : '', t.reversed ? 'reversed' : '', t.reason ? 'Reason: ' + t.reason : ''].filter(Boolean).join(' · ');
    art.append(entryRow(t.description, detail, (t.cash_delta_minor > 0 ? '+' : '') + fmt(t.cash_delta_minor).replace(/^−/, '−'), t.cash_delta_minor < 0 ? 'neg' : 'pos'));
    if (withActions) {
      const d = el('details', 'tf-alloc-details'); d.append(el('summary', '', 'Shares')); d.open = lgOpen.has(t.id); d.addEventListener('toggle', () => { if (d.open) lgOpen.add(t.id); else lgOpen.delete(t.id); });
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
    lgBar.set({ index: lgp.pager.index, total: lgp.total, hasMore: lgp.hasMore, loading: lgp.loading, noun: ['entry', 'entries'] });
    lgErr.hidden = !lgp.error; lgErrText.textContent = lgp.error ? 'The ledger could not be loaded: ' + lgp.error : '';
    lgList.setAttribute('aria-busy', String(lgp.loading));
    if (focused(lgList)) return;
    const rows = lgp.rows ?? [];
    const sig = rows.map((t) => t.id + (t.reversed ? 'r' : '')).join() + '|' + summary?.fund?.revision + '|' + lgp.loading + lgp.error;
    if (sig === lgp.sig && lgList.childElementCount) return;
    lgp.sig = sig;
    const af = document.activeElement, key = af && lgList.contains(af) ? af.closest('[data-tx]')?.dataset.tx : null;
    lgList.replaceChildren(...rows.map((t) => txRow(t)), ...(rows.length ? [] : [el('p', 'hint', lgp.rows === null || lgp.loading ? 'Loading…' : lgp.error ? '' : 'No entries yet.')]));
    if (key) lgList.querySelector(`[data-tx="${CSS.escape(key)}"] summary`)?.focus({ preventScroll: true });
  }

  // ---------- settings
  const st = pages.settings;
  function paintSettings() {
    if (focused(st) || st.querySelector('.tf-confirm')) return;
    const f = summary.fund, a = ab(), mgr = f.members.find((m) => m.is_manager);
    const card = el('div', 'card tf-card');
    card.append(entryRow('Currency', 'Fixed for the life of the fund', f.currency), entryRow('Manager', 'Appointed manager (the trip owner also has management access)', mgr ? mgr.name : '—'), entryRow('Status', '', f.state === 'active' ? 'Active' : 'Closed'));
    st.replaceChildren(el('h2', 'tf-h', 'Settings'), card);
    if (!f.is_owner) { st.append(el('p', 'hint', 'Only the trip owner can change the manager or close the fund.')); return; }
    if (a.canAdmin) {
      const sel = el('select'); for (const m of members.filter((x) => x.status === 'joined')) { const o = el('option', '', m.display_name + (m.is_me ? ' (you)' : '')); o.value = m.member_id; sel.append(o); }
      const cur = members.find((m) => m.display_name === mgr?.name && m.status === 'joined'); if (cur) sel.value = cur.member_id;
      const f1 = field('Appoint manager', sel, 'tf-set-manager'); const go = btn('Appoint', 'btn', () => run(() => api.setManager(tripId, sel.value), 'Manager updated.'));
      const box = el('div', 'card tf-card'); box.append(f1, go, el('p', 'hint', 'The manager does not need to be the owner. The new manager takes over at once; the previous one keeps their balance. The trip owner always retains management access.'));
      const settled = input('checkbox'); settled.id = 'tf-settled'; const sl = el('label', 'switch'); sl.append(el('span', '', 'Any money left has been settled between people outside this app'), settled);
      const close = btn('Close fund…', 'btn danger', async () => {
        const yes = await ask(danger, 'Close the fund? It becomes read-only for good. Open requests are cancelled. The ledger stays visible to everyone in the trip.', 'Close fund');
        if (yes) await run(() => api.close(tripId, settled.checked), 'Fund closed.');
      });
      const danger = el('div', 'card tf-card'); danger.append(el('h3', 'tf-h', 'Close the fund'), el('p', 'hint', 'If the fund still holds cash or someone has a balance, tick the box below. The app records no refunds: settle up outside the app first.'), sl, close);
      st.append(box, danger);
    }
  }

  // ---------- one member's ledger: read-only, opened from the chart, shown inside this window in place of the tabs
  // The overview underneath is left as it is (same nodes, same scroll position); Back removes this page and puts the tabs back.
  const mp = el('section', 'tf-page tf-member'); mp.id = 'tf-member'; mp.hidden = true; mp.setAttribute('aria-labelledby', 'tf-member-title');
  const mvBack = btn('← Overview', 'btn small', () => { if (history.state?.tfMember) history.back(); else closeMember(); }); mvBack.id = 'tf-member-back';
  const mvTitle = el('h2', 'tf-h tf-member-title'); mvTitle.id = 'tf-member-title'; mvTitle.tabIndex = -1;
  const mvBal = el('div', 'tf-big'); mvBal.id = 'tf-member-balance';
  const mvParts = el('small', 'hint'); mvParts.id = 'tf-member-parts';
  const mvCheck = el('p', 'hint tf-recon'); mvCheck.id = 'tf-member-check';
  const mvCard = el('div', 'card tf-card'); mvCard.append(el('small', 'hint', 'Balance'), mvBal, mvParts, mvCheck);
  const mvStatus = el('p', 'hint'); mvStatus.id = 'tf-member-status'; mvStatus.setAttribute('role', 'status');
  const mvErr = el('div', 'tf-alert'); mvErr.id = 'tf-member-error'; mvErr.setAttribute('role', 'alert'); mvErr.hidden = true;
  const mvErrText = el('span'), mvRetry = btn('Try again', 'btn small', () => loadMember()); mvErr.append(mvErrText, ' ', mvRetry);
  const mvList = el('div', 'tf-list tf-mledger'); mvList.id = 'tf-member-entries';
  const mvBar = pagerBar('tf-member-pager', { onPrev: () => mvGo(-1), onNext: () => mvGo(1) });
  mp.append(mvBack, mvTitle, mvCard, mvStatus, mvBar.node, mvErr, mvList, el('p', 'hint', 'Read only. Every amount comes from the fund\'s allocation records; a correction appears as a separate reversal entry linked to the original, and nothing is edited or deleted.'));
  body.append(mp);
  let mv = null, ovScroll = 0; // mv: the open member { id, name, data, entries, hasMore, loading, error, open: Set of expanded entry ids, sig }
  const typeLabel = (e) => (e.kind === 'contribution' ? 'Contribution' : e.kind === 'expense' ? 'Expenditure' : e.original_kind === 'contribution' ? 'Reversal of a contribution' : 'Reversal of an expenditure');

  function openMember(id) {
    if (mv || destroyed || !summary?.fund) return;
    const row = summary.fund.members.find((m) => m.participant_id === id);
    if (!row) return;
    mv = { id, name: row.name, data: null, entries: [], hasMore: false, loading: false, error: '', open: new Set(), sig: '', pager: newPager() };
    ovScroll = window.scrollY; say('');
    nav.hidden = true; for (const pg of Object.values(pages)) pg.hidden = true; mp.hidden = false; if (backBtn) backBtn.hidden = true;
    try { history.pushState({ tfMember: id }, ''); } catch { /* the Back button of the page still works */ }
    mvList.replaceChildren(); paintMember(); loadMember();
    window.scrollTo(0, 0); mvTitle.focus({ preventScroll: true });
  }
  function closeMember() {
    if (!mv) return;
    const id = mv.id; mv = null;
    mp.hidden = true; nav.hidden = false; if (backBtn) backBtn.hidden = false;
    show(tab); window.scrollTo(0, ovScroll);
    barRows.get(id)?.bt.focus({ preventScroll: true });
  }
  const onPop = () => { if (mv && !history.state?.tfMember) closeMember(); };
  mp.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); mvBack.click(); } });

  async function loadMember(scroll = false) {
    if (!mv || mv.loading) return;
    const my = mv, pg = my.pager; my.loading = true; my.error = ''; paintMember();
    try {
      const p = await api.memberLedger(tripId, my.id, PAGE_SIZE, pagerCursor(pg));
      if (mv !== my || destroyed) return;
      my.data = p; my.entries = p.entries; my.hasMore = p.has_more;
    } catch (e) { if (mv !== my || isGone(e)) return; my.error = String(e.message || e); }
    finally { if (mv === my) { my.loading = false; paintMember(); if (scroll) mvTitle.scrollIntoView({ block: 'start' }); } }
  }
  function mvGo(dir) {
    if (!mv || mv.loading) return;
    if (dir > 0) { if (!mv.hasMore || !mv.entries.length) return; mv.pager = pagerNext(mv.pager, mv.entries[mv.entries.length - 1]); }
    else { if (mv.pager.index === 0) return; mv.pager = pagerPrev(mv.pager); }
    loadMember(true);
  }

  function entryNode(e) {
    const d = el('details', 'tf-mentry'); d.dataset.tx = e.id; d.dataset.kind = e.kind; d.open = mv.open.has(e.id);
    d.addEventListener('toggle', () => { if (!mv) return; if (d.open) mv.open.add(e.id); else mv.open.delete(e.id); });
    const sum = el('summary', 'tf-mentry-sum'), main = el('span', 'tf-row-main');
    main.append(el('b', '', e.description), el('div', 'hint', [when(e.created_at), typeLabel(e)].filter(Boolean).join(' · ')));
    sum.append(main, el('b', 'tf-money ' + (e.member_delta_minor < 0 ? 'neg' : 'pos'), signed(e.member_delta_minor)));
    const more = el('div', 'tf-mentry-body');
    const line = (t, cls = 'hint') => more.append(el('div', cls, t));
    line(`This member: ${signed(e.member_delta_minor)} · Balance after this entry: ${fmt(e.balance_after_minor)}`);
    line(`Whole transaction: ${fmt(e.amount_minor)} ${e.cash_delta_minor > 0 ? (e.kind === 'reversal' ? 'returned to the fund' : 'paid into the fund') : e.kind === 'reversal' ? 'taken back out of the fund' : 'taken out of the fund'}`);
    line([`Recorded by ${e.by}`, e.occurred_on ? `dated ${e.occurred_on}` : '', e.self_confirmed ? 'self-confirmed' : ''].filter(Boolean).join(' · '));
    if (e.reverses) line(`Reverses: “${e.reverses.description}” (${e.reverses.kind === 'contribution' ? 'contribution' : 'expenditure'}, ${when(e.reverses.created_at)})`);
    if (e.reason) line('Reason: ' + e.reason);
    if (e.reversed_by) line(`Reversed on ${when(e.reversed_by.created_at)} by ${e.reversed_by.by}${e.reversed_by.reason ? ': ' + e.reversed_by.reason : ''}`);
    const alloc = el('div', 'tf-mentry-alloc'); alloc.append(el('small', 'hint', 'How it was shared'));
    for (const a of e.allocations) { const r = el('div', 'tf-row tf-mentry-row' + (a.participant_id === mv.id ? ' me' : '')); r.append(el('span', '', a.name + (a.participant_id === mv.id ? ' (this member)' : '')), el('b', 'tf-money', signed(a.delta_minor))); alloc.append(r); }
    more.append(alloc);
    d.append(sum, more); return d;
  }

  function paintMember() {
    if (!mv) return;
    const d = mv.data, row = summary?.fund?.members.find((m) => m.participant_id === mv.id), m = d?.member ?? (row && { ...row, balance_minor: row.net_minor });
    const tags = m ? memberTags(m) : '';
    mvTitle.textContent = (m?.name ?? mv.name) + (tags ? ` (${tags})` : '');
    if (m) {
      mvBal.textContent = fmt(m.balance_minor); mvBal.className = 'tf-big ' + (m.balance_minor < 0 ? 'neg' : m.balance_minor > 0 ? 'pos' : '');
      mvParts.textContent = `Confirmed contributions ${fmt(m.contributed_minor)} · Allocated expenditure ${fmt(m.allocated_minor)}`;
    }
    const first = mv.pager.index * PAGE_SIZE + 1;
    mvStatus.textContent = mv.loading ? (mv.entries.length ? 'Loading…' : 'Loading the ledger…') : d ? (mv.entries.length ? `Showing ${first}–${first + mv.entries.length - 1} of ${d.entry_count} entries, newest first.` : `Showing 0 of ${d.entry_count} entries.`) : '';
    mvBar.set({ index: mv.pager.index, total: d ? d.entry_count : null, hasMore: mv.hasMore, loading: mv.loading && !d, noun: ['entry', 'entries'] });
    mvErr.hidden = !mv.error; mvErrText.textContent = mv.error ? 'The ledger could not be loaded: ' + mv.error : '';
    if (d && mv.entries.length) {
      // each entry's balance must follow from the one after it; the newest page must end at the member's balance and the oldest page must start from zero
      const es = mv.entries; let good = true;
      for (let i = 0; i < es.length; i++) { const next = i + 1 < es.length ? es[i + 1].balance_after_minor : (mv.hasMore ? null : 0); if (next !== null && es[i].balance_after_minor - es[i].member_delta_minor !== next) good = false; }
      if (mv.pager.index === 0 && es[0].balance_after_minor !== d.member.balance_minor) good = false;
      mvCheck.textContent = !good ? 'Warning: these entries do not add up to the balance. Do not rely on these figures.' : mv.pager.index === 0 && !mv.hasMore ? 'These entries add up to the balance.' : 'The balances on this page follow on from each other' + (mv.pager.index === 0 ? " and end at the member's balance." : '.');
    } else mvCheck.textContent = '';
    const sig = mv.entries.map((e) => e.id).join() + '|' + (d?.revision ?? '') + '|' + (d ? d.member.balance_minor : '');
    if (sig !== mv.sig) {
      mv.sig = sig;
      const af = document.activeElement, key = af && mvList.contains(af) ? af.closest('[data-tx]')?.dataset.tx : null;
      mvList.replaceChildren(...mv.entries.map(entryNode), ...(d && !mv.entries.length ? [el('p', 'hint tf-empty', 'No entries yet. This member has not paid in and has no share of any expenditure.')] : []));
      if (key) mvList.querySelector(`[data-tx="${CSS.escape(key)}"] summary`)?.focus({ preventScroll: true });
    }
  }

  // ---------- loading, showing, polling
  function show(id) {
    tab = id;
    if (!mv) {
      for (const [k, p] of Object.entries(pages)) p.hidden = k !== id;
      for (const [k, b] of Object.entries(tabBtns)) { b.setAttribute('aria-selected', String(k === id)); b.tabIndex = k === id ? 0 : -1; }
    }
    if (summary?.fund) paint();
  }
  // the Ledger's first page is the activity just read; any other page is read again by its own cursor, so what is on screen stays where it was
  function lgSync() { if (lgp.pager.index === 0) { lgp.rows = activity.transactions; lgp.hasMore = activity.has_more; lgp.total = Number.isFinite(activity.transaction_count) ? activity.transaction_count : null; return Promise.resolve(); } return lgFetch(); }
  function paint() { paintOverview(); paintRequests(); paintExpense(); paintLedger(); paintSettings(); if (mv) paintMember(); }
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
        await Promise.all([lgSync(), rqFetch()]);
      }
      loading.hidden = true; body.hidden = false;
      if (changed || !pages[tab].dataset.painted) { paint(); pages[tab].dataset.painted = '1'; }
      if (changed) { show(tab); if (mv) loadMember(); try { const r = await api.reconciliation(tripId); ovMsg.textContent = r.ok ? 'The books balance: the members\' balances add up to the cash in the fund.' : 'Warning: the books do not balance. Do not rely on these figures.'; } catch { ovMsg.textContent = ''; } }
    } catch (e) {
      if (isGone(e)) return;
      if (!summary) { loading.hidden = false; loading.textContent = 'Trip Funds could not be loaded: ' + String(e.message || e); }
      else say('Could not refresh: ' + String(e.message || e), true);
    }
  }
  const tick = () => { if (!destroyed && !busy && document.visibilityState !== 'hidden' && !shell.querySelector('.tf-confirm')) refresh(); };
  const onVis = () => { if (document.visibilityState === 'visible') tick(); };
  function destroy() { destroyed = true; if (timer) clearInterval(timer); document.removeEventListener('visibilitychange', onVis); window.removeEventListener('popstate', onPop); }
  window.addEventListener('popstate', onPop);
  if (poll) { timer = setInterval(tick, POLL_MS); document.addEventListener('visibilitychange', onVis); }
  show('overview');
  const ready = refresh(true);
  return { refresh: () => refresh(true), destroy, ready, show, openMember, closeMember, get summary() { return summary; } };
}

export { minorToInput, CURRENCIES };
