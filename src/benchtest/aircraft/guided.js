// Guided motor testing: what to recommend next, and how each motor should be presented. PURE.
// It owns NO safety or completion state. Every input is read from the controller's view: the machine's completed-motor record, its selected
// motor, its capabilities and the controller's own combined-test eligibility. A motor counts as completed only when the machine put it in
// completedMotors, which happens only after the stop was verified and the physical position confirmed. Nothing here can start, select or
// skip a motor; the UI calls the controller's existing methods.
import { EXPECTED_POSITIONS } from '../constants.js';
import { STATE } from '../state-machine.js';

export const TOTAL = EXPECTED_POSITIONS.length;

// view: controller.view(); analysis: controller.analysisResult() or null (observations only; it never changes completion)
export function guidedPlan(view, analysis = null) {
  const c = view.caps;
  const done = new Set((c.completedMotors || []).filter((m) => Number.isInteger(m) && m >= 0 && m < TOTAL));
  const completed = [...done].sort();
  const remaining = [0, 1, 2, 3].filter((m) => !done.has(m));
  const recommended = remaining.length ? remaining[0] : null;
  const cmb = view.combined || { eligibility: { ok: false, reasons: [] }, result: null };
  const combinedDone = !!(c.combined && c.combined.done) || !!cmb.result;
  const combinedOffered = !combinedDone && !!(cmb.eligibility && cmb.eligibility.ok === true);

  let next;
  if (recommended !== null) next = { kind: 'motor', motor: recommended };
  else if (combinedOffered) next = { kind: 'combined' };
  else next = { kind: 'finish' };

  const running = c.state === STATE.RUNNING;
  const verifying = c.state === STATE.VERIFYING_STOP;
  const allActive = c.combined && (c.combined.active || (verifying && c.purpose === 'combined'));
  const sel = Number.isInteger(c.selectedMotor) ? c.selectedMotor : null;
  const inMotorStates = c.state === STATE.MOTOR_READY || running || verifying;

  const motors = [0, 1, 2, 3].map((m) => {
    const am = analysis && Array.isArray(analysis.motors) ? analysis.motors[m] : null;
    const observed = am && (am.status === 'inspect' || am.status === 'difference') ? am.status : null;
    let status = 'idle';
    if (running && (allActive || sel === m)) status = 'running';
    else if (verifying && (allActive || sel === m)) status = 'verifying';
    else if (inMotorStates && sel === m && c.state === STATE.MOTOR_READY) status = 'selected';
    else if (observed) status = 'attention';
    else if (done.has(m)) status = 'completed';
    else if (c.state === STATE.MOTOR_READY && next.kind === 'motor' && next.motor === m) status = 'recommended';
    else if (am && am.status === 'incomplete') status = 'incomplete';
    // an earlier attempt that did not complete is kept visible even when the motor is also the recommended one
    return { motor: m, status, completed: done.has(m), attention: observed, incomplete: !done.has(m) && !!am && am.status === 'incomplete' };
  });

  // the working target: the user's manual choice, else the recommendation
  const target = sel !== null ? sel : (next.kind === 'motor' ? next.motor : null);
  const manual = sel !== null && next.kind === 'motor' && sel !== next.motor;
  let stage = 'none';
  if (c.state === STATE.MOTOR_READY) {
    if (next.kind === 'finish' && sel === null) stage = 'finish';
    else if (next.kind === 'combined' && sel === null) stage = 'combined';
    else if (sel === null) stage = 'choose';
    else stage = c.targetConfirmed === sel ? 'hold' : 'confirm';
  } else if (running) stage = 'running';
  else if (verifying) stage = 'verifying';

  return { total: TOTAL, completed, remaining, doneCount: completed.length, recommended, next, target, manual, stage, motors, combinedDone, combinedOffered, label: `${completed.length} of ${TOTAL} motors completed` };
}

export const positionOf = (m) => EXPECTED_POSITIONS[m];

export const STATUS_WORDS = Object.freeze({
  idle: 'Not tested', recommended: 'Next', selected: 'Chosen', running: 'Running', verifying: 'Confirming stop', completed: 'Done',
  incomplete: 'Incomplete: test again', attention: 'Needs attention',
});
