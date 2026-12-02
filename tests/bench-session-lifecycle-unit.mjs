// Motor diagnostics: USB ownership and the session lifecycle. Synthetic only.
//  1. WebSerialTransport against a fake SerialPort that models the real lock rules: every close path (user close, device loss, stream end)
//     releases the reader and writer locks and closes the port, so the same port can be opened again; a failed release is reported.
//  2. The controller: a normally completed session keeps the USB connection, a new test starts from a fresh machine context with no
//     carried attestation, the user can disconnect USB explicitly, and a finished recovery releases the port before the next connect.
import assert from 'node:assert/strict';
import { WebSerialTransport } from '../src/preflight/transport.js';
import { benchFcTransport } from '../src/benchtest/mock-bench-fc.js';
import { CHECKLIST_ITEMS, EXPECTED_POSITIONS, STATE, makeHarness } from './bench-helpers.mjs';

const pass = (t) => console.log('PASS  ' + t);
const dom = (name, msg) => { const e = new Error(msg); e.name = name; return e; };

// ---- a fake SerialPort with the real lock semantics
function fakePort() {
  const p = { opened: false, rlock: false, wlock: false, openCalls: 0, closeCalls: 0, failClose: false, written: [] };
  let waiting = null; const queue = []; let lost = null; let cancelled = false;
  const reader = {
    read() {
      if (lost) return Promise.reject(lost);
      if (cancelled) return Promise.resolve({ done: true });
      if (queue.length) return Promise.resolve({ value: queue.shift(), done: false });
      return new Promise((resolve, reject) => { waiting = { resolve, reject }; });
    },
    cancel() { cancelled = true; if (waiting) { waiting.resolve({ done: true }); waiting = null; } return lost ? Promise.reject(lost) : Promise.resolve(); },
    releaseLock() { p.rlock = false; },
  };
  const writer = { write(b) { p.written.push(b); return Promise.resolve(); }, releaseLock() { p.wlock = false; } };
  p.readable = { getReader() { if (p.rlock) throw new TypeError('locked'); p.rlock = true; return reader; } };
  p.writable = { getWriter() { if (p.wlock) throw new TypeError('locked'); p.wlock = true; return writer; } };
  p.open = async () => { p.openCalls++; if (p.opened) throw dom('InvalidStateError', 'The port is already open.'); p.opened = true; cancelled = false; lost = null; };
  p.close = async () => {
    p.closeCalls++;
    if (p.rlock || p.wlock) throw new TypeError('Cannot cancel a locked stream');
    if (!p.opened) throw dom('InvalidStateError', 'The port is already closed.');
    if (p.failClose) throw new Error('hardware refused to close');
    p.opened = false;
  };
  p.push = (bytes) => { if (waiting) { waiting.resolve({ value: bytes, done: false }); waiting = null; } else queue.push(bytes); };
  p.lose = () => { lost = dom('NetworkError', 'The device has been lost.'); if (waiting) { waiting.reject(lost); waiting = null; } };
  return p;
}
const tick = () => new Promise((r) => setTimeout(r, 5));

// ---------- 1. transport
{
  const port = fakePort(); const t = new WebSerialTransport(port); const closes = [];
  t.onClose((r) => closes.push(r));
  await t.open();
  assert.equal(port.opened, true);
  await t.close();
  assert.deepEqual([port.opened, port.rlock, port.wlock], [false, false, false], 'a user close releases both locks and the port');
  assert.deepEqual(closes, ['closed']);
  const t2 = new WebSerialTransport(port); await t2.open(); assert.equal(port.opened, true, 'the same port opens again after a user close');
  await t2.close();
  pass('a user close releases the reader and writer locks and the port; the same port opens again');
}
{
  // the reported bug: the device goes away (battery removal resets the USB device); the old code never released the locks
  const port = fakePort(); const t = new WebSerialTransport(port); const closes = [];
  t.onClose((r) => closes.push(r));
  await t.open();
  port.lose(); await tick(); await tick();
  assert.equal(closes.length, 1); assert.match(closes[0], /NetworkError/);
  assert.deepEqual([port.opened, port.rlock, port.wlock], [false, false, false], 'device loss releases the locks and closes the port');
  const t2 = new WebSerialTransport(port); await t2.open();
  pass('after the device is lost the same port opens again without a physical unplug');
}
{
  const port = fakePort(); const t = new WebSerialTransport(port); const closes = [];
  t.onClose((r) => closes.push(r)); await t.open();
  port.failClose = true;
  await assert.rejects(() => t.close(), (e) => e.code === 'close-failed' && /could not be released/.test(e.message), 'a failed release is reported, not swallowed');
  await t.close().catch(() => {}); // idempotent: no second close of the port
  assert.equal(port.closeCalls, 1, 'the port is closed once');
  const p2 = fakePort(); const t3 = new WebSerialTransport(p2); const c3 = []; t3.onClose((r) => c3.push(r)); await t3.open(); p2.failClose = true; p2.lose(); await tick(); await tick();
  assert.match(c3[0], /cleanup failed/, 'cleanup failure after a device loss is part of the close reason');
  pass('a port that cannot be released is reported (close() throws; the close reason names it); a second close does nothing');
}
{
  const port = fakePort(); const t = new WebSerialTransport(port); await t.open();
  const [{ ReadOnlySession }, { encodeRequest, ALLOWED_REQUESTS }] = await Promise.all([import('../src/preflight/session.js'), import('../src/preflight/msp-codec.js')]);
  const s = new ReadOnlySession(t, { retries: 0, timeoutMs: 5000 });
  const pending = s.request('MSP_API_VERSION'); await tick();
  assert.ok(port.written.length >= 1 && ALLOWED_REQUESTS.MSP_API_VERSION !== undefined && encodeRequest);
  await t.close();
  await assert.rejects(pending, (e) => e.code === 'transport-closed', 'a request pending at close is rejected');
  await assert.rejects(s.request('MSP_API_VERSION'), (e) => e.code === 'transport-closed', 'later requests are refused');
  pass('a request in flight when the port closes is rejected and later requests are refused');
}

