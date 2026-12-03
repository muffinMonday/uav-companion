// Aircraft preview, the motor cards (pure logic): what each card says before, during and after a test, that missing or stale telemetry is never shown as live,
// that the commanded value is the controller's own, and how cards are assigned to the quadrants around the aircraft. Synthetic data only; no browser.
import assert from 'node:assert/strict';
import { cardFor, labelFor } from '../src/benchtest/aircraft/labels.js';
import { buildSceneSpec } from '../src/benchtest/aircraft/scene-spec.js';
import { resolveSpin, MOTORS } from '../src/benchtest/aircraft/model.js';
import { CARD_LAYOUT, assignQuadrants, layoutModeFor } from '../src/benchtest/aircraft/label-cards.js';

const pass = (t) => console.log('PASS  ' + t);
const spin = resolveSpin({ mixerMode: 3, yawMotorsReversed: false });
const motors = (over = []) => [0, 1, 2, 3].map((i) => ({ status: 'idle', completed: false, attention: null, incomplete: false, ...(over[i] || {}) }));

// ---------- the card carries the same facts as the previous label lines, in a hierarchy
{
  const idle = buildSceneSpec({ motors: motors(), spin }).motors;
  assert.deepEqual(idle.map((m) => m.card.id), ['M1', 'M2', 'M3', 'M4']);
  assert.deepEqual(idle.map((m) => m.card.place), ['rear right', 'front right', 'rear left', 'front left']);
  assert.deepEqual(idle.map((m) => m.card.headline), ['CW configured', 'CCW configured', 'CCW configured', 'CW configured']);
  assert.ok(idle.every((m) => m.card.state === 'Not tested' && m.card.tone === 'idle' && m.card.details.includes('faces up')));
  // unknown direction is said, never guessed
  assert.equal(buildSceneSpec({ motors: motors(), spin: resolveSpin(null, null) }).motors[0].card.headline, 'direction unknown');

  const tel = (rpm, fresh = true) => ({ rpm, dshot: [40, 0, 0, 0], fresh });
  const run = buildSceneSpec({ motors: motors([{ status: 'running' }]), spin, telemetry: tel([4210, 0, 0, 0]), phase: 'plateau', commanded: [1040, 1000, 1000, 1000] }).motors;
  assert.deepEqual([run[0].card.id, run[0].card.state, run[0].card.tone, run[0].card.headline], ['M1', 'Running', 'live', '4210 RPM']);
  assert.deepEqual(run[0].card.details, ['holding', 'Command 1040', 'DShot errors 0.4 %'], 'active state, the controller commanded value and the DShot error rate');
  assert.equal(run[1].card.headline, 'CCW configured', 'other motors keep their idle card');
  assert.ok(!run[1].card.details.some((d) => /Command/.test(d)), 'a motor that is not running shows no command');

  // stale or missing telemetry is never shown as a live number
  for (const [t, why] of [[tel([4210, 0, 0, 0], false), 'stale'], [null, 'no telemetry'], [tel([NaN, 0, 0, 0]), 'NaN'], [tel([undefined, 0, 0, 0]), 'undefined']]) {
    const m = buildSceneSpec({ motors: motors([{ status: 'running' }]), spin, telemetry: t, phase: 'ramp', commanded: [1030, 1000, 1000, 1000] }).motors[0];
    assert.equal(m.card.headline, 'RPM unavailable', why); assert.equal(m.card.tone, 'stale', why);
    assert.ok(m.card.details.includes('no fresh reading') && m.card.details.includes('Command 1030'), why);
    assert.ok(!/\d+ RPM$/.test(m.card.headline), why);
  }
  // commanded values the controller does not give are not invented
  const noCmd = buildSceneSpec({ motors: motors([{ status: 'running' }]), spin, telemetry: tel([100, 0, 0, 0]), commanded: null }).motors[0];
  assert.ok(!noCmd.card.details.some((d) => /Command/.test(d)));
  const badCmd = buildSceneSpec({ motors: motors([{ status: 'running' }]), spin, telemetry: tel([100, 0, 0, 0]), commanded: ['1040', null, 1000, 1000] }).motors[0];
  assert.ok(!badCmd.card.details.some((d) => /Command/.test(d)), 'only a finite number is shown');
  // stopping
  const stop = buildSceneSpec({ motors: motors([{ status: 'verifying' }]), spin, telemetry: tel([0, 0, 0, 0]), commanded: [1000, 1000, 1000, 1000] }).motors[0];
  assert.deepEqual([stop.card.state, stop.card.tone, stop.card.headline, stop.card.details[0], stop.card.details[1]], ['Confirming stop', 'verify', 'Stopping', 'confirming the stop', 'Command 1000']);
  pass('card content: idle, running (live RPM, phase, command, DShot errors), stale and missing telemetry (RPM unavailable), stopping');
}

