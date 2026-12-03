// Assistant role & atomic ownership transfer: database rules and RLS tested on PGlite as multiple users.
import { makeDb, as, refused, A, B, C, D } from './lib-db.mjs';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);

const db = await makeDb();
const one = async (uid, sql, params = []) => (await as(db, uid, `select ${sql} as r`, params))[0].r;
const rows = (uid, sql, params = []) => as(db, uid, sql, params);
const J = (o) => JSON.stringify(o);
const E = '55555555-5555-5555-5555-555555555555';
await db.exec(`insert into auth.users (id, email) values ('${E}', 'e@example.test')`);

const TRIP = '5a1c0000-0000-4000-8000-000000000101';
const docOf = (items = [], trip = {}) => ({ v: 1, trip: { id: TRIP, name: 'Party Roles Trip', ...trip }, items });
const members = (uid, trip = TRIP) => rows(uid, 'select * from public.list_trip_members($1)', [trip]);
const mine = (uid) => rows(uid, 'select * from public.list_my_trips()');
const memberOf = async (uid, name) => (await members(uid)).find((m) => m.display_name === name);

for (const [u, n] of [[A, 'Alex'], [B, 'Bea'], [C, 'Cam'], [D, 'Dee'], [E, 'Eli']]) await one(u, 'public.ensure_profile($1)', [n]);
const codeOf = async (u) => (await one(u, 'public.ensure_profile()')).friend_code;
const befriend = async (u1, u2) => {
  const r = await one(u1, 'public.request_friend($1)', [await codeOf(u2)]);
  await one(u2, 'public.respond_friend($1, true)', [r.id]);
};
// A is friends with B, C, D; B is friends with E (not A)
await befriend(A, B);
await befriend(A, C);
await befriend(A, D);
await befriend(B, E);
const friendId = async (uid, name) => (await rows(uid, 'select * from public.list_friends()')).find((f) => f.display_name === name).id;

// Unauthenticated calls refused
ok(/permission denied/.test(await refused(db, null, `select public.set_trip_member_role('${TRIP}', '${A}', 'assistant')`)), 'anon cannot call set_trip_member_role');
ok(/permission denied/.test(await refused(db, null, `select public.transfer_trip_ownership('${TRIP}', '${A}')`)), 'anon cannot call transfer_trip_ownership');

// Share trip as A; invite and join B, C; invite D (stays pending initially)
await one(A, 'public.share_trip($1::jsonb)', [J(docOf())]);
await one(A, 'public.invite_to_trip($1, $2)', [TRIP, await friendId(A, 'Bea')]);
await one(B, 'public.respond_trip_invite($1, true)', [TRIP]);
await one(A, 'public.invite_to_trip($1, $2)', [TRIP, await friendId(A, 'Cam')]);
await one(C, 'public.respond_trip_invite($1, true)', [TRIP]);
await one(A, 'public.invite_to_trip($1, $2)', [TRIP, await friendId(A, 'Dee')]);

const beaId = (await memberOf(A, 'Bea')).member_id;
const camId = (await memberOf(A, 'Cam')).member_id;
const deeId = (await memberOf(A, 'Dee')).member_id;
const alexId = (await memberOf(A, 'Alex')).member_id;

// ---------- Assistant assignment & revocation ----------
ok(/invalid role/.test(await refused(db, A, 'select public.set_trip_member_role($1, $2, $3)', [TRIP, beaId, 'owner'])), 'set_trip_member_role cannot escalate to owner');
ok(/invalid role/.test(await refused(db, A, 'select public.set_trip_member_role($1, $2, $3)', [TRIP, beaId, 'admin'])), 'set_trip_member_role rejects unknown roles');
ok(/only joined members/.test(await refused(db, A, 'select public.set_trip_member_role($1, $2, $3)', [TRIP, deeId, 'assistant'])), 'invited (not joined) member cannot be assigned assistant');
ok(/cannot change the owner role/.test(await refused(db, A, 'select public.set_trip_member_role($1, $2, $3)', [TRIP, alexId, 'assistant'])), 'owner cannot demote self via set_trip_member_role');
ok(/only the trip owner/.test(await refused(db, B, 'select public.set_trip_member_role($1, $2, $3)', [TRIP, camId, 'assistant'])), 'ordinary member cannot assign assistant');

