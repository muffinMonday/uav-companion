// Aircraft diagnostics Phase 1 (synthetic only, no hardware):
//  1. the receiver serial-provider table is version-keyed (0 None and 15 Spektrum 1024 from API 1.46, 16 MAVLink from 1.47),
//  2. the attitude preview is not "live" without a reported accelerometer,
//  3. preflight layer: transport listener removal, ReadOnlySession.dispose, two sessions on one transport,
//  4. the shared USB coordinator: ownership states, epoch-stamped leases, D-3 (armed / powered-session refusal), close-and-reopen handoff into the unchanged
//     Motor Bench controller, D-5 (return only after the Bench's own disconnect), reconnect, device loss, failed release, repeated cycles on a fake SerialPort,
//  5. static: the coordinator and hub have no write, motor, CLI, storage or network path.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MockTransport, WebSerialTransport } from '../src/preflight/transport.js';
import { ReadOnlySession } from '../src/preflight/session.js';
import { ALLOWED_REQUESTS, MspError, encodeRequest } from '../src/preflight/msp-codec.js';
import { buildFcProfile, decodeSerialProvider } from '../src/preflight/fc-profile.js';
import { accelerometerMissing, describeAttitude } from '../src/benchtest/aircraft/attitude.js';
import { benchFcTransport } from '../src/benchtest/mock-bench-fc.js';
import { COORD, createCoordinator } from '../src/diagnostics/coordinator.js';
import { identityText, usbSummary } from '../src/diagnostics/hub-ui.js';
import { STATE, makeHarness } from './bench-helpers.mjs';

const pass = (t) => console.log('PASS  ' + t);
const api = (minor) => ({ major: 1, minor, protocol: 0, text: `1.${minor}` });
const tick = (n = 4) => new Promise((r) => { let i = 0; const f = () => (++i >= n ? r() : setImmediate(f)); setImmediate(f); });

// ---------- 1. receiver provider mapping (P1-3)
{
  const label = (code, minor) => decodeSerialProvider(code, api(minor)).label;
  // API 1.46 (4.5.0 to 4.5.5) and 1.47 (2025.12.5): 0 is None, 15 is Spektrum 1024
  for (const minor of [46, 47]) { assert.equal(label(0, minor), 'None', `0 at 1.${minor}`); assert.equal(label(15, minor), 'Spektrum 1024', `15 at 1.${minor}`); assert.equal(label(1, minor), 'Spektrum 2048'); assert.equal(label(9, minor), 'CRSF'); assert.equal(label(14, minor), 'GHST'); }
  assert.equal(label(16, 47), 'MAVLink'); assert.equal(label(16, 46), 'Unknown', '16 is not valid on API 1.46'); assert.equal(decodeSerialProvider(16, api(46)).code, 16, 'the raw code is kept');
  // older references keep their own meaning; nothing is mapped to the closest value
  assert.equal(label(0, 45), 'Spektrum 1024'); assert.equal(label(15, 45), 'Unknown'); assert.equal(label(0, 44), 'Spektrum 1024');
  assert.equal(label(17, 47), 'Unknown'); assert.equal(label(200, 47), 'Unknown'); assert.equal(label(-1, 47), 'Unknown');
  assert.deepEqual(decodeSerialProvider(null, api(47)), { code: null, label: null }); assert.deepEqual(decodeSerialProvider('x', api(47)), { code: null, label: null });
  assert.equal(decodeSerialProvider(9, null).label, 'Unknown', 'no API version read: nothing is mapped');
  const snap = (code, minor) => ({ reads: Object.fromEntries(Object.entries({ MSP_API_VERSION: api(minor), MSP_FC_VARIANT: { variant: 'BTFL' }, MSP_FC_VERSION: { text: 'x', versionString: 'x' }, MSP_FEATURE_CONFIG: { raw: 1 << 3 }, MSP_RX_CONFIG: { serialProvider: code, spiProtocol: 0 } }).map(([k, v]) => [k, { ok: true, value: v }])) });
  assert.deepEqual([buildFcProfile(snap(0, 47)).receiver.configuredProtocol, buildFcProfile(snap(0, 47)).receiver.configuredProtocolCode], ['None', 0]);
  assert.equal(buildFcProfile(snap(15, 46)).receiver.configuredProtocol, 'Spektrum 1024'); assert.equal(buildFcProfile(snap(16, 47)).receiver.configuredProtocol, 'MAVLink');
  pass('serial-provider table is version-keyed: 0 None and 15 Spektrum 1024 from API 1.46, 16 MAVLink from 1.47; older APIs and unknown codes stay as before');
}

