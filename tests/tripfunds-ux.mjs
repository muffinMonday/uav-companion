// Trip Funds phase 7 in the browser: the Trip Funds block on the trip's detail page, the compact summary on trip cards, "Everyone in party" requests, the balance
// chart and one member's ledger. The real Supabase client talks to a mocked HTTP server whose functions run the real migrations on PGlite, so every screen is tested
// against the real access rules. Run against a dev server started with VITE_TRIP_FUNDS=1 (SKIP otherwise). Emulated only: no real phone. Screenshots: tests/out/tripfunds-ux/.
import { chromium, CHANNEL, LATEST_SEEN, OUT } from './lib.mjs';
import { makeDb, as, A, B, C, D } from './lib-db.mjs';
import fs from 'node:fs';
let failed = 0;
const ok = (c, m) => { if (!c) failed++; console.log((c ? 'PASS' : 'FAIL') + '  ' + m); };
const errs = [];
const SHOTS = `${OUT}/tripfunds-ux`; fs.mkdirSync(SHOTS, { recursive: true });
const env = fs.readFileSync(new URL('../.env.development.local', import.meta.url), 'utf8');
const URL_ = /VITE_SUPABASE_URL=(\S+)/.exec(env)?.[1];
const REF = new URL(URL_).hostname.split('.')[0];
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const session = (id, email) => { const exp = Math.floor(Date.now() / 1000) + 3600; return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: id, email, role: 'authenticated', exp })}.sig`, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: exp, user: { id, email, aud: 'authenticated', role: 'authenticated' } }; };
const E = '55555555-5555-5555-5555-555555555555', F = '66666666-6666-6666-6666-666666666666';
const USERS = { a: [A, 'a@example.test'], b: [B, 'b@example.test'], c: [C, 'c@example.test'], d: [D, 'd@example.test'], e: [E, 'e@example.test'], f: [F, 'f@example.test'] };

const db = await makeDb();
await db.exec(`insert into auth.users (id, email) values ('${E}', 'e@example.test'), ('${F}', 'f@example.test')`);
let lock = Promise.resolve();
const serial = (fn) => { const r = lock.then(fn, fn); lock = r.catch(() => {}); return r; };
const SETOF = new Set(['list_friends', 'list_blocked', 'list_my_trips', 'list_trip_members', 'list_shared_trip_versions', 'list_invitable_friends']);
const JSONB = new Set(['p_doc', 'p_allocations']);
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const rpcLog = [];
const flags = { failSummary: false, failLedger: false, failActivity: false, delayLedger: 0, dropBatchResponse: false };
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
  if (fn === 'get_trip_fund_summary' && flags.failSummary) return reply({ message: 'upstream unavailable' }, 503);
  if (fn === 'list_trip_fund_activity' && flags.failActivity && args.p_before_at) return reply({ message: 'ledger page unavailable' }, 503);
  if (fn === 'get_trip_fund_member_ledger') { if (flags.delayLedger) await new Promise((r) => setTimeout(r, flags.delayLedger)); if (flags.failLedger) return reply({ message: 'ledger unavailable' }, 503); }
  const call = `public.${fn}(${names.map((n, i) => `${n} => $${i + 1}${JSONB.has(n) ? '::jsonb' : ''}`).join(', ')})`;
  const sql = SETOF.has(fn) ? `select to_jsonb(t) as j from ${call} t` : `select ${call} as j`;
  try {
    const rows = await serial(() => as(db, uid, sql, names.map((n) => (JSONB.has(n) ? JSON.stringify(args[n]) : args[n]))));
    if (fn === 'create_fund_requests_batch' && flags.dropBatchResponse) { flags.dropBatchResponse = false; return reply({ message: 'upstream timeout' }, 504); } // the database did the work; the answer is lost
    return reply(SETOF.has(fn) ? rows.map((r) => r.j) : rows[0].j);
  } catch (e) { return reply({ message: String(e.message || e), code: 'P0001' }, 400); }
};
const one = async (uid, sql, params = []) => (await as(db, uid, `select ${sql} as r`, params))[0].r;
const q = async (sql) => (await db.query(sql)).rows;
const LONG = 'Bartholomew-Alexander-Montgomery'; // 32 characters, no spaces: the worst case for a narrow chart row
for (const [u, n] of [[A, 'Alex'], [B, 'Bea'], [C, LONG], [D, 'Dan'], [E, 'Eve'], [F, 'Fox']]) await one(u, 'public.ensure_profile($1)', [n]);
for (const other of [B, C, D, F]) { const r = await one(A, 'public.request_friend($1)', [(await one(other, 'public.ensure_profile()')).friend_code]); await one(other, 'public.respond_friend($1, true)', [r.id]); }

const TRIP = '5a1c0000-0000-4000-8000-0000000000bb';
const alexTrips = [
  { id: TRIP, name: 'Hubei spring', country: 'CN', startDate: '2026-12-01', endDate: '2026-12-03', description: '', color: '#e91e63', created: '2026-01-01T00:00:00.000Z' },
  { id: '5a1c0000-0000-4000-8000-0000000000cc', name: 'Solo ride', country: 'CN', startDate: '2026-12-10', endDate: '2026-12-11', description: '', color: '#2196f3', created: '2026-01-02T00:00:00.000Z' }];
const b = await chromium.launch({ channel: CHANNEL });
const BASE = 'http://localhost:5173';
async function open(who, { path = '/', trips = [], vp = { width: 1300, height: 900 }, mobile = false } = {}) {
  const [uid, email] = USERS[who];
  const ctx = await b.newContext({ viewport: vp, hasTouch: mobile, isMobile: mobile });
  await ctx.route(new RegExp('^' + URL_.replace(/[.]/g, '\\.') + '/'), mockFor(uid));
  await ctx.addInitScript(([ref, sess, tr, seen]) => {
    if (sessionStorage.__seeded) return; sessionStorage.__seeded = '1';
    localStorage.setItem('uavzones.v1.dash', JSON.stringify({ v: 1, showOnStart: false, welcomed: true, seen }));
    localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view: { lat: 30.6, lon: 114.3, zoom: 11 }, basemap: 'osm' }));
    localStorage.setItem('uavzones.v1.pois', JSON.stringify({ v: 1, items: [] })); localStorage.setItem('uavzones.v1.trips', JSON.stringify({ v: 1, trips: tr }));
    localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify(sess));
  }, [REF, session(uid, email), trips, LATEST_SEEN]);
  const p = await ctx.newPage();
  await p.addLocatorHandler(p.locator('#autoshare-consent'), () => p.locator('#autoshare-enable').click());
  p.on('dialog', (d) => d.accept());
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::|status of [45]/.test(m.text()) && errs.push(m.text()));
  await p.goto(BASE + path, { waitUntil: 'networkidle' }); await p.waitForTimeout(path === '/' ? 1200 : 600);
  return { ctx, p };
}
const goTrips = async (p) => { await p.evaluate(() => { if (document.getElementById('panel').hidden) document.querySelector('#dock button[data-tab=trips]').click(); else document.getElementById('tab-trips').click(); }); await p.waitForTimeout(400); };
const toList = async (p) => { await goTrips(p); const back = p.locator('#trip-detail:not([hidden]) >> text=‹ Trips'); if (await back.count()) await back.click(); await p.waitForTimeout(200); };
const openTrip = async (p, name = 'Hubei spring') => { await toList(p); await p.locator(`#trips-list .trip-card:has-text("${name}") >> text=Open`).click(); await p.waitForSelector('#trip-detail:not([hidden])'); await p.waitForTimeout(300); };
const wake = (p) => p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const txt = (p, sel) => p.locator(sel).first().innerText();
const detail = (p) => p.locator('#trip-detail');
const cardLine = (p, name = 'Hubei spring') => p.locator(`#trips-list .trip-card:has-text("${name}") .tf-card-line`);
const summaryCalls = () => rpcLog.filter((r) => r.fn === 'get_trip_fund_summary');
const fundsPath = `/trip-funds/?trip=${TRIP}`;

