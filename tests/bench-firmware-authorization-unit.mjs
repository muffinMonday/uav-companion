// Motor bench: firmware-based authorization (2026-11-30). A real aircraft is authorized by an exact, source-verified Betaflight
// firmware and MSP API pair; the board (target name, board id) is collected and exported but is not an authorization key.
// Everything per-aircraft (readiness gates, interlocks, powered-zero verification) is unchanged and is exercised here on arbitrary boards.
import assert from 'node:assert/strict';
import { APPROVED_FIRMWARE, HARDWARE_EVIDENCE, SYNTHETIC_ALLOWLIST, matchAllowlist, validateEntry } from '../src/benchtest/allowlist.js';
import { STATE } from '../src/benchtest/state-machine.js';
import { MOTOR, UNLOCK_PHRASE } from '../src/benchtest/constants.js';
import { VERSION_TABLE, lookupVersion } from '../src/preflight/versions.js';
import { makeHarness } from './bench-helpers.mjs';

const pass = (t) => console.log('PASS  ' + t);
const nonzero = (h) => h.fc.received.filter((v) => v.some((x) => x !== 1000));

const PAIRS = [['4.5.0', '1.46'], ['4.5.1', '1.46'], ['4.5.2', '1.46'], ['4.5.3', '1.46'], ['4.5.4', '1.46'], ['4.5.5', '1.46'], ['2025.12.5', '1.47'], ['2026.6.2', '1.48']];
const BOARDS = [['STM32F7X2', 'F722'], ['AT32F435G', 'A435'], ['STM32H743', 'H743'], ['MATEKF405', 'M405'], ['ZZ', 'Q9Z9']];
const identity = (firmware, api, targetName = 'T', boardId = 'B000', motorProtocol = 'DSHOT600') => ({ variant: 'BTFL', firmware, api, targetName, boardId, motorProtocol });

// ---------- the table is exactly the eight reviewed pairs, and nothing else
{
  assert.deepEqual(APPROVED_FIRMWARE.map((e) => [e.firmware, e.api]), PAIRS);
  for (const e of APPROVED_FIRMWARE) {
    assert.equal(validateEntry(e), null);
    assert.equal(e.sourceTag, e.firmware);
    assert.ok(!('targetName' in e) && !('boardId' in e) && !('motorProtocol' in e), 'no board or protocol key');
    const row = lookupVersion(e.firmware, e.api);
    assert.notEqual(row.status, 'unsupported');
    assert.ok(row.maskBits, 'field-mask bits are recorded for every approved pair');
  }
  assert.equal(APPROVED_FIRMWARE.filter((e) => e.firmware === '2026.6.2' || e.api === '1.48').length, 1, '2026.6.2 / 1.48 is approved exactly once');
  const e2026 = APPROVED_FIRMWARE.find((e) => e.firmware === '2026.6.2');
  assert.deepEqual([e2026.variant, e2026.api, e2026.sourceTag, e2026.sourceVerifiedOn], ['BTFL', '1.48', '2026.6.2', '2026-12-03']);
  assert.deepEqual({ ...lookupVersion('2026.6.2', '1.48').maskBits }, { ...lookupVersion('2025.12.5', '1.47').maskBits }, '2026.6.2 mask bits equal 2025.12.5 (source-compared)');
  assert.ok(VERSION_TABLE.some((r) => r.firmware === '2026.6.2'));
  assert.equal(HARDWARE_EVIDENCE.length, 2);
  assert.ok(HARDWARE_EVIDENCE.every((e) => e.poweredStopValidated === true && e.externalStopValue === MOTOR.stopValue && /^[0-9a-f]{64}$/.test(e.stopValidationTraceSha256)));
  assert.ok(Object.isFrozen(APPROVED_FIRMWARE) && Object.isFrozen(HARDWARE_EVIDENCE) && APPROVED_FIRMWARE.every(Object.isFrozen));
  pass('APPROVED_FIRMWARE is exactly 4.5.0 to 4.5.5 (API 1.46), 2025.12.5 (API 1.47) and 2026.6.2 (API 1.48); no board key; hardware records are history only');
}

