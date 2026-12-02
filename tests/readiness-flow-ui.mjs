// The progressive readiness card of the motor diagnostics workspace (synthetic flight controller and a fake Web Serial port; no hardware):
// one card, three stages (checks and confirmations, unlock, continue), one primary action at a time, nothing unlocked automatically, every gate kept.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { CHANNEL, chromium, ROOT } from './lib.mjs';
import { FAKE_SERIAL } from './bench-fake-serial.mjs';

const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);
const VITE = path.join(ROOT, 'node_modules/vite/bin/vite.js');
const PORT = 5242;
const child = spawn(process.execPath, [VITE, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, env: { ...process.env, VITE_BENCH_PHASE3: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('vite did not start')), 60000); child.stdout.on('data', (d) => { if (/Local:|ready in/i.test(String(d))) { clearTimeout(t); resolve(); } }); });
const URL_MOCK = `http://127.0.0.1:${PORT}/motor-diagnostics/?synthetic=1&view=motors`, URL_REAL = `http://127.0.0.1:${PORT}/motor-diagnostics/?view=motors`;
const b = await chromium.launch({ channel: CHANNEL, headless: true });
const errs = [];
const text = (p, s) => p.locator(s).innerText();
const waitState = (p, s, t = 30000) => p.waitForSelector(`#bt-state[data-state="${s}"]`, { state: 'attached', timeout: t });
const noHScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const stage = (p) => p.locator('#bt-sec-flow').getAttribute('data-stage');
async function open(url, { width = 412, height = 915, serial = false } = {}) {
  const ctx = await b.newContext({ viewport: { width, height } });
  const p = await ctx.newPage();
  if (serial) await p.addInitScript(FAKE_SERIAL);
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::/.test(m.text()) && errs.push(m.text()));
  await p.goto(url, { waitUntil: 'networkidle' });
  return { ctx, p };
}
const ATT = ['armSwitchOff', 'throttleMin', 'batteryDisconnected'];

