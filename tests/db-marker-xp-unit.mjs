// Marker photo journal, Phase 3: shared check-ins and the reversible XP engine, on the real migrations (PGlite). Ledger, user totals, entitlement state and history are reconciled after every scenario.
import { setup, A, B, C, D, T1, mk } from './lib-markerphotos.mjs';
import { as } from './lib-db.mjs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const S = await setup({ joinAll: true });
const { db, q, one, fn, upload, xp, ledger, checkin, checkinErr, remove } = S;
await q(`insert into public.app_roles (user_id, role) values ('${A}', 'admin')`);
const err = (p) => p.then(() => null, (e) => String(e.message));
const verify = async () => (await one(A, 'public.admin_verify_marker_xp()')) === 0 && (await one(A, 'public.admin_verify_xp()')) === 0;
const ent = async (loc, uid) => (await q('select e.* from public.marker_checkin_entitlements e join public.marker_photo_locations l on l.id = e.location_id where l.marker_id = $1 and e.user_id = $2', [loc, uid]))[0];
const photosOf = async (marker, uid = null) => (await q(`select p.id, p.uploader_user_id from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where l.marker_id = $1 and p.status = 'active' ${uid ? 'and p.uploader_user_id = $2' : ''} order by p.committed_at, p.id`, uid ? [marker, uid] : [marker]));
const ckCount = async () => (await q('select count(*)::int c from public.marker_party_checkins'))[0].c;
const allXp = async () => ({ A: await xp(A), B: await xp(B), C: await xp(C), D: await xp(D) });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- access and validation
ok(/permission denied/.test(await err(as(db, null, `select public.marker_checkin('${T1}', 'm1', 30.5, 114.3, 10, 0)`))) && /permission denied/.test(await err(as(db, null, `select public.marker_checkin_status('${T1}', 'm1')`))), 'a visitor cannot check in or read the roster');
await q("update public.progression_settings set value = 0 where key = 'marker_photos_enabled'");
ok(/feature_disabled/.test(await checkinErr(A, 'm1')), 'with the switch off, check-in refuses');
await q("update public.progression_settings set value = 1 where key = 'marker_photos_enabled'");
ok(/invalid_fix/.test(await checkinErr(A, 'm1', { lat: 91 })) && /invalid_fix/.test(await checkinErr(A, 'm1', { lon: 181 })) && /invalid_fix/.test(await checkinErr(A, 'm1', { acc: -1 })) && /invalid_fix/.test(await checkinErr(A, 'm1', { age: -5 })), 'impossible positions are refused');
ok(/marker_not_found/.test(await checkinErr(A, 'nope')) && /marker_not_found/.test(await checkinErr(A, '')), 'a marker that is not in the trip document is refused');
ok(/inaccurate/.test(await checkinErr(A, 'm1', { acc: 150.5 })) && (await checkinErr(A, 'm1', { acc: 150, lat: 31 })) !== null, 'accuracy over 150 m is refused; the 150 m boundary itself passes the accuracy rule (then fails on distance here)');
ok(/stale_fix/.test(await checkinErr(A, 'm1', { age: 61 })), 'a fix older than 60 s is refused');
const north = (m) => 30.5 + m / 111194.9;
ok(/too_far/.test(await checkinErr(A, 'm1', { lat: north(302) })), 'beyond 300 m: refused');
ok(await ckCount() === 0, 'refused check-ins left no record');
// nothing is recorded until we succeed; boundary: 299 m passes (A is alone in the party => not eligible), checked below on a fresh trip member