{ const probe = await b.newPage(); await probe.goto(BASE + '/trip-funds/', { waitUntil: 'networkidle' }); const off = /not available in this build/.test(await probe.textContent('#trip-funds').catch(() => '') || ''); await probe.close();
  if (off) { console.log('SKIP  Trip Funds is not in this build (start the dev server with VITE_TRIP_FUNDS=1 to run this suite); nothing was tested'); await b.close(); await db.close(); process.exit(0); } }

// ================= 1. trip page and trip cards
let { ctx, p } = await open('a', { trips: alexTrips });
await openTrip(p);
await p.locator('#trip-detail .trip-party summary').first().click(); await p.locator('#trip-detail >> text=Share this trip').click(); await p.waitForTimeout(1200);
for (const [u, n] of [[B, 'Bea'], [C, LONG], [D, 'Dan'], [F, 'Fox']]) {
  const fid = (await as(db, A, 'select * from public.list_friends()')).find((f) => f.display_name === n).id;
  await one(A, 'public.invite_to_trip($1, $2)', [TRIP, fid]); await one(u, 'public.respond_trip_invite($1, true)', [TRIP]);
}
await wake(p); await p.waitForTimeout(1500);
ok(await detail(p).locator('[data-enable-funds]').count() === 1 && await detail(p).locator('.trip-party [data-trip-funds], .trip-party [data-enable-funds], .trip-party [data-open-funds]').count() === 0, 'the owner is offered Enable Trip Funds in a block on the trip page, and Party Members no longer contains any Trip Funds control');
ok(await detail(p).locator('.trip-party .party-list .party-row').count() >= 5 && await detail(p).locator('.trip-party #party-live').count() === 1 && await detail(p).locator('.trip-party .party-row >> text=Remove').count() >= 4, 'the Party Members section still lists the party and keeps its live-location switch');
await toList(p);
ok(await cardLine(p).count() === 0 && await p.locator('#trips-list .tf-card-line').count() === 0, 'a trip card shows no Trip Funds line while the fund is off');
const bea = await open('b'); await openTrip(bea.p);
ok(await detail(bea.p).locator('[data-trip-funds]').count() === 0 && await detail(bea.p).locator('[data-enable-funds]').count() === 0, 'a member who is not the owner sees no Trip Funds controls while the fund is off');
await toList(bea.p); ok(await bea.p.locator('#trips-list .tf-card-line').count() === 0, 'and no line on the card');
// the owner enables it (manager Bea) from the trip page
await openTrip(p);
await detail(p).locator('select[aria-label="Fund manager"]').selectOption({ label: 'Bea' });
await detail(p).locator('[data-enable-funds]').click(); await p.waitForTimeout(1200);
ok(await detail(p).locator('[data-open-funds]').count() === 1 && /Bea/.test(await detail(p).locator('[data-fund=manager]').textContent()) && /SGD 0\.00/.test(await detail(p).locator('[data-fund=cash]').textContent()), 'enabling from the trip page shows the manager, SGD 0.00 and Open Trip Funds');
ok((await q('select count(*)::int n from public.trip_funds'))[0].n === 1 && (await one(A, 'public.get_trip_fund_summary($1)', [TRIP])).fund.is_owner === true, 'the fund exists on the server and the owner is still the owner');
// label and value are separated by a layout gap (not by whitespace in the text), at 320, 375 and 768 px, in both themes
for (const th of ['light', 'dark']) for (const w of [320, 375, 768]) {
  await p.setViewportSize({ width: w, height: 900 }); await p.evaluate((t) => { document.documentElement.dataset.theme = t; }, th); await p.waitForTimeout(150);
  const rows = await p.evaluate(() => [...document.querySelectorAll('#trip-detail .tf-party .tf-kv')].map((r) => { const l = r.querySelector('.tf-kv-label').getBoundingClientRect(), v = r.querySelector('.tf-kv-value').getBoundingClientRect(), pn = r.closest('.tf-party').getBoundingClientRect(); return { text: r.innerText, side: v.left - l.right, below: v.top - l.bottom, inside: v.right <= pn.right + 1 && l.left >= pn.left - 1, gap: parseFloat(getComputedStyle(r).columnGap), raw: r.textContent }; }));
  ok(rows.length === 2 && rows.every((r) => (r.side >= 8 || r.below >= -1) && r.inside && r.gap >= 8) && rows.every((r) => r.raw === r.raw.trim() && !/ (Bea|SGD)/.test(r.raw)), `trip panel summary rows are spaced and inside the panel at ${w}px, ${th} theme`);
}
await p.screenshot({ path: `${SHOTS}/party-summary-dark-768.png` }); await p.evaluate(() => { document.documentElement.dataset.theme = 'light'; }); await p.setViewportSize({ width: 1300, height: 900 });
await toList(p);
const line = cardLine(p);
ok(await line.count() === 1 && /Trip Funds/.test(await line.innerText()) && /Manager Bea/.test(await line.innerText()) && /Remaining SGD 0\.00/.test(await line.innerText()), 'the trip card now shows a compact line: the fund manager and the remaining common fund');
ok(await line.locator('button, a, input, select, textarea').count() === 0 && await line.getAttribute('data-state') === 'ready', 'the card line is read-only: no control inside it');
ok(await p.locator('#trips-list .trip-card:has-text("Solo ride") .tf-card-line').count() === 0 && !summaryCalls().some((r) => r.args.p_trip !== TRIP), 'a trip that is not shared has no line and no summary is ever requested for it');
await bea.p.reload({ waitUntil: 'networkidle' }); await bea.p.waitForTimeout(1500); await toList(bea.p);
ok(/Manager Bea \(you\)/.test(await cardLine(bea.p).innerText()), 'a joined member sees the same read-only line on their card (the manager sees "you")');
await openTrip(bea.p);
ok(await detail(bea.p).locator('[data-open-funds]').count() === 1 && await detail(bea.p).locator('[data-enable-funds]').count() === 0 && new URL(await detail(bea.p).locator('[data-open-funds]').getAttribute('href')).searchParams.get('trip') === TRIP, 'a member sees Open Trip Funds on the trip page, with no Enable button');
// requests: repaints reuse the cache
await toList(p); const n0 = summaryCalls().filter((r) => r.uid === A).length;
for (let i = 0; i < 4; i++) { await p.evaluate(() => document.querySelector('#trips-list .trip-card [aria-pressed]')?.click()); await p.waitForTimeout(200); }
await openTrip(p); await toList(p); await openTrip(p); await toList(p);
ok(summaryCalls().filter((r) => r.uid === A).length - n0 <= 1, 'repainting the list and the page six times makes at most one summary request, the 20-second refresh (not one per repaint)');
await p.screenshot({ path: `${SHOTS}/trips-list.png` });