// ---------- every pair authorizes a real transport on arbitrary boards; the board never matters
{
  for (const [fw, api] of PAIRS) for (const [target, board] of BOARDS) {
    for (const proto of ['DSHOT150', 'DSHOT300', 'DSHOT600']) {
      const m = matchAllowlist(identity(fw, api, target, board, proto), 'web-serial');
      assert.ok(m.entry, `${fw}/${api} on ${target}/${board} ${proto}`);
      assert.equal(m.entry.firmware, fw);
    }
    assert.equal(matchAllowlist(identity(fw, api, target, board), 'mock').entry, null, 'a real entry never authorizes the mock transport');
  }
  // changing ONLY the board no longer changes the result
  const base = matchAllowlist(identity('4.5.2', '1.46', 'AT32F435G', 'A435'), 'web-serial');
  const moved = matchAllowlist(identity('4.5.2', '1.46', 'STM32H743', 'H743'), 'web-serial');
  assert.ok(base.entry && moved.entry && base.entry === moved.entry);
  pass('all eight exact pairs authorize a real transport on different targets and boards; changing only the board changes nothing; a real entry never authorizes the mock');
}

// ---------- blocked: wrong API, unknown, prerelease, older, newer, wildcard, modified, missing identity
{
  const blocked = (id, why) => assert.equal(matchAllowlist(id, 'web-serial').entry, null, why);
  for (const [fw, api] of PAIRS) for (const wrong of ['1.44', '1.45', '1.47', '1.46', '1.48', '1.49', '1.45.0', '']) {
    if (wrong === api) continue;
    blocked(identity(fw, wrong), `${fw} with API ${wrong || '(none)'}`);
  }
  for (const fw of ['4.3.2', '4.4.3', '4.4.0', '4.5.6', '4.5.10', '4.6.0', '5.0.0', '2025.12.4', '2025.12.6', '2026.6.1', '2026.6.3', '2026.6.0', '2026.7.0', '2026.12.0', '2026.1.0', '2026.6', 'master'])
    for (const api of ['1.44', '1.45', '1.46', '1.47', '1.48', '1.49']) blocked(identity(fw, api), `${fw}/${api} is not approved`);
  for (const fw of ['4.5.5-rc1', '4.5.5-RC1', '4.5.0-dev', '2025.12.5-rc1', '2025.12.5-beta', '2026.6.2-rc1', '2026.6.2-RC1', '2026.6.2-dev', '2026.6.2-beta', '2026.6.2+dirty', '2026.6.2 ', '2026.06.2', '2026.6.02', 'v2026.6.2', '2026.6.2.1', '2026.6.x', '2026.*', '>=2026.6.2', '^2026.6.2', '4.5.5+dirty', '4.5.5 ', ' 4.5.5', '4.5', '4.5.x', '4.5.*', '4.x', '>=4.5.0', '^4.5.0', '*', 'v4.5.5', '4.5.5.1', '04.5.5', '4.05.5', '4.5.5\n'])
    for (const api of ['1.46', '1.47', '1.48']) blocked(identity(fw, api), `"${fw}" is not an exact approved release`);
  blocked(identity('4.5.5', '1.46', 'T', 'B000', 'PWM'), 'PWM');
  blocked(identity('4.5.5', '1.46', 'T', 'B000', 'ONESHOT125'), 'OneShot');
  blocked(identity('4.5.5', '1.46', 'T', 'B000', 'DSHOT1200'), 'a protocol outside DShot150/300/600');
  blocked({ ...identity('4.5.5', '1.46'), variant: 'INAV' }, 'another firmware family');
  blocked({ ...identity('4.5.5', '1.46'), variant: 'bTfL' }, 'variant is case-sensitive');
  for (const f of ['variant', 'firmware', 'api', 'targetName', 'boardId', 'motorProtocol']) {
    for (const v of ['', '   ', null, undefined, 5, {}, []]) blocked({ ...identity('4.5.5', '1.46'), [f]: v }, `missing or malformed ${f}`);
    const partial = identity('4.5.5', '1.46'); delete partial[f]; blocked(partial, `absent ${f}`);
  }
  blocked(null, 'no identity'); blocked(undefined, 'no identity'); blocked({}, 'empty identity');
  assert.match(matchAllowlist(identity('4.5.6', '1.46'), 'web-serial').reason, /approved-firmware/);
  assert.match(matchAllowlist({ ...identity('4.5.5', '1.46'), boardId: '' }, 'web-serial').reason, /boardId/);
  // malformed or incomplete list entries never authorize
  for (const bad of [null, {}, 'x', { ...APPROVED_FIRMWARE[0], layoutsVerified: false }, { ...APPROVED_FIRMWARE[0], reviewedBy: '' }, { ...APPROVED_FIRMWARE[0], firmware: '4.5.x', sourceTag: '4.5.x' }])
    assert.equal(matchAllowlist(identity('4.5.0', '1.46'), 'web-serial', [bad]).entry, null);
  pass('wrong API, unknown, older, newer, 2026.6.2 with another API or a prerelease or modified string, prerelease, wildcard and modified versions, other protocols, other variants and any missing identity field stay blocked; malformed entries never authorize');
}

