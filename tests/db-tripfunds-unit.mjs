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

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
