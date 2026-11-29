// Trip Funds on a real Postgres (PGlite): permissions, requests, ledger math, lifecycle. No browser, no network.
import { makeDb, as, refused, A, B, C, D } from './lib-db.mjs';
let failed = 0;
const ok = (c, m) => { if (!c) failed++; console.log((c ? 'PASS' : 'FAIL') + '  ' + m); };

const db = await makeDb();
const one = async (uid, sql, params = []) => (await as(db, uid, `select ${sql} as r`, params))[0].r;
const rows = (uid, sql, params = []) => as(db, uid, sql, params);
const TRIP = '7f000000-0000-4000-8000-000000000001';
const E = '55555555-5555-5555-5555-555555555555'; // joined, then removed
const F = '66666666-6666-6666-6666-666666666666'; // invited only
await db.exec(`insert into auth.users (id, email) values ('${E}', 'e@example.test'), ('${F}', 'f@example.test')`);
const uuid = () => crypto.randomUUID();

// A owns the trip; B and E joined; F invited; C is a stranger; D is a friend who is not in the trip
for (const [u, n] of [[A, 'Alex'], [B, 'Bea'], [C, 'Cam'], [D, 'Dee'], [E, 'Eli'], [F, 'Fay']]) await one(u, 'public.ensure_profile($1)', [n]);
const codeOf = async (u) => (await one(u, 'public.ensure_profile()')).friend_code;
for (const other of [B, E, F]) { const r = await one(A, 'public.request_friend($1)', [await codeOf(other)]); await one(other, 'public.respond_friend($1, true)', [r.id]); }
const friendId = async (name) => (await rows(A, 'select * from public.list_friends()')).find((f) => f.display_name === name).id;
await one(A, 'public.share_trip($1::jsonb)', [JSON.stringify({ v: 1, trip: { id: TRIP, name: 'Wuhan' }, items: [] })]);
for (const [u, n] of [[B, 'Bea'], [E, 'Eli'], [F, 'Fay']]) { await one(A, 'public.invite_to_trip($1, $2)', [TRIP, await friendId(n)]); if (u !== F) await one(u, 'public.respond_trip_invite($1, true)', [TRIP]); }
const mem = async (uid = A) => Object.fromEntries((await rows(uid, 'select * from public.list_trip_members($1)', [TRIP])).map((m) => [m.display_name, m.member_id]));
const M = await mem();
const sum = (uid, trip = TRIP) => one(uid, 'public.get_trip_fund_summary($1)', [trip]);
const refusedFn = (uid, call, params = []) => refused(db, uid, `select ${call}`, params);