// ---------- the two worlds stay apart, end to end
{
  const synth = await makeHarness(); await synth.toReadiness();
  assert.equal(synth.caps().mode, 'mock'); assert.equal(synth.caps().policy.nonzeroOk, true, 'the synthetic aircraft on the mock transport');
  // the synthetic entry demands the SYNTH fixture identity; a "mock" aircraft with a real board is not authorized
  const off = await makeHarness({ fc: { target: 'AT32F435G', boardId: 'A435' } }); await off.toReadiness();
  assert.equal(off.caps().policy.nonzeroOk, false, 'a synthetic entry does not cover another board on the mock transport');
  // the synthetic fixture on a real transport: authorized by the REAL firmware list (2025.12.5 / 1.47), never by the synthetic entry
  const real = await makeHarness(); real.t.kind = 'web-serial'; await real.toReadiness(); real.c.unlock(UNLOCK_PHRASE, true);
  assert.equal(real.caps().policy.nonzeroOk, true);
  assert.equal(real.c.machine.ctx.combo.entry.synthetic, undefined, 'the matched entry is the real firmware entry');
  // a synthetic-only list never authorizes a real transport; a real-only list never authorizes the mock
  const a = await makeHarness({ allowlist: SYNTHETIC_ALLOWLIST }); a.t.kind = 'web-serial'; await a.toReadiness(); a.c.unlock(UNLOCK_PHRASE, true);
  assert.equal(a.caps().policy.nonzeroOk, false);
  const b = await makeHarness({ allowlist: APPROVED_FIRMWARE }); await b.toReadiness();
  assert.equal(b.caps().policy.nonzeroOk, false);
  for (const x of [synth, off, real, a, b]) assert.equal(nonzero(x).length, 0, 'no motor frame was needed to decide any of this');
  pass('the synthetic list is mock-only and the real list is real-only, through the controller');
}

