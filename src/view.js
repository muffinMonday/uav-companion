// Where the map sits when a window opens: the tapped coordinate is centred, and a window that would not fit above it scrolls inside.

const PHONE_MAX = 520;
const isPhone = () => window.innerWidth <= PHONE_MAX;

/** Width of the side panel when it covers part of the map (desktop only; on a phone the panel is closed first), else 0. */
export function panelInset() {
  const p = document.getElementById('panel');
  return p && !p.hidden && !isPhone() ? p.offsetWidth + 24 : 0;
}

/** Pans so `latlng` is in the middle of the visible map (left of a docked side panel), keeping the zoom. */
export function centreOn(map, latlng, { animate = true, zoom, low = 0.5 } = {}) {
  const z = zoom ?? map.getZoom();
  const p = map.project(latlng, z);
  p.x += panelInset() / 2;
  p.y -= (low - 0.5) * map.getSize().y; // `low` is how far down the map the point sits (0.5 = the middle)
  map.setView(map.unproject(p, z), z, { animate });
}

/** The tallest an expanded marker window can be: 85% of the map on a desktop, 60% on a phone (so the map stays reachable around it). */
export const expandedMaxHeight = (map) => Math.floor(map.getSize().y * (isPhone() ? 0.6 : 0.85));
/** Whether marker windows open expanded when the visitor has not chosen: yes on a desktop, collapsed on a phone. */
export const defaultExpanded = () => !isPhone();

/**
 * The tallest a window can be while still fitting in the space above a centred point: half the map, minus the gap the
 * pin takes (`offsetY`, how far above the point the window starts), the pointer tip and the search row at the top.
 */
export function popupMaxHeight(map, offsetY = 0, low = 0.5, top = 64) {
  return Math.max(160, Math.floor(map.getSize().y * low - Math.abs(offsetY) - 28 - top));
}

/** Where a checked point sits on a phone map (fraction of the height from the top): low, so the point-check window has most of the map above it; the point stays at least 96 px above the bottom edge (the bottom navigation and the safe area). */
export const pointLow = (map) => { const h = map.getSize().y; return Math.min(0.86, Math.max(0.5, (h - 96) / h)); };
/** Room kept free above a point-check window on a phone: the search button. */
export const POINT_TOP = 56;
/** Width limits of the point-check window: on a phone about 360 px, never wider than the screen less a 32 px margin; on a desktop a little narrower. */
export const popupWidths = (w) => (w <= PHONE_MAX ? { minWidth: Math.min(360, w - 32), maxWidth: Math.min(400, w - 32) } : { minWidth: 300, maxWidth: 360 });

// ---- the point-check window's own sizing --------------------------------------------------------------------------------------------------------------
// popupMaxHeight() above is derived from where the point sits (half the map on a desktop), which clipped the window even on a large display. A checked point is
// instead placed LOW on the visible map, just above the bottom navigation and the safe area, and the window may use everything above it down from the status
// bar / search row, so its height is bounded by the viewport and not by an anchor-derived guess. A window still taller than that scrolls inside (short or landscape
// screens, enlarged text, an open explanation).
let insetProbe = null;
/** One safe-area inset in px ('top' | 'bottom'): read through a hidden element, because env() is only available to CSS. */
function safeInset(side) {
  try {
    if (!insetProbe || !insetProbe.isConnected) {
      insetProbe = document.createElement('div');
      insetProbe.setAttribute('aria-hidden', 'true');
      insetProbe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)';
      document.body.append(insetProbe);
    }
    return parseFloat(getComputedStyle(insetProbe)[side === 'top' ? 'paddingTop' : 'paddingBottom']) || 0;
  } catch { return 0; }
}
const TIP = 28; // the pointer under a Leaflet window plus its gap
/** Height of the default point-check content (title row, verdict, weather carousel, notes, button): what the window is planned for before it has been measured. */
export const POINT_CHECK_H = 520;
/**
 * Where a checked point goes on the map and how tall its window may be, from the visible viewport.
 * `contentH` is the height the window wants (its measured content height, or POINT_CHECK_H before there is one). The point sits as high on the map as that allows
 * (the middle at the highest, so a tall display needs no panning to speak of) and never lower than the navigation and the safe area permit; when even the lowest
 * spot cannot hold the content, the window scrolls inside.
 * Returns { low, lowMax, maxHeight }: `low` is the fraction of the map height at which the point sits (use with centreOn), `lowMax` the lowest allowed, `maxHeight` the limit in px.
 */
export function pointCheckLayout(map, offsetY = 0, contentH = POINT_CHECK_H) {
  const vv = window.visualViewport, vh = vv?.height || window.innerHeight;
  const rect = map.getContainer().getBoundingClientRect(), mapH = Math.max(1, map.getSize().y);
  const topReserve = (isPhone() ? POINT_TOP : 64) + safeInset('top'); // the search row (and the status bar) stay uncovered
  const nav = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--shell-nav-bottom-h')) || 0; // the bottom navigation, 0 when there is none
  const bottomReserve = nav + safeInset('bottom') + 24; // navigation, home indicator and a little air under the pin
  const visibleBottom = Math.min(rect.bottom, (vv?.offsetTop || 0) + vh) - rect.top;
  const lowMax = Math.min(0.9, Math.max(0.5, (visibleBottom - bottomReserve) / mapH));
  const above = Math.abs(offsetY) + TIP + topReserve; // what the window cannot use above the pin
  const low = Math.min(lowMax, Math.max(0.5, (contentH + above) / mapH));
  return { low, lowMax, maxHeight: Math.max(120, Math.floor(low * mapH - above)) };
}
