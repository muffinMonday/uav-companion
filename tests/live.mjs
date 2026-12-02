// Live locations in the browser: the switch in Party Members (off by default), the indicator with its stop button, the party's pins on the map, hiding them,
// a refused permission, and a phone. The real Supabase client talks to a mocked HTTP server whose functions run the real database SQL on PGlite; positions come
// from the browser's emulated geolocation. Two users, two browser contexts.
import { chromium, CHANNEL, LATEST_SEEN } from './lib.mjs';
import { makeDb, as, A, B } from './lib-db.mjs';
import fs from 'node:fs';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);
const errs = [];

const env = fs.readFileSync(new URL('../.env.development.local', import.meta.url), 'utf8');
const URL_ = /VITE_SUPABASE_URL=(\S+)/.exec(env)?.[1];
const REF = new URL(URL_).hostname.split('.')[0];
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const session = (id, email) => {
  const user = { id, email, aud: 'authenticated', role: 'authenticated' };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: id, email, role: 'authenticated', exp })}.sig`, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: exp, user };
};

const db = await makeDb();
let lock = Promise.resolve();
const serial = (fn) => { const r = lock.then(fn, fn); lock = r.catch(() => {}); return r; };
const SETOF = new Set(['list_friends', 'list_blocked', 'list_my_trips', 'list_trip_members', 'list_shared_trip_versions', 'list_invitable_friends', 'list_live_locations', 'list_friend_live_locations']);
const JSONB = new Set(['p_doc']);
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const mockFor = (uid) => async (route) => {
  const req = route.request(), u = new URL(req.url());
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
  const reply = (body, status = 200) => route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (u.pathname.endsWith('/rest/v1/user_data')) return reply([]);
  const m = /\/rest\/v1\/rpc\/(\w+)/.exec(u.pathname);
  if (!m) return reply({ message: 'not mocked: ' + u.pathname }, 404);
  const fn = m[1];
  if (fn === 'save_user_data') return reply({ status: 'ok', rev: 1 }); // the personal cloud copy is not what this suite tests
  const args = req.postData() ? JSON.parse(req.postData()) : {};
  const names = Object.keys(args);
  const call = `public.${fn}(${names.map((n, i) => `${n} => $${i + 1}${JSONB.has(n) ? '::jsonb' : ''}`).join(', ')})`;
  const sql = SETOF.has(fn) ? `select to_jsonb(t) as j from ${call} t` : `select ${call} as j`;
  try {
    const rows = await serial(() => as(db, uid, sql, names.map((n) => (JSONB.has(n) ? JSON.stringify(args[n]) : args[n]))));
    return reply(SETOF.has(fn) ? rows.map((r) => r.j) : rows[0].j);
  } catch (e) { return reply({ message: String(e.message || e), code: 'P0001' }, 400); }
};

// the shared trip, set up in the database: Alex owns it, Bea is a party member
const one = async (uid, sql, params = []) => (await as(db, uid, `select ${sql} as r`, params))[0].r;
await one(A, 'public.ensure_profile($1)', ['Alex']); await one(B, 'public.ensure_profile($1)', ['Bea']);
const fr = await one(A, 'public.request_friend($1)', [(await one(B, 'public.ensure_profile()')).friend_code]); await one(B, 'public.respond_friend($1, true)', [fr.id]);
const TRIP = '5a1c0000-0000-4000-8000-0000000000f1';
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const trip = { id: TRIP, name: 'Hubei spring', startDate: day(1), endDate: day(10), color: '#e91e63', created: '2026-01-01T00:00:00.000Z' };
await one(A, 'public.share_trip($1::jsonb)', [JSON.stringify({ v: 1, trip, items: [] })]);
await one(A, 'public.invite_to_trip($1, $2)', [TRIP, (await as(db, A, 'select * from public.list_friends()'))[0].id]); await one(B, 'public.respond_trip_invite($1, true)', [TRIP]);
await db.query(`select public.award_xp($1, 350, 'attendance', 'session:s1')`, [A]); // Alex is a Cadet (350 XP) for the rank ring checks
const rowOf = async (uid) => (await db.query(`select * from public.live_locations where user_id = '${uid}'`)).rows[0];

const b = await chromium.launch({ channel: CHANNEL });
async function open(who, { vp = { width: 1300, height: 900 }, mobile = false, geo = null, local = false } = {}) {
  const [uid, email] = who === 'a' ? [A, 'a@example.test'] : [B, 'b@example.test'];
  const ctx = await b.newContext({ viewport: vp, hasTouch: mobile, isMobile: mobile, ...(geo && { permissions: ['geolocation'], geolocation: geo }) });
  await ctx.route(new RegExp('^' + URL_.replace(/[.]/g, '\\.') + '/'), mockFor(uid));
  await ctx.addInitScript(([ref, sess, tr, seen]) => {
    if (sessionStorage.__seeded) return; sessionStorage.__seeded = '1';
    localStorage.setItem('uavzones.v1.dash', JSON.stringify({ v: 1, showOnStart: false, welcomed: true, seen }));
    localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view: { lat: 30.58, lon: 114.33, zoom: 11 }, basemap: 'osm' }));
    if (tr) localStorage.setItem('uavzones.v1.trips', JSON.stringify({ v: 1, trips: [tr] }));
    localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify(sess));
  }, [REF, session(uid, email), local ? trip : null, LATEST_SEEN]);
  const p = await ctx.newPage();
  await p.addLocatorHandler(p.locator('#autoshare-consent'), () => p.locator('#autoshare-later').click()); // the app's own question (it replaced a browser confirm that these tests dismissed)
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::|status of 4|geolocation|Geolocation/.test(m.text()) && errs.push(m.text()));
  await p.goto('http://localhost:5173/', { waitUntil: 'networkidle' }); await p.waitForTimeout(1500);
  return { ctx, p };
}
const wake = (p) => p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const openTripScreen = async (p) => {
  await p.evaluate(() => { if (document.getElementById('panel').hidden) document.querySelector('#dock button[data-tab=trips]').click(); else document.getElementById('tab-trips').click(); });
  await p.waitForSelector('#trips-list .trip-card', { timeout: 15000 });
  await p.click('#trips-list .trip-card >> text=Open'); await p.waitForSelector('#trip-detail:not([hidden])');
  const party = p.locator('#trip-detail .trip-party');
  if (!(await party.evaluate((d) => d.open))) await party.locator('summary').first().click();
  await p.waitForSelector('#party-live'); await p.waitForTimeout(500);
};
const pins = (p) => p.locator('.live-pin');
const pinBox = (p) => p.locator('.live-pin b').first().evaluate((e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y) }; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- both open the trip; sharing is off
const alex = await open('a', { geo: { latitude: 30.55, longitude: 114.31, accuracy: 15 }, local: true });
await openTripScreen(alex.p);
ok(!(await alex.p.isChecked('#party-live')), 'the switch to share my location is off when the app is opened');

// ---------- Party Members settings: one compact row each; the explanations sit behind "?" buttons and open inline, one at a time
{
  const p = alex.p, row = (id) => p.locator(`#trip-detail .party-setting:has(#${id})`);
  const btn = (id) => row(id).locator('.help-btn'), note = (id) => p.locator(`#trip-detail .party-help`).nth(id === 'party-live' ? 0 : 1);
  ok((await p.locator('#trip-detail .party-help').count()) === 2 && await note('party-live').isHidden() && await note('party-map').isHidden(), 'both explanations are folded when the section opens');
  ok(await btn('party-live').getAttribute('aria-expanded') === 'false' && await btn('party-map').getAttribute('aria-expanded') === 'false', 'both ? buttons say aria-expanded=false');
  ok(/Share my location with the party/.test(await btn('party-live').getAttribute('aria-label')) && /Show the party on the map/.test(await btn('party-map').getAttribute('aria-label')), 'each ? button names its setting for screen readers');
  const g = await row('party-live').evaluate((r) => { const n = r.querySelector('.party-setting-name').getBoundingClientRect(), h = r.querySelector('.help-btn').getBoundingClientRect(), t = r.querySelector('input').getBoundingClientRect(); return { n: [n.right, n.top, n.bottom], h: [h.left, h.top, h.bottom, h.width], t: [t.left, t.top, t.bottom], row: r.getBoundingClientRect().height }; });
  ok(g.h[0] >= g.n[0] - 1 && g.h[3] >= 24 && g.t[0] > g.h[0] && Math.min(g.h[2], g.t[2]) > Math.max(g.h[1], g.t[1]) && g.row < 52, `one row: label, ? and toggle on one line (${Math.round(g.row)} px high)`);
  const bb = await btn('party-live').boundingBox();
  ok(await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.classList.contains('help-btn'), [bb.x - 8, bb.y + bb.height / 2]), 'the touch area of the ? button reaches past its 24 px circle (8 px out still hits it)');
  await btn('party-live').click(); await p.waitForTimeout(150);
  ok(await note('party-live').isVisible() && /privacy settings/.test(await note('party-live').textContent()) && /It stops when you close the page, sign out or leave the trip/.test(await note('party-live').textContent()) && await btn('party-live').getAttribute('aria-expanded') === 'true', 'the ? button opens the existing live-location explanation in full, privacy wording included');
  ok(!(await p.isChecked('#party-live')) && await p.locator('#live-chip').isHidden() && !(await rowOf(A)), 'opening the explanation does not switch sharing on');
  await btn('party-map').click(); await p.waitForTimeout(150);
  ok(await note('party-map').isVisible() && await note('party-live').isHidden() && await btn('party-live').getAttribute('aria-expanded') === 'false', 'opening the second explanation closes the first');
  await btn('party-map').click(); await p.waitForTimeout(150);
  ok(await note('party-map').isHidden() && await note('party-live').isHidden(), 'the same button again folds it');
  await btn('party-map').focus(); await p.keyboard.press('Enter'); await p.waitForTimeout(100);
  ok(await note('party-map').isVisible(), 'the keyboard (Enter on the focused ? button) opens it');
  await p.keyboard.press('Space'); await p.waitForTimeout(100);
  ok(await note('party-map').isHidden(), 'and Space folds it');
  await p.uncheck('#party-map'); await p.waitForTimeout(200);
  ok(await note('party-map').isHidden() && !(await p.isChecked('#party-map')), 'a toggle does not open its explanation');
  await btn('party-map').click(); await p.check('#party-map'); await p.waitForTimeout(300);
  ok(await note('party-map').isVisible() && await p.isChecked('#party-map'), 'and a toggle does not close an open explanation either (the section redraws, the choice is kept)');
  await btn('party-map').click(); await btn('party-live').click();
}
ok(await alex.p.locator('#live-chip').isHidden() && !(await rowOf(A)), 'nothing is shown or sent');
const bea = await open('b');
await openTripScreen(bea.p);
ok(await pins(bea.p).count() === 0, 'Bea sees no pins on the map');