// ---------- end to end: each pair on arbitrary boards, identity recorded, locked until unlocked, blocked firmware stays blocked
{
  for (const [fw, api] of PAIRS) for (const [target, board] of [BOARDS[0], BOARDS[2], BOARDS[4]]) {
    const h = await makeHarness({ fc: { firmware: fw, api, target, boardId: board, gitRevision: 'a1b2c3d', buildDate: 'Nov 30 2026', buildTime: '08:15:00' } });
    h.t.kind = 'web-serial';
    await h.toReadiness();
    assert.equal(h.caps().policy.nonzeroOk, false, 'locked until the session unlock');
    assert.equal(h.c.proceed().ok, false);
    h.c.unlock(UNLOCK_PHRASE, true);
    assert.equal(h.caps().policy.nonzeroOk, true, `${fw} on ${target}/${board}`);
    assert.equal(h.caps().policy.blockers.length, 0);
    const id = h.c.view().identity;
    assert.deepEqual([id.firmware, id.api, id.targetName, id.boardId], [fw, api, target, board], 'target and board are still collected');
    assert.deepEqual([id.gitRevision, id.buildDate, id.buildTime], ['a1b2c3d', 'Nov 30 2026', '08:15:00'], 'build metadata and Git revision are collected');
    assert.equal(nonzero(h).length, 0);
  }
  for (const fc of [{ firmware: '2026.6.2', api: '1.47' }, { firmware: '2026.6.2', api: '1.49' }, { firmware: '2026.6.1', api: '1.48' }, { firmware: '4.5.6', api: '1.46' }, { firmware: '4.4.3', api: '1.45' }, { firmware: '4.5.2', api: '1.47' }, { firmware: '2025.12.5', api: '1.46' }]) {
    const h = await makeHarness({ fc: { ...fc, target: 'STM32F7X2', boardId: 'F722' } }); h.t.kind = 'web-serial'; await h.toReadiness(); h.c.unlock(UNLOCK_PHRASE, true);
    assert.equal(h.caps().policy.nonzeroOk, false, `${fc.firmware}/${fc.api} stays blocked even on a board with hardware history`);
    assert.equal(h.c.proceed().ok, false);
    assert.equal(h.fc.received.length, 0);
  }
  pass('through the controller: the eight pairs authorize on other boards after the unlock with identity and build metadata recorded; other pairs stay blocked');
}

// ---------- the exported result keeps the board and the build metadata
{
  const h = await makeHarness({ fc: { firmware: '4.5.3', api: '1.46', target: 'STM32H743', boardId: 'H743', gitRevision: 'deadbee' } });
  h.t.kind = 'web-serial'; await h.toReadiness(); h.c.unlock(UNLOCK_PHRASE, true);
  const { identityForRecord, associationOf } = await import('../src/benchtest/history.js');
  const rec = identityForRecord(h.c.view().identity);
  assert.deepEqual([rec.targetName, rec.boardId, rec.firmware, rec.api, rec.gitRevision], ['STM32H743', 'H743', '4.5.3', '1.46', 'deadbee']);
  assert.ok(associationOf(h.c.view().identity).key.includes('H743'), 'history still associates results with the board');
  assert.ok(!JSON.stringify(rec).includes('uid'), 'no raw UID');
  pass('result identity records targetName, boardId, firmware, API and Git revision');
}

// ---------- no nonzero command is possible before powered-zero verification, on any approved firmware and board
{
  for (const [fw, api, target, board] of [['4.5.1', '1.46', 'STM32H743', 'H743'], ['2025.12.5', '1.47', 'AT32F435G', 'A435']]) {
    const h = await makeHarness({ fc: { firmware: fw, api, target, boardId: board } }); h.t.kind = 'web-serial';
    // the permission check is pure; calling startMotor in a powered state is itself a refused step that faults, so it is only tried while USB-only
    const tryNonzero = (when, withStart = false) => {
      for (const motor of [0, 1, 2, 3]) for (const value of [1001, 1020, 1030, 1100, 1500, 2000]) {
        assert.equal(h.m.motorCommandPermission({ kind: 'output', motor, value }).ok, false, `${when}: ${value} on motor ${motor}`);
      }
      if (withStart) assert.equal(h.c.startMotor(1000).ok, false, `${when}: start`);
    };
    await h.toReadiness(); h.c.unlock(UNLOCK_PHRASE, true); tryNonzero('readiness', true);
    assert.equal(h.c.proceed().ok, true); tryNonzero('safe-state init'); await h.adv(1500); tryNonzero('checklist');
    for (const i of (await import('../src/benchtest/constants.js')).CHECKLIST_ITEMS) h.c.setChecklistItem(i.key, true);
    h.c.confirmChecklist(1000); tryNonzero('ready to power');
    h.c.declareBatteryConnected(); tryNonzero('zero verification begins');
    await h.adv(5100); assert.equal(h.state(), STATE.POWERED_ZERO_VERIFICATION, h.faultReason() + ' / ' + h.reasons().join(';')); tryNonzero('mid zero verification');
    assert.equal(h.m.dispatch('ZERO_VERIFIED', { now: h.clock.now() }).ok, false, 'zero verification cannot be skipped by an event');
    assert.notEqual(h.state(), STATE.MOTOR_READY);
    await h.adv(3500); assert.equal(h.state(), STATE.MOTOR_READY, h.faultReason()); tryNonzero('motor ready, no run started');
    assert.equal(h.m.ctx.zeroVerified, true);
    assert.equal(nonzero(h).length, 0, 'not one nonzero frame was sent up to and including MOTOR_READY');
    assert.ok(h.fc.received.length > 0 && h.fc.received.every((v) => v.every((x) => x === 1000)), 'only external 1000');
  }
  pass('no nonzero command is permitted or sent before powered-zero verification and MOTOR_READY; the event cannot be forced; only external 1000 is sent');
}

