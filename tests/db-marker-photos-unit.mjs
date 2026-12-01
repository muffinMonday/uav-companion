// Marker photo journal, Phase 1: the database foundation (tables, privileges, guards, marker identity, location resolution, trip-deletion lifecycle). PGlite, no network.
import { makeDb, as, refused, A, B, C, D } from './lib-db.mjs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const db = await makeDb();
const one = async (uid, sql, params = []) => (await as(db, uid, `select ${sql} as r`, params))[0].r;
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const fail = async (sql, params = []) => { try { await db.query(sql, params); return null; } catch (e) { return String(e.message || e); } };
const J = (o) => JSON.stringify(o);
const T1 = '5a1c0000-0000-4000-8000-000000000001', T2 = '5a1c0000-0000-4000-8000-000000000002';
const mk = (id, extra = {}, trip = T1) => ({ id, type: 'photo', name: 'Marker ' + id, note: '', lat: 30.5, lon: 114.3, created: '2026-11-01T00:00:00.000Z', tripId: trip, ...extra });
const docOf = (items, trip = T1) => ({ v: 1, trip: { id: trip, name: 'Trip ' + trip.slice(-1) }, items });
for (const [u, n] of [[A, 'Alex'], [B, 'Bea'], [C, 'Cam'], [D, 'Dee']]) await one(u, 'public.ensure_profile($1)', [n]);
const codeOf = async (u) => (await one(u, 'public.ensure_profile()')).friend_code;
for (const other of [B, D]) { const r = await one(A, 'public.request_friend($1)', [await codeOf(other)]); await one(other, 'public.respond_friend($1, true)', [r.id]); }
const fid = async (uid, name) => (await as(db, uid, 'select * from public.list_friends()')).find((f) => f.display_name === name).id;
await one(A, 'public.share_trip($1::jsonb)', [J(docOf([mk('m1'), mk('m2', { isSub: true, parentId: 'm1' }), mk('m3')]))]);
await one(A, 'public.invite_to_trip($1, $2)', [T1, await fid(A, 'Bea')]); await one(B, 'public.respond_trip_invite($1, true)', [T1]);
await one(A, 'public.invite_to_trip($1, $2)', [T1, await fid(A, 'Dee')]); // D stays invited
const loc = async (trip, marker, create = true) => (await q('select * from public.mp_shared_location($1, $2, $3)', [trip, marker, create]))[0];
const err = (p) => p.catch((e) => String(e.message || e));

// ---- privileges
const TABLES = ['marker_photo_locations', 'marker_photos', 'marker_photo_cleanup_jobs', 'marker_party_checkins', 'marker_photo_reward_slots', 'marker_checkin_entitlements', 'marker_photo_audit'];
for (const t of TABLES) {
  ok(/permission denied/.test(await refused(db, A, `select * from public.${t}`)) && /permission denied/.test(await refused(db, null, `select * from public.${t}`)), `${t}: no client role can read it`);
  ok(/permission denied/.test(await refused(db, A, `delete from public.${t}`)) && /permission denied/.test(await refused(db, B, `insert into public.${t} default values`)), `${t}: no client role can write it`);
}
const rls = await q(`select relname, relrowsecurity from pg_class where relname = any($1)`, [TABLES]);
ok(rls.length === 7 && rls.every((r) => r.relrowsecurity), 'row-level security is on for every new table');
for (const fn of ['mp_enabled()', 'mp_require_enabled()', `mp_shared_location('${T1}', 'm1', true)`, `mp_home_location('${A}', 'h', true)`, `mp_is_joined('${T1}', '${A}')`, `mp_party_size('${T1}')`, `mp_queue_removal(gen_random_uuid(), 'x', null)`, `mp_audit(null, 'x', null, null, '{}')`]) {
  ok(/permission denied/.test(await refused(db, A, `select public.${fn}`)) && /permission denied/.test(await refused(db, null, `select public.${fn}`)), `internal ${fn.split('(')[0]} is not callable through the API`);
}
ok(/permission denied/.test(await refused(db, null, 'select public.marker_photos_feature()')), 'the feature probe is not callable by a visitor');
let f = await one(A, 'public.marker_photos_feature()');
ok(f.enabled === false && f.max_photos === 5 && f.max_bytes === 300000 && f.main_xp === 30 && f.side_xp === 10 && f.upload_xp === 10 && f.min_party === 2, 'the server ships the feature OFF with the approved numbers');
ok(/feature_disabled/.test(await fail('select public.mp_require_enabled()')), 'while off, the gate refuses');
await q("update public.progression_settings set value = 1 where key = 'marker_photos_enabled'");
ok((await one(A, 'public.marker_photos_feature()')).enabled === true && (await fail('select public.mp_require_enabled()')) === null, 'the owner switch (setting = 1) turns the gate on');

