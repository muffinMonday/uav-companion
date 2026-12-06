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
// Trip owner inherits manager operations even while Bea remains the appointed fund manager.
// Invalid inputs are deliberate: they exercise authorization without changing the ledger or audit trail.
const ownerInvalidTarget = await refusedFn(A, `public.create_fund_request('${TRIP}', '${uuid()}', 100, null, '${uuid()}')`);
const ownerInvalidBatch = await refusedFn(A, `public.create_fund_requests_batch('${TRIP}', 0, null, false, '${uuid()}')`);
const ownerInvalidExpense = await refusedFn(A, `public.record_trip_fund_expense('${TRIP}', 0, 'Test', null, 'equal', '[]'::jsonb, '${uuid()}')`);
ok(/choose a member/.test(ownerInvalidTarget) && /amount above zero/.test(ownerInvalidBatch) && /amount above zero/.test(ownerInvalidExpense), 'trip owner passes manager-only authorization without changing the appointed manager');
ok(/only the fund manager/.test(await refusedFn(E, `public.create_fund_requests_batch('${TRIP}', 100, null, false, '${uuid()}')`)) && /only the fund manager/.test(await refusedFn(E, `public.record_trip_fund_expense('${TRIP}', 100, 'Test', null, 'equal', '[]'::jsonb, '${uuid()}')`)), 'ordinary members remain blocked from manager-only batch and expense actions');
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

