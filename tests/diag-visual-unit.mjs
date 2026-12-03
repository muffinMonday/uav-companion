// Flight Sensors / Receiver presentation model: pure checks (no DOM, no hardware).
import assert from 'node:assert/strict';
import { OUTCOME_VISUAL, channelCarrier, confidenceVisual, outcomeVisual, parseStickMode, ALT_PHASES, AXIS_MOTION, RESULT_VISUAL, STATE_VISUAL, STICK_MODES, altPhase, resultVisual, stateVisual, stickCue, tiltCue, tiltProgressItems } from '../src/diagnostics/visual-model.js';
import { FINDING_STATUS } from '../src/diagnostics/sensor-metrics.js';
import { STAGE_STATE } from '../src/diagnostics/sensor-workflow.js';
import { TILT_STEPS } from '../src/diagnostics/sensor-metrics.js';

let n = 0; const ok = (c, m) => { n++; assert.ok(c, m); console.log('PASS  ' + m); };

ok(Object.values(STAGE_STATE).every((s) => STATE_VISUAL[s] && STATE_VISUAL[s].icon && STATE_VISUAL[s].label), 'every stage state has an icon and a word');
ok(Object.values(FINDING_STATUS).every((s) => RESULT_VISUAL[s]), 'every result status has a visual');
ok(Object.entries(RESULT_VISUAL).filter(([, v]) => v.tone === 'ok').map(([k]) => k).join() === 'observation-completed', 'only a completed observation reads as a success tone');
ok(new Set(['skipped', 'unavailable', 'interrupted', 'insufficient-data'].map((s) => resultVisual(s).kind)).size === 4, 'skipped, unavailable, interrupted and incomplete stay distinct from each other');
ok(stateVisual('nonsense') === STATE_VISUAL['not-started'] && resultVisual('x').kind === 'incomplete', 'unknown inputs fall back to the neutral visual, never a success');
ok(TILT_STEPS.every((s) => tiltCue(s.id).short), 'every guided tilt step has a cue');
ok(tiltCue('nose-down').tilt > 0 && tiltCue('nose-up').tilt < 0 && tiltCue('left-down').tilt < 0 && tiltCue('right-down').tilt > 0 && tiltCue('level').tilt === 0, 'tilt cues follow the step directions');
const items = tiltProgressItems(TILT_STEPS, [{ userConfirmed: true }, { userConfirmed: false }], 2);
ok(items.map((i) => i.state).join() === 'done,skipped,current,pending,pending', 'progress items: done, skipped, current, pending');
ok(altPhase('raise').level === 1 && altPhase('lower').level === 0 && altPhase('set-ref').arrow === 'none' && altPhase('bogus') === ALT_PHASES['set-ref'], 'altitude phases: reference, raise, lower');
// transmitter graphic: never guess a stick mode
const noMode = stickCue('roll', null);
ok(noMode.motion === 'horizontal' && noMode.stick === null && noMode.stickKnown === false, 'no stick mode: roll shows only the horizontal movement, no stick named');
ok(stickCue('throttle', undefined).stick === null && stickCue('pitch', 9).stick === null, 'no or invalid stick mode never names a stick');
ok(stickCue('throttle', 2).stick === 'left' && stickCue('pitch', 2).stick === 'right' && stickCue('roll', 2).stick === 'right' && stickCue('yaw', 2).stick === 'left', 'Mode 2 stick assignment');
ok(stickCue('throttle', 1).stick === 'right' && stickCue('pitch', 1).stick === 'left', 'Mode 1 stick assignment');
for (const m of Object.keys(STICK_MODES)) {
  const t = STICK_MODES[m]; const per = (side) => Object.keys(t).filter((k) => t[k] === side);
  ok(per('left').length === 2 && per('right').length === 2 && ['left', 'right'].every((side) => per(side).some((k) => AXIS_MOTION[k].motion === 'vertical') && per(side).some((k) => AXIS_MOTION[k].motion === 'horizontal')), 'Mode ' + m + ': each stick carries one vertical and one horizontal axis');
}
ok(stickCue('aux1', 2) === null, 'AUX channels have no stick cue');
// channel map + stick mode
const map = { available: true, valid: true, internalToReceived: { roll: 0, pitch: 1, yaw: 3, throttle: 2 } };
ok(channelCarrier(map, 'yaw') === 4 && channelCarrier(map, 'throttle') === 3, 'channel map: receiver input channel that carries each function (1-based)');
ok(channelCarrier({ ...map, valid: false }, 'roll') === null && channelCarrier({ available: false }, 'roll') === null && channelCarrier(null, 'roll') === null, 'an unread or invalid channel map is never used');
ok(parseStickMode('') === null && parseStickMode('5') === null && parseStickMode('abc') === null && parseStickMode('2') === 2, 'stick mode is only ever set from an explicit 1-4 choice');
ok(confidenceVisual('confirmed-mismatch').tone === 'no' && confidenceVisual('possible-cause').tone === 'attention' && confidenceVisual('unknown').icon === 'help' && confidenceVisual('zzz').tone === 'neutral', 'finding confidence visuals are distinct and fall back to unavailable');
ok(Object.entries(OUTCOME_VISUAL).filter(([, v]) => v.tone === 'ok').map(([k]) => k).sort().join() === 'completed,matched,observed' && outcomeVisual('wrong-channel').tone === 'no' && outcomeVisual('skipped').tone === 'neutral', 'only matched/observed/completed outcomes read as correct observations');
console.log(`diag-visual-unit: ${n}/${n} checks passed`);
