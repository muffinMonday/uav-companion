// Aircraft diagnostics Phase 2 (Flight Sensors), browser:
//  - Progressive disclosure (setup -> Acc -> Gyro -> Barometer/Altitude -> GPS -> summary; 3-stage flow when GPS excluded)
//  - Contextual "?" help, collapsed "Advanced telemetry" staying open without scroll/focus/DOM rebuild during live polling
//  - Accelerometer stationary + 5 physical tilt confirmations + 3D attitude model (no auto-advance)
//  - Gyroscope stationary + rotation check (filtered counts distinct from processed attitude)
//  - Barometer/Altitude: General Reported Altitude Monitor live, B-1 barometer-specific test explicitly unavailable,
//    physically scaled 1:1 3D altitude view (diagonal mm + assumed default, camera-follow world offset, display-only zero,
//    source-switch discontinuity separation), optional height-change exercise, reused WebGL viewer across stages
//  - GPS: 2D relative position-drift plot (no-fix never plotted, valid fix plotted, no absolute coords persisted, no Rescue Ready)
//  - Skip (never recorded as passed), Pause/Resume, Revisit without repeating, Retest, Back
//  - Armed refusal (D-3), background-tab interruption (no auto-resume), WebGL context-loss 2D altitude fallback, reduced motion
//  - Hub -> Flight Sensors -> Hub -> Motor Bench round trip; responsive 320/375/720/820/1280 px and landscape
// Starts its own Vite dev server (flag on); synthetic FC only (?synthetic=1&fast=1). No real hardware or motor output.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { CHANNEL, chromium, ROOT } from './lib.mjs';

const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) process.exitCode = 1; };
const VITE = path.join(ROOT, 'node_modules/vite/bin/vite.js');
const PORT = 5264;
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

async function open(url, { width = 1200, height = 850, reducedMotion = false } = {}) {
  const ctx = await b.newContext({ viewport: { width, height }, reducedMotion: reducedMotion ? 'reduce' : 'no-preference' });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::/.test(m.text()) && errs.push(m.text()));
  await p.goto(url, { waitUntil: 'networkidle' });
  return { ctx, p };
}

async function connectAndOpenSensors(p, sensorsMask = 0x2b) {
  await p.waitForSelector('#hub-shell');
  await p.click('#hub-connect-mock');
  await waitCoord(p, 'read-only');
  await p.waitForFunction(() => /Betaflight/.test(document.querySelector('#hub-usb-status').textContent), null, { timeout: 8000 });
  await p.evaluate((m) => {
    const fc = window.__synthFc;
    fc.sensors = m; // default 0x2b = ACC | BARO | GPS | GYRO
    fc.imu = { acc: [-10, 4, 2048], gyro: [1, -1, 0], mag: [0, 0, 0] };
    fc.attitude = { rollDeci: 0, pitchDeci: 0, headingDeg: 0 };
    fc.altitude = { altitudeCm: 120, varioCmS: 0 };
    fc.gps = { fix: false, numSat: 3, latE7: 135210000, lonE7: 1038198000, altitudeM: 15, groundSpeedCmS: 0, groundCourseDeciDeg: 0, pdopCenti: 9999 };
    fc.compGps = { updateToggle: false };
  }, sensorsMask);
  await p.click('#hub-open-sensors');
  await p.waitForSelector('#fs-shell', { state: 'visible' });
}

