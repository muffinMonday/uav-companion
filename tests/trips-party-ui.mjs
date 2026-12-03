// End-to-end browser regression tests for:
//  1. Simplified trip overview cards (upcoming, active, past, private, shared, missing dates/descriptions, compact warnings, More menu)
//  2. Unified Trip Management panel (Party default tab, Trip Funds tab, keyboard nav, tab memory, zero extra requests on tab switch)
//  3. Redesigned compact Party member rows (no inline bio/interests, profile popover, online/offline, 5-member pagination with buttons & swipe & auto-clamp)
//  4. Assistant role & atomic Ownership Transfer via contextual three-dot menu against real PGlite SQL rules.
import { chromium, CHANNEL, LATEST_SEEN } from './lib.mjs';
import { makeDb, as, A, B, C, D } from './lib-db.mjs';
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
const SETOF = new Set(['list_friends', 'list_blocked', 'list_my_trips', 'list_trip_members', 'list_shared_trip_versions', 'list_invitable_friends', 'list_live_locations', 'list_friend_live_locations', 'list_progression']);
const JSONB = new Set(['p_doc', 'p_allocations']);
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const rpcCounts = new Map();

const mockFor = (uid) => async (route) => {
  const req = route.request(), u = new URL(req.url());
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
  const reply = (body, status = 200) => route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (u.pathname.endsWith('/rest/v1/user_data')) return reply([]);
  const m = /\/rest\/v1\/rpc\/(\w+)/.exec(u.pathname);
  if (!m) return reply({ message: 'not mocked: ' + u.pathname }, 404);
  const fn = m[1];
  rpcCounts.set(fn, (rpcCounts.get(fn) ?? 0) + 1);
  if (fn === 'save_user_data') return reply({ status: 'ok', rev: 1 });
  const args = req.postData() ? JSON.parse(req.postData()) : {};
  const names = Object.keys(args);
  const call = `public.${fn}(${names.map((n, i) => `${n} => $${i + 1}${JSONB.has(n) ? '::jsonb' : ''}`).join(', ')})`;
  const sql = SETOF.has(fn) ? `select to_jsonb(t) as j from ${call} t` : `select ${call} as j`;
  try {
    const rows = await serial(() => as(db, uid, sql, names.map((n) => (JSONB.has(n) ? JSON.stringify(args[n]) : args[n]))));
    return reply(SETOF.has(fn) ? rows.map((r) => r.j) : rows[0].j);
  } catch (e) { return reply({ message: String(e.message || e), code: 'P0001' }, 400); }
};

// Seed users: A (Alex, owner), B (Bea), C (Cam), D (Dee), plus E, F, G for 7-member pagination!
const one = async (uid, sql, params = []) => (await as(db, uid, `select ${sql} as r`, params))[0].r;
const EXTRA = [
  ['55555555-5555-5555-5555-555555555555', 'Eli'],
  ['66666666-6666-6666-6666-666666666666', 'Fay'],
  ['77777777-7777-7777-7777-777777777777', 'Gus'],
];
for (const [id, name] of EXTRA) await db.exec(`insert into auth.users (id, email) values ('${id}', '${name.toLowerCase()}@example.test')`);
for (const [u, n] of [[A, 'Alex'], [B, 'Bea'], [C, 'Cam'], [D, 'Dee'], ...EXTRA]) await one(u, 'public.ensure_profile($1)', [n]);
await db.exec(`update public.profiles set bio = 'FPV freestyle pilot', interests = array['fpv-freestyle'], share_profile = true, last_seen = now() where user_id = '${B}'`);
await db.exec(`update public.profiles set last_seen = now() - interval '10 minutes' where user_id = '${C}'`);

const befriend = async (u1, u2) => {
  const code = (await one(u2, 'public.ensure_profile()')).friend_code;
  const r = await one(u1, 'public.request_friend($1)', [code]);
  await one(u2, 'public.respond_friend($1, true)', [r.id]);
};
for (const u of [B, C, D, ...EXTRA.map((x) => x[0])]) await befriend(A, u);

