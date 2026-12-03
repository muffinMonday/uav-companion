// Route drawing geometry: chevron placement and fit, label text, deterministic label placement. Pure, no browser.
import { cumulative, clipStraight, pointAt, tangentAt, chevronMarks, chevronShape, armFor, visibleSpan, simplifyIdx, fmtDuration, labelText, gapLabelText, GAP_NOTE, labelSize, layoutLabels, BAND, CHEVRON_SPACING } from '../src/route/geometry.js';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);
const P = (...a) => a.map(([x, y]) => ({ x, y }));
const near = (a, b, e = 0.01) => Math.abs(a - b) <= e;

// ---------- path basics
const L = P([0, 0], [100, 0], [100, 100]);
const { cum, total } = cumulative(L);
ok(total === 200 && cum.join() === '0,100,200', 'cumulative length');
let q = pointAt(L, cum, 50);
ok(q.x === 50 && q.y === 0 && q.angle === 0, 'a point on the first leg, heading right');
q = pointAt(L, cum, 150);
ok(q.x === 100 && q.y === 50 && near(q.angle, 90), 'a point on the second leg, heading down the screen (90 degrees)');
ok(pointAt(L, cum, -5).x === 0 && pointAt(L, cum, 999).y === 100, 'beyond either end: clamped to the end point');
ok(near(tangentAt(L, cum, 20), 0, 0.5) && near(tangentAt(L, cum, 180), 90, 0.5), 'the tangent follows the local direction of the path, not the overall bearing');

// ---------- chevrons
const straight = P([0, 0], [400, 0]);
let m = chevronMarks(straight);
ok(m.length >= 4 && m.length <= 6 && m.every((c) => c.angle === 0 && c.y === 0), 'a 400 px straight path: chevrons every ~80 px, along the path, pointing along it (' + m.length + ')');
ok(m.slice(1).every((c, i) => near(c.x - m[i].x, CHEVRON_SPACING, 0.01)), 'spacing is the screen-space target');
ok(m[0].x >= 20 && m[m.length - 1].x <= 380, 'none within 20 px of either end (that is where the pins are)');
ok(chevronMarks(P([0, 0], [30, 0])).length === 0, 'a path shorter than 44 px has no chevron');
ok(chevronMarks(P([0, 0], [60, 0])).length === 1, 'a short path has one, in the middle');
const diag = chevronMarks(P([0, 0], [300, 300]));
ok(diag.length > 0 && diag.every((c) => near(c.angle, 45, 0.1)), 'on a diagonal the chevrons point 45 degrees');
const zig = chevronMarks(P([0, 0], [200, 0], [200, 4], [400, 4]));
ok(zig.every((c) => Math.abs(c.angle) < 20), 'a 4 px jog turns the chevrons by less than 20 degrees (the tangent is taken over a window)');
const sharp = chevronMarks(P([0, 0], [100, 0], [100, 100]), { spacing: 100 });
ok(!sharp.some((c) => Math.hypot(c.x - 100, c.y) < 14), 'no chevron sits on a sharp corner (it would point the wrong way)');
ok(chevronMarks(straight, { inView: (p) => p.x > 200 }).every((c) => c.x > 200), 'chevrons outside the view are not generated');
const shifted = chevronMarks(P([500, 300], [900, 300]));
ok(shifted.length === m.length && near(shifted[0].x - 500, m[0].x), 'panning does not move the chevrons along the path: positions are measured from the path start');
ok(chevronMarks(P([0, 0], [100000, 0]), { maxCount: 50 }).length === 50, 'a very long path is capped');

// ---------- chevrons fit inside the band
for (const w of [BAND.normal, BAND.bold]) {
  const arm = armFor(w);
  const shp = chevronShape({ x: 0, y: 0, angle: 0 }, 3.4, arm);
  ok(shp.every((p) => Math.abs(p.y) <= w / 2 - 1) && arm >= 2, `a chevron's arms stay inside a ${w} px band (arm ${arm})`);
  const rot = chevronShape({ x: 10, y: 10, angle: 90 }, 3.4, arm);
  ok(rot.every((p) => Math.abs(p.x - 10) <= w / 2 - 1), 'and a rotated one too');
}
ok(armFor(BAND.normal) <= armFor(BAND.bold), 'a wider band allows a larger chevron');