// ---------- Alex turns sharing on
await alex.p.check('#party-live'); await alex.p.waitForTimeout(1800);
ok(await alex.p.locator('#trip-detail .party-help').nth(0).isVisible(), 'switching sharing on (the section redraws) left its open explanation open');
await alex.p.locator('#trip-detail .party-setting:has(#party-live) .help-btn').click();
ok(await alex.p.locator('#live-chip').isVisible() && /Sharing your location with “Hubei spring”/.test(await alex.p.textContent('#live-chip')) && await alex.p.locator('#live-chip button').isVisible(), 'an indicator with a Stop button stays on screen while sharing');
ok(/Sharing your location · accurate to about 15 m/.test(await alex.p.textContent('#trip-detail .party-live-status')), 'the section says what is happening: ' + await alex.p.textContent('#trip-detail .party-live-status'));
const chipBox = await alex.p.$eval('#live-chip', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, r: r.right, y: r.y }; });
const panelBox = await alex.p.$eval('#panel', (e) => { const r = e.getBoundingClientRect(); return { x: r.x }; });
ok(chipBox.r <= panelBox.x && chipBox.x >= 60, 'the indicator sits in the free map area, clear of the open panel and of the map controls');
const row = await rowOf(A);
ok(row && Math.abs(row.lat - 30.55) < 1e-6 && Math.abs(row.lon - 114.31) < 1e-6, 'the position reaches the server');

