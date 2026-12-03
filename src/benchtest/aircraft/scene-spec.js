// Aircraft preview: the renderer-independent description of what is drawn. PURE. The 3D viewer and the 2D fallback both draw from this, and
// the tests check it directly (positions, mounting, directions, labels, propeller spin), so no renderer is needed to verify the content.
import { MOTORS, normalizeFc, normalizeMounts, seenFromShaft, turnOf, visualRps } from './model.js';
import { STATUS_WORDS } from './guided.js';
import { cardFor, dshotPercent, labelFor } from './labels.js';

import { ARM } from './model-constants.js';
export { ARM };
export const GLYPH = Object.freeze({ idle: '', recommended: '→', selected: '◆', running: '▶', verifying: '●', completed: '✓', incomplete: '…', attention: '!' });
export const motorWord = (m) => `Motor ${m.number}`;

// motors: guided plan motors ([{ motor, status, completed, attention }]); spin: resolveSpin result;
// telemetry: { rpm: number[], dshot: number[] (hundredths of a percent), fresh: boolean } or null (fresh = the reading is recent enough to call live)
// analysis: the bench result (result.motors[i] carries each motor's observations) or null; phase: the running sweep's phase or null
// commanded: the controller's commanded external values per motor (an array) or null; shown only for a motor that is running or stopping
export function buildSceneSpec({ motors, mounts, spin, fc, telemetry = null, analysis = null, phase = null, commanded = null }) {
  const mt = normalizeMounts(mounts);
  const board = normalizeFc(fc);
  const list = MOTORS.map((g) => {
    const st = (motors && motors[g.motor]) || { status: 'idle', completed: false, attention: null, incomplete: false };
    const direction = spin && spin.directions ? spin.directions[g.motor] : null;
    const fresh = !!(telemetry && telemetry.fresh);
    const rpmNow = fresh && Array.isArray(telemetry.rpm) && Number.isFinite(telemetry.rpm[g.motor]) ? telemetry.rpm[g.motor] : null; // null: missing or stale, never shown as live
    const rpmShown = st.status === 'running' ? rpmNow : null;
    const dshot = fresh && Array.isArray(telemetry.dshot) ? dshotPercent(telemetry.dshot[g.motor]) : null;
    const word = STATUS_WORDS[st.status] || '';
    const result = analysis && Array.isArray(analysis.motors) ? analysis.motors[g.motor] || null : null;
    const base = { number: g.number, position: g.position, direction, source: spin ? spin.source : 'unknown', mount: mt[g.motor], statusWord: word, status: st.status };
    const live = { rpm: rpmNow, dshot, phase: st.status === 'running' || st.status === 'verifying' ? phase : null, stale: !fresh };
    const label = labelFor(base, live, result);
    const cmdNow = Array.isArray(commanded) && Number.isFinite(commanded[g.motor]) ? commanded[g.motor] : null;
    const card = cardFor(base, live, result, st.status === 'running' || st.status === 'verifying' ? cmdNow : null);
    const rotating = rpmNow !== null && rpmNow > 0; // the propeller turns only for a motor that is reported rotating right now
    return {
      motor: g.motor, number: g.number, position: g.position, x: g.x * ARM / Math.SQRT2, z: g.z * ARM / Math.SQRT2,
      mount: mt[g.motor], status: st.status, completed: !!st.completed, attention: st.attention || null, statusWord: word, glyph: GLYPH[st.status] || '',
      direction, directionSource: spin ? spin.source : 'unknown', shaftDirection: seenFromShaft(direction, mt[g.motor]),
      rpm: rpmShown, liveRpm: rpmNow, dshotPct: dshot,
      // propeller animation: sign from the SAME mapping as the arrow (turnOf); zero speed unless the motor is reported rotating; an unknown direction is not animated
      spin: { rotating, turn: rotating ? turnOf(direction) : 0, rpm: rotating ? rpmNow : 0, rps: rotating ? visualRps(rpmNow) : 0, directionKnown: direction === 'CW' || direction === 'CCW' },
      label: `M${g.number}`, lines: label.lines, labelKind: label.kind, card,
      sub: label.lines.slice(1).join(' · '),
      arrow: direction ? `${direction}` : '?',
      result: result && result.status ? result.status : null,
      aria: `Motor ${g.number}, ${g.position}: ${word || 'not tested'}${st.completed && st.status !== 'completed' ? ', already completed' : ''}; `
        + (direction ? `${direction} from above (${spin.label.toLowerCase()})` : 'rotation direction unknown') + `; mounted facing ${mt[g.motor]}`
        + (rpmShown !== null ? `; ${rpmShown} RPM` : ''),
    };
  });
  return { motors: list, fc: { ...board, arrowToward: ['front', 'right', 'rear', 'left'][board.yaw / 90] }, spin };
}