// ---------- 2. accelerometer presence (P1-4)
{
  const base = { attitude: { rollDeg: 1, pitchDeg: 2, headingDeg: 3 }, ageMs: 50, connected: true, poll: { state: 'active' } };
  assert.equal(accelerometerMissing(0x20), true); assert.equal(accelerometerMissing(0x04), true); assert.equal(accelerometerMissing(0x21), false); assert.equal(accelerometerMissing(1), false);
  for (const unknown of [null, undefined, 'x', 1.5, NaN]) assert.equal(accelerometerMissing(unknown), false, 'an unread status is not a missing accelerometer');
  assert.deepEqual([describeAttitude({ ...base, sensors: 0x21 }).status, describeAttitude({ ...base, sensors: 0x21 }).live], ['live', true]);
  assert.deepEqual([describeAttitude({ ...base, sensors: null }).status, describeAttitude({ ...base }).live], ['live', true], 'before the first status answer the behaviour is unchanged');
  const no = describeAttitude({ ...base, sensors: 0x20 });
  assert.deepEqual([no.status, no.live, no.noAccelerometer], ['unsupported', false, true]); assert.ok(/No accelerometer/.test(no.label));
  assert.equal(describeAttitude({ ...base, sensors: 0x20, attitude: null }).noAccelerometer, true, 'no reading and no accelerometer: still said');
  assert.notEqual(describeAttitude({ ...base, sensors: 0x20, connected: false }).noAccelerometer, true, 'not connected: the connection statement wins');
  // the controller still reports the sensors mask the preview reads, and the synthetic FC reports ACC and gyro by default
  const h = await makeHarness({ fc: {} }); await h.toReadiness(); await h.adv(500);
  assert.equal(h.c.view().aircraft.sensors & 1, 1, 'default synthetic FC reports an accelerometer');
  assert.equal(describeAttitude({ ...base, sensors: h.c.view().aircraft.sensors }).live, true);
  const h2 = await makeHarness({ fc: { sensors: 0x20 } }); await h2.toReadiness(); await h2.adv(500);
  assert.equal(accelerometerMissing(h2.c.view().aircraft.sensors), true, 'a synthetic FC without ACC is detected from STATUS_EX');
  assert.equal(describeAttitude({ ...base, sensors: h2.c.view().aircraft.sensors }).live, false);
  pass('the attitude preview is not live when STATUS_EX reports no accelerometer; unread status, present ACC and disconnected cases are unchanged');
}

// ---------- 3. preflight layer
{
  const t = benchFcTransport(); await t.open();
  const s1 = new ReadOnlySession(t);
  assert.equal((await s1.request('MSP_API_VERSION')).major, 1);
  s1.dispose();
  assert.equal(s1.closed, true); await assert.rejects(s1.request('MSP_API_VERSION'), (e) => e.code === 'transport-closed');
  s1.dispose(); // idempotent
  const s2 = new ReadOnlySession(t);
  assert.equal((await s2.request('MSP_API_VERSION')).major, 1);
  assert.equal(s1.parseErrors, 0); assert.equal(t._data.length, 1, 'only the live session listens; the disposed one detached');
  // a request in flight is failed by dispose and the queue behind it fails at once
  t.disconnect = MockTransport.prototype.disconnect;
  const slow = new MockTransport(() => null); await slow.open();
  const s3 = new ReadOnlySession(slow, { timeoutMs: 5000, retries: 0 });
  const p1 = s3.request('MSP_API_VERSION'), p2 = s3.request('MSP_FC_VARIANT');
  const r1 = assert.rejects(p1, (e) => e.code === 'transport-closed'), r2 = assert.rejects(p2, (e) => e.code === 'transport-closed');
  s3.dispose(); await r1; await r2;
  // the transport emits close after dispose: no throw, no effect
  slow.disconnect('x');
  // listener removal on the base class
  const calls = []; const f = (b) => calls.push(b); const c = (r) => calls.push(r);
  const m = new MockTransport(() => null); m.onData(f); m.onClose(c); m.offData(f); m.offClose(c); m._emitData(Uint8Array.of(1)); m._emitClose('x'); assert.equal(calls.length, 0);
  assert.equal(new MockTransport(() => null).sibling() !== null, true); assert.equal(typeof WebSerialTransport.prototype.sibling, 'function');
  // the write gate is untouched
  assert.throws(() => m.write(Uint8Array.of(0x24, 0x4d, 0x3c, 2, 214, 0, 0, 0)), (e) => e.code === 'write-blocked');
  pass('Transport listener removal, ReadOnlySession.dispose (in flight and queued requests fail, idempotent) and two sessions on one transport');
}

