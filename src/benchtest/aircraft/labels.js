// Aircraft preview: what each motor label says. PURE. The label is chosen from what the app knows about that motor right now:
//   before its test  -> number, position, configured/declared direction, declared mounting, test status
//   during its test  -> live RPM, the test phase, the DShot error percentage when the flight controller reports it
//   after its test   -> done / incomplete / needs attention, the observed plateau RPM, the stop-verification status, a significant anomaly
// Every number comes from observations the controller already holds (the live telemetry and the existing result calculation in ../result.js);
// nothing is recomputed here. A reading that is stale, missing or marked unavailable is never shown as live. Wording follows the rest of the
// workspace: observations only, never a health verdict.
import { DSHOT_STATS } from '../constants.js';

export const LABEL_MAX = 28; // characters per label line (the label is a small canvas)
export const clip = (s, n = LABEL_MAX) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export const PHASE_WORDS = Object.freeze({ ramp: 'searching', validate: 'confirming rotation', plateau: 'holding', settle: 'settling', done: 'finishing' });

// DShot error percentage as a number or null. The flight controller reports hundredths of a percent; 10000 and above means "statistics unavailable".
export function dshotPercent(centi) {
  return Number.isFinite(centi) && centi >= 0 && centi < DSHOT_STATS.unavailableSentinel_centi ? centi / 100 : null;
}

const MOUNT_WORDS = Object.freeze({ up: 'faces up', down: 'faces down' });
const sourceWord = (source) => (source === 'configured' ? 'configured' : source === 'declared' ? 'declared' : '');

// g: { number, position, direction, source, mount, statusWord, status, completed, glyph }
// live: { rpm: number|null (fresh reading only), dshot: number|null, phase: string|null, stale: boolean }
// result: the motor's entry of the bench result (result.motors[i]) or null
export function labelFor(g, live = {}, result = null) {
  const during = g.status === 'running' || g.status === 'verifying';
  const lines = [];
  let kind;
  if (during) {
    kind = 'during';
    if (g.status === 'running') lines.push(`M${g.number} ▶ ${Number.isFinite(live.rpm) ? live.rpm + ' RPM' : 'RPM unavailable'}`);
    else lines.push(`M${g.number} ● stopping`);
    lines.push(g.status === 'verifying' ? 'confirming the stop' : (live.phase ? PHASE_WORDS[live.phase] || live.phase : 'running'));
    lines.push(Number.isFinite(live.dshot) ? `DShot errors ${live.dshot.toFixed(1)} %` : 'DShot errors unavailable');
  } else if (result && ['completed', 'difference', 'inspect', 'incomplete'].includes(result.status)) {
    kind = 'after';
    const attention = result.status === 'inspect' || result.status === 'difference';
    lines.push(attention ? `M${g.number} ! Needs attention` : result.status === 'completed' ? `M${g.number} ✓ Completed` : `M${g.number} … Incomplete`);
    const med = result.metrics && result.metrics.plateauRpm ? result.metrics.plateauRpm.median : null;
    lines.push(Number.isFinite(med) ? `observed ~${Math.round(med)} RPM` : 'RPM not established');
    const m = result.metrics;
    const stop = !m ? 'stop not verified' : m.stopProofComplete === true ? 'stop verified' : m.stopProofComplete === false ? 'stop not verified' : 'stop not applicable';
    const anomaly = result.status === 'inspect' ? 'inspect' : result.status === 'difference' ? 'differs' : null;
    lines.push(anomaly ? `${stop} · ${anomaly}` : stop);
  } else {
    kind = 'before';
    lines.push(`M${g.number} · ${g.position}`);
    lines.push(g.direction ? `${g.direction} ${sourceWord(g.source)}`.trim() : 'direction unknown');
    lines.push(`${MOUNT_WORDS[g.mount] || ''}${g.statusWord ? ' · ' + g.statusWord : ''}`.replace(/^ · /, ''));
  }
  return { kind, lines: lines.map((l) => clip(l)) };
}

const f = (v, unit = '') => (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? 'not available' : `${v}${unit}`);

