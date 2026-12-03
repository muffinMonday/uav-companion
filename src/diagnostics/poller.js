// Aircraft diagnostics Phase 2: single coordinated, adaptive, bounded read-only telemetry poller.
//
// Design (AIRCRAFT_DIAGNOSTICS_PHASE0_RESEARCH.md section 6):
//  - Uses ONLY the coordinator's epoch-stamped lease (lease.request / lease.readStatus). Never accesses Transport or ReadOnlySession directly.
//  - Strictly ONE request in flight at a time, scheduled via a single setTimeout chain (zero setInterval).
//  - Four priority bands: 1 = status/armed verification, 2 = primary sensor stream, 3 = secondary stream, 4 = one-shot reads.
//    Earliest deadline first within each band.
//  - Adaptive pacing: interval = max(targetIntervalMs, round(3 * smoothedRttMs)) using EMA (0.7 / 0.3).
//  - Backoff: after 5 consecutive timeouts/errors on a stream, backs off to 2000 ms and marks stream state "not-answering".
//  - Unsupported: an empty reply ("unsupported-by-build") or FC rejection ("fc-rejected") disables that stream with no further retries.
//  - Armed / lease-ended / transport-closed: stops immediately, cleans up timer, and notifies onInterrupted (never auto-resumes).

const BACKOFF_THRESHOLD = 5;
const BACKOFF_MS = 2000;
const MIN_TICK_MS = 10;

const defaultClock = {
  now: () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};

