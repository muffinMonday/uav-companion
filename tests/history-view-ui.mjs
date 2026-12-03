// The dedicated, read-only session history view (user workspace): opened from Connect with no USB, grouped by aircraft, historical sessions on the 3D
// aircraft, missing historical fields never invented, Back to Connect, no motor controls, the existing deletion, and the same view from the finished-session
// screen. Records are built with the real record builder and stored in localStorage; no flight controller is involved.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { CHANNEL, chromium, ROOT } from './lib.mjs';
import { buildHistoryRecord } from '../src/benchtest/history.js';
import { buildBenchResult } from '../src/benchtest/result.js';
import { RECORDS_KEY, STORE_VERSION } from '../src/aircraft-diag-data.js';

const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);
const VITE = path.join(ROOT, 'node_modules/vite/bin/vite.js');
const PORT = 5243;
const child = spawn(process.execPath, [VITE, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, env: { ...process.env, VITE_BENCH_PHASE3: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('vite did not start')), 60000); child.stdout.on('data', (d) => { if (/Local:|ready in/i.test(String(d))) { clearTimeout(t); resolve(); } }); });
const URL0 = `http://127.0.0.1:${PORT}/motor-diagnostics/?view=motors`;
const b = await chromium.launch({ channel: CHANNEL, headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errs = [];
const text = (p, s) => p.locator(s).innerText();
const noHScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

// ---- records: aircraft A (two sessions: one completed with a difference, one incomplete), aircraft B (one session with missing fields)
const sweep = (rpm, over = {}) => ({ startThreshold: 1040, startThresholdConfirmed: true, plateauCommand: 1090, plateauRpm: { median: rpm, range: 40, mad: 10, min: rpm - 20, max: rpm + 20 }, plateauUsableSamples: 30, plateauMissingSamples: 0, gapCount: 0, dshot: { motor: { maxPct: 0.3, medianPct: 0.1, excessiveFraction: 0, usableSamples: 30 } }, voltage: { before_V: 14.8, min_V: 14.5, drop_V: 0.3 }, temperature: { selectedMaxC: null }, stopProofComplete: true, expectedPosition: 'x', reportedPosition: 'x', faultReason: null, timeToStableRotationMs: 800, plateauDurationMs: 2000, rpmByCommand: {}, unavailable: [], ...over });
const result = (statuses, category, headline) => ({ category, headline, summary: 's', reasons: [], notes: [], range: { startCommand: 1020, capCommand: 1100, step: 5, stopCommand: 1000, note: 'n' }, dshotLimit_centi: 100, comparison: { classified: false, reason: '', differences: [], sharedCommand: null }, completedCount: statuses.filter((s) => s === 'completed').length,
  motors: statuses.map((st, m) => ({ motor: m, position: ['rear right', 'front right', 'rear left', 'front left'][m], status: st, hard: st === 'inspect' ? ['A motor reported rotation it should not have.'] : [], gaps: st === 'incomplete' ? ['The sweep did not complete.'] : [], differences: st === 'difference' ? ['front right: start threshold 1060 against a peer median of 1040.'] : [], metrics: st === 'not-run' ? null : sweep(4000 + m * 50, st === 'incomplete' ? { plateauRpm: { median: null, range: null, mad: null, min: null, max: null }, stopProofComplete: false } : {}) })) });
const idA = { variant: 'BTFL', firmware: '4.5.2', api: '1.46', targetName: 'ALPHA', boardId: 'AL01', motorProtocol: 'DSHOT600', fcFingerprint: 'aaaaaaaaaaaa' };
const idB = { variant: 'BTFL', firmware: '2025.12.5', api: '1.47', targetName: 'BRAVO', boardId: 'BR02', motorProtocol: 'DSHOT300', fcFingerprint: 'bbbbbbbbbbbb' };
const recA1 = buildHistoryRecord({ result: result(['completed', 'difference', 'completed', 'completed'], 'difference-observed', 'Difference observed — inspect and monitor'), identity: idA, now: Date.parse('2026-11-01T10:00:00Z'), id: 'ra1' });
const recA2 = buildHistoryRecord({ result: result(['completed', 'incomplete', 'not-run', 'not-run'], 'test-incomplete', 'Test incomplete'), identity: idA, now: Date.parse('2026-11-20T10:00:00Z'), id: 'ra2' });
const recB1 = buildHistoryRecord({ result: result(['completed', 'completed', 'inspect', 'completed'], 'inspection-recommended', 'Inspection recommended'), identity: idB, now: Date.parse('2026-11-25T10:00:00Z'), id: 'rb1' });
// an older, thinner record: no electronics, no combined result, no board, no protocol, one motor without metrics
const old = JSON.parse(JSON.stringify(buildHistoryRecord({ result: result(['completed', 'not-run', 'not-run', 'not-run'], 'test-incomplete', 'Old'), identity: { variant: 'BTFL', firmware: '4.5.0', api: '1.46', fcFingerprint: 'cccccccccccc' }, now: Date.parse('2026-10-01T10:00:00Z'), id: 'rold' })));
delete old.aircraftElectronics; delete old.combinedConfirmation; old.motors[0].metrics = null;
const STORE = JSON.stringify({ v: STORE_VERSION, records: [old, recA1, recA2, recB1] });

async function open({ width = 412, height = 915, seed = STORE } = {}) {
  const ctx = await b.newContext({ viewport: { width, height }, reducedMotion: 'no-preference' });
  await ctx.addInitScript(([k, v]) => { if (v && !sessionStorage.__seeded) { sessionStorage.__seeded = '1'; localStorage.setItem(k, v); } }, [RECORDS_KEY, seed]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::|WebGL|GPU stall/.test(m.text()) && errs.push(m.text()));
  await p.goto(URL0, { waitUntil: 'networkidle' });
  return { ctx, p };
}

{
  const { ctx, p } = await open();
  ok(await p.locator('#btn-view-history').isVisible() && /View session history/.test(await text(p, '#btn-view-history')), 'the Connect screen has a visible "View session history" button');
  ok((await p.locator('#bt-sec-history').count()) === 0, 'the history is no longer a section further down the Connect screen');
  await p.click('#btn-view-history');
  await p.waitForSelector('#bt-history-view');
  ok(await p.locator('#bt-history-view').isVisible() && (await p.locator('#bt-sec-connect').count()) === 0 && /Session history/.test(await text(p, '#bt-history-view')), 'it opens a dedicated view in place of the Connect content');
  ok(/Read-only/.test(await text(p, '#bt-history-view')) && (await p.locator('#bt-history-view #btn-connect-real, #bt-history-view #btn-connect-mock, #bt-history-view [data-attest], #bt-history-view #hold-start, #bt-history-view #hold-final, #btn-stop-zero').count()) === 0, 'it says it is read-only and offers no connect, readiness, checklist, motor-start or stop control (no USB is needed)');
  const groups = await p.locator('.dg-hist-group h3').allInnerTexts();
  ok(groups.length === 3 && groups.some((g) => /ALPHA/.test(g)) && groups.some((g) => /BRAVO/.test(g)), `sessions are grouped by aircraft (${groups.join(' | ')})`);
  ok((await p.locator('.dg-hist-group').filter({ hasText: 'ALPHA' }).locator('details.dg-hist-item').count()) === 2, 'the first aircraft has its two sessions listed together');
  ok(await noHScroll(p), 'no horizontal scroll at 412 px');
  // open a session: the saved result on the 3D aircraft, aircraft information, the existing result components
  await p.locator('details[data-record-id="ra1"] summary').click();
  await p.waitForSelector('details[data-record-id="ra1"] .dg-hist-aircraft', { timeout: 10000 });
  await p.waitForFunction(() => { const h = document.querySelector('details[data-record-id="ra1"] .dg-hist-aircraft'); return h && (h.dataset.mode === '3d' || h.dataset.mode === '2d'); }, null, { timeout: 20000 });
  const blockText = await text(p, 'details[data-record-id="ra1"]');
  ok(/Saved observation from/.test(blockText) && /describes that session only/.test(blockText), 'a historical session is clearly identified as a saved observation, not the aircraft as it is now');
  ok(/Firmware\s*BTFL 4\.5\.2/.test(blockText.replace(/\n/g, ' ')) && /MSP API\s*1\.46/.test(blockText.replace(/\n/g, ' ')) && /ALPHA/.test(blockText) && /DSHOT600/.test(blockText), 'the saved FC information (firmware, API, board, protocol) is shown');
  ok((await p.locator('details[data-record-id="ra1"] .dg-result').count()) === 1 && (await p.locator('details[data-record-id="ra1"] details.dg-card').count()) === 4, 'the existing result components render the session: headline, quad and four motor cards');
  ok((await p.locator('details[data-record-id="ra1"] [data-record-id]').count()) === 0 && (await p.locator('details[data-record-id="ra1"] #btn-save-result').count()) === 0, 'a historical result has no Save, start or other live control');
  const mode = await p.locator('details[data-record-id="ra1"] .dg-hist-aircraft').getAttribute('data-mode');
  ok(mode === '3d' && (await p.locator('details[data-record-id="ra1"] canvas.av-canvas').count()) === 1, 'the saved per-motor results are drawn on the 3D aircraft');
  // missing historical fields are not invented
  ok(/Rotation direction and mounting are not saved/.test(blockText), 'the page says rotation direction and mounting are not part of a saved result');
  ok(!/\d+(\.\d+)? V per cell|Battery state|Live from|Attitude: live/.test(blockText) && (await p.locator('details[data-record-id="ra1"] .av-battery').count()) === 0, 'no live attitude, battery or telemetry is shown for a historical session');
  // tap a motor on the aircraft: its saved values
  const box = await p.locator('details[data-record-id="ra1"] canvas.av-canvas').boundingBox();
  ok(box && box.width > 200 && box.height > 120, 'the historical aircraft has a usable size');
  await p.locator('details[data-record-id="ra1"] canvas.av-canvas').scrollIntoViewIfNeeded();
  const pt = await p.evaluate(() => document.querySelector('details[data-record-id="ra1"] .dg-hist-aircraft')._viewer.projectLabel(1));
  await p.mouse.click(pt.x, pt.y); await p.waitForTimeout(250);
  const opened = (await p.locator('details[data-record-id="ra1"] .dg-viz-detail:not([hidden])').count()) > 0;
  ok(opened && /saved result/.test(await text(p, 'details[data-record-id="ra1"] .dg-viz-detail')) && /Plateau RPM|not tested|Observed/.test(await text(p, 'details[data-record-id="ra1"] .dg-viz-detail')), 'tapping a motor on the historical aircraft shows what was saved for it');
  // an old, thinner record
  await p.locator('details[data-record-id="rold"] summary').click();
  await p.waitForSelector('details[data-record-id="rold"] .dg-result');
  const oldText = (await text(p, 'details[data-record-id="rold"]')).replace(/\n/g, ' ');
  ok(/Firmware\s*BTFL 4\.5\.0/.test(oldText) && !/Board\s*\S/.test(oldText.split('Observed result')[0]) && !/Motor protocol/.test(oldText.split('Observed result')[0]), 'a record without a board or protocol shows only what was saved (no board or protocol line is invented)');
  ok(/unavailable|not available|not established|not tested|Not tested/i.test(oldText) && (await p.locator('details[data-record-id="rold"] .dg-result').count()) === 1, 'missing metrics read as unavailable rather than a made-up value');
  ok(errs.length === 0, 'no errors while opening sessions');
  // Back to Connect
  await p.click('#btn-history-back');
  await p.waitForSelector('#bt-sec-connect');
  ok((await p.locator('#bt-history-view').count()) === 0 && await p.locator('#btn-connect-real').isVisible() && await p.locator('#btn-view-history').isVisible(), 'Back to Connect returns to the Connect screen');
  ok((await p.locator('canvas').count()) === 0, 'leaving the history releases its WebGL views');
  // deletion: the existing control
  await p.click('#btn-view-history'); await p.waitForSelector('#btn-history-delete');
  await p.click('#btn-history-delete');
  await p.waitForFunction(() => !localStorage.getItem('uavzones.aircraftdiag.v1') || !JSON.parse(localStorage.getItem('uavzones.aircraftdiag.v1')).records.length);
  ok(/No saved results yet/.test(await text(p, '#bt-history-view')) || (await p.locator('.dg-hist-item').count()) === 0, 'the existing "Delete all saved results" removes them');
  await ctx.close();
}

{ // hash link from the dashboard card opens the view; an empty history says so
  const { ctx, p } = await open({ seed: null });
  await p.click('#btn-view-history');
  ok(/No saved results yet/.test(await text(p, '#bt-history-view')) && await p.locator('#btn-history-back').isVisible(), 'with nothing saved the view says so and still has Back to Connect');
  ok(await p.locator('#bt-history-empty svg[aria-hidden="true"]').count() === 1 && /No saved results yet/.test(await text(p, '#bt-history-empty h3')) && (await p.locator('#bt-history-empty').boundingBox()).height >= 150, 'a genuinely empty history shows the illustrated empty state (decorative SVG, heading, text, reserved height)');
  await p.click('#btn-history-back'); await p.waitForSelector('#btn-connect-real');
  ok(await p.evaluate(() => document.activeElement && document.activeElement.id) === 'btn-view-history', 'Back to Connect returns focus to the History button');
  await p.waitForFunction(() => { const b = document.querySelector('#bt-shell .dg-body'); return !b.classList.contains('dg-enter') && b.style.minHeight === ''; }, null, { timeout: 2000 });
  ok(true, 'the ~230 ms transition ends and releases its height lock and class (no lingering animation state)');
  await p.goto(URL0 + '#history', { waitUntil: 'networkidle' }); await p.reload({ waitUntil: 'networkidle' });
  await p.waitForSelector('#bt-history-view', { timeout: 8000 });
  ok(true, 'the dashboard card’s "View history" link opens the history view');
  await ctx.close();
}

for (const [w, h, label] of [[320, 568, '320 px'], [375, 667, '375 px'], [720, 800, '720 px folded phone'], [820, 1180, 'tablet'], [1280, 800, 'desktop'], [667, 375, 'phone landscape']]) {
  const { ctx, p } = await open({ width: w, height: h });
  await p.click('#btn-view-history'); await p.waitForSelector('#bt-history-view');
  await p.locator('details[data-record-id="rb1"] summary').click(); await p.waitForSelector('details[data-record-id="rb1"] .dg-result');
  if (w === 320) console.log('WIDE', JSON.stringify(await p.evaluate(() => [...document.querySelectorAll('#bt-history-view *')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 6).map((e) => e.tagName + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().right)))));
  const bb = await p.locator('details[data-record-id="rb1"] .dg-hist-aircraft').boundingBox();
  ok(await noHScroll(p) && bb && bb.width <= w && bb.height >= 120, `${label}: no horizontal scroll and the historical aircraft fits (${Math.round(bb ? bb.width : 0)}x${Math.round(bb ? bb.height : 0)})`);
  const back = await p.locator('#btn-history-back').boundingBox();
  ok(back && back.height >= 44 && back.x >= 0 && back.x + back.width <= w + 1, `${label}: Back to Connect is a full-size, visible control`);
  await ctx.close();
}
console.log('errors:', errs.length ? errs : 'none');
ok(errs.length === 0, 'no console or page errors');
await b.close(); child.kill();
