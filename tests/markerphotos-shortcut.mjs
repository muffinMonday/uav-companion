// The photo shortcut under the marker's action row and the compact photo viewer, in a REAL browser (Chromium; emulated phone widths). Same harness as markerphotos-ui.mjs: the REAL database
// functions (PGlite) and the REAL Edge Function handlers; the journal module runs on the app's own page and styles.
// Needs the app served with VITE_MARKER_PHOTOS=1 on http://localhost:5173. Screenshots: tests/out/markerphotos-shortcut/.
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
const OUT = fileURLToPath(new URL('./out/markerphotos-shortcut/', import.meta.url)); fs.mkdirSync(OUT, { recursive: true });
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
let failPhoto = false; // when set, every photo download answers 404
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
  if (failPhoto && name === 'marker-photo' && rq.method() === 'GET') { log.fn.push({ name, method: 'GET', failed: true }); return route.fulfill({ status: 404, body: '{}' }); }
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
  window.__mountShort = (item) => { const box = document.createElement('div'); box.id = 'mpbox'; box.style.cssText = 'position:fixed;inset:0;overflow:auto;background:var(--bg);padding:12px;z-index:1500'; document.body.append(box); const s = window.__mp.section(item); const sh = window.__mp.shortcut(s); if (sh) box.append(sh); box.append(s); return !!sh; };
  window.__pickShort = async (file) => { const inp = document.querySelector('#mpbox details.mp input.mp-file'); const dt = new DataTransfer(); dt.items.add(file); inp.files = dt.files; inp.dispatchEvent(new Event('change')); };
  window.__unmount = () => document.getElementById('mpbox')?.remove();
});
const mount = (item) => page.evaluate((i) => { window.__mount(i); return true; }, item);
const M1 = { id: 'm1', type: 'photo', name: 'Marker 1', tripId: T1 };
const upload = async (w = 4000, h = 3000) => { const had = await page.locator('#mpbox .mp-thumb').count(); await page.evaluate(async ([w, h]) => window.__pick(await window.__img(w, h)), [w, h]); await page.waitForFunction(() => !document.querySelector('#mpbox .mp-status')?.textContent.match(/Optimizing|Uploading/), null, { timeout: 15000 }).catch(async (e) => { console.log('STUCK', await page.locator('#mpbox .mp-status').first().textContent(), JSON.stringify(log.fn.slice(-3)), errors.slice(0, 3)); throw e; });
  await page.waitForFunction((n) => document.querySelectorAll('#mpbox .mp-thumb').length > n || document.querySelector('#mpbox .mp-status.err'), had, { timeout: 15000 }); };
