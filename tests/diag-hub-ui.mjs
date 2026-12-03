// Aircraft diagnostics hub (Phase 1), browser: the four cards, the USB status, the close-and-reopen handoff into the Motor Bench, the disconnect required
// before returning, reconnect without a new gesture, saved results without a flight controller, recovery that the hub cannot bypass, and the layouts.
// Starts its own Vite dev server (flag on). The simulated flight controller is reachable only with ?synthetic=1 on a non-production build; no real device,
// port or motor is used.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { CHANNEL, chromium, ROOT } from './lib.mjs';

const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) process.exitCode = 1; };
const VITE = path.join(ROOT, 'node_modules/vite/bin/vite.js');
const PORT = 5263;
const child = spawn(process.execPath, [VITE, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, env: { ...process.env, VITE_BENCH_PHASE3: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('vite did not start')), 60000); child.stdout.on('data', (d) => { if (/Local:|ready in/i.test(String(d))) { clearTimeout(t); resolve(); } }); child.stderr.on('data', (d) => { if (/EADDRINUSE/i.test(String(d))) { clearTimeout(t); reject(new Error(String(d))); } }); });
const BASE = `http://127.0.0.1:${PORT}/motor-diagnostics/`;
const b = await chromium.launch({ channel: CHANNEL, headless: true });
const errs = [];
const text = (p, s) => p.locator(s).innerText();
const noHScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const RETURNING = { showOnStart: true, welcomed: true, seen: 99 };
const REC = { id: 'seed1', schemaVersion: 1, analysisSchemaVersion: 1, savedAt: '2026-11-16T03:00:00.000Z', date: '2026-11-16', firmware: { variant: 'BTFL', firmware: '2025.12.5', targetName: 'STM32F7X2', boardId: 'F722' }, result: { category: 'no-difference', headline: 'Seeded result', summary: 's', reasons: [], notes: [], range: { startCommand: 1020, capCommand: 1100, step: 5, stopCommand: 1000, note: 'n' }, disclaimer: 'd', motors: [] }, motors: [] };

async function open(url, { width = 1200, height = 850, init } = {}) {
  const ctx = await b.newContext({ viewport: { width, height } });
  await ctx.addInitScript(([d, extra]) => {
    if (sessionStorage.__hub) return; sessionStorage.__hub = '1';
    localStorage.setItem('uavzones.v1.dash', JSON.stringify({ v: 1, ...d }));
    for (const [k, v] of Object.entries(extra || {})) localStorage.setItem(k, v);
  }, [RETURNING, init]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::/.test(m.text()) && errs.push(m.text()));
  await p.goto(url, { waitUntil: 'networkidle' });
  return { ctx, p };
}
const coord = (p) => p.evaluate(() => window.__diagCoordinator.view().state);
const waitCoord = (p, s) => p.waitForFunction((x) => window.__diagCoordinator.view().state === x, s, { timeout: 15000 });
const benchState = (p) => p.evaluate(() => window.__benchController.machine.state);