// Create a shared trip with 7 joined members on the server
const SHARED_ID = '5a1c0000-0000-4000-8000-000000000201';
const today = new Date();
const iso = (delta) => { const d = new Date(today.getTime() + delta * 86400000); return d.toISOString().slice(0, 10); };
const sharedTrip = {
  id: SHARED_ID, name: 'Alps Drone Tour', country: 'CH', startDate: iso(5), endDate: iso(9),
  description: 'Full description that belongs in detail view only',
  checklist: [{ text: 'Pack LiPos', done: true }, { text: 'Check ND filters', done: false }],
  color: '#2563eb', created: '2026-01-01T00:00:00.000Z',
};
const sharedDoc = {
  v: 1, trip: sharedTrip,
  items: [
    { id: 'm-s1', type: 'photo', name: 'Ridge', note: '', lat: 46.5, lon: 7.9, created: '2026-01-01T00:00:01.000Z', tripId: SHARED_ID }, // undated warning
    { id: 'm-s2', type: 'photo', name: 'Peak', note: '', lat: 46.6, lon: 7.95, date: iso(6), created: '2026-01-01T00:00:02.000Z', tripId: SHARED_ID },
  ],
};
await one(A, 'public.share_trip($1::jsonb)', [JSON.stringify(sharedDoc)]);
const friendsA = await as(db, A, 'select * from public.list_friends()');
for (const [u, name] of [[B, 'Bea'], [C, 'Cam'], [D, 'Dee'], ...EXTRA]) {
  const f = friendsA.find((x) => x.display_name === name);
  await one(A, 'public.invite_to_trip($1, $2)', [SHARED_ID, f.id]);
  await one(u, 'public.respond_trip_invite($1, true)', [SHARED_ID]);
}

// Local trips for card testing: upcoming shared, active private, past private, undated private
const ACTIVE_ID = '5a1c0000-0000-4000-8000-000000000202';
const PAST_ID = '5a1c0000-0000-4000-8000-000000000203';
const UNDATED_ID = '5a1c0000-0000-4000-8000-000000000204';
const localTrips = [
  { ...sharedTrip, shared: { owner: true, ownerName: 'You' } },
  { id: ACTIVE_ID, name: 'Active Weekend', country: 'JP', startDate: iso(-1), endDate: iso(2), description: 'Private trip description hidden on card', checklist: [{ text: 'SD cards', done: false }], color: '#16a34a', created: '2026-01-02T00:00:00.000Z' },
  { id: PAST_ID, name: 'Past Autumn', country: 'CN', startDate: iso(-20), endDate: iso(-17), description: 'Old trip', color: '#ea580c', created: '2026-01-03T00:00:00.000Z' },
  { id: UNDATED_ID, name: 'Someday Idea', country: null, startDate: null, endDate: null, description: '', color: '#9333ea', created: '2026-01-04T00:00:00.000Z' },
];
const localItems = [
  ...sharedDoc.items,
  { id: 'm-a1', type: 'photo', name: 'Shrine', note: '', lat: 35.0, lon: 135.7, date: iso(0), created: '2026-01-02T00:00:01.000Z', tripId: ACTIVE_ID },
];

const b = await chromium.launch({ channel: CHANNEL });
async function openUser(uid, email, { trips = [], items = [], vp = { width: 1280, height: 860 }, mobile = false } = {}) {
  const ctx = await b.newContext({ viewport: vp, hasTouch: mobile, isMobile: mobile });
  await ctx.route(new RegExp('^' + URL_.replace(/[.]/g, '\\.') + '/'), mockFor(uid));
  await ctx.addInitScript(([ref, sess, po, tr, seen]) => {
    if (sessionStorage.__seeded) return; sessionStorage.__seeded = '1';
    localStorage.setItem('uavzones.v1.dash', JSON.stringify({ v: 1, showOnStart: false, welcomed: true, seen }));
    localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view: { lat: 46.5, lon: 7.9, zoom: 10 }, basemap: 'osm' }));
    localStorage.setItem('uavzones.v1.pois', JSON.stringify({ v: 1, items: po }));
    localStorage.setItem('uavzones.v1.trips', JSON.stringify({ v: 1, trips: tr }));
    if (sess) localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify(sess));
  }, [REF, session(uid, email), items, trips, LATEST_SEEN]);
  const p = await ctx.newPage();
  await p.addLocatorHandler(p.locator('#autoshare-consent'), () => p.locator('#autoshare-keepoff').click());
  p.on('dialog', (d) => d.accept());
  p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  await p.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
  await p.waitForTimeout(1000);
  return { ctx, p };
}