// closed fund and unavailable state (the staleness window is 20 seconds)
flags.failSummary = true; await p.waitForTimeout(20500); await p.evaluate(() => document.querySelector('#trips-list .trip-card [aria-pressed]')?.click()); await p.waitForTimeout(1200);
ok(/unavailable/.test(await cardLine(p).innerText()) && !/SGD/.test(await cardLine(p).innerText()) && await cardLine(p).getAttribute('data-state') === 'unavailable', 'when the summary cannot be loaded the card says "unavailable" and shows no figure (it does not pretend the fund is empty)');
await openTrip(p); ok(/unavailable/.test(await detail(p).locator('[data-trip-funds]').innerText()), 'and the trip page says so too');
flags.failSummary = false; await p.waitForTimeout(20500); await toList(p); await p.evaluate(() => document.querySelector('#trips-list .trip-card [aria-pressed]')?.click()); await p.waitForTimeout(1500);
ok(/Remaining SGD 0\.00/.test(await cardLine(p).innerText()), 'it recovers on the next refresh');
await bea.ctx.close();

// ================= 2. a fund with money: contributions, an expense, a departed member
const members = Object.fromEntries((await q(`select p.display_name n, p.id from public.trip_fund_participants p`)).map((r) => [r.n, r.id]));
const req = (uid, tgt, amt, key = crypto.randomUUID()) => one(uid, 'public.create_fund_request($1, $2, $3, null, $4)', [TRIP, tgt, amt, key]);
const approve = (uid, id) => one(uid, 'public.resolve_fund_request($1, $2, $3)', [id, 'approve', crypto.randomUUID()]);
// Fox offers 5.00 and Bea confirms; then Fox leaves
await approve(B, (await req(F, null, 500)).id);
const fox = (await as(db, A, 'select * from public.list_trip_members($1)', [TRIP])).find((m) => m.display_name === 'Fox').member_id;
await one(A, 'public.remove_member($1, $2)', [TRIP, fox]);
await p.close(); await ctx.close();

