// Marker photo journal UI in a REAL browser (Chromium; emulated phone widths, no real device). The gallery module runs on the app's own page and styles; the backend is the REAL database
// functions (PGlite, real migrations) and the REAL Edge Function handlers over an in-memory private object store, reached through a minimal Supabase-client shape.
// Needs the app served with VITE_MARKER_PHOTOS=1 on http://localhost:5173 (npx vite --port 5173). Screenshots: tests/out/markerphotos/.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { handleUpload, handleView, handleCleanup } from '../supabase/functions/_shared/marker-photo-handlers.js';
import { setup, A, B, C, T1 } from './lib-markerphotos.mjs';
import { as } from './lib-db.mjs';
const { chromium } = createRequire(import.meta.url)('playwright-core');
import { CHANNEL } from './lib.mjs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const OUT = fileURLToPath(new URL('./out/markerphotos/', import.meta.url)); fs.mkdirSync(OUT, { recursive: true });
const S = await setup();
const { db, fn, one } = S;
const objects = new Map(); const log = { rpc: [], fn: [] };
const TOK = { tA: A, tB: B, tC: C };
const deps = { getUser: async (a) => { const id = TOK[a.replace(/^Bearer\s+/i, '')]; return id ? { id } : null; }, rpc: (n, a) => fn(n, a),
  storage: { put: async (k, b) => { objects.set(k, Uint8Array.from(b)); }, get: async (k) => (objects.has(k) ? { bytes: objects.get(k) } : null), remove: async (ks) => { for (const k of ks) objects.delete(k); } }, env: { cleanupSecret: 's' } };
