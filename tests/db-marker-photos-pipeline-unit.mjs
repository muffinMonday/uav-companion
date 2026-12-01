// Marker photo journal, Phase 2: the photo pipeline functions (stage, commit, remove, access, cleanup, list) on the real migrations (PGlite). No XP yet.
import { setup, A, B, C, D, T1, mk } from './lib-markerphotos.mjs';
import { as, refused } from './lib-db.mjs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const { db, q, one, fn, fails: fnFails, upload, key, idem, sha } = await setup();
const stage = (uid, marker, over = {}) => fn('mp_stage_photo', { p_uploader: uid, p_scope: 'shared', p_trip: T1, p_marker: marker, p_idem: idem(), p_key: key(), p_bytes: 100000, p_sha256: sha(), p_width: 1200, p_height: 800, p_caption: '', ...over });
const stageFails = (uid, marker, over = {}) => stage(uid, marker, over).then(() => null, (e) => String(e.message));
const active = async (marker) => (await q(`select count(*)::int c from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where l.marker_id = $1 and p.status = 'active'`, [marker]))[0].c;

// ---- who can call what
for (const f of ['mp_stage_photo', 'mp_commit_photo', 'mp_discard_photo', 'mp_remove_photo', 'mp_photo_access', 'mp_cleanup_due', 'mp_cleanup_done']) {
  ok((await q(`select has_function_privilege('authenticated', p.oid, 'execute') a, has_function_privilege('anon', p.oid, 'execute') n, has_function_privilege('service_role', p.oid, 'execute') s from pg_proc p where p.proname = $1`, [f])).every((r) => !r.a && !r.n && r.s), `${f}: service role only`);
}
ok(/permission denied/.test(await refused(db, null, `select public.list_marker_photos('shared', '${T1}', 'm1')`)) && /permission denied/.test(await refused(db, null, `select public.marker_photo_counts('shared', '${T1}')`)), 'a visitor cannot list photos or counts');
const bucket = await q("select to_regclass('storage.buckets') as r");
ok(bucket[0].r === null, 'the test database has no storage schema (the bucket insert is guarded; its text is checked below)');
import fs from 'node:fs';
const mig = fs.readFileSync(new URL('../supabase/migrations/20261202110000_marker_photo_pipeline.sql', import.meta.url), 'utf8').replace(/--.*$/gm, '');
ok(/'marker-photos', 'marker-photos', false, 300000, array\['image\/jpeg'\]/.test(mig) && !/create policy/i.test(mig) && !/storage\.objects/i.test(mig), 'the bucket is PRIVATE, 300000 bytes, JPEG only, and no storage policy is created');

// ---- upload authorization
ok(/not_found/.test(await stageFails(C, 'm1')) && /not_found/.test(await stageFails(D, 'm1')), 'a stranger and an invited-only person cannot upload (the same "not_found", nothing disclosed)');
ok(/not_found/.test(await stageFails(null, 'm1')) || /invalid_photo/.test(await stageFails(null, 'm1')), 'no user, no upload');
ok(/marker_not_found/.test(await stageFails(A, 'nope')) && /marker_not_found/.test(await stageFails(A, '')), 'a marker that is not in the trip document is refused');
ok(/invalid_photo/.test(await stageFails(A, 'm1', { p_bytes: 300001 })) && /invalid_photo/.test(await stageFails(A, 'm1', { p_width: 1601 })) && /invalid_photo/.test(await stageFails(A, 'm1', { p_key: 'staged/x.jpg' })) && /invalid_photo/.test(await stageFails(A, 'm1', { p_sha256: 'zz' })) && /invalid_photo/.test(await stageFails(A, 'm1', { p_caption: 'x'.repeat(121) })), 'over 300000 bytes, over 1600 px, a bad key, a bad hash and a long caption are refused server-side');
ok(/invalid_photo/.test(await stageFails(A, 'm1', { p_scope: 'private' })), 'only shared and home scopes can receive uploads');
ok((await q('select count(*)::int c from public.marker_photos'))[0].c === 0, 'refused uploads left no row');
const r1 = await upload(A, 'm1', { caption: '  Lake   view\t' });
ok(r1.status === 'active' && r1.scope === 'shared', 'the owner uploads a photo (stage then commit)');
ok((await q('select caption from public.marker_photos where id = $1', [r1.photoId]))[0].caption === 'Lake view', 'the caption is normalised');
const r2 = await upload(B, 'm1'); ok(r2.status === 'active', 'a joined member uploads too');
const feat = await one(A, 'public.marker_photos_feature()');
ok(feat.enabled, 'feature on');