// ================= 3. the window: Everyone in party
const bw = await open('b', { path: fundsPath, vp: { width: 1100, height: 900 } });
const cw = await open('c', { path: fundsPath, vp: { width: 1100, height: 900 } });
const aw = await open('a', { path: fundsPath, vp: { width: 1100, height: 900 } });
for (const w of [bw, cw, aw]) await w.p.waitForSelector('#tf-cash');
const bp = bw.p;
await bp.click('#tf-tab-requests');
const opts = await bp.locator('#tf-req-member option').allTextContents();
ok(opts[0] === 'Everyone in party' && opts.includes('Dan') && !opts.includes('Fox') && !opts.includes('Bea'), 'the manager\'s recipient list offers "Everyone in party" first, then the people currently in the trip (not the departed Fox, not herself)');
ok(await bp.locator('#tf-batch-preview').isHidden() && await bp.locator('#tf-req-include').isHidden() && await bp.locator('label[for=tf-req-amount]').innerText() === 'Amount', 'for one member the batch controls stay hidden');
const aw2 = await open('a', { path: fundsPath }); ok(await aw2.p.locator('#tf-req-member').isHidden(), 'a member who is not the manager has no recipient list'); await aw2.ctx.close();
await bp.selectOption('#tf-req-member', { label: 'Everyone in party' });
ok(await bp.locator('#tf-batch-preview').isVisible() && await bp.locator('#tf-req-include').isVisible() && await bp.locator('label[for=tf-req-amount]').innerText() === 'Amount for each member' && await bp.locator('#tf-req-include').isChecked() === false, 'choosing it shows the preview and an unchecked "include me"; the amount is labelled per member');
ok(/Enter the amount/.test(await txt(bp, '#tf-batch-each')) && /Recipients: 3 members/.test(await txt(bp, '#tf-batch-count')), 'before an amount: three recipients (Alex, the long-named member and Dan), nothing totalled');
await bp.fill('#tf-req-amount', '25');
ok(/Recipients: 3 members/.test(await txt(bp, '#tf-batch-count')) && /Each is asked for SGD 25\.00/.test(await txt(bp, '#tf-batch-each')) && /3 members × SGD 25\.00 = SGD 75\.00 requested in total/.test(await txt(bp, '#tf-batch-total')), 'the preview states the recipient count, the per-member amount and the aggregate: 3 × 25.00 = 75.00 (the amount is not split)');
await bp.locator('#tf-req-include').check();
ok(/Recipients: 4 members/.test(await txt(bp, '#tf-batch-count')) && /4 members × SGD 25\.00 = SGD 100\.00/.test(await txt(bp, '#tf-batch-total')), 'including the manager makes it 4 × 25.00 = 100.00');
await bp.locator('#tf-req-include').uncheck();
await bp.fill('#tf-req-note', 'Lake day');
const before = rpcLog.length;
await bp.click('#tf-request-form .btn.primary');
ok(/Ask 3 members for SGD 25\.00 each \(SGD 75\.00 in total\)/.test(await txt(bp, '.tf-confirm')) && /No balance changes/.test(await txt(bp, '.tf-confirm')) && rpcLog.length === before, 'sending asks for confirmation first, with the totals, and nothing has been sent yet');
await bp.locator('.tf-confirm >> text=Cancel').click();
ok(!rpcLog.some((r) => r.fn === 'create_fund_requests_batch') && (await q('select count(*)::int n from public.trip_fund_requests'))[0].n === 1, 'cancelling creates nothing');
// the answer is lost on the way back: the key is kept, so the retry cannot create a second set
flags.dropBatchResponse = true;
await bp.click('#tf-request-form .btn.primary'); await bp.locator('.tf-confirm >> text=Send 3 requests').click(); await bp.waitForTimeout(1200);
ok(/upstream timeout/.test(await txt(bp, '#tf-alert')) && (await q('select count(*)::int n from public.trip_fund_requests where batch_key is not null'))[0].n === 3, 'the first send reached the database but the answer was lost: the screen shows an error while three requests exist');
await bp.click('#tf-request-form .btn.primary'); await bp.locator('.tf-confirm >> text=Send 3 requests').click(); await bp.waitForTimeout(1200);
const batchCalls = rpcLog.filter((r) => r.fn === 'create_fund_requests_batch');
ok(batchCalls.length === 2 && batchCalls[0].args.p_key === batchCalls[1].args.p_key && batchCalls.every((c) => c.args.p_amount_minor === 2500 && c.args.p_include_manager === false), 'the retry is a single call with the same key and amount (the browser makes one call per attempt, never one per member)');
ok(!rpcLog.some((r) => r.fn === 'create_fund_request' && r.uid === B) && (await q('select count(*)::int n from public.trip_fund_requests where batch_key is not null'))[0].n === 3 && /Already sent: 3 requests/.test(await txt(bp, '#tf-status')), 'no individual request calls were issued, the retry created nothing more, and the screen says it had already been sent');
const rows = await q(`select p.display_name n, r.status, r.amount_minor::int amt, r.direction, r.note from public.trip_fund_requests r join public.trip_fund_participants p on p.id = r.member_participant where r.batch_key is not null order by p.display_name`);
ok(rows.map((r) => r.n).join() === `Alex,${LONG},Dan` && rows.every((r) => r.amt === 2500 && r.status === 'pending' && r.direction === 'manager_to_member' && r.note === 'Lake day'), 'three separate pending requests of SGD 25.00 each (not 25.00 divided), one per member, with the note');
ok(await bp.locator('#tf-request-list [data-status=pending]').count() === 3 && (await one(B, 'public.get_trip_fund_summary($1)', [TRIP])).fund.cash_minor === 500, 'the manager sees three open requests; the fund still holds only Fox\'s 5.00');
// a second batch while all are open
await bp.fill('#tf-req-amount', '10');
ok(/already have an open request from you and will be skipped/.test(await txt(bp, '#tf-batch-skipped')) && (await txt(bp, '#tf-batch-total')) === '', 'a second batch shows who would be skipped and totals nothing');
const c1 = rpcLog.length; await bp.click('#tf-request-form .btn.primary');
ok(/Everyone already has an open request/.test(await txt(bp, '#tf-req-error')) && rpcLog.length === c1 && await bp.locator('.tf-confirm').count() === 0, 'sending it is refused on the screen without a call');
await bp.screenshot({ path: `${SHOTS}/batch-preview.png`, fullPage: true });
// each request is tracked on its own
const cp = cw.p; await cp.click('#tf-tab-requests'); await wake(cp); await cp.waitForTimeout(1000);
ok(await cp.locator('#tf-request-list [data-status=pending]').count() === 3 && await cp.locator('#tf-request-list >> text=I have seen this').count() === 1, 'every member sees the three requests in the list, but only the one asked can acknowledge his own');
await cp.locator('text=I have seen this').click(); await cp.waitForTimeout(900);
const ack = await q(`select p.display_name n, r.acknowledged_at is not null a from public.trip_fund_requests r join public.trip_fund_participants p on p.id = r.member_participant where r.batch_key is not null order by 1`);
ok(ack.filter((r) => r.a).map((r) => r.n).join() === LONG && ack.filter((r) => !r.a).length === 2 && (await one(B, 'public.get_trip_fund_summary($1)', [TRIP])).fund.cash_minor === 500, 'his acknowledgement is his alone and moves no money');
await bp.click('#tf-tab-requests'); await wake(bp); await bp.waitForTimeout(800);
await bp.locator(`[data-status=pending]:has-text("${LONG}") >> text=Confirm received`).click(); await bp.locator('.tf-confirm >> text=Confirm received').click(); await bp.waitForTimeout(1000);
await bp.locator('[data-status=pending]:has-text("Dan") >> text=Reject').click(); await bp.waitForTimeout(1000);
const st = Object.fromEntries((await q(`select p.display_name n, r.status s from public.trip_fund_requests r join public.trip_fund_participants p on p.id = r.member_participant where r.batch_key is not null`)).map((r) => [r.n, r.s]));
ok(st[LONG] === 'approved' && st.Dan === 'rejected' && st.Alex === 'pending' && (await one(B, 'public.get_trip_fund_summary($1)', [TRIP])).fund.cash_minor === 3000, 'one confirmed (+25.00, one contribution), one rejected, one still pending: each its own');