const browser = await chromium.launch({ channel: CHANNEL, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 375, height: 800 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
let failMsg = null; // when set, every RPC answers with this error (a network failure as the client library reports it)
await page.exposeFunction('__rpc', async (who, name, args) => {
  log.rpc.push(name);
  if (failMsg) return { data: null, error: { message: failMsg } };
  const uid = TOK[who]; const names = Object.keys(args);
  try { const rows = await one(uid, `public.${name}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')})`, names.map((n) => args[n])); return { data: rows, error: null }; }
  catch (e) { return { data: null, error: { message: String(e.message || e) } }; }
});
await page.route('https://mock.test/**', async (route) => {
  const rq = route.request(); const u = new URL(rq.url()); const name = u.pathname.split('/functions/v1/')[1];
  const h = rq.headers(); const body = rq.postDataBuffer();
  log.fn.push({ name, method: rq.method(), bytes: body?.length ?? 0, type: h['content-type'], scope: h['x-scope'], marker: h['x-marker'] });
  const r = new Request(u.href, { method: rq.method(), headers: h, body: ['GET', 'HEAD', 'OPTIONS'].includes(rq.method()) ? undefined : body });
  const res = await (name === 'marker-photo-upload' ? handleUpload : name === 'marker-photo-cleanup' ? handleCleanup : handleView)(r, deps);
  await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
});
await page.addInitScript(() => { setInterval(() => document.querySelectorAll('dialog#splash, dialog.splash').forEach((d) => d.remove()), 50); }); // the app's own splash would cover the harness
await page.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' });
await page.evaluate(async () => {
  window.__who = 'tA';
  const { createMarkerPhotos } = await import('/src/markerphotos/ui.js');
  window.__client = () => ({
    rpc: async (fn, args) => window.__rpc(window.__who, fn, args),
    functions: { url: 'https://mock.test/functions/v1' },
    auth: { getSession: async () => ({ data: { session: { access_token: window.__who } } }) },
  });
  window.__toasts = [];
  const store = { getTrip: (id) => (id === '5a1c0000-0000-4000-8000-000000000001' ? { id, shared: { owner: true } } : null) };
  window.__mp = createMarkerPhotos({ getClient: window.__client, store, toast: (t) => window.__toasts.push(t) });
  window.__mount = (item) => { const box = document.createElement('div'); box.id = 'mpbox'; box.style.cssText = 'position:fixed;inset:0;overflow:auto;background:var(--bg);padding:12px;z-index:1500'; document.body.append(box); const s = window.__mp.section(item); box.append(s); return s; };
  window.__img = async (w, h, kind = 'photo') => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#2a7'); g.addColorStop(1, '#e83'); x.fillStyle = g; x.fillRect(0, 0, w, h); x.fillStyle = 'rgba(0,0,0,.35)'; for (let i = 0; i < 30; i++) x.fillRect((i * 131) % w, (i * 71) % h, w / 8, h / 9); return new Promise((r) => c.toBlob((b) => r(new File([b], 'p.jpg', { type: 'image/jpeg' })), 'image/jpeg', 0.95)); };
  window.__pick = async (file) => { const inp = document.querySelector('#mpbox input[type=file]'); const dt = new DataTransfer(); dt.items.add(file); inp.files = dt.files; inp.dispatchEvent(new Event('change')); };
  window.__unmount = () => document.getElementById('mpbox')?.remove();
});
const mount = (item) => page.evaluate((i) => { window.__mount(i); return true; }, item);
const M1 = { id: 'm1', type: 'photo', name: 'Marker 1', tripId: T1 };
const upload = async (w = 4000, h = 3000) => { const had = await page.locator('#mpbox .mp-thumb').count(); await page.evaluate(async ([w, h]) => window.__pick(await window.__img(w, h)), [w, h]); await page.waitForFunction(() => !document.querySelector('#mpbox .mp-status')?.textContent.match(/Optimizing|Uploading/), null, { timeout: 15000 }).catch(async (e) => { console.log('STUCK', await page.locator('#mpbox .mp-status').first().textContent(), JSON.stringify(log.fn.slice(-3)), errors.slice(0, 3)); throw e; });
  await page.waitForFunction((n) => document.querySelectorAll('#mpbox .mp-thumb').length > n || document.querySelector('#mpbox .mp-status.err'), had, { timeout: 15000 }); };
const grid = () => page.locator('#mpbox .mp-thumb');
const summary = () => page.locator('#mpbox summary').first().textContent();

// ---- collapsed by default, nothing fetched
await mount(M1);
ok((await summary()) === 'Photos' && !(await page.locator('#mpbox details.mp').first().evaluate((d) => d.open)), 'the gallery is a collapsed disclosure by default');
await page.waitForTimeout(300);
ok(!log.rpc.includes('list_marker_photos') && log.fn.length === 0, 'collapsed: no list request and no image request is made');
await page.locator('#mpbox summary').first().click();
await page.waitForSelector('#mpbox .mp-body:not([hidden]) .mp-status');
ok(log.rpc.includes('list_marker_photos') && (await summary()) === 'Photos (0/5)', 'opening loads the list: Photos (0/5)');
ok(await page.locator('#mpbox .mp-actions button', { hasText: 'Add photo' }).isVisible() && /No photos yet/.test(await page.locator('#mpbox .mp-status').first().textContent()), 'empty state with an Add photo button');
ok(await page.locator('#mpbox .mp-status').first().getAttribute('aria-live') === 'polite', 'status messages are a polite live region');

// ---- upload through the real optimizer and handlers
await upload();
const up = log.fn.find((x) => x.name === 'marker-photo-upload');
ok(up && up.bytes <= 300000 && up.type === 'image/jpeg' && up.scope === 'shared' && decodeURIComponent(up.marker) === 'm1', `the browser sent one optimized JPEG (${up?.bytes} bytes) with scope and marker headers`);
ok((await summary()) === 'Photos (1/5)' && (await grid().count()) === 1, 'the gallery shows Photos (1/5) with one thumbnail');
await page.waitForFunction(() => document.querySelector('#mpbox .mp-thumb img')?.src.startsWith('blob:'));
const th = await page.locator('#mpbox .mp-thumb').first().evaluate((b) => { const r = b.getBoundingClientRect(), i = b.querySelector('img'); return { w: r.width, h: r.height, fit: getComputedStyle(i).objectFit, nat: [i.naturalWidth, i.naturalHeight] }; });
ok(Math.abs(th.w - th.h) < 2 && th.fit === 'cover' && th.nat[0] === 1600 && th.nat[1] === 1200, `thumbnails are square (object-fit: cover) over the full 1600x1200 image: ${th.w.toFixed(0)}x${th.h.toFixed(0)}`);
ok(th.w >= 44 && th.h >= 44, 'a thumbnail is a 44 px touch target or larger');
ok((await page.evaluate(() => window.__toasts)).some((t) => /Photo added/.test(t)), 'a toast confirms the upload');
// ---- viewer
await grid().first().click();
await page.waitForSelector('.mp-viewer');
const vw = await page.evaluate(() => { const o = document.querySelector('.mp-viewer'), i = o.querySelector('img'); const r = i.getBoundingClientRect(); return { role: o.getAttribute('role'), modal: o.getAttribute('aria-modal'), fit: getComputedStyle(i).objectFit, nat: i.naturalWidth / i.naturalHeight, shown: r.width / r.height, focus: document.activeElement.getAttribute('aria-label') }; });
ok(vw.role === 'dialog' && vw.modal === 'true' && vw.fit === 'contain' && vw.focus === 'Close photo viewer', 'the viewer is a modal dialog, object-fit: contain, focus moves into it');
await page.waitForFunction(() => document.querySelector('.mp-viewer img')?.naturalWidth > 0);
const vw2 = await page.evaluate(() => { const i = document.querySelector('.mp-viewer img'); const r = i.getBoundingClientRect(); return { nat: i.naturalWidth / i.naturalHeight, shown: r.width / r.height }; });
ok(Math.abs(vw2.nat - 4 / 3) < 0.01, 'the stored image keeps its 4:3 aspect ratio');
await page.screenshot({ path: OUT + 'viewer-375.png' });
await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
ok(await page.evaluate(() => document.querySelector('.mp-viewer').contains(document.activeElement)), 'Tab stays inside the viewer (focus trap)');
await page.keyboard.press('Escape');
ok(!(await page.locator('.mp-viewer').count()) && await page.evaluate(() => document.activeElement?.classList.contains('mp-thumb')), 'Escape closes the viewer and returns focus to the thumbnail');

// ---- delete with confirmation (the last photo of a marker nobody checked in at: plain wording)
await grid().first().click(); await page.waitForSelector('.mp-viewer');
await page.locator('.mp-viewer-bar button.danger').click();
ok(/Delete this photo for everyone\?/.test(await page.locator('.mp-viewer > .mp-viewer-meta').textContent()), 'deleting asks first');
await page.keyboard.press('Escape'); ok(await page.locator('.mp-viewer').count() === 1, 'Escape cancels the confirmation without closing the viewer');
await page.locator('.mp-viewer-bar button.danger').click();
await page.locator('.mp-viewer > .mp-viewer-meta button.danger').click();
await page.waitForFunction(() => !document.querySelector('.mp-viewer'));
ok((await summary()) === 'Photos (0/5)' && (await grid().count()) === 0 && objects.size === 0, 'confirmed: the photo is gone from the gallery and its object is deleted');

// ---- the five-photo limit in the UI
for (let i = 0; i < 5; i++) await upload(1200 + i * 10, 900);
ok((await summary()) === 'Photos (5/5)' && !(await page.locator('#mpbox .mp-actions button', { hasText: 'Add photo' }).isVisible()), 'at five photos the Add photo button is gone');
ok(/5 photos/.test(await page.locator('#mpbox .mp-status').first().textContent()), 'and the status explains why');
// ---- a member reads, cannot delete the owner's photos
await page.evaluate(() => { window.__unmount(); window.__who = 'tB'; });
await mount(M1); await page.locator('#mpbox summary').first().click(); await page.waitForSelector('#mpbox .mp-thumb');
ok((await grid().count()) === 5 && /by Alex/.test(await grid().first().getAttribute('aria-label')), 'a joined member sees the shared gallery with the uploader named');
await grid().first().click(); await page.waitForSelector('.mp-viewer');
ok(await page.locator('.mp-viewer-bar button.danger').isHidden(), 'a member cannot delete someone else\'s photo (no Delete button)');
await page.keyboard.press('Escape');
// ---- a stranger signed in but not in the trip
await page.evaluate(() => { window.__unmount(); window.__who = 'tC'; });
await mount(M1); await page.locator('#mpbox summary').first().click(); await page.waitForSelector('#mpbox .mp-status.err');
ok(/not available to you/.test(await page.locator('#mpbox .mp-status').first().textContent()) && (await grid().count()) === 0 && (await page.locator('#mpbox .mp-status').first().getAttribute('role')) === 'alert', 'a stranger gets an alert and no photos');
// ---- Home gallery: owner only, no XP wording
await page.evaluate(() => { window.__unmount(); window.__who = 'tA'; });
await mount({ id: 'home1', type: 'residence', name: 'Home' });
ok(await page.locator('#mpbox details.mp').getAttribute('data-scope') === 'home', 'a Home marker gets the private scope');
await page.locator('#mpbox summary').first().click(); await page.waitForSelector('#mpbox .mp-actions');
await upload(1000, 1000);
const homeHelp = await page.locator('#mpbox .mp-help').textContent();
ok((await summary()) === 'Photos (1/5)' && /Only you can see/.test(homeHelp) && !/\+\d+ XP|check-in/i.test(await page.locator('#mpbox .mp-body').textContent()), 'Home: owner-only wording and no XP or check-in affordance');
ok(log.fn.filter((x) => x.scope === 'home').length === 1, 'the Home upload used the home scope');
await page.evaluate(() => { window.__unmount(); window.__who = 'tB'; });
await mount({ id: 'home1', type: 'residence', name: 'Home' }); await page.locator('#mpbox summary').first().click(); await page.waitForFunction(() => /Photos \(0\/5\)/.test(document.querySelector('#mpbox summary').textContent));
ok((await grid().count()) === 0, 'another person with the same Home marker id sees nothing');
// ---- bad files
await page.evaluate(() => { window.__unmount(); window.__who = 'tA'; });
await mount({ id: 'home2', type: 'residence', name: 'Home 2' }); await page.locator('#mpbox summary').first().click(); await page.waitForSelector('#mpbox .mp-actions');
await page.evaluate(async () => window.__pick(new File([new Uint8Array(300)], 'a.gif', { type: 'image/gif' })));
await page.waitForSelector('#mpbox .mp-status.err');
ok(/Only JPEG, PNG and WebP/.test(await page.locator('#mpbox .mp-status').first().textContent()), 'a GIF is refused with a clear message');
await page.evaluate(async () => window.__pick(new File([new Uint8Array(2000)], 'IMG.heic', { type: 'image/heic' })));
await page.waitForFunction(() => /HEIC/.test(document.querySelector('#mpbox .mp-status')?.textContent || ''));
ok(true, 'an undecodable HEIC gets the HEIC message');

// ---- shared check-in hook
await page.evaluate(() => { window.__unmount(); window.__who = 'tB'; });
const hook = await page.evaluate(async () => {
  const h = window.__mp.hook(); const item = { id: 'm2', type: 'photo', name: 'M2', tripId: '5a1c0000-0000-4000-8000-000000000001', isSub: true };
  await window.__mp.enabled();
  const handles = h.handles(item);
  const r = await h.record(item, { lat: 30.5, lon: 114.3, accuracy: 10, t: Date.now() });
  return { handles, r, done: h.done('m2'), toast: window.__toasts.at(-1) };
});
ok(hook.handles && hook.r.ok && hook.done && /Checked in/.test(hook.toast) && /once this marker has a photo|\+/.test(hook.toast), 'the shared check-in hook records on the server and reports the XP state');
const hook2 = await page.evaluate(async () => { const r = await window.__mp.hook().record({ id: 'm2', type: 'photo', name: 'M2', tripId: '5a1c0000-0000-4000-8000-000000000001' }, { lat: 30.5, lon: 114.3, accuracy: 10, t: Date.now() }); return r; });
ok(hook2.ok === true, 'recording again is answered as already checked in (permanent, idempotent)');
const far = await page.evaluate(async () => window.__mp.hook().record({ id: 'm3', type: 'photo', name: 'M3', tripId: '5a1c0000-0000-4000-8000-000000000001' }, { lat: 31.5, lon: 114.3, accuracy: 10, t: Date.now() }));
ok(far.ok === false && /too far/.test(far.message), 'a check-in from too far is refused with a clear message');
await mount(M1 && { id: 'm2', type: 'photo', name: 'M2', tripId: T1, isSub: true });
await page.locator('#mpbox summary').first().click(); await page.waitForSelector('#mpbox .mp-roster');
ok(/Party check-ins \(1\)/.test(await page.locator('#mpbox .mp-sub').textContent()) && /Bea \(you\)/.test(await page.locator('#mpbox .mp-roster').textContent()) && !/30\.5|114\.3/.test(await page.locator('#mpbox').textContent()), 'the roster lists who checked in, with times and no positions');

// ---- a shared check-in has no Clear / Undo; a private one keeps it (checkin-ui.js with the journal's hook)
const clearRules = await page.evaluate(async () => {
  const { createCheckin, checkinStamp } = await import('/src/checkin-ui.js');
  const T = '5a1c0000-0000-4000-8000-000000000001';
  const items = { s1: { id: 's1', type: 'photo', name: 'Shared', tripId: T, checkin: { at: new Date().toISOString(), lat: 1, lon: 1 } }, p1: { id: 'p1', type: 'photo', name: 'Private', checkin: { at: new Date().toISOString(), lat: 1, lon: 1 } } };
  const store = { get: (id) => items[id], update: (id, patch) => { items[id] = { ...items[id], ...patch }; return { item: items[id] }; }, getTrip: () => null };
  const cin = createCheckin({ store, panel: { isOpen: () => false, getTab: () => '', onChange() {} }, toast() {} });
  cin.setShared({ handles: (it) => it.tripId === T, done: (id) => id === 's1', record: async () => ({ ok: true }) });
  const sharedStamp = checkinStamp({ cin, store, id: 's1' }), privateStamp = checkinStamp({ cin, store, id: 'p1' });
  return { sharedHasClear: !!sharedStamp.querySelector('.checkin-clear'), sharedText: sharedStamp.textContent, privateHasClear: !!privateStamp.querySelector('.checkin-clear'), clearShared: cin.clear('s1'), stillThere: !!items.s1.checkin, clearPrivate: cin.clear('p1'), gone: !items.p1.checkin };
});
ok(!clearRules.sharedHasClear && /permanent/.test(clearRules.sharedText) && clearRules.clearShared === false && clearRules.stillThere, 'a shared check-in shows no Clear control and cin.clear refuses it');
ok(clearRules.privateHasClear && clearRules.clearPrivate === true && clearRules.gone, 'a private marker\'s local check-in can still be cleared, unchanged');

// ---- the disclosure never disappears after it is opened. A fresh journal instance per case (its availability answer is cached for a minute).
await page.evaluate(async () => {
  const { createMarkerPhotos } = await import('/src/markerphotos/ui.js');
  window.__fresh = () => { window.__unmount(); return createMarkerPhotos({ getClient: window.__client, store: { getTrip: (id) => (id === '5a1c0000-0000-4000-8000-000000000001' ? { id, shared: { owner: true } } : null) }, toast: (t) => window.__toasts.push(t) }); };
});
// a marker of the same trip with no photos yet (m1 already has five from the cases above)
const M3 = { id: 'm3', type: 'photo', name: 'Marker 3', tripId: T1 };
const rpcCount = (name) => log.rpc.filter((n) => n === name).length;
const visibleDisclosure = () => page.locator('#mpbox details.mp').isVisible();
// (a) the server switch is off: a successful answer, not an error -> an unavailable message, no Retry, the disclosure stays
await S.q("update public.progression_settings set value = 0 where key = 'marker_photos_enabled'");
await page.evaluate(() => { window.__who = 'tA'; window.__mp = window.__fresh(); });
await mount(M3);
const listBefore = rpcCount('list_marker_photos');
await page.locator('#mpbox summary').first().click();
await page.waitForFunction(() => /not available yet/.test(document.querySelector('#mpbox .mp-status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
ok(await visibleDisclosure() && (await page.locator('#mpbox summary').first().isVisible()), 'server switch off: the Photos disclosure is still there after it is opened');
ok(rpcCount('list_marker_photos') === listBefore && (await page.locator('#mpbox .mp-grid li').count()) === 0, 'server switch off: no photo list is requested');
ok(await page.locator('#mpbox .mp-actions').isHidden(), 'server switch off: no Add photo button is offered');
ok((await page.locator('#mpbox .mp-retry').isHidden()) && (await page.locator('#mpbox .mp-status').first().getAttribute('role')) === 'status' && /not available yet/.test(await page.locator('#mpbox .mp-status').first().textContent()), 'server switch off shows "not available yet" as a plain message (not an error) and offers no Retry');
// (b) the availability check fails (network): the disclosure stays, the failure is an alert with a Retry control
await S.q("update public.progression_settings set value = 1 where key = 'marker_photos_enabled'");
failMsg = 'TypeError: Failed to fetch';
await page.evaluate(() => { window.__unmount(); window.__mp = window.__fresh(); });
await mount(M3);
await page.locator('#mpbox summary').first().click();
await page.waitForSelector('#mpbox .mp-status.err', { timeout: 5000 }).catch(() => {});
ok(await visibleDisclosure() && (await page.locator('#mpbox summary').first().isVisible()), 'a failed availability check: the Photos disclosure is still there (it used to disappear)');
ok((await page.locator('#mpbox .mp-status').first().getAttribute('role')) === 'alert' && (await page.locator('#mpbox .mp-retry').isVisible()), 'a failed check shows an alert and a visible Retry control');
// (c) Retry asks the server again (nothing cached as "off") and loads the gallery once the connection is back
const checksBefore = rpcCount('marker_photos_feature');
failMsg = null;
await page.locator('#mpbox .mp-retry').click({ timeout: 3000 }).catch(() => {});
await page.waitForFunction(() => document.querySelector('#mpbox summary')?.textContent === 'Photos (0/5)', null, { timeout: 5000 }).catch(() => {});
ok(rpcCount('marker_photos_feature') === checksBefore + 1, 'Retry makes a new availability request (the failed answer was not cached)');
ok((await page.locator('#mpbox .mp-retry').isHidden()) && (await page.locator('#mpbox .mp-status').first().textContent()) === 'No photos yet.' && (await page.locator('#mpbox .mp-actions button', { hasText: 'Add photo' }).isVisible()), 'after Retry the gallery loads, the Retry control is gone and Add photo is back');
// (c2) the switch goes off while a photo is being uploaded: the server refuses, nothing is saved, the controls go away
await page.evaluate(() => { window.__unmount(); window.__mp = window.__fresh(); });
await mount(M3);
await page.locator('#mpbox summary').first().click();
await page.waitForFunction(() => document.querySelector('#mpbox summary')?.textContent === 'Photos (0/5)', null, { timeout: 5000 }).catch(() => {});
await S.q("update public.progression_settings set value = 0 where key = 'marker_photos_enabled'");
const toastsBefore = await page.evaluate(() => window.__toasts.length);
await page.evaluate(async () => window.__pick(await window.__img(800, 600)));
await page.waitForFunction(() => /not available yet/.test(document.querySelector('#mpbox .mp-status')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
ok(await page.locator('#mpbox .mp-actions').isHidden() && (await page.locator('#mpbox .mp-status').first().getAttribute('role')) === 'status', 'a photo refused because the switch went off: a plain "not available yet", no Add photo button');
ok((await page.locator('#mpbox .mp-grid li').count()) === 0 && (await page.evaluate(() => window.__toasts.length)) === toastsBefore, 'and nothing was saved');
await S.q("update public.progression_settings set value = 1 where key = 'marker_photos_enabled'");
// (d) the server switch is turned off AFTER a successful load: the next open says so instead of hiding the disclosure
await S.q("update public.progression_settings set value = 0 where key = 'marker_photos_enabled'");
await page.evaluate(() => { window.__unmount(); window.__mp = window.__fresh(); });
await mount(M3);
await page.locator('#mpbox summary').first().click();
await page.waitForFunction(() => /not available yet/.test(document.querySelector('#mpbox .mp-status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
ok(await visibleDisclosure(), 'switched off after use: the disclosure stays and says photos are not available');
await S.q("update public.progression_settings set value = 1 where key = 'marker_photos_enabled'");
await page.evaluate(() => { window.__unmount(); window.__who = 'tA'; window.__mp = window.__fresh(); });

// ---- layout at 320 / 375 / 768, dark theme
for (const [w, h] of [[320, 640], [375, 800], [768, 900]]) {
  await page.setViewportSize({ width: w, height: h });
  await page.evaluate(() => { window.__unmount(); window.__who = 'tA'; });
  await mount(M1); await page.locator('#mpbox summary').first().click(); await page.waitForSelector('#mpbox .mp-thumb');
  const m = await page.evaluate(() => { const b = document.getElementById('mpbox'); const cells = [...b.querySelectorAll('.mp-grid li')].map((l) => l.getBoundingClientRect().left).filter((v, i, a) => a.indexOf(v) === i).length; const btns = [...b.querySelectorAll('button, summary')].filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect().height); return { overflow: b.scrollWidth > b.clientWidth + 1, cols: cells, minH: Math.min(...btns) }; });
  ok(!m.overflow && m.cols >= 2 && m.minH >= 43, `${w} px: no horizontal overflow, ${m.cols} thumbnail columns, controls >= 44 px (${m.minH.toFixed(0)})`);
  await page.screenshot({ path: OUT + `gallery-${w}.png` });
}
await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
const dark = await page.evaluate(() => getComputedStyle(document.querySelector('#mpbox details.mp')).backgroundColor);
await page.screenshot({ path: OUT + 'gallery-dark.png' });
await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
const light = await page.evaluate(() => getComputedStyle(document.querySelector('#mpbox details.mp')).backgroundColor);
ok(dark !== light, `the gallery follows the light/dark tokens (${light} / ${dark})`);
ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors[0] : ''));
await browser.close();
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