const goTrips = async (p) => {
  await p.evaluate(() => {
    const navBtn = document.querySelector('.shell-nav button[data-dest="trips"], #dock button[data-tab="trips"]');
    if (navBtn) navBtn.click();
    else document.getElementById('tab-trips')?.click();
  });
  await p.waitForTimeout(400);
};

// ========== 1. SIMPLIFIED TRIP CARDS ==========
const alex = await openUser(A, 'a@example.test', { trips: localTrips, items: localItems });
const { p } = alex;
await goTrips(p);

const alpsCard = p.locator(`.trip-card[data-trip-id="${SHARED_ID}"]`).first();
const alpsText = await alpsCard.textContent();
ok(/Alps Drone Tour/.test(alpsText) && /Switzerland/.test(alpsText) && /5 days/.test(alpsText), 'trip card shows name, country, dates, and duration');
ok(/5 days to go/.test(alpsText), 'upcoming trip card shows countdown');
ok(/2 markers/.test(alpsText), 'trip card shows marker count');
ok(/Shared · Owner · 7/.test(alpsText), 'shared trip card shows compact ownership & member count (7)');
ok(/⚠ 1 warning/.test(alpsText), 'trip card shows compact warning count badge');
ok(!/Full description that belongs/.test(alpsText) && !/checked/.test(alpsText) && !/Trip Funds/.test(alpsText), 'trip card omits full description, checklist progress, and Trip Funds summary');
ok(await alpsCard.locator('.trip-wx-strip').count() === 0, 'trip card omits weather strip');
ok(await alpsCard.locator('.trip-open-btn').textContent() === 'Open trip', 'trip card has one prominent Open trip button');
ok(await alpsCard.locator('.trip-acts > button').count() === 2, 'trip card action row has only Open trip and More button');

// Undated trip card
const undatedCard = p.locator(`.trip-card[data-trip-id="${UNDATED_ID}"]`).first();
ok(/⚠ No dates/.test(await undatedCard.textContent()) && /0 markers/.test(await undatedCard.textContent()), 'undated trip card shows compact No dates badge and 0 markers');

// Past trip stays in Past trips section
ok(await p.locator(`#trips-past-list .trip-card[data-trip-id="${PAST_ID}"]`).count() === 1, 'past trip remains separated under Past trips');

// More menu contains secondary actions & preserves them
await alpsCard.locator('.trip-more-btn').click();
const menuItems = await alpsCard.locator('[role="menu"] [role="menuitem"]').allTextContents();
ok(menuItems.includes('Show this trip') && menuItems.includes('Fit map') && menuItems.includes('Edit') && menuItems.includes('Delete'), 'card More menu exposes Show this trip, Fit map, Edit, Delete: ' + menuItems.join(', '));
await p.keyboard.press('Escape');
ok(await alpsCard.locator('[role="menu"]').isHidden(), 'Escape closes trip card More menu');

// ========== 2. UNIFIED TRIP MANAGEMENT PANEL & TABS ==========
await alpsCard.locator('.trip-open-btn').click();
await p.waitForSelector('#trip-detail:not([hidden])');
await p.waitForTimeout(500);

ok(/Full description that belongs/.test(await p.textContent('#trip-detail')), 'full description is shown in trip detail view');
ok(await p.locator('#trip-detail .trip-mgmt').count() === 1, 'unified Trip Management panel is rendered');
ok(await p.locator('#tm-tab-party').getAttribute('aria-selected') === 'true' && await p.locator('#tm-panel-party').isVisible(), 'Party tab opens by default with no extra expansion needed');
ok(await p.locator('#tm-panel-funds').isHidden(), 'Trip Funds panel is hidden by default');

// Switch to Trip Funds via keyboard ArrowRight
await p.locator('#tm-tab-party').focus();
await p.keyboard.press('ArrowRight');
await p.waitForTimeout(300);
ok(await p.locator('#tm-tab-funds').getAttribute('aria-selected') === 'true' && await p.locator('#tm-panel-funds').isVisible(), 'ArrowRight switches to Trip Funds tab with ARIA semantics');