// ================= 4. the balance chart
const am = Object.fromEntries((await q(`select display_name n, id from public.trip_fund_participants`)).map((r) => [r.n, r.id]));
await one(B, 'public.record_trip_fund_expense($1, $2, $3, null, $4, $5::jsonb, $6)', [TRIP, 3000, 'Boat hire', 'equal', JSON.stringify([am.Alex, am[LONG], am.Bea].map((id) => ({ participant_id: id }))), crypto.randomUUID()]);
await bp.click('#tf-tab-overview'); await wake(bp); await bp.waitForTimeout(1200);
const sumB = (await one(B, 'public.get_trip_fund_summary($1)', [TRIP])).fund;
const rowsOf = async (page) => page.locator('#tf-graph .tf-bar').evaluateAll((els) => els.map((e) => ({ id: e.dataset.participant, name: e.querySelector('.tf-bar-name').textContent, val: e.querySelector('.tf-bar-val').textContent, label: e.getAttribute('aria-label'), side: e.closest('li').dataset.side, left: parseFloat(e.querySelector('.tf-bar-fill').style.left), width: parseFloat(e.querySelector('.tf-bar-fill').style.width), zero: parseFloat(e.querySelector('.tf-bar-zero').style.left), h: e.getBoundingClientRect().height, tag: e.tagName })));
let g = await rowsOf(bp);
ok(g.length === sumB.members.length && g.length === 5 && g.every((r) => r.tag === 'BUTTON'), 'the chart has one interactive button per member, departed ones included (five)');
const fmtN = (n) => (n < 0 ? '−' : n > 0 ? '+' : '') + 'SGD ' + (Math.abs(n) / 100).toFixed(2);
ok(sumB.members.every((m) => g.find((r) => r.id === m.participant_id)?.val === fmtN(m.net_minor).replace('SGD 0.00', 'SGD 0.00')), 'every bar\'s label is the balance the server calculated: ' + g.map((r) => r.name.split(' ')[0] + ' ' + r.val).join(', '));
const by = (n) => g.find((r) => r.name.startsWith(n));
ok(by('Bartholomew').side === 'pos' && by('Alex').side === 'neg' && by('Bea').side === 'neg' && by('Dan').side === 'zero' && by('Fox').side === 'pos' && by('Dan').width === 0 && by('Dan').val === 'SGD 0.00', 'positive balances draw to the right of the line, negative ones to the left, and a zero balance (Dan) has no bar and reads SGD 0.00');
const maxAbs = Math.max(...sumB.members.map((m) => Math.abs(m.net_minor))), range = Math.max(...sumB.members.map((m) => m.net_minor), 0) + Math.max(...sumB.members.map((m) => -m.net_minor), 0);
ok(g.every((r) => Math.abs(r.width - Math.max(1.5, Math.abs(sumB.members.find((m) => m.participant_id === r.id).net_minor) / range * 100)) < 0.01 || r.side === 'zero') && Math.abs(g[0].zero - Math.max(...sumB.members.map((m) => -m.net_minor), 0) / range * 100) < 0.01 && maxAbs > 0, 'bar lengths are proportional on one scale and the zero line sits where the scale puts it');
ok(by('Bartholomew').label.includes('Bartholomew-Alexander-Montgomery') && by('Fox').name.includes('left the trip') && by('Bea').name.includes('manager') && by('Bea').name.includes('you'), 'the long name is complete, the departed member is marked, the manager is marked');
await bp.screenshot({ path: `${SHOTS}/chart-desktop.png`, fullPage: true });
// a zero balance: the second chart state after an offer from Dan that is confirmed and then fully spent is awkward; Dan's -10.00 is not zero, so check zero on a fresh fund too
const order = await bp.evaluate(() => { const ids = [...document.querySelectorAll('#tf-graph .tf-bar')].map((e) => e.dataset.participant); const list = [...document.querySelectorAll('#tf-members .tf-row')].map((e) => e.dataset.participant); return JSON.stringify(ids) === JSON.stringify(list); });
ok(order, 'the chart lists members in the same order as the existing breakdown, which stays below it');
ok(await bp.evaluate(() => { const gr = document.getElementById('tf-graph'), cash = document.getElementById('tf-cash'), mem = document.getElementById('tf-members'); return !!(cash.compareDocumentPosition(gr) & 4) && !!(gr.compareDocumentPosition(mem) & 4); }), 'the chart sits below the common fund balance and above the member breakdown');
// phones: no sideways scroll, targets tall enough, long name wrapped
for (const [w, h] of [[320, 640], [375, 667], [768, 900]]) {
  const m = await open('b', { path: fundsPath, vp: { width: w, height: h }, mobile: w < 700 }); await m.p.waitForSelector('#tf-graph .tf-bar');
  const over = await m.p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const gg = await rowsOf(m.p);
  const nameBox = await m.p.locator('#tf-graph .tf-bar-name', { hasText: 'Bartholomew' }).evaluate((e) => ({ r: e.getBoundingClientRect().right, p: e.closest('.tf-bar').getBoundingClientRect().right }));
  ok(over <= 0 && gg.every((r) => r.h >= 44) && nameBox.r <= nameBox.p + 1, `${w} px: the chart does not scroll sideways, every row is at least 44 px high (${Math.round(Math.min(...gg.map((r) => r.h)))}) and the long name stays inside its row`);
  await m.p.screenshot({ path: `${SHOTS}/chart-${w}.png`, fullPage: true }); await m.ctx.close();
}
const dk = await b.newContext({ viewport: { width: 390, height: 800 } });
await dk.route(new RegExp('^' + URL_.replace(/[.]/g, '\\.') + '/'), mockFor(B));
await dk.addInitScript(([ref, sess]) => { localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ theme: 'dark' })); localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify(sess)); }, [REF, session(B, 'b@example.test')]);
const dp = await dk.newPage(); await dp.goto(BASE + fundsPath, { waitUntil: 'networkidle' }); await dp.waitForSelector('#tf-graph .tf-bar');
const dc = await dp.evaluate(() => { const f = document.querySelector('.tf-bar-fill.pos'), n = document.querySelector('.tf-bar-fill.neg'), t = document.querySelector('.tf-bar-track'); return { th: document.documentElement.dataset.theme, pos: getComputedStyle(f).backgroundColor, neg: getComputedStyle(n).backgroundColor, track: getComputedStyle(t).backgroundColor, bg: getComputedStyle(document.body).backgroundColor }; });
ok(dc.th === 'dark' && dc.pos !== dc.neg && dc.track !== dc.bg && dc.pos !== dc.track, 'dark theme: positive, negative and the track use distinct token colours'); await dp.screenshot({ path: `${SHOTS}/chart-dark.png`, fullPage: true }); await dk.close();

