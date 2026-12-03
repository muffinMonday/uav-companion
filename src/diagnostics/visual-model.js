// Flight Sensors / Receiver presentation model: pure data, no DOM. Maps workflow states and result statuses to an icon, a word and a tone,
// and describes the instructional cues (tilt direction, altitude phase, transmitter stick). Instructional only: nothing here feeds a
// measurement, a threshold or a verdict. Wording rule: a cue says what to do; it never claims sensor health or flight readiness.

// tone: 'ok' (an observation was completed) | 'info' (in progress) | 'attention' (needs a look) | 'no' (interrupted or failed) | 'neutral' (not run, skipped or unavailable)
export const STATE_VISUAL = Object.freeze({
  'not-started': { label: 'Not started', icon: 'clock', tone: 'neutral' },
  preparing: { label: 'Preparing', icon: 'clock', tone: 'info' },
  collecting: { label: 'Observing', icon: 'observe', tone: 'info' },
  reviewing: { label: 'Review', icon: 'info', tone: 'info' },
  completed: { label: 'Done', icon: 'check', tone: 'ok' },
  skipped: { label: 'Skipped', icon: 'action', tone: 'neutral' },
  unavailable: { label: 'Unavailable', icon: 'help', tone: 'neutral' },
  interrupted: { label: 'Interrupted', icon: 'alert', tone: 'no' },
  error: { label: 'Error', icon: 'cross', tone: 'no' },
  excluded: { label: 'Excluded', icon: 'dot', tone: 'neutral' },
});
export const stateVisual = (state) => STATE_VISUAL[state] || STATE_VISUAL['not-started'];

// result statuses (sensor-metrics FINDING_STATUS values). Only 'observation-completed' reads as a successful observation.
export const RESULT_VISUAL = Object.freeze({
  'observation-completed': { icon: 'check', tone: 'ok', kind: 'completed' },
  'variation-observed': { icon: 'info', tone: 'attention', kind: 'variation' },
  'review-recommended': { icon: 'alert', tone: 'attention', kind: 'review' },
  'insufficient-data': { icon: 'help', tone: 'neutral', kind: 'incomplete' },
  unavailable: { icon: 'help', tone: 'neutral', kind: 'unavailable' },
  skipped: { icon: 'action', tone: 'neutral', kind: 'skipped' },
  interrupted: { icon: 'alert', tone: 'no', kind: 'interrupted' },
});
export const resultVisual = (status) => RESULT_VISUAL[status] || RESULT_VISUAL['insufficient-data'];

// accelerometer: which way the aircraft tilts. tilt = signed degrees the cue shows (display only); view = which silhouette to draw.
export const TILT_CUES = Object.freeze({
  'nose-down': { view: 'side', tilt: 22, short: 'Nose down', arrow: 'nose goes down' },
  'nose-up': { view: 'side', tilt: -22, short: 'Nose up', arrow: 'nose goes up' },
  'left-down': { view: 'front', tilt: -22, short: 'Left down', arrow: 'left side goes down' },
  'right-down': { view: 'front', tilt: 22, short: 'Right down', arrow: 'right side goes down' },
  level: { view: 'level', tilt: 0, short: 'Level', arrow: 'flat and level' },
});
export const tiltCue = (id) => TILT_CUES[id] || TILT_CUES.level;

// per-step progress item: done (confirmed), skipped, current or pending
export function tiltProgressItems(steps, results, currentIndex) {
  return steps.map((s, i) => {
    const r = results[i];
    const state = r ? (r.userConfirmed ? 'done' : 'skipped') : i === currentIndex ? 'current' : 'pending';
    return { id: s.id, short: tiltCue(s.id).short, state };
  });
}

// gyroscope: the three rotations the user performs by hand
export const ROTATION_CUES = Object.freeze([
  { axis: 'roll', label: 'Roll', hint: 'tip left and right', view: 'front' },
  { axis: 'pitch', label: 'Pitch', hint: 'tip nose down and up', view: 'side' },
  { axis: 'yaw', label: 'Yaw', hint: 'turn left and right, flat', view: 'top' },
]);

// altitude exercise: where the aircraft sits relative to the starting reference (0 = reference, 1 = raised ~0.5-1 m). Illustration only.
export const ALT_PHASES = Object.freeze({
  'set-ref': { level: 0, arrow: 'none', label: 'Reference height', icon: 'dot' },
  raise: { level: 1, arrow: 'up', label: 'Raise and hold', icon: 'up' },
  lower: { level: 0, arrow: 'down', label: 'Lower back', icon: 'down' },
});
export const altPhase = (p) => ALT_PHASES[p] || ALT_PHASES['set-ref'];

