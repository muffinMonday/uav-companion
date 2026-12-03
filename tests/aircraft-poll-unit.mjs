// Live attitude responsiveness (synthetic flight controller, deterministic clock). Measures what the controller actually does:
// the effective attitude read rate per step, the latency from a change on the flight controller to the viewer's callback, the adaptive behaviour on a
// slow link, the priority rule (never overlapping, never delaying a safety read), stale telemetry and the cleanup of timers on disconnect.
// The numbers describe the synthetic link. They are not a hardware measurement.
import assert from 'node:assert/strict';
import { ALLOWED_REQUESTS } from '../src/preflight/msp-codec.js';
import { STATE } from '../src/benchtest/state-machine.js';
import { CHECKLIST_ITEMS, makeHarness } from './bench-helpers.mjs';

const pass = (t) => console.log('PASS  ' + t);
const ATT = ALLOWED_REQUESTS.MSP_ATTITUDE, TEL = ALLOWED_REQUESTS.MSP_MOTOR_TELEMETRY;
const count = (h, id) => h.t.sent.filter((b) => b[4] === id).length;
const hz = async (h, id, ms) => { const c0 = count(h, id); await h.adv(ms); return ((count(h, id) - c0) * 1000) / ms; };

// responses arrive rttMs after the request (on the harness clock), and the number of attitude requests in flight is tracked
function slowLink(h, rttMs) {
  const orig = h.t._emitData.bind(h.t); const st = { att: 0, maxAtt: 0, total: 0, maxTotal: 0 };
  const write = h.t._write.bind(h.t);
  h.t._write = (bytes) => { st.total++; st.maxTotal = Math.max(st.maxTotal, st.total); if (bytes[4] === ATT) { st.att++; st.maxAtt = Math.max(st.maxAtt, st.att); } return write(bytes); };
  h.t._emitData = (b) => h.clock.setTimeout(() => { st.total = Math.max(0, st.total - 1); st.att = bytes0(b) === ATT ? Math.max(0, st.att - 1) : st.att; orig(b); }, rttMs);
  return st;
}
const bytes0 = (b) => b[4]; // a response frame carries its command id at the same offset

{
  const h = await makeHarness({ fc: { attitude: { rollDeci: 100, pitchDeci: 0, headingDeg: 10 } } });
  await h.toReadiness(); await h.adv(300);
  const r = await hz(h, ATT, 3000);
  assert.ok(r >= 15 && r <= 22, `readiness: ${r.toFixed(1)} Hz`);
  const tel = await hz(h, TEL, 3000);
  assert.ok(tel >= 22 && tel <= 26, `the safety telemetry keeps its 25 Hz (${tel.toFixed(1)})`);
  h.c.proceed(); await h.adv(1500);
  assert.equal(h.state(), STATE.SAFETY_CHECKLIST);
  const c = await hz(h, ATT, 3000);
  assert.ok(c >= 12 && c <= 16, `checklist: ${c.toFixed(1)} Hz`);
  for (const i of CHECKLIST_ITEMS) h.c.setChecklistItem(i.key, true);
  h.c.confirmChecklist(1000); h.c.declareBatteryConnected(); await h.adv(5100);
  assert.equal(h.c.view().aircraft.attitudePoll.state, 'paused', 'paused during the powered zero check');
  await h.adv(3500);
  assert.equal(h.state(), STATE.MOTOR_READY);
  const m = await hz(h, ATT, 4000);
  assert.ok(m >= 3 && m <= 5, `battery connected, motors ready: ${m.toFixed(1)} Hz`);
  await h.startMotor(0); await h.adv(500);
  assert.equal(h.state(), STATE.RUNNING);
  assert.equal(await hz(h, ATT, 2000), 0, 'no attitude read while a motor runs');
  pass(`effective attitude rate: readiness ${r.toFixed(1)} Hz, checklist ${c.toFixed(1)} Hz, battery connected ${m.toFixed(1)} Hz, none while powered-zero check or a motor run; telemetry stays ${tel.toFixed(1)} Hz`);
}