// ================= 5. one member's ledger
const pagesBefore = bw.ctx.pages().length;
const nameBtn = bp.locator(`#tf-graph .tf-bar[data-participant="${am[LONG]}"]`);
await bp.evaluate(() => window.scrollTo(0, 120)); const scrollBefore = await bp.evaluate(() => window.scrollY);
const histBefore = await bp.evaluate(() => history.length);
await nameBtn.focus(); await bp.keyboard.press('Enter'); await bp.waitForSelector('#tf-member:not([hidden])');
ok(bw.ctx.pages().length === pagesBefore && await bp.locator('#tf-page-overview').isHidden() && await bp.locator('.tf-tabs').isHidden(), 'opening a member (from the keyboard) shows the ledger inside the same window: no new browser window, the overview and tabs are replaced');
await bp.waitForFunction(() => document.querySelectorAll('#tf-member-entries .tf-mentry').length > 0);
const cam = sumB.members.find((m) => m.name === LONG);
ok((await txt(bp, '#tf-member-title')).startsWith(LONG) && (await txt(bp, '#tf-member-balance')) === fmtN(cam.net_minor).replace('+', '') && /Confirmed contributions SGD 25\.00 · Allocated expenditure SGD 10\.00/.test(await txt(bp, '#tf-member-parts')), 'the member page shows the name, the server\'s balance, total confirmed contributions and total allocated expenditure');
let ent = await bp.locator('#tf-member-entries .tf-mentry').evaluateAll((els) => els.map((e) => ({ kind: e.dataset.kind, text: e.querySelector('summary').innerText })));
ok(ent.length === 2 && ent[0].kind === 'expense' && /Boat hire/.test(ent[0].text) && /−SGD 10\.00/.test(ent[0].text) && ent[1].kind === 'contribution' && /\+SGD 25\.00/.test(ent[1].text), 'the history lists the contribution (+25.00) and the expenditure (−10.00, his share of 30.00), newest first, with type and date');
ok(/These entries add up to the balance/.test(await txt(bp, '#tf-member-check')) && /Showing 1–2 of 2 entries/.test(await txt(bp, '#tf-member-status')), 'the entries reconcile with the balance, and the count is shown');
await bp.locator('#tf-member-entries .tf-mentry[data-kind=expense] summary').click();
const body0 = await txt(bp, '#tf-member-entries .tf-mentry[data-kind=expense] .tf-mentry-body');
ok(/Whole transaction: SGD 30\.00 taken out of the fund/.test(body0) && /Balance after this entry/.test(body0) && /Recorded by Bea/.test(body0) && (await bp.locator('#tf-member-entries .tf-mentry[data-kind=expense] .tf-mentry-row').count()) === 3 && /\(this member\)/.test(body0), 'expanding an expenditure shows the original full amount (30.00) and the three-way allocation, marking this member');
// reversal: Bea reverses the boat hire from the overview; the member page then shows the correction without changing the original
const boat = (await one(B, 'public.list_trip_fund_activity($1)', [TRIP])).transactions.find((t) => t.description === 'Boat hire');
await one(B, 'public.reverse_trip_fund_transaction($1, $2, $3)', [boat.id, 'Wrong amount', crypto.randomUUID()]);
await wake(bp); await bp.waitForSelector('#tf-member-entries .tf-mentry[data-kind=reversal]', { timeout: 6000 });
ent = await bp.locator('#tf-member-entries .tf-mentry').evaluateAll((els) => els.map((e) => ({ kind: e.dataset.kind, open: e.open, text: e.querySelector('summary').innerText })));
ok(ent.length === 3 && ent[0].kind === 'reversal' && /\+SGD 10\.00/.test(ent[0].text) && /Reversal of an expenditure/.test(ent[0].text) && ent[1].kind === 'expense' && ent[1].open === true, 'the member page picked up the reversal (+10.00) by itself, kept the original expense entry and kept it expanded');
await bp.locator('#tf-member-entries .tf-mentry[data-kind=reversal] summary').click();
const rb = await txt(bp, '#tf-member-entries .tf-mentry[data-kind=reversal] .tf-mentry-body'), ob = await txt(bp, '#tf-member-entries .tf-mentry[data-kind=expense] .tf-mentry-body');
ok(/Reverses: “Boat hire”/.test(rb) && /Reason: Wrong amount/.test(rb) && /Reversed on .* by Bea: Wrong amount/.test(ob) && /These entries add up to the balance/.test(await txt(bp, '#tf-member-check')) && (await txt(bp, '#tf-member-balance')) === 'SGD 25.00', 'the reversal points back at the original and its reason; the original shows it was reversed; the balance returns to 25.00 and still reconciles');
// read-only for the manager too
const controls = await bp.locator('#tf-member button, #tf-member input, #tf-member select, #tf-member textarea').evaluateAll((els) => els.filter((e) => !e.hidden && e.offsetParent !== null).map((e) => (e.tagName === 'BUTTON' ? e.textContent : e.tagName)));
const MEMBER_CONTROLS = ['← Overview', '← Previous', 'Next →', 'Try again'];
if (!controls.every((t) => MEMBER_CONTROLS.includes(t))) console.log('  controls found:', JSON.stringify(controls));
ok(controls.every((t) => MEMBER_CONTROLS.includes(t)) && await bp.locator('#tf-member [data-reverse]').count() === 0, 'the member ledger is read-only even for the manager: no reverse, edit or input control');
// focus and resize
await bp.locator('#tf-member-entries .tf-mentry summary').first().focus(); await bp.evaluate(() => { window.__sum = document.activeElement; });
await bp.setViewportSize({ width: 1100, height: 450 }); await bp.waitForTimeout(150); await wake(bp); await bp.waitForTimeout(600); await bp.setViewportSize({ width: 1100, height: 900 });
ok(await bp.evaluate(() => document.activeElement === window.__sum && window.__sum.isConnected), 'a window resize and a refresh keep the same focused entry (nothing is rebuilt)');
await bp.screenshot({ path: `${SHOTS}/member-ledger.png`, fullPage: true });
// back
await bp.click('#tf-member-back'); await bp.waitForTimeout(300);
ok(await bp.locator('#tf-member').isHidden() && await bp.locator('#tf-page-overview').isVisible() && await bp.evaluate((id) => document.activeElement?.dataset?.participant === id, am[LONG]) && Math.abs((await bp.evaluate(() => window.scrollY)) - scrollBefore) < 5, 'Back returns to the overview with the same scroll position and the focus on the member\'s bar');
ok(await bp.evaluate(() => history.length) <= histBefore + 1, 'Back leaves no extra history behind');
await nameBtn.click(); await bp.waitForSelector('#tf-member:not([hidden])'); await bp.goBack(); await bp.waitForTimeout(300);
ok(await bp.locator('#tf-member').isHidden() && await bp.locator('#tf-page-overview').isVisible() && bp.url().includes('trip-funds'), 'the browser\'s own Back button also returns to the overview (and stays in Trip Funds)');
await nameBtn.click(); await bp.waitForSelector('#tf-member:not([hidden])'); await bp.keyboard.press('Escape'); await bp.waitForTimeout(300);
ok(await bp.locator('#tf-member').isHidden(), 'Escape also goes back');

// empty, loading, error
const danBar = bp.locator(`#tf-graph .tf-bar[data-participant="${am.Dan}"]`);
flags.delayLedger = 900; await danBar.click(); await bp.waitForTimeout(250);
ok(/Loading the ledger/.test(await txt(bp, '#tf-member-status')), 'the member page says it is loading while the ledger is on its way');
await bp.waitForTimeout(1200); flags.delayLedger = 0;
ok(await bp.locator('#tf-member-entries .tf-mentry').count() === 0 && /No entries yet/.test(await txt(bp, '#tf-member-entries')) && /SGD 0.00/.test(await txt(bp, '#tf-member-balance')) && /Showing 0 of 0/.test(await txt(bp, '#tf-member-status')), 'a member with no entries (Dan: his request was rejected) shows an empty state, a zero balance and the count');
await bp.click('#tf-member-back'); await bp.waitForTimeout(200);
flags.failLedger = true; await danBar.click(); await bp.waitForSelector('#tf-member-error:not([hidden])', { timeout: 6000 });
ok(/could not be loaded: ledger unavailable/.test(await txt(bp, '#tf-member-error')) && await bp.locator('#tf-member-error button').isVisible(), 'a failed load shows the reason and a Try again button instead of an empty ledger');
flags.failLedger = false; await bp.locator('#tf-member-error button').click(); await bp.waitForFunction(() => document.getElementById('tf-member-error').hidden && /Showing 0 of 0/.test(document.getElementById('tf-member-status').textContent));
ok(true, 'Try again loads the ledger'); await bp.click('#tf-member-back');