// ---- feature gate
await q("update public.progression_settings set value = 0 where key = 'marker_photos_enabled'");
ok(/feature_disabled/.test(await stageFails(A, 'm1')) && /feature_disabled/.test((await fnFails('mp_commit_photo', { p_uploader: A, p_photo: r1.photoId }))) && (await fn('mp_photo_access', { p_photo: r1.photoId, p_viewer: A })) === null, 'with the switch off, stage, commit and access all refuse');
ok(/feature_disabled/.test(await as(db, A, `select public.list_marker_photos('shared', '${T1}', 'm1')`).then(() => '', (e) => e.message)), 'and so does the listing');
await q("update public.progression_settings set value = 1 where key = 'marker_photos_enabled'");

// ---- the five-photo limit and idempotency
const tokenX = idem();
const s1 = await stage(A, 'm2', { p_idem: tokenX, p_sha256: sha('b') });
const s1b = await stage(A, 'm2', { p_idem: tokenX, p_sha256: sha('b') });
ok(s1b.photo_id === s1.photo_id && s1b.resume === true && (await q('select count(*)::int c from public.marker_photos where location_id = (select id from public.marker_photo_locations where marker_id = $1)', ['m2']))[0].c === 1, 'a retry of the same staged upload (same token) returns the same row, never a second');
ok(/idempotency_conflict/.test(await stageFails(A, 'm2', { p_idem: tokenX, p_sha256: sha('c') })), 'the same token with a different photo is refused');
const c1 = await fn('mp_commit_photo', { p_uploader: A, p_photo: s1.photo_id });
const again = await stage(A, 'm2', { p_idem: tokenX, p_sha256: sha('b') });
ok(c1.status === 'active' && again.duplicate === true && again.photo_id === s1.photo_id && (await active('m2')) === 1, 'after commit, the same token answers "duplicate" and creates nothing');
ok((await fn('mp_commit_photo', { p_uploader: A, p_photo: s1.photo_id })).duplicate === true, 'committing twice is harmless');
ok(/not_found/.test((await fnFails('mp_commit_photo', { p_uploader: B, p_photo: s1.photo_id }))), 'only the uploader can commit a staged photo');
// fill m3 to five by alternating uploaders, with extras staged "concurrently"
const staged = [];
for (let i = 0; i < 3; i++) staged.push(await stage(i % 2 ? B : A, 'm3', { p_sha256: sha('d') }));
const a3 = await stage(B, 'm3'); const b3 = await stage(B, 'm3').catch(() => null);
ok((await q("select count(*)::int c from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where l.marker_id = 'm3' and p.status in ('staged','active')"))[0].c <= 5, 'staged plus active never exceeds five');
const m3 = await q("select p.id, p.uploader_user_id, p.status from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where l.marker_id = 'm3' and p.status = 'staged'");
for (const p of m3) await fn('mp_commit_photo', { p_uploader: p.uploader_user_id, p_photo: p.id });
const total3 = await active('m3');
ok(total3 === m3.length && total3 <= 5, `commit all staged: ${total3} active`);
// reach exactly 5 on m1: A+B uploaded 2; add 3 more (A, A, B)
await upload(A, 'm1'); await upload(A, 'm1'); await upload(B, 'm1');
ok((await active('m1')) === 5, 'five active photos on a marker');
ok(/photo_limit/.test(await stageFails(A, 'm1')) && /photo_limit/.test(await stageFails(B, 'm1')), 'a sixth photo is refused for everyone');
// a staged reservation holds its place: free one, stage, then a second stager is refused until commit or expiry
const toRemove = (await q("select p.id from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where l.marker_id = 'm1' and p.status='active' and p.uploader_user_id = $1 limit 1", [B]))[0].id;
ok((await fn('mp_remove_photo', { p_actor: B, p_photo: toRemove })).removed === true, 'a member removes their own photo');
const hold = await stage(A, 'm1'); ok(/photo_limit/.test(await stageFails(B, 'm1')), 'a staged upload reserves the freed place: the next one is refused');
await db.exec('alter table public.marker_photos disable trigger marker_photo_immutable'); // test only: age a row (created_at is immutable in service)
await q("update public.marker_photos set created_at = now() - interval '11 minutes' where id = $1", [hold.photo_id]);
await db.exec('alter table public.marker_photos enable trigger marker_photo_immutable');
const second = await stage(B, 'm1'); ok(second.status === 'staged', 'after the staging window (10 minutes) a stale reservation frees the place');
ok((await q('select status from public.marker_photos where id = $1', [hold.photo_id]))[0].status === 'removing' && /gone/.test(await fnFails('mp_commit_photo', { p_uploader: A, p_photo: hold.photo_id })), 'the stale staged photo is queued for deletion and cannot be committed later');
await fn('mp_commit_photo', { p_uploader: B, p_photo: second.photo_id });
ok((await active('m1')) === 5, 'back to exactly five');