// Owner assigns multiple assistants (Bea and Cam)
const r1 = await one(A, 'public.set_trip_member_role($1, $2, $3)', [TRIP, beaId, 'assistant']);
const r2 = await one(A, 'public.set_trip_member_role($1, $2, $3)', [TRIP, camId, 'assistant']);
ok(r1.status === 'ok' && r1.role === 'assistant' && r2.status === 'ok' && r2.role === 'assistant', 'owner can assign multiple assistants');
const list1 = await members(A);
ok(list1[0].role === 'owner' && list1[1].role === 'assistant' && list1[2].role === 'assistant', 'list_trip_members orders owner, then assistants, then ordinary/invited');
ok((await mine(B))[0].role === 'assistant' && (await mine(C))[0].role === 'assistant', 'list_my_trips reports assistant role');

// ---------- Assistant permissions ----------
// Assistant can list invitable friends and invite their own friend (Eli)
const bInv = await rows(B, 'select * from public.list_invitable_friends($1)', [TRIP]);
ok(bInv.length === 1 && bInv[0].display_name === 'Eli', 'assistant can list their own invitable friends');
const fBE = await friendId(B, 'Eli');
ok((await one(B, 'public.invite_to_trip($1, $2)', [TRIP, fBE])).status === 'invited', 'assistant can invite a friend');
await one(E, 'public.respond_trip_invite($1, true)', [TRIP]);
const eliId = (await memberOf(A, 'Eli')).member_id;

// Assistant cannot manage roles, transfer ownership, delete trip, or remove owner/assistant
ok(/only the trip owner/.test(await refused(db, B, 'select public.set_trip_member_role($1, $2, $3)', [TRIP, eliId, 'assistant'])), 'assistant cannot assign assistant');
ok(/only the trip owner/.test(await refused(db, B, 'select public.set_trip_member_role($1, $2, $3)', [TRIP, camId, 'editor'])), 'assistant cannot revoke another assistant');
ok(/only the trip owner/.test(await refused(db, B, 'select public.transfer_trip_ownership($1, $2)', [TRIP, camId])), 'assistant cannot transfer ownership');
ok(/trip not found/.test(await refused(db, B, 'select public.delete_shared_trip($1)', [TRIP])), 'assistant cannot delete shared trip');
ok(/not found/.test(await refused(db, B, 'select public.remove_member($1, $2)', [TRIP, alexId])), 'assistant cannot remove owner');
ok(/assistants can only remove ordinary members/.test(await refused(db, B, 'select public.remove_member($1, $2)', [TRIP, camId])), 'assistant cannot remove another assistant');
ok(/assistants can only remove ordinary members/.test(await refused(db, B, 'select public.remove_member($1, $2)', [TRIP, beaId])), 'assistant cannot remove self via remove_member');

// Ordinary member (Eli) cannot invite, list invitable, remove, or manage roles
ok(/trip not found/.test(await refused(db, E, 'select * from public.list_invitable_friends($1)', [TRIP])), 'ordinary member cannot list invitable friends');
ok(/trip not found/.test(await refused(db, E, 'select public.remove_member($1, $2)', [TRIP, deeId])), 'ordinary member cannot remove anyone');

// Assistant CAN remove ordinary members (and cancel pending invite of ordinary member)
ok((await one(B, 'public.remove_member($1, $2)', [TRIP, eliId])).status === 'removed', 'assistant can remove an ordinary joined member');
ok((await mine(E)).length === 0, 'removed member no longer sees the trip');
ok((await one(B, 'public.remove_member($1, $2)', [TRIP, deeId])).status === 'removed', 'assistant can cancel a pending invitation');

// Owner can revoke assistant status
ok((await one(A, 'public.set_trip_member_role($1, $2, $3)', [TRIP, beaId, 'editor'])).role === 'editor', 'owner can revoke assistant status');
ok(/trip not found/.test(await refused(db, B, 'select * from public.list_invitable_friends($1)', [TRIP])), 'revoked assistant immediately loses invite permissions');

// ---------- Trip Funds independence ----------
// Assistant (Cam) cannot enable Trip Funds; Owner (Alex) enables it with Bea as manager
ok(/trip not found/.test(await refused(db, C, 'select public.enable_trip_fund($1, $2, $3)', [TRIP, 'USD', camId])), 'assistant cannot enable Trip Funds');
await one(A, 'public.enable_trip_fund($1, $2, $3)', [TRIP, 'USD', beaId]);
// Record a contribution via request + approve as manager (Bea) so there is a non-zero balance & transaction
const req = await one(B, 'public.create_fund_request($1, $2, $3, $4, $5)', [TRIP, null, 5000, 'Initial pool', 'req-1']);
await one(B, 'public.resolve_fund_request($1, $2, $3)', [req.request.id, 'approve', 'res-1']);
// Assistant (Cam) cannot record expenses or change manager
ok(/manager/.test(await refused(db, C, 'select public.record_trip_fund_expense($1, $2, $3, $4, $5, $6::jsonb, $7)', [TRIP, 1000, 'Food', null, 'equal', '[]', 'exp-1'])), 'assistant does not gain fund-manager privileges');
ok(/only the trip owner/.test(await refused(db, C, 'select public.set_trip_fund_manager($1, $2)', [TRIP, camId])), 'assistant cannot change Trip Funds manager');
const fundBefore = await one(A, 'public.get_trip_fund_summary($1)', [TRIP]);