// ================= Phase 3: expense engine, allocation math, reversals
const split = async (amount, mode, items) => (await db.query('select * from public.tf_split($1, $2, $3::jsonb)', [amount, mode, JSON.stringify(items)])).rows.map((r) => [r.participant_id, Number(r.share_minor)]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
const splitErr = async (amount, mode, items) => { try { await split(amount, mode, items); return null; } catch (e) { return String(e.message); } };
const ids = [3, 1, 2].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
const idItems = ids.map((id) => ({ participant_id: id }));
ok(JSON.stringify(await split(10000, 'equal', idItems)) === JSON.stringify([[ids[1], 3334], [ids[2], 3333], [ids[0], 3333]].sort((a, b) => a[0] < b[0] ? -1 : 1)) && (await split(10000, 'equal', idItems)).find((x) => x[0] === ids[1])[1] === 3334, '100.00 over three people is 33.34 / 33.33 / 33.33, the extra cent going to the lowest participant id');
ok(JSON.stringify(await split(10000, 'equal', idItems)) === JSON.stringify(await split(10000, 'equal', [...idItems].reverse())), 'the same request in another order gives the same split');
ok(JSON.stringify(await split(5, 'equal', idItems)) === JSON.stringify([[ids[1], 2], [ids[2], 2], [ids[0], 1]].sort((a, b) => a[0] < b[0] ? -1 : 1)) && (await split(2, 'equal', idItems)).length === 2, '5 over three is 2/2/1; 2 over three gives two people one cent each and omits the third');
ok(JSON.stringify(await split(100, 'manual', [{ participant_id: ids[0], amount_minor: 100 }, { participant_id: ids[1], amount_minor: 0 }])) === JSON.stringify([[ids[0], 100]]), 'manual amounts: zeros are allowed and not stored');
for (const [what, items, re] of [
  ['a total that does not match', [{ participant_id: ids[0], amount_minor: 60 }, { participant_id: ids[1], amount_minor: 30 }], /add up/],
  ['a fractional amount', [{ participant_id: ids[0], amount_minor: 50.5 }, { participant_id: ids[1], amount_minor: 49.5 }], /whole number/],
  ['a negative amount', [{ participant_id: ids[0], amount_minor: -10 }, { participant_id: ids[1], amount_minor: 110 }], /whole number/],
  ['a string amount', [{ participant_id: ids[0], amount_minor: '100' }], /whole number/],
  ['a repeated person', [{ participant_id: ids[0], amount_minor: 50 }, { participant_id: ids[0], amount_minor: 50 }], /twice/],
  ['a bad person id', [{ participant_id: 'x', amount_minor: 100 }], /needs a person/],
]) ok(re.test(await splitErr(100, 'manual', items) || ''), 'manual split with ' + what + ' is refused');
ok(/between 1 and 10/.test(await splitErr(100, 'equal', [])) && /between 1 and 10/.test(await splitErr(100, 'equal', Array.from({ length: 11 }, (_, i) => ({ participant_id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}` })))) && /choose who/.test(await splitErr(100, 'equal', {})) && /unknown split/.test(await splitErr(100, 'percent', idItems)), 'an empty, oversized, malformed or unknown-mode split is refused');
ok(/above zero/.test(await splitErr(0, 'equal', idItems)) && /above zero/.test(await splitErr(10000000001, 'equal', idItems)), 'the amount must be above zero and within the limit');
const w = await split(10001, 'weights', [{ participant_id: ids[0], weight: 50 }, { participant_id: ids[1], weight: 30 }, { participant_id: ids[2], weight: 20 }]);
ok(w.length === 3 && w.find((x) => x[0] === ids[0])[1] === 5001 && w.find((x) => x[0] === ids[1])[1] === 3000 && w.find((x) => x[0] === ids[2])[1] === 2000, 'weights 50/30/20 over 100.01: largest remainder gives 50.01 / 30.00 / 20.00');
ok(JSON.stringify(await split(100, 'weights', [{ participant_id: ids[0], weight: 1 }, { participant_id: ids[1], weight: 0 }])) === JSON.stringify([[ids[0], 100]]), 'a zero weight is left out');
ok(/at least one weight/.test(await splitErr(100, 'weights', [{ participant_id: ids[0], weight: 0 }])) && /whole number/.test(await splitErr(100, 'weights', [{ participant_id: ids[0], weight: 1.5 }])) && /whole number/.test(await splitErr(100, 'weights', [{ participant_id: ids[0], weight: 1000000 }])), 'all-zero, fractional and out-of-range weights are refused');
{
  // property check: whatever the amount, count and weights, the shares add up exactly, differ from the ideal by under one unit, and repeat identically
  let bad = 0, seed = 12345; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let k = 0; k < 300; k++) {
    const n = 1 + rnd(10), amount = 1 + rnd(k % 3 === 0 ? 10000000000 : 100000), items = Array.from({ length: n }, (_, i) => ({ participant_id: `00000000-0000-4000-8000-0000000002${String(i).padStart(2, '0')}`, weight: 1 + rnd(999999) }));
    for (const mode of ['equal', 'weights']) {
      const r = await split(amount, mode, items), tot = r.reduce((a, x) => a + x[1], 0), wsum = items.reduce((a, x) => a + x.weight, 0);
      if (tot !== amount || r.some((x) => x[1] <= 0 && true && mode === 'equal' && amount >= n)) bad++;
      if (mode === 'weights') for (const [id, v] of r) { const ideal = (amount * items.find((x) => x.participant_id === id).weight) / wsum; if (Math.abs(v - ideal) >= 1 + 1e-6) bad++; }
      if (JSON.stringify(r) !== JSON.stringify(await split(amount, mode, items))) bad++;
    }
  }
  ok(bad === 0, '300 random splits (equal and weighted): exact sums, each share within one unit of ideal, repeatable');
}

const exp = (uid, amt, desc, mode, alloc, key = uuid(), date = null) => one(uid, 'public.record_trip_fund_expense($1, $2, $3, $4::date, $5, $6::jsonb, $7)', [TRIP, amt, desc, date, mode, JSON.stringify(alloc), key]);
const expErr = (uid, amt, desc, mode, alloc, key = uuid(), date = null) => refusedFn(uid, 'public.record_trip_fund_expense($1, $2, $3, $4::date, $5, $6::jsonb, $7)', [TRIP, amt, desc, date, mode, JSON.stringify(alloc), key]);
const all3 = [P.Alex, P.Bea, P.Eli].map((id) => ({ participant_id: id }));
ok(/only the fund manager/.test(await expErr(B, 100, 'Taxi', 'equal', all3)) && /trip not found/.test(await expErr(C, 100, 'Taxi', 'equal', all3)) && /trip not found/.test(await expErr(F, 100, 'Taxi', 'equal', all3)), 'only the manager records an expense; strangers see "trip not found"');
ok(/permission denied/.test(await expErr(null, 100, 'Taxi', 'equal', all3)), 'a visitor cannot');
ok(/describe/.test(await expErr(A, 100, '  ', 'equal', all3)) && /describe/.test(await expErr(A, 100, 'x'.repeat(121), 'equal', all3)) && /above zero/.test(await expErr(A, 0, 'Taxi', 'equal', all3)) && /date is not valid/.test(await expErr(A, 100, 'Taxi', 'equal', all3, uuid(), '1990-01-01')) && /date is not valid/.test(await expErr(A, 100, 'Taxi', 'equal', all3, uuid(), '2999-01-01')), 'a blank or long description, a zero amount and an absurd date are refused');
ok(/only current members/.test(await expErr(A, 100, 'Taxi', 'equal', [{ participant_id: uuid() }])), 'an unknown participant cannot share an expense');
ok(/holds 10500 and cannot pay 10501/.test(await expErr(A, 10501, 'Too much', 'equal', all3)) && await cash() === 10500, 'an expense above the cash in the pool is refused');
const kE = uuid();
const e1 = await exp(A, 9999, 'Group dinner', 'equal', all3, kE, '2026-11-20');
ok(e1.kind === 'expense' && e1.cash_delta_minor === -9999 && e1.occurred_on === '2026-11-20' && e1.allocations.length === 3 && e1.allocations.every((a) => a.delta_minor === -3333), 'an equal expense of 99.99 over three posts three shares of 33.33');
ok(await cash() === 501 && (await bal('Alex')).net_minor === -833 && (await bal('Eli')).net_minor === -3333 && (await bal('Bea')).net_minor === 4667 && (await bal('Eli')).allocated_minor === 3333, 'cash falls to 5.01; members may go negative (Alex -8.33, Eli -33.33); the balances still add up to the cash');
ok((await exp(A, 9999, 'Group dinner', 'equal', all3, kE)).id === e1.id && await cash() === 501, 'a retry with the same key returns the same entry and posts nothing');
ok(/different entry/.test(await expErr(A, 9998, 'Group dinner', 'equal', all3, kE)), 'the key cannot be reused for a different expense');
ok(/holds 501/.test(await expErr(A, 502, 'Over', 'manual', [{ participant_id: P.Alex, amount_minor: 502 }])), 'one cent more than the pool holds is refused');
const e2 = await exp(A, 300, 'Snacks', 'manual', [{ participant_id: P.Alex, amount_minor: 0 }, { participant_id: P.Bea, amount_minor: 300 }]);
ok(e2.allocations.length === 1 && await cash() === 201, 'a manual expense with a zero share posts one allocation');
ok(/holds 201/.test(await expErr(A, 300, 'Snacks again', 'equal', all3)) && await cash() === 201, 'a second expense cannot spend what the first already took');
const e3 = await exp(A, 201, 'Last of it', 'weights', [{ participant_id: P.Alex, weight: 1 }, { participant_id: P.Bea, weight: 1 }]);
ok(await cash() === 0 && e3.allocations.map((a) => a.delta_minor).sort().join() === '-100,-101', 'a weighted expense spends the pool to exactly zero; the odd cent goes to the lower participant id');
ok(/holds 0/.test(await expErr(A, 1, 'Nothing left', 'equal', all3)), 'nothing more can be spent at zero');
{
  const t = (await db.query(`select (select coalesce(sum(cash_delta_minor),0) from public.trip_fund_transactions)::bigint cash, (select coalesce(sum(balance_delta_minor),0) from public.trip_fund_allocations)::bigint bal,
     (select count(*)::int from public.trip_fund_transactions t where t.cash_delta_minor <> (select coalesce(sum(a.balance_delta_minor),0) from public.trip_fund_allocations a where a.transaction_id = t.id)) mismatched`)).rows[0];
  ok(Number(t.cash) === 0 && Number(t.bal) === 0 && t.mismatched === 0, 'reconciliation: member balances add up to the cash, and every entry\'s allocations add up to its cash change');
}
// reversals
const before = (await db.query('select * from public.trip_fund_transactions where id = $1', [e1.id])).rows[0];
ok(/only the fund manager/.test(await refusedFn(B, `public.reverse_trip_fund_transaction('${e1.id}', 'oops', '${uuid()}')`)) && /not found/.test(await refusedFn(C, `public.reverse_trip_fund_transaction('${e1.id}', 'oops', '${uuid()}')`)), 'only the manager reverses; a stranger sees "not found"');
ok(/reason/.test(await refusedFn(A, `public.reverse_trip_fund_transaction('${e1.id}', '  ', '${uuid()}')`)), 'a reversal needs a reason');
const kR = uuid();
const rv = await one(A, 'public.reverse_trip_fund_transaction($1, $2, $3)', [e1.id, 'Booked twice', kR]);
ok(rv.kind === 'reversal' && rv.original_kind === 'expense' && rv.reverses_transaction_id === e1.id && rv.cash_delta_minor === 9999 && rv.reason === 'Booked twice' && await cash() === 9999, 'reversing the dinner puts 99.99 back in the pool');
ok((await bal('Eli')).net_minor === 0 && (await bal('Eli')).allocated_minor === 0 && (await sum(A)).fund.members.reduce((a, m) => a + m.net_minor, 0) === 9999, 'The dinner share of the dinner is gone and the balances add up to the cash again');
ok(JSON.stringify((await db.query('select * from public.trip_fund_transactions where id = $1', [e1.id])).rows[0]) === JSON.stringify(before), 'the original entry is unchanged');
ok((await one(A, 'public.reverse_trip_fund_transaction($1, $2, $3)', [e1.id, 'Booked twice', kR])).id === rv.id && /already reversed/.test(await refusedFn(A, `public.reverse_trip_fund_transaction('${e1.id}', 'again', '${uuid()}')`)) && /cannot be reversed/.test(await refusedFn(A, `public.reverse_trip_fund_transaction('${rv.id}', 'undo', '${uuid()}')`)), 'a retry returns the same reversal; a second reversal and a reversal of a reversal are refused');
ok((await one(A, 'public.list_trip_fund_activity($1)', [TRIP])).transactions.find((t) => t.id === e1.id).reversed === true, 'the ledger marks the original as reversed');
// reversing a contribution cannot take the pool below zero
const spendAll = await exp(A, 9999, 'Spend all again', 'equal', all3);
ok(await cash() === 0 && /below zero/.test(await refusedFn(A, `public.reverse_trip_fund_transaction('${ap.transaction.id}', 'wrong member', '${uuid()}')`)), 'a contribution cannot be reversed while that would leave the pool below zero');
await one(A, 'public.reverse_trip_fund_transaction($1, $2, $3)', [spendAll.id, 'undo', uuid()]);
const rc = await one(A, 'public.reverse_trip_fund_transaction($1, $2, $3)', [ap.transaction.id, 'Credited to the wrong member', uuid()]);
ok(rc.original_kind === 'contribution' && rc.cash_delta_minor === -5000 && (await bal('Bea')).contributed_minor === 3000, 'with enough cash a contribution is reversed: the pool and Bea\'s contribution fall by 50.00');
{
  const t = (await db.query(`select (select coalesce(sum(cash_delta_minor),0) from public.trip_fund_transactions)::bigint cash, (select coalesce(sum(balance_delta_minor),0) from public.trip_fund_allocations)::bigint bal,
     (select count(*)::int from public.trip_fund_transactions t where t.cash_delta_minor <> (select coalesce(sum(a.balance_delta_minor),0) from public.trip_fund_allocations a where a.transaction_id = t.id)) mismatched`)).rows[0];
  const s2 = (await sum(A)).fund;
  ok(Number(t.cash) === s2.cash_minor && Number(t.bal) === s2.cash_minor && t.mismatched === 0 && s2.members.reduce((a, m) => a + m.net_minor, 0) === s2.cash_minor && s2.cash_minor >= 0, 'after the reversals the balances still add up to the cash, which is never negative');
}

// ================= Phase 5: membership, closing, deletion, reconciliation
const recon = (uid, trip = TRIP) => one(uid, 'public.get_trip_fund_reconciliation($1)', [trip]);
ok((await recon(E)).ok === true && /trip not found/.test(await refusedFn(C, `public.get_trip_fund_reconciliation('${TRIP}')`)), 'a joined member can check that the books balance; a stranger cannot');
const cashNow = await cash();
// Bea becomes manager, queues a request for Eli, then is removed by the owner
await one(A, 'public.set_trip_fund_manager($1, $2)', [TRIP, M.Bea]);
const pend = await req(B, P.Eli, 400, 'Bea asks Eli');
const pend2 = await req(E, null, 900, 'Eli offers');
const beaBefore = await bal('Bea');
await one(A, 'public.remove_member($1, $2)', [TRIP, M.Bea]);
let sA = (await sum(A)).fund;
ok(sA.is_manager && !sA.members.find((m) => m.name === 'Bea').joined && sA.members.find((m) => m.name === 'Bea').net_minor === beaBefore.net_minor && sA.cash_minor === cashNow, 'removing the manager makes the owner manager at once; Bea stays in the balances with her balance intact, marked as no longer in the trip');
const acts = await one(A, 'public.list_trip_fund_activity($1)', [TRIP]);
ok(acts.requests.find((q) => q.id === pend.id).status === 'cancelled' && acts.requests.find((q) => q.id === pend2.id).status === 'pending' && acts.transactions.some((t) => t.allocations.some((a) => a.name === 'Bea')), 'her open request is cancelled, others are not, and her past entries remain readable by the others');
for (const call of ['public.get_trip_fund_summary', 'public.list_trip_fund_activity', 'public.get_trip_fund_reconciliation']) ok(/trip not found/.test(await refusedFn(B, `${call}('${TRIP}')`)), `after removal Bea can no longer call ${call.split('.')[1]}`);
ok(/trip not found/.test(await refusedFn(B, `public.create_fund_request('${TRIP}', null, 100, null, '${uuid()}')`)) && /trip not found/.test(await refusedFn(B, `public.resolve_fund_request('${pend2.id}', 'approve', '${uuid()}')`)) && /trip not found/.test(await expErr(B, 100, 'x', 'equal', all3)), 'nor create, resolve or spend, even though she was the manager a moment ago');
ok(/only current members/.test(await expErr(A, 100, 'Charge Bea', 'equal', [{ participant_id: P.Bea }])), 'a departed member cannot be charged for a new expense');
ok((await recon(A)).ok === true && sA.members.reduce((a, m) => a + m.net_minor, 0) === sA.cash_minor, 'the balances still add up to the cash with a departed member in them');
// Eli leaves: his pending offer is cancelled; re-invited Bea picks up her old balance
await one(E, 'public.leave_trip($1)', [TRIP]);
ok((await one(A, 'public.list_trip_fund_activity($1)', [TRIP])).requests.find((q) => q.id === pend2.id).status === 'cancelled', 'when a member leaves, their pending request is cancelled');
await one(A, 'public.invite_to_trip($1, $2)', [TRIP, await friendId('Bea')]);
await one(B, 'public.respond_trip_invite($1, true)', [TRIP]);
const beaBack = (await sum(B)).fund.members.find((m) => m.is_me);
ok(beaBack.participant_id === P.Bea && beaBack.net_minor === beaBefore.net_minor && beaBack.joined && (await sum(B)).fund.members.length === 3, 'a re-invited member returns to the same participant and balance (no duplicate)');
// manager account deletion: the owner of another trip leaves with a successor
const T2 = '7f000000-0000-4000-8000-000000000002';
const dReq = await one(D, 'public.request_friend($1)', [await codeOf(B)]); await one(B, 'public.respond_friend($1, true)', [dReq.id]);
const dBea = (await rows(D, 'select * from public.list_friends()')).find((f) => f.display_name === 'Bea').id;
await one(D, 'public.share_trip($1::jsonb)', [JSON.stringify({ v: 1, trip: { id: T2, name: 'Second' }, items: [] })]);
await one(D, 'public.invite_to_trip($1, $2)', [T2, dBea]);
await one(B, 'public.respond_trip_invite($1, true)', [T2]);
const m2 = Object.fromEntries((await rows(D, 'select * from public.list_trip_members($1)', [T2])).map((m) => [m.display_name, m.member_id]));
await one(D, 'public.enable_trip_fund($1, $2, $3)', [T2, 'USD', m2.Dee]);
const p2 = Object.fromEntries((await sum(D, T2)).fund.members.map((m) => [m.name, m.participant_id]));
const o2 = await one(B, 'public.create_fund_request($1, null, 2000, null, $2)', [T2, uuid()]);
await one(D, 'public.resolve_fund_request($1, $2, $3)', [o2.id, 'approve', uuid()]);
ok(/close the trip fund/.test(await refusedFn(D, `public.delete_shared_trip('${T2}')`)) && (await db.query(`select count(*)::int n from public.shared_trips where id = '${T2}'`)).rows[0].n === 1, 'a trip whose fund is active and has entries cannot be deleted by the owner');
await db.query('select public.leave_all_trips($1)', [D]);
ok((await db.query(`select manager_user_id m, state from public.trip_funds where trip_id = '${T2}'`)).rows[0].m === B && (await sum(B, T2)).fund.is_manager && (await sum(B, T2)).fund.is_owner && (await sum(B, T2)).fund.cash_minor === 2000 && (await db.query(`select count(*)::int n from public.trip_fund_audit_events where action = 'manager_fallback_to_owner'`)).rows[0].n >= 2, 'deleting the manager\'s account hands the fund to the new owner with money and history intact');
// closing
ok(/only the trip owner/.test(await refusedFn(B, `public.close_trip_fund('${TRIP}', true)`)) && /not found/.test(await refusedFn(C, `public.close_trip_fund('${T2}', true)`)), 'only the owner closes a fund; a stranger sees not found');
await one(B, 'public.create_fund_request($1, null, 500, null, $2)', [T2, uuid()]);
ok(/settled/.test(await refusedFn(B, `public.close_trip_fund('${T2}', false)`)) && /settled/.test(await refusedFn(B, `public.close_trip_fund('${T2}', null)`)), 'closing with cash or balances left needs the owner to confirm they are settled');
const closed = await one(B, 'public.close_trip_fund($1, true)', [T2]);
ok(closed.fund.state === 'closed' && closed.fund.cash_minor === 2000 && (await one(B, 'public.list_trip_fund_activity($1)', [T2])).requests.every((q) => q.status !== 'pending') && (await one(B, 'public.close_trip_fund($1, true)', [T2])).fund.state === 'closed', 'closing cancels pending requests, keeps the cash and balances on record, and is idempotent');
const frozen = [`public.create_fund_request('${T2}', null, 100, null, '${uuid()}')`, `public.record_trip_fund_expense('${T2}', 100, 'x', null, 'equal', '[{"participant_id":"${p2.Bea}"}]'::jsonb, '${uuid()}')`, `public.set_trip_fund_manager('${T2}', '${m2.Bea}')`];
for (const c of frozen) ok(/closed/.test(await refusedFn(B, c)), 'a closed fund refuses: ' + c.split('(')[0].replace('public.', ''));
ok(/closed/.test(await refusedFn(B, `public.reverse_trip_fund_transaction('${(await one(B, 'public.list_trip_fund_activity($1)', [T2])).transactions[0].id}', 'late', '${uuid()}')`)), 'and reversals');
ok((await sum(B, T2)).fund.members.length === 2 && (await recon(B, T2)).ok, 'a closed fund can still be read and reconciled');
await one(B, 'public.delete_shared_trip($1)', [T2]);
ok((await db.query(`select (select count(*)::int from public.trip_funds where trip_id = '${T2}') f, (select count(*)::int from public.trip_fund_participants where fund_id not in (select id from public.trip_funds)) p`)).rows[0].f === 0 && (await db.query('select count(*)::int n from public.trip_fund_transactions t where not exists (select 1 from public.trip_funds f where f.id = t.fund_id)')).rows[0].n === 0, 'deleting a trip with a closed fund deletes the fund and its records with it');
// the first trip: nobody left to inherit
ok(/close the trip fund/.test(await refusedFn(A, `public.delete_shared_trip('${TRIP}')`)), 'the first trip cannot be deleted while its fund is active with entries');
const T3 = '7f000000-0000-4000-8000-000000000003';
await one(A, 'public.share_trip($1::jsonb)', [JSON.stringify({ v: 1, trip: { id: T3, name: 'Alone' }, items: [] })]);
await one(A, 'public.enable_trip_fund($1, $2, $3)', [T3, 'SGD', (await rows(A, 'select * from public.list_trip_members($1)', [T3]))[0].member_id]);
await one(A, 'public.delete_shared_trip($1)', [T3]);
ok((await db.query(`select count(*)::int n from public.trip_funds where trip_id = '${T3}'`)).rows[0].n === 0, 'an empty fund does not block deleting its trip');
ok(!/fund|money|amount/i.test(JSON.stringify((await db.query(`select doc from public.shared_trips where id = '${TRIP}'`)).rows[0].doc)), 'throughout, the shared-trip document never held financial data');
ok((await db.query(`select count(*)::int n from public.trip_fund_audit_events where action in ('request_cancelled_departure','manager_fallback_to_owner')`)).rows[0].n === 3, 'two cancelled requests and the manager fallback are in the audit log');

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