const grid = () => page.locator('#mpbox .mp-thumb');
const thumb = (i = 0) => page.locator('#mpbox .mp-thumb').nth(i); // a photo in the journal: a tap opens the full-screen viewer
const openJournal = async () => { if (!(await page.locator('#mpbox details.mp').evaluate((d) => d.open))) { await btn().click(); await page.waitForSelector('#mpbox details.mp[open]'); } }; // the shortcut is the only way in
const summary = () => page.locator('#mpbox summary').first().textContent();
await page.evaluate(async () => {
  const { createMarkerPhotos } = await import('/src/markerphotos/ui.js');
  window.__fresh = () => { window.__unmount(); return createMarkerPhotos({ getClient: window.__client, store: { getTrip: (id) => (id === '5a1c0000-0000-4000-8000-000000000001' ? { id, shared: { owner: true } } : null) }, toast: (t) => window.__toasts.push(t) }); };
});
// one client object per person, as the app has (a new object on every call would reset the journal's caches each time)
await page.evaluate(() => { const make = window.__client, byWho = new Map(); window.__client = () => { if (!byWho.has(window.__who)) byWho.set(window.__who, make()); return byWho.get(window.__who); }; window.__mp = window.__fresh(); });
const mountShort = (item) => page.evaluate((i) => window.__mountShort(i), item);
const T1M = (id, extra = {}) => ({ id, type: 'photo', name: 'Marker ' + id, tripId: T1, ...extra });
const count = (name) => log.rpc.filter((n) => n === name).length;
const gets = () => log.fn.filter((x) => x.name === 'marker-photo' && x.method === 'GET').length;
const btn = () => page.locator('#mpbox .mp-short-btn');
const settle = async () => { await page.waitForFunction(() => { const b = document.querySelector('#mpbox .mp-short-btn'); return b && b.getAttribute('aria-busy') !== 'true'; }, null, { timeout: 8000 }); };
const mode = () => btn().getAttribute('data-mode');
const texts = () => page.evaluate(() => ({ title: document.querySelector('#mpbox .mp-short-title')?.textContent, sub: document.querySelector('#mpbox .mp-short-sub')?.textContent, label: document.querySelector('#mpbox .mp-short-btn')?.getAttribute('aria-label') }));
const uploadVia = async (w = 1200, h = 900) => { await page.evaluate(async ([w, h]) => window.__pickShort(await window.__img(w, h)), [w, h]); await page.waitForFunction(() => !document.querySelector('#mpbox .mp-short-note') || document.querySelector('#mpbox .mp-short-note').hidden || document.querySelector('#mpbox .mp-short-note').classList.contains('err'), null, { timeout: 15000 }); await page.waitForFunction(() => document.querySelector('#mpbox .mp-short-btn')?.getAttribute('data-mode') !== 'add', null, { timeout: 15000 }); };

// ---- zero photos: "Add photo", one metadata request, no image request, the gallery stays collapsed
await page.evaluate(() => { window.__who = 'tA'; });
const f0 = log.fn.length;
ok(await mountShort(T1M('m3')), 'a marker of a shared trip gets a shortcut');
await settle();
ok((await mode()) === 'add' && (await texts()).title === 'Add photo' && (await texts()).sub === 'No photos yet · party check-ins', 'no photos: the shortcut says Add photo and where the check-ins are');
ok(count('list_marker_photos') === 1 && log.fn.length === f0, 'one metadata request for the marker and no image request');
ok(!(await page.locator('#mpbox details.mp').first().evaluate((d) => d.open)) && (await summary()) === 'Photos', 'the Photos disclosure stays collapsed');
ok(await page.evaluate(() => { const g = document.querySelector('#mpbox .mp-short'), d = document.querySelector('#mpbox details.mp'); return !!(g.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING); }), 'the shortcut comes before the disclosure');
const sb = await btn().boundingBox();
ok(sb.height >= 44 && sb.width >= 200, `the whole shortcut is one big target (${Math.round(sb.width)}x${Math.round(sb.height)})`);
await btn().click(); await page.waitForSelector('#mpbox details.mp[open]');
await page.waitForFunction(() => document.querySelector('#mpbox .mp-short-btn')?.getAttribute('aria-expanded') === 'true', null, { timeout: 5000 }).catch(() => {});
ok(await btn().getAttribute('aria-expanded') === 'true' && (await btn().getAttribute('aria-controls')) === (await page.locator('#mpbox details.mp').getAttribute('id')), 'one tap on the shortcut opens the journal beneath it (aria-expanded, aria-controls)');
ok((await page.locator('#mpbox details.mp .mp-help summary').textContent()) === 'How photos and XP work' && /Party check-ins/.test(await page.locator('#mpbox details.mp').textContent()), 'the journal holds the party check-ins and the explanation');
ok(await page.evaluate(() => { const s = document.querySelector('#mpbox .mp-short'), j = document.querySelector('#mpbox details.mp'); return s.nextElementSibling === j; }), 'the journal opens directly beneath the shortcut (no second entry point below)');
await page.screenshot({ path: OUT + 'journal-375-open.png' });
const chooser = page.waitForEvent('filechooser', { timeout: 5000 });
await page.locator('#mpbox .mp-actions button', { hasText: 'Add photo' }).click();
await chooser.then(() => ok(true, 'Add photo in the journal opens the picker'), () => ok(false, 'Add photo in the journal opens the picker'));
// ---- the upload through the shortcut: its own message, then the thumbnail
await uploadVia(1600, 1200);
await page.waitForSelector('#mpbox .mp-short-thumb[data-state=loaded]', { timeout: 10000 });
ok((await mode()) === 'view' && (await texts()).title === 'Photos (1)' && (await texts()).sub === 'View, add and check in', 'after the upload the shortcut shows Photos (1) and the journal wording');
ok((await summary()) === 'Photos (1/5)', 'the gallery below was updated by the same upload');
ok(await page.evaluate(() => { const i = document.querySelector('#mpbox .mp-short-thumb img'); return i.classList.contains('is-ready') && i.naturalWidth > 0 && getComputedStyle(i).objectFit === 'cover'; }), 'the thumbnail is revealed only once decoded, a square crop');
ok(gets() === 1, `only the one preview image was downloaded (${gets()})`);
await page.screenshot({ path: OUT + 'shortcut-375-one.png' });

