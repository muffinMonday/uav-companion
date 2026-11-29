// Trip Funds phase 7 on a real Postgres (PGlite): the batch contribution request ("everyone in the party") and the per-member ledger.
// Migration 20261130100000_trip_funds_ux.sql. No browser, no network. PGlite has one connection, so two truly simultaneous transactions cannot be
// started here: concurrency is covered by a retry, a second key while requests are open, and the fund-row lock the function takes (see the backlog).
import { makeDb, as, refused, A, B, C } from './lib-db.mjs';
let failed = 0;
const ok = (c, m) => { if (!c) failed++; console.log((c ? 'PASS' : 'FAIL') + '  ' + m); };

const db = await makeDb();
const one = async (uid, sql, params = []) => (await as(db, uid, `select ${sql} as r`, params))[0].r;
const rows = (uid, sql, params = []) => as(db, uid, sql, params);
const refusedFn = (uid, call, params = []) => refused(db, uid, `select ${call}`, params);
const TRIP = '7f000000-0000-4000-8000-0000000000b1', TRIP2 = '7f000000-0000-4000-8000-0000000000b2';
const E = '55555555-5555-5555-5555-555555555555', F = '66666666-6666-6666-6666-666666666666', G = '77777777-7777-7777-7777-777777777777', H = '88888888-8888-8888-8888-888888888888';
await db.exec(`insert into auth.users (id, email) values ('${E}', 'e@example.test'), ('${F}', 'f@example.test'), ('${G}', 'g@example.test'), ('${H}', 'h@example.test')`);
const uuid = () => crypto.randomUUID();
for (const [u, n] of [[A, 'Alex'], [B, 'Bea'], [C, 'Cam'], [E, 'Eli'], [F, 'Fay'], [G, 'Gus'], [H, 'Hal']]) await one(u, 'public.ensure_profile($1)', [n]);
const codeOf = async (u) => (await one(u, 'public.ensure_profile()')).friend_code;
for (const other of [B, E, F, G, H]) { const r = await one(A, 'public.request_friend($1)', [await codeOf(other)]); await one(other, 'public.respond_friend($1, true)', [r.id]); }
const friendId = async (name) => (await rows(A, 'select * from public.list_friends()')).find((f) => f.display_name === name).id;
const join = async (u, n, accept = true) => { await one(A, 'public.invite_to_trip($1, $2)', [TRIP, await friendId(n)]); if (accept) await one(u, 'public.respond_trip_invite($1, true)', [TRIP]); };
await one(A, 'public.share_trip($1::jsonb)', [JSON.stringify({ v: 1, trip: { id: TRIP, name: 'Wuhan' }, items: [] })]);
await join(B, 'Bea'); await join(E, 'Eli'); await join(F, 'Fay', false);
const mem = async () => Object.fromEntries((await rows(A, 'select * from public.list_trip_members($1)', [TRIP])).map((m) => [m.display_name, m.member_id]));
let M = await mem();
const sum = (uid, trip = TRIP) => one(uid, 'public.get_trip_fund_summary($1)', [trip]);
const count = async (t) => (await db.query(`select count(*)::int n from public.${t}`)).rows[0].n;
const revision = async () => (await db.query(`select revision::int r from public.trip_funds where trip_id = '${TRIP}'`)).rows[0].r;
await one(A, 'public.enable_trip_fund($1, $2, $3)', [TRIP, 'SGD', M.Alex]);
await join(G, 'Gus'); // joins after the fund exists: registered by the membership trigger
M = await mem();
const batch = (uid, amt, note, inc, key = uuid()) => one(uid, 'public.create_fund_requests_batch($1, $2, $3, $4, $5)', [TRIP, amt, note, inc, key]);
const batchErr = (uid, amt, note, inc, key = uuid()) => refusedFn(uid, 'public.create_fund_requests_batch($1, $2, $3, $4, $5)', [TRIP, amt, note, inc, key]);
const resolve = (uid, id, action, key = uuid()) => one(uid, 'public.resolve_fund_request($1, $2, $3)', [id, action, key]);
const act = (uid = A) => one(uid, 'public.list_trip_fund_activity($1, 100)', [TRIP]);
const names = (b) => b.requests.map((r) => r.member.name).sort().join();
const fmem = async (name) => (await sum(A)).fund.members.find((m) => m.name === name);