// ---- Home gallery
const hs = (uid, marker, over = {}) => fn('mp_stage_photo', { p_uploader: uid, p_scope: 'home', p_trip: null, p_marker: marker, p_idem: idem(), p_key: key(), p_bytes: 50000, p_sha256: sha('e'), p_width: 800, p_height: 600, p_caption: '', ...over });
const hp = await hs(A, 'my-home'); await fn('mp_commit_photo', { p_uploader: A, p_photo: hp.photo_id });
ok((await fn('mp_photo_access', { p_photo: hp.photo_id, p_viewer: A })) !== null && (await fn('mp_photo_access', { p_photo: hp.photo_id, p_viewer: B })) === null && (await fn('mp_photo_access', { p_photo: hp.photo_id, p_viewer: null })) === null, 'a Home photo is served to its owner only');
ok(/not_found/.test(await fnFails('mp_remove_photo', { p_actor: B, p_photo: hp.photo_id })) && /not_found/.test(await fnFails('mp_remove_photo', { p_actor: C, p_photo: hp.photo_id })), 'nobody else can delete it');
for (let i = 0; i < 4; i++) { const x = await hs(A, 'my-home'); await fn('mp_commit_photo', { p_uploader: A, p_photo: x.photo_id }); }
ok(/photo_limit/.test(await hs(A, 'my-home').then(() => '', (e) => e.message)), 'a Home gallery holds at most five photos');
ok(/marker_not_eligible/.test(await hs(A, 'm1').then(() => '', (e) => e.message)), 'a shared marker cannot be used as a Home gallery');
const hl = await one(A, `public.list_marker_photos('home', null, 'my-home')`);
ok(hl.count === 5 && hl.can_add === false && hl.photos.every((p) => p.can_delete && !('storage_key' in p)), 'the Home list shows five photos, all deletable by the owner, no storage key');
ok((await one(B, `public.list_marker_photos('home', null, 'my-home')`)).count === 0, 'another person listing the same Home marker id sees only their own (empty) gallery');
ok((await one(A, `public.marker_photo_counts('home', null)`))['my-home'] === 5, 'Home counts');