export function createSensorPoller({ lease, clock = defaultClock, onSample = () => {}, onStreamState = () => {}, onInterrupted = () => {} }) {
  if (!lease) throw new Error('createSensorPoller requires an active coordinator lease');
  let running = false;
  let inFlight = false;
  let timer = null;
  let rttMs = 12; // initial smoothed RTT estimate (ms)
  let seq = 0;
  const epoch = lease.epoch;
  const streams = new Map();

  function clearTimer() {
    if (timer !== null) {
      clock.clearTimeout(timer);
      timer = null;
    }
  }

  function effectiveInterval(s) {
    if (s.state === 'not-answering') return Math.max(s.intervalMs, BACKOFF_MS);
    return Math.max(s.intervalMs, Math.round(3 * rttMs));
  }

  // Configures the active stream list for a stage. Each item: { name, priority (1..4), intervalMs, once? }
  function configure(defs) {
    streams.clear();
    const now = clock.now();
    for (const d of defs) {
      streams.set(d.name, {
        name: d.name,
        priority: d.priority ?? 2,
        intervalMs: Math.max(20, d.intervalMs ?? 100),
        once: !!d.once,
        done: false,
        nextDue: now, // due immediately on start
        state: 'idle', // idle | active | unsupported | not-answering | interrupted
        failures: 0,
        samples: 0,
        dropouts: 0,
        lastSampleAt: null,
        lastIntervalMs: null,
        lastError: null,
      });
    }
  }

  function snapshotStats() {
    const out = {};
    for (const [name, s] of streams) {
      out[name] = {
        state: s.state,
        samples: s.samples,
        dropouts: s.dropouts,
        failures: s.failures,
        lastSampleAt: s.lastSampleAt,
        lastIntervalMs: s.lastIntervalMs,
        lastError: s.lastError,
        rttMs: Math.round(rttMs * 10) / 10,
        epoch,
      };
    }
    return out;
  }

  function pickNext(now) {
    let best = null;
    let earliestFuture = Infinity;
    for (const s of streams.values()) {
      if (s.state === 'unsupported' || s.done) continue;
      if (s.nextDue <= now) {
        if (!best || s.priority < best.priority || (s.priority === best.priority && s.nextDue < best.nextDue)) {
          best = s;
        }
      } else if (s.nextDue < earliestFuture) {
        earliestFuture = s.nextDue;
      }
    }
    return { best, earliestFuture };
  }

  function interrupt(reason) {
    if (!running) return;
    running = false;
    clearTimer();
    for (const s of streams.values()) {
      if (s.state === 'active' || s.state === 'idle') s.state = 'interrupted';
    }
    onInterrupted(reason);
  }

  function scheduleNext() {
    if (!running || inFlight) return;
    clearTimer();
    if (!lease.active) { interrupt(lease.endedBecause || 'lease-ended'); return; }
    const now = clock.now();
    const { best, earliestFuture } = pickNext(now);
    if (best) {
      timer = clock.setTimeout(() => { timer = null; step(); }, 0);
    } else if (Number.isFinite(earliestFuture)) {
      const wait = Math.max(MIN_TICK_MS, Math.ceil(earliestFuture - now));
      timer = clock.setTimeout(() => { timer = null; step(); }, wait);
    }
  }

  async function step() {
    if (!running || inFlight) return;
    if (!lease.active) { interrupt(lease.endedBecause || 'lease-ended'); return; }
    const now = clock.now();
    const { best } = pickNext(now);
    if (!best) { scheduleNext(); return; }

    inFlight = true;
    const mySeq = ++seq;
    const t0 = clock.now();
    try {
      let value;
      if (best.name === 'MSP_STATUS_EX') {
        const res = await lease.readStatus();
        if (!running || !lease.active) { inFlight = false; if (running) interrupt(res.reason || lease.endedBecause || 'lease-ended'); return; }
        if (!res.ok) { inFlight = false; interrupt(res.reason || 'armed'); return; }
        value = res.status;
      } else {
        value = await lease.request(best.name);
        if (!running || !lease.active) { inFlight = false; if (running) interrupt(lease.endedBecause || 'lease-ended'); return; }
      }
      const t1 = clock.now();
      const elapsed = Math.max(1, t1 - t0);
      rttMs = 0.7 * rttMs + 0.3 * elapsed;

      const prevAt = best.lastSampleAt;
      best.lastIntervalMs = prevAt !== null ? Math.max(0, t1 - prevAt) : null;
      best.lastSampleAt = t1;
      best.samples++;
      best.failures = 0;
      best.lastError = null;
      const prevState = best.state;
      best.state = 'active';
      if (best.once) best.done = true;
      else best.nextDue = t1 + effectiveInterval(best);

      if (prevState !== best.state) onStreamState(best.name, best.state, snapshotStats()[best.name]);
      if (best.name === 'MSP_ATTITUDE') { const pf = globalThis.__attPerf; if (pf && typeof pf.sample === 'function') pf.sample(t1, elapsed, 'sensors'); } // optional timing probe, present only with ?perf=1 (milliseconds only)
      onSample({ name: best.name, value, ts: t1, rttMs: elapsed, intervalMs: best.lastIntervalMs, epoch, seq: mySeq });
    } catch (err) {
      const t1 = clock.now();
      const code = (err && err.code) || 'error';
      if (code === 'lease-ended' || code === 'transport-closed' || !lease.active) {
        inFlight = false;
        interrupt(lease.endedBecause || code);
        return;
      }
      best.lastError = code;
      if (code === 'unsupported-by-build' || code === 'fc-rejected') {
        best.state = 'unsupported';
        best.done = true;
        onStreamState(best.name, 'unsupported', snapshotStats()[best.name]);
      } else {
        best.failures++;
        if (code === 'timeout') best.dropouts++;
        if (best.failures >= BACKOFF_THRESHOLD && best.state !== 'not-answering') {
          best.state = 'not-answering';
          onStreamState(best.name, 'not-answering', snapshotStats()[best.name]);
        }
        best.nextDue = t1 + effectiveInterval(best);
      }
    } finally {
      inFlight = false;
      if (running) scheduleNext();
    }
  }

  return {
    configure,
    start() {
      if (running) return;
      if (!lease.active) { onInterrupted(lease.endedBecause || 'lease-ended'); return; }
      running = true;
      const now = clock.now();
      for (const s of streams.values()) {
        if (s.state !== 'unsupported' && !s.done) s.nextDue = now;
      }
      scheduleNext();
    },
    stop() {
      running = false;
      clearTimer();
    },
    isRunning: () => running,
    stats: snapshotStats,
    rttMs: () => Math.round(rttMs * 10) / 10,
  };
}