// ================= batch: permissions and validation
ok(/permission denied/.test(await batchErr(null, 100, null, false)) && /permission denied/.test(await refusedFn(null, `public.get_trip_fund_member_ledger('${TRIP}', '${uuid()}')`)), 'a visitor who is not signed in cannot call either new function');
ok(/only the fund manager/.test(await batchErr(B, 100, null, false)), 'a joined member who is not the manager cannot ask the whole party');
ok(/trip not found/.test(await batchErr(C, 100, null, false)) && /trip not found/.test(await batchErr(F, 100, null, false)), 'a stranger and an invited-only person get "trip not found"');
for (const [what, amt, note, key] of [['zero', 0, null], ['negative', -5, null], ['over the limit', 10000000001, null], ['null', null, null]]) ok(/amount/.test(await batchErr(A, amt, note, false)), 'a batch with ' + what + ' amount is refused');
ok(/too long/.test(await batchErr(A, 100, 'x'.repeat(201), false)) && /key is required/.test(await refusedFn(A, 'public.create_fund_requests_batch($1, 100, null, false, null)', [TRIP])), 'a note over 200 characters and a missing key are refused');
ok(await count('trip_fund_requests') === 0 && (await count('trip_fund_audit_events')) === 2, 'refused calls created nothing');

// ================= batch: everyone except the manager
const k1 = uuid(), rev0 = await revision();
const b1 = await batch(A, 2500, 'Dinner kitty ', false, k1);
ok(b1.created === 3 && b1.replayed === false && b1.skipped.length === 0 && names(b1) === 'Bea,Eli,Gus', 'Alex asks everyone except himself for 25.00 each: Bea, Eli and Gus (Gus joined after the fund was set up)');
ok(b1.requests.every((r) => r.direction === 'manager_to_member' && r.status === 'pending' && r.amount_minor === 2500 && r.note === 'Dinner kitty' && r.requester.name === 'Alex'), 'each is a separate pending manager-to-member request for the per-member amount, with the trimmed note');
ok(b1.requests.length * 2500 === 7500 && b1.amount_minor === 2500 && new Set(b1.requests.map((r) => r.id)).size === 3, 'three distinct requests (aggregate 75.00 = 3 x 25.00); the amount applies to each member, not the group');
ok((await sum(A)).fund.cash_minor === 0 && (await sum(A)).fund.members.every((m) => m.net_minor === 0) && (await sum(A)).fund.pending_requests === 3, 'pending requests change no balance and no cash');
ok(await revision() === rev0 + 1 && (await db.query(`select count(*)::int n from public.trip_fund_audit_events where action = 'requests_batch_created'`)).rows[0].n === 1, 'one revision step and one audit event for the whole batch');
const again = await batch(A, 2500, 'Dinner kitty', false, k1);
ok(again.replayed === true && again.created === 3 && again.requests.map((r) => r.id).sort().join() === b1.requests.map((r) => r.id).sort().join() && await count('trip_fund_requests') === 3, 'the same key again returns the same three requests and creates nothing (idempotent)');
ok(/different request/.test(await batchErr(A, 2600, 'Dinner kitty', false, k1)) && /different request/.test(await batchErr(A, 2500, 'Other', false, k1)), 'the key cannot be reused with another amount or note');
ok(/already has an open request/.test(await batchErr(A, 2500, null, false)) && await count('trip_fund_requests') === 3, 'a second batch with a new key while all three are open is refused (no duplicates)');
ok(!JSON.stringify(b1).match(/user_id|[0-9a-f]{8}-1111-1111|2222-2222/), 'no user id appears in the result');

