// My sessions, a page at a time: one section per category (Upcoming / ongoing, Awaiting closure, Closed, Cancelled), each with its own keyset cursor stack, page and open/closed state.
// The state lives in the hub's closure, so it survives paint(), opening a session's details and coming back. Server side: list_my_sessions_page (supabase/migrations/20261201100000_sessions_my_page.sql).
// Pages are walked with the last row of the previous page as the cursor (never an offset), so a session that appears or disappears between two clicks cannot duplicate or skip a row going forward;
// Previous replays the stored cursor of that page. The total comes from the database with every page.
import { MY_CATEGORIES } from './sessions.js';

export const MY_PAGE_SIZE = 15;
export const MY_SECTIONS = {
  upcoming: { title: 'Upcoming / ongoing', none: 'Nothing upcoming. Plan a session or join one from Discover.', open: true },
  awaiting: { title: 'Awaiting closure', none: 'Nothing is waiting to be closed.', open: true, hint: 'These sessions are past their scheduled end but still open. Hosts can close them from the details.' },
  closed: { title: 'Closed', none: 'No closed sessions in the last 90 days.', open: true },
  cancelled: { title: 'Cancelled', none: 'No cancelled sessions in the last 90 days.', open: false },
};

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

/** Numbers for a pager: pages (at least 1), the 1-based range shown, and whether Previous / Next exist. `page` is 0-based. */
export function pageInfo({ page, size = MY_PAGE_SIZE, total, shown }) {
  const pages = Math.max(1, Math.ceil(total / size));
  return { pages, page: Math.min(page, pages - 1), from: shown ? page * size + 1 : 0, to: shown ? page * size + shown : 0, hasPrev: page > 0, hasNext: (page + 1) * size < total };
}

/** The state and loading of the sections. `onChange` repaints the hub. */
export function createMinePager({ api, onChange, onError = () => {}, size = MY_PAGE_SIZE }) {
  const cats = new Map();
  let focus = null, seq = 0;
  const fresh = (c) => ({ open: MY_SECTIONS[c].open, page: 0, cursors: [null], status: 'idle', sessions: [], total: 0 });
  for (const c of MY_CATEGORIES) cats.set(c, fresh(c));
  const st = (c) => cats.get(c);

  // status: idle (never asked), loading (nothing to show yet), refreshing (rows shown, a new page on its way), ready, peeked (collapsed: only the count is known), error
  async function load(c, { quiet = false } = {}) {
    const s = st(c), me = ++seq, peek = !s.open, page = s.page;
    s.token = me;
    s.status = peek ? (s.sessions.length ? 'ready' : 'peeked') : (s.sessions.length ? 'refreshing' : 'loading');
    if (!quiet) onChange();
    try {
      const r = await api.minePage(c, { limit: peek ? 1 : size, after: peek ? null : s.cursors[page] });
      if (s.token !== me) return;
      s.total = r.total;
      if (peek) s.status = s.sessions.length ? 'ready' : 'peeked';
      else if (!r.sessions.length && page > 0 && r.total > 0) { s.page = Math.min(page - 1, Math.ceil(r.total / size) - 1); s.cursors.length = s.page + 1; return load(c, { quiet }); } // the rows after this cursor are gone: step back
      else { s.sessions = r.sessions; s.status = 'ready'; }
    } catch (e) {
      if (s.token !== me) return;
      s.status = 'error'; onError(c, e);
    }
    onChange();
  }

  return {
    state: st,
    size,
    /** First visit (or after reset): ask for what each section shows, an open one its first page, a collapsed one just its count. Safe to call while painting (it does not repaint until an answer comes). */
    ensure() { for (const c of MY_CATEGORIES) if (st(c).status === 'idle') load(c, { quiet: true }); },
    /** Read every section again, keeping each one's page and open state; the rows stay on screen until the new ones arrive. */
    refresh() { for (const c of MY_CATEGORIES) if (st(c).status !== 'idle') load(c, { quiet: true }); },
    toggle(c) { const s = st(c); s.open = !s.open; focus = `${c}:toggle`; if (s.open && !s.sessions.length) { load(c); } else { onChange(); } },
    next(c) {
      const s = st(c), last = s.sessions[s.sessions.length - 1];
      if (!last || s.status === 'loading' || s.status === 'refreshing' || !pageInfo({ page: s.page, size, total: s.total, shown: s.sessions.length }).hasNext) return;
      s.cursors.length = s.page + 1; s.cursors.push({ startsAt: last.startsAt, id: last.id }); s.page++; focus = `${c}:next`; load(c);
    },
    prev(c) { const s = st(c); if (s.page === 0 || s.status === 'loading' || s.status === 'refreshing') return; s.page--; s.cursors.length = s.page + 1; focus = `${c}:prev`; load(c); },
    retry(c) { load(c); },
    reset() { seq++; for (const c of MY_CATEGORIES) cats.set(c, fresh(c)); focus = null; },
    /** After a repaint: give the focus back to the control that was used (or to the section button when that control is now disabled). */
    restoreFocus(root) {
      if (!focus) return;
      const [c, what] = focus.split(':'), sec = root.querySelector(`[data-mine="${c}"]`);
      if (!sec) { focus = null; return; }
      const t = sec.querySelector(`[data-pg="${what}"]:not(:disabled)`);
      if (t) { focus = null; t.focus({ preventScroll: true }); } else if (!/loading|refreshing/.test(st(c).status)) { focus = null; sec.querySelector('[data-pg="toggle"]')?.focus({ preventScroll: true }); }
    },
  };
}