// ================= Phase 1: foundation and permissions
for (const t of ['trip_funds', 'trip_fund_participants', 'trip_fund_transactions', 'trip_fund_allocations', 'trip_fund_requests', 'trip_fund_audit_events']) {
  ok(/permission denied/.test(await refused(db, A, `select * from public.${t}`)) && /permission denied/.test(await refused(db, A, `insert into public.${t} default values`)) && /permission denied/.test(await refused(db, null, `select * from public.${t}`)), `${t}: no direct read or write for a signed-in user or a visitor`);
}
for (const call of ['public.tf_load(null::uuid, false)', 'public.tf_summary(null::uuid, null::uuid)', 'public.tf_participant(null::uuid, null::uuid)', "public.tf_audit(null::uuid, null::uuid, 'x', null::uuid, '{}'::jsonb)"]) {
  ok(/permission denied/.test(await refusedFn(A, call)), `${call.split('(')[0]} is internal, not callable through the API`);
}
for (const call of [`public.get_trip_fund_summary('${TRIP}')`, `public.enable_trip_fund('${TRIP}', 'SGD', '${M.Alex}')`, `public.set_trip_fund_manager('${TRIP}', '${M.Alex}')`]) {
  ok(/permission denied/.test(await refusedFn(null, call)), 'a visitor who is not signed in cannot call ' + call.split('(')[0]);
}
ok((await sum(A)).fund === null && (await sum(A)).is_owner === true && (await sum(B)).is_owner === false, 'before activation: no fund, and only the owner is told they are the owner');
ok(/trip not found/.test(await refusedFn(C, `public.get_trip_fund_summary('${TRIP}')`)) && /trip not found/.test(await refusedFn(F, `public.get_trip_fund_summary('${TRIP}')`)), 'a stranger and an invited-only person cannot read it (same message as an unknown trip)');
ok(/only|not found/.test(await refusedFn(B, `public.enable_trip_fund('${TRIP}', 'SGD', '${M.Bea}')`)), 'a member who is not the owner cannot enable the fund');
ok(/not found/.test(await refusedFn(C, `public.enable_trip_fund('${TRIP}', 'SGD', '${M.Alex}')`)), 'nor a stranger');
ok(/not supported/.test(await refusedFn(A, `public.enable_trip_fund('${TRIP}', 'JPY', '${M.Alex}')`)) && /not supported/.test(await refusedFn(A, `public.enable_trip_fund('${TRIP}', null, '${M.Alex}')`)), 'a currency outside the two-decimal list is refused');
ok(/joined member/.test(await refusedFn(A, `public.enable_trip_fund('${TRIP}', 'SGD', '${M.Fay}')`)) && /joined member/.test(await refusedFn(A, `public.enable_trip_fund('${TRIP}', 'SGD', '${uuid()}')`)), 'the manager must be a joined member (an invitation or an unknown id is refused)');
let s = await one(A, 'public.enable_trip_fund($1, $2, $3)', [TRIP, 'SGD', M.Bea]);
ok(s.fund.state === 'active' && s.fund.currency === 'SGD' && s.fund.cash_minor === 0 && s.fund.members.length === 3 && s.fund.members.every((m) => m.net_minor === 0) && s.fund.is_owner && !s.fund.is_manager, 'the owner enables it: active, SGD, zero cash, three participants, owner is not the manager');
const asB = await sum(B);
ok(asB.fund.is_manager && !asB.fund.is_owner && asB.fund.members.find((m) => m.is_me).name === 'Bea' && asB.fund.members.find((m) => m.is_manager).name === 'Bea', 'the manager sees themselves as manager');
ok(!JSON.stringify(asB).match(/user_id|[0-9a-f]{8}-1111-1111/), 'no user id appears in the summary');
ok(JSON.stringify((await one(A, 'public.enable_trip_fund($1, $2, $3)', [TRIP, 'SGD', M.Bea])).fund.members) === JSON.stringify(s.fund.members), 'enabling again with the same settings changes nothing');
ok(/already set up/.test(await refusedFn(A, `public.enable_trip_fund('${TRIP}', 'USD', '${M.Bea}')`)), 'a different currency afterwards is refused');
ok((await rows(A, 'select count(*)::int n from public.get_trip_fund_summary($1) r', [TRIP]))[0].n === 1, 'summary is one object');
ok(/only the trip owner/.test(await refusedFn(B, `public.set_trip_fund_manager('${TRIP}', '${M.Bea}')`)) && /not found/.test(await refusedFn(C, `public.set_trip_fund_manager('${TRIP}', '${M.Bea}')`)), 'only the owner appoints the manager');
ok(/joined member/.test(await refusedFn(A, `public.set_trip_fund_manager('${TRIP}', '${M.Fay}')`)), 'the new manager must be joined');
const rev0 = (await sum(A)).fund.revision;
s = await one(A, 'public.set_trip_fund_manager($1, $2)', [TRIP, M.Alex]);
ok(s.fund.is_manager && s.fund.revision === rev0 + 1 && !(await sum(B)).fund.is_manager, 'the owner appoints themselves; the old manager loses the role; revision moves');
ok((await one(A, 'public.set_trip_fund_manager($1, $2)', [TRIP, M.Alex])).fund.revision === rev0 + 1, 'appointing the same manager again changes nothing');
ok((await db.query(`select action from public.trip_fund_audit_events order by id`)).rows.map((r) => r.action).join() === 'enabled,manager_set,manager_set', 'the audit log has the three events');
{
  // history is immutable even for the database owner role used by the functions
  const bad = async (sql) => { try { await db.exec(sql); return null; } catch (e) { return String(e.message); } };
  ok(/cannot be deleted/.test(await bad(`delete from public.trip_fund_audit_events`)) && /cannot be changed/.test(await bad(`update public.trip_fund_audit_events set action = 'x'`)), 'audit events cannot be edited or deleted');
}
ok((await db.query(`select doc from public.shared_trips where id = '${TRIP}'`)).rows[0].doc.fund === undefined, 'the shared-trip document is unchanged by the fund');