// each request keeps its own acknowledgement, confirmation and rejection
const byName = (b, n) => b.requests.find((r) => r.member.name === n);
const ack = await one(B, 'public.acknowledge_fund_request($1)', [byName(b1, 'Bea').id]);
ok(ack.acknowledged_at && !(await act()).requests.find((r) => r.id === byName(b1, 'Eli').id).acknowledged_at, 'Bea acknowledges hers; Eli\'s is untouched');
const rej = await resolve(A, byName(b1, 'Gus').id, 'reject');
const beaTx = await resolve(A, byName(b1, 'Bea').id, 'approve');
ok(rej.request.status === 'rejected' && beaTx.request.status === 'approved' && beaTx.transaction.amount_minor === 2500 && (await act()).requests.find((r) => r.id === byName(b1, 'Eli').id).status === 'pending', 'one rejected, one confirmed (one contribution), one still pending: each on its own');
ok((await resolve(A, byName(b1, 'Bea').id, 'approve')).transaction.id === beaTx.transaction.id && await count('trip_fund_transactions') === 1 && (await sum(A)).fund.cash_minor === 2500, 'confirming again posts nothing new');

// ================= batch: including the manager, pending requests skipped
const b2 = await batch(A, 1000, null, true);
ok(b2.created === 3 && b2.skipped.length === 1 && b2.skipped[0].name === 'Eli' && b2.skipped[0].reason === 'already_pending' && names(b2) === 'Alex,Bea,Gus', 'with "include me": Alex, Bea and Gus are asked; Eli already has an open request and is skipped, not asked twice');
const own = b2.requests.find((r) => r.member.name === 'Alex');
ok(own.direction === 'member_to_manager' && own.requester.name === 'Alex' && b2.requests.filter((r) => r.direction === 'manager_to_member').length === 2, 'the manager\'s own entry is an ordinary deposit offer; the others are asks');
const ownTx = await resolve(A, own.id, 'approve');
ok(ownTx.transaction.self_confirmed === true && (await fmem('Alex')).contributed_minor === 1000, 'confirming the manager\'s own entry is marked self-confirmed, as for any own deposit');
await resolve(A, byName(b1, 'Eli').id, 'approve');
ok((await sum(A)).fund.cash_minor === 6000 && (await sum(A)).fund.members.reduce((a, m) => a + m.net_minor, 0) === 6000, 'cash is 60.00 and the balances add up to it');

// ================= atomicity: a failure in the middle leaves nothing behind
for (const r of (await act()).requests.filter((x) => x.status === 'pending')) await resolve(A, r.id, 'cancel');
await db.exec(`create function public.tf_test_break() returns trigger language plpgsql as $f$ begin if exists (select 1 from public.trip_fund_requests where batch_key = new.batch_key) then raise exception 'injected failure'; end if; return new; end $f$;
  create trigger tf_test_break before insert on public.trip_fund_requests for each row when (new.amount_minor = 4242) execute function public.tf_test_break()`);
const kAtomic = uuid(), n0 = await count('trip_fund_requests'), rv0 = await revision(), au0 = await count('trip_fund_audit_events');
ok(/injected failure/.test(await batchErr(A, 4242, null, false, kAtomic)) && await count('trip_fund_requests') === n0 && await revision() === rv0 && await count('trip_fund_audit_events') === au0, 'a failure on the second request rolls the whole batch back: no request, no revision step, no audit event');
await db.exec(`drop trigger tf_test_break on public.trip_fund_requests; drop function public.tf_test_break()`);
const retry = await batch(A, 4242, null, false, kAtomic);
ok(retry.created === 3 && retry.replayed === false && await count('trip_fund_requests') === n0 + 3, 'the retry with the same key after the failure creates the three requests exactly once');
for (const r of retry.requests) await resolve(A, r.id, 'cancel');