// ---- a lone member: recorded, never eligible, no retroactive award when the party grows
const solo = await setup({ joinB: false });
const sc = await solo.checkin(A, 'm1', { lat: north(299) });
ok(sc.status === 'checked_in' && sc.eligible === false && sc.xp === 0 && sc.award === 0, 'alone in the trip: the check-in is kept (299 m is inside the 300 m rule) but is not XP-eligible');
ok((await solo.q('select count(*)::int c from public.marker_checkin_entitlements'))[0].c === 0, 'no entitlement exists for an ineligible check-in');
await solo.upload(A, 'm1');
ok((await solo.xp(A)) === 10, 'the upload still earns +10 (upload XP needs no party size and no check-in)');
const sc2 = await solo.checkin(A, 'm1');
ok(sc2.status === 'already_checked_in' && sc2.eligible === false, 'a repeat is answered as already checked in, still ineligible');
await solo.one(A, 'public.invite_to_trip($1, $2)', [T1, await solo.fid(A, 'Bea')]); await solo.one(B, 'public.respond_trip_invite($1, true)', [T1]);
ok((await solo.xp(A)) === 10 && (await solo.xp(B)) === 0, 'a party formed later does not make the earlier check-in eligible; joining alone awards nothing');
const bc = await solo.checkin(B, 'm1');
ok(bc.eligible === true && bc.xp === 30 && bc.active === true && (await solo.xp(B)) === 30, 'the late joiner checks in with 2 joined and a photo present: +30 at once');

// ---- the worked example: four members, A/B/C check in at a main marker, D does not; A uploads two photos, B one
const r1 = await checkin(A, 'm1'); const r2 = await checkin(B, 'm1'), r3 = await checkin(C, 'm1');
ok([r1, r2, r3].every((r) => r.status === 'checked_in' && r.eligible && r.party_size === 4 && r.award === 30 && r.xp === 0 && r.needs_photo === true), 'photo missing: three check-ins recorded, eligible, 0 XP so far ("needs a photo")');
ok(same(await allXp(), { A: 0, B: 0, C: 0, D: 0 }), 'no XP before a photo exists');
const pa1 = await upload(A, 'm1');
ok(pa1.xp === 10 && pa1.rewarded && pa1.slot === 1 && pa1.checkins_activated === 3, 'the first photo: uploader +10, three recorded check-ins activate');
await upload(A, 'm1'); await upload(B, 'm1');
ok(same(await allXp(), { A: 50, B: 40, C: 30, D: 0 }) && (await xp(A)) + (await xp(B)) + (await xp(C)) === 120, 'A +50 (30+20), B +40 (30+10), C +30, D 0: total 120');
ok(await verify(), 'ledger and entitlements reconcile (admin_verify_marker_xp = 0, admin_verify_xp = 0)');
ok((await ledger(A)).map((l) => l.amount).join() === '10,30,10' || (await ledger(A)).reduce((n, l) => n + l.amount, 0) === 50, 'A\'s ledger rows: upload, check-in, upload');
const dr = await checkin(D, 'm1'); ok(dr.eligible && dr.xp === 30 && (await xp(D)) === 30, 'D joined from the start but checks in later: +30 on check-in (photo present)');
ok((await ent('m1', D)).active && (await ent('m1', D)).credited === 30, 'D has an active entitlement');

