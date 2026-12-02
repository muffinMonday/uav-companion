// Aircraft diagnostic data in the Privacy panel (real browser, app on :5173): the card appears only while data is stored,
// shows its approximate size, and its delete button removes both keys and leaves the generic Diagnostics card alone.
import { CHANNEL, chromium } from './lib.mjs';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);
const URL0 = 'http://localhost:5173/';
const rec = { id: 'r1', schemaVersion: 1, analysisSchemaVersion: 1, savedAt: '2026-11-17T03:00:00.000Z', date: '2026-11-17', result: { category: 'test-incomplete', headline: 'Test incomplete', summary: 's', reasons: [], notes: [] }, motors: [] };
const SEED = { records: JSON.stringify({ v: 1, records: [rec] }), samples: JSON.stringify({ v: 1, sets: { r1: { format: 'x' } } }) };

const b = await chromium.launch({ channel: CHANNEL });
const errs = [];
async function open(seed) {
  const ctx = await b.newContext({ viewport: { width: 1100, height: 800 } });
  if (seed) await ctx.addInitScript((s) => { if (!sessionStorage.__seeded) { sessionStorage.__seeded = '1'; localStorage.setItem('uavzones.aircraftdiag.v1', s.records); localStorage.setItem('uavzones.aircraftdiag.samples.v1', s.samples); } }, SEED);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(URL0, { waitUntil: 'networkidle' });
  await p.click('#privacy-btn');
  return { ctx, p };
}
{
  const { ctx, p } = await open(false);
  ok((await p.locator('#aircraft-diag-card').count()) === 1 && await p.locator('#aircraft-diag-card').isHidden(), 'with nothing stored the Aircraft diagnostic data card is hidden');
  ok((await p.locator('#diag-card').count()) === 1, 'the generic Diagnostics card is separate and still present');
  await ctx.close();
}
{
  const { ctx, p } = await open(true);
  ok(await p.locator('#aircraft-diag-card').isVisible(), 'with a saved result the card is shown');
  const t = await p.locator('#aircraft-diag-stats').innerText();
  ok(/1 saved result, about [\d.]+ (B|KB)/.test(t) && /of live samples/.test(t), 'it shows the approximate size and whether live samples are kept: ' + t);
  ok(/never sent anywhere/.test(await p.locator('#aircraft-diag-card .hint').first().innerText()), 'it says the data stays on this device');
  await p.click('#aircraft-diag-delete');
  await p.waitForTimeout(300);
  ok(await p.evaluate(() => localStorage.getItem('uavzones.aircraftdiag.v1') === null && localStorage.getItem('uavzones.aircraftdiag.samples.v1') === null), 'Delete removes the records and the kept live samples');
  ok(await p.locator('#aircraft-diag-card').isHidden(), 'the card hides once nothing is stored');
  await ctx.close();
}
// Aircraft preview choices (drawing choices only, aircraft-viz-prefs.js): own card, only while something is stored, deleted on its own
{
  const ctx = await b.newContext({ viewport: { width: 1100, height: 800 } });
  await ctx.addInitScript(() => { if (!sessionStorage.__seededViz) { sessionStorage.__seededViz = '1'; localStorage.setItem('uavzones.aircraftviz.v1', JSON.stringify({ v: 1, aircraft: { a1b2c3d4e5f6: { fc: { upsideDown: true, yaw: 0 }, mounts: ['up', 'down', 'up', 'up'], spin: null, configSig: null, savedAt: '2026-12-02T00:00:00.000Z' } } })); localStorage.setItem('uavzones.benchtest.unclean.v1', 'marker'); } });
  const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(URL0, { waitUntil: 'networkidle' }); await p.click('#privacy-btn');
  ok(await p.locator('#aircraft-viz-card').isVisible() && /1 aircraft/.test(await p.locator('#aircraft-viz-stats').innerText()), 'with saved preview choices their own card is shown');
  ok(/never sent anywhere/.test(await p.locator('#aircraft-viz-card .hint').first().innerText()) && !/serial/i.test((await p.locator('#aircraft-viz-card .hint').first().innerText()).replace(/never its serial number/, '')), 'it says the choices stay on this device and are not the serial number');
  await p.click('#aircraft-viz-delete'); await p.waitForTimeout(300);
  ok(await p.evaluate(() => localStorage.getItem('uavzones.aircraftviz.v1') === null), 'Delete removes the preview choices');
  ok(await p.evaluate(() => localStorage.getItem('uavzones.benchtest.unclean.v1') === 'marker'), 'the safety recovery marker is a separate key and is not touched');
  ok(await p.locator('#aircraft-viz-card').isHidden(), 'the card hides once nothing is stored');
  await ctx.close();
}
console.log('errors:', errs.length ? errs : 'none');
await b.close();
