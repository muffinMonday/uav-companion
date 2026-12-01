// Marker photo journal, Phase 5: lifecycle (marker deletion / restore / move, version restore, trip deletion, ownership transfer, member departure, account deletion, orphan cleanup) on the real migrations.
import { setup, A, B, C, D, T1, mk, docOf } from './lib-markerphotos.mjs';
import { as } from './lib-db.mjs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const S = await setup({ joinAll: true });
const { db, q, one, fn, upload, xp, checkin, checkinErr, remove, fid } = S;
await q(`insert into public.app_roles (user_id, role) values ('${A}', 'admin')`);
const err = (p) => p.then(() => null, (e) => String(e.message));
const verify = async () => (await one(A, 'public.admin_verify_marker_xp()')) === 0 && (await one(A, 'public.admin_verify_xp()')) === 0;
const items0 = [mk('m1'), mk('m2', { isSub: true, parentId: 'm1' }), mk('m3')];
const rev = async (trip = T1) => (await q('select rev from public.shared_trips where id = $1', [trip]))[0].rev;
const saveDoc = async (uid, items, trip = T1) => { await db.exec(`update public.shared_trips set updated_at = updated_at - interval '3 minutes' where id = '${trip}'`); return one(uid, 'public.save_shared_trip($1, $2::jsonb, $3)', [trip, JSON.stringify(docOf(items, trip)), await rev(trip)]); };
const loc = async (marker) => (await q("select * from public.marker_photo_locations where scope in ('shared','private') and marker_id = $1 order by created_at desc", [marker]))[0];
const active = async (marker) => (await q(`select count(*)::int c from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where l.marker_id = $1 and p.status = 'active'`, [marker]))[0].c;
const ent = async (marker, uid) => (await q('select e.* from public.marker_checkin_entitlements e join public.marker_photo_locations l on l.id = e.location_id where l.marker_id = $1 and e.user_id = $2', [marker, uid]))[0];
const allXp = async () => [await xp(A), await xp(B), await xp(C), await xp(D)].join();

// ---- a marker is deleted from the shared trip and comes back
for (const u of [A, B, C]) await checkin(u, 'm1');
await upload(A, 'm1'); await upload(B, 'm1');
const before = await allXp();
ok(before === '40,40,30,0', 'fixture: A 40 (30+10), B 40, C 30, D 0');
const del = await saveDoc(A, items0.filter((i) => i.id !== 'm1'));
ok(del.status === 'ok', 'an editor deletes the marker from the shared trip');
const l1 = await loc('m1');
ok(l1.state === 'orphaned' && l1.orphaned_at, 'the marker\'s location is orphaned');
ok((await allXp()) === '10,10,0,0', 'check-in XP is reversed once for everyone (upload XP stays: A 10, B 10)');
ok((await q('select count(*)::int c from public.marker_party_checkins'))[0].c === 3 && (await q('select count(*)::int c from public.marker_photo_reward_slots'))[0].c === 2, 'check-in records and reward slots are untouched');
ok(await active('m1') === 2, 'the photo records stay active (objects kept for 14 days)');
ok(/marker_not_found/.test(await err(one(A, 'public.list_marker_photos($1, $2, $3)', ['shared', T1, 'm1']))) && (await fn('mp_photo_access', { p_photo: (await q("select id from public.marker_photos limit 1"))[0].id, p_viewer: A })) === null, 'while the marker is gone its photos are neither listed nor served');
ok(/marker_not_found/.test(await checkinErr(D, 'm1')) && await verify(), 'nobody can check in at a deleted marker; ledger reconciles');
const back = await saveDoc(A, items0);
ok(back.status === 'ok' && (await loc('m1')).state === 'active', 'the marker returns (e.g. restored): location active again');
ok((await allXp()) === before && await verify(), 'the check-in XP is restored exactly once, nothing created');
const lst = await one(B, 'public.list_marker_photos($1, $2, $3)', ['shared', T1, 'm1']);
ok(lst.count === 2, 'the photos are back');
// version restore removes markers added since: same rule
await saveDoc(A, [...items0, mk('m9')]);
await upload(A, 'm9'); await checkin(B, 'm9');
const xB = await xp(B);
const lv = await as(db, A, 'select * from public.list_shared_trip_versions($1)', [T1]);
const old = lv.find((x) => x.markers === 3);
await one(A, 'public.restore_shared_trip_version($1, $2)', [T1, old.rev]);
ok((await loc('m9')).state === 'orphaned' && (await xp(B)) === xB - 30 && await verify(), 'restoring an older version that lacks a marker orphans it and reverses its check-in XP');
await saveDoc(A, [...items0, mk('m9')]);
ok((await loc('m9')).state === 'active' && (await xp(B)) === xB && await verify(), 'and the marker\'s return restores it');

