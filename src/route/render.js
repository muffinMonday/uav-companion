// Draws itinerary legs on a Leaflet map: a broad band in the trip colour, chevrons fitted inside it, and always-on distance labels. Road routes follow their
// geometry; a straight-line fallback is a dashed band with a "straight line" label. Everything is computed in layer (pixel) space and redrawn when the view
// changes (zoom, pan); nothing here ever asks for a route. The map's own rotation turns the layer pane, so bands and chevrons turn with the map for free and the
// labels (markers) stay upright through the existing marker patch in maprotate.js.
// A road that stops short of a stop (result.snapped: the stop is off the road network) keeps its band, chevrons and driving label; the displacement between the road end
// point and the stop is a separate dotted connector with its own label ("Off-road gap: 340 m direct"), drawn over the stop's own pin position. It is a straight line, not a route.
// Three kinds of leg, told apart by more than colour: a driving road (solid band, distance and time), a walking route (short-dashed band following the walking geometry, the
// label starts "Walking:" and carries a pedestrian pictogram) and a straight-line fallback (long-dashed band, "≈ ... straight line"). A walking route that stops short of a stop gets the same dotted
// connector as a driving one. Which a leg is comes from result.profile / result.state, never from its distances.
import { BAND, bandStyle, chevronMarks, chevronShape, armFor, cumulative, clipStraight, visibleSpan, layoutLabels, labelText, gapLabelText, simplifyIdx } from './geometry.js';
import { assignLanes } from './overlap.js';
import { gapLevel, isWalk } from './result.js';

const hex = (c) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(c)); if (!m) return null; const n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
/** Chevron ink that stays readable on the trip colour: white on dark and mid colours, near-black on light ones. */
export function inkFor(color) {
  const rgb = hex(color);
  if (!rgb) return '#fff';
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  return L > 0.4 ? '#1b1b1b' : '#fff';
}

/**
 * `entries`: [{ layer, leg, result, color, bold, overnight, hotel ('from' | 'to' | undefined), pending }]; `layer` is the layer group each leg goes to (the caller clears them before each draw).
 * `fmt(m)` formats a distance in the person's units; `pins()` returns the on-screen pin positions as latlngs.
 */
/** The off-road gaps of a road result as drawable segments: [{ side:'origin'|'dest', m, level, a:[lat,lon], b:[lat,lon] }] (a to b is the straight displacement). */
export function gapsOf(result) {
  if (result?.state !== 'road' || !result.snapped) return [];
  const out = [];
  if (result.originGapM > 0) out.push({ side: 'origin', m: result.originGapM, level: gapLevel(result.originGapM), a: result.requested.from, b: result.roadStart });
  if (result.destGapM > 0) out.push({ side: 'dest', m: result.destGapM, level: gapLevel(result.destGapM), a: result.roadEnd, b: result.requested.to });
  return out;
}

/** The mark in front of an automatic hotel leg's label and its words: from the hotel in the morning, back to it in the evening. */
const HOTEL_TAG = { from: '\u{1F3E8}\u2192 ', to: '\u2192\u{1F3E8} ' };
const HOTEL_WORDS = { from: 'from hotel', to: 'to hotel' };

