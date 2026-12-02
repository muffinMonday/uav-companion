// Aircraft diagnostics Phase 2: lightweight incremental Canvas visualizers (multi-series strip chart + 2D GPS relative position-drift plot).
//
// Design:
//  - Zero external dependencies, zero DOM rebuilds during updates (draws directly into a persistent <canvas>).
//  - Respects the app's CSS tokens via getComputedStyle on the host element.
//  - Strip chart supports multi-axis traces (Acc/Gyro counts) and altitude + GPS-altitude overlay with discontinuity/jump markers and gap breaks.
//  - 2D GPS plot renders strictly relative East/North displacement in metres from the first valid 3D fix; never plots without a valid fix.

const FALLBACK = { fg: '#1b1f24', muted: '#6b7280', ok: '#1a7f37', no: '#b42318', unk: '#9a6700', accent: '#2563eb', surface: '#ffffff', surface2: '#eef1f5', line: '#c8ced6' };

function readColors(host) {
  const out = { ...FALLBACK };
  if (!host || typeof getComputedStyle !== 'function') return out;
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden;pointer-events:none';
  host.append(probe);
  for (const [k, v] of [['fg', '--fg'], ['muted', '--muted'], ['ok', '--ok'], ['no', '--no'], ['unk', '--unk'], ['accent', '--accent'], ['surface', '--surface'], ['surface2', '--surface-2'], ['line', '--line']]) {
    probe.style.color = `var(${v})`;
    const c = getComputedStyle(probe).color;
    if (c) out[k] = c;
  }
  probe.remove();
  return out;
}

function sizeCanvas(canvas, w, h) {
  const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
  const cw = Math.max(200, Math.round(w));
  const ch = Math.max(120, Math.round(h));
  if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w: cw, h: ch };
}

// Multi-series live strip chart.
// draw({ series: [{ label, colorKey, values: [{ ts, v, breakBefore? }] }], unit, emptyText, markers: [{ ts, label }] })
export function createLineChart(host, { ariaLabel = 'Live sensor chart' } = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'fs-canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', ariaLabel);
  host.replaceChildren(canvas);
  let lastData = null;

  function render(data) {
    lastData = data;
    const rect = host.getBoundingClientRect();
    const { ctx, w, h } = sizeCanvas(canvas, rect.width || 320, rect.height || 180);
    if (!ctx) return;
    const pal = readColors(host);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = pal.surface;
    ctx.fillRect(0, 0, w, h);

    const series = (data && data.series) || [];
    const allPts = series.flatMap((s) => s.values.filter((p) => Number.isFinite(p.v)));
    if (!allPts.length) {
      ctx.fillStyle = pal.muted;
      ctx.font = '13px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((data && data.emptyText) || 'Waiting for telemetry samples…', w / 2, h / 2);
      return;
    }

    const pad = { l: 48, r: 12, t: 24, b: 24 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    let tMin = Infinity, tMax = -Infinity, vMin = Infinity, vMax = -Infinity;
    for (const p of allPts) {
      if (p.ts < tMin) tMin = p.ts;
      if (p.ts > tMax) tMax = p.ts;
      if (p.v < vMin) vMin = p.v;
      if (p.v > vMax) vMax = p.v;
    }
    if (tMax <= tMin) tMax = tMin + 1000;
    const span = vMax - vMin;
    const margin = span < 1e-6 ? Math.max(1, Math.abs(vMin) * 0.1 || 1) : span * 0.12;
    vMin -= margin;
    vMax += margin;

    const xOf = (ts) => pad.l + ((ts - tMin) / (tMax - tMin)) * pw;
    const yOf = (v) => pad.t + (1 - (v - vMin) / (vMax - vMin)) * ph;

    // horizontal gridlines + y labels
    ctx.strokeStyle = pal.line;
    ctx.lineWidth = 1;
    ctx.fillStyle = pal.muted;
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const frac = i / 4;
      const val = vMax - frac * (vMax - vMin);
      const y = pad.t + frac * ph;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
      const txt = Math.abs(vMax - vMin) < 10 ? val.toFixed(2) : Math.round(val).toString();
      ctx.fillText(txt, pad.l - 6, y);
    }

    // discontinuity / source-switch markers
    const markers = (data && data.markers) || [];
    for (const m of markers) {
      if (m.ts < tMin || m.ts > tMax) continue;
      const x = xOf(m.ts);
      ctx.save();
      ctx.strokeStyle = pal.no;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, h - pad.b);
      ctx.stroke();
      ctx.restore();
    }

    // series lines
    const paletteOrder = [pal.accent, pal.ok, pal.unk, pal.no];
    series.forEach((s, idx) => {
      const col = (s.colorKey && pal[s.colorKey]) || paletteOrder[idx % paletteOrder.length];
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < s.values.length; i++) {
        const pt = s.values[i];
        if (!Number.isFinite(pt.v) || pt.breakBefore) {
          started = false;
          if (!Number.isFinite(pt.v)) continue;
        }
        const x = xOf(pt.ts), y = yOf(pt.v);
        if (!started) { ctx.moveTo(x, y); started = true; }
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    });

    // legend + unit
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    let lx = pad.l;
    series.forEach((s, idx) => {
      const col = (s.colorKey && pal[s.colorKey]) || paletteOrder[idx % paletteOrder.length];
      ctx.fillStyle = col;
      ctx.fillRect(lx, 7, 10, 10);
      ctx.fillStyle = pal.fg;
      ctx.fillText(s.label, lx + 14, 6);
      lx += ctx.measureText(s.label).width + 26;
    });
    if (data && data.unit) {
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'right';
      ctx.fillText(data.unit, w - pad.r, 6);
    }

    // time span footer
    ctx.fillStyle = pal.muted;
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`Window: ${((tMax - tMin) / 1000).toFixed(1)} s`, w - pad.r, h - 4);
  }

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (lastData) render(lastData); }) : null;
  if (ro) ro.observe(host);
  return {
    update: render,
    setAriaLabel(label) { canvas.setAttribute('aria-label', label); },
    destroy() { if (ro) ro.disconnect(); host.replaceChildren(); },
  };
}