// ================= Phase 2: contribution requests and confirmation
const P = Object.fromEntries((await sum(A)).fund.members.map((m) => [m.name, m.participant_id]));
const req = (uid, target, amt, note, key = uuid()) => one(uid, 'public.create_fund_request($1, $2, $3, $4, $5)', [TRIP, target, amt, note, key]);
const resolve = (uid, id, action, key = uuid()) => one(uid, 'public.resolve_fund_request($1, $2, $3)', [id, action, key]);
const cash = async (uid = A) => (await sum(uid)).fund.cash_minor;
const bal = async (name, uid = A) => (await sum(uid)).fund.members.find((m) => m.name === name);
const bad = async (sql) => { try { await db.exec(sql); return null; } catch (e) { return String(e.message); } };
ok(/choose a member|not in the trip/.test(await refusedFn(A, `public.create_fund_request('${TRIP}', '${uuid()}', 100, null, '${uuid()}')`)), 'the manager cannot ask a participant that does not exist');
for (const [what, amt, note] of [['zero', 0, null], ['negative', -5, null], ['over the limit', 10000000001, null], ['null', null, null], ['a long note', 100, 'x'.repeat(201)]]) {
  ok(/amount|too long/.test(await refusedFn(B, `public.create_fund_request('${TRIP}', null, $1, $2, '${uuid()}')`, [amt, note])), 'a request with ' + (what === 'a long note' ? what : what + ' amount') + ' is refused');
}
ok(/trip not found/.test(await refusedFn(C, `public.create_fund_request('${TRIP}', null, 100, null, '${uuid()}')`)) && /trip not found/.test(await refusedFn(F, `public.create_fund_request('${TRIP}', null, 100, null, '${uuid()}')`)), 'strangers and invited-only people cannot request');
const kReq = uuid();
const r1 = await req(A, P.Bea, 5000, 'Dinner kitty  ', kReq);
ok(r1.direction === 'manager_to_member' && r1.status === 'pending' && r1.amount_minor === 5000 && r1.note === 'Dinner kitty' && r1.member.name === 'Bea' && r1.requester.name === 'Alex', 'the manager asks Bea for 50.00: a pending manager_to_member request, note trimmed');
ok((await req(A, P.Bea, 5000, 'Dinner kitty', kReq)).id === r1.id && (await db.query('select count(*)::int n from public.trip_fund_requests')).rows[0].n === 1, 'the same key again returns the same request');
ok(/different request/.test(await refusedFn(A, `public.create_fund_request('${TRIP}', '${P.Bea}', 6000, null, '${kReq}')`)), 'the key cannot be reused for another request');
ok(await cash() === 0 && (await bal('Bea')).net_minor === 0, 'a pending request changes no balance');
ok(/not found/.test(await refusedFn(E, `public.acknowledge_fund_request('${r1.id}')`)) && /not found/.test(await refusedFn(C, `public.acknowledge_fund_request('${r1.id}')`)), 'only the person asked can acknowledge (a stranger sees "not found")');
const ack = await one(B, 'public.acknowledge_fund_request($1)', [r1.id]);
ok(ack.acknowledged_at && ack.status === 'pending' && await cash() === 0 && (await bal('Bea')).net_minor === 0, 'Bea acknowledges: nothing moves');
ok(/only the fund manager/.test(await refusedFn(B, `public.resolve_fund_request('${r1.id}', 'approve', '${uuid()}')`)) && /only the fund manager/.test(await refusedFn(B, `public.resolve_fund_request('${r1.id}', 'reject', '${uuid()}')`)), 'the member cannot approve or reject a request');
ok(/not found/.test(await refusedFn(C, `public.resolve_fund_request('${r1.id}', 'approve', '${uuid()}')`)) && /unknown action/.test(await refusedFn(A, `public.resolve_fund_request('${r1.id}', 'pay', '${uuid()}')`)), 'a stranger cannot resolve; an unknown action is refused');
ok(/only the person who made/.test(await refusedFn(B, `public.resolve_fund_request('${r1.id}', 'cancel', '${uuid()}')`)), 'only the requester cancels');
ok(/offer your own/.test(await refusedFn(B, `public.create_fund_request('${TRIP}', '${P.Eli}', 100, null, '${uuid()}')`)), 'a member cannot request on behalf of someone else');
const offer = await req(B, null, 3000, 'Paid Alex cash');
ok(offer.direction === 'member_to_manager' && offer.member.name === 'Bea' && offer.requester.name === 'Bea', 'Bea offers a 30.00 deposit: member_to_manager');
const k1 = uuid();
let ap = await resolve(A, offer.id, 'approve', k1);
ok(ap.request.status === 'approved' && ap.transaction.kind === 'contribution' && ap.transaction.amount_minor === 3000 && ap.transaction.allocations.length === 1 && ap.transaction.self_confirmed === false, 'the manager confirms receipt: one contribution of 30.00 for Bea');
ok(await cash() === 3000 && (await bal('Bea')).net_minor === 3000 && (await bal('Bea')).contributed_minor === 3000, 'cash and Bea\'s balance both rise by 30.00');
const again = await resolve(A, offer.id, 'approve', k1), second = await resolve(A, offer.id, 'approve', uuid());
ok(again.transaction.id === ap.transaction.id && second.transaction.id === ap.transaction.id && (await db.query('select count(*)::int n from public.trip_fund_transactions')).rows[0].n === 1 && await cash() === 3000, 'a retry and a second device with a new key both return the same transaction; nothing is posted twice');
ok(/already approved/.test(await refusedFn(A, `public.resolve_fund_request('${offer.id}', 'reject', '${uuid()}')`)) && /already approved/.test(await refusedFn(B, `public.resolve_fund_request('${offer.id}', 'cancel', '${uuid()}')`)), 'an approved request cannot be rejected or cancelled');
ok(/key was already used/.test(await refusedFn(A, `public.resolve_fund_request('${r1.id}', 'approve', '${k1}')`)), 'a confirmation key cannot be reused for another request');
ap = await resolve(A, r1.id, 'approve');
ok(await cash() === 8000 && (await bal('Bea')).net_minor === 8000, 'confirming the manager\'s request for 50.00 brings the pool to 80.00');
const r3 = await req(A, P.Eli, 1000, null), r4 = await req(E, null, 700, null);
ok((await resolve(A, r3.id, 'reject')).request.status === 'rejected' && (await resolve(E, r4.id, 'cancel')).request.status === 'cancelled' && await cash() === 8000, 'reject and cancel resolve without posting');
ok(/already (rejected|cancelled)/.test(await refusedFn(A, `public.resolve_fund_request('${r3.id}', 'approve', '${uuid()}')`)), 'a rejected request cannot be approved afterwards');
ok((await resolve(A, r3.id, 'reject')).request.status === 'rejected', 'repeating a rejection returns the outcome');
const own = await req(A, null, 2500, 'Own cash');
const ownAp = await resolve(A, own.id, 'approve');
ok(own.direction === 'member_to_manager' && ownAp.transaction.self_confirmed === true && await cash() === 10500, 'the manager\'s own deposit is posted and labelled self-confirmed');
ok(/trip not found/.test(await refusedFn(C, `public.list_trip_fund_activity('${TRIP}')`)) && /permission denied/.test(await refusedFn(null, `public.list_trip_fund_activity('${TRIP}')`)), 'only joined members read the activity');
const act = await one(E, 'public.list_trip_fund_activity($1)', [TRIP]);
ok(act.transactions.length === 3 && act.transactions[0].allocations[0].name === 'Alex' && act.requests.length === 5, 'every member reads the full ledger (3 entries, newest first) and the requests');
ok(!JSON.stringify(act).match(/user_id|-1111-1111-1111|-2222-2222-2222/), 'no user id appears in the activity');
const pg1 = await one(A, 'public.list_trip_fund_activity($1, 2)', [TRIP]);
const last = pg1.transactions[1], pg2 = await one(A, 'public.list_trip_fund_activity($1, 2, $2, $3)', [TRIP, last.created_at, last.id]);
ok(pg1.transactions.length === 2 && pg1.has_more && pg2.transactions.length === 1 && !pg2.has_more && pg2.requests.length === 0 && new Set([...pg1.transactions, ...pg2.transactions].map((t) => t.id)).size === 3, 'pagination returns each entry once');
for (let i = 0; i < 20; i++) await req(B, null, 100 + i, null);
ok(/too many open requests/.test(await refusedFn(B, `public.create_fund_request('${TRIP}', null, 100, null, '${uuid()}')`)), 'at most 20 open requests per person');
for (const q of (await one(A, 'public.list_trip_fund_activity($1)', [TRIP])).requests.filter((x) => x.status === 'pending')) await resolve(q.requester.name === 'Bea' ? B : A, q.id, q.requester.name === 'Bea' ? 'cancel' : 'reject');
ok(await cash() === 10500, 'clearing the pending requests leaves the cash untouched');
ok(/cannot be changed/.test(await bad(`update public.trip_fund_transactions set description = 'x'`)) && /cannot be deleted/.test(await bad('delete from public.trip_fund_allocations')) && /cannot be deleted/.test(await bad('delete from public.trip_fund_transactions')), 'ledger rows and allocations cannot be edited or deleted');
ok(/already resolved|cannot be edited/.test(await bad(`update public.trip_fund_requests set amount_minor = 1 where id = '${r1.id}'`)) && /cannot be deleted|cannot be/.test(await bad(`delete from public.trip_fund_requests where id = '${r1.id}'`)), 'requests keep their terms and cannot be deleted');
ok((await db.query(`select count(*)::int n from public.trip_fund_audit_events where action like 'request_%'`)).rows[0].n >= 10, 'every request step is in the audit log');

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
