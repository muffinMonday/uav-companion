// Guided motor testing: the content of the "Motor tests" step in the user workspace. It decides nothing. The recommendation is guided.js (a pure
// reading of the controller's own record); every control calls one existing controller method; every enabled/disabled state is read from the
// machine's capabilities. The physical-position confirmation and the press-and-hold start are the same controls as before.
import { el, button, quadPicker, section } from '../../preflight/ui-parts.js';
import { BENCH_TIMINGS, EXPECTED_POSITIONS, MOTOR } from '../constants.js';
import { guidedPlan, STATUS_WORDS } from './guided.js';

const pos = (m) => EXPECTED_POSITIONS[m];

function pickerCells(plan) {
  return plan.motors.map((x) => {
    const word = x.status === 'recommended' ? 'Recommended next' : x.completed ? 'Tested: test again' : 'Not tested';
    return { motor: x.motor, position: pos(x.motor), state: x.status === 'recommended' ? 'checking' : x.completed ? 'passed' : 'waiting', text: word };
  });
}

// deps: { controller, holdControl, combinedCard, chooseOpen, onChooseToggle }
export function drawGuidedReady(v, deps) {
  const { controller, holdControl, combinedCard } = deps;
  const c = v.caps;
  const plan = guidedPlan(v, controller.analysisResult());
  const s = section('Motor tests, one at a time', 'bt-sec-ready', 'sweep');
  s.dataset.stage = plan.stage;

  // ---- progress: counted from the machine's completed motors only
  const count = el('p', 'dg-guided-count'); count.id = 'bt-guided-count';
  count.append(el('b', '', plan.label), document.createTextNode(plan.doneCount < plan.total ? '. A motor counts only after its stop was verified and you confirmed its position.' : '.'));
  const bar = el('progress', 'dg-bar'); bar.max = plan.total; bar.value = plan.doneCount; bar.setAttribute('aria-label', 'Motors completed'); bar.setAttribute('aria-valuetext', plan.label);
  const steps = el('ol', 'dg-guided-steps'); steps.id = 'bt-guided-steps';
  for (const m of plan.motors) {
    const li = el('li', `dg-guided-step dg-gs-${m.status}`); li.dataset.motor = String(m.motor);
    li.append(el('b', '', `Motor ${m.motor + 1}`), document.createTextNode(` ${pos(m.motor)}: ${m.completed && m.status !== 'completed' ? STATUS_WORDS[m.status] + ' · done' : STATUS_WORDS[m.status]}`));
    steps.append(li);
  }
  s.append(count, bar, steps);

  // ---- the one next action
  const card = el('div', 'dg-next'); card.id = 'bt-next'; card.dataset.stage = plan.stage;
  const t = plan.target;
  const name = t !== null ? `Motor ${t + 1} (${pos(t)})` : '';
  if (plan.stage === 'choose') {
    card.append(el('h3', 'dg-next-title', `Next: ${name}`));
    card.append(el('p', '', `Motor ${t + 1} is highlighted on the aircraft above. Propellers must be removed. Outputs stay at ${MOTOR.stopValue} until you start a sweep, and nothing starts without your hold.`));
    const a = el('div', 'dg-actions'); a.append(button(`Prepare ${name}`, () => controller.selectMotor(t), { id: 'btn-select-next', primary: true })); card.append(a);
  } else if (plan.stage === 'confirm') {
    if (plan.manual) card.append(el('p', 'hint dg-next-manual', `You chose Motor ${t + 1} instead of the recommended Motor ${plan.next.motor + 1}.`));
    card.append(el('h3', 'dg-next-title', name));
    card.append(el('p', '', `The positions follow the default quad-X order; the mixer is not read from the flight controller, so confirm the motor by eye: you are about to test motor ${t + 1} (${pos(t)}).`));
    const a = el('div', 'dg-actions'); a.append(button(`I am watching the ${pos(t)} motor`, () => controller.confirmTarget(t), { id: 'btn-confirm-target', primary: true, disabled: !c.canConfirmTarget })); card.append(a);
  } else if (plan.stage === 'hold') {
    if (plan.manual) card.append(el('p', 'hint dg-next-manual', `You chose Motor ${t + 1} instead of the recommended Motor ${plan.next.motor + 1}.`));
    card.append(el('h3', 'dg-next-title', `Ready: ${name}`));
    card.append(el('p', '', `You confirmed the ${pos(t)} motor. Press and hold to start. Stop & zero stays available at the bottom of the screen.`));
    const bad = c.interlocks.filter((i) => !i.ok);
    if (bad.length) { const ul = el('ul'); ul.id = 'bt-interlocks'; for (const i of bad) ul.append(el('li', '', i.why)); card.append(el('p', '', 'Start is locked because:'), ul); }
    card.append(holdControl({ label: `Hold to start Motor ${t + 1}`, ms: BENCH_TIMINGS.holdStartMs, id: 'hold-start', disabled: !c.canStart, onComplete: (ms) => controller.startMotor(ms) }));
  } else if (plan.stage === 'combined') {
    card.append(el('h3', 'dg-next-title', 'Next: the combined four-motor confirmation'));
    card.append(el('p', '', 'All four motors are tested. The combined confirmation is available because the individual results make it eligible. You can also finish now.'));
    card.append(combinedCard(v));
    const f = el('div', 'dg-actions'); f.append(button('Finish the bench session', () => controller.finishBench(), { id: 'btn-finish', disabled: !c.canFinish })); card.append(f);
  } else if (plan.stage === 'finish') {
    card.append(el('h3', 'dg-next-title', plan.combinedDone ? 'All motors tested, combined confirmation done' : 'All four motors are tested'));
    card.append(el('p', '', 'Finish the session to stop and verify, then disconnect the battery. The result follows.'));
    const f = el('div', 'dg-actions'); f.append(button('Finish the bench session', () => controller.finishBench(), { id: 'btn-finish', primary: true, disabled: !c.canFinish })); card.append(f);
  }
  s.append(card);

  // ---- secondary: choose another motor, retest, finish early (all through the existing controller methods)
  const more = el('details', 'dg-choose'); more.id = 'bt-choose-other'; more.open = !!deps.chooseOpen;
  more.addEventListener('toggle', () => deps.onChooseToggle && deps.onChooseToggle(more.open));
  more.append(el('summary', '', 'Choose another motor'));
  more.append(el('p', 'hint', 'Pick a motor to test instead of the recommended one, or to test a completed motor again. Starting still needs your position confirmation and the hold.'));
  more.append(quadPicker({ cells: pickerCells(plan), selected: c.selectedMotor, onPick: (m) => controller.selectMotor(m) }));
  if (plan.stage !== 'combined') more.append(combinedCard(v));
  if (plan.stage !== 'finish' && plan.stage !== 'combined') {
    const f = el('div', 'dg-actions'); f.append(button('Finish the bench session', () => controller.finishBench(), { id: 'btn-finish', disabled: !c.canFinish }));
    f.append(el('p', 'hint', plan.doneCount < plan.total ? 'You can finish at any time; motors not tested are listed as not tested in the result.' : ''));
    more.append(f);
  }
  s.append(more);
  return s;
}