// ================= ledger data: contributions, expenses, a reversal and a reversed contribution
const P = Object.fromEntries((await sum(A)).fund.members.map((m) => [m.name, m.participant_id]));
const exp = (amt, desc, mode, alloc) => one(A, 'public.record_trip_fund_expense($1, $2, $3, null, $4, $5::jsonb, $6)', [TRIP, amt, desc, mode, JSON.stringify(alloc), uuid()]);
const rev = (id, why) => one(A, 'public.reverse_trip_fund_transaction($1, $2, $3)', [id, why, uuid()]);
const e1 = await exp(3001, 'Taxi', 'equal', ['Alex', 'Bea', 'Eli', 'Gus'].map((n) => ({ participant_id: P[n] })));
const e1r = await rev(e1.id ?? e1.transaction?.id, 'wrong trip');
const e2 = await exp(2000, 'Lunch', 'manual', [{ participant_id: P.Bea, amount_minor: 800 }, { participant_id: P.Eli, amount_minor: 1200 }]);
const cRev = await rev(beaTx.transaction.id, 'paid twice');
const S = (await sum(A)).fund;
ok(S.cash_minor === 1500 && S.members.reduce((a, m) => a + m.net_minor, 0) === 1500, 'setup: cash 15.00, balances add up');

const ledger = (uid, who, lim = 30, bat = null, bid = null) => one(uid, 'public.get_trip_fund_member_ledger($1, $2, $3, $4, $5)', [TRIP, who, lim, bat, bid]);
async function everything(who, lim) { let out = [], head = null, before = null; for (let i = 0; i < 50; i++) { const p = await ledger(A, who, lim, before?.created_at ?? null, before?.id ?? null); head ??= p; out = out.concat(p.entries); if (!p.has_more) break; before = p.entries[p.entries.length - 1]; } return { head, entries: out }; }

// ================= ledger: reconciliation with the server-calculated balance
for (const name of ['Alex', 'Bea', 'Eli', 'Gus']) {
  const s = await fmem(name), { head, entries } = await everything(P[name], 2); // pages of two: exercises pagination
  const delta = entries.reduce((a, e) => a + e.member_delta_minor, 0);
  ok(head.member.balance_minor === s.net_minor && head.member.contributed_minor === s.contributed_minor && head.member.allocated_minor === s.allocated_minor && head.member.name === name, `${name}: the ledger's balance, paid-in and share of spending equal the summary's (${s.net_minor}, ${s.contributed_minor}, ${s.allocated_minor})`);
  ok(delta === s.net_minor && head.member.contributed_minor - head.member.allocated_minor === head.member.balance_minor, `${name}: the entries' signed amounts add up to the balance, to the cent (${delta})`);
  ok(entries.length === head.entry_count && new Set(entries.map((e) => e.id)).size === entries.length, `${name}: ${entries.length} entries over pages of two, none repeated or missing`);
  ok(entries.length === 0 || entries[0].balance_after_minor === s.net_minor, `${name}: the newest entry's running balance is the current balance`);
  ok(entries.every((e, i) => i === 0 || entries[i - 1].created_at >= e.created_at), `${name}: newest first`);
  ok(entries.every((e) => e.allocations.reduce((a, x) => a + x.delta_minor, 0) === e.cash_delta_minor && e.allocations.some((x) => x.participant_id === P[name] && x.delta_minor === e.member_delta_minor)), `${name}: every entry's allocation breakdown adds up to its cash change and contains the member's own signed amount`);
  ok(entries.every((e, i) => i === entries.length - 1 || e.balance_after_minor - e.member_delta_minor === entries[i + 1].balance_after_minor) && (entries.length === 0 || entries[entries.length - 1].balance_after_minor === entries[entries.length - 1].member_delta_minor), `${name}: running balances chain from zero`);
}
const bea = (await everything(P.Bea, 100)).entries;
const find = (list, desc, kind) => list.find((e) => e.description === desc && e.kind === kind);
ok(bea.length === 5, 'Bea has five entries: a contribution, two expenses and two reversals');
const beaContribution = bea.find((e) => e.kind === 'contribution'), beaContribRev = bea.find((e) => e.kind === 'reversal' && e.original_kind === 'contribution');
ok(beaContribution.member_delta_minor === 2500 && beaContribution.amount_minor === 2500 && beaContribution.reversed_by.reason === 'paid twice' && beaContribution.reversed_by.id === beaContribRev.id, 'Bea\'s contribution: +25.00, the full amount, and it names the reversal that corrected it with its reason');
ok(beaContribRev.member_delta_minor === -2500 && beaContribRev.reverses.id === beaContribution.id && beaContribRev.reason === 'paid twice' && beaContribRev.reverses.description === 'Contribution', 'the reversal is a separate entry of -25.00 that points back at the original; the original is unchanged');
const taxiBea = bea.find((e) => e.kind === 'expense' && e.description === 'Taxi'), taxiRev = bea.find((e) => e.kind === 'reversal' && e.original_kind === 'expense');
ok([-750, -751].includes(taxiBea.member_delta_minor) && taxiBea.amount_minor === 3001 && taxiBea.allocations.length === 4 && taxiRev.member_delta_minor === -taxiBea.member_delta_minor && taxiBea.balance_after_minor === 2500 + taxiBea.member_delta_minor && taxiBea.allocations.reduce((a, x) => a + x.delta_minor, 0) === -3001, 'the shared Taxi: Bea\'s share -7.50 of the full 30.01, four-way breakdown, reversed by +7.50');
const lunch = bea.find((e) => e.description === 'Lunch');
ok(lunch.member_delta_minor === -800 && lunch.amount_minor === 2000 && lunch.allocations.map((x) => x.name).join() === 'Bea,Eli', 'the manual Lunch: Bea -8.00 of 20.00, shared with Eli');
const gus = await everything(P.Gus, 100);
ok(gus.head.member.balance_minor === 0 && gus.entries.length === 2 && gus.head.member.contributed_minor === 0, 'Gus: zero balance but two entries (an expense and its reversal) that cancel out');