// ---------- fake serial port with the real lock rules (same model as bench-session-lifecycle-unit)
const dom = (name, msg) => { const e = new Error(msg); e.name = name; return e; };
function fakePort() {
  const p = { opened: false, rlock: false, wlock: false, openCalls: 0, closeCalls: 0, failClose: false, written: [], replies: new Map(), armed: false };
  let waiting = null; const queue = []; let lost = null; let cancelled = false;
  const reader = {
    read() { if (lost) return Promise.reject(lost); if (cancelled) return Promise.resolve({ done: true }); if (queue.length) return Promise.resolve({ value: queue.shift(), done: false }); return new Promise((resolve, reject) => { waiting = { resolve, reject }; }); },
    cancel() { cancelled = true; if (waiting) { waiting.resolve({ done: true }); waiting = null; } return lost ? Promise.reject(lost) : Promise.resolve(); },
    releaseLock() { p.rlock = false; },
  };
  const push = (bytes) => { if (waiting) { waiting.resolve({ value: bytes, done: false }); waiting = null; } else queue.push(bytes); };
  // a tiny MSP v1 responder: the same synthetic flight controller as the rest of the suites, answering through the port
  const fc = benchFcTransport();
  fc.sent = []; fc._emitData = (b) => push(Uint8Array.from(b));
  const writer = { write(b) { p.written.push(Uint8Array.from(b)); fc.fc.inject.armed = p.armed; fc._write(Uint8Array.from(b)); return Promise.resolve(); }, releaseLock() { p.wlock = false; } };
  p.readable = { getReader() { if (p.rlock) throw new TypeError('locked'); p.rlock = true; return reader; } };
  p.writable = { getWriter() { if (p.wlock) throw new TypeError('locked'); p.wlock = true; return writer; } };
  p.open = async () => { p.openCalls++; if (p.opened) throw dom('InvalidStateError', 'The port is already open.'); p.opened = true; cancelled = false; lost = null; };
  p.close = async () => { p.closeCalls++; if (p.rlock || p.wlock) throw new TypeError('Cannot cancel a locked stream'); if (!p.opened) throw dom('InvalidStateError', 'The port is already closed.'); if (p.failClose) throw new Error('hardware refused to close'); p.opened = false; };
  p.lose = () => { lost = dom('NetworkError', 'The device has been lost.'); if (waiting) { waiting.reject(lost); waiting = null; } };
  p.fc = fc.fc;
  return p;
}
const names = (written) => written.map((b) => Object.keys(ALLOWED_REQUESTS).find((k) => ALLOWED_REQUESTS[k] === b[4]));