// 2D relative position-drift scatter/trace plot for GPS (East/North metres relative to first valid 3D fix).
// Strictly NEVER plots points without a valid fix!
export function createGpsPlot(host) {
  const canvas = document.createElement('canvas');
  canvas.className = 'fs-canvas fs-gps-canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '2D relative GPS horizontal drift plot in metres');
  host.replaceChildren(canvas);
  let lastData = null;

  function render(data) {
    lastData = data;
    const rect = host.getBoundingClientRect();
    const { ctx, w, h } = sizeCanvas(canvas, rect.width || 300, rect.height || 240);
    if (!ctx) return;
    const pal = readColors(host);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = pal.surface;
    ctx.fillRect(0, 0, w, h);

    const points = (data && data.points) || [];
    const cx = w / 2, cy = h / 2;
    const radiusPx = Math.max(40, Math.min(w, h) / 2 - 28);

    // Compass labels
    ctx.fillStyle = pal.muted;
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', cx, 12);
    ctx.fillText('S', cx, h - 12);
    ctx.fillText('W', 12, cy);
    ctx.fillText('E', w - 12, cy);

    if (!points.length) {
      // Draw neutral crosshair rings with explicit no-fix message
      ctx.strokeStyle = pal.line;
      ctx.lineWidth = 1;
      for (const f of [0.33, 0.66, 1]) {
        ctx.beginPath(); ctx.arc(cx, cy, radiusPx * f, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.fillStyle = pal.muted;
      ctx.font = '13px sans-serif';
      ctx.fillText((data && data.emptyText) || 'No valid 3D fix — coordinates are not plotted.', cx, cy);
      return;
    }

    let maxDist = 1;
    for (const p of points) {
      const d = Math.hypot(p.eastM, p.northM);
      if (d > maxDist) maxDist = d;
    }
    // Nice outer ring scale (1, 2, 5, 10, 20, 50, 100 m...)
    const nice = [1, 2, 5, 10, 20, 50, 100, 250, 500, 1000];
    const scaleM = nice.find((n) => n >= maxDist * 1.15) || Math.ceil(maxDist * 1.2);
    const pxPerM = radiusPx / scaleM;

    // Crosshairs + distance rings
    ctx.strokeStyle = pal.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - radiusPx, cy); ctx.lineTo(cx + radiusPx, cy);
    ctx.moveTo(cx, cy - radiusPx); ctx.lineTo(cx, cy + radiusPx);
    ctx.stroke();

    ctx.fillStyle = pal.muted;
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'left';
    for (const frac of [0.5, 1]) {
      const r = radiusPx * frac;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
      ctx.fillText(`${(scaleM * frac).toFixed(scaleM < 2 ? 1 : 0)} m`, cx + 4, cy - r + 10);
    }

    // Trace path
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    points.forEach((p, idx) => {
      const x = cx + p.eastM * pxPerM;
      const y = cy - p.northM * pxPerM;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Scatter dots
    ctx.fillStyle = pal.accent;
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const x = cx + p.eastM * pxPerM;
      const y = cy - p.northM * pxPerM;
      ctx.beginPath();
      ctx.arc(x, y, i === points.length - 1 ? 4.5 : 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Origin marker (first valid fix = 0,0)
    ctx.strokeStyle = pal.ok;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    ctx.stroke();
  }

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (lastData) render(lastData); }) : null;
  if (ro) ro.observe(host);
  return {
    update: render,
    destroy() { if (ro) ro.disconnect(); host.replaceChildren(); },
  };
}