// Check zero unnecessary network requests when switching tabs back and forth
const callsBefore = rpcCounts.get('list_trip_members') ?? 0;
const fundsBefore = rpcCounts.get('get_trip_fund_summary') ?? 0;
await p.locator('#tm-tab-party').click();
await p.locator('#tm-tab-funds').click();
await p.locator('#tm-tab-party').click();
await p.waitForTimeout(200);
ok((rpcCounts.get('list_trip_members') ?? 0) === callsBefore && (rpcCounts.get('get_trip_fund_summary') ?? 0) === fundsBefore, 'switching Party/Funds tabs makes zero unnecessary network requests');

// Tab memory while open vs reset on close/reopen
await p.locator('#tm-tab-funds').click();
await p.locator('#trip-detail >> text=‹ Trips').click();
await p.waitForSelector('#trips-list');
await alpsCard.locator('.trip-open-btn').click();
await p.waitForSelector('#trip-detail:not([hidden])');
ok(await p.locator('#tm-tab-party').getAttribute('aria-selected') === 'true', 're-entering a trip resets default tab back to Party');

// ========== 3. COMPACT MEMBER ROWS, PROFILE POPOVER & 5-MEMBER PAGINATION ==========
const rowsP1 = p.locator('#tm-panel-party .party-row');
ok(await rowsP1.count() === 5, 'Party member list displays maximum 5 members on page 1');
ok(await p.locator('#tm-panel-party .party-pager').isVisible() && /Page 1 of 2/.test(await p.locator('.party-page-label').textContent()), 'pagination shows Page 1 of 2 for 7 members');
ok(!/FPV freestyle pilot/.test(await p.locator('#tm-panel-party .party-list').textContent()), 'inline profile bio/interests removed from member rows');

// Online / offline indicators present
ok(await p.locator('#tm-panel-party .presence.on').count() >= 1 && await p.locator('#tm-panel-party .presence.off').count() >= 1, 'online and offline indicators render in member rows');
ok(await p.locator('#party-live').count() === 1 && await p.locator('#party-map').count() === 1, 'live-location sharing and map visibility controls stay accessible');

// Profile popover opens on avatar click without opening management menu
await rowsP1.filter({ hasText: 'Bea' }).locator('.pv-trigger').first().click();
await p.waitForSelector('#profile-pop:not([hidden])');
ok(/FPV freestyle pilot/.test(await p.textContent('#profile-pop')), 'clicking avatar opens profile popover with full bio');
ok(await rowsP1.filter({ hasText: 'Bea' }).locator('[role="menu"]').isHidden(), 'opening profile popover does not trigger management menu');
await p.keyboard.press('Escape');

// Next / Prev pagination buttons
await p.locator('.party-pager button[aria-label="Next members page"]').click();
ok(await rowsP1.count() === 2 && /Page 2 of 2/.test(await p.locator('.party-page-label').textContent()), 'page 2 renders partial final page of 2 members');
await p.locator('.party-pager button[aria-label="Previous members page"]').click();
ok(await rowsP1.count() === 5 && /Page 1 of 2/.test(await p.locator('.party-page-label').textContent()), 'Prev button returns to page 1');

// ========== 4. CONTEXTUAL MENU, ASSISTANT ROLE & OWNERSHIP TRANSFER ==========
// Owner's own row has NO management menu
ok(await rowsP1.filter({ hasText: 'Alex' }).locator('.party-menu-btn').count() === 0, 'owner row has no management menu');

// Owner opens Bea's three-dot menu and assigns Assistant
const beaRow = rowsP1.filter({ hasText: 'Bea' });
await beaRow.locator('.party-menu-btn').click();
const beaMenuItems = await beaRow.locator('[role="menu"] [role="menuitem"]').allTextContents();
ok(beaMenuItems.join(',') === 'Assign Assistant,Transfer Ownership,Remove Member', 'owner menu on ordinary member lists Assign Assistant, Transfer Ownership, Remove Member');
await beaRow.locator('[role="menuitem"][data-action="assign_assistant"]').click();
await p.waitForTimeout(800);
ok(/Assistant/.test(await rowsP1.filter({ hasText: 'Bea' }).textContent()), 'Bea is promoted to Assistant in the UI');