// ---------- 4a. coordinator: connect, identity, lease rules (D-3)
{
  const port = fakePort(); const co = createCoordinator();
  assert.equal(co.view().state, COORD.DISCONNECTED); assert.equal(co.view().canConnect, true);
  assert.deepEqual((await co.acquire('sensors')).code, 'not-connected');
  const r = await co.connect(new WebSerialTransport(port)); assert.equal(r.ok, true);
  assert.equal(co.view().state, COORD.READ_ONLY); assert.ok(co.view().epoch > 0);
  await tick(); assert.ok(/Betaflight/.test(identityText(co.view().identity)) && /2025\.12\.5/.test(identityText(co.view().identity)), identityText(co.view().identity));
  assert.ok(names(port.written).every((n) => ['MSP_API_VERSION', 'MSP_FC_VARIANT', 'MSP_FC_VERSION'].includes(n)), 'connecting reads identity only');
  // lease: granted when disarmed
  const a = await co.acquire('sensors'); assert.equal(a.ok, true); const lease = a.lease; assert.equal(lease.active, true); assert.equal(co.view().leaseHolder, 'sensors');
  assert.equal((await co.acquire('receiver')).code, 'busy', 'one lease at a time');
  const v = await lease.request('MSP_ATTITUDE'); assert.ok(Number.isFinite(v.rollDeci));
  assert.deepEqual(names(port.written).slice(-1), ['MSP_ATTITUDE']);
  await assert.rejects(lease.request('MSP_SET_MOTOR'), (e) => e.code === 'not-allowlisted', 'only allowlisted reads exist');
  assert.equal(await lease.verifyDisarmed(), true);
  // D-3: armed during a lease revokes it, and a new lease is refused while armed
  port.armed = true;
  assert.equal(await lease.verifyDisarmed(), false); assert.equal(lease.active, false); assert.equal(lease.endedBecause, 'armed');
  await assert.rejects(lease.request('MSP_ATTITUDE'), (e) => e.code === 'lease-ended');
  const refused = await co.acquire('sensors'); assert.deepEqual([refused.ok, refused.code], [false, 'armed']); assert.ok(/armed/i.test(refused.reason)); assert.equal(co.view().refusal.code, 'armed');
  port.armed = false;
  const b = await co.acquire('sensors'); assert.equal(b.ok, true, 'disarmed again: granted'); assert.equal(co.view().refusal, null);
  // release and interrupt
  b.lease.release(); assert.equal(b.lease.active, false); assert.equal(co.view().leaseHolder, null);
  const c = await co.acquire('receiver'); co.interrupt('hidden'); assert.equal(c.lease.active, false); assert.equal(c.lease.endedBecause, 'hidden');
  await assert.rejects(c.lease.request('MSP_ATTITUDE'), (e) => e.code === 'lease-ended');
  // unknown armed state fails closed
  port.fc.inject.statusSilent = true; const d = await co.acquire('sensors'); assert.deepEqual([d.ok, d.code], [false, 'armed-unknown']); port.fc.inject.statusSilent = false;
  assert.ok(names(port.written).every((n) => n && !/SET|MOTOR$/.test(n.replace('MSP_MOTOR_TELEMETRY', ''))), 'no write id was ever sent');
  pass('coordinator: identity-only connect, one epoch-stamped lease, allowlisted reads only, refusal while armed or unknown, revoke on arming, release and interrupt');
}

// ---------- 4b. a reply that arrives after the lease ended is discarded
{
  const port = fakePort(); const co = createCoordinator(); await co.connect(new WebSerialTransport(port)); await tick();
  const { lease } = await co.acquire('sensors');
  const pending = lease.request('MSP_ATTITUDE'); // in flight
  lease.release();
  await assert.rejects(pending, (e) => e.code === 'lease-ended', 'the late reply is never delivered');
  // epoch: a lease from an earlier connection cannot be used after a reconnect
  const second = (await co.acquire('sensors')).lease; const e1 = second.epoch;
  await co.disconnect(); assert.equal(second.active, false); await assert.rejects(second.request('MSP_ATTITUDE'), (e) => e.code === 'lease-ended');
  const re = await co.reconnect(); assert.equal(re.ok, true); assert.ok(co.view().epoch > e1); assert.equal(second.active, false, 'the old lease stays dead after the reopen');
  pass('late replies are discarded and a lease never survives a disconnect or reconnect (epoch)');
}

