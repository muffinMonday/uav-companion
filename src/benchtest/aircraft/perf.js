// Aircraft preview: OPTIONAL lightweight performance probe. Off unless the page is opened with ?perf=1 or localStorage "uavzones.aircraftperf" is "1".
// It records only timings (milliseconds): how often an attitude reading arrived and how long its round trip took (SAMPLING), and how evenly the renderer drew
// frames while it was animating (RENDERING). No identifiers, no flight-controller data, nothing is stored or sent; bounded ring buffers only. It is read through
// window.__attPerf.summary() in a console, never shown to the user.
export const PERF_KEY = 'uavzones.aircraftperf';
export function perfEnabled(g = globalThis) {
  try { if (/[?&]perf=1(&|$)/.test((g.location && g.location.search) || '')) return true; return !!g.localStorage && g.localStorage.getItem(PERF_KEY) === '1'; } catch { return false; }
}
function ring(n) { const a = []; return { push(v) { a.push(v); if (a.length > n) a.shift(); }, values: () => a.slice(), clear() { a.length = 0; } }; }
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const r1 = (v) => (v === null ? null : Math.round(v * 10) / 10);
export function createPerfProbe({ size = 120, idleGapMs = 250 } = {}) {
  const src = new Map(); const frames = ring(size); let lastFrame = null; let nFrames = 0;
  const get = (k) => { if (!src.has(k)) src.set(k, { intervals: ring(size), rtts: ring(size), last: null, n: 0 }); return src.get(k); };
  return {
    // one attitude reading arrived at atMs after a round trip of rttMs; source: 'bench' | 'sensors'
    sample(atMs, rttMs, source = 'bench') { const s = get(source); if (s.last !== null) s.intervals.push(atMs - s.last); s.last = atMs; s.n++; if (Number.isFinite(rttMs)) s.rtts.push(rttMs); },
    // one rendered frame at ts: the gap to the previous one counts only inside a continuous animation (an idle pause is not a dropped frame)
    frame(ts) { nFrames++; if (lastFrame !== null && ts - lastFrame <= idleGapMs) frames.push(ts - lastFrame); lastFrame = ts; },
    reset() { src.clear(); frames.clear(); lastFrame = null; nFrames = 0; },
    summary() {
      const out = { sampling: {}, rendering: null };
      for (const [k, s] of src) { const iv = s.intervals.values(), rt = s.rtts.values(); const m = mean(iv); out.sampling[k] = { readings: s.n, meanIntervalMs: r1(m), p95IntervalMs: r1(pct(iv, 0.95)), hz: m ? r1(1000 / m) : null, meanRttMs: r1(mean(rt)), p95RttMs: r1(pct(rt, 0.95)) }; }
      const f = frames.values(); const fm = mean(f);
      out.rendering = { frames: nFrames, meanFrameMs: r1(fm), p95FrameMs: r1(pct(f, 0.95)), over33ms: f.filter((x) => x > 33.4).length, fps: fm ? r1(1000 / fm) : null };
      return out;
    },
  };
}
let shared; // one probe per page, created on first use and only when enabled
export function getPerfProbe(g = globalThis) {
  if (shared !== undefined) return shared;
  shared = perfEnabled(g) ? createPerfProbe() : null;
  if (shared) { try { g.__attPerf = shared; } catch { /* a convenience */ } }
  return shared;
}