// ---------- 2. controller
const sharedPort = (first) => { // a second transport on the SAME port: opening fails while the first is still open, like Web Serial
  const second = benchFcTransport();
  const real = second.open.bind(second);
  second.open = async () => { if (first.openCount > first.closeCount) throw Object.assign(new Error('The port is already open.'), { name: 'InvalidStateError' }); return real(); };
  return second;
};
const completeNormally = async (h) => {
  await h.toMotorReady(); await h.startMotor(0); await h.adv(30000); await h.finishStopProof(EXPECTED_POSITIONS[0]);
  h.c.finishBench(); await h.adv(3000); h.c.confirmNoRotation(); h.c.completeFinish();
};
{
  const h = await makeHarness(); await completeNormally(h);
  assert.equal(h.state(), STATE.BENCH_COMPLETE);
  assert.equal(h.caps().canNewSession, false, 'no new test before the battery removal is confirmed');
  assert.equal(h.caps().canDisconnectUsb, false, 'no USB disconnect while the battery may still be connected');
  assert.equal((await h.c.newSession()).ok, false);
  assert.equal((await h.c.disconnect()).ok, false);
  assert.equal(h.t.closeCount, 0);
  h.c.confirmBatteryRemoved();
  assert.equal(h.caps().canNewSession, true); assert.equal(h.caps().canDisconnectUsb, true);
  assert.equal(h.t.closeCount, 0, 'the USB connection is kept after the confirmation');
  assert.equal(h.state(), STATE.BENCH_COMPLETE, 'the workspace stays open on the finished session');
  assert.ok(h.c.analysisResult(), 'the result stays readable');
  pass('normal completion keeps the connection open until the user chooses; a new test and a disconnect are refused before the battery removal is confirmed');
}
{
  const h = await makeHarness(); await completeNormally(h); h.c.confirmBatteryRemoved();
  const r = await h.c.newSession();
  assert.equal(r.ok, true, r.reason);
  await h.adv(500);
  assert.equal(h.state(), STATE.READ_ONLY_READINESS);
  assert.equal(h.t.openCount, 1); assert.equal(h.t.closeCount, 0, 'the same open connection is used');
  const c = h.caps(); const ctx = h.m.ctx;
  assert.deepEqual([c.unlocked, c.canProceed, c.batteryRemoved, c.completedMotors.length, ctx.zeroVerified, ctx.safeStateDone, ctx.batteryDeclared, ctx.markerCleared], [false, false, false, 0, false, false, false, false]);
  assert.deepEqual(ctx.checklist, { items: {}, finalHold: false }, 'the physical checklist is not carried over');
  assert.deepEqual(h.c.view().attestations, {}, 'readiness confirmations are not carried over');
  assert.equal(h.c.analysisResult(), null, 'the previous observations are cleared for the new session');
  assert.equal(c.canStart, false);
  assert.equal(h.c.proceed().ok, false, 'readiness confirmations are required again');
  // the whole safety flow runs again on the same connection
  h.c.setAttestation({ armSwitchOff: true, throttleMin: true, batteryDisconnected: true });
  assert.equal(h.c.proceed().ok, true); await h.adv(1500);
  assert.equal(h.state(), STATE.SAFETY_CHECKLIST);
  for (const i of CHECKLIST_ITEMS) h.c.setChecklistItem(i.key, true);
  h.c.confirmChecklist(1000); h.c.declareBatteryConnected(); await h.adv(5100); await h.adv(3500);
  assert.equal(h.state(), STATE.MOTOR_READY, 'zero verification ran again: ' + h.faultReason() + ' ' + h.state());
  await h.startMotor(1); await h.adv(30000);
  assert.equal(h.state(), STATE.VERIFYING_STOP);
  assert.equal(h.t.openCount, 1); assert.equal(h.t.closeCount, 0);
  pass('a new test on the same USB connection starts from nothing: readiness, checklist, marker, battery step and zero check all run again');
}
{
  const h = await makeHarness(); await completeNormally(h); h.c.confirmBatteryRemoved();
  const r = await h.c.disconnect();
  assert.equal(r.ok, true);
  assert.equal(h.t.closeCount, 1, 'Disconnect USB closes the port');
  assert.equal(h.state(), STATE.DISCONNECTED);
  const second = sharedPort(h.t);
  const c = await h.c.connect(second);
  assert.equal(c.ok, true, 'the same port connects again without unplugging');
  assert.equal(h.state(), STATE.READ_ONLY_READINESS);
  pass('an explicit Disconnect USB releases the port, and a new connection on the same port works');
}
{
  // the cleanup is awaited by the next connect even when the user is quick
  const h = await makeHarness(); await completeNormally(h); h.c.confirmBatteryRemoved();
  let release; const gate = new Promise((r) => { release = r; });
  const realClose = h.t.close.bind(h.t); h.t.close = async () => { await gate; return realClose(); };
  const d = h.c.disconnect();
  const second = sharedPort(h.t);
  const c = h.c.connect(second);
  await tick(); assert.equal(second.openCount, 0, 'the new connection waits for the old port to be released');
  release(); await d; const res = await c;
  assert.equal(res.ok, true, res.reason);
  pass('a new connect waits for a close that is still in progress');
}
{
  // failed cleanup is surfaced
  const h = await makeHarness(); await completeNormally(h); h.c.confirmBatteryRemoved();
  h.t.failClose = true;
  const r = await h.c.disconnect();
  assert.equal(r.ok, false); assert.match(h.c.view().notes.error, /could not be closed cleanly/);
  assert.equal(h.state(), STATE.DISCONNECTED, 'the machine is still safely back at the start');
  pass('a failed port release is shown to the user instead of being swallowed');
}
{
  // fault recovery: the finished recovery releases the old port (the original bug: reset() and recovery left it open)
  const h = await makeHarness(); await h.toMotorReady(); h.c.stopAndZero(); await h.adv(3000); h.c.confirmNoRotation();
  assert.equal(h.state(), STATE.LOCKED_FAULT);
  assert.equal(h.caps().canNewSession, false); assert.equal(h.caps().canDisconnectUsb, false);
  assert.equal((await h.c.newSession()).ok, false); assert.equal((await h.c.disconnect()).ok, false);
  h.c.beginBatteryRemoval(); h.c.confirmBatteryRemoved(); h.c.completeRecovery();
  await h.adv(10);
  assert.equal(h.state(), STATE.DISCONNECTED);
  assert.equal(h.t.closeCount, 1, 'a finished recovery releases the port');
  const second = sharedPort(h.t);
  assert.equal((await h.c.connect(second)).ok, true);
  pass('after a fault and a finished recovery the port is released and the next connection works; neither shortcut is offered during a fault');
}
{
  // reset after a normal completion also releases the port
  const h = await makeHarness(); await completeNormally(h); h.c.confirmBatteryRemoved();
  assert.equal(h.c.reset().ok, true); await h.adv(10);
  assert.equal(h.t.closeCount, 1);
  assert.equal((await h.c.connect(sharedPort(h.t))).ok, true);
  pass('Start over (reset) closes the port instead of leaving it open');
}
{
  // unexpected loss of the link in the finished state: no new session on a dead link
  const h = await makeHarness(); await completeNormally(h); h.c.confirmBatteryRemoved();
  h.t.disconnect('NetworkError'); await h.adv(10);
  assert.equal(h.caps().canNewSession, false);
  assert.equal((await h.c.newSession()).ok, false);
  assert.equal(h.c.reset().ok, true); await h.adv(10);
  assert.equal(h.state(), STATE.DISCONNECTED);
  pass('if the link drops after completion, a new test on it is refused and Start over returns to Connect');
}
{
  // controller dispose leaves no timer and polling stops after a disconnect
  const h = await makeHarness(); await completeNormally(h); h.c.confirmBatteryRemoved();
  await h.c.disconnect(); const before = h.t.sent.length; await h.adv(5000);
  assert.equal(h.t.sent.length, before, 'nothing is polled after the disconnect');
  assert.equal(h.clock.timers.length, 0, 'no timer is left behind');
  pass('after Disconnect USB nothing is polled and no timer lingers');
}
console.log('ALL OK');