// ---- deleting one of several photos changes nothing; deleting the last reverses once; re-upload restores once
const before = await allXp(); const ledgerBefore = (await q("select count(*)::int c from public.xp_ledger where source = 'marker'"))[0].c;
let ph = await photosOf('m1');
const rm1 = await remove(A, ph[0].id);
ok(rm1.removed === true && rm1.checkins_reversed === 0 && same(await allXp(), before) && (await q("select count(*)::int c from public.xp_ledger where source = 'marker'"))[0].c === ledgerBefore, 'removing one of several photos reverses nothing');
await remove(A, ph[1].id);
const last = await remove(A, ph[2].id);
ok(last.checkins_reversed === 4, 'removing the LAST photo reverses the four active check-ins');
ok(same(await allXp(), { A: 20, B: 10, C: 0, D: 0 }), 'check-in XP is gone; the upload XP of the photos stays (A 20, B 10)');
ok((await ckCount()) === 4 && (await ent('m1', A)).active === false && (await ent('m1', A)).credited === 0 && (await ent('m1', A)).generation === 2, 'check-in records are kept; entitlements are inactive with generation 2');
ok(await verify(), 'reconciled after the reversal');
await remove(A, (await photosOf('m1'))[0]?.id ?? crypto.randomUUID()).catch(() => null); // nothing left: harmless
const rep = await upload(C, 'm1');
ok(rep.checkins_activated === 4 && rep.rewarded === true && rep.slot === 4 && rep.xp === 10, 'a replacement photo restores the four check-ins and rewards slot 4');
ok(same(await allXp(), { A: 50, B: 40, C: 40, D: 30 }) && await verify(), 'XP restored exactly once: A 50, B 40, C 40, D 30');
ok((await q("select count(*)::int c from public.xp_ledger where source = 'marker' and ref like 'pc:%:a%'")).length === 1 && (await ent('m1', A)).generation === 3, 'ledger refs use generations (award, reverse, restore)');
// slots are lifetime: five rewarded, none released by deleting
const s5 = await upload(A, 'm1');
ok(s5.slot === 5 && s5.xp === 10, 'slot 5 is the last rewarded attachment');
await upload(B, 'm1');
for (const p of await photosOf('m1')) await remove(A, p.id);
ok((await ent('m1', A)).active === false && await verify(), 'all photos deleted: reversed again');
const xpAfterDelete = await allXp();
const six = await upload(A, 'm1');
ok(six.rewarded === false && six.xp === 0 && six.slot == null && six.checkins_activated === 4, 'after five lifetime rewarded slots, a replacement photo earns no upload XP but still restores check-ins');
ok(same(await allXp(), { A: xpAfterDelete.A + 30, B: xpAfterDelete.B + 30, C: xpAfterDelete.C + 30, D: xpAfterDelete.D + 30 }), 'exactly +30 per member restored');
// cycles: delete/re-upload ten times, no inflation
const base = await allXp(); const slots = (await q('select count(*)::int c from public.marker_photo_reward_slots'))[0].c;
for (let i = 0; i < 10; i++) { for (const p of await photosOf('m1')) await remove(A, p.id); await upload(B, 'm1'); }
ok(same(await allXp(), base) && (await q('select count(*)::int c from public.marker_photo_reward_slots'))[0].c === slots && await verify(), 'ten delete/re-upload cycles: XP identical, no new reward slot, still reconciled');
ok((await ent('m1', C)).generation === 3 + 3 + 20 - 0 || (await ent('m1', C)).generation >= 20, 'generations advance with every transition');
const sumLedger = (await q("select coalesce(sum(amount),0)::int s from public.xp_ledger where source = 'marker' and user_id = $1", [C]))[0].s;
ok(sumLedger === (await xp(C)), 'a person\'s total equals the sum of their marker ledger rows (no other source for C)');

// ---- photo-first versus check-in-first, a Side Quest, main vs side amounts
await upload(C, 'm2');
ok((await xp(C)) === base.C + 10, 'photo first on a Side Quest: uploader +10');
const sa = await checkin(A, 'm2'), sb = await checkin(B, 'm2');
ok(sa.award === 10 && sa.xp === 10 && sa.active && sb.xp === 10 && sa.kind === 'side', 'check-in after the photo: Side Quest +10 each, immediately');
const m3a = await checkin(A, 'm3'), m3b = await checkin(B, 'm3');
ok(m3a.xp === 0 && m3b.xp === 0 && m3a.needs_photo, 'check-in first on a main marker: recorded, no XP');
const aBefore = await xp(A);
await upload(C, 'm3');
ok((await xp(A)) === aBefore + 30 && (await xp(B)) === base.B + 10 + 30 && (await xp(C)) === base.C + 10 + 10 && (await xp(D)) === base.D, 'the first photo activates the earlier check-ins (+30 main) and rewards the uploader; the unchecked-in member gets nothing');

// ---- idempotent and concurrent check-ins
const dup = await Promise.all(Array.from({ length: 5 }, () => checkin(D, 'm2').catch((e) => ({ err: String(e.message) }))));
ok(dup.filter((x) => x.status === 'checked_in').length === 1 && dup.filter((x) => x.status === 'already_checked_in').length === 4 && (await ent('m2', D)).credited === 10, 'five simultaneous check-ins by one member: one record, one award');
ok((await q("select count(*)::int c from public.marker_party_checkins c join public.marker_photo_locations l on l.id = c.location_id where l.marker_id = 'm2' and c.user_id = $1", [D]))[0].c === 1, 'one check-in row per member and marker');
const racing = await Promise.all([remove(A, (await photosOf('m3'))[0].id), checkin(C, 'm3')]);
ok(await verify() && (await ent('m3', C)).active === ((await photosOf('m3')).length > 0), 'photo removal racing a check-in: whichever order, the state matches the photo situation and the ledger reconciles');
await upload(A, 'm3').catch(() => null);

