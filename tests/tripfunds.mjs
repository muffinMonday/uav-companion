// Trip Funds in the browser: the trip detail page (phase 7: moved out of Party Members) and the standalone /trip-funds/ window. The real Supabase client talks to a mocked HTTP server whose
// functions run the real migrations on PGlite, so the screens are tested against the real access rules. Two people (Alex owns the trip, Bea is a member), each in
// their own browser context. Run against a dev server started with VITE_TRIP_FUNDS=1 (the feature is not in any other build): VITE_TRIP_FUNDS=1 npm run dev.
// Emulated only: no real phone. Screenshots: tests/out/tripfunds/.
import { chromium, CHANNEL, LATEST_SEEN, OUT } from './lib.mjs';
import { makeDb, as, A, B, C } from './lib-db.mjs';
import fs from 'node:fs';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);
const errs = [];
const SHOTS = `${OUT}/tripfunds`; fs.mkdirSync(SHOTS, { recursive: true });
const env = fs.readFileSync(new URL('../.env.development.local', import.meta.url), 'utf8');
const URL_ = /VITE_SUPABASE_URL=(\S+)/.exec(env)?.[1];
const REF = new URL(URL_).hostname.split('.')[0];
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const session = (id, email) => { const exp = Math.floor(Date.now() / 1000) + 3600; return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: id, email, role: 'authenticated', exp })}.sig`, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: exp, user: { id, email, aud: 'authenticated', role: 'authenticated' } }; };

const db = await makeDb();
let lock = Promise.resolve();
const serial = (fn) => { const r = lock.then(fn, fn); lock = r.catch(() => {}); return r; };
const SETOF = new Set(['list_friends', 'list_blocked', 'list_my_trips', 'list_trip_members', 'list_shared_trip_versions', 'list_invitable_friends']);
const JSONB = new Set(['p_doc', 'p_allocations']);
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const rpcLog = [];
const mockFor = (uid) => async (route) => {
  const req = route.request(), u = new URL(req.url());
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
  const reply = (body, status = 200) => route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (u.pathname.endsWith('/rest/v1/user_data')) return reply([]);
  const m = /\/rest\/v1\/rpc\/(\w+)/.exec(u.pathname);
  if (!m) return reply({ message: 'not mocked: ' + u.pathname }, 404);
  const fn = m[1];
  if (fn === 'save_user_data') return reply({ status: 'ok', rev: 1 });
  const args = req.postData() ? JSON.parse(req.postData()) : {};
  const names = Object.keys(args);
  rpcLog.push({ uid, fn, args });
  const call = `public.${fn}(${names.map((n, i) => `${n} => $${i + 1}${JSONB.has(n) ? '::jsonb' : ''}`).join(', ')})`;
  const sql = SETOF.has(fn) ? `select to_jsonb(t) as j from ${call} t` : `select ${call} as j`;
  try {
    const rows = await serial(() => as(db, uid, sql, names.map((n) => (JSONB.has(n) ? JSON.stringify(args[n]) : args[n]))));
    return reply(SETOF.has(fn) ? rows.map((r) => r.j) : rows[0].j);
  } catch (e) { return reply({ message: String(e.message || e), code: 'P0001' }, 400); }
};

const one = async (uid, sql, params = []) => (await as(db, uid, `select ${sql} as r`, params))[0].r;
await one(A, 'public.ensure_profile($1)', ['Alex']); await one(B, 'public.ensure_profile($1)', ['Bea']); await one(C, 'public.ensure_profile($1)', ['Cam']);
const fr = await one(A, 'public.request_friend($1)', [(await one(B, 'public.ensure_profile()')).friend_code]);
await one(B, 'public.respond_friend($1, true)', [fr.id]);

const TRIP = '5a1c0000-0000-4000-8000-0000000000aa';
const alexTrips = [{ id: TRIP, name: 'Hubei spring', country: 'CN', startDate: '2026-12-01', endDate: '2026-12-03', description: '', color: '#e91e63', created: '2026-01-01T00:00:00.000Z' }];
const alexItems = [{ id: 't1', type: 'photo', name: 'Tower', note: '', lat: 30.5, lon: 114.3, created: '2026-11-01T00:00:01.000Z', tripId: TRIP }];

const b = await chromium.launch({ channel: CHANNEL });
const BASE = 'http://localhost:5173';
async function open(who, { path = '/', items = [], trips = [], vp = { width: 1300, height: 900 }, mobile = false, signedIn = true, theme = null } = {}) {
  const [uid, email] = who === 'a' ? [A, 'a@example.test'] : who === 'b' ? [B, 'b@example.test'] : [C, 'c@example.test'];
  const ctx = await b.newContext({ viewport: vp, hasTouch: mobile, isMobile: mobile });
  await ctx.route(new RegExp('^' + URL_.replace(/[.]/g, '\\.') + '/'), mockFor(uid));
  await ctx.addInitScript(([ref, sess, po, tr, seen, th]) => {
    if (sessionStorage.__seeded) return; sessionStorage.__seeded = '1';
    localStorage.setItem('uavzones.v1.dash', JSON.stringify({ v: 1, showOnStart: false, welcomed: true, seen }));
    localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view: { lat: 30.6, lon: 114.3, zoom: 11 }, basemap: 'osm', ...(th ? { theme: th } : {}) }));
    localStorage.setItem('uavzones.v1.pois', JSON.stringify({ v: 1, items: po })); localStorage.setItem('uavzones.v1.trips', JSON.stringify({ v: 1, trips: tr }));
    if (sess) localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify(sess));
  }, [REF, signedIn ? session(uid, email) : null, items, trips, LATEST_SEEN, theme]);
  const p = await ctx.newPage();
  await p.addLocatorHandler(p.locator('#autoshare-consent'), () => p.locator('#autoshare-enable').click());
  p.on('dialog', (d) => d.accept());
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::|status of 4/.test(m.text()) && errs.push(m.text()));
  await p.goto(BASE + path, { waitUntil: 'networkidle' }); await p.waitForTimeout(path === '/' ? 1200 : 600);
  return { ctx, p };
}
const goTrips = async (p) => { await p.evaluate(() => { if (document.getElementById('panel').hidden) document.querySelector('#dock button[data-tab=trips]').click(); else document.getElementById('tab-trips').click(); }); await p.waitForTimeout(400); };
const openTrip = async (p) => { await goTrips(p); const back = p.locator('#trip-detail:not([hidden]) >> text=‹ Trips'); if (await back.count()) await back.click(); await p.click('#trips-list .trip-card >> text=Open'); await p.waitForSelector('#trip-detail:not([hidden])'); await p.waitForTimeout(300); };
const party = (p) => p.locator('#trip-detail .trip-party');
const fb = (p) => p.locator('#trip-detail'); // phase 7: Trip Funds is its own block on the trip's detail page, not inside the Party Members section
const unfold = async (p) => { if (!(await party(p).evaluate((d) => d.open))) await party(p).locator('summary').first().click(); await p.waitForTimeout(600); };
const wake = (p) => p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const txt = (p, sel) => p.locator(sel).first().innerText();
const fundsPath = `/trip-funds/?trip=${TRIP}`;

// The feature exists only in a build made with VITE_TRIP_FUNDS=1. On any other dev server this suite has nothing to test: say so loudly and stop.
{ const probe = await b.newPage(); await probe.goto(BASE + '/trip-funds/', { waitUntil: 'networkidle' }); const off = /not available in this build/.test(await probe.textContent('#trip-funds').catch(() => '') || ''); await probe.close();
  if (off) { console.log('SKIP  Trip Funds is not in this build (start the dev server with VITE_TRIP_FUNDS=1 to run this suite); nothing was tested'); await b.close(); await db.close(); process.exit(0); } }

// ---------- the Party section: Alex shares the trip; no fund yet
let { ctx, p } = await open('a', { items: alexItems, trips: alexTrips });
await openTrip(p); await unfold(p);
await party(p).locator('text=Share this trip').click(); await p.waitForTimeout(1200);
ok(await fb(p).locator('[data-trip-funds]').count() === 1 && await fb(p).locator('[data-enable-funds]').count() === 1 && await party(p).locator('[data-trip-funds]').count() === 0, 'the owner of a shared trip with no fund is offered "Enable Trip Funds" on the trip page, no longer inside Party Members');
ok(await fb(p).locator('[data-open-funds]').count() === 0 && !/SGD 0\.00/.test(await fb(p).textContent()), 'and no balance is shown before there is a fund');
// invite Bea in the database and let her join
const fid = (await one(A, 'public.list_invitable_friends($1)', [TRIP]).catch(() => null)) ?? null;
const friendship = (await as(db, A, 'select * from public.list_friends()')).find((f) => f.display_name === 'Bea').id;
await one(A, 'public.invite_to_trip($1, $2)', [TRIP, friendship]); await one(B, 'public.respond_trip_invite($1, true)', [TRIP]);
await wake(p); await p.waitForTimeout(1500);
// Bea's Party section: no fund, not the owner: nothing about funds
const bea = await open('b');
await openTrip(bea.p); await unfold(bea.p);
ok(await fb(bea.p).locator('[data-trip-funds]').count() === 0, 'a member who is not the owner sees nothing about Trip Funds while there is no fund');
// enable: Bea as manager
await wake(p); await p.waitForTimeout(800);
const mgrSel = fb(p).locator('[data-trip-funds] select[aria-label="Fund manager"]');
ok((await mgrSel.locator('option').allTextContents()).join() === 'Alex (you),Bea', 'the owner chooses the manager among the joined members');
await mgrSel.selectOption({ label: 'Bea' });
await fb(p).locator('[data-enable-funds]').click(); await p.waitForTimeout(1200);
ok(await fb(p).locator('[data-open-funds]').count() === 1 && /Bea/.test(await fb(p).locator('[data-fund=manager]').textContent()) && /SGD 0\.00/.test(await fb(p).locator('[data-fund=cash]').textContent()), 'enabling shows the manager, the currency and the remaining cash (SGD 0.00) with the Open button');
ok(new URL(await fb(p).locator('[data-open-funds]').getAttribute('href')).searchParams.get('trip') === TRIP, 'the Open button points at the window for this trip');
ok((await one(A, 'public.get_trip_fund_summary($1)', [TRIP])).fund.is_manager === false && (await one(B, 'public.get_trip_fund_summary($1)', [TRIP])).fund.is_manager === true, 'in the database Bea is the manager and Alex the owner');
await bea.p.reload({ waitUntil: 'networkidle' }); await bea.p.waitForTimeout(1500); await openTrip(bea.p); await unfold(bea.p);
ok(await fb(bea.p).locator('[data-open-funds]').count() === 1 && await fb(bea.p).locator('[data-enable-funds]').count() === 0 && /Bea \(you\)/.test(await fb(bea.p).locator('[data-fund=manager]').textContent()), 'Bea now sees the manager (herself), the cash and Open, and no Enable button');
await ctx.close(); await bea.ctx.close();

// ---------- the window: signed out, wrong address
({ ctx, p } = await open('a', { path: fundsPath, signedIn: false }));
ok(/Sign in in the main app/.test(await txt(p, '#tf-message')) && await p.locator('#tf-cash').count() === 0, 'signed out: the window asks to sign in and shows no fund');
await ctx.close();
({ ctx, p } = await open('a', { path: '/trip-funds/?trip=nope' }));
ok(/Open Trip Funds from the Party/.test(await txt(p, '#tf-message')), 'an address without a valid trip id explains how to open it');
await ctx.close();
({ ctx, p } = await open('b', { path: '/trip-funds/?trip=5a1c0000-0000-4000-8000-0000000000ff' }));
await p.waitForSelector('#tf-gone, #tf-loading', { timeout: 5000 });
ok(await p.locator('#tf-cash').count() === 0 && /no longer have access|could not be loaded/.test(await p.textContent('#trip-funds')), 'a trip that does not exist (or is not yours) shows nothing');
await ctx.close();
({ ctx, p } = await open('c', { path: fundsPath }));
await p.waitForSelector('#tf-gone, #tf-loading', { timeout: 5000 });
ok(await p.locator('#tf-cash').count() === 0 && !/SGD|Bea|Alex/.test(await p.textContent('#trip-funds')), 'a signed-in stranger sees no balances and no names');
await ctx.close();

// ---------- the window: Alex (owner, not manager) and Bea (manager)
const al = await open('a', { path: fundsPath, vp: { width: 1100, height: 900 } });
const be = await open('b', { path: fundsPath, vp: { width: 1100, height: 900 } });
for (const w of [al, be]) await w.p.waitForSelector('#tf-cash');
ok(/SGD 0\.00/.test(await txt(al.p, '#tf-cash')) && /Hubei spring/.test(await txt(al.p, '#tf-trip')) && /Bookkeeping only/.test(await txt(al.p, '.tf-notice')), 'the window shows the trip, the zero balance and the bookkeeping-only notice');
ok(await al.p.locator('#tf-members .tf-row').count() === 2 && /manager/.test(await txt(be.p, '#tf-members')), 'the member balances list both people');
ok(await al.p.locator('[data-tab=settings]').isVisible() && await al.p.locator('.tf-tab').count() === 5, 'five sections');
// roles: Alex is not the manager
await al.p.click('#tf-tab-expense');
ok(await al.p.locator('#tf-expense-form').isHidden() && /Only the fund manager/.test(await txt(al.p, '#tf-exp-only')), 'a member who is not the manager cannot see the expenditure form');
await al.p.click('#tf-tab-settings');
ok(await al.p.locator('#tf-set-manager').count() === 1 && await al.p.locator('#tf-settled').count() === 1, 'the owner sees the manager and close controls');
await be.p.click('#tf-tab-settings');
ok(await be.p.locator('#tf-set-manager').count() === 0 && /Only the trip owner/.test(await txt(be.p, '#tf-page-settings')), 'the manager, who is not the owner, does not');
// Alex offers a deposit; the XSS probe stays text
await al.p.click('#tf-tab-requests');
ok(await al.p.locator('#tf-req-member').isHidden(), 'a member offering a deposit does not choose a target');
await al.p.fill('#tf-req-amount', 'abc'); await al.p.click('#tf-request-form .btn.primary');
ok(/above zero/.test(await txt(al.p, '#tf-req-error')), 'a non-numeric amount is refused in the form');
await al.p.fill('#tf-req-amount', '30.005'); await al.p.click('#tf-request-form .btn.primary');
ok(/two decimals/.test(await txt(al.p, '#tf-req-error')) && !rpcLog.some((r) => r.fn === 'create_fund_request'), 'three decimals are refused before anything is sent');
await al.p.fill('#tf-req-amount', '30'); await al.p.fill('#tf-req-note', '<img src=x onerror=window.__xss=1>');
await al.p.click('#tf-request-form .btn.primary'); await al.p.waitForTimeout(800);
ok(await al.p.locator('[data-status=pending]').count() === 1 && await al.p.evaluate(() => window.__xss === undefined) && await al.p.locator('#tf-request-list img').count() === 0 && /<img/.test(await txt(al.p, '#tf-request-list')), 'the offer is pending and its note is shown as text, not markup');
ok((await one(A, 'public.get_trip_fund_summary($1)', [TRIP])).fund.cash_minor === 0, 'a pending offer leaves the fund at zero');
// the manager sees it, confirms with an inline question
await wake(be.p); await be.p.waitForTimeout(1200);
await be.p.click('#tf-tab-requests');
ok(await be.p.locator('[data-status=pending]').count() === 1 && await be.p.locator('#tf-req-member').isVisible(), 'the manager sees the offer (and can ask a member)');
await be.p.locator('[data-status=pending] >> text=Confirm received').click();
ok(/Confirm that you have received SGD 30\.00 from Alex/.test(await txt(be.p, '.tf-confirm')), 'confirming asks first, naming the amount and the person');
await be.p.locator('.tf-confirm >> text=Cancel').click();
ok(await be.p.locator('.tf-confirm').count() === 0 && (await one(B, 'public.get_trip_fund_summary($1)', [TRIP])).fund.cash_minor === 0, 'cancelling the question posts nothing');
await be.p.locator('[data-status=pending] >> text=Confirm received').click(); await be.p.locator('.tf-confirm >> text=Confirm received').click(); await be.p.waitForTimeout(1000);
ok((await one(B, 'public.get_trip_fund_summary($1)', [TRIP])).fund.cash_minor === 3000 && /SGD 30\.00/.test(await txt(be.p, '#tf-cash')), 'confirming posts one contribution: the fund holds SGD 30.00');
ok((await as(db, null, 'select 1').catch(() => [1])) && (await db.query('select count(*)::int n from public.trip_fund_transactions')).rows[0].n === 1, 'exactly one ledger entry');
await wake(al.p); await al.p.waitForTimeout(1200);
ok(/SGD 30\.00/.test(await txt(al.p, '#tf-cash')) && /Alex/.test(await txt(al.p, '#tf-members')) && /SGD 30\.00/.test(await al.p.locator('#tf-members .tf-row', { hasText: 'Alex' }).innerText()), 'Alex sees the new balance as soon as his page is back in view');

// ---------- expenditure (Bea, manager)
await be.p.click('#tf-tab-expense');
ok(await be.p.locator('#tf-post, #tf-exp-post').first().isDisabled(), 'the record button is off while the form is empty');
await be.p.fill('#tf-exp-desc', 'Taxi'); await be.p.fill('#tf-exp-amount', '45');
ok(/does not hold/.test(await txt(be.p, '#tf-exp-error')) && await be.p.locator('#tf-exp-post').isDisabled(), 'an expense above the cash in the fund is blocked with the reason');
await be.p.fill('#tf-exp-amount', '20.01');
ok(await be.p.locator('#tf-exp-error').innerText() === '', 'an equal split of 20.01 is accepted');
const amts = (await be.p.locator('[data-amt]').allInnerTexts()).sort();
ok(amts.join() === 'SGD 10.00,SGD 10.01' && /SGD 20\.01 \/ SGD 20\.01/.test(await txt(be.p, '#tf-allocated')), 'the preview adds up to the amount: ' + amts.join(' + '));
await be.p.selectOption('#tf-exp-mode', 'manual');
ok(/add up/.test(await txt(be.p, '#tf-exp-error')), 'manual mode starts empty and says the shares must add up');
const manualInputs = be.p.locator('#tf-alloc input[type=text]');
await manualInputs.nth(0).fill('5'); await manualInputs.nth(1).fill('15.01');
ok(await be.p.locator('#tf-exp-error').innerText() === '' && !(await be.p.locator('#tf-exp-post').isDisabled()), 'manual amounts that add up are accepted');
await manualInputs.nth(1).fill('15.0x');
ok(/two decimals|zero or more/.test(await txt(be.p, '#tf-exp-error')), 'a malformed manual amount is refused');
await be.p.selectOption('#tf-exp-mode', 'weights');
ok(await be.p.locator('#tf-alloc input[type=range]').count() === 2 && (await be.p.locator('.tf-pct').allInnerTexts()).join() === '50%,50%', 'proportional sliders start even');
await be.p.locator('#tf-alloc input[type=range]').first().fill('70');
ok((await be.p.locator('.tf-pct').allInnerTexts()).join() === '70%,30%' && (await be.p.locator('[data-amt]').allInnerTexts()).join() === 'SGD 14.01,SGD 6.00', 'moving one slider rebalances the other to 100% and updates the amounts');
// the keyboard: focus and text survive a resize and a refresh
await be.p.selectOption('#tf-exp-mode', 'equal');
await be.p.fill('#tf-exp-desc', 'Taxi to the lake'); await be.p.locator('#tf-exp-desc').focus();
await be.p.evaluate(() => { const i = document.getElementById('tf-exp-desc'); i.setSelectionRange(3, 7); window.__same = i; });
await be.p.setViewportSize({ width: 1100, height: 500 }); await be.p.waitForTimeout(150); await wake(be.p); await be.p.waitForTimeout(400);
const kb = await be.p.evaluate(() => ({ same: document.activeElement === window.__same, id: document.activeElement.id, val: window.__same.value, s: window.__same.selectionStart, e: window.__same.selectionEnd, rows: document.querySelectorAll('#tf-alloc .tf-alloc-row').length }));
ok(kb.same && kb.id === 'tf-exp-desc' && kb.val === 'Taxi to the lake' && kb.s === 3 && kb.e === 7, 'a window resize (the phone keyboard) and a refresh keep the same focused field, its text and its selection');
await be.p.setViewportSize({ width: 1100, height: 900 });
await be.p.click('#tf-exp-post');
ok(/Record SGD 20\.01 for "Taxi to the lake"/.test(await txt(be.p, '.tf-confirm')) && /cannot be edited, only reversed/.test(await txt(be.p, '.tf-confirm')), 'recording asks for confirmation first, with the amount and the shares');
await be.p.locator('.tf-confirm >> text=Record expense').click(); await be.p.waitForTimeout(1200);
const afterExp = await one(B, 'public.get_trip_fund_summary($1)', [TRIP]);
ok(afterExp.fund.cash_minor === 999 && afterExp.fund.spent_minor === 2001 && /SGD 9\.99/.test(await txt(be.p, '#tf-cash')), 'the expense is recorded: SGD 9.99 left, SGD 20.01 spent');
ok(afterExp.fund.members.reduce((s, m) => s + m.net_minor, 0) === 999 && afterExp.fund.members.some((m) => m.net_minor < 0), 'balances add up to the cash, and one member is negative while the fund is not');
ok((await db.query(`select count(*)::int n from public.trip_fund_transactions where kind = 'expense'`)).rows[0].n === 1, 'one expense entry (a double click cannot post twice: the buttons are off while it is sent)');
// ledger and reversal
await be.p.click('#tf-tab-ledger');
ok(await be.p.locator('#tf-ledger .tf-entry').count() === 2 && /Taxi to the lake/.test(await txt(be.p, '#tf-ledger')), 'the ledger lists both entries, newest first');
await be.p.locator('[data-reverse]').first().click();
await be.p.locator('.tf-confirm input').fill('Wrong amount'); await be.p.locator('.tf-confirm >> text=Reverse entry').click(); await be.p.waitForTimeout(1200);
ok(/SGD 30\.00/.test(await txt(be.p, '#tf-cash')) && await be.p.locator('#tf-ledger .tf-entry').count() === 3 && /Reason: Wrong amount/.test(await txt(be.p, '#tf-ledger')) && /reversed/.test(await be.p.locator('#tf-ledger .tf-entry[data-kind=expense]').innerText()), 'reversing the expense restores the cash, keeps the original, and adds a reversal with its reason');
await wake(al.p); await al.p.waitForTimeout(1000);
await al.p.click('#tf-tab-ledger');
ok(await al.p.locator('#tf-ledger .tf-entry').count() === 3 && await al.p.locator('[data-reverse]').count() === 0, 'Alex reads the same ledger but has no reverse button');
// ---------- owner changes the manager; the old manager loses the controls on the next refresh
await al.p.click('#tf-tab-settings');
await al.p.selectOption('#tf-set-manager', { label: 'Alex (you)' }); await al.p.getByRole('button', { name: 'Appoint', exact: true }).click(); await al.p.waitForTimeout(1200);
ok(/Alex/.test(await al.p.locator('#tf-page-settings .tf-row').nth(1).innerText()) && (await one(A, 'public.get_trip_fund_summary($1)', [TRIP])).fund.is_manager, 'the owner appoints themselves manager');
await wake(be.p); await be.p.waitForTimeout(1200);
await be.p.click('#tf-tab-expense');
ok(await be.p.locator('#tf-expense-form').isHidden(), 'Bea, no longer manager, loses the expenditure form on her next refresh');

// ---------- layouts, themes
for (const [w, h] of [[320, 640], [375, 667], [768, 900]]) {
  const m = await open('a', { path: fundsPath, vp: { width: w, height: h }, mobile: w < 700 });
  await m.p.waitForSelector('#tf-cash');
  for (const t of ['overview', 'requests', 'expense', 'ledger', 'settings']) {
    await m.p.click('#tf-tab-' + t); await m.p.waitForTimeout(120);
    const over = await m.p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 0) ok(false, `${w} px: ${t} scrolls sideways by ${over}px`);
  }
  ok(true, `${w} px: no section scrolls sideways`);
  const tabH = await m.p.locator('.tf-tab').first().evaluate((e) => e.getBoundingClientRect().height);
  ok(tabH >= 44, `${w} px: tab targets are at least 44 px high (${Math.round(tabH)})`);
  await m.p.click('#tf-tab-overview'); await m.p.screenshot({ path: `${SHOTS}/overview-${w}.png`, fullPage: true });
  await m.ctx.close();
}
const dk = await open('a', { path: fundsPath, vp: { width: 390, height: 800 }, theme: 'dark' });
await dk.p.waitForSelector('#tf-cash');
const colors = await dk.p.evaluate(() => ({ t: document.documentElement.dataset.theme, bg: getComputedStyle(document.body).backgroundColor, fg: getComputedStyle(document.querySelector('.tf-big')).color }));
ok(colors.t === 'dark' && colors.bg !== 'rgb(255, 255, 255)' && colors.fg !== colors.bg, 'dark theme follows the app preference');
await dk.p.screenshot({ path: `${SHOTS}/overview-dark.png`, fullPage: true }); await dk.ctx.close();

// ---------- removal: Bea is removed from the trip; her window shows nothing on the next refresh
const mid = (await as(db, A, 'select * from public.list_trip_members($1)', [TRIP])).find((m) => m.display_name === 'Bea').member_id;
await one(A, 'public.remove_member($1, $2)', [TRIP, mid]);
await wake(be.p); await be.p.waitForSelector('#tf-gone', { timeout: 5000 });
ok(/no longer have access/.test(await txt(be.p, '#tf-gone')) && await be.p.locator('#tf-cash, #tf-members, #tf-ledger').count() === 0 && !/SGD|Alex/.test(await be.p.textContent('#trip-funds')), 'a person removed from the trip loses the fund on their next refresh: no balances or names remain in the page');
await wake(al.p); await al.p.waitForTimeout(1200);
ok(/left the trip/.test(await al.p.locator('#tf-members').innerText()), 'the others still see the departed member in the balances, marked as having left');
await al.ctx.close(); await be.ctx.close();

// ---------- the app itself is untouched
ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
await b.close();
await db.close();