// ---------- 4c. handoff into the unchanged Motor Bench controller, D-3 powered refusal, D-5 return, recovery
{
  const h = await makeHarness(); const co = createCoordinator();
  await co.connect(h.t); await tick();
  assert.equal(co.view().state, COORD.READ_ONLY);
  const held = (await co.acquire('sensors')).lease;
  const hand = await co.beginMotorBench();
  assert.equal(hand.ok, true); assert.equal(co.view().state, COORD.MOTOR_OWNED); assert.equal(held.active, false, 'the lease ended with the handoff'); assert.equal(held.endedBecause, 'connection-ended');
  assert.equal(h.t.closeCount, 1, 'the coordinator closed the port and awaited the release'); assert.ok(hand.transport);
  const sentBefore = h.t.sent.length;
  assert.deepEqual([(await co.acquire('sensors')).code, (await co.acquire('receiver')).code], ['motor-owned', 'motor-owned'], 'D-3: no lease while the Motor Bench owns the link');
  assert.equal(h.t.sent.length, sentBefore, 'the coordinator sends nothing while the Motor Bench owns the link');
  co.motorOwnerChanged(h.state()); // DISCONNECTED
  await h.c.connect(hand.transport); await h.adv(300);
  assert.equal(h.state(), STATE.READ_ONLY_READINESS, 'the unchanged controller connected through its own path (reopen)');
  co.motorOwnerChanged(h.state()); assert.equal(co.view().state, COORD.MOTOR_OWNED);
  assert.deepEqual([co.returnFromMotorBench().ok, co.view().canReturnFromMotorBench], [false, false], 'D-5: cannot return while the Bench is connected');
  // recovery states
  for (const s of ['UNCLEAN_EXIT_RECOVERY', 'BATTERY_REMOVAL_RECOVERY', 'LOCKED_FAULT', 'POWER_CONNECT_RECONNECT']) { co.motorOwnerChanged(s); assert.equal(co.view().state, COORD.RECOVERY, s); assert.equal(co.returnFromMotorBench().ok, false, s); assert.equal((await co.acquire('x')).code, 'recovery'); }
  for (const s of ['RUNNING', 'MOTOR_READY', 'VERIFYING_STOP', 'POWERED_ZERO_VERIFICATION']) { co.motorOwnerChanged(s); assert.equal(co.view().state, COORD.MOTOR_OWNED, s); assert.equal(co.returnFromMotorBench().ok, false, s); }
  // the Bench's own disconnect, then the hub may return and reconnect without a gesture
  co.motorOwnerChanged(h.state());
  const closed = await h.c.disconnect(); assert.equal(closed.ok, true); assert.equal(h.state(), STATE.DISCONNECTED);
  co.motorOwnerChanged(h.state()); assert.equal(co.view().canReturnFromMotorBench, true);
  assert.equal(co.returnFromMotorBench().ok, true); assert.equal(co.view().state, COORD.DISCONNECTED); assert.equal(co.view().canReconnect, true);
  assert.equal((await co.reconnect()).ok, true); await tick(); assert.equal(co.view().state, COORD.READ_ONLY);
  assert.equal((await co.acquire('sensors')).ok, true, 'a lease is possible again after the return');
  // the motor boundary was never touched by the coordinator
  assert.equal(h.sentMotorFrames().length, 0, 'no motor frame was ever sent');
  pass('handoff by close and reopen into the unchanged controller; no lease or traffic while the Bench owns the link; return only after its own disconnect; recovery states pin it');
}

// ---------- 4d. the Bench opened without a hub connection, and the marker (unclean exit) case
{
  const co = createCoordinator();
  const r = await co.beginMotorBench(); assert.deepEqual([r.ok, r.transport], [true, null]); assert.equal(co.view().state, COORD.MOTOR_OWNED);
  assert.equal(co.returnFromMotorBench().ok, true, 'nothing connected in the Bench: the hub may be re-entered');
  co.motorOwnerChanged('UNCLEAN_EXIT_RECOVERY'); assert.equal(co.view().state, COORD.DISCONNECTED, 'a state report while the hub owns nothing changes nothing');
  assert.equal((await co.beginMotorBench()).ok, true); co.motorOwnerChanged('UNCLEAN_EXIT_RECOVERY'); assert.equal(co.view().state, COORD.RECOVERY);
  assert.equal(co.returnFromMotorBench().ok, false);
  pass('entering the Bench without a hub connection, and the recovery state is not escapable through the hub');
}