// The compact detail panel of a selected motor: [label, value] rows. Observed values only; older observations are labelled as such.
export function motorDetail(g, live = {}, result = null) {
  const rows = [];
  rows.push(['Position', `Motor ${g.number}, ${g.position}`]);
  rows.push([g.source === 'configured' ? 'Configured direction' : g.source === 'declared' ? 'User-declared direction' : 'Direction', g.direction ? `${g.direction} seen from above` : 'unknown']);
  rows.push(['Mounting (your declaration)', g.mount === 'down' ? 'facing down' : 'facing up']);
  if (g.status === 'running' || g.status === 'verifying') {
    rows.push(['Live RPM', Number.isFinite(live.rpm) ? `${live.rpm} RPM` : 'unavailable (no fresh reading)']);
    rows.push(['Live DShot errors', Number.isFinite(live.dshot) ? `${live.dshot.toFixed(2)} %` : 'unavailable']);
  }
  if (result && result.metrics) {
    const m = result.metrics;
    rows.push(['Observed in the last test', result.status === 'completed' ? 'completed' : result.status === 'difference' ? 'a difference from the other motors' : result.status === 'inspect' ? 'something to inspect' : 'incomplete']);
    rows.push(['Plateau RPM (median)', f(m.plateauRpm && m.plateauRpm.median, ' RPM')]);
    rows.push(['Start threshold', m.startThresholdConfirmed ? `${m.startThreshold} (command units)` : 'not confirmed']);
    rows.push(['DShot errors (max)', m.dshot && m.dshot.motor && m.dshot.motor.maxPct !== null ? `${m.dshot.motor.maxPct.toFixed(2)} %` : 'not available']);
    rows.push(['Observed voltage drop', f(m.voltage && m.voltage.drop_V, ' V')]);
    rows.push(['Stop proof', m.stopProofComplete === true ? 'completed' : m.stopProofComplete === false ? 'not completed' : 'not applicable']);
    for (const t of result.hard || []) rows.push(['Observation', t]);
    for (const t of result.differences || []) rows.push(['Comparison', t]);
  } else rows.push(['Observed in the last test', 'not tested in this session']);
  return rows;
}

// ---- the on-screen motor card (an HTML card beside the aircraft, label-cards.js). It carries the SAME facts as labelFor above, in a hierarchy:
//   id + position  ->  headline (the live RPM while running, else the result or state)  ->  up to three detail lines.
// Every value comes from the same observations as the lines above plus the controller's own commanded values; nothing is computed here.
// Missing or stale telemetry is said so ("RPM unavailable", "no fresh reading"), never shown as a live number.
// g: as labelFor; live: as labelFor; result: as labelFor; commanded: the external value last commanded for this motor (number) or null
export function cardFor(g, live = {}, result = null, commanded = null) {
  const id = `M${g.number}`;
  const during = g.status === 'running' || g.status === 'verifying';
  const cmd = Number.isFinite(commanded) ? `Command ${commanded}` : null;
  const card = { id, place: g.position, state: g.statusWord || 'Not tested', tone: 'idle', headline: '', details: [] };
  if (during) {
    if (g.status === 'running') {
      const rpmOk = Number.isFinite(live.rpm);
      card.tone = rpmOk ? 'live' : 'stale';
      card.headline = rpmOk ? `${live.rpm} RPM` : 'RPM unavailable';
      card.details.push(live.phase ? PHASE_WORDS[live.phase] || live.phase : 'running');
      if (!rpmOk) card.details.push('no fresh reading');
    } else {
      card.tone = 'verify'; card.headline = 'Stopping'; card.details.push('confirming the stop');
    }
    if (cmd) card.details.push(cmd);
    card.details.push(Number.isFinite(live.dshot) ? `DShot errors ${live.dshot.toFixed(1)} %` : 'DShot errors unavailable');
  } else if (result && ['completed', 'difference', 'inspect', 'incomplete'].includes(result.status)) {
    const attention = result.status === 'inspect' || result.status === 'difference';
    card.tone = attention ? 'attention' : result.status === 'completed' ? 'done' : 'incomplete';
    card.headline = attention ? '! Needs attention' : result.status === 'completed' ? '✓ Completed' : '… Incomplete';
    const med = result.metrics && result.metrics.plateauRpm ? result.metrics.plateauRpm.median : null;
    card.details.push(Number.isFinite(med) ? `observed ~${Math.round(med)} RPM` : 'RPM not established');
    const m = result.metrics;
    card.details.push(!m ? 'stop not verified' : m.stopProofComplete === true ? 'stop verified' : m.stopProofComplete === false ? 'stop not verified' : 'stop not applicable');
    if (result.status === 'inspect') card.details.push('inspect'); else if (result.status === 'difference') card.details.push('differs from the others');
  } else {
    card.headline = g.direction ? `${g.direction} ${sourceWord(g.source)}`.trim() : 'direction unknown';
    card.details.push(`${MOUNT_WORDS[g.mount] || ''}`.trim());
    card.details = card.details.filter(Boolean);
  }
  card.details = card.details.map((d) => clip(d, 34));
  card.headline = clip(card.headline, 24);
  return card;
}