// ---------- Bea sees Alex on the map
await wake(bea.p); await bea.p.waitForSelector('.live-pin', { timeout: 8000 });
ok(await pins(bea.p).count() === 1 && /Alex/.test(await bea.p.textContent('.live-pin span')) && /just now|s ago/.test(await bea.p.textContent('.live-pin span')), 'Bea sees a pin named Alex, with how long ago: ' + await bea.p.textContent('.live-pin span'));
ok(await bea.p.locator('.live-pin b').first().textContent() === 'A', 'carrying his initial');
await bea.p.waitForTimeout(600);
ok(/sharing their location/.test(await bea.p.textContent('#trip-detail .party-list')) && await bea.p.locator('#trip-detail .party-row button:has-text("Show on map")').count() === 1, 'her Party Members row for Alex says he is sharing, with a Show on map button');
await bea.p.click('#trip-detail .party-row button:has-text("Show on map")'); await bea.p.waitForTimeout(900);
ok(await pins(bea.p).count() === 1, 'Show on map works');
await alex.p.waitForTimeout(100);
ok(await alex.p.locator('.live-pin').count() === 0, 'and Alex does not see his own pin');

// ---------- moving
// Bring the pin on screen for Bea and note where it is BEFORE Alex moves: Bea's own polling shows the move within a few seconds, so a position taken afterwards can already be the new one.
await bea.p.evaluate(() => document.getElementById('panel-close').click()).catch(() => {}); await bea.p.waitForTimeout(500);
const before = await pinBox(bea.p);
await sleep(5500);
await alex.ctx.setGeolocation({ latitude: 30.60, longitude: 114.36, accuracy: 9 });
await alex.p.waitForTimeout(2500);
ok(Math.abs((await rowOf(A)).lat - 30.60) < 1e-6, 'when Alex moves the new position is sent');
await wake(bea.p);
await bea.p.waitForFunction(([x, y]) => { const r = document.querySelector('.live-pin b').getBoundingClientRect(); return Math.round(r.x) !== x || Math.round(r.y) !== y; }, [before.x, before.y], { timeout: 8000 }).catch(() => {}); // a condition, not a fixed wait
const after = await pinBox(bea.p);
ok(before.x !== after.x || before.y !== after.y, 'and Bea\'s pin moves (' + JSON.stringify(before) + ' to ' + JSON.stringify(after) + ')');