// ================= ledger: pagination, limits and the unknown
const p1 = await ledger(A, P.Bea, 2);
ok(p1.entries.length === 2 && p1.has_more === true && (await ledger(A, P.Bea, 0)).entries.length === 1 && (await ledger(A, P.Bea, 1000)).entries.length === 5 && (await ledger(A, P.Bea, null)).entries.length === 5, 'limit 2 gives two entries and "has more"; a limit of 0 is raised to 1; 1000 and null are capped or defaulted');
const lastP = (await ledger(A, P.Bea, 2, p1.entries[1].created_at, p1.entries[1].id)), lastP2 = await ledger(A, P.Bea, 2, lastP.entries[1].created_at, lastP.entries[1].id);
ok(lastP.has_more === true && lastP2.has_more === false && lastP2.entries.length === 1, 'the last page says there is no more');
ok(/member not found/.test(await refusedFn(A, `public.get_trip_fund_member_ledger('${TRIP}', '${uuid()}')`)), 'an unknown participant is refused');
await one(B, 'public.share_trip($1::jsonb)', [JSON.stringify({ v: 1, trip: { id: TRIP2, name: 'Other' }, items: [] })]);
const m2 = Object.fromEntries((await rows(B, 'select * from public.list_trip_members($1)', [TRIP2])).map((m) => [m.display_name, m.member_id]));
await one(B, 'public.enable_trip_fund($1, $2, $3)', [TRIP2, 'USD', m2.Bea]);
const otherP = (await sum(B, TRIP2)).fund.members[0].participant_id;
ok(/member not found/.test(await refusedFn(A, `public.get_trip_fund_member_ledger('${TRIP}', '${otherP}')`)), 'a participant of another trip\'s fund cannot be read through this trip');
ok(/trip not found/.test(await refusedFn(A, `public.get_trip_fund_member_ledger('${TRIP2}', '${otherP}')`)), 'and the owner of one trip cannot read another trip\'s fund');