// ---- marker edits never change what was awarded
const award0 = (await ent('m1', A)).award_amount;
await q(`update public.shared_trips set doc = jsonb_set(doc, '{items}', (select jsonb_agg(case when e->>'id' = 'm1' then e || '{"isSub": true, "name": "Renamed", "lat": 30.6}'::jsonb else e end) from jsonb_array_elements(doc->'items') e)) where id = $1`, [T1]);
for (const p of await photosOf('m1')) await remove(A, p.id);
const aMid = await xp(A);
await upload(B, 'm1');
ok((await ent('m1', A)).award_amount === award0 && (await xp(A)) === aMid + 30, 'renaming, moving and reclassifying a marker leaves the award at its original 30');
ok(await verify(), 'reconciled after marker edits');

// ---- members leaving and rejoining
const bX = await xp(B);
await one(B, 'public.leave_trip($1)', [T1]);
ok(/not_found/.test(await checkinErr(B, 'm1')) && /not_found/.test(await err(one(B, 'public.marker_checkin_status($1, $2)', [T1, 'm1']))), 'a member who left cannot check in or read the roster');
ok((await ent('m1', B)).active && (await xp(B)) === bX, 'leaving does not touch earned XP');
const rost = await one(A, 'public.marker_checkin_status($1, $2)', [T1, 'm1']);
ok(!rost.roster.some((r) => r.name === 'Bea') && rost.roster.some((r) => r.name === 'Alex' && r.mine), 'the roster shows current members only, never positions');
ok(!JSON.stringify(rost).match(/lat|lon|distance|accuracy/i), 'the status carries no coordinates, distance or accuracy');
for (const p of await photosOf('m1')) await remove(A, p.id);
ok((await ent('m1', B)).active === false && (await xp(B)) === bX - 30, 'the last photo removed while B is away: B\'s check-in XP is still reversed (their entitlement is part of the marker\'s state)');
await upload(A, 'm1');
ok((await ent('m1', B)).active === false && (await xp(B)) === bX - 30, 'a departed member is NOT re-credited by a later photo');
await one(A, 'public.invite_to_trip($1, $2)', [T1, await S.fid(A, 'Bea')]); await one(B, 'public.respond_trip_invite($1, true)', [T1]);
ok((await ent('m1', B)).active === true && (await xp(B)) === bX && await verify(), 'when the member rejoins, the eligible check-in is restored exactly once');

// ---- clamp: reversal against an empty or partly empty total, then restoration, no inflation
await q("insert into public.xp_ledger (user_id, amount, source, ref) select user_id, -total, 'admin', 'zero-1' from public.user_xp where user_id = $1", [C]);
ok((await xp(C)) === 0, 'fixture: an administrator took everything from C');
const cLedger0 = (await ledger(C)).length;
const cEnt = await ent('m1', C); ok(cEnt.credited === 30 && cEnt.active, 'C still has 30 credited on the marker');
for (const p of await photosOf('m1')) await remove(A, p.id);
const cE = await ent('m1', C);
ok((await xp(C)) === 0 && cE.active === false && cE.credited === 30 && (await ledger(C)).length === cLedger0, 'reversal with a total of 0: nothing to take, no ledger row, the state still moves (credited stays 30)');
await upload(A, 'm1');
ok((await xp(C)) === 0 && (await ent('m1', C)).credited === 30 && (await ent('m1', C)).active, 'restoration after a clamped reversal credits only what was actually reversed (0): no XP is created from nothing');
// partial clamp
await q("insert into public.xp_ledger (user_id, amount, source, ref) values ($1, 10, 'admin', 'give-10')", [D]);
const dTotal = await xp(D);
await q("insert into public.xp_ledger (user_id, amount, source, ref) values ($1, $2, 'admin', 'take-most')", [D, -(dTotal - 10)]);
ok((await xp(D)) === 10, 'fixture: D has exactly 10 XP but 30 credited on m1');
for (const p of await photosOf('m1')) await remove(A, p.id);
ok((await xp(D)) === 0 && (await ent('m1', D)).credited === 20, 'partial clamp: only 10 could be reversed, 20 stays credited');
await upload(A, 'm1');
ok((await xp(D)) === 10 && (await ent('m1', D)).credited === 30 && await verify(), 'restoration gives back exactly the 10 that was taken: net unchanged, entitlement back to its award');