// ---------- visible span
const span = visibleSpan(straight, cumulative(straight).cum, (p) => p.x >= 100 && p.x <= 300);
ok(span && span[0] >= 90 && span[0] <= 110 && span[1] >= 290 && span[1] <= 310, 'the visible span of a path');
ok(visibleSpan(straight, cumulative(straight).cum, () => false) === null, 'nothing visible: null');

// ---------- label text
ok(fmtDuration(10) === '<1 min' && fmtDuration(60) === '1 min' && fmtDuration(1080) === '18 min' && fmtDuration(3600) === '1 h' && fmtDuration(5400) === '1 h 30 min' && fmtDuration(NaN) === '', 'durations');
const fmt = (v) => (v / 1000).toFixed(1) + ' km';
let t = labelText({ state: 'road', distanceM: 9800, durationS: 1080 }, fmt);
ok(t.full === '9.8 km · 18 min' && t.compact === '9.8 km' && /Driving route, 9\.8 km, about 18 min/.test(t.aria), 'a road label shows driving distance and time');
t = labelText({ state: 'fallback', distanceM: 9800, durationS: null }, fmt);
ok(t.full === '≈ 9.8 km · straight line' && t.compact === '≈ 9.8 km' && /Straight-line distance, 9\.8 km\. Driving route unavailable/.test(t.aria), 'a fallback label says straight line and is marked approximate; its accessible text says the driving route is unavailable');
ok(!/driving/i.test(t.full) && !/driving/i.test(t.compact) && /driving route unavailable/i.test(t.aria), 'a fallback distance is never called a driving distance');

// ---------- label placement
const mkItem = (key, pts, text = '9.8 km · 18 min', o = {}) => { const c = cumulative(pts); return { key, pts, cum: c.cum, texts: { full: text, compact: text.split(' · ')[0] }, span: [0, c.total], ...o }; };
const A = mkItem('a', P([0, 0], [300, 0]));
let out = layoutLabels([A]);
ok(out.get('a').mode === 'full' && near(out.get('a').x, 150) && out.get('a').y === 0, 'a lone leg: the full label at the middle of its path');
const B = mkItem('b', P([0, 0], [300, 0]));
out = layoutLabels([A, B]);
ok(out.get('b').omitted === false && Math.abs(out.get('b').x - 150) >= 60, 'a second leg on the same stretch is moved along its path, not stacked on the first');
out = layoutLabels([mkItem('a', P([0, 0], [300, 0])), mkItem('b', P([0, 0], [300, 0]), '9.8 km · 18 min', { dupKey: 'x' }), mkItem('c', P([0, 0], [300, 0]), '9.8 km · 18 min', { dupKey: 'x' })]);
ok(out.get('c').omitted && out.get('c').reason === 'duplicate' && !out.get('b').omitted, 'identical legs (same road, direction and text) share one label');
const pin = [{ x: 150, y: 0, w: 32, h: 44 }];
out = layoutLabels([A], { obstacles: pin });
ok(out.get('a').mode === 'full' && Math.abs(out.get('a').x - 150) > 30, 'the label avoids a pin standing on its preferred place');
const wall = Array.from({ length: 9 }, (_, i) => ({ x: i * 40, y: 0, w: 40, h: 44 }));
out = layoutLabels([A], { obstacles: wall });
ok(out.get('a').mode === 'forced' && !out.get('a').omitted, 'pins everywhere: the compact label is still placed (it may sit on a pin) rather than dropped');
const tiny = layoutLabels([mkItem('s', P([0, 0], [30, 0]))]);
ok(tiny.get('s').omitted && tiny.get('s').reason === 'short', 'a leg too short to carry a label has none (its accessible text and details remain)');
const nospan = layoutLabels([{ ...A, span: null }]);
ok(nospan.get('a').omitted, 'a leg with nothing on screen has no label');
// crowding: many legs through one stretch
const many = Array.from({ length: 12 }, (_, i) => mkItem('k' + String(i).padStart(2, '0'), P([0, 0], [300, 0])));
out = layoutLabels(many);
const placed = [...out.values()].filter((v) => !v.omitted);
let overlap = 0;
for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) { const a = placed[i], b = placed[j], sa = labelSize(a.text), sb = labelSize(b.text); if (Math.abs(a.x - b.x) * 2 < sa.w + sb.w && Math.abs(a.y - b.y) * 2 < sa.h + sb.h) overlap++; }
ok(placed.length >= 2 && overlap === 0, 'twelve legs over one stretch: the labels that are placed (' + placed.length + ') never overlap; the rest degrade by the documented rule');
ok(JSON.stringify([...layoutLabels(many)]) === JSON.stringify([...layoutLabels(many)]), 'placement is deterministic: the same input gives the same result');
out = layoutLabels([B, A]);
ok(near(out.get('b').x, 150) && Math.abs(out.get('a').x - 150) >= 60, 'the first leg in the order (the selected one, by the caller) wins the preferred place');
// rotation: collisions are tested on the screen-aligned positions
const rotate90 = (p) => ({ x: -p.y, y: p.x });
const vert = mkItem('v', P([0, 0], [0, 300])), horiz = mkItem('h', P([-150, 150], [150, 150]));
out = layoutLabels([vert, horiz], { screen: rotate90 });
ok(!out.get('h').omitted && !out.get('v').omitted, 'with a turned map the rectangles are compared the way the viewer sees them');

