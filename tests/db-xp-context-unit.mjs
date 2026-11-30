// XP history context and the per-simulator Steam read (supabase/migrations/20261201120000_xp_history_context.sql): each history row names its source by resolving existing
// references (session title, own area revision, simulators recorded on the row); rows without attribution get no name; amounts and totals are untouched; the Steam hour awards are the
// same as before; my_steam_apps returns only the caller's own minutes. Tested on a real Postgres (PGlite).
import { makeDb, as, refused, A, B, C, D } from './lib-db.mjs';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);

const db = await makeDb();
const one = async (uid, sql, params = []) => (await as(db, uid, `select ${sql} as r`, params))[0].r;
const sql = async (q, params = []) => (await db.query(q, params)).rows;
const J = (o) => JSON.stringify(o);
async function svc(q, params = []) { await db.exec('set role service_role'); try { return (await db.query(q, params)).rows; } finally { await db.exec('reset role'); } }
const link = (u, id, totals) => svc('select public.steam_link($1, $2, $3::jsonb) as r', [u, id, J(totals)]).then((r) => r[0].r);
const apply = (u, totals) => svc('select public.apply_steam_playtime($1, $2::jsonb, $3) as r', [u, J(totals), 'ok']).then((r) => r[0].r);
for (const [u, n] of [[A, 'Alex'], [B, 'Bea'], [C, 'Cam'], [D, 'Dee']]) await one(u, 'public.ensure_profile($1)', [n]);
await db.exec(`update public.progression_settings set value = 1 where key = 'steam_enabled'`);
const LIFT = 410340, UNC = 1682970;
const hist = async (u) => (await one(u, 'public.my_xp_history(null, 100)')).items;

// ---------- simulator rows
await link(A, '76561198000000001', { [LIFT]: 0, [UNC]: 0 });
await apply(A, { [LIFT]: 90 });                     // hour 1 from Liftoff
await apply(A, { [LIFT]: 90, [UNC]: 60 });          // hour 2 from Uncrashed only
await apply(A, { [LIFT]: 150, [UNC]: 120 });        // hours 3 and 4 from both
let h = await hist(A);
const byRef = Object.fromEntries((await sql(`select id, ref, meta from public.xp_ledger where user_id = $1 and source = 'sim'`, [A])).map((r) => [r.ref, r]));
const nameOf = (ref) => h.find((x) => x.id === byRef[ref].id).context.names;
ok(h.length === 4 && h.every((x) => x.amount === 10 && x.source === 'sim'), 'four sim rows of 10 XP: awards are as before');
ok(J(nameOf('hour:1')) === J(['Liftoff®: FPV Drone Racing']), 'a simulator row names the simulator recorded on it');
ok(J(nameOf('hour:2')) === J(['Uncrashed : FPV Drone Simulator']), 'another sync, another simulator');
ok(nameOf('hour:3').length === 2 && nameOf('hour:4').length === 2, 'a sync with playtime in two simulators names both');
ok(Number((await sql('select total from public.user_xp where user_id = $1', [A]))[0].total) === 40, 'the XP total is unchanged by the context work');
ok(J(await one(A, 'public.my_xp_history(null, 2)').then((x) => x.items.length)) === '2', 'paging still works');
// a row from before this migration has no meta.apps: no name, nothing invented
await sql(`insert into public.xp_ledger (user_id, amount, source, ref) values ($1, 10, 'sim', 'hour:99')`, [A]);
h = await hist(A);
ok(J(h[0].context) === J({ names: [] }), 'a historical sim row without attribution has no names');
await sql(`insert into public.xp_ledger (user_id, amount, source, ref, meta) values ($1, 10, 'sim', 'hour:98', '{"apps":[999999, "x", null]}')`, [A]);
ok(J((await hist(A))[0].context) === J({ names: [] }), 'unknown or malformed app ids give no name');