// ---- marker identity: the document decides
for (const bad of [null, '', 'x'.repeat(65), 'unknown']) ok(/marker_not_found/.test(await fail('select * from public.mp_shared_location($1, $2, true)', [T1, bad])), `invalid marker identity refused: ${bad === null ? 'null' : bad.length > 20 ? '65 chars' : bad || 'empty'}`);
ok(/marker_not_found/.test(await fail('select * from public.mp_shared_location($1, $2, true)', ['5a1c0000-0000-4000-8000-0000000000ff', 'm1'])), 'a marker of a trip that does not exist is refused');
const l1 = await loc(T1, 'm1'), l2 = await loc(T1, 'm2');
ok(l1.scope === 'shared' && l1.kind === 'main' && l1.state === 'active' && l2.kind === 'side', 'kind (main / Side Quest) comes from the document, never from the caller');
ok((await loc(T1, 'm1')).id === l1.id && (await q('select count(*)::int c from public.marker_photo_locations'))[0].c === 2, 'resolving the same marker again returns the same location, no duplicate');
ok((await loc(T1, 'm3', false)).id === null && (await q('select count(*)::int c from public.marker_photo_locations'))[0].c === 2, 'without create, an unknown location is not created');
await q('update public.shared_trips set doc = jsonb_set(doc, \'{items}\', doc->\'items\' || $1::jsonb) where id = $2', [J([{ id: 'home1', type: 'residence', name: 'Home', lat: 1, lon: 1, created: '2026-11-01T00:00:00.000Z' }]), T1]);
ok(/marker_not_eligible/.test(await fail('select * from public.mp_shared_location($1, $2, true)', [T1, 'home1'])), 'a Home marker (residence) is never eligible, even if one got into a document');
await q('update public.shared_trips set doc = jsonb_set(doc, \'{items}\', (select jsonb_agg(e) from jsonb_array_elements(doc->\'items\') e where e->>\'id\' <> \'home1\')) where id = $1', [T1]);

// ---- identity across trips: no second XP identity
await one(B, 'public.share_trip($1::jsonb)', [J(docOf([mk('m1', {}, T2), mk('x9', {}, T2)], T2))]);
ok(/marker_in_other_trip/.test(await fail('select * from public.mp_shared_location($1, $2, true)', [T2, 'm1'])), 'a marker id still active in another shared trip cannot be claimed by a second trip');
await q("update public.marker_photo_locations set state = 'orphaned', orphaned_at = now() where id = $1", [l1.id]);
const moved = await loc(T2, 'm1');
ok(moved.id === l1.id && moved.trip_id === T2 && moved.state === 'active', 'once removed from the first trip, the same marker re-bound to another trip keeps its identity (same location row)');
ok((await q('select count(*)::int c from public.marker_photo_locations where marker_id = $1', ['m1']))[0].c === 1, 'only one location per marker id');
await q("update public.marker_photo_locations set state = 'orphaned', orphaned_at = now() where id = $1", [l2.id]);
ok((await loc(T1, 'm2')).state === 'active', 'a removed marker that returns to its trip is reactivated (a restored document gets its photos back)');
await q('delete from public.shared_trips where id = $1', [T2]);
const lm1 = (await q('select * from public.marker_photo_locations where id = $1', [l1.id]))[0];
ok(lm1.scope === 'private' && lm1.trip_id === null && lm1.owner_user_id === B && lm1.frozen === true, 'deleting a trip hands a surviving marker\'s gallery to the trip owner as private and freezes XP');