// ---------- render-time simplification: fewer points to project and draw, the same line to within half a pixel
{
  const distTo = (pt, a, b) => { const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy, t = l2 ? Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / l2)) : 0; return Math.hypot(a.x + t * dx - pt.x, a.y + t * dy - pt.y); };
  const within = (pts, idx, tol) => pts.every((pt) => { let best = Infinity; for (let k = 1; k < idx.length; k++) best = Math.min(best, distTo(pt, pts[idx[k - 1]], pts[idx[k]])); return best <= tol + 1e-9; });
  const road = Array.from({ length: 4000 }, (_, i) => ({ x: Math.round(i * 0.4 + 6 * Math.sin(i / 90)), y: Math.round(40 * Math.sin(i / 300) + 3 * Math.sin(i / 7)) }));
  const idx = simplifyIdx(road, 0.5);
  ok(idx[0] === 0 && idx[idx.length - 1] === road.length - 1 && idx.every((v, i) => i === 0 || v > idx[i - 1]), 'the first and last points are kept and the indices ascend');
  ok(idx.length < road.length / 3 && within(road, idx, 0.5), 'a dense road keeps a fraction of its points (' + idx.length + ' of ' + road.length + ') and no dropped point is further than half a pixel from the line drawn');
  ok(simplifyIdx(P([0, 0], [10, 0], [20, 0], [30, 0])).join() === '0,3', 'collinear points collapse to the two ends');
  ok(simplifyIdx(P([0, 0], [10, 8], [20, 0])).join() === '0,1,2' && simplifyIdx(P([0, 0], [5, 5])).join() === '0,1' && simplifyIdx(P([3, 3])).join() === '0' && simplifyIdx([]).length === 0, 'a real corner is kept; two points, one point and none are returned as they are');
  ok(simplifyIdx(P([0, 0], [10, 10], [0, 0])).join() === '0,1,2' && simplifyIdx(P([4, 4], [4, 4], [4, 4])).join() === '0,2', 'a path that returns to its start keeps its turning point; identical points collapse');
  const bad = simplifyIdx([{ x: 0, y: 0 }, { x: NaN, y: 2 }, { x: 5, y: 0 }, { x: Infinity, y: 1 }, { x: 9, y: 0 }]);
  ok(bad[0] === 0 && bad[bad.length - 1] === 4 && bad.includes(1) && bad.includes(3), 'points that are not finite are kept and do not hang or throw');
  const huge = Array.from({ length: 60000 }, (_, i) => ({ x: i * 0.05, y: Math.sin(i / 50) * 30 + Math.sin(i * 1.7) * 0.2 }));
  const t0 = performance.now(), hi = simplifyIdx(huge);
  ok(performance.now() - t0 < 1500 && hi.length < huge.length && hi.length > 100, 'sixty thousand points are simplified in well under 1.5 s (' + Math.round(performance.now() - t0) + ' ms) without recursion');
  const zig = Array.from({ length: 20000 }, (_, i) => ({ x: i, y: (i % 2) * 40 })); // every point is a corner: nothing may be dropped, and it must still finish
  const t1 = performance.now();
  ok(simplifyIdx(zig).length === zig.length && performance.now() - t1 < 1500, 'a path with no redundant point loses none and does not go quadratic');
}