// ---- caching: the same marker again within a moment asks for nothing
const l0 = count('list_marker_photos'), g0 = gets();
await page.evaluate(() => window.__unmount()); await mountShort(T1M('m3')); await settle();
await page.waitForSelector('#mpbox .mp-short-thumb[data-state=loaded]', { timeout: 8000 });
ok(count('list_marker_photos') === l0 && gets() === g0, 'a redraw of the window reuses the cached list and the downloaded preview (no new request)');

// ---- one photo: the shortcut opens the journal, a tap on its thumbnail opens the viewer; navigation hidden; metadata line; focus comes back
await openJournal(); await thumb(0).click();
await page.waitForSelector('.mp-viewer');
const v1 = await page.evaluate(() => {
  const o = document.querySelector('.mp-viewer'), q = (s) => o.querySelector(s), r = (e) => e.getBoundingClientRect();
  return { navHidden: q('.mp-viewer-nav').hidden || getComputedStyle(q('.mp-viewer-nav')).display === 'none', info: q('.mp-viewer-info').textContent, del: !q('button.danger').hidden, fit: getComputedStyle(q('img')).objectFit, focus: document.activeElement.getAttribute('aria-label'),
    barBottom: r(q('.mp-viewer-bar')).bottom, stageTop: r(q('.mp-viewer-stage')).top, infoTop: r(q('.mp-viewer-info')).top, stageBottom: r(q('.mp-viewer-stage')).bottom };
});
ok(v1.navHidden, 'a single photo: no previous / next controls');
ok(/Alex · \d{1,2} \w{3} \d{4}/.test(v1.info) || /Alex · \w{3} \d{1,2}, \d{4}/.test(v1.info) || /Alex/.test(v1.info) && /\d{4}/.test(v1.info), `the uploader and the date sit on their own line (${v1.info})`);
ok(v1.fit === 'contain' && v1.del && v1.focus === 'Close photo viewer', 'the whole photo (contain), Delete for its owner, focus in the dialog');
ok(v1.stageTop >= v1.barBottom - 0.5 && v1.infoTop >= v1.stageBottom - 0.5, 'the toolbar and the metadata line are outside the photo area (they never cover it)');
await page.waitForFunction(() => document.querySelector('.mp-viewer-stage')?.dataset.state === 'ready');
await page.screenshot({ path: OUT + 'viewer-375-one.png' });
await page.keyboard.press('Escape');
ok(!(await page.locator('.mp-viewer').count()) && await page.evaluate(() => document.activeElement?.classList.contains('mp-thumb')), 'Escape closes the viewer and puts the focus back on the photo thumbnail');

