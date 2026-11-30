// Community flying areas, Explorer: the "Flying areas" section of the Explore tab (the Flight sessions hub). It lists approved, currently published areas (summary rows from
// explore_public_areas), nearest first when a centre is known, otherwise most recently approved first, 15 per page by cursor (Previous / Next, page indicator and total), no result limit.
//   - Guests and signed-in people see the same thing. Nothing is requested until the section is opened; location is never read from the device. A centre comes only from
//     the map centre (when the person picks a distance) or from coordinates / a map link typed into the search box (parsed here, never sent to a place-search service).
//   - "Show on map" fetches the one full public record (get_public_area), opens the existing unified details panel and centres the map on the area.
//   - States: loading, empty, error with Try again, refused search, a failed page change keeps the page. A stale response (an older search) is dropped.
import { el } from '../cards.js';
import { parseCoordinates } from '../coordparse.js';
import { formatArea, ENVIRONMENTS, ACCESS } from './core.js';
import { buildFilter, PAGE, RADII } from './explorer-api.js';
import { buildPager } from './pager.js';

const btn = (label, cls = 'btn small') => { const b = el('button', cls, label); b.type = 'button'; return b; };

/**
 * @param {object} o
 * @param {ReturnType<import('./explorer-api.js').createExploreApi>} o.api
 * @param {L.Map} o.map
 * @param {(areaId: string, beforeOpen: () => void) => Promise<boolean>} o.showOnMap  reads the area, calls beforeOpen (the hub steps aside), opens the details panel and centres the map; resolves false when the area is no longer published
 * @param {(text: string) => void} [o.toast]
 */