// ---- 14-day purge, then the marker returns without photos
await saveDoc(A, items0);
await db.exec("update public.marker_photo_locations set orphaned_at = now() - interval '15 days' where marker_id = 'm9'");
await fn('mp_cleanup_due', { p_limit: 100 });
ok(await active('m9') === 0 && (await q("select count(*)::int c from public.marker_photo_cleanup_jobs where state = 'pending'"))[0].c >= 1, 'after 14 days an orphaned marker\'s photos are queued for deletion');
await saveDoc(A, [...items0, mk('m9')]);
ok((await loc('m9')).state === 'active' && (await ent('m9', B)).active === false && (await ent('m9', B)).credited === 0, 'the marker returns without photos: check-in records kept, XP stays reversed (needs a photo)');
const aNow = await xp(A); const rep = await upload(A, 'm9');
ok(rep.checkins_activated === 1 && rep.rewarded === true && rep.slot === 2 && (await xp(B)) === xB && (await xp(A)) === aNow + 10, 'a new photo restores the check-in XP and takes reward slot 2 (slot 1 stays spent)');

// ---- delete and recreate with a NEW id is a new marker (documented, approved: no cross-marker limit)
await saveDoc(A, [...items0, mk('m9b')]);
const nl = await q("select count(*)::int c from public.marker_photo_locations where marker_id = 'm9b'");
await checkin(B, 'm9b');
ok((await q("select count(*)::int c from public.marker_photo_locations where marker_id = 'm9b'"))[0].c === 1 && (await loc('m9b')).id !== (await loc('m9')).id, 'a re-created marker with a new id is a separate identity (accepted: the approved rules allow no cross-marker limit)');
await saveDoc(A, [...items0, mk('m9')]);

// ---- a marker moved to another shared trip keeps its identity; photos never go to the new party
const T2 = '5a1c0000-0000-4000-8000-000000000002';
await one(B, 'public.share_trip($1::jsonb)', [JSON.stringify(docOf([mk('x1', {}, T2)], T2))]);
await one(B, 'public.invite_to_trip($1, $2)', [T2, await fid(B, 'Alex')]).catch(() => null);
await saveDoc(A, items0.filter((i) => i.id !== 'm3'));
ok((await loc('m9')).state === 'orphaned', 'fixture: m9 left trip 1');
const m9loc = (await loc('m9')).id;
await db.exec(`update public.shared_trips set doc = jsonb_set(doc, '{items}', doc->'items' || '${JSON.stringify([mk('m9', {}, T2)])}'::jsonb), rev = rev + 1 where id = '${T2}'`);
const moved = await loc('m9');
ok(moved.id === m9loc && moved.trip_id === T2 && moved.state === 'active', 'when the marker appears in another shared trip its location is re-bound (same row: same check-ins and slots)');
ok(await active('m9') === 0 && (await q("select count(*)::int c from public.marker_photo_audit where event = 'location.rebind'"))[0].c >= 1, 'the old party\'s photos were not handed to the new party (queued for deletion) and the move is audited');
ok(/not_found/.test(await err(one(A, 'public.list_marker_photos($1, $2, $3)', ['shared', T2, 'm9']))), 'the old party cannot read the new trip\'s gallery');
ok((await ent('m9', B)).active === false, 'the check-in entitlement follows the marker but stays inactive until the new trip has a photo');
await q('delete from public.shared_trips where id = $1', [T2]);