// ---- five photos: preview of the first only; the viewer opens at 1 / 5 with compact controls
await page.evaluate(() => window.__unmount());
await mountShort(T1M('m1')); await settle();
for (let i = 0; i < 5; i++) { const had = await page.locator('#mpbox .mp-thumb').count(); await page.evaluate(() => { document.querySelector('#mpbox details.mp').open = true; }); await page.waitForSelector('#mpbox .mp-actions', { state: 'visible' }); await upload(1200 + i * 10, 900); void had; }
await page.evaluate(() => { document.querySelector('#mpbox details.mp').open = false; });
await page.evaluate(() => window.__unmount());
const gBefore = gets();
await mountShort(T1M('m1')); await settle();
await page.waitForSelector('#mpbox .mp-short-thumb[data-state=loaded]', { timeout: 10000 });
ok((await texts()).title === 'Photos (5)' && (await texts()).sub === 'View, add and check in', 'five photos: Photos (5) and the journal wording');
ok(gets() - gBefore <= 1, `five photos: at most the first photo's preview is requested for the shortcut (${gets() - gBefore})`);
await openJournal(); await thumb(0).click(); await page.waitForSelector('.mp-viewer');
const v5 =await page.evaluate(() => {
  const o = document.querySelector('.mp-viewer'), q = (s) => o.querySelector(s), r = (e) => e.getBoundingClientRect();
  const bs = [...o.querySelectorAll('.mp-viewer-bar button')].filter((b) => !b.hidden).map((b) => ({ l: b.getAttribute('aria-label'), w: Math.round(r(b).width), h: Math.round(r(b).height), icon: !!b.querySelector('svg'), text: b.textContent.trim() }));
  return { pos: q('.mp-viewer-pos').textContent, posLabel: q('.mp-viewer-pos').getAttribute('aria-label'), bs, prevOff: o.querySelector('button[aria-label="Previous photo"]').disabled, barH: Math.round(r(q('.mp-viewer-bar')).height) };
});
ok(v5.pos === '1 / 5' && v5.posLabel === 'Photo 1 of 5' && v5.prevOff, `the position reads 1 / 5 beside the navigation and Previous is disabled (${v5.pos})`);
ok(v5.bs.map((b) => b.l).join('|') === 'Previous photo|Next photo|Delete photo|Close photo viewer', `icon buttons: ${v5.bs.map((b) => b.l).join('|')}`);
ok(v5.bs.every((b) => b.icon && b.text === '' && b.w >= 44 && b.h >= 44), `every control is an icon with a 44 x 44 px target (${v5.bs.map((b) => b.w + 'x' + b.h).join(', ')})`);
ok(v5.barH <= 56, `the toolbar is compact (${v5.barH} px)`);
await page.waitForFunction(() => document.querySelector('.mp-viewer-stage')?.dataset.state === 'ready');
const imgReq = gets();
await page.locator('.mp-viewer button[aria-label="Next photo"]').click();
await page.waitForFunction(() => document.querySelector('.mp-viewer-pos').textContent === '2 / 5');
await page.keyboard.press('ArrowRight'); await page.waitForFunction(() => document.querySelector('.mp-viewer-pos').textContent === '3 / 5');
await page.keyboard.press('ArrowLeft'); await page.waitForFunction(() => document.querySelector('.mp-viewer-pos').textContent === '2 / 5');
ok(true, 'Next, ArrowRight and ArrowLeft move through the photos');
for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
await page.waitForFunction(() => document.querySelector('.mp-viewer-pos').textContent === '5 / 5');
ok(await page.locator('.mp-viewer button[aria-label="Next photo"]').isDisabled() && await page.evaluate(() => document.querySelector('.mp-viewer').contains(document.activeElement)), 'at 5 / 5 Next is disabled and the focus stays inside the viewer');
await page.waitForFunction(() => document.querySelector('.mp-viewer-stage')?.dataset.state === 'ready');
const before = gets();
await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(500);
ok(gets() === before, 'moving back to a photo already shown makes no second download (one request per photo)');
void imgReq;
await page.screenshot({ path: OUT + 'viewer-375-five.png' });
await page.keyboard.press('Escape');