// ---- Home markers
const h = (await q('select * from public.mp_home_location($1, $2, true)', [A, 'home-1']))[0];
ok(h.scope === 'home' && h.owner_user_id === A && h.trip_id === null && h.kind === null, 'a Home location is owner-only and has no trip');
ok((await q('select * from public.mp_home_location($1, $2, true)', [A, 'home-1']))[0].id === h.id, 'the Home location of one person and marker is unique');
ok((await q('select * from public.mp_home_location($1, $2, true)', [B, 'home-1']))[0].id !== h.id, 'another person with the same marker id gets a different, separate location');
ok(/marker_not_eligible/.test(await fail('select * from public.mp_home_location($1, $2, true)', [A, 'm2'])), 'a marker that lives in a shared trip cannot be turned into a private Home gallery');
ok(/marker_not_found/.test(await fail('select * from public.mp_home_location($1, $2, true)', [A, ''])), 'a Home marker needs a valid id');
const canAcc = async (row, uid) => (await q('select public.mp_can_access(l, $2) as r from public.marker_photo_locations l where l.id = $1', [row.id, uid]))[0].r;
ok((await canAcc(h, A)) === true, 'the Home owner can access it');
ok((await canAcc(h, B)) === false && (await canAcc(h, C)) === false && (await canAcc(h, null)) === false, 'nobody else can access a Home gallery');
ok((await canAcc(l2, A)) && (await canAcc(l2, B)), 'joined members of a shared trip can access the marker gallery');
ok(!(await canAcc(l2, D)) && !(await canAcc(l2, C)) && !(await canAcc(l2, null)), 'an invited person, a stranger and a visitor cannot');

