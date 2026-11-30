// Keyset paging for the Trip Funds lists: the pure state (a stack of "page starts") and the Previous / Next control. A page is fetched with the last entry of the
// page before it (the cursor), so entries that arrive while someone browses land on page 1 and never shift or repeat the pages after it. Only the cursors are kept, never the rows of other pages.
export const PAGE_SIZE = 30;

/** { cursors: [null, lastOfPage1, ...], index } */
export const newPager = () => ({ cursors: [null], index: 0 });
export const pagerCursor = (p) => p.cursors[p.index];
/** Moves to the next page; `lastRow` is the last row of the page on screen. */
export function pagerNext(p, lastRow) {
  if (!lastRow) return p;
  const cursors = p.cursors.slice(0, p.index + 1); cursors.push({ created_at: lastRow.created_at, id: lastRow.id });
  return { cursors, index: p.index + 1 };
}
export const pagerPrev = (p) => (p.index > 0 ? { cursors: p.cursors, index: p.index - 1 } : p);
export const pageCount = (total, size = PAGE_SIZE) => Math.max(1, Math.ceil((Number(total) || 0) / size));
/** "Page 2 of 4 · 97 entries" (just "Page 2" when the total is unknown). `noun` is [singular, plural]. */
export function pageLabel(index, total, noun = ['entry', 'entries']) {
  if (!Number.isFinite(total)) return `Page ${index + 1}`;
  return `Page ${Math.min(index + 1, pageCount(total))} of ${pageCount(total)} · ${total} ${total === 1 ? noun[0] : noun[1]}`;
}

/** A Previous / "Page N of M" / Next bar; `id` prefixes the element ids. `set` takes { index, total, hasMore, loading, noun }. */
export function pagerBar(id, { onPrev, onNext }) {
  const node = document.createElement('nav'); node.className = 'tf-pager'; node.id = id; node.tabIndex = -1; node.setAttribute('aria-label', 'Pages');
  const mk = (text, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn small'; b.textContent = text; b.addEventListener('click', fn); return b; };
  const prev = mk('← Previous', () => onPrev()), next = mk('Next →', () => onNext());
  prev.id = id + '-prev'; next.id = id + '-next';
  const label = document.createElement('span'); label.className = 'tf-pager-label hint'; label.id = id + '-label'; label.setAttribute('role', 'status');
  node.append(prev, label, next);
  return {
    node, prev, next, label,
    set({ index, total, hasMore, loading, noun }) {
      const af = document.activeElement;
      label.textContent = loading ? 'Loading…' : pageLabel(index, total, noun);
      prev.disabled = index === 0; next.disabled = !hasMore;
      // a button that was just used and is now off would drop keyboard focus to the page: hand it to the other button, or to the bar itself
      if ((af === prev && prev.disabled) || (af === next && next.disabled)) { const other = af === prev ? next : prev; (other.disabled ? node : other).focus({ preventScroll: true }); }
    },
  };
}