export function createRouteRenderer({ L, map, el, fmt, pins = () => [] }) {
  const bearing = () => map._rot?.bearing?.() ?? 0;
  // layer point -> screen-aligned point: undoes the pane rotation (`rotate(-bearing)`), so label rectangles are compared as they look
  const screen = (p) => { const a = (bearing() * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return { x: p.x * c - p.y * s, y: p.x * s + p.y * c }; };
  // The pixel path to draw for a road's coordinates, and the same selection of the stored coordinates (`ll`, for a band that is not moved into a lane).
  // In Web Mercator a point's pixel position at zoom z is its position at zoom 0 times 2^z, so each geometry is projected once (kept per coordinate array; the
  // router hands out the same array until the stored route changes) and a draw is a multiply and a round; the rounding is the one map.latLngToLayerPoint does.
  // Only the points that matter at half a pixel are kept. Panning moves every point by whole pixels, so what is kept depends on the zoom alone and is worked
  // out once per zoom, not on every draw. Any projection other than Web Mercator takes the map's own path, with no cache.
  const unit = new WeakMap();
  const mercator = () => map.options.crs === L.CRS.EPSG3857;
  function shape(coords) {
    if (!mercator()) {
      const raw = coords.map(([lat, lon]) => { const q = map.latLngToLayerPoint([lat, lon]); return { x: q.x, y: q.y }; }), keep = simplifyIdx(raw);
      return { pts: keep.map((i) => raw[i]), ll: keep.map((i) => coords[i]) };
    }
    let u = unit.get(coords);
    if (!u) { const p0 = new Float64Array(coords.length * 2); coords.forEach(([lat, lon], i) => { const q = map.options.crs.latLngToPoint(L.latLng(lat, lon), 0); p0[2 * i] = q.x; p0[2 * i + 1] = q.y; }); u = { p0, k: NaN, ax: null, ll: null }; unit.set(coords, u); }
    const k = Math.pow(2, map.getZoom()), o = map.getPixelOrigin();
    if (u.k !== k) {
      const n = coords.length, abs = new Array(n);
      for (let i = 0; i < n; i++) abs[i] = { x: Math.round(u.p0[2 * i] * k), y: Math.round(u.p0[2 * i + 1] * k) };
      const keep = simplifyIdx(abs);
      u.k = k; u.ll = keep.map((i) => coords[i]); u.ax = keep.map((i) => abs[i]);
    }
    return { pts: u.ax.map((q) => ({ x: q.x - o.x, y: q.y - o.y })), ll: u.ll };
  }
  const toLL = (p) => map.layerPointToLatLng([p.x, p.y]);
  function viewTest(pad) {
    const size = map.getSize(), b = bearing();
    return (p) => {
      const c = map.layerPointToContainerPoint([p.x, p.y]);
      if (b) { const r = Math.hypot(size.x, size.y) / 2 + pad; return Math.hypot(c.x - size.x / 2, c.y - size.y / 2) <= r; } // turned: a circle that holds the view
      return c.x >= -pad && c.x <= size.x + pad && c.y >= -pad && c.y <= size.y + pad;
    };
  }

  function draw(entries) {
    if (!entries.length) return;
    const size = map.getSize();
    const near = viewTest(Math.max(size.x, size.y) * 0.5), onScreen = viewTest(0);
    // 1. pixel paths, in a fixed order (selected first, then by key) so every choice below is the same on every draw
    // A straight leg can be thousands of kilometres (a flight on the day's chain): only the part inside a window around the view is drawn and worked on (a leg wholly outside has
    // nothing on screen), or lanes, chevrons and labels would cost the leg's whole length in pixels on every draw. A rotated map keeps the same circle, so a square around it holds it.
    const c = map.containerPointToLayerPoint([size.x / 2, size.y / 2]), rad = Math.hypot(size.x, size.y) / 2 + Math.max(size.x, size.y);
    const win = { x0: c.x - rad, y0: c.y - rad, x1: c.x + rad, y1: c.y + rad };
    const items = entries.flatMap((e) => {
      let { pts, ll } = shape(e.result.coords);
      const road = e.result.state === 'road', st = bandStyle({ road, overnight: e.overnight, walking: isWalk(e.result) });
      const cut = clipStraight(pts, win, st.spacing);
      if (!cut) return [];
      if (cut !== pts) { pts = cut; ll = cut.map(toLL); }
      return [{ ...e, key: e.result.key + (e.bold ? '*' : ''), pts, ll, ...cumulative(pts), width: e.bold ? BAND.bold : BAND.normal }];
    }).sort((a, b) => (a.bold === b.bold ? (a.result.key < b.result.key ? -1 : a.result.key > b.result.key ? 1 : 0) : a.bold ? -1 : 1));
    // 2. parallel lanes where two legs run over the same road in opposite directions (the overlapping stretch only)
    assignLanes(items, { lane: (it) => it.width * 0.5 + 1.5 });
    // 3. bands and chevrons; the emphasised (selected) legs are drawn last, so they lie on top where legs share a road
    for (const it of [...items].reverse()) {
      const road = it.result.state === 'road', walking = isWalk(it.result), ink = inkFor(it.color);
      const cls = ['route-band', it.bold ? 'bold' : '', road ? (walking ? 'walk' : 'road') : 'route-fallback fallback', it.overnight ? 'overnight' : ''].filter(Boolean).join(' ');
      const ll = it.drawPts ? it.drawPts.map(toLL) : it.ll, st = bandStyle({ road, overnight: it.overnight, walking }), dashed = !!st.dash;
      L.polyline(ll, { color: it.color, weight: it.width + 4, opacity: 1, className: 'route-case' + (it.bold ? ' bold' : ''), interactive: false, lineCap: 'butt', lineJoin: 'round', dashArray: st.dash, noClip: dashed }).addTo(it.layer);
      L.polyline(ll, { color: it.color, weight: it.width, opacity: it.bold ? 0.92 : 0.62, className: cls, interactive: false, lineCap: st.cap, lineJoin: 'round', dashArray: st.dash, noClip: dashed }).addTo(it.layer);
      // all the chevrons of a leg are one path of separate three-point strokes: a long day has hundreds, and one SVG element each was most of the layers drawn
      const marks = chevronMarks(it.drawPts ?? it.pts, { inView: near, spacing: st.spacing, first: st.first });
      if (marks.length) L.polyline(marks.map((m) => chevronShape(m, 3.4, armFor(it.width)).map(toLL)), { color: ink, weight: 2.1, opacity: 0.95, className: 'route-chev', interactive: false, smoothFactor: 0, lineCap: 'round', lineJoin: 'round' }).addTo(it.layer);
    }
    // 3b. off-road gaps of snapped roads: a dotted straight connector from the road end point to the stop (or from the stop to the road start), no chevrons, no lane
    const gapPx = (a, b) => [a, b].map((ll) => { const q = map.latLngToLayerPoint(ll); return { x: q.x, y: q.y }; });
    for (const it of items) it.gaps = gapsOf(it.result).map((g) => ({ ...g, pts: gapPx(g.a, g.b) }));
    for (const it of [...items].reverse()) {
      for (const g of it.gaps) {
        const ll = [toLL(g.pts[0]), toLL(g.pts[1])], w = it.bold ? 3.4 : 2.8, cls = `route-gap ${g.side}${g.level === 'minor' ? ' minor' : ''}${it.bold ? ' bold' : ''}`;
        L.polyline(ll, { color: it.color, weight: w + 3, opacity: 1, className: 'route-gap-case', interactive: false, lineCap: 'round', dashArray: '0.1 7', noClip: true }).addTo(it.layer);
        L.polyline(ll, { color: it.color, weight: w, opacity: it.bold ? 0.95 : 0.8, className: cls, interactive: false, lineCap: 'round', dashArray: '0.1 7', noClip: true }).addTo(it.layer);
      }
    }
    // 4. labels, one per leg, placed without overlap (geometry.js documents the degradation order)
    const pinBoxes = pins().map((ll) => { const p = map.latLngToLayerPoint(ll), s = screen(p); return { x: s.x, y: s.y - 18, w: 32, h: 44 }; });
    // the road labels come first (they take the best places); then each off-road gap, laid out by the same rules along its own short connector
    const legItems = items.map((it) => {
      const pts = it.drawPts ?? it.pts, c = it.drawPts ? cumulative(pts) : it;
      const texts = labelText(it.result, fmt);
      const tag = HOTEL_TAG[it.hotel] ?? ''; // an automatic hotel leg carries a small hotel mark in front of its figures (no new colour, no extra words)
      return { key: it.key, pts, cum: c.cum, texts: { full: tag + texts.full, compact: tag + texts.compact }, span: visibleSpan(pts, c.cum, onScreen), dupKey: `${it.result.key}|${texts.full}` };
    });
    const gapItems = items.flatMap((it) => it.gaps.map((g) => {
      const c = cumulative(g.pts), texts = gapLabelText(g.m, fmt, g.side, it.result.profile);
      return { key: `${it.key}#${g.side}`, pts: g.pts, cum: c.cum, texts: { full: texts.full, compact: texts.compact }, span: visibleSpan(g.pts, c.cum, onScreen), dupKey: `${it.result.key}#${g.side}|${texts.full}` };
    }));
    const placed = layoutLabels([...legItems, ...gapItems], { screen, obstacles: pinBoxes });
    for (const it of items) {
      const spot = placed.get(it.key);
      if (spot && !spot.omitted) {
        const t = labelText(it.result, fmt);
        const lab = el('span', `dist-label-text seg-label route-label ${it.result.state === 'road' ? 'road' : 'fallback'}${isWalk(it.result) ? ' walk' : ''}${it.result.snapped ? ' snapped' : ''}${it.bold ? ' bold' : ''}${it.overnight ? ' overnight' : ''}${it.hotel ? ` hotel-leg hotel-${it.hotel}` : ''}`, spot.text);
        lab.style.borderColor = it.color;
        lab.setAttribute('role', 'img'); lab.setAttribute('aria-label', t.aria + (it.hotel ? `, ${HOTEL_WORDS[it.hotel]}` : it.overnight ? ', overnight leg' : ''));
        if (it.hotel) { lab.title = HOTEL_WORDS[it.hotel]; lab.dataset.hotel = it.hotel; }
        lab.dataset.state = it.result.state; lab.dataset.mode = spot.mode;
        if (it.result.state === 'road') lab.dataset.profile = it.result.profile;
        if (it.pending) lab.dataset.pending = '1';
        L.marker(toLL({ x: spot.x, y: spot.y }), { icon: L.divIcon({ className: 'dist-label route-label-box', html: lab, iconSize: null }), interactive: false, keyboard: false }).addTo(it.layer);
      }
      for (const g of it.gaps) {
        const gs = placed.get(`${it.key}#${g.side}`);
        if (!gs || gs.omitted) continue;
        const gt = gapLabelText(g.m, fmt, g.side, it.result.profile);
        const glab = el('span', `dist-label-text seg-label route-label gap${g.level === 'minor' ? ' minor' : ''}${it.bold ? ' bold' : ''}`, gs.text);
        glab.style.borderColor = it.color;
        glab.title = gt.title; // desktop hover; the same words are the accessible text, and the route summary repeats them
        glab.setAttribute('role', 'img'); glab.setAttribute('aria-label', gt.aria);
        glab.dataset.state = 'gap'; glab.dataset.side = g.side; glab.dataset.mode = gs.mode;
        if (it.pending) glab.dataset.pending = '1';
        L.marker(toLL({ x: gs.x, y: gs.y }), { icon: L.divIcon({ className: 'dist-label route-label-box', html: glab, iconSize: null }), interactive: false, keyboard: false }).addTo(it.layer);
      }
    }
  }
  return { draw };
}