// ---- loading and error states of the viewer image
failPhoto = true;
await page.evaluate(() => { window.__who = 'tB'; window.__mp.forget?.(0); });
await page.evaluate(() => window.__unmount());
await page.evaluate(() => { window.__mp = window.__fresh(); });
await mountShort(T1M('m1')); await settle();
await page.waitForSelector('#mpbox .mp-short-thumb[data-state=failed]', { timeout: 10000 });
ok(true, 'the preview that cannot be downloaded shows its failed state, not a broken image');
await openJournal();
await thumb(0).click(); // a photo that cannot be downloaded: its tap retries it (the thumbnail's own Retry), it does not open the viewer
await page.waitForTimeout(600);
ok(!(await page.locator('.mp-viewer').count()) && (await thumb(0).getAttribute('data-state')) === 'failed', 'a tap on a photo that cannot be downloaded retries it instead of opening the viewer');
failPhoto = false;
await thumb(0).click();
await page.waitForSelector('#mpbox .mp-thumb[data-state=loaded]', { timeout: 8000 });
await thumb(0).click(); await page.waitForSelector('.mp-viewer');
await page.waitForFunction(() => document.querySelector('.mp-viewer-stage')?.dataset.state === 'ready', null, { timeout: 8000 });
ok(true, 'after Retry the photo opens in the viewer');
ok(await page.locator('.mp-viewer button.danger').isHidden(), 'a member cannot delete the owner\'s photo (no trash icon)');
await page.keyboard.press('Escape');

// ---- a stranger: nothing is offered and no image is requested
await page.evaluate(() => { window.__unmount(); window.__who = 'tC'; window.__mp = window.__fresh(); });
const gs = gets();
await mountShort(T1M('m1'));
await page.waitForFunction(() => document.querySelector('#mpbox .mp-short')?.hidden, null, { timeout: 8000 });
ok(gets() === gs, 'not a member of the trip: the shortcut is hidden and nothing is downloaded');

// ---- the metadata request fails: a retry state; Retry works
await page.evaluate(() => { window.__unmount(); window.__who = 'tA'; window.__mp = window.__fresh(); });
failMsg = 'TypeError: Failed to fetch';
await mountShort(T1M('m1'));
await page.waitForFunction(() => document.querySelector('#mpbox .mp-short-btn')?.getAttribute('data-mode') === 'error', null, { timeout: 8000 });
ok((await texts()).title === 'Photos unavailable' && /retry/i.test((await texts()).sub), 'a failed request shows Photos unavailable and a way to retry');
failMsg = null;
await btn().click();
await page.waitForFunction(() => document.querySelector('#mpbox .mp-short-btn')?.getAttribute('data-mode') === 'view', null, { timeout: 8000 });
ok((await texts()).title === 'Photos (5)', 'Retry loads the list');

// ---- the server switch is off: a quiet, non-interactive line
await S.q("update public.progression_settings set value = 0 where key = 'marker_photos_enabled'");
await page.evaluate(() => { window.__unmount(); window.__mp = window.__fresh(); });
await mountShort(T1M('m1'));
await page.waitForFunction(() => document.querySelector('#mpbox .mp-short-btn')?.getAttribute('data-mode') === 'off', null, { timeout: 8000 });
ok(await btn().getAttribute('aria-disabled') === 'true' && /Not available yet/.test((await texts()).sub), 'switch off: "Not available yet", not tappable');
await S.q("update public.progression_settings set value = 1 where key = 'marker_photos_enabled'");

// ---- a Home marker: the private gallery has the shortcut too (add, no XP wording)
await page.evaluate(() => { window.__unmount(); window.__mp = window.__fresh(); });
await mountShort({ id: 'home9', type: 'residence', name: 'Home' }); await settle();
ok((await mode()) === 'add' && !/XP|check-in/i.test(await page.locator('#mpbox .mp-short').innerText()), 'a Home marker: Add photo, owner-only, no XP wording');
// a marker that is not in a shared trip gets none
await page.evaluate(() => window.__unmount());
ok(!(await mountShort({ id: 'solo', type: 'photo', name: 'Solo' })) && (await page.locator('#mpbox .mp-short').count()) === 0, 'a private marker outside any shared trip has no shortcut');

