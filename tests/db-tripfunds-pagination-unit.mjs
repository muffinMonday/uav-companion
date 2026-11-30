// Trip Funds pagination on a real Postgres (PGlite): page counts on list_trip_fund_activity and the keyset-paged list_trip_fund_requests.
// Migration 20261201110000_trip_funds_pagination.sql. No browser, no network.
import { makeDb, as, refused, A, B, C } from './lib-db.mjs';
let failed = 0;
const ok = (c, m) => { if (!c) failed++; console.log((c ? 'PASS' : 'FAIL') + '  ' + m); };

const db = await makeDb();
const one = async (uid, sql, params = []) => (await as(db, uid, `select ${sql} as r`, params))[0].r;
const rows = (uid, sql, params = []) => as(db, uid, sql, params);
const refusedFn = (uid, call, params = []) => refused(db, uid, `select ${call}`, params);
const TRIP = '7f000000-0000-4000-8000-0000000000c1';
const F = '66666666-6666-6666-6666-666666666666'; // invited only
await db.exec(`insert into auth.users (id, email) values ('${F}', 'f@example.test')`);
const uuid = () => crypto.randomUUID();
for (const [u, n] of [[A, 'Alex'], [B, 'Bea'], [C, 'Cam'], [F, 'Fay']]) await one(u, 'public.ensure_profile($1)', [n]);
const codeOf = async (u) => (await one(u, 'public.ensure_profile()')).friend_code;
for (const other of [B, F]) { const r = await one(A, 'public.request_friend($1)', [await codeOf(other)]); await one(other, 'public.respond_friend($1, true)', [r.id]); }
const friendId = async (name) => (await rows(A, 'select * from public.list_friends()')).find((f) => f.display_name === name).id;
await one(A, 'public.share_trip($1::jsonb)', [JSON.stringify({ v: 1, trip: { id: TRIP, name: 'Wuhan' }, items: [] })]);
await one(A, 'public.invite_to_trip($1, $2)', [TRIP, await friendId('Bea')]); await one(B, 'public.respond_trip_invite($1, true)', [TRIP]);
await one(A, 'public.invite_to_trip($1, $2)', [TRIP, await friendId('Fay')]);
const M = Object.fromEntries((await rows(A, 'select * from public.list_trip_members($1)', [TRIP])).map((m) => [m.display_name, m.member_id]));
await one(A, 'public.enable_trip_fund($1, $2, $3)', [TRIP, 'SGD', M.Alex]);
const P = Object.fromEntries((await one(A, 'public.get_trip_fund_summary($1)', [TRIP])).fund.members.map((m) => [m.name, m.participant_id]));
const act = (uid, lim = 30, at = null, id = null) => one(uid, 'public.list_trip_fund_activity($1, $2, $3, $4)', [TRIP, lim, at, id]);
const reqs = (uid, lim = 30, at = null, id = null, pending = false) => one(uid, 'public.list_trip_fund_requests($1, $2, $3, $4, $5)', [TRIP, lim, at, id, pending]);

// ================= permissions
ok(/permission denied/.test(await refusedFn(null, `public.list_trip_fund_requests('${TRIP}')`)), 'a visitor who is not signed in cannot read the request list');
ok(/trip not found/.test(await refusedFn(C, `public.list_trip_fund_requests('${TRIP}')`)) && /trip not found/.test(await refusedFn(F, `public.list_trip_fund_requests('${TRIP}')`)), 'a stranger and an invited-only person get "trip not found", as for the ledger');
ok(/permission denied/.test(await refusedFn(null, `public.list_trip_fund_activity('${TRIP}')`)) && /trip not found/.test(await refusedFn(C, `public.list_trip_fund_activity('${TRIP}')`)), 'the activity function keeps its access rule');
const empty = await reqs(B), emptyAct = await act(B);
ok(empty.total === 0 && empty.requests.length === 0 && !empty.has_more && emptyAct.transaction_count === 0 && emptyAct.request_count === 0, 'an empty fund has zero totals and no rows');

// ================= data: 33 confirmed contributions through the real functions, then 40 more requests by direct insert (the per-person limits are not under test)
for (let i = 0; i < 33; i++) { const r = await one(A, 'public.create_fund_request($1, $2, $3, $4, $5)', [TRIP, P.Bea, 100 + i, 'c' + i, uuid()]); await one(A, 'public.resolve_fund_request($1, $2, $3)', [r.id, 'approve', uuid()]); }
const fundId = (await db.query(`select id from public.trip_funds where trip_id = '${TRIP}'`)).rows[0].id;
for (let i = 0; i < 40; i++) await db.exec(`insert into public.trip_fund_requests (fund_id, requester_participant, member_participant, direction, amount_minor, note, idempotency_key, created_at) values ('${fundId}', '${P.Bea}', '${P.Bea}', 'member_to_manager', ${500 + i}, 'p${i}', '${uuid()}', now() + interval '${i + 1} seconds')`);
const walk = async (fn, key, who = B, pending = false) => { const out = []; let before = null, pages = 0, last; for (;;) { const p = await fn(who, before, pending); pages++; last = p; out.push(...p[key]); if (!p.has_more) break; const l = p[key][p[key].length - 1]; before = { at: l.created_at, id: l.id }; } return { out, pages, first: last }; };