// ---------- hiding the party on the map
await bea.p.evaluate(() => document.querySelector('#dock button[data-tab=trips]').click()); await bea.p.waitForTimeout(500);
await bea.p.uncheck('#party-map'); await bea.p.waitForTimeout(300);
ok(await pins(bea.p).count() === 0, 'Bea can choose not to see the party on the map');
await bea.p.check('#party-map'); await bea.p.waitForTimeout(300);
ok(await pins(bea.p).count() === 1, 'and bring them back');

// ---------- the rank ring: Alex has 350 XP (Cadet, tier 3); bring his pin on screen first (it moved far away above)
await bea.p.click('#trip-detail .party-row button:has-text("Show on map")'); await bea.p.waitForTimeout(1200);
await bea.p.evaluate(() => document.getElementById('panel-close').click()).catch(() => {}); await bea.p.waitForTimeout(700);
await bea.p.waitForSelector('.live-pin.ranked', { timeout: 8000 });
const ring = await bea.p.$eval('.live-pin b', (e) => { const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), shadow: getComputedStyle(e).boxShadow }; });
ok(await bea.p.getAttribute('.live-pin', 'data-tier') === '3' && (await bea.p.textContent('.live-rank')) === '3', 'the pin for Alex carries a tier badge (3) and is marked as ranked');
ok(ring.w === 28 && ring.h === 28, 'the pin keeps its size: the ring does not change it (' + ring.w + ' x ' + ring.h + ' px)');
ok(ring.shadow.includes('rgb(47, 154, 120)'), 'and a ring in the Cadet colour: ' + ring.shadow.slice(0, 40));
ok(!/350/.test(await bea.p.textContent('.live-pin')) && !/Cadet/.test(await bea.p.textContent('.live-pin')), 'the XP number and rank name are not written on the pin itself');
await bea.p.click('.live-pin b'); await bea.p.waitForSelector('.live-pop .prog-mini', { timeout: 4000 });
const pop = await bea.p.textContent('.live-pop');
ok(/Alex/.test(pop) && /Cadet/.test(pop) && /Tier 3/.test(pop) && /350/.test(pop) && /100 XP to Novice/.test(pop), 'selecting the pin shows name, rank, exact XP and progress: ' + pop.replace(/s+/g, ' ').slice(0, 80));
ok(await bea.p.locator('.live-pop .prog-bar').count() === 1 && await bea.p.locator('.live-pop [data-act]').count() === 0, 'with a progress bar, and no achievements or buttons');
await bea.p.keyboard.press('Escape'); await bea.p.waitForTimeout(200);

// ---------- someone who hides their profile: the pin stays, without a ring (a fresh page has no cached rank)
await db.exec(`update public.profiles set share_profile = false where user_id = '${A}'`);
const bea2 = await open('b'); await openTripScreen(bea2.p); await wake(bea2.p); await bea2.p.waitForSelector('.live-pin', { timeout: 8000 }); await bea2.p.waitForTimeout(800);
ok(await bea2.p.locator('.live-pin').count() === 1 && await bea2.p.locator('.live-pin.ranked').count() === 0 && await bea2.p.locator('.live-rank').count() === 0, 'with the profile switch off, the pin is still there but has no ring or badge');
await bea2.p.click('.live-pin b', { force: true }).catch(() => {}); await bea2.p.waitForTimeout(400);
ok(await bea2.p.locator('.live-pop').count() === 0, 'and selecting it shows no rank');
await bea2.ctx.close();
await db.exec(`update public.profiles set share_profile = true where user_id = '${A}'`);

