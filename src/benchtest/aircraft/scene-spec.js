// Aircraft preview: the renderer-independent description of what is drawn. PURE. The 3D viewer and the 2D fallback both draw from this, and
// the tests check it directly (positions, mounting, directions, labels), so no renderer is needed to verify the content.
import { MOTORS, normalizeFc, normalizeMounts, seenFromShaft } from './model.js';
import { STATUS_WORDS } from './guided.js';

export const ARM = 2.1; // distance of each motor from the centre along both axes' diagonal, in scene units
export const GLYPH = Object.freeze({ idle: '', recommended: '→', selected: '◆', running: '▶', verifying: '●', completed: '✓', incomplete: '…', attention: '!' });
export const motorWord = (m) => `Motor ${m.number}`;

// motors: guided plan motors ([{ motor, status, completed, attention }]); spin: resolveSpin result; telemetry: { rpm: number[], fresh: boolean } or null
export function buildSceneSpec({ motors, mounts, spin, fc, telemetry = null }) {
  const mt = normalizeMounts(mounts);
  const board = normalizeFc(fc);
  const list = MOTORS.map((g) => {
    const st = (motors && motors[g.motor]) || { status: 'idle', completed: false, attention: null, incomplete: false };
    const direction = spin && spin.directions ? spin.directions[g.motor] : null;
    const rpm = telemetry && telemetry.fresh && Array.isArray(telemetry.rpm) && Number.isFinite(telemetry.rpm[g.motor]) ? telemetry.rpm[g.motor] : null;
    const rpmShown = (st.status === 'running') ? rpm : null;
    const word = STATUS_WORDS[st.status] || '';
    return {
      motor: g.motor, number: g.number, position: g.position, x: g.x * ARM / Math.SQRT2, z: g.z * ARM / Math.SQRT2,
      mount: mt[g.motor], status: st.status, completed: !!st.completed, attention: st.attention || null, statusWord: word, glyph: GLYPH[st.status] || '',
      direction, directionSource: spin ? spin.source : 'unknown', shaftDirection: seenFromShaft(direction, mt[g.motor]),
      rpm: rpmShown,
      label: `M${g.number}`,
      sub: st.incomplete && st.status === 'recommended' ? 'Next · last try incomplete' : st.status === 'running' ? (rpmShown === null ? 'running: RPM unavailable' : `${rpmShown} RPM`) : st.completed && st.status !== 'completed' ? `${word} · done` : word,
      arrow: direction ? `${direction}` : '?',
      aria: `Motor ${g.number}, ${g.position}: ${word || 'not tested'}${st.completed && st.status !== 'completed' ? ', already completed' : ''}; `
        + (direction ? `${direction} from above (${spin.label.toLowerCase()})` : 'rotation direction unknown') + `; mounted facing ${mt[g.motor]}`
        + (rpmShown !== null ? `; ${rpmShown} RPM` : ''),
    };
  });
  return { motors: list, fc: { ...board, arrowToward: ['front', 'right', 'rear', 'left'][board.yaw / 90] }, spin };
}