// ================= ledger counts and pages
const a1 = await act(B);
ok(a1.transaction_count === 33 && a1.request_count === 73 && a1.transactions.length === 30 && a1.has_more === true && a1.requests.length === 73, 'page 1 of the activity carries the totals (33 entries, 73 requests) and its old keys (30 rows, has_more, the requests)');
const led = await walk(async (u, b) => (b ? act(u, 30, b.at, b.id) : act(u, 30)), 'transactions');
ok(led.pages === 2 && led.out.length === 33 && new Set(led.out.map((t) => t.id)).size === 33, 'the ledger is two pages (30 + 3) with every entry once');
ok(led.out.every((t, i, all) => i === 0 || (all[i - 1].created_at > t.created_at || (all[i - 1].created_at === t.created_at && all[i - 1].id > t.id))), 'entries stay newest first across pages');
const a2 = await act(B, 30, a1.transactions[29].created_at, a1.transactions[29].id);
ok(a2.transactions.length === 3 && !a2.has_more && a2.requests.length === 0 && a2.transaction_count === 33, 'a later ledger page has no requests but still reports the total');

// ================= request pages
const r1 = await reqs(B);
ok(r1.total === 73 && r1.requests.length === 30 && r1.has_more === true && r1.revision >= 1, 'request page 1: 30 of 73, with more');
const rq = await walk(async (u, b, p) => (b ? reqs(u, 30, b.at, b.id, p) : reqs(u, 30, null, null, p)), 'requests');
ok(rq.pages === 3 && rq.out.length === 73 && new Set(rq.out.map((r) => r.id)).size === 73 && rq.first.requests.length === 13, 'the request list is three pages (30 + 30 + 13), each request once');
ok(rq.out.every((r, i, all) => i === 0 || all[i - 1].created_at >= r.created_at), 'requests are newest first');
ok((await reqs(B, 30)).requests.length === 30 && (await reqs(B, 0)).requests.length === 1 && (await reqs(B, 1000)).requests.length === 73 && (await reqs(B, null)).requests.length === 30, 'limit: 0 is raised to 1, 1000 capped at 100, null defaults to 30');
const pend = await walk(async (u, b, p) => (b ? reqs(u, 30, b.at, b.id, p) : reqs(u, 30, null, null, p)), 'requests', B, true);
ok(pend.out.length === 40 && pend.out.every((r) => r.status === 'pending') && (await reqs(B, 30, null, null, true)).total === 40, 'the open-only filter keeps pending requests and counts only them');
ok(!JSON.stringify([r1, a1]).match(/user_id|-1111-1111-1111|-2222-2222-2222/), 'no user id appears in either answer');

// ================= new records while paging: no duplicates, no skips
const second = { at: r1.requests[29].created_at, id: r1.requests[29].id };
const before2 = await reqs(B, 30, second.at, second.id);
for (let i = 0; i < 3; i++) await db.exec(`insert into public.trip_fund_requests (fund_id, requester_participant, member_participant, direction, amount_minor, note, idempotency_key, created_at) values ('${fundId}', '${P.Bea}', '${P.Bea}', 'member_to_manager', ${900 + i}, 'new${i}', '${uuid()}', now() + interval '1 hour')`);
const after2 = await reqs(B, 30, second.at, second.id), now1 = await reqs(B);
ok(after2.requests.map((r) => r.id).join() === before2.requests.map((r) => r.id).join() && after2.total === 76, 'three new requests arriving while on page 2 leave page 2 exactly as it was; only the total grows');
ok(now1.requests.slice(0, 3).every((r) => /^new/.test(r.note)) && now1.requests.length === 30, 'they appear at the top of page 1');
const t0 = await act(B), lastTx = t0.transactions[29];
const k = await one(A, 'public.create_fund_request($1, $2, $3, $4, $5)', [TRIP, P.Bea, 777, 'late', uuid()]); await one(A, 'public.resolve_fund_request($1, $2, $3)', [k.id, 'approve', uuid()]);
const t1 = await act(B, 30, lastTx.created_at, lastTx.id);
ok(t1.transactions.map((t) => t.id).join() === a2.transactions.map((t) => t.id).join() && t1.transaction_count === 34, 'a ledger entry posted while on page 1 does not change page 2; the total becomes 34');

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
