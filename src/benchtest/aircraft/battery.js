// Aircraft preview: the battery indicator. PURE and OBSERVATIONAL. It reads the voltage the flight controller already reports (MSP_ANALOG) and
// says what it can honestly say about it. It never feeds a readiness gate, an interlock, a fault or the state machine: the machine reads its own
// copy of the voltage (voltage-sag fault) and ignores everything here. The percentage is an APPROXIMATE estimate from the resting voltage, not
// a state-of-charge measurement.
//
// States (never confused):
//   telemetry     the battery is declared connected and a fresh voltage reading exists
//   disconnected  you confirmed the flight battery is disconnected: the voltage on a USB-powered flight controller is NOT the battery's, so none is shown
//   stale         the battery is declared connected but the last reading is old or missing
//   unknown       nothing says whether a battery is connected; a voltage, if any, may be the USB supply and is not presented as the battery's
// Low voltage alone never means "disconnected": that comes only from your own confirmation.

export const MAX_CELL_PRESETS = Object.freeze([{ id: 'lipo', volts: 4.2, label: 'LiPo 4.20 V' }, { id: 'lihv', volts: 4.35, label: 'LiHV 4.35 V' }]);
export const DEFAULT_BATTERY = Object.freeze({ maxCellV: 4.2, cells: null }); // cells: null = automatic
export const LIMITS = Object.freeze({ maxCellMin: 3.7, maxCellMax: 4.5, cellsMin: 1, cellsMax: 8, staleMs: 3000, plausibleCellMin: 1.0 });

export function sanitizeBattery(b) {
  const o = b && typeof b === 'object' && !Array.isArray(b) ? b : {};
  const mv = Number(o.maxCellV);
  const cells = Number(o.cells);
  return {
    maxCellV: Number.isFinite(mv) && mv >= LIMITS.maxCellMin && mv <= LIMITS.maxCellMax ? Math.round(mv * 100) / 100 : DEFAULT_BATTERY.maxCellV,
    cells: Number.isInteger(cells) && cells >= LIMITS.cellsMin && cells <= LIMITS.cellsMax ? cells : null,
  };
}

// Resting-voltage curve of a 4.20 V lithium-polymer cell (per-cell volts -> percent). A typical published discharge curve, deliberately
// approximate: it is steep at both ends and flat in the middle, which a straight line from 3.3 V to 4.2 V gets badly wrong.
const CURVE = Object.freeze([[3.27, 0], [3.61, 5], [3.69, 10], [3.71, 15], [3.73, 20], [3.75, 25], [3.77, 30], [3.79, 35], [3.80, 40], [3.82, 45], [3.84, 50],
  [3.85, 55], [3.87, 60], [3.91, 65], [3.95, 70], [3.98, 75], [4.02, 80], [4.08, 85], [4.11, 90], [4.15, 95], [4.20, 100]]);

// perCellV measured; maxCellV the full-charge voltage of the chemistry (4.20 LiPo, 4.35 LiHV, or custom). The voltage is scaled so that the
// full-charge voltage lands on the 4.20 V curve's top: an approximation for LiHV and custom packs.
export function estimatePercent(perCellV, maxCellV = 4.2) {
  if (!Number.isFinite(perCellV) || !Number.isFinite(maxCellV) || maxCellV <= 0) return null;
  const v = perCellV * (4.2 / maxCellV);
  if (v <= CURVE[0][0]) return 0;
  if (v >= CURVE[CURVE.length - 1][0]) return 100;
  for (let i = 1; i < CURVE.length; i++) {
    if (v <= CURVE[i][0]) { const [v0, p0] = CURVE[i - 1], [v1, p1] = CURVE[i]; return Math.round(p0 + ((v - v0) / (v1 - v0)) * (p1 - p0)); }
  }
  return null;
}

// Cell count: the Betaflight-reported count when it is available and plausible, else an estimate from the voltage, else nothing. A user choice wins.
export function resolveCells({ detected, voltageV, prefs }) {
  const p = sanitizeBattery(prefs);
  if (p.cells !== null) return { cells: p.cells, source: 'manual' };
  if (Number.isInteger(detected) && detected >= LIMITS.cellsMin && detected <= LIMITS.cellsMax) return { cells: detected, source: 'detected' };
  if (Number.isFinite(voltageV) && voltageV >= 3.0) {
    const est = Math.ceil(voltageV / p.maxCellV - 0.02); // 16.4 V at 4.20 V per cell -> 4
    if (est >= LIMITS.cellsMin && est <= LIMITS.cellsMax) return { cells: est, source: 'estimated' };
  }
  return { cells: null, source: 'none' };
}

const f2 = (v) => v.toFixed(2);

// in: { voltage_cV (hundredths of a volt or null), ageMs, batteryState (the machine's capabilities.batteryState), userConfirmedDisconnected (attestation),
//       detectedCells, prefs, motorsActive (a motor is commanded or being stopped: voltage sags) }
export function batteryView(i) {
  const prefs = sanitizeBattery(i.prefs);
  const state = i.batteryState;
  const confirmedOff = i.userConfirmedDisconnected === true || state === 'removed-confirmed';
  const declaredOn = state === 'declared-connected';
  const have = Number.isFinite(i.voltage_cV) && i.voltage_cV > 0 && Number.isFinite(i.ageMs);
  const fresh = have && i.ageMs <= LIMITS.staleMs;
  const volts = have ? i.voltage_cV / 100 : null;
  if (confirmedOff && !declaredOn) return { state: 'disconnected', title: 'Battery disconnected', detail: 'You confirmed the flight battery is disconnected. The controller is on USB power, so its voltage is not shown as the battery.', totalV: null, perCellV: null, cells: null, cellsSource: null, percent: null };
  if (declaredOn) {
    if (!fresh) return { state: 'stale', title: 'Battery voltage unavailable', detail: have ? `The last voltage reading is ${(i.ageMs / 1000).toFixed(1)} s old, so it is not shown as live.` : 'No voltage reading from the flight controller.', totalV: null, perCellV: null, cells: null, cellsSource: null, percent: null };
    const c = resolveCells({ detected: i.detectedCells, voltageV: volts, prefs });
    const per = c.cells ? volts / c.cells : null;
    const plausible = per !== null && per >= LIMITS.plausibleCellMin && per <= prefs.maxCellV + 0.25;
    const sag = i.motorsActive === true;
    const percent = plausible && !sag ? estimatePercent(per, prefs.maxCellV) : null;
    return {
      state: 'telemetry', title: `${f2(volts)} V`, totalV: volts, cells: c.cells, cellsSource: c.source, perCellV: plausible ? per : null, percent,
      percentNote: percent === null ? (sag && plausible ? 'Charge estimate paused while motors run: the voltage sags under load.' : c.cells ? '' : 'Choose the cell count to see per-cell voltage.') : 'Estimated from the resting voltage; not a precise state of charge.',
      detail: c.cells && plausible ? `${c.cells}S${c.source === 'detected' ? ' (detected)' : c.source === 'manual' ? ' (your setting)' : ' (estimated from voltage)'} · ${f2(per)} V per cell${percent !== null ? ` · about ${percent} %` : ''}` : c.cells ? `${c.cells}S (${c.source}) · the per-cell voltage looks implausible: check the cell count` : 'cell count unknown',
    };
  }
  return { state: 'unknown', title: 'Battery state unknown', detail: have ? 'The controller reports a voltage, but it may be the USB supply or a connected battery, so it is not shown as the battery.' : 'No battery information yet.', totalV: null, perCellV: null, cells: null, cellsSource: null, percent: null };
}