// ---------- off-road gap wording and placement
{
  const km = (m) => (m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m) + ' m');
  const plain = labelText({ state: 'road', distanceM: 8200, durationS: 3900, snapped: false }, km);
  ok(plain.full === '8.2 km · 1 h 5 min' && plain.compact === '8.2 km', 'an ordinary road label is unchanged');
  const snappedLabel = labelText({ state: 'road', distanceM: 8200, durationS: 3900, snapped: true }, km);
  ok(snappedLabel.full === 'Driving: 8.2 km · 1 h 5 min' && snappedLabel.compact === '8.2 km' && /to the nearest reachable road point/.test(snappedLabel.aria) && /not driving distance/.test(snappedLabel.aria), 'a snapped road says "Driving: 8.2 km"; its accessible text says the gap is separate and not driving distance');
  const g = gapLabelText(340, km, 'dest');
  ok(g.full === 'Off-road gap: 340 m direct' && g.compact === '340 m direct' && g.title === GAP_NOTE, 'the gap label reads "Off-road gap: 340 m direct" (compact "340 m direct") with the tooltip');
  ok(GAP_NOTE === 'Driving route ends at the nearest reachable road point. Remaining distance is straight-line displacement, not a verified walking route.', 'the tooltip is the agreed wording');
  ok(!/park|trailhead|walk(ing)? (time|path|route) of|safe/i.test(GAP_NOTE.replace('not a verified walking route', '')) && !/park|trailhead/i.test([g.full, g.compact, g.aria, snappedLabel.full, snappedLabel.aria].join(' ')), 'no wording implies parking, a trailhead or a walkable path; no walking time anywhere');
  ok(/before the drive/.test(gapLabelText(120, km, 'origin').aria) && /end of the drive/.test(g.aria) && /straight line/.test(g.aria) && /not a verified walking route/.test(g.aria), 'the accessible text says which end, that it is a straight line, and that it is not a verified walking route');
  const fb = labelText({ state: 'fallback', distanceM: 1500, durationS: null }, km);
  ok(fb.full === '≈ 1.5 km · straight line', 'a complete fallback still reads "straight line"');
  // a gap label is laid out by the same collision rules as the road labels, along its own short connector
  const road = P([0, 0], [400, 0]), rc = cumulative(road);
  const conn = P([400, 0], [400, 90]), cc = cumulative(conn);
  const lay = layoutLabels([
    { key: 'road', pts: road, cum: rc.cum, texts: { full: 'Driving: 8.2 km · 1 h 5 min', compact: '8.2 km' }, span: [0, 400] },
    { key: 'gap', pts: conn, cum: cc.cum, texts: { full: gapLabelText(340, km).full, compact: gapLabelText(340, km).compact }, span: [0, 90] },
  ]);
  const a = lay.get('road'), b = lay.get('gap');
  const sz = (t) => labelSize(t);
  const rectOf = (p, t) => ({ x: p.x, y: p.y, w: sz(t).w, h: sz(t).h });
  const A = rectOf(a, a.text), B = rectOf(b, b.text);
  ok(!a.omitted && !b.omitted && (Math.abs(A.x - B.x) * 2 >= A.w + B.w || Math.abs(A.y - B.y) * 2 >= A.h + B.h), 'the road label and the gap label are both placed and do not overlap');
  const tiny = layoutLabels([{ key: 'gap', pts: P([0, 0], [0, 25]), cum: [0, 25], texts: { full: 'Off-road gap: 340 m direct', compact: '340 m direct' }, span: [0, 25] }]);
  ok(tiny.get('gap').omitted, 'a connector too short to carry a label (under 40 px) is drawn without one rather than crowding the pin');
  const pinned = layoutLabels([{ key: 'gap', pts: conn, cum: cc.cum, texts: { full: gapLabelText(340, km).full, compact: gapLabelText(340, km).compact }, span: [0, 90] }], { obstacles: [{ x: 400, y: 90, w: 32, h: 44 }, { x: 400, y: 45, w: 400, h: 140 }] });
  ok(pinned.get('gap').omitted === false && pinned.get('gap').mode !== 'full', 'with the pin and another label in the way the gap label degrades to compact instead of covering them');
}