// ---- deleting the last photo from a viewer opened by the shortcut puts the shortcut back to Add photo
await page.evaluate(() => { window.__unmount(); window.__mp = window.__fresh(); });
await mountShort(T1M('m3')); await settle();
await page.waitForSelector('#mpbox .mp-short-thumb[data-state=loaded]', { timeout: 8000 });
await openJournal(); await thumb(0).click(); await page.waitForSelector('.mp-viewer');
await page.locator('.mp-viewer button.danger').click();
ok(/Delete (this|the last) photo/.test(await page.locator('.mp-viewer > .mp-viewer-meta').textContent()), 'deleting asks for confirmation first (also when opened from the shortcut)');
await page.locator('.mp-viewer > .mp-viewer-meta button.danger').click();
await page.waitForFunction(() => !document.querySelector('.mp-viewer'), null, { timeout: 8000 });
await page.waitForFunction(() => document.querySelector('#mpbox .mp-short-btn')?.getAttribute('data-mode') === 'add', null, { timeout: 8000 });
ok((await texts()).title === 'Add photo' && objects.size >= 0, 'after the last photo is deleted the shortcut offers Add photo again');

// ---- layout at 320, 375, 768 and desktop widths: no horizontal overflow, text not clipped
for (const w of [320, 375, 768, 1280]) {
  await page.setViewportSize({ width: w, height: 800 });
  await page.evaluate(() => { window.__unmount(); window.__mp = window.__fresh(); });
  await mountShort(T1M('m1')); await settle(); await page.waitForTimeout(300);
  const g = await page.evaluate(() => { const b = document.querySelector('#mpbox .mp-short-btn'), r = b.getBoundingClientRect(), t = b.querySelector('.mp-short-text'); return { over: document.documentElement.scrollWidth > innerWidth + 1, inside: r.right <= innerWidth && r.left >= 0, clip: t.scrollWidth > t.clientWidth + 1, h: Math.round(r.height) }; });
  ok(!g.over && g.inside && !g.clip && g.h <= 70, `${w}px: the shortcut fits (${g.h} px high)`);
  await page.evaluate(() => { document.querySelector('#mpbox .mp-short-btn').click(); }); await page.waitForSelector('#mpbox details.mp[open]');
  await page.evaluate(() => { document.querySelector('#mpbox .mp-thumb').click(); }); await page.waitForSelector('.mp-viewer');
  await page.waitForFunction(() => document.querySelector('.mp-viewer-stage')?.dataset.state === 'ready', null, { timeout: 8000 });
  const vg = await page.evaluate(() => { const o = document.querySelector('.mp-viewer'), r = (e) => e.getBoundingClientRect(), i = o.querySelector('img'), s = o.querySelector('.mp-viewer-stage'); return { barOk: [...o.querySelectorAll('.mp-viewer-bar button')].filter((b) => !b.hidden).every((b) => r(b).right <= innerWidth && r(b).left >= 0), imgInside: r(i).left >= r(s).left - 1 && r(i).right <= r(s).right + 1 && r(i).top >= r(s).top - 1 && r(i).bottom <= r(s).bottom + 1, over: document.documentElement.scrollWidth > innerWidth + 1 }; });
  ok(vg.barOk && vg.imgInside && !vg.over, `${w}px: the viewer toolbar fits and the photo stays whole inside its area`);
  if (w === 320) await page.screenshot({ path: OUT + 'viewer-320.png' });
  await page.keyboard.press('Escape');
}

ok(errors.length === 0, 'no page errors ' + errors.slice(0, 2).join('|'));
await browser.close();
process.exit(fails ? 1 : 0);