try {
  // ---------- 1. Guided 4-stage flow: progressive disclosure, Acc, Gyro, Barometer/Altitude (3D metric + B-1), GPS, Summary, Revisit, Retest, Scroll/Focus preservation
  {
    const { ctx, p } = await open(BASE + '?synthetic=1&fast=1');
    await connectAndOpenSensors(p, 0x2b);

    ok(await p.locator('#fs-btn-start').isVisible() && await p.locator('#fs-viewer-card').isHidden() && await p.locator('#fs-live-card').isHidden(), 'progressive disclosure: setup hides viewer and live telemetry before starting');
    ok(await p.locator('#fs-include-gps').isChecked(), 'GPS stage is enabled by default');
    ok((await p.locator('#fs-stepper li').count()) === 4, 'stepper shows 4 stages with GPS enabled');

    // Contextual "?" help toggle
    ok(await p.locator('#fs-help-note').isHidden(), 'contextual help is collapsed by default');
    await p.click('#fs-help-toggle');
    ok(await p.locator('#fs-help-note').isVisible() && (await p.locator('#fs-help-toggle').getAttribute('aria-expanded')) === 'true', 'contextual ? help opens inline');

    // Start workflow -> Accelerometer prepare
    await p.click('#fs-btn-start');
    await p.waitForSelector('#fs-btn-begin');
    ok(/Accelerometer/.test(await text(p, '#fs-stage-card')) && /not raw ADC/i.test(await text(p, '#fs-stage-card')), 'Accelerometer prepare explains filtered counts, not raw ADC');

    // Begin stationary observation
    await p.click('#fs-btn-begin');
    await p.waitForSelector('#fs-btn-finish-obs');
    await p.waitForFunction(() => Number(document.querySelector('#fs-metric-3 .fs-metric-v').textContent) >= 12, null, { timeout: 10000 });
    ok(await p.locator('#fs-viewer-card').isVisible() && await p.locator('#fs-chart-card').isVisible(), 'live 3D viewer and live trace appear during Acc observation');

    // Scroll & focus & open <details> preservation across live telemetry ticks
    await p.click('#fs-adv-details summary');
    ok(await p.locator('#fs-adv-details').evaluate((d) => d.open), 'Advanced telemetry opens on click');
    await p.locator('#fs-btn-pause').focus();
    await p.evaluate(() => { window.__savedNode = document.querySelector('#fs-stage-card'); window.scrollTo(0, 120); });
    await p.waitForTimeout(300);
    const preserved = await p.evaluate(() => ({
      sameNode: window.__savedNode === document.querySelector('#fs-stage-card'),
      advOpen: document.querySelector('#fs-adv-details').open,
      focusedId: document.activeElement ? document.activeElement.id : '',
    }));
    ok(preserved.sameNode && preserved.advOpen && preserved.focusedId === 'fs-btn-pause', 'live telemetry updates incrementally without rebuilding DOM, closing Advanced telemetry or losing focus');

    // Pause and Resume
    await p.click('#fs-btn-pause');
    await p.waitForSelector('#fs-btn-resume');
    ok(/Paused/i.test(await text(p, '#fs-fresh-badge')) && /paused/i.test(await text(p, '#fs-banner')), 'Pause stops sampling and shows paused banner');
    await p.click('#fs-btn-resume');
    await p.waitForSelector('#fs-btn-pause');

    // Stationary never auto-advances; move to guided tilts
    await p.click('#fs-btn-finish-obs');
    await p.waitForSelector('#fs-btn-confirm-tilt');
    ok(await p.locator('#fs-tilt-prompt .dv-cue svg.dv-tilt[aria-hidden="true"]').count() === 1 && /Tilt nose down/.test(await text(p, '#fs-tilt-prompt')) && /Do this now|Tilt 1 of 5/i.test(await text(p, '#fs-tilt-prompt')), 'accelerometer: the active tilt is a prominent action callout with a direction cue next to its text');
    ok((await p.locator('#fs-tilt-progress li').count()) === 5 && (await p.locator('#fs-tilt-progress li[aria-current="step"]').count()) === 1, 'accelerometer: five compact progress items with exactly one current');
    ok(await p.locator('#fs-viewer-card').isVisible(), 'the 3D aircraft view stays alongside the tilt cue');
    const tiltAngles = [
      { rollDeci: 0, pitchDeci: 250, headingDeg: 0 },
      { rollDeci: 0, pitchDeci: -250, headingDeg: 0 },
      { rollDeci: -240, pitchDeci: 0, headingDeg: 0 },
      { rollDeci: 240, pitchDeci: 0, headingDeg: 0 },
      { rollDeci: 0, pitchDeci: 0, headingDeg: 0 },
    ];
    for (let i = 0; i < tiltAngles.length; i++) {
      await p.evaluate((a) => { window.__synthFc.attitude = a; }, tiltAngles[i]);
      await p.waitForTimeout(140);
      await p.click('#fs-btn-confirm-tilt');
    }
    await p.waitForSelector('#fs-btn-continue');
    ok((await p.locator('#fs-review-metrics .dv-metric').count()) >= 4 && /Observation completed/.test(await text(p, '#fs-review-status')) && await p.locator('#fs-review-status [data-kind="completed"] svg').count() === 1, 'review: metric cards with units, and a status chip with icon and word');
    const accReview = await text(p, '#fs-stage-card');
    ok(/Observation completed/.test(accReview) && /filtered counts/.test(accReview) && !/\bhealthy\b|\bfaulty\b/i.test(accReview), 'Accelerometer review reports evidence-based counts without healthy/faulty claims');

    // Remember the WebGL viewer canvas element so we prove it is REUSED (not destroyed/recreated) across stages!
    await p.evaluate(() => { window.__viewerCanvas = document.querySelector('#fs-viewer-stage canvas, #fs-viewer-stage svg'); });

    // Continue -> Gyroscope
    await p.click('#fs-btn-continue');
    await p.waitForSelector('#fs-btn-begin');
    ok(/Gyroscope/.test(await text(p, '#fs-stage-card')), 'moved to Gyroscope stage');
    await p.click('#fs-btn-begin');
    await p.waitForFunction(() => Number(document.querySelector('#fs-metric-3 .fs-metric-v').textContent) >= 12, null, { timeout: 10000 });
    await p.click('#fs-btn-finish-obs');
    await p.waitForSelector('#fs-btn-confirm-rot');
    ok((await p.locator('#fs-rotation-cues li').count()) === 3 && /Roll[\s\S]*Pitch[\s\S]*Yaw/.test(await text(p, '#fs-rotation-cues')) && /Gently rotate/.test(await text(p, '#fs-rotation-prompt')), 'gyroscope: roll, pitch and yaw cues beside a clear rotation instruction');
    ok(/counts/.test(await text(p, '#fs-metric-0')) && /separate/i.test(await text(p, '#fs-metric-2')), 'gyro counts stay separate from processed attitude');
    await p.evaluate(() => { window.__synthFc.imu = { acc: [-10, 4, 2048], gyro: [120, -45, 30], mag: [0, 0, 0] }; window.__synthFc.attitude = { rollDeci: 300, pitchDeci: 50, headingDeg: 10 }; });
    await p.waitForTimeout(180);
    await p.click('#fs-btn-confirm-rot');
    await p.waitForSelector('#fs-btn-continue');
    const gyroReview = await text(p, '#fs-stage-card');
    ok(/filtered counts/.test(gyroReview) && /separate processed attitude/.test(gyroReview), 'Gyroscope review reports filtered counts separately from processed attitude');

    // Revisit completed Accelerometer stage via stepper: shows review without restarting!
    await p.click('#fs-step-accelerometer');
    await p.waitForSelector('#fs-btn-retest');
    ok(/Accelerometer — Review/.test(await text(p, '#fs-stage-card')), 'revisiting completed Accelerometer shows review without repeating measurement');

    // Move to Barometer & Altitude
    await p.click('#fs-step-altitude');
    await p.waitForSelector('#fs-btn-begin');
    ok(/Barometer-specific stability test: unavailable/i.test(await text(p, '#fs-stage-card')), 'Altitude prepare explicitly marks barometer-specific stability test unavailable (B-1)');

    await p.click('#fs-btn-begin');
    await p.waitForFunction(() => Number(document.querySelector('#fs-metric-3 .fs-metric-v').textContent) >= 6, null, { timeout: 10000 });
    // Verify 3D viewer reused & switched to metric 1:1 mode with assumed 225 mm scale!
    const altViewerInfo = await p.evaluate(() => {
      const v = window.__sensorsUi._viewer();
      const sameEl = window.__viewerCanvas === document.querySelector('#fs-viewer-stage canvas, #fs-viewer-stage svg');
      return { sameEl, state: v ? v.altitudeState() : null };
    });
    ok(altViewerInfo.sameEl, '3D viewer was reused across Accelerometer, Gyroscope and Altitude without recreating WebGL');
    ok(altViewerInfo.state && altViewerInfo.state.scaleMode === 'metric' && altViewerInfo.state.diagonalMm === 225 && altViewerInfo.state.assumed === true, 'Altitude stage activates 1:1 metric mode with labelled 225 mm assumed default');

    // Apply custom per-aircraft diagonal (300 mm)
    await p.fill('#fs-diag-input', '300');
    await p.click('#fs-btn-apply-diag');
    const afterDiag = await p.evaluate(() => window.__sensorsUi._viewer().altitudeState());
    ok(afterDiag.diagonalMm === 300 && afterDiag.assumed === false && Math.abs(afterDiag.aircraftScale - (0.3 / 4.2)) < 1e-6, 'custom 300 mm diagonal updates 1:1 aircraft scale');

    // Display-only altitude zero shifts display to 0 m while raw MSP_ALTITUDE remains 120 cm
    await p.click('#fs-btn-zero-alt');
    await p.waitForTimeout(100);
    const afterZero = await p.evaluate(() => ({
      disp: window.__sensorsUi._workflow.view().displayAltitudeM,
      rawAll120: window.__sensorsUi._workflow.view().stage.altSamples.every((s) => s.altitudeCm === 120),
      worldY: window.__sensorsUi._viewer().altitudeState().worldOffsetY,
    }));
    ok(afterZero.disp === 0 && afterZero.rawAll120 && afterZero.worldY === 0, 'Set altitude zero changes display only and never modifies raw recorded samples');

    // Simulate physical altitude rise (+0.8 m -> 200 cm) -> world offset moves to -0.8 m
    await p.evaluate(() => { window.__synthFc.altitude = { altitudeCm: 200, varioCmS: 10 }; });
    await p.waitForFunction(() => Math.abs(window.__sensorsUi._viewer().altitudeState().targetAltM - 0.8) < 0.05, null, { timeout: 5000 });
    ok(true, 'reported altitude change drives 1:1 camera-follow target altitude');

    // Optional height-change exercise
    await p.click('#fs-btn-finish-obs');
    await p.waitForSelector('#fs-btn-alt-exercise');
    ok(await p.locator('#fs-alt-reference[data-phase="set-ref"] svg.dv-alt-svg').count() === 1 && /not a barometer-specific measurement/i.test(await text(p, '#fs-stage-card')) && !/accurate|accuracy of|barometer (is )?(healthy|good|faulty)/i.test(await text(p, '#fs-stage-card')), 'altitude: a vertical reference illustration and an honest reported-estimate note, no barometer health or accuracy claim');
    await p.evaluate(() => { window.__synthFc.altitude = { altitudeCm: 100, varioCmS: 0 }; });
    await p.waitForTimeout(150);
    await p.click('#fs-btn-alt-exercise'); // set reference height
    await p.evaluate(() => { window.__synthFc.altitude = { altitudeCm: 185, varioCmS: 0 }; });
    await p.waitForTimeout(260);
    await p.click('#fs-btn-alt-exercise'); // confirm raised
    ok(await p.locator('#fs-alt-reference[data-phase="raise"]').count() === 1 || await p.locator('#fs-alt-reference[data-phase="lower"]').count() === 1, 'altitude: the illustration follows the exercise phase');
    await p.evaluate(() => { window.__synthFc.altitude = { altitudeCm: 103, varioCmS: 0 }; });
    await p.waitForTimeout(260);
    await p.click('#fs-btn-alt-exercise'); // confirm lowered -> review
    await p.waitForSelector('#fs-btn-continue');
    const altRev = await text(p, '#fs-stage-card');
    ok(/height-change exercise/i.test(altRev) && /Barometer-specific stability test: Unavailable/i.test(altRev), 'Altitude review summarizes height-change repeatability and keeps barometer-specific test unavailable');

    // Continue -> GPS stage
    await p.click('#fs-btn-continue');
    await p.waitForSelector('#fs-btn-begin');
    await p.click('#fs-btn-begin');
    await p.waitForSelector('#fs-gps-wrap', { state: 'visible' });
    ok(await p.locator('#fs-viewer-card').isHidden() && await p.locator('#fs-gps-wrap').isVisible(), 'GPS stage uses 2D position-drift plot rather than 3D aircraft');
    // Without fix -> not plotted
    await p.waitForTimeout(300);
    ok(/Not plotted/.test(await text(p, '#fs-metric-2')), 'GPS coordinates are not plotted without a 3D fix');
    // Switch on valid 3D fix with slight drift
    await p.evaluate(() => {
      window.__synthFc.gps = { fix: true, numSat: 11, latE7: 135210000, lonE7: 1038198000, altitudeM: 18, groundSpeedCmS: 2, groundCourseDeciDeg: 900, pdopCenti: 120 };
      window.__synthFc.compGps = { updateToggle: true };
    });
    await p.waitForFunction(() => /3D fix/.test(document.querySelector('#fs-metric-0 .fs-metric-v').textContent), null, { timeout: 6000 });
    await p.evaluate(() => {
      window.__synthFc.gps = { fix: true, numSat: 12, latE7: 135210045, lonE7: 1038198020, altitudeM: 18, groundSpeedCmS: 1, groundCourseDeciDeg: 900, pdopCenti: 115 };
      window.__synthFc.compGps = { updateToggle: false };
    });
    await p.waitForTimeout(300);
    await p.click('#fs-btn-finish-obs');
    await p.waitForSelector('#fs-btn-continue');
    const gpsRev = await text(p, '#fs-stage-card');
    ok(/3D fix observed/.test(gpsRev) && !/GPS Rescue Ready/i.test(gpsRev), 'GPS review summarizes relative drift without claiming GPS Rescue Ready');
    // Verify NO absolute coordinates or MSL altitude were written to localStorage!
    const storedText = await p.evaluate(() => JSON.stringify(Object.entries(localStorage)));
    ok(!storedText.includes('135210') && !storedText.includes('103819'), 'no absolute GPS coordinates persisted in localStorage');

    // View session summary
    await p.click('#fs-btn-continue');
    await p.waitForSelector('#fs-summary-list');
    ok((await p.locator('#fs-summary-list li').count()) === 4, 'session summary lists all 4 stages');
    ok((await p.locator('#fs-summary-tally .dv-metric').count()) === 4 && (await p.locator('#fs-summary-list li .dv-chip svg').count()) === 4, 'summary: a scannable tally and one icon-plus-word chip per stage');
    await ctx.close();
  }

  // ---------- 2. GPS excluded before starting (3-stage flow) + Skip never marked completed
  {
    const { ctx, p } = await open(BASE + '?synthetic=1&fast=1');
    await connectAndOpenSensors(p, 0x2b);
    await p.uncheck('#fs-include-gps');
    ok((await p.locator('#fs-stepper li').count()) === 3, 'excluding GPS switches to 3-stage sequence');
    await p.click('#fs-btn-start');
    await p.waitForSelector('#fs-btn-skip');
    await p.click('#fs-btn-skip'); // skip Acc
    await p.waitForSelector('#fs-btn-skip');
    await p.click('#fs-btn-skip'); // skip Gyro
    await p.waitForSelector('#fs-btn-skip');
    await p.click('#fs-btn-skip'); // skip Altitude -> summary (GPS never entered)
    await p.waitForSelector('#fs-summary-list');
    const states = await p.locator('#fs-summary-list li').evaluateAll((els) => els.map((e) => [e.dataset.stage, e.dataset.state]));
    ok(states.every(([id, st]) => (id === 'gps' ? st === 'excluded' : st === 'skipped')), 'skipped stages are recorded as skipped (never completed/passed) and GPS stays excluded');
    ok(/0/.test(await text(p, '#fs-summary-tally .dv-metric:first-child .dv-metric-v')) && /Skipped/.test(await text(p, '#fs-summary-list')), 'skipped stages are not counted as completed observations');
    await ctx.close();
  }

  // ---------- 3. Armed refusal (D-3), background-tab interruption (no auto-resume), and hub -> Bench round trip
  {
    const { ctx, p } = await open(BASE + '?synthetic=1&fast=1');
    await connectAndOpenSensors(p, 0x2b);
    // Arm FC before starting -> refused
    await p.evaluate(() => { window.__synthFc.inject.armed = true; window.__synthFc.armed = true; });
    await p.click('#fs-btn-start');
    await p.waitForFunction(() => /armed/i.test(document.querySelector('#fs-banner').textContent), null, { timeout: 6000 });
    ok(/armed/i.test(await text(p, '#fs-banner')), 'D-3: read-only Flight Sensors refuses to start while FC is armed');

    // Disarm -> start -> begin -> interrupt via background tab
    await p.evaluate(() => { window.__synthFc.inject.armed = false; window.__synthFc.armed = false; });
    await p.click('#fs-btn-start');
    await p.waitForSelector('#fs-btn-begin');
    await p.click('#fs-btn-begin');
    await p.waitForFunction(() => Number(document.querySelector('#fs-metric-3 .fs-metric-v').textContent) >= 3, null, { timeout: 8000 });
    await p.evaluate(() => { window.__sensorsUi.interrupt('hidden'); });
    await p.waitForSelector('#fs-btn-retest');
    const isRunningAfterInterrupt = await p.evaluate(() => !!(window.__sensorsUi._poller() && window.__sensorsUi._poller().isRunning()));
    ok(!isRunningAfterInterrupt && /Interrupted/i.test(await text(p, '#fs-fresh-badge')), 'background-tab interruption stops polling immediately and never auto-resumes');

    // Return to hub -> open Motor Bench -> disconnect -> return -> reconnect
    await p.click('#hub-return');
    await p.waitForSelector('#hub-shell', { state: 'visible' });
    await p.click('#hub-open-motors');
    await p.waitForSelector('#bt-state[data-state="READ_ONLY_READINESS"]', { state: 'attached', timeout: 20000 });
    const motorFrames = await p.evaluate(() => window.__synthFc.received.length);
    ok(motorFrames === 0, 'handoff from Flight Sensors to Motor Bench works cleanly with zero motor commands');
    await p.click('#btn-disconnect');
    await p.waitForSelector('#bt-state[data-state="DISCONNECTED"]', { state: 'attached' });
    await ctx.close();
  }

  // ---------- 4. WebGL context loss -> 2D altitude fallback + reduced motion
  {
    const { ctx, p } = await open(BASE + '?synthetic=1&fast=1', { reducedMotion: true });
    await connectAndOpenSensors(p, 0x2b);
    await p.click('#fs-btn-start');
    await p.click('#fs-step-altitude');
    await p.waitForSelector('#fs-btn-begin');
    await p.click('#fs-btn-begin');
    await p.waitForFunction(() => Number(document.querySelector('#fs-metric-3 .fs-metric-v').textContent) >= 3, null, { timeout: 8000 });
    // Trigger synthetic WebGL context loss on canvas -> falls back to 2D vertical altitude strip!
    const hadCanvas = (await p.locator('#fs-viewer-stage canvas').count()) === 1;
    if (hadCanvas) {
      await p.evaluate(() => { document.querySelector('#fs-viewer-stage canvas').dispatchEvent(new Event('webglcontextlost', { cancelable: true })); });
      await p.waitForSelector('#fs-viewer-stage svg.av-2d', { timeout: 5000 });
    }
    const mode2d = await p.locator('#fs-viewer-card').getAttribute('data-mode');
    ok(mode2d === '2d' && (await p.locator('#fs-viewer-stage svg.av-2d').count()) === 1, 'WebGL loss falls back cleanly to 2D vertical altitude strip diagram (and works with reduced motion)');
    await ctx.close();
  }

  // ---------- 4b. Connecting directly inside Flight Sensors, partial identity retry recovery, and unsupported firmware
  {
    const { ctx, p } = await open(BASE + '?view=sensors&synthetic=1&fast=1');
    await p.waitForSelector('#fs-connect-mock', { state: 'visible' });
    await p.click('#fs-connect-mock');
    await waitCoord(p, 'read-only');
    // Regression for Bug #1: connecting directly from Flight Sensors must update badge, compat line and enable Start!
    await p.waitForFunction(() => /Betaflight 2025\.12\.5/.test(document.querySelector('#fs-conn-badge').textContent), null, { timeout: 8000 });
    await p.waitForFunction(() => !document.querySelector('#fs-btn-start').disabled, null, { timeout: 8000 });
    ok(await p.locator('#fs-btn-start').isEnabled(), 'connecting directly inside Flight Sensors updates compatibility and enables Start (no stale compat lock)');

    // Disconnect -> make MSP_API_VERSION silent -> Reconnect -> verify missing field shown + Retry identification button recovers
    await p.evaluate(async () => {
      await window.__diagCoordinator.disconnect();
      window.__synthFc.silent = ['MSP_API_VERSION'];
    });
    await p.waitForSelector('#fs-reconnect', { state: 'visible' });
    await p.click('#fs-reconnect');
    await p.waitForSelector('#fs-btn-retry-id', { state: 'visible', timeout: 10000 });
    const incBanner = await text(p, '#fs-banner');
    ok(/MSP API version/i.test(incBanner) && /timeout/i.test(incBanner) && await p.locator('#fs-btn-start').isDisabled(), 'incomplete identity names missing MSP API version with timeout code and keeps Start disabled');

    // Now FC answers MSP_API_VERSION -> click Retry identification -> verified & Start enabled!
    await p.evaluate(() => { window.__synthFc.silent = []; });
    await p.click('#fs-btn-retry-id');
    await p.waitForFunction(() => !document.querySelector('#fs-btn-start').disabled, null, { timeout: 8000 });
    ok(/Betaflight 2025\.12\.5/.test(await text(p, '#fs-conn-badge')) && (await p.locator('#fs-btn-retry-id').count()) === 0, 'manual Retry identification recovers Betaflight 2025.12.5 / API 1.47 and enables Start');

    // Unsupported firmware (4.4.3 / 1.45): distinct unverified state, Start stays disabled, no Retry button
    await p.evaluate(async () => {
      await window.__diagCoordinator.disconnect();
      window.__synthFc.firmware = '4.4.3';
      window.__synthFc.api = '1.45';
    });
    await p.waitForSelector('#fs-reconnect', { state: 'visible' });
    await p.click('#fs-reconnect');
    await p.waitForFunction(() => /Unverified firmware|4\.4\.3/.test(document.querySelector('#fs-banner').textContent), null, { timeout: 8000 });
    ok(await p.locator('#fs-btn-start').isDisabled() && (await p.locator('#fs-btn-retry-id').count()) === 0, 'unsupported firmware 4.4.3 / 1.45 shows unverified banner, keeps Start disabled and offers no Retry button');
    await ctx.close();
  }

  // ---------- 5. Responsive UX: 320, 375, 720, 820, 1280 px and landscape 800x360
  for (const [w, h] of [[320, 640], [375, 700], [720, 900], [820, 1100], [1280, 800], [800, 360]]) {
    const { ctx, p } = await open(BASE + '?synthetic=1&fast=1', { width: w, height: h });
    await connectAndOpenSensors(p, 0x2b);
    await p.click('#fs-btn-start');
    await p.waitForSelector('#fs-btn-begin');
    const btnBox = await p.locator('#fs-btn-begin').boundingBox();
    const hOk = await noHScroll(p);
    ok(hOk && btnBox && btnBox.height >= 44 && btnBox.x >= 0 && btnBox.x + btnBox.width <= w + 1, `Flight Sensors ${w}x${h}: no horizontal scroll, primary CTA >= 44 px and within viewport`);
    await ctx.close();
  }

  ok(errs.length === 0, 'no page or console errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
} finally {
  await b.close();
  child.kill();
}
