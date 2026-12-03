// Aircraft diagnostics Phase 3 (Receiver Diagnostics), browser:
//  - Hub -> Receiver navigation, ?view=receiver deep link, History & Flight Sensors preserved
//  - Stage A automatic configuration inspection (runs automatically on entry):
//    - SBUS configured without Serial RX UART + CRSF-only compiled build -> two Confirmed mismatches, suggested actions, ? help, collapsed Advanced MSP
//    - Valid CRSF + UART1 + compiled CRSF -> clean Stage A inspection
//  - Stage B guided live input test:
//    - Props-removed safety checkbox gate
//    - Transmitter & Link check (RX_FAILSAFE active -> clears -> No active RX failsafe)
//    - Incremental channel bar updates preserving DOM identity, scroll, keyboard focus, and open Advanced MSP <details>
//    - Roll matched (never auto-advances), Pitch mapping mismatch (wrong channel), Yaw Retry & Skip, Throttle matched, AUX switch movement
//    - Concise Troubleshooting Report with evidence, confidence badges, limitations, and zero unsafe claims
//  - Safety & lifecycle: armed-state interruption mid-test, background tab interruption (no auto-resume),
//    direct connect inside Receiver Diagnostics, unverified firmware fail-closed, Receiver -> Hub -> Motor Bench round trip
//  - Dark & light themes + responsive layouts at 320, 375, 720, 820, 1280 px and landscape 800x360
// Starts its own Vite dev server (flag on); synthetic FC only (?synthetic=1). No real hardware or motor output.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { CHANNEL, chromium, ROOT } from './lib.mjs';

const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) process.exitCode = 1; };
const VITE = path.join(ROOT, 'node_modules/vite/bin/vite.js');
const PORT = 5265;
const child = spawn(process.execPath, [VITE, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  cwd: ROOT, env: { ...process.env, VITE_BENCH_PHASE3: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
});
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('vite did not start')), 60000);
  child.stdout.on('data', (d) => { if (/Local:|ready in/i.test(String(d))) { clearTimeout(t); resolve(); } });
  child.stderr.on('data', (d) => { if (/EADDRINUSE/i.test(String(d))) { clearTimeout(t); reject(new Error(String(d))); } });
});
const BASE = `http://127.0.0.1:${PORT}/motor-diagnostics/`;
const b = await chromium.launch({ channel: CHANNEL, headless: true });
const errs = [];
const text = (p, s) => p.locator(s).innerText();
const noHScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const waitCoord = (p, s) => p.waitForFunction((x) => window.__diagCoordinator.view().state === x, s, { timeout: 15000 });

async function open(url, { width = 1200, height = 850, theme = 'light' } = {}) {
  const ctx = await b.newContext({ viewport: { width, height } });
  await ctx.addInitScript((th) => {
    localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ theme: th }));
  }, theme);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::/.test(m.text()) && errs.push(m.text()));
  await p.goto(url, { waitUntil: 'networkidle' });
  return { ctx, p };
}

async function connectAndConfigure(p, cfg = {}) {
  await p.waitForSelector('#hub-shell');
  await p.click('#hub-connect-mock');
  await waitCoord(p, 'read-only');
  await p.waitForFunction(() => /Betaflight/.test(document.querySelector('#hub-usb-status').textContent), null, { timeout: 8000 });
  await p.evaluate((c) => {
    const fc = window.__synthFc;
    if (c.rxProvider !== undefined) fc.rxProvider = c.rxProvider;
    if (c.rxFeatureBits !== undefined) fc.rxFeatureBits = c.rxFeatureBits;
    if (c.serialPorts !== undefined) fc.serialPorts = c.serialPorts;
    if (c.buildOptions !== undefined) fc.buildOptions = c.buildOptions;
    if (c.rxMap !== undefined) fc.rxMap = c.rxMap;
    if (c.rcChannels !== undefined) fc.rcChannels = c.rcChannels;
    if (c.armingDisableFlags !== undefined) fc.armingDisableFlags = c.armingDisableFlags;
  }, cfg);
}