// ---- reading and listing
const list = await one(A, `public.list_marker_photos('shared', '${T1}', 'm1')`);
ok(list.count === 5 && list.max === 5 && list.can_add === false && list.photos.length === 5, 'the shared list shows five and no Add');
ok(list.photos.every((p) => p.uploader_name === 'Alex' || p.uploader_name === 'Bea') && list.photos.every((p) => !JSON.stringify(p).includes('p/')), 'uploaders are named by display name; no storage key');
ok(list.photos.every((p) => p.can_delete === true), 'the trip owner can delete every photo');
const lb = await one(B, `public.list_marker_photos('shared', '${T1}', 'm1')`);
ok(lb.photos.every((p) => p.can_delete === p.mine) && lb.photos.some((p) => p.mine) && lb.photos.some((p) => !p.mine), 'a member can delete only their own');
for (const [uid, label] of [[C, 'a stranger'], [D, 'an invited person']]) ok(/not_found/.test(await as(db, uid, `select public.list_marker_photos('shared', '${T1}', 'm1')`).then(() => '', (e) => e.message)) && /not_found/.test(await as(db, uid, `select public.marker_photo_counts('shared', '${T1}')`).then(() => '', (e) => e.message)), `${label} cannot list or count`);
const counts = await one(B, `public.marker_photo_counts('shared', '${T1}')`);
ok(counts.m1 === 5 && counts.m2 === 1 && counts.m3 === total3 && !counts.nope, 'counts per marker for the list headers');
const pid = list.photos[0].id;
ok((await fn('mp_photo_access', { p_photo: pid, p_viewer: A })) !== null && (await fn('mp_photo_access', { p_photo: pid, p_viewer: B })) !== null, 'joined members can fetch');
ok((await fn('mp_photo_access', { p_photo: pid, p_viewer: C })) === null && (await fn('mp_photo_access', { p_photo: pid, p_viewer: D })) === null && (await fn('mp_photo_access', { p_photo: pid, p_viewer: null })) === null, 'strangers, invitees and visitors cannot');
await one(A, 'public.remove_member($1, $2)', [T1, (await as(db, A, 'select * from public.list_trip_members($1)', [T1])).find((m) => m.display_name === 'Bea').member_id]);
ok((await fn('mp_photo_access', { p_photo: pid, p_viewer: B })) === null, 'a removed member is refused at once (access follows CURRENT membership, no signed URL to expire)');
ok(/not_found/.test(await stageFails(B, 'm1')) && /not_found/.test(await fnFails('mp_remove_photo', { p_actor: B, p_photo: pid })), 'and cannot upload or delete any more');

// ---- deletion rules
const aPhoto = list.photos.find((p) => p.mine);
ok(/not_found/.test(await fnFails('mp_remove_photo', { p_actor: C, p_photo: aPhoto.id })), 'a stranger cannot delete');
ok(/not_found/.test(await fnFails('mp_remove_photo', { p_actor: D, p_photo: aPhoto.id })), 'nor an invited person (never joined)');
const bPhoto = (await q("select p.id from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where l.marker_id = 'm1' and p.uploader_user_id = $1 and p.status = 'active' limit 1", [B]))[0].id;
ok((await fn('mp_remove_photo', { p_actor: A, p_photo: bPhoto })).removed === true, 'the trip owner deletes another member\'s photo');
ok((await q("select count(*)::int c from public.marker_photo_audit where event = 'photo.removed_by_owner'"))[0].c === 1, 'the owner removal is audited');
ok(/not_found/.test(await fnFails('mp_remove_photo', { p_actor: A, p_photo: bPhoto })), 'deleting twice finds nothing');
ok((await fn('mp_photo_access', { p_photo: bPhoto, p_viewer: A })) === null, 'a removed photo is no longer served');
ok((await q('select count(*)::int c from public.marker_photos where status = $1 and removed_at is not null', ['removing']))[0].c >= 3, 'removed photos are kept as records, marked for object deletion');