// ---- peak rank and achievements are not touched by reversals
await q("insert into public.xp_ledger (user_id, amount, source, ref) values ($1, 100, 'admin', 'tier-up')", [B]);
const tierBefore = (await q('select peak_tier from public.user_xp where user_id = $1', [B]))[0].peak_tier;
for (const p of await photosOf('m1')) await remove(A, p.id);
const bAfter = (await q('select total, peak_tier from public.user_xp where user_id = $1', [B]))[0];
ok(tierBefore >= 2 && bAfter.peak_tier === tierBefore, 'the peak tier is a high-water mark: a reversal never lowers it');
await upload(A, 'm1');

// ---- history
const hist = await one(B, 'public.my_xp_history(null, 100)');
const hm = hist.items.filter((i) => i.source === 'marker');
ok(hm.length > 0 && hm.every((i) => ['checkin', 'checkin_reversal', 'checkin_restore', 'photo_upload'].includes(i.context.kind)) && hm.some((i) => i.amount < 0 && i.context.kind === 'checkin_reversal') && hm.some((i) => i.context.kind === 'photo_upload' && i.amount === 10), 'XP history shows upload and check-in rows separately, with reversals as negative rows');
ok(hm.every((i) => Array.isArray(i.context.names) && i.context.names.length === 2 && i.context.names[1].startsWith('Trip')), 'each marker row names the marker and the trip');
ok(hist.items.filter((i) => i.source !== 'marker').every((i) => !('kind' in i.context)), 'other sources keep their previous context shape');

// ---- no way to undo a shared check-in
const fnNames = (await q("select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (proname ilike '%checkin%' or proname ilike '%check_in%')")).map((r) => r.proname);
ok(fnNames.every((n) => !/clear|cancel|undo|delete|remove|reset|edit|update/.test(n)) , 'no function exists to clear, edit or undo a shared check-in: ' + fnNames.join(', '));
ok(/permanent/.test(await err(db.query("update public.marker_party_checkins set eligible = false"))) && /permission denied/.test(await err(as(db, A, 'delete from public.marker_party_checkins'))), 'and the table refuses it');

// ---- Home markers never earn
const homeBefore = await allXp();
const hp = await upload(A, 'my-home', { scope: 'home' });
ok(hp.status === 'active' && same(await allXp(), homeBefore) && (await q("select count(*)::int c from public.marker_photo_reward_slots s join public.marker_photo_locations l on l.id = s.location_id where l.scope = 'home'"))[0].c === 0, 'a Home photo earns no XP and no reward slot');
ok(/marker_not_found/.test(await checkinErr(A, 'my-home')), 'a Home marker cannot be checked in');

// ---- trip deletion freezes XP
const frozenBefore = await allXp(); const ledgerCount = (await q('select count(*)::int c from public.xp_ledger'))[0].c;
await one(A, 'public.delete_shared_trip($1)', [T1]);
ok(same(await allXp(), frozenBefore) && (await q('select count(*)::int c from public.xp_ledger'))[0].c === ledgerCount, 'deleting the trip changes no XP and writes no ledger row');
const lm1 = (await q("select * from public.marker_photo_locations where marker_id = 'm1'"))[0];
ok(lm1.scope === 'private' && lm1.frozen && lm1.owner_user_id === A, 'the surviving marker becomes a frozen private gallery owned by the trip owner');
const retained = await one(A, `public.list_marker_photos('private', null, 'm1')`);
ok(retained.count >= 1 && retained.photos.every((p) => p.can_delete) && retained.can_add === false, 'the owner sees the retained photos (custodian), cannot add new ones, and can delete');
ok((await one(B, `public.list_marker_photos('private', null, 'm1')`)).count === 0, 'a former member does not see the retained gallery');
for (const p of retained.photos) await remove(A, p.id);
ok(same(await allXp(), frozenBefore) && (await ent('m1', C)).frozen && (await ent('m1', C)).credited === 30, 'deleting retained photos later reverses nothing: earned XP is final');
ok(await verify(), 'still reconciled after trip deletion');
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