// Also promote Cam to Assistant so we verify other assistants survive ownership transfer
const camRow = rowsP1.filter({ hasText: 'Cam' });
await camRow.locator('.party-menu-btn').click();
await camRow.locator('[role="menuitem"][data-action="assign_assistant"]').click();
await p.waitForTimeout(800);
ok(/Assistant/.test(await rowsP1.filter({ hasText: 'Cam' }).textContent()), 'multiple assistants (Bea and Cam) can be assigned');

// Open as Assistant Bea in a second browser context to verify assistant menu restrictions!
const bea = await openUser(B, 'b@example.test', { vp: { width: 375, height: 812 }, mobile: true });
await goTrips(bea.p);
await bea.p.locator(`.trip-card[data-trip-id="${SHARED_ID}"] .trip-open-btn`).first().click();
await bea.p.waitForSelector('#trip-detail:not([hidden])');
await bea.p.waitForTimeout(600);
const beaRows = bea.p.locator('#tm-panel-party .party-row');
ok(await beaRows.filter({ hasText: 'Alex' }).locator('.party-menu-btn').count() === 0, 'assistant sees no management menu on Owner');
ok(await beaRows.filter({ hasText: 'Cam' }).locator('.party-menu-btn').count() === 0, 'assistant sees no management menu on another Assistant');
const deeRowAsBea = beaRows.filter({ hasText: 'Dee' });
await deeRowAsBea.locator('.party-menu-btn').click();
const deeActions = await deeRowAsBea.locator('[role="menu"] [role="menuitem"]').allTextContents();
ok(deeActions.join(',') === 'Remove Member', 'assistant sees ONLY Remove Member on ordinary member Dee');
await bea.p.keyboard.press('Escape');

// Mobile touch swipe on Bea's phone viewport (375px)
const listBox = await bea.p.locator('.party-list-wrap').boundingBox();
await bea.p.evaluate(({ x, y }) => {
  const target = document.querySelector('.party-list-wrap');
  target.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', clientX: x + 120, clientY: y + 20, bubbles: true }));
  target.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', clientX: x + 20, clientY: y + 22, bubbles: true }));
}, listBox);
await bea.p.waitForTimeout(150);
ok(/Page 2 of 2/.test(await bea.p.locator('.party-page-label').textContent()), 'horizontal touch swipe navigates to page 2');

// No horizontal overflow on 375px mobile
const overflowMobile = await bea.p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
ok(!overflowMobile, 'no horizontal overflow on 375px mobile viewport');

// Alex transfers ownership to Bea
await rowsP1.filter({ hasText: 'Bea' }).locator('.party-menu-btn').click();
await rowsP1.filter({ hasText: 'Bea' }).locator('[role="menuitem"][data-action="transfer_ownership"]').click();
await p.waitForTimeout(1000);
ok(/Owner/.test(await p.locator('#tm-panel-party .party-row', { hasText: 'Bea' }).textContent()), 'after ownership transfer, Bea shows as Owner');
ok(/Member/.test(await p.locator('#tm-panel-party .party-row', { hasText: 'Alex' }).textContent()) && !/Owner/.test(await p.locator('#tm-panel-party .party-row', { hasText: 'Alex' }).textContent()), 'former owner Alex is immediately demoted to Member');
ok(/Assistant/.test(await p.locator('#tm-panel-party .party-row', { hasText: 'Cam' }).textContent()), 'other assistant Cam keeps Assistant role after transfer');
ok(await p.locator('#tm-panel-party .party-menu-btn').count() === 0, 'former owner immediately loses all member management menus');
ok(await p.locator('#trip-detail .trip-acts button:has-text("Delete")').count() === 0 && await p.locator('#trip-detail .trip-acts button:has-text("Leave trip")').count() === 1, 'former owner immediately loses Delete button and gets Leave trip');

// Foldable viewport check (600px)
await p.setViewportSize({ width: 600, height: 800 });
await p.waitForTimeout(200);
ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2), 'no horizontal overflow on 600px foldable viewport');

ok(errs.length === 0, 'zero page errors: ' + errs.join('; '));

await bea.ctx.close();
await alex.ctx.close();
await b.close();
await db.close();