// ---- cleanup queue
let jobs = await fn('mp_cleanup_due', { p_limit: 100 });
const pending = (await q("select count(*)::int c from public.marker_photo_cleanup_jobs where state = 'pending'"))[0].c;
ok(Array.isArray(jobs) && jobs.length === pending && jobs.every((j) => /^p\//.test(j.object_key)), `cleanup hands out every pending job (${jobs.length})`);
ok((await fn('mp_cleanup_due', { p_limit: 100 })).length === 0, 'handed-out jobs are leased: a second runner gets none');
await fn('mp_cleanup_done', { p_job: jobs[0].id });
ok((await q('select status from public.marker_photos where id = $1', [(await q('select photo_id from public.marker_photo_cleanup_jobs where id = $1', [jobs[0].id]))[0].photo_id]))[0].status === 'deleted', 'a finished job closes the photo record');
await q("update public.marker_photo_cleanup_jobs set next_attempt_at = now() - interval '1 minute' where state = 'pending'");
ok((await fn('mp_cleanup_due', { p_limit: 100 })).length === pending - 1, 'a job whose lease expired (runner crashed) comes back');
await q("update public.marker_photo_cleanup_jobs set attempts = 12, next_attempt_at = now() - interval '1 minute' where state = 'pending'");
await fn('mp_cleanup_due', { p_limit: 100 });
ok((await q("select count(*)::int c from public.marker_photo_cleanup_jobs where state = 'failed'"))[0].c === pending - 1, 'a job that keeps failing is parked as failed after 12 attempts');

// ---- orphan purge after 14 days, custodian-less private galleries
await q("update public.marker_photo_locations set state = 'orphaned', orphaned_at = now() - interval '10 days' where marker_id = 'm3'");
await fn('mp_cleanup_due', { p_limit: 100 });
ok((await q("select count(*)::int c from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where l.marker_id = 'm3' and p.status = 'active'"))[0].c === total3, 'an orphaned marker keeps its photos for 14 days (a restored marker gets them back)');
await q("update public.marker_photo_locations set orphaned_at = now() - interval '15 days' where marker_id = 'm3'");
await fn('mp_cleanup_due', { p_limit: 100 });
ok((await q("select count(*)::int c from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where l.marker_id = 'm3' and p.status = 'active'"))[0].c === 0, 'after 14 days the orphaned marker\'s photos are queued for deletion');
await q('update public.marker_photo_locations set owner_user_id = null where scope = $1', ['home']);
await fn('mp_cleanup_due', { p_limit: 100 });
ok((await q("select count(*)::int c from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where l.scope = 'home' and p.status = 'active'"))[0].c === 0, 'photos whose private custodian is gone are swept into the queue (orphan backstop)');

// ---- per-person staging limit (three uploads in flight)
const inflight = [];
for (let i = 0; i < 3; i++) inflight.push(await stage(A, 'm2', { p_sha256: sha('a') }));
ok(/too_many_staged/.test(await stageFails(A, 'm2')), 'a person can have three uploads in flight, not four');
for (const x of inflight) await fn('mp_discard_photo', { p_uploader: A, p_photo: x.photo_id });
ok((await q("select count(*)::int c from public.marker_photos where status = 'staged'"))[0].c === 0 && (await stageFails(A, 'm2')) === null, 'discarding failed uploads frees the places at once');
// ---- commit refuses once the marker or trip is gone
const late = await stage(A, 'm2', { p_sha256: sha('f') });
await q("update public.shared_trips set doc = jsonb_set(doc, '{items}', (select jsonb_agg(e) from jsonb_array_elements(doc->'items') e where e->>'id' <> 'm2')) where id = $1", [T1]);
ok(/gone/.test(await fnFails('mp_commit_photo', { p_uploader: A, p_photo: late.photo_id })), 'a staged photo cannot be committed after its marker left the document');
await q('delete from public.shared_trips where id = $1', [T1]);
ok(/gone/.test(await fnFails('mp_commit_photo', { p_uploader: A, p_photo: late.photo_id })), 'nor after the trip was deleted (upload racing a trip deletion)');
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