// ---------- 4e. close failure, device loss and repeated cycles on the fake SerialPort
{
  // a failed release refuses the handoff and says why
  const port = fakePort(); const co = createCoordinator(); await co.connect(new WebSerialTransport(port)); await tick();
  port.failClose = true; const bad = await co.beginMotorBench();
  assert.equal(bad.ok, false); assert.ok(/released|refused/i.test(bad.reason)); assert.equal(co.view().state, COORD.DISCONNECTED); assert.ok(co.view().error);
  port.failClose = false;
  // device unplugged
  const p2 = fakePort(); const c2 = createCoordinator(); await c2.connect(new WebSerialTransport(p2)); await tick();
  const lease = (await c2.acquire('sensors')).lease; const seen = []; c2.subscribe((v) => seen.push(v.state));
  p2.lose(); await tick(8);
  assert.equal(c2.view().state, COORD.DISCONNECTED); assert.equal(lease.active, false); assert.ok(/ended/.test(c2.view().error)); assert.ok(p2.opened === false || p2.closeCalls >= 1, 'the port was released');
  const again = await c2.reconnect(); assert.equal(again.ok, true, 'after the device returns the same port opens again (no "already open")');
  // repeated hub -> bench -> hub cycles never produce "port already open"
  const p3 = fakePort(); const c3 = createCoordinator(); await c3.connect(new WebSerialTransport(p3)); await tick();
  for (let i = 0; i < 5; i++) {
    const h = await c3.beginMotorBench(); assert.equal(h.ok, true, 'cycle ' + i); assert.equal(p3.opened, false, 'the port is released before the Bench opens it');
    await h.transport.open(); assert.equal(p3.opened, true); await h.transport.close(); assert.equal(p3.opened, false);
    c3.motorOwnerChanged('DISCONNECTED'); assert.equal(c3.returnFromMotorBench().ok, true);
    const r = await c3.reconnect(); assert.equal(r.ok, true, 'reconnect ' + i); await tick();
  }
  assert.equal(p3.opened, true, 'the hub reconnected after the last cycle'); assert.equal(p3.rlock && p3.wlock, true, 'locks are held while open');
  await c3.disconnect(); assert.equal(p3.opened, false); assert.equal(p3.rlock || p3.wlock, false, 'every lock released');
  // a second connect while connected, and a disconnect while disconnected
  const c4 = createCoordinator(); assert.equal((await c4.disconnect()).ok, false);
  const p4 = fakePort(); await c4.connect(new WebSerialTransport(p4)); assert.equal((await c4.connect(new WebSerialTransport(fakePort()))).ok, false);
  // open failure
  const p5 = fakePort(); p5.open = async () => { throw dom('NetworkError', 'Failed to open serial port.'); };
  const c5 = createCoordinator(); const f = await c5.connect(new WebSerialTransport(p5)); assert.equal(f.ok, false); assert.equal(c5.view().state, COORD.DISCONNECTED); assert.ok(/Failed to open/.test(c5.view().error));
  pass('failed release refuses the handoff; device loss releases everything; five hub, Bench, hub cycles reopen the same port; open failure is shown');
}

// ---------- 4f. hub texts
{
  assert.equal(usbSummary({ state: COORD.DISCONNECTED }).text, 'Not connected'); assert.equal(usbSummary({ state: COORD.MOTOR_OWNED }).text, 'In use by the Motor Bench');
  assert.equal(usbSummary({ state: COORD.RECOVERY }).kind, 'no'); assert.ok(/Connected/.test(usbSummary({ state: COORD.READ_ONLY, identity: null }).text));
  assert.equal(identityText({ variant: { variant: 'BTFL\u0001' }, version: { versionString: '4.5.2' }, api: api(46) }), 'Betaflight 4.5.2 (MSP API 1.46)');
  assert.equal(identityText(null), '');
  pass('hub status wording');
}

// ---------- 5. static: no write, motor, CLI, storage or network path in the coordinator and hub
{
  const ROOT = fileURLToPath(new URL('../', import.meta.url));
  const dir = path.join(ROOT, 'src/diagnostics');
  const code = (f) => fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).map((l) => l.replace(/(^|[^:'"`])\/\/.*$/, '$1')).join('\n');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => path.join(dir, f));
  assert.ok(files.length >= 2);
  for (const f of files) {
    const c = code(f).replace(/^import .*$/gm, '');
    for (const [re, what] of [[/SET_MOTOR|setMotor|MotorBoundary|buildMotorFrame|\b214\b/, 'motor command'], [/\._write\s*\(|\.write\s*\(/, 'raw write'], [/MSP_SET_|MSP_EEPROM|MSP_REBOOT|DATAFLASH_ERASE/, 'MSP write'], [/4WAY|fourWay|passthrough/i, '4-way'], [/localStorage|sessionStorage|indexedDB|document\.cookie/, 'storage'], [/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon/, 'network'], [/\bsetInterval\s*\(/, 'repeating timer'], [/cliMode|enterCli|reflash|bootloader/i, 'CLI or reflash']]) assert.ok(!re.test(c), `${path.basename(f)} contains ${what}`);
  }
  const imports = files.flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/\bfrom\s+'([^']+)'/g)].map((m) => m[1]));
  assert.ok(imports.every((i) => /^\.\.\/preflight\//.test(i) || /^\.\/[a-z0-9-]+\.js$/i.test(i)), 'imports only the preflight layer and sibling diagnostics modules: ' + imports.join(', '));
  assert.ok(!imports.some((i) => /motor-control|controller|state-machine|interlocks|allowlist/.test(i)), 'does not import a Motor Bench module');
  assert.ok(!files.some((f) => /benchtest|motor-bench/i.test(fs.readFileSync(f, 'utf8'))), 'does not name the Motor Bench modules');
  pass('static: src/diagnostics has no write, motor, CLI, storage, network or timer path and imports only the preflight layer and sibling diagnostics modules');
}
void encodeRequest; void MspError;