// ---------- stopping
await alex.p.click('#live-chip button'); await alex.p.waitForTimeout(1200);
ok(await alex.p.locator('#live-chip').isHidden() && !(await alex.p.isChecked('#party-live')) && !(await rowOf(A)), 'the Stop button ends sharing: the indicator goes, the switch is off, the server holds nothing');
await wake(bea.p); await bea.p.waitForTimeout(1200);
ok(await pins(bea.p).count() === 0 && !/sharing their location/.test(await bea.p.textContent('#trip-detail .party-list')), 'and Bea\'s pin and the note disappear');

// ---------- sharing is never resumed by itself
await alex.p.check('#party-live'); await alex.p.waitForTimeout(1500);
ok(!!(await rowOf(A)), 'sharing again');
await alex.p.reload({ waitUntil: 'networkidle' }); await alex.p.waitForTimeout(2500);
await openTripScreen(alex.p);
ok(!(await alex.p.isChecked('#party-live')) && await alex.p.locator('#live-chip').isHidden(), 'after a reload sharing is off again: it is never resumed on its own');
await db.exec(`delete from public.live_locations`);
await alex.ctx.close();

// ---------- location permission refused
const denied = await open('a', { local: true });
await openTripScreen(denied.p);
await denied.p.click('#party-live'); await denied.p.waitForTimeout(2000); // the switch turns itself off again, so it is clicked, not checked
ok(!(await denied.p.isChecked('#party-live')) && /permission was refused/.test(await denied.p.textContent('#toast')) && await denied.p.locator('#live-chip').isHidden(), 'when location permission is refused the switch goes off and a message says why');
ok(!(await rowOf(A)), 'and nothing was sent');
await denied.ctx.close();

// ---------- a phone: the indicator fits beside the rail and the search
const phone = await open('a', { vp: { width: 360, height: 740 }, mobile: true, geo: { latitude: 30.55, longitude: 114.31, accuracy: 15 }, local: true });
await phone.p.tap('#dock button[data-tab=trips]'); await phone.p.waitForSelector('#trips-list .trip-card'); await phone.p.tap('#trips-list .trip-card >> text=Open'); await phone.p.waitForSelector('#party-live', { state: 'attached', timeout: 15000 }).catch(() => {});
const party = phone.p.locator('#trip-detail .trip-party'); if (!(await party.evaluate((d) => d.open))) await party.locator('summary').first().tap();
await phone.p.waitForSelector('#party-live');
{ // a 360 px screen: long labels wrap, never run under the toggle, and the open explanation stays inside the screen
  await phone.p.locator('#trip-detail .party-setting:has(#party-live) .help-btn').tap(); await phone.p.waitForTimeout(150);
  const r = await phone.p.evaluate(() => [...document.querySelectorAll('#trip-detail .party-setting')].map((row) => { const n = row.querySelector('.party-setting-label').getBoundingClientRect(), t = row.querySelector('input').getBoundingClientRect(); return { gap: t.left - n.right, tr: t.right }; }));
  const ex = await phone.p.evaluate(() => { const h = document.querySelector('#trip-detail .party-help').getBoundingClientRect(); return { r: h.right, w: innerWidth, over: document.documentElement.scrollWidth > innerWidth + 1 }; });
  ok(r.every((x) => x.gap >= 0 && x.tr <= 360) && ex.r <= 360 && !ex.over, 'on a 360 px phone the label, ? and toggle do not overlap and nothing runs off the screen');
  await phone.p.locator('#trip-detail .party-setting:has(#party-live) .help-btn').tap();
}
await phone.p.check('#party-live'); await phone.p.waitForTimeout(1500);
await phone.p.tap('#panel-close'); await phone.p.waitForTimeout(600);
const chip = await phone.p.$eval('#live-chip', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, r: r.right, y: r.y, b: r.bottom }; });
const rail = await phone.p.$eval('#dock', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, b: r.bottom }; });
ok(chip.x >= 0 && chip.r <= 360 && (chip.r <= rail.x || chip.b <= rail.y), 'on a 360 px phone the indicator stays on screen and clear of the rail');
await phone.p.tap('#live-chip button'); await phone.p.waitForTimeout(800);
await phone.ctx.close();

await bea.ctx.close();
ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
await b.close();
await db.close();