// ================= ledger: who may read, and read-only
const before = [await count('trip_fund_transactions'), await count('trip_fund_allocations'), await count('trip_fund_requests'), await count('trip_fund_audit_events'), await revision()];
ok((await ledger(B, P.Alex)).member.name === 'Alex' && (await ledger(E, P.Bea)).member.is_manager === false && (await ledger(B, P.Bea)).member.is_me === true && (await ledger(A, P.Alex)).member.is_manager === true, 'every joined member reads every member\'s ledger (the manager flag and "me" are per viewer)');
ok(/trip not found/.test(await refusedFn(C, `public.get_trip_fund_member_ledger('${TRIP}', '${P.Bea}')`)) && /trip not found/.test(await refusedFn(F, `public.get_trip_fund_member_ledger('${TRIP}', '${P.Bea}')`)), 'a stranger and an invited-only person cannot');
ok(JSON.stringify(await ledger(A, P.Bea)) === JSON.stringify(await ledger(A, P.Bea)) && JSON.stringify([await count('trip_fund_transactions'), await count('trip_fund_allocations'), await count('trip_fund_requests'), await count('trip_fund_audit_events'), await revision()]) === JSON.stringify(before), 'reading changes nothing: no row, no revision, no audit event; the same read gives the same answer');
ok(!JSON.stringify(await ledger(B, P.Bea)).match(/user_id|[0-9a-f]{8}-[12]{4}-[12]{4}/), 'no user id appears in a member ledger');
for (const t of ['trip_fund_allocations', 'trip_fund_transactions']) ok(/permission denied/.test(await refused(db, B, `update public.${t} set amount_minor = 1`.replace('amount_minor', t === 'trip_fund_allocations' ? 'balance_delta_minor' : 'amount_minor'))), `${t} stays closed to a direct write`);

// ================= departed and invited members; the batch afterwards
await one(A, 'public.remove_member($1, $2)', [TRIP, M.Eli]);
await join(H, 'Hal'); // a new member, still without a participant row
const eli = await ledger(A, P.Eli);
ok(eli.member.joined === false && eli.member.name === 'Eli' && eli.member.balance_minor === (await fmem('Eli')).net_minor && eli.entries.length === eli.entry_count && eli.entries.length === 4, 'a departed member\'s ledger is still readable by the others, with the same balance and every historical entry');
ok(/trip not found/.test(await refusedFn(E, `public.get_trip_fund_member_ledger('${TRIP}', '${P.Eli}')`)) && /trip not found/.test(await refusedFn(E, `public.get_trip_fund_member_ledger('${TRIP}', '${P.Alex}')`)), 'the departed member can no longer read anything');
ok(/trip not found/.test(await batchErr(E, 100, null, false)), 'nor ask anyone');
const b3 = await batch(A, 700, null, false);
ok(b3.created === 3 && names(b3) === 'Bea,Gus,Hal' && !JSON.stringify(b3).includes('Eli') && !JSON.stringify(b3).includes('Fay'), 'the next batch asks only people currently in the trip: not Eli (left) and not Fay (only invited); Hal, who joined later, is asked');
const hal = await ledger(A, (await sum(A)).fund.members.find((m) => m.name === 'Hal').participant_id);
ok(hal.entries.length === 0 && hal.entry_count === 0 && hal.member.balance_minor === 0 && hal.has_more === false, 'a member with no entries has an empty ledger and a zero balance');
for (const r of b3.requests) await resolve(A, r.id, 'cancel');
await one(A, 'public.remove_member($1, $2)', [TRIP, M.Gus]);
const b4 = await batch(A, 900, null, false);
ok(b4.created === 2 && names(b4) === 'Bea,Hal', 'after another member leaves, a batch asks the two who remain');
for (const r of b4.requests) await resolve(A, r.id, 'cancel');
await one(A, 'public.remove_member($1, $2)', [TRIP, M.Bea]); await one(A, 'public.remove_member($1, $2)', [TRIP, await (async () => (await mem()).Hal)()]);
ok(/nobody else/.test(await batchErr(A, 100, null, false)) && (await batch(A, 100, null, true)).requests.length === 1, 'with nobody else in the trip the batch is refused, unless the manager includes themselves');

// ================= a closed fund takes no batch, and its ledgers stay readable
await one(A, 'public.close_trip_fund($1, true)', [TRIP]);
ok(/closed/.test(await batchErr(A, 100, null, true)) && (await ledger(A, P.Bea)).member.balance_minor === (await fmem('Bea')).net_minor, 'a closed fund refuses a new batch but a member ledger can still be read');
const rec = await one(A, 'public.get_trip_fund_reconciliation($1)', [TRIP]);
ok(rec.ok === true, 'the reconciliation still balances after all of this');
console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