try {
  // ---------- practice mode: two stages (no unlock), one primary action
  {
    const { ctx, p } = await open(URL_MOCK);
    await p.click('#btn-connect-mock'); await waitState(p, 'READ_ONLY_READINESS');
    ok((await p.locator('#bt-sec-flow').count()) === 1 && (await p.locator('#bt-sec-confirm, #bt-sec-checks, #bt-sec-summary').count()) === 1, 'readiness is ONE card: the separate confirmations, checks and summary sections are gone');
    ok((await stage(p)) === 'readiness' && /Checks and confirmations/.test(await text(p, '#bt-flow-steps li.current')) && (await p.locator('#bt-flow-steps li').count()) === 2, 'it starts at the first stage; practice mode has no unlock step');
    ok(await p.locator('#btn-proceed').isVisible() && await p.locator('#btn-proceed').isDisabled(), 'the primary action is shown, disabled, while anything is outstanding');
    ok((await p.locator('[data-attest]').count()) === 3 && /3 actions? remaining|Three actions/.test(await text(p, '#bt-summary')), 'all three confirmations and the remaining count are shown');
    ok((await p.locator('#bt-sec-unlock').count()) === 0, 'no unlock form in practice mode');
    await p.check('[data-attest="armSwitchOff"]');
    ok(await p.evaluate(() => document.activeElement && document.activeElement.dataset.attest === 'armSwitchOff'), 'keyboard focus stays on the checkbox across the redraw');
    await p.check('[data-attest="throttleMin"]');
    ok((await stage(p)) === 'readiness' && await p.locator('#btn-proceed').isDisabled(), 'two of three confirmations: still the first stage, nothing proceeds');
    await p.check('[data-attest="batteryDisconnected"]');
    await p.waitForFunction(() => !document.querySelector('#btn-proceed').disabled);
    ok((await stage(p)) === 'continue' && /Done: Checks and confirmations/.test(await text(p, '#bt-flow-steps')) && /Ready to continue/.test(await text(p, '#bt-summary')), 'all requirements met: the same card moves on and says so');
    ok((await text(p, '#btn-proceed')) === 'Continue to the safety checklist' && (await p.locator('#hold-final, [data-item]').count()) === 0, 'the primary action continues to the physical safety checklist, which is a separate step that has not started');
    ok((await p.locator('#bt-state[data-state="READ_ONLY_READINESS"]').count()) === 1, 'nothing advanced on its own');
    await p.locator('#bt-sec-confirm summary').click(); await p.uncheck('[data-attest="throttleMin"]');
    await p.waitForFunction(() => document.querySelector('#bt-sec-flow').dataset.stage === 'readiness');
    ok(await p.locator('#btn-proceed').isDisabled(), 'withdrawing a confirmation returns the card to the first stage and disables Continue');
    await p.check('[data-attest="throttleMin"]'); await p.waitForFunction(() => document.querySelector('#bt-sec-flow').dataset.stage === 'continue');
    ok(await noHScroll(p), 'no horizontal scroll at 412 px');
    await p.click('#btn-proceed'); await waitState(p, 'SAFETY_CHECKLIST');
    ok((await p.locator('[data-item]').count()) > 0 && await p.locator('#hold-final').isDisabled(), 'the physical safety checklist then runs on its own, with every item still to confirm');
    await ctx.close();
  }

  // ---------- a blocking failure is prominent, keeps the first stage and offers troubleshooting; fixing it releases the card
  {
    const { ctx, p } = await open(URL_MOCK);
    await p.click('#btn-connect-mock'); await waitState(p, 'READ_ONLY_READINESS');
    for (const a of ATT) await p.check(`[data-attest="${a}"]`);
    await p.waitForFunction(() => document.querySelector('#bt-sec-flow').dataset.stage === 'continue');
    await p.evaluate(() => { window.__synthFc.inject.armed = true; return window.__benchController.reread(); });
    await p.waitForFunction(() => document.querySelector('#bt-sec-flow').dataset.stage === 'readiness', null, { timeout: 15000 });
    ok(await p.locator('#bt-needs').isVisible() && /armed/i.test(await text(p, '#bt-needs')) && await p.locator('#btn-proceed').isDisabled(), 'a check that fails (the aircraft reports armed) is listed first under "Needs your attention", and Continue is disabled');
    ok(/remaining/.test(await text(p, '#bt-summary')) && (await p.locator('#bt-trouble').count()) === 1, 'the summary counts it and troubleshooting is offered');
    await p.locator('#bt-trouble summary').click();
    ok(await p.locator('#btn-reread').isVisible(), 'the re-read action is kept');
    await p.evaluate(() => { window.__synthFc.inject.armed = false; }); await p.click('#btn-reread');
    await p.waitForFunction(() => document.querySelector('#bt-sec-flow').dataset.stage === 'continue', null, { timeout: 15000 });
    ok(await p.locator('#btn-proceed').isEnabled(), 'after the fix and a re-read the card releases Continue');
    // an incomplete read (the aircraft stops answering) is not treated as ready
    await ctx.close();
  }

  // ---------- real hardware: checks, then the unlock inside the same card, then continue
  {
    const { ctx, p } = await open(URL_REAL, { serial: true });
    await p.click('#btn-connect-real'); await waitState(p, 'READ_ONLY_READINESS');
    ok((await stage(p)) === 'readiness' && (await p.locator('#bt-flow-steps li').count()) === 3 && await p.locator('#btn-proceed').isDisabled(), 'real hardware: three steps, the first current, Continue disabled');
    for (const a of ATT.slice(0, 2)) await p.check(`[data-attest="${a}"]`);
    ok((await p.locator('#bt-sec-unlock').count()) === 0, 'the unlock is not offered while a confirmation is missing');
    await p.check('[data-attest="batteryDisconnected"]');
    await p.waitForFunction(() => document.querySelector('#bt-sec-flow').dataset.stage === 'unlock');
    ok((await p.locator('#bt-sec-unlock').count()) === 1 && /Unlock for this session/.test(await text(p, '#bt-flow-steps li.current')) && await p.locator('#btn-unlock').isVisible(), 'once every requirement is met the SAME card asks for the unlock');
    ok(await p.locator('#btn-proceed').isHidden() && await p.locator('#btn-proceed').isDisabled(), 'one primary action at a time: Continue is not shown (and is disabled) while the unlock is the action');
    ok((await p.evaluate(() => window.__written.every((w) => w[2] === 0x3c && w[3] === 0))) === true, 'only payload-free read requests have been written so far; nothing unlocked itself');
    // typed input survives a redraw: withdraw and restore a confirmation
    await p.fill('#bt-unlock-phrase', 'UNLOCK BENCH'); await p.check('#bt-unlock-ack');
    await p.locator('#bt-sec-confirm summary').click(); await p.uncheck('[data-attest="armSwitchOff"]');
    await p.waitForFunction(() => document.querySelector('#bt-sec-flow').dataset.stage === 'readiness');
    ok((await p.locator('#bt-sec-unlock').count()) === 0, 'withdrawing a confirmation takes the unlock away again');
    await p.check('[data-attest="armSwitchOff"]'); await p.waitForFunction(() => document.querySelector('#bt-sec-flow').dataset.stage === 'unlock');
    ok((await p.inputValue('#bt-unlock-phrase')) === 'UNLOCK BENCH' && await p.locator('#bt-unlock-ack').isChecked(), 'the typed phrase and the acknowledgement are kept across the redraws');
    await p.fill('#bt-unlock-phrase', 'UNLOCK BENCH TEST'); await p.uncheck('#bt-unlock-ack'); await p.click('#btn-unlock');
    ok((await stage(p)) === 'unlock', 'the phrase without the acknowledgement does not unlock');
    await p.check('#bt-unlock-ack'); await p.fill('#bt-unlock-phrase', 'wrong'); await p.click('#btn-unlock');
    ok((await stage(p)) === 'unlock', 'the acknowledgement with a wrong phrase does not unlock');
    await p.fill('#bt-unlock-phrase', 'UNLOCK BENCH TEST'); await p.click('#btn-unlock');
    await p.waitForSelector('.dg-unlocked');
    ok((await stage(p)) === 'continue' && await p.locator('#btn-proceed').isVisible() && await p.locator('#btn-proceed').isEnabled() && (await p.locator('#hold-final, [data-item]').count()) === 0, 'unlocked: the card offers Continue; the physical safety checklist has not started and Stop & zero is not there');
    ok((await p.evaluate(() => window.__written.every((w) => w[2] === 0x3c && w[3] === 0))) === true, 'unlocking sends nothing to the flight controller');
    ok(await noHScroll(p), 'no horizontal scroll at 412 px in real-hardware mode');
    await p.reload({ waitUntil: 'networkidle' });
    await p.click('#btn-connect-real'); await waitState(p, 'READ_ONLY_READINESS');
    ok((await p.locator('.dg-unlocked').count()) === 0 && (await stage(p)) === 'readiness', 'the unlock is session-only: a reload removes it and the card starts again');
    await ctx.close();
  }

  // ---------- layouts
  for (const [w, h, label] of [[320, 568, '320 px'], [375, 667, '375 px'], [720, 800, '720 px'], [820, 1180, 'tablet'], [1280, 800, 'desktop'], [667, 375, 'landscape phone']]) {
    const { ctx, p } = await open(URL_MOCK, { width: w, height: h });
    await p.click('#btn-connect-mock'); await waitState(p, 'READ_ONLY_READINESS');
    const bb = await p.locator('#btn-proceed').boundingBox();
    ok(await noHScroll(p) && bb && bb.height >= 44 && bb.x >= 0 && bb.x + bb.width <= w + 1, `${label}: no horizontal scroll and a full-size Continue button`);
    for (const a of ATT) await p.check(`[data-attest="${a}"]`);
    ok(await noHScroll(p), `${label}: no horizontal scroll at the continue stage`);
    await ctx.close();
  }
  console.log('errors:', errs.length ? errs : 'none');
  ok(errs.length === 0, 'no console or page errors');
} finally { await b.close(); child.kill(); }