// ---------- sessions
const sess = async (title, by, publication = 'published') => (await sql(`insert into public.flight_sessions (title, starts_at, ends_at, created_by, status, visibility, latitude, longitude, publication) values ($1, now() - interval '2 hours', now() - interval '1 hour', $2, 'closed', 'public', 30.5, 114.3, $3) returning id`, [title, by, publication]))[0].id;
const s1 = await sess('Sunday freestyle', B), s2 = await sess('Taken down', B, 'unpublished');
for (const [u, src, ref] of [[A, 'attendance', 's1'], [A, 'attendance', 's1:rev'], [A, 'attendance', 's2'], [B, 'hosting', 's1'], [B, 'hosting', 's2']]) {
  const id = ref.startsWith('s1') ? s1 : s2;
  await sql(`insert into public.xp_ledger (user_id, amount, source, ref) values ($1, $2, $3, $4)`, [u, ref.endsWith(':rev') ? -5 : 5, src, 'session:' + id + (ref.endsWith(':rev') ? ':rev' : '')]);
}
h = await hist(A);
const att = h.filter((x) => x.source === 'attendance');
ok(att.length === 3 && att.filter((x) => J(x.context.names) === J(['Sunday freestyle'])).length === 2, 'attendance rows (and the reversal) name the session');
ok(att.filter((x) => x.context.names.length === 0).length === 1, 'a session a moderator took down is not named to an attendee');
const hb = (await hist(B)).filter((x) => x.source === 'hosting');
ok(hb.length === 2 && hb.every((x) => x.context.names.length === 1), 'the host still sees the titles of their own sessions, even unpublished ones');
ok(!J(await hist(C)).includes('Sunday'), "nobody else's history is returned");

// ---------- community areas
const area = (await sql(`insert into public.community_areas (owner_id) values ($1) returning id`, [A]))[0].id;
const rev = (await sql(`insert into public.community_area_revisions (area_id, revision_no, contributor_id, name, geometry, area_m2, bbox_west, bbox_south, bbox_east, bbox_north, status) values ($1, 1, $2, 'Quarry field', '{"type":"Polygon","coordinates":[]}', 100, 1, 1, 2, 2, 'approved') returning id`, [area, A]))[0].id;
await sql(`insert into public.xp_ledger (user_id, amount, source, ref) values ($1, 50, 'community_area', $2)`, [A, 'area-revision:' + rev]);
await sql(`insert into public.xp_ledger (user_id, amount, source, ref) values ($1, 50, 'community_area', $2)`, [D, 'area-revision:' + rev]);
ok(J((await hist(A))[0].context) === J({ names: ['Quarry field'] }), 'a flying-area row names the contributor\'s own revision');
ok(J((await hist(D))[0].context) === J({ names: [] }), 'a row whose revision is not the caller\'s names nothing');
await sql(`insert into public.xp_ledger (user_id, amount, source, ref, reason) values ($1, 7, 'admin', 'adj-1', 'Thanks')`, [A]);
const adm = (await hist(A))[0];
ok(adm.source === 'admin' && adm.reason === 'Thanks' && adm.context.names.length === 0, 'an admin adjustment keeps its reason and has no names');

// ---------- access
ok(/permission denied/.test(await refused(db, null, 'select public.my_xp_history()')) && /permission denied/.test(await refused(db, null, 'select * from public.my_steam_apps()')), 'visitors read neither');
ok(/permission denied/.test(await refused(db, A, `select public.apply_steam_playtime('${A}', '{}')`)), 'apply_steam_playtime stays closed to users');

// ---------- per-simulator minutes
let apps = await as(db, A, 'select * from public.my_steam_apps()');
ok(apps.length === 6 && apps[0].minutes === 150 && Number(apps[0].app_id) === LIFT && apps[1].minutes === 120, 'my_steam_apps lists all approved simulators, most minutes first');
ok(apps.slice(2).every((a) => a.minutes === 0), 'simulators with no recorded playtime show 0');
apps = await as(db, B, 'select * from public.my_steam_apps()');
ok(apps.length === 6 && apps.every((a) => a.minutes === 0), "another person's minutes are not shown to B");
ok(!J(apps).includes('76561198'), 'and no Steam id appears');
await one(A, 'public.unlink_steam()');
ok((await as(db, A, 'select * from public.my_steam_apps()')).find((a) => Number(a.app_id) === LIFT).minutes === 150, 'unlinking keeps the stored totals (the app only shows them while linked)');