// ---------- Ownership transfer ----------
// Re-invite Dee (stays pending) to test rejecting transfer to pending invitee
await one(A, 'public.invite_to_trip($1, $2)', [TRIP, await friendId(A, 'Dee')]);
const deeId2 = (await memberOf(A, 'Dee')).member_id;

ok(/you already own/.test(await refused(db, A, 'select public.transfer_trip_ownership($1, $2)', [TRIP, alexId])), 'owner cannot transfer ownership to self');
ok(/joined member/.test(await refused(db, A, 'select public.transfer_trip_ownership($1, $2)', [TRIP, deeId2])), 'cannot transfer ownership to invited (not joined) member');
ok(/joined member/.test(await refused(db, A, 'select public.transfer_trip_ownership($1, $2)', [TRIP, '00000000-0000-0000-0000-000000000999'])), 'cannot transfer ownership to non-existent member');
ok(/only the trip owner/.test(await refused(db, B, 'select public.transfer_trip_ownership($1, $2)', [TRIP, camId])), 'ordinary member cannot transfer ownership');

// Transfer ownership from Alex (A) to Bea (B). Cam (C) is currently assistant and must stay assistant!
const xfer = await one(A, 'public.transfer_trip_ownership($1, $2)', [TRIP, beaId]);
ok(xfer.status === 'transferred' && xfer.new_owner_member_id === beaId, 'owner transfers ownership atomically to Bea');

// Verify single-owner invariant in DB
const owners = (await db.query(`select user_id, role from public.trip_members where trip_id = '${TRIP}' and role = 'owner'`)).rows;
const tripRow = (await db.query(`select owner from public.shared_trips where id = '${TRIP}'`)).rows[0];
ok(owners.length === 1 && owners[0].user_id === B && tripRow.owner === B, 'exactly one owner invariant holds in trip_members and shared_trips');

// Verify roles after transfer: Bea = owner, Cam = assistant (preserved), Alex = editor (demoted)
const after = await members(B);
ok(after.find((m) => m.display_name === 'Bea').role === 'owner'
  && after.find((m) => m.display_name === 'Cam').role === 'assistant'
  && after.find((m) => m.display_name === 'Alex').role === 'editor', 'new owner is owner, other assistant preserved, former owner demoted to editor');

// Former owner immediately loses owner-only privileges (including stale/concurrent transfer attempt)
ok(/only the trip owner/.test(await refused(db, A, 'select public.transfer_trip_ownership($1, $2)', [TRIP, camId])), 'former owner cannot transfer ownership again');
ok(/only the trip owner/.test(await refused(db, A, 'select public.set_trip_member_role($1, $2, $3)', [TRIP, camId, 'editor'])), 'former owner cannot manage roles');
ok(/trip not found/.test(await refused(db, A, 'select public.delete_shared_trip($1)', [TRIP])), 'former owner cannot delete shared trip');
ok(/trip not found/.test(await refused(db, A, 'select public.remove_member($1, $2)', [TRIP, deeId2])), 'former owner cannot remove members');
ok(/trip not found/.test(await refused(db, A, 'select * from public.list_invitable_friends($1)', [TRIP])), 'former owner cannot invite');

// New owner immediately gains owner privileges
ok((await one(B, 'public.set_trip_member_role($1, $2, $3)', [TRIP, alexId, 'assistant'])).role === 'assistant', 'new owner can assign assistant');
ok((await one(B, 'public.set_trip_member_role($1, $2, $3)', [TRIP, alexId, 'editor'])).role === 'editor', 'new owner can revoke assistant');

// Verify Trip Funds was NOT altered by ownership transfer
const fundAfter = await one(B, 'public.get_trip_fund_summary($1)', [TRIP]);
ok(fundAfter.fund.cash_minor === fundBefore.fund.cash_minor
  && fundAfter.fund.members.find((m) => m.is_manager).name === 'Bea', 'ownership transfer does not alter Trip Funds cash balance or manager');

// Former owner (now editor) CAN leave the trip; new owner CANNOT leave
ok(/not found/.test(await refused(db, B, 'select public.leave_trip($1)', [TRIP])), 'new owner cannot leave the trip');
ok((await one(A, 'public.leave_trip($1)', [TRIP])).status === 'left', 'former owner (now ordinary member) can leave the trip');

await db.close();