// ---------- failure or uncertainty in a runtime interlock still blocks or faults, on an approved firmware and a new board
{
  const mk = async (over = {}) => { const h = await makeHarness({ fc: { firmware: '4.5.4', api: '1.46', target: 'STM32H743', boardId: 'H743', ...over } }); h.t.kind = 'web-serial'; return h; };
  // rotation during the zero check faults and never reaches MOTOR_READY
  let h = await mk(); await h.toReadiness(); h.c.unlock(UNLOCK_PHRASE, true); h.c.proceed(); await h.adv(1500);
  for (const i of (await import('../src/benchtest/constants.js')).CHECKLIST_ITEMS) h.c.setChecklistItem(i.key, true);
  h.c.confirmChecklist(1000); h.c.declareBatteryConnected(); await h.adv(5100); h.fc.inject.rpmFrozen = [0, 0, 5, 0]; await h.adv(200);
  assert.deepEqual([h.state(), h.faultReason()], [STATE.LOCKED_FAULT, 'rotation-during-zero-verification']);
  assert.equal(nonzero(h).length, 0);
  // unavailable DShot statistics keep nonzero testing blocked
  h = await mk({ inject: { invalidPct_centi: [10000, 10000, 10000, 10000] } });
  await h.toReadiness(); h.c.unlock(UNLOCK_PHRASE, true); h.c.proceed(); await h.adv(1500);
  for (const i of (await import('../src/benchtest/constants.js')).CHECKLIST_ITEMS) h.c.setChecklistItem(i.key, true);
  h.c.confirmChecklist(1000); h.c.declareBatteryConnected(); await h.adv(9000);
  h.c.selectMotor(0); h.c.confirmTarget(0); await h.adv(5000);
  assert.equal(h.c.startMotor(1000).ok, false, 'no usable DShot statistics: no start');
  assert.equal(nonzero(h).length, 0);
  // armed aircraft, 3D mode, three motors, no bidirectional DShot: no authorization despite the approved firmware
  for (const over of [{ threeD: true }, { motorCount: 3 }, { dshotTelemetry: false }, { protocol: 0 }]) {
    const x = await mk(over); await x.toReadiness(); x.c.unlock(UNLOCK_PHRASE, true);
    assert.equal(x.caps().policy.nonzeroOk, false, JSON.stringify(over)); assert.equal(x.c.proceed().ok, false);
  }
  const armed = await mk({ armed: true }); armed.fc.inject.armed = true; await armed.toReadiness(); armed.c.unlock(UNLOCK_PHRASE, true);
  assert.equal(armed.c.proceed().ok, false);
  // the ceiling is unchanged
  assert.equal(MOTOR.cap, 1100); assert.equal(MOTOR.stopValue, 1000);
  pass('approved firmware does not relax any interlock: rotation, missing statistics, 3D mode, motor count, bidirectional DShot, PWM and an armed aircraft all block or fault; the 1100 ceiling is unchanged');
}

console.log('ALL OK');