// ---- ownership transfer (the owner's account is deleted; the first joined member becomes owner)
const owner = (await q('select owner from public.shared_trips where id = $1', [T1]))[0].owner;
const bPhoto = (await q("select p.id from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where l.marker_id = 'm1' and p.uploader_user_id = $1 and p.status = 'active' limit 1", [B]))[0].id;
await saveDoc(A, items0);
const cPhoto = (await upload(C, 'm2')).photoId;
const xpBeforeLeave = await allXp();
await one(A, 'public.delete_account()');
ok((await q('select owner from public.shared_trips where id = $1', [T1]))[0].owner === B, 'ownership passed to the member who joined first (B)');
ok((await fn('mp_remove_photo', { p_actor: B, p_photo: cPhoto })).removed === true, 'the new owner can delete any photo (moderation follows the owner)');
ok(/not_found/.test(await err(fn('mp_remove_photo', { p_actor: A, p_photo: bPhoto }))), 'the former owner has no moderation any more');
ok((await q('select count(*)::int c from public.marker_photos where uploader_user_id = $1', [A]))[0].c === 0, 'the deleted account\'s photo rows no longer name it');
ok((await q("select count(*)::int c from public.marker_photos p where p.status = 'active' and p.uploader_user_id is null"))[0].c === 0, 'and none of the deleted person\'s photos remain active');
const aEnts = await q('select * from public.marker_checkin_entitlements where user_id = $1', [A]);
ok(aEnts.every((e) => e.frozen && !e.active && e.credited === 0), 'the deleted person\'s entitlements are frozen with nothing credited (their ledger is wiped)');
ok((await q('select count(*)::int c from public.xp_ledger where user_id = $1', [A]))[0].c === 0, 'their XP ledger was wiped by the existing profile deletion');
const stillOk = (await q("select count(*)::int c from public.marker_photo_cleanup_jobs where state = 'pending'"))[0].c;
ok(stillOk >= 1, 'their photo objects are queued for deletion');
// storage cleanup completes
await q("update public.marker_photo_cleanup_jobs set next_attempt_at = now() - interval '1 minute' where state = 'pending'");
const jobs = await fn('mp_cleanup_due', { p_limit: 200 });
for (const j of jobs) await fn('mp_cleanup_done', { p_job: j.id });
ok((await q("select count(*)::int c from public.marker_photos where status = 'removing'"))[0].c === 0, 'after cleanup no photo is left in "removing" (no orphan objects)');
await q(`insert into public.app_roles (user_id, role) values ('${B}', 'admin')`);
const verifyB = async () => (await one(B, 'public.admin_verify_marker_xp()')) === 0 && (await one(B, 'public.admin_verify_xp()')) === 0;
ok(await verifyB(), 'ledger and entitlements still reconcile after an account deletion');

// ---- a member removed by the owner / leaving: photos stay with the trip, access ends, XP stays
const c0 = await xp(C);
await one(C, 'public.leave_trip($1)', [T1]);
ok(/not_found/.test(await err(one(C, 'public.list_marker_photos($1, $2, $3)', ['shared', T1, 'm1']))) && (await xp(C)) === c0, 'a member who leaves loses gallery access and keeps XP');

// ---- direct deletion of the sign-in record (no delete_profile call): the profile cascade still forgets the person
const S2 = await setup({ joinAll: true });
await S2.upload(S2.db && B, 'm1');
await S2.checkin(A, 'm1');
await S2.q('delete from auth.users where id = $1', [B]);
ok((await S2.q("select count(*)::int c from public.marker_photos where status = 'active'"))[0].c === 0 && (await S2.q("select count(*)::int c from public.marker_photos where status = 'removing'"))[0].c === 1, 'deleting only the sign-in record still queues the person\'s photos (no orphaned objects)');
ok((await S2.q('select count(*)::int c from public.marker_party_checkins where user_id = $1', [B]))[0].c === 0, 'and removes their own check-in rows');
const aE = (await S2.q('select * from public.marker_checkin_entitlements e where user_id = $1', [A]))[0];
ok(aE && aE.active === false && aE.credited === 0, 'the last photo was theirs: A\'s check-in XP is reversed with it');

// ---- Home and retained private galleries go with their custodian
const S3 = await setup({ joinB: false });
const h = await S3.upload(A, 'home-x', { scope: 'home' });
await S3.upload(A, 'm1'); await S3.one(A, 'public.delete_shared_trip($1)', [T1]);
ok((await S3.q("select count(*)::int c from public.marker_photos where status = 'active'"))[0].c === 2, 'fixture: a Home photo and a retained private photo');
await S3.one(A, 'public.delete_profile()');
ok((await S3.q("select count(*)::int c from public.marker_photos where status = 'active'"))[0].c === 0 && (await S3.q("select count(*)::int c from public.marker_photo_cleanup_jobs where state = 'pending'"))[0].c === 2, 'deleting the profile removes the person\'s Home and retained private photos (objects queued)');
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