// ---- receiver transmitter graphic -------------------------------------------------------------------------------------------------
// Betaflight's channel map names the RC channel that carries each function, and channel positions A/E/T/R are fixed by the map. What the
// map does NOT say is which physical stick of the user's transmitter carries each function: that is "stick mode" (Mode 1 / 2 / 3 / 4) and
// is a transmitter setting the flight controller never reports. So the graphic highlights a stick only for a function whose axis is the same
// on every mode: none of Roll/Pitch/Yaw/Throttle qualifies on its own (they swap sticks between modes). The one thing that IS mode-free is
// "Which stick axis is vertical or horizontal on the same stick": Throttle and Pitch are vertical (up/down) axes, Roll and Yaw are
// horizontal (left/right) axes, on every mode. The graphic therefore always shows the movement DIRECTION (vertical or horizontal) and only
// names a specific stick (left/right) when the user states their stick mode in this session.
export const AXIS_MOTION = Object.freeze({
  roll: { motion: 'horizontal', label: 'left and right', cue: 'Move the stick LEFT and RIGHT' },
  pitch: { motion: 'vertical', label: 'up and down', cue: 'Move the stick UP and DOWN' },
  yaw: { motion: 'horizontal', label: 'left and right', cue: 'Move the stick LEFT and RIGHT' },
  throttle: { motion: 'vertical', label: 'up and down', cue: 'Move the stick UP and DOWN (throttle: keep propellers off)' },
});
// Which physical stick (left/right) carries each function, per transmitter stick mode. null mode = not established.
export const STICK_MODES = Object.freeze({
  1: { roll: 'right', pitch: 'left', yaw: 'left', throttle: 'right' },
  2: { roll: 'right', pitch: 'right', yaw: 'left', throttle: 'left' },
  3: { roll: 'left', pitch: 'left', yaw: 'right', throttle: 'right' },
  4: { roll: 'left', pitch: 'right', yaw: 'right', throttle: 'left' },
});
// Returns { axis, motion, label, cue, stick: 'left'|'right'|null, stickKnown } for an axis key; unknown axes (AUX) get null.
export function stickCue(axisKey, stickMode) {
  const a = AXIS_MOTION[axisKey];
  if (!a) return null;
  const mode = STICK_MODES[stickMode];
  const stick = mode ? mode[axisKey] : null;
  return { axis: axisKey, motion: a.motion, label: a.label, cue: a.cue, stick, stickKnown: !!stick };
}

// Receiver channel map: the receiver input channel (1-based) that carries a function, only when the map was read AND is a valid permutation.
export function channelCarrier(channelMap, axisKey) {
  if (!channelMap || !channelMap.available || !channelMap.valid || !channelMap.internalToReceived) return null;
  const ch = channelMap.internalToReceived[axisKey];
  return Number.isInteger(ch) && ch >= 0 && ch <= 7 ? ch + 1 : null;
}
export const STICK_MODE_OPTIONS = Object.freeze([
  { value: '', label: 'Not specified' },
  { value: '1', label: 'Mode 1 (throttle on right stick)' },
  { value: '2', label: 'Mode 2 (throttle on left stick)' },
  { value: '3', label: 'Mode 3 (throttle on right stick)' },
  { value: '4', label: 'Mode 4 (throttle on left stick)' },
]);
export const parseStickMode = (v) => (v === '1' || v === '2' || v === '3' || v === '4' ? Number(v) : null);

// How a finding or a guided observation looks: icon + word + tone. confirmed mismatch / possible cause / unavailable-or-incomplete / correct observation.
export const CONFIDENCE_VISUAL = Object.freeze({
  'confirmed-mismatch': { icon: 'alert', tone: 'no', group: 'Confirmed mismatch' },
  'possible-cause': { icon: 'info', tone: 'attention', group: 'Possible cause' },
  unknown: { icon: 'help', tone: 'neutral', group: 'Unavailable or incomplete evidence' },
});
export const confidenceVisual = (c) => CONFIDENCE_VISUAL[c] || CONFIDENCE_VISUAL.unknown;
export const OUTCOME_VISUAL = Object.freeze({
  'not-tested': { icon: 'clock', tone: 'neutral' },
  waiting: { icon: 'clock', tone: 'info' },
  ready: { icon: 'observe', tone: 'info' },
  matched: { icon: 'check', tone: 'ok' },
  observed: { icon: 'check', tone: 'ok' },
  completed: { icon: 'check', tone: 'ok' },
  'wrong-channel': { icon: 'alert', tone: 'no' },
  ambiguous: { icon: 'help', tone: 'attention' },
  'no-response': { icon: 'help', tone: 'neutral' },
  'failsafe-active': { icon: 'alert', tone: 'no' },
  skipped: { icon: 'action', tone: 'neutral' },
  unavailable: { icon: 'help', tone: 'neutral' },
  interrupted: { icon: 'alert', tone: 'no' },
});
export const outcomeVisual = (o) => OUTCOME_VISUAL[o] || OUTCOME_VISUAL['not-tested'];
