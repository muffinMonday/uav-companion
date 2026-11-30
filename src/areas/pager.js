// A Previous / Next pager with a page indicator and a record count, for lists that page by cursor. Pure DOM (el(), textContent only); the caller owns the paging state.
import { el } from '../cards.js';

/** "Page 2 of 4" (or "Page 2" when the total is not known) and "46 areas". */
export function pagerText({ page, total = null, pageSize, noun = 'item', nouns = noun + 's' }) {
  const pages = Number.isInteger(total) && total >= 0 ? Math.max(1, Math.ceil(total / pageSize)) : null;
  const where = pages ? `Page ${page} of ${pages}` : `Page ${page}`;
  const count = Number.isInteger(total) ? `${total} ${total === 1 ? noun : nouns}` : '';
  return { where, count, pages };
}

/**
 * @param {{ page: number, total?: number|null, pageSize: number, hasPrev: boolean, hasNext: boolean, busy?: boolean, noun?: string, nouns?: string, label?: string, onPrev: () => void, onNext: () => void }} o
 * @returns {HTMLElement} a <nav> whose buttons carry data-act="page-prev" / "page-next" and whose status text is a polite live region
 */
export function buildPager(o) {
  const nav = el('nav', 'pager'); nav.setAttribute('aria-label', o.label || 'Pages'); if (o.busy) nav.setAttribute('aria-busy', 'true');
  const mk = (label, act, on, enabled) => { const b = el('button', 'btn small', label); b.type = 'button'; b.dataset.act = act; b.disabled = !enabled || !!o.busy; b.addEventListener('click', on); return b; };
  const t = pagerText(o);
  const mid = el('span', 'pager-status', t.count ? `${t.where} · ${t.count}` : t.where); mid.setAttribute('role', 'status'); mid.dataset.page = String(o.page);
  nav.append(mk('‹ Previous', 'page-prev', o.onPrev, o.hasPrev), mid, mk('Next ›', 'page-next', o.onNext, o.hasNext));
  return nav;
}