/** The Previous / Next bar of one section. */
export function drawPager(pager, c) {
  const s = pager.state(c), info = pageInfo({ page: s.page, size: pager.size, total: s.total, shown: s.sessions.length }), busy = s.status === 'loading' || s.status === 'refreshing';
  const nav = el('nav', 'ses-pager'); nav.setAttribute('aria-label', `${MY_SECTIONS[c].title} pages`);
  const mk = (label, what, on) => { const b = el('button', 'btn small', label); b.type = 'button'; b.dataset.pg = what; b.disabled = !on || busy; b.addEventListener('click', () => pager[what](c)); return b; };
  const mid = el('span', 'ses-pager-mid'); mid.setAttribute('role', 'status');
  mid.append(el('span', 'ses-pager-page', `Page ${info.page + 1} of ${info.pages}`), el('small', 'ses-pager-count', `${info.from}–${info.to} of ${s.total}`));
  nav.append(mk('← Previous', 'prev', info.hasPrev), mid, mk('Next →', 'next', info.hasNext));
  return nav;
}

/** One section: a heading button (aria-expanded) with the count, then rows (via `rowFor`) and the pager, or the loading / error / empty state. Null while not asked yet, and for an optional section that holds nothing. */
export function drawSection(pager, c, rowFor) {
  const s = pager.state(c), meta = MY_SECTIONS[c];
  if (s.status === 'idle') return null;
  if (c !== 'upcoming' && s.total === 0 && s.status !== 'loading' && s.status !== 'error') return null;
  const sec = el('section', 'ses-mine'); sec.dataset.mine = c;
  const h = el('h3', 'ses-group'), t = el('button', 'ses-group-toggle'), body = el('div', 'ses-mine-body');
  t.type = 'button'; t.dataset.pg = 'toggle'; body.id = `ses-mine-${c}`; body.hidden = !s.open;
  t.setAttribute('aria-expanded', String(s.open)); t.setAttribute('aria-controls', body.id);
  t.append(el('span', 'ses-chev-ico', s.open ? '▾' : '▸'), el('span', '', ' ' + meta.title), el('span', 'ses-group-count', s.status === 'error' || s.status === 'loading' ? '' : ` (${s.total})`));
  t.addEventListener('click', () => pager.toggle(c)); h.append(t); sec.append(h, body);
  if (!s.open) return sec;
  body.setAttribute('aria-busy', String(s.status === 'loading' || s.status === 'refreshing'));
  if (s.status === 'loading') body.append(el('p', 'hint', 'Loading sessions…'));
  else if (s.status === 'error') { body.append(el('p', 'hint', 'Sessions are unavailable right now.')); const r = el('button', 'btn small', 'Try again'); r.type = 'button'; r.dataset.pg = 'retry'; r.addEventListener('click', () => pager.retry(c)); body.append(r); }
  else if (!s.sessions.length) body.append(el('p', 'hint ses-empty', meta.none));
  else {
    if (meta.hint) body.append(el('p', 'hint', meta.hint));
    const list = el('div', 'ses-mine-list'); if (s.status === 'refreshing') list.classList.add('is-busy');
    for (const x of s.sessions) list.append(rowFor(x));
    body.append(list);
    body.append(s.total > pager.size ? drawPager(pager, c) : el('small', 'ses-pager-count', `${s.total} ${s.total === 1 ? 'session' : 'sessions'}`));
  }
  return sec;
}