// ---------- a straight leg of thousands of kilometres (the Singapore to Wuhan flight on a day's chain) is cut to the window
{
  const { assignLanes } = await import('../src/route/overlap.js');
  const win = { x0: 0, y0: 0, x1: 2000, y1: 1500 };
  const short = P([100, 100], [900, 700]);
  ok(clipStraight(short, win, 76) === short, 'a leg shorter than four windows is returned as it is');
  ok(clipStraight(P([0, 0], [10, 10], [20, 20]), win, 76).length === 3, 'a path that is not two points is never cut');
  ok(clipStraight(P([0, 0], [NaN, 5]), win, 76).length === 2, 'a non-finite point leaves the path alone');
  const flight = P([-2.8e6, -6.0e6], [1.0e6, 0.9e6]); // ends 1,000,000 px away: nothing of it is near the window
  ok(clipStraight(flight, win, 76) === null, 'a long leg that never reaches the window has nothing to draw');
  const cross = P([-3.0e6, 750], [3.0e6, 760]);
  const cut = clipStraight(cross, win, 76), len = Math.hypot(cross[1].x - cross[0].x, cross[1].y - cross[0].y);
  ok(cut && cut[0].x >= -76 && cut[0].x <= 0 && cut[1].x >= 1999 && cut[1].x <= 2000.5, 'a long leg through the window is cut to it (start at most one period outside)');
  const s0 = Math.hypot(cut[0].x - cross[0].x, cut[0].y - cross[0].y);
  ok(near(s0 / 76, Math.round(s0 / 76), 1e-6), 'the cut starts a whole number of periods along the uncut line, so dashes and chevrons keep their places');
  ok(near((cut[1].y - cut[0].y) / (cut[1].x - cut[0].x), 10 / 6.0e6, 1e-9) && len > 5.9e6, 'the cut keeps the direction of the line');
  const shifted = clipStraight(cross, { x0: 40, y0: 0, x1: 2040, y1: 1500 }, 76);
  ok(near((Math.hypot(shifted[0].x - cross[0].x, shifted[0].y - cross[0].y) % 76 + 76) % 76 % 76, 0, 1e-6) || near(Math.hypot(shifted[0].x - cross[0].x, shifted[0].y - cross[0].y) % 76, 76, 1e-6), 'moving the window keeps the same phase');
  ok(clipStraight(P([-3e6, -10], [3e6, -20]), win, 76) === null && clipStraight(P([500, -3e6], [500, 3e6]), win, 76) !== null, 'a vertical line inside the window span is kept; a horizontal one above it is not');
  // the cost: lanes are worked out on the cut leg, so the samples follow the window, not the 3,400 km
  const t0 = performance.now();
  const lanes = assignLanes([{ pts: clipStraight(P([-3.0e6, 750], [3.0e6, 760]), win, 76), width: 12 }, { pts: P([1000, 700], [1200, 720]), width: 12 }]);
  ok(lanes.length === 2 && performance.now() - t0 < 200, 'lane assignment with a 6,000,000 px leg costs window-sized work (' + Math.round(performance.now() - t0) + ' ms)');
}
