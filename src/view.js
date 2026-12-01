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