// ---- constraints and guards
const ph = (extra = {}) => ({ id: crypto.randomUUID(), ...extra });
const insPhoto = (loc_id, over = {}) => { const id = crypto.randomUUID(); const o = { bytes: 200000, width: 1600, height: 900, status: 'active', ...over }; return fail(`insert into public.marker_photos (id, location_id, uploader_user_id, storage_key, bytes, sha256, width, height, status) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [id, loc_id, over.uploader ?? A, over.key ?? `p/${id}.jpg`, o.bytes, 'a'.repeat(64), o.width, o.height, o.status]).then((e) => ({ e, id })); };
let r = await insPhoto(l2.id); ok(r.e === null, 'a valid photo row is accepted');
ok(/violates check/.test((await insPhoto(l2.id, { bytes: 300001 })).e), 'over 300000 bytes is refused by the database');
ok(/violates check/.test((await insPhoto(l2.id, { width: 1601 })).e) && /violates check/.test((await insPhoto(l2.id, { height: 0 })).e), 'over 1600 px or empty dimensions are refused');
ok(/violates check/.test((await insPhoto(l2.id, { key: 'staged/x.jpg' })).e), 'a storage key must be an opaque random key');
const pid = r.id;
ok(/cannot be changed/.test(await fail('update public.marker_photos set bytes = 1 where id = $1', [pid])) && /cannot be changed/.test(await fail("update public.marker_photos set storage_key = 'p/' || gen_random_uuid() || '.jpg' where id = $1", [pid])), 'photo content is immutable');
ok(/never deleted/.test(await fail('delete from public.marker_photos where id = $1', [pid])), 'a photo record is never deleted');
ok(await fail("update public.marker_photos set status = 'removing' where id = $1", [pid]) === null && /cannot come back/.test(await fail("update public.marker_photos set status = 'active' where id = $1", [pid])), 'a removed photo cannot come back');
ok(/cannot be changed/.test(await fail("update public.marker_photo_locations set marker_id = 'zz' where id = $1", [l2.id])) && /never deleted/.test(await fail('delete from public.marker_photo_locations where id = $1', [l2.id])), 'a location\'s marker id is fixed and a location is never deleted');
ok(/cannot change scope/.test(await fail("update public.marker_photo_locations set scope = 'shared' where id = $1", [h.id])), 'a Home location cannot become shared');
await q("insert into public.marker_party_checkins (location_id, user_id, kind, party_size, eligible, distance_m, accuracy_m) values ($1, $2, 'side', 2, true, 40, 20)", [l2.id, A]);
ok(/permanent/.test(await fail("update public.marker_party_checkins set eligible = false where location_id = $1", [l2.id])) && /permanent/.test(await fail('delete from public.marker_party_checkins where location_id = $1', [l2.id])) && /permanent/.test(await fail('truncate public.marker_party_checkins')), 'a shared check-in cannot be updated, deleted or truncated');
ok(/duplicate key/.test(await fail("insert into public.marker_party_checkins (location_id, user_id, kind, party_size, eligible, distance_m, accuracy_m) values ($1, $2, 'side', 3, true, 1, 1)", [l2.id, A])), 'a member can check in once per marker');
const cols = (await q("select column_name from information_schema.columns where table_name = 'marker_party_checkins'")).map((x) => x.column_name);
ok(!cols.some((c) => /^(lat|lon|latitude|longitude|position)/.test(c)), 'a check-in record holds no coordinates');
ok(/violates check/.test(await fail("insert into public.marker_checkin_entitlements (location_id, user_id, award_amount, credited) values ($1, $2, 30, 31)", [l1.id, B])), 'an entitlement cannot hold more credit than its award');

// ---- trip deletion lifecycle (foundation part): surviving vs removed markers, frozen entitlements, no ledger change
const ledgerBefore = (await q('select count(*)::int c from public.xp_ledger'))[0].c;
await q("insert into public.marker_checkin_entitlements (location_id, user_id, award_amount, credited, active) values ($1, $2, 10, 10, true)", [l2.id, A]);
const p3 = await insPhoto(l1.id, { uploader: B }); ok(p3.e === null, 'photo on the private (retained) marker');
const l3 = await loc(T1, 'm3');
const p4 = await insPhoto(l3.id, { uploader: B });
await q("update public.marker_photo_locations set state = 'orphaned', orphaned_at = now() where id = $1", [l3.id]); // m3 was removed before the trip is deleted
await q('delete from public.shared_trips where id = $1', [T1]);
const after = Object.fromEntries((await q('select * from public.marker_photo_locations')).map((x) => [x.id, x]));
ok(after[l2.id].scope === 'private' && after[l2.id].owner_user_id === A && after[l2.id].state === 'active' && after[l2.id].frozen, 'a surviving marker: private, custodian = trip owner, XP frozen');
ok(after[l3.id].state === 'orphaned' && after[l3.id].scope === 'private' && after[l3.id].frozen, 'a removed marker: kept only as an orphan record');
const ph4 = (await q('select status from public.marker_photos where id = $1', [p4.id]))[0].status, ph3 = (await q('select status from public.marker_photos where id = $1', [p3.id]))[0].status;
ok(ph4 === 'removing' && ph3 === 'active', 'photos of a removed marker are queued for deletion; photos of surviving markers are kept');
ok((await q('select count(*)::int c from public.marker_photo_cleanup_jobs where state = $1', ['pending']))[0].c === 1, 'a cleanup job is queued for the photo of the removed marker');
ok((await q('select frozen, credited, active from public.marker_checkin_entitlements where location_id = $1', [l2.id]))[0].frozen === true, 'entitlements are frozen');
ok((await q('select count(*)::int c from public.xp_ledger'))[0].c === ledgerBefore, 'trip deletion writes no ledger row (earned XP is neither reversed nor added)');
ok((await q('select count(*)::int c from public.marker_party_checkins'))[0].c === 1, 'check-in records survive trip deletion');
ok((await q("select count(*)::int c from public.marker_photo_audit where event like 'trip.deleted.%'"))[0].c >= 2, 'trip deletion is audited');
// deleting the account of a person removes their own check-ins only
await q('delete from auth.users where id = $1', [A]);
ok((await q('select count(*)::int c from public.marker_party_checkins'))[0].c === 0, 'a deleted account takes its own check-in rows with it (allowed by the guard)');
ok((await q('select count(*)::int c from public.marker_photos where id = $1', [pid]))[0].c === 1 && (await q('select uploader_user_id from public.marker_photos where id = $1', [pid]))[0].uploader_user_id === null, 'but the photo record stays, with the uploader cleared');
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
