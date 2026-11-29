// Notifications and Trip Funds request notifications on a real Postgres (PGlite): recipients, deduplication, read state, authorization, stale links.
// Migration 20261130120000_notifications.sql. No browser, no network, no hosted service.
import assert from 'node:assert/strict';
import { makeDb, as, refused, A, B, C, D } from './lib-db.mjs';

const db = await makeDb();
let checks = 0;
const ok = (value, message) => { assert.ok(value, message); checks++; console.log('PASS  ' + message); };
const one = async (uid, sql, params = []) => (await as(db, uid, `select ${sql} as r`, params))[0].r;
const key = () => crypto.randomUUID();
const trip = crypto.randomUUID();
for (const [uid, name] of [[A, 'Alex'], [B, 'Bea'], [C, 'Cam'], [D, 'Dee']]) await one(uid, 'public.ensure_profile($1)', [name]);
for (const uid of [B, C, D]) {
  const friendship = await one(A, 'public.request_friend($1)', [(await one(uid, 'public.ensure_profile()')).friend_code]);
  await one(uid, 'public.respond_friend($1, true)', [friendship.id]);
}
const friends = await as(db, A, 'select * from public.list_friends()');
await one(A, 'public.share_trip($1::jsonb)', [JSON.stringify({ v: 1, trip: { id: trip, name: 'Bali' }, items: [] })]);
for (const [uid, name] of [[B, 'Bea'], [C, 'Cam']]) {
  await one(A, 'public.invite_to_trip($1, $2)', [trip, friends.find((f) => f.display_name === name).id]);
  await one(uid, 'public.respond_trip_invite($1, true)', [trip]);
}
// Dee is a friend who never joined the trip.
const memberId = async (name) => (await as(db, A, 'select * from public.list_trip_members($1)', [trip])).find((m) => m.display_name === name).member_id;
await one(A, 'public.enable_trip_fund($1, $2, $3)', [trip, 'SGD', await memberId('Alex')]);
const summary = async (uid = A) => (await one(uid, 'public.get_trip_fund_summary($1)', [trip])).fund;
const pid = async (name) => (await summary()).members.find((m) => m.name === name).participant_id;
const list = async (uid, extra = '') => one(uid, `public.list_notifications(${extra})`);
const count = async (uid) => one(uid, 'public.unread_notification_count()');
const rows = async () => (await db.query('select * from public.notifications order by created_at, id')).rows;
const ask = (uid, target, amount, k = key()) => one(uid, 'public.create_fund_request($1, $2, $3, null, $4)', [trip, target, amount, k]);

// --- manager asks one member
ok((await count(B)) === 0 && (await list(B)).items.length === 0, 'a new account has no notifications and no unread count');
const k1 = key();
const r1 = await ask(A, await pid('Bea'), 12500, k1);
let nb = await list(B);
ok(nb.items.length === 1 && nb.unread === 1 && !nb.items[0].read, 'the targeted member gets one unread notification');
ok(nb.items[0].kind === 'tf_request_received' && /SGD 125\.00/.test(nb.items[0].body) && /Bali/.test(nb.items[0].body), 'it names the trip, amount and currency');
ok(nb.items[0].trip_id === trip && nb.items[0].request_id === r1.id && nb.items[0].available, 'it links to the trip and the request');
ok((await count(A)) === 0 && (await count(C)) === 0 && (await count(D)) === 0, 'the manager, other members and a non-member get nothing');
await ask(A, await pid('Bea'), 12500, k1);
ok((await rows()).length === 1, 'retrying the same request key creates no second notification');

// --- batch
const bk = key();
const batch = await one(A, 'public.create_fund_requests_batch($1, 5000, null, false, $2)', [trip, bk]);
ok(batch.created === 1 && batch.skipped.length === 1, 'the batch skips the member who already has an open request');
ok((await list(C)).items.length === 1 && (await count(C)) === 1 && (await count(B)) === 1, 'the batch notifies each newly targeted member once and nobody else');
const replay = await one(A, 'public.create_fund_requests_batch($1, 5000, null, false, $2)', [trip, bk]);
ok(replay.replayed && (await rows()).length === 2, 'a replayed batch creates no notifications');
ok((await count(A)) === 0 && (await count(D)) === 0, 'the manager and the unrelated friend still have none');

// --- a member offers a deposit; the manager is told; acknowledgement
const off = await ask(B, null, 3000);
let na = await list(A);
ok(na.items.length === 1 && na.items[0].kind === 'tf_offer_received' && /Bea/.test(na.items[0].title) && /SGD 30\.00/.test(na.items[0].body) && na.items[0].request_id === off.id, 'the manager is told who offered, the amount, the trip and the request');
ok((await count(B)) === 1, 'the member does not notify themself by offering');
await one(B, 'public.acknowledge_fund_request($1)', [r1.id]);
await one(B, 'public.acknowledge_fund_request($1)', [r1.id]);
na = await list(A);
ok(na.items.filter((n) => n.kind === 'tf_request_acknowledged').length === 1 && na.unread === 2, 'an acknowledgement notifies the manager once, even when repeated');