try {
  // ---------- 1. Automatic Stage A inspection: SBUS without Serial RX UART & CRSF-only firmware build
  {
    const { ctx, p } = await open(BASE + '?synthetic=1');
    await connectAndConfigure(p, {
      rxProvider: 2, // SBUS
      serialPorts: [{ identifier: 20, functionMask: 1 }, { identifier: 51, functionMask: 0 }], // no Serial RX UART
      buildOptions: [4097, 16412], // CRSF + GPS only (no SBUS 4103)
      armingDisableFlags: 0x04, // RX_FAILSAFE active
      rcChannels: [1500, 1500, 1500, 885, 1000, 1000, 1000, 1000],
    });
    await p.click('#hub-open-receiver');
    await p.waitForSelector('#rx-shell', { state: 'visible' });
    await p.waitForSelector('#rx-inspect-findings');

    ok(/Completed/.test(await text(p, '#rx-inspect-status')), 'Stage A inspection runs automatically on entering Receiver Diagnostics');
    ok(await p.locator('[data-finding="no-serial-rx-uart"][data-confidence="confirmed-mismatch"]').isVisible(), 'flags missing Serial RX UART as Confirmed mismatch');
    ok(await p.locator('[data-finding="compiled-protocol-mismatch"][data-confidence="confirmed-mismatch"]').isVisible(), 'flags SBUS absent from CRSF-only build options as Confirmed mismatch');
    ok(await p.locator('[data-finding="rx-failsafe-active"][data-confidence="possible-cause"]').isVisible(), 'flags active RX_FAILSAFE as Possible cause');
    ok(await p.locator('[data-finding="live-input-unverified"][data-confidence="unknown"]').isVisible(), 'flags live input unverified as Unknown');
    ok((await p.locator('#rx-inspect-facts .rx-fact-group').evaluateAll((els) => els.map((e) => e.dataset.group))).join() === 'connection,signal,controls', 'configuration facts are grouped as Connection, Signal and Controls');
    ok((await p.locator('[data-group="connection"] .rx-fact-k').allInnerTexts()).join('|') === 'Receiver mode|Configured protocol|Serial RX UART|Compiled support' && (await p.locator('[data-group="signal"] .rx-fact-k').allInnerTexts()).join('|') === 'Link / failsafe|Channels' && (await p.locator('[data-group="controls"] .rx-fact-k').allInnerTexts()).join('|') === 'Channel map|Receiver hardware', 'each category holds exactly the specified facts');
    ok((await p.locator('#rx-inspect-findings .rx-finding-head .badge svg').count()) === await p.locator('#rx-inspect-findings .rx-finding').count() && (await p.locator('#rx-inspect-findings .rx-finding').evaluateAll((els) => els.map((e) => e.dataset.confidence))).join(',').replace(/(confirmed-mismatch,?)+/, 'C,').startsWith('C,'), 'every finding has an icon with its label, confirmed mismatches listed first');
    ok(!/fully functional|working correctly|receiver is (ok|healthy)/i.test(await text(p, '#rx-inspect-card')), 'configuration alone never labels the receiver fully functional');
    ok(await p.locator('#rx-guided-card').isHidden() && await p.locator('#rx-bars-card').isHidden(), 'progressive disclosure: Stage B guided card and live bars hidden before starting live test');

    // Contextual "?" help collapsed by default, toggles open
    ok(await p.locator('#rx-inspect-help-note').isHidden(), 'Stage A contextual ? help is collapsed by default');
    await p.click('#rx-inspect-help-toggle');
    ok(await p.locator('#rx-inspect-help-note').isVisible() && (await p.locator('#rx-inspect-help-toggle').getAttribute('aria-expanded')) === 'true', 'Stage A contextual ? help expands inline');

    // Advanced MSP details collapsed by default, shows decoded fields when opened
    ok(!(await p.locator('#rx-adv-details').evaluate((d) => d.open)), 'Advanced MSP details are collapsed by default');
    await p.click('#rx-adv-details summary');
    ok(await p.locator('#rx-adv-details').evaluate((d) => d.open), 'Advanced MSP details open on demand');
    ok(/4097/.test(await text(p, '#rx-adv-buildInfo')) && /AETR1234/.test(await text(p, '#rx-adv-rxMap')), 'Advanced MSP details display build options and RX map');
    ok(!/safe to fly|safe to arm|airworth|certified|receiver is bound/i.test(await p.evaluate(() => document.body.innerText)), 'no unsupported safety or binding claims');
    await ctx.close();
  }

  // ---------- 2. Full Stage B guided live input flow: safety gate, failsafe clearing, incremental bars, stick match, wrong channel, Retry, Skip, AUX, Report
  {
    const { ctx, p } = await open(BASE + '?synthetic=1');
    await connectAndConfigure(p, {
      rxProvider: 9, // CRSF
      serialPorts: [{ identifier: 20, functionMask: 1 }, { identifier: 51, functionMask: 64 }], // UART1 Serial RX
      buildOptions: [4097, 4103, 16412], // CRSF + SBUS + GPS
      armingDisableFlags: 0x04, // starts in RX_FAILSAFE
      rcChannels: [1500, 1500, 1500, 885, 1000, 1500, 1000, 1000],
    });
    await p.click('#hub-open-receiver');
    await p.waitForSelector('#rx-btn-start-live');

    ok((await p.locator('[data-confidence="confirmed-mismatch"]').count()) === 0, 'valid CRSF + UART1 + compiled CRSF has zero confirmed mismatches');
    await p.click('#rx-btn-start-live');
    await p.waitForSelector('#rx-props-confirm');

    // Step 1: Safety confirmation required
    ok(await p.locator('#rx-btn-confirm').isDisabled(), 'Safety step disables Continue until propellers-removed confirmation is checked');
    await p.check('#rx-props-confirm');
    ok(await p.locator('#rx-btn-confirm').isEnabled(), 'Checking safety confirmation enables Continue');
    await p.click('#rx-btn-confirm');

    // Step 2: Transmitter & link check (failsafe active -> clears)
    await p.waitForSelector('#rx-bars-card', { state: 'visible' });
    await p.waitForFunction(() => /RX_FAILSAFE active/.test(document.querySelector('#rx-failsafe-badge').textContent), null, { timeout: 8000 });
    ok(/Live/.test(await text(p, '#rx-fresh-badge')) && /RX_FAILSAFE active/.test(await text(p, '#rx-failsafe-badge')), 'live bars show Live freshness and RX_FAILSAFE active');
    ok((await p.locator('#rx-bars-list li').count()) === 8, 'renders responsive bars for Roll, Pitch, Yaw, Throttle and 4 AUX channels');

    // Incremental DOM update check: focus, open Advanced <details>, and row DOM node identity survive live polling!
    await p.click('#rx-adv-details summary');
    await p.locator('#rx-btn-confirm').focus();
    await p.evaluate(() => {
      window.__savedGuided = document.querySelector('#rx-guided-card');
      window.__savedCh0 = document.querySelector('#rx-ch-0');
      window.__synthFc.armingDisableFlags = 0; // failsafe clears
      window.__synthFc.rcChannels = [1500, 1500, 1500, 1000, 1000, 1500, 1000, 1000];
    });
    await p.waitForFunction(() => /No active RX failsafe/.test(document.querySelector('#rx-failsafe-badge').textContent), null, { timeout: 8000 });
    const preserved = await p.evaluate(() => ({
      sameCard: window.__savedGuided === document.querySelector('#rx-guided-card'),
      sameRow: window.__savedCh0 === document.querySelector('#rx-ch-0'),
      advOpen: document.querySelector('#rx-adv-details').open,
      focusId: document.activeElement ? document.activeElement.id : '',
    }));
    ok(preserved.sameCard && preserved.sameRow && preserved.advOpen && preserved.focusId === 'rx-btn-confirm', 'live MSP_RC polling updates incrementally without rebuilding DOM, closing Advanced details or losing focus');

    // Advance explicitly to Roll
    await p.click('#rx-btn-confirm');
    await p.waitForFunction(() => /Roll stick check/.test(document.querySelector('#rx-guided-card').textContent));
    {
      const tx = p.locator('#rx-tx-cue');
      ok(await tx.count() === 1 && await tx.getAttribute('data-motion') === 'horizontal' && await tx.getAttribute('data-stick') === 'unknown' && await p.locator('#rx-tx-cue svg[aria-hidden="true"]').count() === 1, 'transmitter graphic: with no stick mode known it shows the horizontal movement and names no stick');
      ok(/the stick that controls Roll/.test(await text(p, '#rx-tx-cue')) && !/left stick|right stick/.test(await text(p, '#rx-tx-cue .rx-tx-line')), 'neutral axis wording, never a guessed stick');
      ok(await p.locator('#rx-tx-cue .rx-tx-on').count() === 0 && await p.locator('#rx-bars-card').isVisible(), 'no stick is highlighted without a stated mode, and the live channel bars stay below the graphic');
      await p.selectOption('#rx-stick-mode', '2');
      ok(await p.locator('#rx-tx-cue').getAttribute('data-stick') === 'right' && /the right stick/.test(await text(p, '#rx-tx-cue .rx-tx-line')) && await p.locator('#rx-tx-cue .rx-tx-on').count() === 1, 'a stated Mode 2 highlights the right stick for Roll');
      ok(await p.evaluate(() => document.activeElement && document.activeElement.id) === 'rx-stick-mode' && (await p.locator('#rx-ch-0').count()) === 1, 'the stick-mode choice is keyboard usable, keeps focus, and does not change the live bars');
    }
    // Move Roll (channel 0) -> matched, NEVER auto-advances!
    await p.waitForTimeout(120);
    await p.evaluate(() => { window.__synthFc.rcChannels = [1880, 1500, 1500, 1000, 1000, 1500, 1000, 1000]; });
    await p.waitForFunction(() => document.querySelector('#rx-step-obs').dataset.outcome === 'matched', null, { timeout: 8000 });
    await p.waitForTimeout(150);
    ok(/Roll stick check/.test(await text(p, '#rx-guided-card')), 'Roll matched does NOT auto-advance without explicit confirmation');
    await p.evaluate(() => { window.__synthFc.rcChannels = [1500, 1500, 1500, 1000, 1000, 1500, 1000, 1000]; });
    await p.click('#rx-btn-confirm');

    // Pitch: move Yaw (channel 2) instead -> wrong-channel mismatch!
    await p.waitForFunction(() => /Pitch stick check/.test(document.querySelector('#rx-guided-card').textContent));
    await p.waitForTimeout(120);
    await p.evaluate(() => { window.__synthFc.rcChannels = [1500, 1500, 1890, 1000, 1000, 1500, 1000, 1000]; });
    await p.waitForFunction(() => document.querySelector('#rx-step-obs').dataset.outcome === 'wrong-channel', null, { timeout: 8000 });
    ok(/Expected Pitch.*Yaw/.test(await text(p, '#rx-step-obs-text')), 'Pitch step detects wrong-channel response on Yaw');
    await p.evaluate(() => { window.__synthFc.rcChannels = [1500, 1500, 1500, 1000, 1000, 1500, 1000, 1000]; });
    await p.click('#rx-btn-confirm');

    // Yaw: test Retry then Skip
    await p.waitForFunction(() => /Yaw stick check/.test(document.querySelector('#rx-guided-card').textContent));
    await p.click('#rx-btn-retry');
    await p.click('#rx-btn-skip');

    // Throttle: deliberate move on channel 3 -> matched
    await p.waitForFunction(() => /Throttle stick check/.test(document.querySelector('#rx-guided-card').textContent));
    await p.waitForTimeout(120);
    await p.evaluate(() => { window.__synthFc.rcChannels = [1500, 1500, 1500, 1750, 1000, 1500, 1000, 1000]; });
    await p.waitForFunction(() => document.querySelector('#rx-step-obs').dataset.outcome === 'matched', null, { timeout: 8000 });
    await p.evaluate(() => { window.__synthFc.rcChannels = [1500, 1500, 1500, 1000, 1000, 1500, 1000, 1000]; });
    await p.click('#rx-btn-confirm');

    // AUX switches: toggle AUX 1 (index 4)
    await p.waitForFunction(() => /AUX switches/.test(document.querySelector('#rx-guided-card').textContent));
    await p.waitForTimeout(120);
    await p.evaluate(() => { window.__synthFc.rcChannels = [1500, 1500, 1500, 1000, 2000, 1500, 1000, 1000]; });
    await p.waitForFunction(() => document.querySelector('#rx-step-obs').dataset.outcome === 'observed', null, { timeout: 8000 });
    ok(/AUX 1/.test(await text(p, '#rx-step-obs-text')), 'AUX switch step detects AUX 1 toggle');
    await p.click('#rx-btn-confirm');

    // Final Troubleshooting Report
    await p.waitForSelector('#rx-report-axes');
    ok(await p.locator('#rx-bars-card').isHidden(), 'live polling and bars stop on final Troubleshooting Report');
    ok(await p.locator('[data-finding="channel-mapping-mismatch"][data-confidence="confirmed-mismatch"]').isVisible(), 'report surfaces channel mapping mismatch as Confirmed mismatch');
    ok(await p.locator('#rx-report-axes [data-axis="roll"][data-outcome="matched"]').isVisible(), 'report records Roll matched');
    ok(await p.locator('#rx-report-axes [data-axis="pitch"][data-outcome="wrong-channel"]').isVisible(), 'report records Pitch wrong-channel');
    ok(await p.locator('#rx-report-axes [data-axis="yaw"][data-outcome="skipped"]').isVisible(), 'report records Yaw skipped');
    ok(await p.locator('#rx-report-axes [data-axis="throttle"][data-outcome="matched"]').isVisible(), 'report records Throttle matched');
    ok(await p.locator('#rx-report-axes [data-axis="aux"][data-outcome="observed"]').isVisible(), 'report records AUX observed');
    ok(!(await p.evaluate(() => window.__receiverUi._state().polling)), 'poller is stopped on report screen');
    await ctx.close();
  }

  // ---------- 3. Armed-state interruption, background-tab interruption, and Receiver -> Hub -> Motor Bench round trip
  {
    const { ctx, p } = await open(BASE + '?synthetic=1');
    await connectAndConfigure(p, { buildOptions: [4097], armingDisableFlags: 0 });
    await p.click('#hub-open-receiver');
    await p.waitForSelector('#rx-btn-start-live');
    await p.click('#rx-btn-start-live');
    await p.check('#rx-props-confirm');
    await p.click('#rx-btn-confirm');
    await p.waitForSelector('#rx-bars-card', { state: 'visible' });

    // Arm the FC -> live polling MUST interrupt immediately!
    await p.evaluate(() => { window.__synthFc.inject.armed = true; });
    await p.waitForFunction(() => /Interrupted/.test(document.querySelector('#rx-guided-status').textContent), null, { timeout: 8000 });
    ok(/armed/i.test(await text(p, '#rx-banner')) && !(await p.evaluate(() => window.__receiverUi._state().polling)), 'armed state immediately interrupts Receiver live polling');
    await p.evaluate(() => { window.__synthFc.inject.armed = false; });

    // Resume, then simulate browser backgrounding (visibilitychange -> hidden)
    await p.click('#rx-btn-retry');
    await p.waitForFunction(() => window.__receiverUi._state().polling === true, null, { timeout: 8000 });
    await p.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await p.waitForFunction(() => window.__receiverUi._state().polling === false, null, { timeout: 5000 });
    ok(/Interrupted/.test(await text(p, '#rx-guided-status')), 'background tab stops Receiver live polling without silent auto-resume');

    // Return to Hub -> Motor Bench handoff -> Disconnect -> Hub -> Reconnect -> Receiver
    await p.click('#hub-return');
    await p.waitForSelector('#hub-shell', { state: 'visible' });
    await p.click('#hub-open-motors');
    await p.waitForSelector('#bt-state[data-state="READ_ONLY_READINESS"]', { state: 'attached', timeout: 20000 });
    await p.click('#btn-disconnect');
    await p.waitForSelector('#bt-state[data-state="DISCONNECTED"]', { state: 'attached' });
    await p.waitForFunction(() => !document.querySelector('#hub-return').disabled);
    await p.click('#hub-return');
    await p.waitForSelector('#hub-shell', { state: 'visible' });
    await p.click('#hub-reconnect');
    await waitCoord(p, 'read-only');
    await p.click('#hub-open-receiver');
    await p.waitForSelector('#rx-btn-start-live', { timeout: 10000 });
    ok(/Completed/.test(await text(p, '#rx-inspect-status')), 'Receiver -> Hub -> Motor Bench -> Disconnect -> Reconnect -> Receiver round trip works cleanly');
    await ctx.close();
  }

  // ---------- 4. Direct connect inside Receiver (?view=receiver) & unverified firmware fail-closed
  {
    const { ctx, p } = await open(BASE + '?synthetic=1&view=receiver');
    await p.waitForSelector('#rx-connect-mock');
    await p.click('#rx-connect-mock');
    await waitCoord(p, 'read-only');
    await p.waitForSelector('#rx-btn-start-live', { timeout: 10000 });
    ok(/Completed/.test(await text(p, '#rx-inspect-status')), 'direct connect inside ?view=receiver auto-runs inspection after identification completes');

    // Simulate unverified firmware (4.4.3 / 1.45) on reconnect
    await p.evaluate(() => { window.__synthFc.firmware = '4.4.3'; window.__synthFc.api = '1.45'; });
    await p.evaluate(() => window.__diagCoordinator.disconnect());
    await waitCoord(p, 'disconnected');
    await p.click('#rx-reconnect');
    await waitCoord(p, 'read-only');
    await p.waitForFunction(() => /Unverified firmware/.test(document.querySelector('#rx-compat-line').textContent), null, { timeout: 8000 });
    ok((await p.locator('#rx-btn-start-live').count()) === 0 && /Unavailable/.test(await text(p, '#rx-inspect-status')), 'unverified firmware 4.4.3/1.45 fails closed in Receiver Diagnostics');
    await ctx.close();
  }

  // ---------- 5. Dark & light theme + responsive layouts (320, 375, 720, 820, 1280, landscape 800x360)
  for (const [w, h, theme] of [
    [320, 640, 'light'],
    [375, 700, 'dark'],
    [720, 900, 'light'],
    [820, 1100, 'dark'],
    [1280, 800, 'light'],
    [800, 360, 'dark'],
  ]) {
    const { ctx, p } = await open(BASE + '?synthetic=1&view=receiver', { width: w, height: h, theme });
    await p.waitForSelector('#rx-connect-mock');
    await p.click('#rx-connect-mock');
    await p.waitForSelector('#rx-btn-start-live', { timeout: 10000 });
    const themeAttr = await p.evaluate(() => document.documentElement.dataset.theme);
    const btnBox = await p.locator('#rx-btn-start-live').boundingBox();
    const okInspect = await noHScroll(p) && btnBox.height >= 44 && themeAttr === theme;
    await p.click('#rx-btn-start-live');
    await p.check('#rx-props-confirm');
    await p.click('#rx-btn-confirm');
    await p.waitForSelector('#rx-bars-list li', { timeout: 8000 });
    const okLive = await noHScroll(p);
    ok(okInspect && okLive, `${w}x${h} (${theme}): no horizontal scroll on Stage A or live bars, >= 44 px primary CTA`);
    await ctx.close();
  }

  ok(errs.length === 0, 'no page or console errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
} finally {
  await b.close();
  child.kill();
}