try {
  // ---------- the hub is the entry; four cards; the unbuilt ones say so
  {
    const { ctx, p } = await open(BASE + '?synthetic=1');
    await p.waitForSelector('#hub-shell');
    ok(await p.locator('#hub-shell').isVisible() && await p.locator('#bench').isHidden() && await p.locator('#hub-bar').isHidden(), 'the page opens on the hub; the Motor Bench and the way-back bar are hidden');
    ok((await p.locator('.hub-card').count()) === 4 && /Flight Sensors/.test(await text(p, '#hub-card-sensors')) && /Receiver/.test(await text(p, '#hub-card-receiver')) && /Motors & ESCs/.test(await text(p, '#hub-card-motors')) && /History/.test(await text(p, '#hub-card-history')), 'four cards: Flight Sensors, Receiver, Motors & ESCs, History');
    ok(await p.locator('#hub-open-sensors').isEnabled() && /Open Flight Sensors/.test(await text(p, '#hub-open-sensors')) && await p.locator('#hub-open-receiver').isEnabled() && /Open Receiver/.test(await text(p, '#hub-open-receiver')), 'Flight Sensors and Receiver are both available on the hub');
    ok(/Not connected/.test(await text(p, '#hub-usb-status')) && (await coord(p)) === 'disconnected', 'one concise USB status: Not connected');
    ok(!/safe to fly|airworth|healthy|certified/i.test(await p.evaluate(() => document.body.innerText)), 'no readiness or health claim');
    ok((await p.title()) === 'Aircraft diagnostics — UAV Companion', 'page title');
    await ctx.close();
  }

  // ---------- connect from the hub, disconnect, reconnect without choosing the device again
  {
    const { ctx, p } = await open(BASE + '?synthetic=1');
    await p.click('#hub-connect-mock'); await waitCoord(p, 'read-only');
    await p.waitForFunction(() => /Betaflight/.test(document.querySelector('#hub-usb-status').textContent), null, { timeout: 8000 });
    ok(/Connected · Betaflight .*2025\.12\.5/.test(await text(p, '#hub-usb-status')), 'connected: the firmware is named in the status');
    ok(await p.locator('#hub-disconnect').isVisible() && (await p.locator('#hub-connect-mock').count()) === 0, 'Disconnect USB replaces the connect button');
    await p.click('#hub-disconnect'); await waitCoord(p, 'disconnected');
    ok(/Not connected/.test(await text(p, '#hub-usb-status')) && await p.locator('#hub-reconnect').isVisible(), 'after Disconnect: not connected, with Reconnect USB offered');
    await p.click('#hub-reconnect'); await waitCoord(p, 'read-only');
    ok(/Connected/.test(await text(p, '#hub-usb-status')), 'Reconnect USB reopens the same port (no "already open")');
    await ctx.close();
  }

  // ---------- Motors & ESCs: handoff, the Bench connects through its own path, the way back needs the Bench's own disconnect (D-4, D-5)
  {
    const { ctx, p } = await open(BASE + '?synthetic=1');
    await p.click('#hub-connect-mock'); await waitCoord(p, 'read-only');
    await p.waitForFunction(() => /Betaflight/.test(document.querySelector('#hub-usb-status').textContent));
    ok(/closes this USB connection and reopens it/.test(await text(p, '#hub-motors-note')), 'the card says the connection is closed and reopened for the Motor Bench');
    await p.click('#hub-open-motors');
    await p.waitForSelector('#bt-state[data-state="READ_ONLY_READINESS"]', { state: 'attached', timeout: 20000 });
    ok(await p.locator('#bench').isVisible() && await p.locator('#hub').isHidden() && (await coord(p)) === 'motor-owned', 'the Motor Bench opened already connected (reopened), the hub is hidden and the coordinator is motor-owned');
    ok(await p.locator('#hub-return').isDisabled() && /disconnect USB in the Motor Bench first/i.test(await text(p, '#hub-return-note')), 'the way back to the hub is blocked while the Bench is connected, with the reason');
    ok(await p.locator('#btn-disconnect').count() === 1, 'the Bench shows its own Disconnect');
    await p.click('#btn-disconnect'); await p.waitForSelector('#bt-state[data-state="DISCONNECTED"]', { state: 'attached' });
    await p.waitForFunction(() => !document.querySelector('#hub-return').disabled);
    ok(await p.locator('#hub-return').isEnabled() && (await text(p, '#hub-return-note')) === '', 'after the Bench\'s own disconnect the way back is enabled');
    await p.click('#hub-return');
    await p.waitForSelector('#hub-shell', { state: 'visible' });
    ok((await coord(p)) === 'disconnected' && await p.locator('#bench').isHidden(), 'back on the hub, not connected');
    await p.click('#hub-reconnect'); await waitCoord(p, 'read-only');
    ok(/Connected/.test(await text(p, '#hub-usb-status')), 'the hub reconnects without a new device choice after the Bench released the port');
    // and again: five round trips never leave the port busy
    for (let i = 0; i < 3; i++) {
      await p.click('#hub-open-motors'); await p.waitForSelector('#bt-state[data-state="READ_ONLY_READINESS"]', { state: 'attached', timeout: 20000 });
      await p.click('#btn-disconnect'); await p.waitForSelector('#bt-state[data-state="DISCONNECTED"]', { state: 'attached' });
      await p.waitForFunction(() => !document.querySelector('#hub-return').disabled); await p.click('#hub-return'); await p.waitForSelector('#hub-shell', { state: 'visible' });
      await p.click('#hub-reconnect'); await waitCoord(p, 'read-only');
    }
    ok((await coord(p)) === 'read-only', 'three more hub, Bench, hub round trips work');
    await ctx.close();
  }

  // ---------- Motors & ESCs without a hub connection uses the Bench's own Connect step
  {
    const { ctx, p } = await open(BASE + '?synthetic=1');
    await p.click('#hub-open-motors'); await p.waitForSelector('#btn-connect-mock', { timeout: 15000 });
    ok(await p.locator('#bench').isVisible() && (await benchState(p)) === 'DISCONNECTED', 'the Bench opens on its Connect step when the hub has no connection');
    await p.click('#hub-return'); await p.waitForSelector('#hub-shell', { state: 'visible' });
    ok((await coord(p)) === 'disconnected', 'nothing connected: the way back is open at once');
    await ctx.close();
  }

  // ---------- the attitude preview is not live without a reported accelerometer (P1-4)
  {
    const { ctx, p } = await open(BASE + '?synthetic=1');
    await p.click('#hub-open-motors'); await p.click('#btn-connect-mock');
    await p.waitForSelector('#bt-state[data-state="READ_ONLY_READINESS"]', { state: 'attached', timeout: 20000 });
    await p.waitForFunction(() => document.querySelector('[data-attitude]') && document.querySelector('[data-attitude]').dataset.attitude === 'live', null, { timeout: 15000 });
    ok(true, 'with an accelerometer reported the preview reads Attitude: live');
    await p.evaluate(() => { window.__synthFc.sensors = 0x20; });
    await p.waitForFunction(() => document.querySelector('[data-attitude]').dataset.attitude === 'unsupported', null, { timeout: 15000 });
    ok(/No accelerometer is reported/.test(await p.locator('[data-attitude]').innerText()) && /Attitude: unavailable/.test(await p.locator('[data-attitude]').innerText()), 'without one it says so and the badge reads Attitude: unavailable');
    await p.evaluate(() => { window.__synthFc.sensors = 0x21; });
    await p.waitForFunction(() => document.querySelector('[data-attitude]').dataset.attitude === 'live', null, { timeout: 15000 });
    ok(true, 'and it is live again once the accelerometer is reported');
    await ctx.close();
  }

  // ---------- saved results need no flight controller and no handoff
  {
    const { ctx, p } = await open(BASE + '?synthetic=1', { init: { 'uavzones.aircraftdiag.v1': JSON.stringify({ v: 1, records: [REC] }) } });
    await p.click('#hub-connect-mock'); await waitCoord(p, 'read-only');
    await p.click('#hub-open-history'); await p.waitForSelector('#hub-history-view');
    ok(await p.locator('#bt-sec-history').isVisible() && (await coord(p)) === 'read-only', 'the saved results open while connected, and the connection is left alone (no handoff)');
    ok((await p.locator('#hub-history-view #btn-connect-real, #hub-history-view #btn-connect-mock, #hub-history-view [data-attest], #hub-history-view #hold-start').count()) === 0, 'the results view offers no connect, readiness or motor control');
    await p.click('#hub-return'); await p.waitForSelector('#hub-shell', { state: 'visible' });
    ok((await coord(p)) === 'read-only' && await p.locator('#hub-history').isHidden() && await p.locator('#hub-shell').isVisible(), 'back to the hub still connected');
    await ctx.close();
    const n = await open(BASE + '?synthetic=1');
    await n.p.click('#hub-open-history'); await n.p.waitForSelector('#hub-history-view');
    ok(/No saved results yet/.test(await text(n.p, '#hub-history-view')), 'with nothing saved it says so');
    await n.ctx.close();
  }

  // ---------- existing deep links keep working
  {
    const { ctx, p } = await open(BASE + '?synthetic=1#history', { init: { 'uavzones.aircraftdiag.v1': JSON.stringify({ v: 1, records: [REC] }) } });
    await p.waitForSelector('#bt-history-view', { timeout: 10000 });
    ok(await p.locator('#bench').isVisible() && await p.locator('#btn-history-back').isVisible(), 'the dashboard "View history" link (#history) still opens the Bench history view');
    await ctx.close();
    const m = await open(BASE + '?synthetic=1&view=motors');
    ok(await m.p.locator('#bench').isVisible() && await m.p.locator('#btn-connect-mock').isVisible(), '?view=motors opens the Motor Bench directly');
    await m.ctx.close();
  }

  // ---------- recovery cannot be bypassed through the hub
  {
    const { ctx, p } = await open(BASE + '?synthetic=1', { init: { 'uavzones.benchtest.unclean.v1': JSON.stringify({ v: 1, unclean: true, at: 1 }) } });
    await p.waitForSelector('#bt-overlay');
    ok(await p.locator('#bench').isVisible() && await p.locator('#hub').isHidden() && (await coord(p)) === 'recovery', 'with an unclean-exit marker the page opens the Motor Bench at once, in recovery');
    ok(await p.locator('#hub-return').isDisabled(), 'the way back to the hub is blocked during recovery');
    ok((await text(p, '#bt-overlay')).startsWith('Disconnect the flight battery now.'), 'the Bench\'s recovery instruction is shown');
    await ctx.close();
  }

  // ---------- the "Diagnostics hub" way-back button shares the workspace's content column (left edge and width) at every size
  for (const [w, h] of [[320, 640], [375, 700], [720, 900], [820, 1100], [1024, 768], [1280, 800], [1600, 900], [800, 360]]) {
    for (const view of ['sensors', 'receiver']) {
      const shell = view === 'sensors' ? '#fs-shell' : '#rx-shell';
      const { ctx, p } = await open(BASE + '?synthetic=1&view=' + view, { width: w, height: h });
      await p.waitForSelector(shell, { state: 'visible' }); await p.waitForSelector('#hub-return', { state: 'visible' });
      const g = await p.evaluate((sel) => {
        const content = (e) => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return { left: r.left + parseFloat(cs.paddingLeft), right: r.right - parseFloat(cs.paddingRight) }; };
        const btn = document.querySelector('#hub-return').getBoundingClientRect();
        return { col: content(document.querySelector(sel)), bar: content(document.querySelector('#hub-bar')), btnLeft: btn.left, btnW: btn.width, btnH: btn.height };
      }, shell);
      const near = (a, c) => Math.abs(a - c) <= 1;
      ok(near(g.btnLeft, g.col.left) && near(g.bar.left, g.col.left) && near(g.bar.right, g.col.right), `${w}x${h} ${view}: the Diagnostics hub button and its bar sit on the workspace column (button ${Math.round(g.btnLeft)}, column ${Math.round(g.col.left)}-${Math.round(g.col.right)})`);
      ok(g.btnH >= 44 && g.btnW >= 44 && await noHScroll(p), `${w}x${h} ${view}: the touch target is at least 44 px and nothing scrolls sideways`);
      if (w === 1280) {
        await p.locator('#hub-return').focus();
        ok(await p.evaluate(() => document.activeElement && document.activeElement.id === 'hub-return'), 'the button is still keyboard-focusable');
        await p.click('#hub-return'); await p.waitForSelector('#hub-shell', { state: 'visible' });
        ok(await p.locator('#hub-bar').isHidden(), 'it still leads back to the hub');
      }
      await ctx.close();
    }
  }

  // ---------- layouts
  for (const [w, h] of [[320, 640], [375, 700], [720, 900], [820, 1100], [1280, 800], [800, 360]]) {
    const { ctx, p } = await open(BASE + '?synthetic=1', { width: w, height: h });
    const boxes = await p.locator('.hub-card').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; }));
    ok(await noHScroll(p) && boxes.every(([l, r]) => l >= 0 && r <= w) && (await p.locator('#hub-open-motors').boundingBox()).height >= 44, `${w}x${h}: no horizontal scroll, cards inside the screen, 44 px targets`);
    if (w <= 420) { const lefts = new Set(boxes.map((x) => x[0])); ok(lefts.size === 1, `${w} px: one column`); }
    await ctx.close();
  }
  ok(errs.length === 0, 'no page or console errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
} finally {
  await b.close(); child.kill();
}