{
  // latency from a change on the flight controller to the viewer's callback
  const h = await makeHarness({ fc: { attitude: { rollDeci: 0, pitchDeci: 0, headingDeg: 0 } } });
  await h.toReadiness(); await h.adv(300);
  const seen = []; const off = h.c.subscribeAttitude((a) => seen.push({ a, at: h.clock.now() }));
  const lat = [];
  for (let k = 1; k <= 8; k++) {
    h.fc.attitude = { rollDeci: k * 10, pitchDeci: 0, headingDeg: 0 };
    const t0 = h.clock.now(); const n0 = seen.length;
    for (let i = 0; i < 60 && !seen.slice(n0).some((s) => s.a.rollDeg === k); i++) await h.adv(5);
    const hit = seen.slice(n0).find((s) => s.a.rollDeg === k); assert.ok(hit, 'the change reaches the viewer callback');
    lat.push(hit.at - t0); await h.adv(7 * k);
  }
  const worst = Math.max(...lat);
  assert.ok(worst <= 75, `worst latency ${worst} ms (about one poll gap)`);
  off(); const n1 = seen.length; await h.adv(500); assert.equal(seen.length, n1, 'unsubscribed: no more callbacks');
  pass(`a change on the flight controller reaches the viewer callback within ${worst} ms (poll gap 55 ms), without waiting for the general redraw`);
}

{
  // slow link: the rate adapts, nothing overlaps, and telemetry is not slower than without attitude polling
  const run = async (attitudeOn) => {
    const h = await makeHarness({ fc: { attitude: { rollDeci: 5, pitchDeci: 5, headingDeg: 5 }, ...(attitudeOn ? {} : { rejected: ['MSP_ATTITUDE'] }) } });
    await h.toReadiness(); await h.adv(500);
    const link = slowLink(h, 30);
    await h.adv(500);
    const t0 = count(h, TEL), a0 = count(h, ATT); await h.adv(4000);
    return { tel: count(h, TEL) - t0, att: count(h, ATT) - a0, link, view: h.c.view() };
  };
  const on = await run(true), off = await run(false);
  assert.equal(on.link.maxAtt, 1, 'never two attitude requests at once');
  assert.ok(on.att / 4 <= 8, `on a 30 ms link the attitude rate falls to ${(on.att / 4).toFixed(1)} Hz`);
  assert.ok(on.tel >= off.tel * 0.9, `telemetry with attitude polling (${on.tel}) is within 10 % of telemetry without it (${off.tel})`);
  assert.ok(on.view.telemetryAgeMs < 200, 'telemetry stays fresh');
  pass(`slow link (30 ms answers): attitude ${(on.att / 4).toFixed(1)} Hz, telemetry ${on.tel} vs ${off.tel} reads in 4 s without attitude, one attitude request at a time`);
}

{
  // late telemetry: attitude does not add load while the safety reads are late (answers delayed on the harness clock; the session's own request timeout is a real timer)
  const h = await makeHarness({ fc: { attitude: { rollDeci: 5, pitchDeci: 5, headingDeg: 5 } } });
  await h.toReadiness(); await h.adv(500);
  let telDelay = 0; const orig = h.t._emitData.bind(h.t);
  h.t._emitData = (b) => { const d = b[4] === TEL ? telDelay : 0; if (d) h.clock.setTimeout(() => orig(b), d); else orig(b); };
  telDelay = 200; await h.adv(1500);
  const a0 = count(h, ATT); await h.adv(3000);
  assert.ok(count(h, ATT) - a0 <= 3, `with late telemetry attitude reads stop (${count(h, ATT) - a0} in 3 s)`);
  telDelay = 0; await h.adv(1500);
  assert.ok(count(h, ATT) - a0 >= 15, 'and resume when telemetry is back to normal');
  pass('late safety telemetry suspends attitude reads; they resume when telemetry is on time again');
}

{
  // stale attitude is never shown as live: the reading's age grows when the answers stop
  const h = await makeHarness({ fc: { attitude: { rollDeci: 5, pitchDeci: 5, headingDeg: 5 } } });
  await h.toReadiness(); await h.adv(500);
  assert.ok(h.c.view().aircraft.attitude.ageMs < 100);
  h.fc.silent.push('MSP_ATTITUDE'); await h.adv(2000);
  const a = h.c.view().aircraft; assert.ok(a.attitude.ageMs >= 1000, 'the last reading ages');
  pass('when attitude answers stop, the reading ages so the preview can mark it stale');
}

{
  // cleanup
  const h = await makeHarness({ fc: { attitude: { rollDeci: 5, pitchDeci: 5, headingDeg: 5 } } });
  await h.toReadiness(); await h.adv(300);
  let calls = 0; h.c.subscribeAttitude(() => { calls++; });
  await h.c.disconnect(); await h.adv(100);
  const c0 = calls, s0 = h.t.sent.length; await h.adv(3000);
  assert.equal(calls, c0); assert.equal(h.t.sent.length, s0, 'nothing is sent after the disconnect');
  assert.equal(h.clock.timers.length, 0, 'no polling timer is left behind (control loop or attitude)');
  pass('after a disconnect there is no polling loop, no attitude timer and no late callback');
}
console.log('ALL OK');