// ---------- results after a test
{
  const analysis = { motors: [
    { status: 'completed', metrics: { plateauRpm: { median: 4180.4 }, stopProofComplete: true } },
    { status: 'inspect', metrics: { plateauRpm: { median: null }, stopProofComplete: false } },
    { status: 'difference', metrics: { plateauRpm: { median: 3900 }, stopProofComplete: null } },
    { status: 'incomplete', metrics: null },
  ] };
  const m = buildSceneSpec({ motors: motors(), spin, analysis }).motors;
  assert.deepEqual([m[0].card.headline, m[0].card.tone, ...m[0].card.details], ['✓ Completed', 'done', 'observed ~4180 RPM', 'stop verified']);
  assert.deepEqual([m[1].card.headline, m[1].card.tone, ...m[1].card.details], ['! Needs attention', 'attention', 'RPM not established', 'stop not verified', 'inspect']);
  assert.deepEqual([m[2].card.headline, m[2].card.tone, m[2].card.details[1]], ['! Needs attention', 'attention', 'stop not applicable']);
  assert.deepEqual([m[3].card.headline, m[3].card.tone, m[3].card.details[1]], ['… Incomplete', 'incomplete', 'stop not verified']);
  // the card and the legend line agree on the result glyph
  m.forEach((x) => assert.equal(x.lines[0].split(' ')[1], x.card.headline.split(' ')[0], 'card and line agree on the result'));
  pass('card content after a test: observed RPM, stop proof, attention, incomplete');
}

// ---------- cardFor is pure and the label lines are unchanged
{
  const g = { number: 2, position: 'front right', direction: 'CCW', source: 'configured', mount: 'down', statusWord: 'Next', status: 'recommended' };
  assert.deepEqual(cardFor(g, {}, null, null), cardFor(g, {}, null, null));
  assert.deepEqual(labelFor(g, {}, null).lines, ['M2 · front right', 'CCW configured', 'faces down · Next'], 'the legend lines keep their contract');
  assert.equal(cardFor(g).details[0], 'faces down');
  const long = cardFor({ ...g, status: 'running', statusWord: 'Running' }, { rpm: 123456789, dshot: 99.99, phase: 'settle' }, null, 1100);
  assert.ok(long.headline.length <= 24 && long.details.every((d) => d.length <= 34), 'text is bounded');
  pass('cardFor is pure, bounded, and the legend label lines are unchanged');
}

// ---------- quadrants: which card belongs where
{
  // the default camera: front motors (z -1) are higher on the screen, right motors to the right
  const screen = (f) => MOTORS.map((m) => f(m));
  const q = assignQuadrants(screen((m) => ({ x: m.x * 100, y: m.z * 40 })));
  assert.deepEqual([0, 1, 2, 3].map((i) => q[i]), ['br', 'tr', 'bl', 'tl'], 'M1 rear right bottom-right, M2 front right top-right, M3 rear left bottom-left, M4 front left top-left');
  assert.deepEqual(assignQuadrants(null), q, 'no screen positions: the same default from the aircraft own layout');
  assert.deepEqual(assignQuadrants(screen((m) => ({ x: m.x * 100, y: NaN }))), q, 'an unusable position falls back');
  // the camera orbited half a turn: everything swaps, still one card per quadrant and each card at its own motor
  const half = assignQuadrants(screen((m) => ({ x: -m.x * 100, y: -m.z * 40 })));
  assert.deepEqual([0, 1, 2, 3].map((i) => half[i]), ['tl', 'bl', 'tr', 'br']);
  for (const a of [q, half, assignQuadrants(screen((m) => ({ x: m.z * 100, y: -m.x * 40 })))]) assert.deepEqual(Object.values(a).sort(), ['bl', 'br', 'tl', 'tr'], 'one card per quadrant');
  // a camera looking almost from the side: rows nearly level, still four distinct quadrants
  const side = assignQuadrants(screen((m) => ({ x: m.x * 100, y: m.z * 0.001 + (m.x > 0 ? 0.0002 : 0) })));
  assert.deepEqual(Object.values(side).sort(), ['bl', 'br', 'tl', 'tr']);
  // ties are broken by motor number: deterministic
  assert.deepEqual(assignQuadrants(screen(() => ({ x: 0, y: 0 }))), assignQuadrants(screen(() => ({ x: 0, y: 0 }))));
  pass('cards are assigned one per quadrant, at the quadrant of their own motor, deterministic, and follow the camera');
}

// ---------- layout tiers
{
  assert.deepEqual(layoutModeFor(1280, 400), { layout: 'sides', size: 'full' });
  assert.deepEqual(layoutModeFor(720, 260), { layout: 'sides', size: 'full' });
  assert.deepEqual(layoutModeFor(720, 195), { layout: 'sides', size: 'compact' }, 'a short landscape preview is compact');
  assert.deepEqual(layoutModeFor(667, 195), { layout: 'sides', size: 'compact' });
  assert.deepEqual(layoutModeFor(CARD_LAYOUT.sidesMinWidth, 300), { layout: 'sides', size: 'compact' });
  assert.deepEqual(layoutModeFor(CARD_LAYOUT.sidesMinWidth - 1, 400), { layout: 'stack', size: 'compact' });
  assert.deepEqual(layoutModeFor(320, 300), { layout: 'stack', size: 'compact' });
  assert.deepEqual(layoutModeFor(510, 166, 320), { layout: 'sides', size: 'compact' }, 'a short window (phone landscape) uses side cards from a narrower width');
  assert.deepEqual(layoutModeFor(399, 166, 320), { layout: 'stack', size: 'compact' });
  assert.deepEqual(layoutModeFor(0), { layout: 'stack', size: 'compact' });
  assert.deepEqual(layoutModeFor(NaN), { layout: 'stack', size: 'compact' });
  pass('layout tiers: sides + full on desktop, sides + compact on short or mid-width previews, stack on narrow ones');
}

console.log('ALL OK');