// ================= 6. pagination (a long history)
for (let i = 0; i < 17; i++) {
  const e = await one(B, 'public.record_trip_fund_expense($1, $2, $3, null, $4, $5::jsonb, $6)', [TRIP, 100 + i, 'Snack ' + i, 'equal', JSON.stringify([{ participant_id: am[LONG] }, { participant_id: am.Alex }]), crypto.randomUUID()]);
  await one(B, 'public.reverse_trip_fund_transaction($1, $2, $3)', [e.id, 'cancel ' + i, crypto.randomUUID()]);
}
await bp.reload({ waitUntil: 'networkidle' }); await bp.waitForSelector('#tf-graph .tf-bar');
await bp.locator(`#tf-graph .tf-bar[data-participant="${am[LONG]}"]`).click(); await bp.waitForFunction(() => document.querySelectorAll('#tf-member-entries .tf-mentry').length > 0);
ok(await bp.locator('#tf-member-entries .tf-mentry').count() === 30 && await bp.locator('#tf-member-pager-next').isEnabled() && await bp.locator('#tf-member-pager-prev').isDisabled() && /Showing 1–30 of 37 entries/.test(await txt(bp, '#tf-member-status')) && /Page 1 of 2 · 37 entries/.test(await txt(bp, '#tf-member-pager-label')) && !/add up to the balance\./.test(await txt(bp, '#tf-member-check')) && /end at the member/.test(await txt(bp, '#tf-member-check')), 'a long history shows 30 entries a page (37 in all, "Page 1 of 2") with Previous off and Next on; the check covers the page only');
ok(rpcLog.filter((r) => r.fn === 'get_trip_fund_member_ledger').every((r) => r.args.p_limit <= 100) && !rpcLog.some((r) => r.fn === 'list_trip_fund_activity' && r.args.p_limit > 30), 'the member page asks the server for pages; it does not download the whole fund history to filter it');
const ids1 = await bp.locator('#tf-member-entries .tf-mentry').evaluateAll((els) => els.map((e) => e.dataset.tx));
await bp.locator('#tf-member-pager-next').focus(); await bp.keyboard.press('Enter'); await bp.waitForFunction(() => document.querySelectorAll('#tf-member-entries .tf-mentry').length === 7);
const ids2 = await bp.locator('#tf-member-entries .tf-mentry').evaluateAll((els) => els.map((e) => e.dataset.tx));
ok(ids2.length === 7 && !ids2.some((x) => ids1.includes(x)) && new Set([...ids1, ...ids2]).size === 37 && await bp.locator('#tf-member-pager-next').isDisabled() && /Showing 31–37 of 37/.test(await txt(bp, '#tf-member-status')) && /Page 2 of 2/.test(await txt(bp, '#tf-member-pager-label')) && /follow on from each other/.test(await txt(bp, '#tf-member-check')), 'Next (from the keyboard) shows the last 7 entries: none repeated, Next is off, the page chains down to zero');
ok(await bp.evaluate(() => document.activeElement?.id === 'tf-member-pager-prev'), 'keyboard focus moves to Previous when Next switches itself off (it is not lost to the page)');
const lastTxt = await txt(bp, '#tf-member-entries .tf-mentry:last-child summary');
ok(/Contribution/.test(lastTxt) && /\+SGD 25\.00/.test(lastTxt), 'the oldest entry is at the bottom: the contribution');
await bp.click('#tf-member-pager-prev'); await bp.waitForFunction(() => document.querySelectorAll('#tf-member-entries .tf-mentry').length === 30);
ok(await bp.locator('#tf-member-pager-prev').isDisabled(), 'Previous returns to page 1');
await bp.click('#tf-member-pager-next'); await bp.waitForFunction(() => document.querySelectorAll('#tf-member-entries .tf-mentry').length === 7);