export function createAreasExplorer({ api, map, showOnMap, toast = () => {} }) {
  const blank = () => ({ items: [], hasMore: false, page: 1, cursors: [null], next: null, snapshot: null, total: null });
  let s = { status: 'idle', ...blank(), query: '', near: 'any', center: null, hint: '', error: '' };
  let seq = 0, ctrl = null, focusList = false;

  // typed coordinates are the centre, never a name search
  const filterOf = () => buildFilter({ query: s.center?.kind === 'coords' ? '' : s.query, center: s.center, radiusKm: s.near === 'any' ? null : Number(s.near) });

  /**
   * Loads page `target` by cursor. A new search (`fresh`) starts again at page 1 with a new snapshot; Previous and Next reuse the snapshot and the cursor kept for that page, so
   * what is on a page does not depend on what was published since the first page was read. A failed page change keeps the page on screen.
   */
  async function fetchPage(target, { fresh = false, repaint }) {
    const me = ++seq; ctrl?.abort?.(); ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    if (fresh) s = { ...s, ...blank(), status: 'loading', error: '' }; else s = { ...s, status: 'paging', error: '' };
    repaint();
    try {
      const r = await api.page(filterOf(), s.cursors[target - 1] ?? null, s.snapshot, PAGE, ctrl?.signal);
      if (me !== seq) return;
      const cursors = s.cursors.slice(0, target); if (r.next) cursors[target] = r.next;
      s = { ...s, status: 'ready', items: r.items, hasMore: r.hasMore, page: target, cursors, next: r.next, snapshot: r.snapshot, total: r.total };
      if (!fresh) focusList = true;
    } catch (e) {
      if (me !== seq || e?.code === 'aborted') return;
      s = { ...s, status: fresh ? 'error' : 'ready', error: e?.message ?? 'Community flying areas could not be loaded.', errorCode: e?.code };
    }
    repaint();
  }
  const load = ({ repaint }) => fetchPage(1, { fresh: true, repaint });

  /** Reads the search box: coordinates or a map link set the centre (nearest first); anything else is a name search. */
  function apply(text, near, repaint) {
    const t = String(text ?? '').trim();
    let center = null, hint = '';
    const c = t ? parseCoordinates(t) : null;
    if (c && !c.ok) hint = c.error;
    else if (c?.ok) { const p = c.candidates[0]; center = { lat: p.lat, lng: p.lon, kind: 'coords', text: t }; hint = `Nearest to ${p.label}`; }
    if (!center && near !== 'any') { const m = map.getCenter().wrap(); center = { lat: m.lat, lng: m.lng, kind: 'map', text: '' }; hint = `Within ${near} km of the map centre`; }
    else if (center && near !== 'any') hint += `, within ${near} km`;
    s = { ...s, query: t, near, center, hint };
    if (c && !c.ok) { seq++; s = { ...s, ...blank(), status: 'ready', error: '' }; repaint(); return; } // not usable coordinates: say why, ask nothing
    load({ repaint });
  }

  function row(it, { repaint, showOnMapRow }) {
    const r = el('div', 'ses-row area-ex-row'); r.dataset.id = it.areaId;
    const top = el('div', 'ses-top'); top.append(el('b', 'ses-title', it.name)); r.append(top);
    const meta = [Number.isFinite(it.distanceKm) ? `About ${it.distanceKm < 1 ? 'under 1' : it.distanceKm.toFixed(1)} km away` : '', formatArea(it.areaM2), it.spotCount ? `${it.spotCount} setup spot${it.spotCount === 1 ? '' : 's'}` : 'No setup spots mapped'].filter(Boolean);
    r.append(el('small', 'ses-count', meta.join(' · ')));
    { // approved site details (environment and access only; the rest is in the details panel). Access that is not public is marked; a missing one is not shown as public.
      const tags = el('ul', 'area-attr-tags area-ex-attrs'); const at = it.attributes ?? {};
      if (at.environment) tags.append(el('li', '', ENVIRONMENTS[at.environment]));
      if (at.access) { const li = el('li', at.access === 'public' ? '' : 'is-caution', ACCESS[at.access]); li.dataset.access = at.access; tags.append(li); }
      if (tags.children.length) r.append(tags);
    }
    const bs = el('div', 'btn-row'); const b = btn('Show on map'); b.dataset.act = 'show-area';
    b.addEventListener('click', async () => {
      b.disabled = true;
      try { const ok = await showOnMapRow(it); if (ok === false) { toast('This community flying area is no longer published.'); s = { ...s, items: s.items.filter((x) => x.areaId !== it.areaId) }; repaint(); } }
      catch { toast('That flying area could not be opened. Check the connection and try again.'); }
      b.disabled = false;
    });
    bs.append(b); r.append(bs);
    return r;
  }

  return {
    /** Draws the section into `f`. `repaint` redraws the hub; `close` steps the hub aside before the map shows the area. */
    draw(f, { repaint, close }) {
      f.append(el('p', 'hint', 'Community-recommended places to fly, approved by an administrator. They are not flight authorization: check official restrictions, access and local conditions first.'));
      const form = el('form', 'ses-filters area-ex-filters'); form.setAttribute('role', 'search');
      const q = el('input'); q.type = 'search'; q.id = 'area-ex-q'; q.placeholder = 'Search by name, or enter coordinates'; q.value = s.query; q.maxLength = 120; q.setAttribute('aria-label', 'Search flying areas by name, or enter coordinates to see the nearest');
      const near = el('select'); near.id = 'area-ex-near'; near.setAttribute('aria-label', 'Distance from the map centre or the coordinates');
      near.append(new Option('Anywhere', 'any')); for (const k of RADII) near.append(new Option(`Within ${k} km`, String(k))); near.value = s.near;
      form.append(q, near);
      const go = () => apply(q.value, near.value, repaint);
      form.addEventListener('submit', (e) => { e.preventDefault(); go(); });
      near.addEventListener('change', go);
      f.append(form);
      if (s.hint) f.append(el('small', 'hint area-ex-hint', s.hint));
      if (s.status === 'idle') { queueMicrotask(() => load({ repaint })); f.append(el('p', 'hint', 'Loading flying areas…')); return; }
      if (s.status === 'loading') { f.append(el('p', 'hint', 'Loading flying areas…')); return; }
      if (s.status === 'error') { f.append(el('p', 'hint', s.error || 'Community flying areas could not be loaded.')); const r = btn('Try again'); r.dataset.act = 'retry'; r.addEventListener('click', () => load({ repaint })); f.append(r); return; }
      if (!s.items.length && s.page === 1) { f.append(el('p', 'hint ses-empty', 'No flying areas match. Try another name, a wider distance, or search Anywhere.')); return; }
      const list = el('div', 'area-ex-list'); list.tabIndex = -1; list.setAttribute('aria-label', `Flying areas, page ${s.page}`); if (s.status === 'paging') list.setAttribute('aria-busy', 'true');
      for (const it of s.items) list.append(row(it, { repaint, showOnMapRow: (x) => showOnMap(x.areaId, close) }));
      if (!s.items.length) list.append(el('p', 'hint ses-empty', 'Nothing is left on this page: some areas were unpublished. Go back a page.'));
      f.append(list);
      if (s.error) { const e = el('p', 'hint area-ex-error', s.error); e.setAttribute('role', 'alert'); f.append(e); }
      if (s.page > 1 || s.hasMore) {
        const pg = buildPager({ page: s.page, total: s.total, pageSize: PAGE, hasPrev: s.page > 1, hasNext: s.hasMore && !!s.next, busy: s.status === 'paging', noun: 'area', label: 'Flying areas pages',
          onPrev: () => fetchPage(s.page - 1, { repaint }), onNext: () => fetchPage(s.page + 1, { repaint }) });
        f.append(pg);
      } else if (s.total > 0) f.append(el('p', 'hint area-ex-count', `${s.total} ${s.total === 1 ? 'area' : 'areas'}`));
      if (focusList) { focusList = false; setTimeout(() => { try { if (list.isConnected) { list.focus({ preventScroll: true }); list.scrollIntoView({ block: 'start' }); } } catch { /* detached */ } }, 0); }
    },
    reset() { seq++; ctrl?.abort?.(); focusList = false; s = { status: 'idle', ...blank(), query: '', near: 'any', center: null, hint: '', error: '' }; },
    state: () => s,
  };
}