// --- resolution
const ak = key();
await one(A, "public.resolve_fund_request($1, 'approve', $2)", [r1.id, ak]);
await one(A, "public.resolve_fund_request($1, 'approve', $2)", [r1.id, ak]);
nb = await list(B);
ok(nb.items.filter((n) => n.kind === 'tf_request_approved').length === 1 && /confirmed/.test(nb.items.find((n) => n.kind === 'tf_request_approved').body), 'confirming a contribution notifies the member once');
await one(A, "public.resolve_fund_request($1, 'reject', null)", [off.id]);
ok((await list(B)).items.filter((n) => n.kind === 'tf_request_rejected').length === 1, 'rejecting a member\'s offer notifies that member');
const mine = await ask(A, null, 700);
const before = (await rows()).length;
await one(A, "public.resolve_fund_request($1, 'approve', $2)", [mine.id, key()]);
ok((await rows()).length === before, 'the manager confirming their own deposit sends no self-notification');
const cancelled = await ask(B, null, 100);
const n0 = (await rows()).length;
await one(B, "public.resolve_fund_request($1, 'cancel', null)", [cancelled.id]);
ok((await rows()).length === n0, 'a member cancelling their own request notifies nobody');

// --- read state
const first = (await list(B)).items;
const unread0 = await count(B);
ok(unread0 === first.filter((n) => !n.read).length && unread0 > 1, 'the unread count matches the unread rows');
ok((await one(B, 'public.mark_notifications_read($1::uuid[])', [[first[0].id]])) === unread0 - 1, 'marking one read lowers the unread count by one');
ok((await list(B)).items.find((n) => n.id === first[0].id).read && (await count(B)) === unread0 - 1, 'the read state is stored: a later call (another device or session) sees it');
ok((await count(A)) === (await list(A)).unread, 'the unread count of another user is untouched by that');
const theirs = (await list(C)).items[0].id, cBefore = await count(C);
await one(B, 'public.mark_notifications_read($1::uuid[])', [[theirs]]);
ok((await count(C)) === cBefore && !(await list(C)).items[0].read, 'someone else\'s notification id cannot be marked read');
ok((await one(B, 'public.mark_notifications_read()')) === 0 && (await count(B)) === 0, 'marking all read clears the indicator');
await ask(A, await pid('Bea'), 100);
ok((await count(B)) === 1, 'a new notification makes the count rise again');

// --- authorization
for (const fn of ['unread_notification_count()', 'list_notifications()', 'mark_notifications_read()']) ok(/permission denied/.test(await refused(db, null, 'select public.' + fn)), 'anonymous cannot call ' + fn);
ok(/permission denied/.test(await refused(db, B, 'select * from public.notifications')), 'a signed-in user cannot read the table directly');
ok(/permission denied/.test(await refused(db, B, 'update public.notifications set read_at = null')), 'a signed-in user cannot write the table directly');
ok(/permission denied/.test(await refused(db, B, "insert into public.notifications (user_id, kind, dedupe_key) values ($1, 'tf_request_received', 'x')", [C])), 'a signed-in user cannot insert a notification for someone else');
ok(/permission denied/.test(await refused(db, A, 'select public.tf_money(1, $1)', ['SGD'])), 'internal formatting helper is not exposed');
ok(/permission denied/.test(await refused(db, A, "select public.tf_notify($1, $2, 'tf_request_received', 'k', null, null, '{}'::jsonb)", [B, A])), 'tf_notify is not exposed');

// --- the notification is part of the request transaction
const cBeforeFail = (await rows()).length;
ok(/amount/.test(await refused(db, A, 'select public.create_fund_request($1, $2, 0, null, $3)', [trip, await pid('Bea'), key()])), 'an invalid request is refused');
ok((await rows()).length === cBeforeFail, 'a refused request leaves no notification');
await db.exec('begin');
await ask(A, await pid('Cam'), 4242);
await db.exec('rollback');
ok((await rows()).length === cBeforeFail, 'a rolled-back request leaves no notification');

// --- manager reassignment: the current manager receives offers
await one(A, 'public.set_trip_fund_manager($1, $2)', [trip, await memberId('Bea')]);
const lateOffer = await ask(C, null, 900);
ok((await list(B)).items.some((n) => n.request_id === lateOffer.id && n.kind === 'tf_offer_received'), 'after reassignment the new manager is notified of an offer');
ok(!(await list(A)).items.some((n) => n.request_id === lateOffer.id), 'the previous manager is not');

// --- departed members and deleted trips: nothing financial is shown
const cItems = (await list(C)).items;
ok(cItems.some((n) => n.available && /SGD/.test(n.body)), 'a current member sees full details');
await one(C, 'public.leave_trip($1)', [trip]);
const left = (await list(C)).items;
ok(left.length === cItems.length && left.every((n) => !n.available && n.trip_id === null && n.request_id === null && !/SGD|Bali|\d/.test(n.title + n.body)), 'a member who left sees only unavailable stubs: no trip, amount, request or name');
ok((await rows()).every((r) => r.trip_id), 'the stored rows are kept');
await db.exec('delete from public.shared_trips where id = $1'.replace('$1', `'${trip}'`));
const gone = (await list(B)).items;
ok(gone.length > 0 && gone.every((n) => !n.available && !/SGD|Bali/.test(n.title + n.body)), 'after the trip is deleted every notification is a stale stub');
ok(typeof (await count(B)) === 'number', 'the unread count still works after the trip is deleted');
await one(B, 'public.mark_notifications_read()');
ok((await count(B)) === 0, 'stale notifications can still be marked read');

// --- account deletion removes notifications
await db.query('delete from auth.users where id = $1', [B]);
ok((await db.query('select 1 from public.notifications where user_id = $1', [B])).rows.length === 0, 'deleting an account deletes its notifications');
await db.close();
console.log(`\n${checks} passed, 0 failed`);