// ================= 6b. the Ledger and Requests tabs: 30 a page, Previous / Next, count, page kept
await bp.click('#tf-member-back'); await bp.waitForTimeout(300);
const totalTx = (await q('select count(*)::int n from public.trip_fund_transactions'))[0].n;
await bp.click('#tf-tab-ledger'); await bp.waitForFunction(() => document.querySelectorAll('#tf-ledger .tf-entry').length === 30);
const led1 = await bp.locator('#tf-ledger .tf-entry').evaluateAll((els) => els.map((e) => e.dataset.tx));
ok(new RegExp(`Page 1 of ${Math.ceil(totalTx / 30)} · ${totalTx} entries`).test(await txt(bp, '#tf-ledger-pager-label')) && await bp.locator('#tf-ledger-pager-prev').isDisabled() && await bp.locator('#tf-ledger-pager-next').isEnabled() && await bp.locator('#tf-more').count() === 0, `Ledger: 30 entries, "Page 1 of ${Math.ceil(totalTx / 30)} · ${totalTx} entries", Previous off, no more "Load older entries"`);
const fullBefore = rpcLog.filter((r) => r.fn === 'list_trip_fund_activity' && r.args.p_limit > 30).length;
await bp.locator('#tf-ledger .tf-entry').nth(1).locator('summary').click(); // expand "Shares" on page 1
await bp.locator('#tf-ledger-pager-next').click(); await bp.waitForFunction((n) => document.querySelectorAll('#tf-ledger .tf-entry').length === n, totalTx - 30);
const led2 = await bp.locator('#tf-ledger .tf-entry').evaluateAll((els) => els.map((e) => e.dataset.tx));
ok(led2.length === totalTx - 30 && !led2.some((x) => led1.includes(x)) && /Page 2 of/.test(await txt(bp, '#tf-ledger-pager-label')) && await bp.locator('#tf-ledger-pager-next').isDisabled() && await bp.locator('#tf-ledger-pager-prev').isEnabled(), 'Ledger page 2: the rest, none repeated, Next off, Previous on');
ok(rpcLog.filter((r) => r.fn === 'list_trip_fund_activity' && r.args.p_limit > 30).length === fullBefore && rpcLog.filter((r) => r.fn === 'list_trip_fund_activity').every((r) => r.args.p_limit <= 30), 'the ledger asks for 30 rows a page by cursor; it never downloads the whole ledger');
// a new entry arrives while the reader is on page 2: page 2 keeps its rows, the total grows, the page number stays
const k2 = await one(B, 'public.record_trip_fund_expense($1, $2, $3, null, $4, $5::jsonb, $6)', [TRIP, 555, 'Late taxi', 'equal', JSON.stringify([{ participant_id: am.Alex }, { participant_id: am.Bea }]), crypto.randomUUID()]);
await wake(bp); await bp.waitForFunction((n) => new RegExp(`${n} entries`).test(document.getElementById('tf-ledger-pager-label').textContent), totalTx + 1, { timeout: 8000 });
const led2b = await bp.locator('#tf-ledger .tf-entry').evaluateAll((els) => els.map((e) => e.dataset.tx));
ok(/Page 2 of/.test(await txt(bp, '#tf-ledger-pager-label')) && led2b.join() === led2.join() && !led2b.includes(k2.id), 'an entry posted while on page 2 does not move page 2 (no duplicate, nothing skipped); the count and page total update');
// leaving for a member's ledger and coming back keeps the page
await bp.click('#tf-tab-overview'); await bp.locator(`#tf-graph .tf-bar[data-participant="${am.Alex}"]`).click(); await bp.waitForSelector('#tf-member:not([hidden])'); await bp.click('#tf-member-back'); await bp.waitForTimeout(250);
await bp.click('#tf-tab-ledger');
ok(/Page 2 of/.test(await txt(bp, '#tf-ledger-pager-label')) && (await bp.locator('#tf-ledger .tf-entry').evaluateAll((els) => els.map((e) => e.dataset.tx))).join() === led2.join(), 'after opening a member ledger and going Back, the Ledger is still on page 2');
await bp.click('#tf-ledger-pager-prev'); await bp.waitForFunction(() => /Page 1 of/.test(document.getElementById('tf-ledger-pager-label').textContent) && document.querySelectorAll('#tf-ledger .tf-entry').length === 30);
ok((await bp.locator('#tf-ledger .tf-entry').first().getAttribute('data-tx')) === k2.id, 'Previous returns to page 1, which now starts with the new entry');
// requests: 33 more directly (the per-person limits are not under test), then 30 a page
const fid = (await q('select id from public.trip_funds'))[0].id;
for (let i = 0; i < 33; i++) await db.exec(`insert into public.trip_fund_requests (fund_id, requester_participant, member_participant, direction, amount_minor, note, idempotency_key, created_at) values ('${fid}', '${am.Bea}', '${am.Bea}', 'member_to_manager', ${300 + i}, 'bulk ${i}', '${crypto.randomUUID()}', now() + interval '${i + 1} seconds')`);
const totalRq = (await q('select count(*)::int n from public.trip_fund_requests'))[0].n;
await db.exec(`update public.trip_funds set revision = revision + 1`); await wake(bp); await bp.waitForTimeout(800);
await bp.click('#tf-tab-requests'); await bp.waitForFunction(() => document.querySelectorAll('#tf-request-list .tf-req').length === 30);
ok(new RegExp(`Page 1 of ${Math.ceil(totalRq / 30)} · ${totalRq} requests`).test(await txt(bp, '#tf-request-pager-label')) && await bp.locator('#tf-request-pager-prev').isDisabled(), `Requests: 30 a page, "Page 1 of ${Math.ceil(totalRq / 30)} · ${totalRq} requests"`);
const rq1 = await bp.locator('#tf-request-list .tf-req').evaluateAll((els) => els.map((e) => e.dataset.request));
await bp.locator('#tf-request-pager-next').click(); await bp.waitForFunction(() => /Page 2 of/.test(document.getElementById('tf-request-pager-label').textContent));
const rq2 = await bp.locator('#tf-request-list .tf-req').evaluateAll((els) => els.map((e) => e.dataset.request));
ok(rq2.length > 0 && !rq2.some((x) => rq1.includes(x)), 'Requests page 2 shows other requests, none repeated');
await bp.click('#tf-tab-ledger'); await bp.click('#tf-tab-requests');
ok(/Page 2 of/.test(await txt(bp, '#tf-request-pager-label')), 'switching tabs keeps the Requests page');
await bp.locator('#tf-req-open-only').check(); await bp.waitForFunction(() => /Page 1/.test(document.getElementById('tf-request-pager-label').textContent));
ok((await bp.locator('#tf-request-list .tf-req').evaluateAll((els) => els.every((e) => e.dataset.status === 'pending'))) && /Page 1/.test(await txt(bp, '#tf-request-pager-label')), 'the open-only filter resets to page 1 and lists only open requests');
await bp.locator('#tf-req-open-only').uncheck(); await bp.waitForFunction(() => /Page 1 of/.test(document.getElementById('tf-request-pager-label').textContent));
// narrow screens: the controls fit and stay at least 44px tall
for (const w of [320, 375, 768]) {
  await bp.setViewportSize({ width: w, height: 800 }); await bp.waitForTimeout(150);
  const m = await bp.evaluate(() => { const n = document.getElementById('tf-request-pager'), r = n.getBoundingClientRect(); return { fits: r.right <= innerWidth + 1 && n.scrollWidth <= n.clientWidth + 1, tall: [...n.querySelectorAll('button')].every((x) => x.getBoundingClientRect().height >= 43), page: document.documentElement.scrollWidth <= innerWidth }; });
  ok(m.fits && m.tall && m.page, `pager controls fit and are touch-sized at ${w}px, no sideways scroll`);
}
await bp.setViewportSize({ width: 1100, height: 900 });
// an error shows a reason and Try again
flags.failActivity = true; await bp.click('#tf-tab-ledger'); await bp.locator('#tf-ledger-pager-next').click(); await bp.waitForSelector('#tf-ledger-error:not([hidden])', { timeout: 6000 });
ok(/could not be loaded/.test(await txt(bp, '#tf-ledger-error')), 'a failed ledger page shows the reason and a Try again button'); flags.failActivity = false;
await bp.locator('#tf-ledger-error button').click(); await bp.waitForSelector('#tf-ledger-error', { state: 'hidden', timeout: 6000 });
ok(await bp.locator('#tf-ledger .tf-entry').count() > 0, 'Try again loads the page');
await bp.screenshot({ path: `${SHOTS}/ledger-pager.png`, fullPage: true });

// ================= 7. access and unrelated trips
const ew = await open('e', { path: fundsPath }); await ew.p.waitForSelector('#tf-gone, #tf-loading', { timeout: 6000 });
ok(await ew.p.locator('#tf-graph, #tf-member').count() === 0 && !/SGD|Alex|Bea|Bartholomew/.test(await ew.p.textContent('#trip-funds')), 'a signed-in stranger sees neither the chart nor any member ledger'); await ew.ctx.close();
const foxRows = rpcLog.filter((r) => r.uid === E && r.fn === 'get_trip_fund_member_ledger');
ok(foxRows.length === 0, 'and the page did not even ask for a member ledger');
// the removed member's open window blanks; the others keep their view
const mid = (await as(db, A, 'select * from public.list_trip_members($1)', [TRIP])).find((m) => m.display_name === LONG).member_id;
await one(A, 'public.remove_member($1, $2)', [TRIP, mid]);
await wake(cw.p); await cw.p.waitForSelector('#tf-gone', { timeout: 6000 });
ok(await cw.p.locator('#tf-graph, #tf-member-entries').count() === 0 && !/SGD/.test(await cw.p.textContent('#trip-funds')), 'a member removed while looking at the fund loses the chart and the amounts on the next refresh');
await bp.click('#tf-tab-overview'); await wake(bp); await bp.waitForTimeout(1000);
ok(/left the trip/.test(await bp.locator(`#tf-graph .tf-bar[data-participant="${am[LONG]}"] .tf-bar-name`).innerText()), 'the others still see the departed member in the chart, marked as having left');
await bp.locator(`#tf-graph .tf-bar[data-participant="${am[LONG]}"]`).click(); await bp.waitForFunction(() => document.querySelectorAll('#tf-member-entries .tf-mentry').length > 0);
ok(/left the trip/.test(await txt(bp, '#tf-member-title')) && /These entries add up|follow on from each other/.test(await txt(bp, '#tf-member-check')), 'a departed member\'s ledger is still readable, with the history intact');
ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
for (const w of [aw, bw, cw]) await w.ctx.close().catch(() => {});
await b.close(); await db.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
