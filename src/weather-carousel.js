// The two-page weather carousel shared by the marker window and the point-check window (one implementation, two hosts).
//   page 1 "Conditions": the metric tiles (elevation, average temperature, average wind, peak gust)
//   page 2 "Rain forecast": the hourly rain chart (cards.js rainBlock) or a one-line reason there is none
// Swipe (touch and mouse, through pointer events), the two arrow buttons and the Left/Right/Home/End keys change the page. The track is as tall as its tallest page, so the
// card never changes height. The page chosen is remembered per location key while the same location stays on screen; a new window for a place starts on page 1
// (call forgetWeatherPage(key) when a window is built). Nothing here fetches data: the caller passes what it already holds.
// A swipe that starts inside the carousel never reaches the popup's dismiss gesture: `.wxc-view` is in swipe.js IGNORE (the gesture never starts), and the
// carousel's own handlers stop the touch events at the carousel.
import { el, statsGrid, rainBlock } from './cards.js';

const pages = new Map(); // location key -> page index
const SWIPE_MIN = 36;    // px a drag has to travel sideways to turn the page

export const forgetWeatherPage = (key) => { pages.delete(key); };

const ARROW = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;

/**
 * `key`   the location (a marker id, or "lat,lon" for a point check): the page is kept while it stays the same
 * `pages` [{ label, node }] in order; the first is the default
 * `onPage(i)` optional, called after the page changed (tests, resizing a Leaflet popup)
 * With a single page there is nothing to turn: that page is returned bare.
 */
export function weatherCarousel({ key, pages: list, onPage }) {
  const usable = list.filter((p) => p?.node);
  if (usable.length < 2) return usable[0]?.node ?? null;
  let at = Math.min(pages.get(key) ?? 0, usable.length - 1);

  const root = el('div', 'wxc'); root.setAttribute('role', 'group'); root.setAttribute('aria-roledescription', 'carousel'); root.setAttribute('aria-label', 'Weather');
  const view = el('div', 'wxc-view'); view.tabIndex = 0; view.setAttribute('aria-live', 'polite');
  const track = el('div', 'wxc-track');
  const slides = usable.map((p, i) => {
    const s = el('div', 'wxc-page'); s.setAttribute('role', 'group'); s.setAttribute('aria-roledescription', 'slide'); s.setAttribute('aria-label', `${p.label}, ${i + 1} of ${usable.length}`);
    s.append(p.node); track.append(s); return s;
  });
  view.append(track);
  const nav = el('div', 'wxc-nav');
  const prev = el('button', 'wxc-arrow'); prev.type = 'button'; prev.innerHTML = ARROW('M15 6l-6 6 6 6'); prev.setAttribute('aria-label', 'Previous weather page'); prev.title = 'Previous';
  const next = el('button', 'wxc-arrow'); next.type = 'button'; next.innerHTML = ARROW('M9 6l6 6-6 6'); next.setAttribute('aria-label', 'Next weather page'); next.title = 'Next';
  const title = el('span', 'wxc-title');
  const dots = el('span', 'wxc-dots'); dots.setAttribute('aria-hidden', 'true');
  const dotEls = usable.map(() => { const d = el('i', 'wxc-dot'); dots.append(d); return d; });
  nav.append(prev, title, dots, next);
  root.append(view, nav);

  function paint(announce = true) {
    track.style.setProperty('--wxc-i', String(at)); root.dataset.page = String(at);
    slides.forEach((s, i) => { s.inert = i !== at; s.setAttribute('aria-hidden', String(i !== at)); });
    dotEls.forEach((d, i) => d.classList.toggle('on', i === at));
    title.textContent = usable[at].label;
    prev.disabled = at === 0; next.disabled = at === usable.length - 1;
    view.setAttribute('aria-live', announce ? 'polite' : 'off');
  }
  const go = (i, { announce = true } = {}) => {
    const n = Math.max(0, Math.min(usable.length - 1, i));
    if (n === at) return;
    at = n; pages.set(key, at); paint(announce); onPage?.(at);
  };
  paint(false);

  prev.addEventListener('click', () => go(at - 1));
  next.addEventListener('click', () => go(at + 1));
  view.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(at - 1); } else if (e.key === 'ArrowRight') { e.preventDefault(); go(at + 1); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); } else if (e.key === 'End') { e.preventDefault(); go(usable.length - 1); }
  });

  // Drag (finger or mouse). The CSS gives the view touch-action: pan-y, so a vertical drag still scrolls the window and sideways ones reach us.
  let g = null;
  view.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; g = { id: e.pointerId, x: e.clientX, y: e.clientY, taken: false }; });
  view.addEventListener('pointermove', (e) => {
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (!g.taken && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.2) { g.taken = true; try { view.setPointerCapture(e.pointerId); } catch { /* the pointer is gone */ } }
  });
  const end = (e, cancelled) => {
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y, took = g.taken; g = null;
    if (!cancelled && took && Math.abs(dx) >= SWIPE_MIN && Math.abs(dx) > Math.abs(dy)) go(at + (dx < 0 ? 1 : -1));
  };
  view.addEventListener('pointerup', (e) => end(e, false));
  view.addEventListener('pointercancel', (e) => end(e, true));
  // The popup and the host listen to touch events on their own root (swipe to dismiss, sheet drag): none of them may see a gesture that began here.
  for (const ev of ['touchstart', 'touchmove', 'touchend']) view.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
  root.addEventListener('pointerdown', (e) => e.stopPropagation()); // the sheet's drag starts only on its handle and top bar; keep the card out of it all the same

  return root;
}

/**
 * The block both windows use: the metric tiles and the rain chart as the two pages of one carousel.
 * `tiles` are cards.js tiles (already built), `outlook` is rainOutlook() of the entry or null, `rainNote` says why there is no chart when `outlook` is null.
 * `withRain` false (weather is off, only elevation is known) returns the bare tile grid: there is nothing to turn to.
 */
export function weatherBlock({ key, tiles, outlook = null, rainNote = 'Rain forecast unavailable right now.', withRain = true, onPage }) {
  const grid = statsGrid(tiles);
  if (!withRain) return grid;
  const rain = outlook ? rainBlock(outlook) : el('div', 'rain rain-empty', rainNote);
  return weatherCarousel({ key, pages: [{ label: 'Conditions', node: grid }, { label: 'Rain forecast', node: rain }], onPage });
}
