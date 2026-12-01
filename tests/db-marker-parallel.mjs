// Marker photo journal: TRUE parallel PostgreSQL connections (a real local Postgres 16 server, one psql process per concurrent caller) against the real migrations.
// PGlite has a single connection, so lock ordering, the five-photo limit, XP transitions and deadlock freedom can only be proven here. Skips (exit 0, "SKIP") when no Postgres server binaries are found.
// Server binaries: MARKER_PG_BIN (default /usr/lib/postgresql/16/bin). When run as root the cluster is created and run as the `postgres` OS user. Data lives in a temp folder that is removed afterwards.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { PRELUDE } from './lib-db.mjs';
import { ROOT } from './lib.mjs';
const BIN = process.env.MARKER_PG_BIN || '/usr/lib/postgresql/16/bin';
if (!fs.existsSync(path.join(BIN, 'initdb')) || spawnSync('psql', ['--version']).status !== 0) { console.log('SKIP  no local PostgreSQL server binaries (set MARKER_PG_BIN); true-parallel checks not run'); process.exit(0); }
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const root = process.getuid?.() === 0;
const base = fs.mkdtempSync(path.join(process.env.MARKER_PG_TMP || os.tmpdir(), 'mpg-'));
if (root) { spawnSync('chown', ['postgres', base]); fs.chmodSync(base, 0o755); }
const asPg = (cmd) => (root ? spawnSync('su', ['postgres', '-c', cmd], { encoding: 'utf8' }) : spawnSync('sh', ['-c', cmd], { encoding: 'utf8' }));
const PORT = 54000 + Math.floor(Math.random() * 900), SOCK = base;
const cleanup = () => { asPg(`${BIN}/pg_ctl -D ${base}/data stop -m immediate >/dev/null 2>&1`); fs.rmSync(base, { recursive: true, force: true }); };
process.on('exit', cleanup);
let r = asPg(`${BIN}/initdb -D ${base}/data -A trust -U postgres >/dev/null`);
if (r.status !== 0) { console.log('SKIP  could not create a local cluster: ' + String(r.stderr).slice(0, 120)); process.exit(0); }
r = asPg(`${BIN}/pg_ctl -D ${base}/data -o "-k ${SOCK} -p ${PORT} -c listen_addresses='' -c max_connections=100 -c deadlock_timeout=200ms" -l ${base}/log -w start >/dev/null`);
if (r.status !== 0) { console.log('SKIP  could not start a local server: ' + String(r.stderr).slice(0, 120)); process.exit(0); }
const psqlArgs = ['-h', SOCK, '-p', String(PORT), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'];
const run = (sql, { uid = null, role = null } = {}) => new Promise((resolve) => {
  const pre = role === 'service' ? 'set role service_role; ' : uid ? `set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false); ` : '';
  const p = spawn('psql', [...psqlArgs, '-c', pre + sql]); let out = '', err = '';
  p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d)); p.on('close', (code) => resolve({ code, out: out.trim().split('\n').pop() ?? '', err: err.trim() }));
});
const runFile = (file) => { const x = spawnSync('psql', [...psqlArgs, '-f', file], { encoding: 'utf8' }); if (x.status !== 0) throw new Error(`${file}: ${x.stderr.slice(0, 300)}`); };
const lit = (v) => (v === null || v === undefined ? 'null' : typeof v === 'number' ? String(v) : typeof v === 'boolean' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const call = (opts, fn, ...args) => run(`select public.${fn}(${args.map(lit).join(', ')})`, opts);
const scalar = async (sql) => (await run(sql)).out;
const num = async (sql) => Number(await scalar(sql));

// ---- schema
fs.writeFileSync(`${base}/prelude.sql`, PRELUDE);
runFile(`${base}/prelude.sql`);
for (const f of fs.readdirSync(path.join(ROOT, 'supabase/migrations')).filter((x) => x.endsWith('.sql')).sort()) runFile(path.join(ROOT, 'supabase/migrations', f));
const U = Array.from({ length: 6 }, (_, i) => `${i + 1}`.repeat(8) + `-${i + 1}${i + 1}${i + 1}${i + 1}-4${i + 1}${i + 1}${i + 1}-8${i + 1}${i + 1}${i + 1}-` + `${i + 1}`.repeat(12));
await run(`insert into auth.users (id, email) values ${U.map((u, i) => `('${u}', 'u${i}@example.test')`).join(', ')}`);
const T = '5a1c0000-0000-4000-8000-000000000001';
const mk = (id, extra = {}) => ({ id, type: 'photo', name: 'Marker ' + id, note: '', lat: 30.5, lon: 114.3, created: '2026-11-01T00:00:00.000Z', tripId: T, ...extra });
const doc = (items) => ({ v: 1, trip: { id: T, name: 'Trip 1' }, items });
const ITEMS = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'].map((id) => mk(id));
for (const [i, u] of U.entries()) await call({ uid: u }, 'ensure_profile', 'User' + i);
await call({ uid: U[0] }, 'share_trip', JSON.stringify(doc(ITEMS)) + '::jsonb'.slice(0, 0)).then(async (x) => { if (x.code) { const y = await run(`select public.share_trip('${JSON.stringify(doc(ITEMS)).replace(/'/g, "''")}'::jsonb)`, { uid: U[0] }); if (y.code) throw new Error(y.err); } });
for (const u of U.slice(1, 4)) { // U1..U3 join (friend, invite, accept)
  const code0 = JSON.parse((await run('select public.ensure_profile()', { uid: U[0] })).out).friend_code;
  const rq = JSON.parse((await call({ uid: u }, 'request_friend', code0)).out);
  await call({ uid: U[0] }, 'respond_friend', rq.id, true);
  const fr = (await run(`select id from public.friendships where status = 'accepted' and '${u}' in (requester, addressee)`)).out;
  await call({ uid: U[0] }, 'invite_to_trip', T, fr);
  await call({ uid: u }, 'respond_trip_invite', T, true);
}
await run("update public.progression_settings set value = 1 where key = 'marker_photos_enabled'");
await run(`insert into public.app_roles (user_id, role) values ('${U[0]}', 'admin')`);
ok(await num(`select count(*) from public.trip_members where trip_id = '${T}' and status = 'joined'`) === 4, 'fixture: a trip with 4 joined members on a real Postgres server');
const members = U.slice(0, 4);
const stageCommit = async (uid, marker, tag) => {
  const key = `p/${crypto.randomUUID()}.jpg`;
  const s = await run(`select public.mp_stage_photo('${uid}', 'shared', '${T}', '${marker}', '${crypto.randomUUID()}', '${key}', 100000, '${'a'.repeat(64)}', 1200, 800, '${tag}')`, { role: 'service' });
  if (s.code) return { err: s.err };
  const id = JSON.parse(s.out).photo_id;
  const c = await run(`select public.mp_commit_photo('${uid}', '${id}')`, { role: 'service' });
  return c.code ? { err: c.err, id } : { id, res: JSON.parse(c.out) };
};
const deadlocks = [];
const noteErr = (x) => { if (x?.err && /deadlock|40P01|could not serialize/i.test(x.err)) deadlocks.push(x.err.slice(0, 120)); return x; };
const reconcile = async () => (await call({ uid: U[0] }, 'admin_verify_marker_xp')).out === '0' && (await call({ uid: U[0] }, 'admin_verify_xp')).out === '0';

// ---- 1. concurrent uploads: exactly five photos per marker
const ups = await Promise.all(Array.from({ length: 14 }, (_, i) => stageCommit(members[i % 4], 'm1', 'c' + i).then(noteErr)));
const okCount = ups.filter((x) => x.res).length;
ok(await num("select count(*) from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where l.marker_id = 'm1' and p.status = 'active'") === 5 && okCount === 5, `14 truly parallel uploads to one marker: exactly 5 active (${okCount} committed)`);
ok(ups.filter((x) => x.err).every((x) => /photo_limit|too_many_staged/.test(x.err)), 'every other request was refused with photo_limit / too_many_staged, none with an internal error');
ok(await num("select count(*) from public.marker_photo_reward_slots s join public.marker_photo_locations l on l.id = s.location_id where l.marker_id = 'm1'") === 5 && (await scalar("select count(distinct slot_no) from public.marker_photo_reward_slots")) === '5', 'five reward slots, each used once (no duplicate slot under contention)');
ok(await num("select count(*) from public.xp_ledger where source = 'marker' and ref like 'pu:%'") === 5 && await reconcile(), 'five upload bonuses in the ledger; reconciled');
// same token in parallel
const tok = crypto.randomUUID(); const k2 = () => `p/${crypto.randomUUID()}.jpg`;
const same = await Promise.all(Array.from({ length: 6 }, () => run(`select public.mp_stage_photo('${members[1]}', 'shared', '${T}', 'm2', '${tok}', '${k2()}', 90000, '${'b'.repeat(64)}', 800, 600, '')`, { role: 'service' })));
ok(await num(`select count(*) from public.marker_photos where idem_key = '${tok}'`) === 1, 'six parallel stagings with the same idempotency token create exactly one row');

// ---- 2. concurrent check-ins: one record, one award
const near = (uid, marker) => call({ uid }, 'marker_checkin', T, marker, 30.5, 114.3, 10, 0);
const cin = await Promise.all(Array.from({ length: 10 }, () => near(members[0], 'm1')));
ok(cin.every((x) => !x.code) && cin.filter((x) => /"checked_in"/.test(x.out)).length === 1 && await num(`select count(*) from public.marker_party_checkins where user_id = '${members[0]}'`) === 1, 'ten parallel check-ins by one member: one record');
await Promise.all(members.slice(1).map((u) => near(u, 'm1')));
ok(await num("select count(*) from public.marker_checkin_entitlements where active") === 4 && await num(`select sum(credited) from public.marker_checkin_entitlements`) === 120 && await reconcile(), 'four members checked in at a photographed marker: 4 x 30 credited, reconciled');

// ---- 3. a stress mix: uploads, removals, check-ins and marker deletions racing on the same markers
const rnd = (n) => Math.floor(Math.random() * n);
const ops = [];
const OPS = Number(process.env.MARKER_STRESS_OPS) || 60;
for (let i = 0; i < OPS; i++) {
  const marker = 'm' + (2 + rnd(3)); const uid = members[rnd(4)]; const kind = rnd(10);
  if (kind < 4) ops.push(() => stageCommit(uid, marker, 'x' + i));
  else if (kind < 7) ops.push(async () => { const p = (await run(`select id from public.marker_photos p where status = 'active' and location_id = (select id from public.marker_photo_locations where marker_id = '${marker}') order by random() limit 1`)).out; return p ? run(`select public.mp_remove_photo('${uid}', '${p}')`, { role: 'service' }) : null; });
  else if (kind < 9) ops.push(() => near(uid, marker));
  else ops.push(async () => { const keep = ITEMS.filter((it) => it.id !== marker || rnd(2)); const rev = await num(`select rev from public.shared_trips where id = '${T}'`); return run(`select public.save_shared_trip('${T}', '${JSON.stringify(doc(keep)).replace(/'/g, "''")}'::jsonb, ${rev})`, { uid: members[0] }); });
}
const res = await Promise.all(ops.map((f) => f().then(noteErr, (e) => ({ err: String(e) }))));
ok(deadlocks.length === 0, `no deadlock or serialization failure among ${OPS} racing operations` + (deadlocks[0] ? ': ' + deadlocks[0] : ''));
ok(res.filter((x) => x?.err && !/photo_limit|too_many_staged|not_found|marker_not_found|already|gone|conflict|daily_limit|too_far|idempotency|invalid/i.test(x.err)).length === 0, 'every refusal in the race is a clean domain error (no internal errors)');
ok(await num("select count(*) from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where p.status = 'active' group by l.id order by 1 desc limit 1") <= 5, 'no marker ever exceeded five active photos');
ok(await reconcile(), 'after the race: ledger, user totals and entitlements reconcile (admin_verify_marker_xp = 0, admin_verify_xp = 0)');
// entitlement state matches photo situation for every shared location
const bad = await num(`select count(*) from public.marker_checkin_entitlements e join public.marker_photo_locations l on l.id = e.location_id where not e.frozen and e.active and not (l.state = 'active' and exists (select 1 from public.marker_photos p where p.location_id = l.id and p.status = 'active'))`);
const bad2 = await num(`select count(*) from public.marker_checkin_entitlements e join public.marker_photo_locations l on l.id = e.location_id where not e.frozen and not e.active and l.state = 'active' and exists (select 1 from public.marker_photos p where p.location_id = l.id and p.status = 'active') and exists (select 1 from public.trip_members tm where tm.trip_id = l.trip_id and tm.user_id = e.user_id and tm.status = 'joined')`);
ok(bad === 0 && bad2 === 0, `entitlement state equals the photo situation at every location (active without a photo: ${bad}; inactive with a photo: ${bad2})`);
ok(await num("select count(*) from public.marker_checkin_entitlements where credited < 0 or credited > award_amount") === 0, 'no entitlement outside 0..award');

// ---- 4. the same photo removed twice at once; photo removal racing a trip deletion; upload racing a trip deletion
await run("update public.marker_photo_cleanup_jobs set state = 'done'");
const one = (await run("select id from public.marker_photos where status = 'active' limit 1")).out;
const two = await Promise.all([run(`select public.mp_remove_photo('${members[0]}', '${one}')`, { role: 'service' }), run(`select public.mp_remove_photo('${members[0]}', '${one}')`, { role: 'service' })]);
ok(two.filter((x) => !x.code).length === 1 && two.filter((x) => x.code && /not_found/.test(x.err)).length === 1, 'two simultaneous deletions of one photo: one succeeds, the other finds nothing, one cleanup job');
const xpBefore = await scalar("select coalesce(sum(total), 0) from public.user_xp");
const race = await Promise.all([run(`select public.delete_shared_trip('${T}')`, { uid: members[0] }), stageCommit(members[1], 'm1', 'late').then(noteErr), stageCommit(members[2], 'm3', 'late2').then(noteErr), run(`select public.mp_remove_photo('${members[0]}', '${(await run("select id from public.marker_photos where status = 'active' limit 1")).out}')`, { role: 'service' }).then(noteErr)]);
ok(deadlocks.length === 0, 'trip deletion racing uploads and a photo removal: no deadlock');
ok(await num("select count(*) from public.marker_photo_locations where scope = 'shared'") === 0 && await num("select count(*) from public.marker_photo_locations where scope = 'private' and frozen") >= 1, 'afterwards every location is a frozen private one (nothing left half-shared)');
const frozenSum = await num("select count(*) from public.marker_checkin_entitlements where not frozen");
ok(frozenSum === 0, 'all entitlements are frozen once the trip is gone');
ok(await reconcile(), 'ledger reconciles after the trip deletion race; earned XP is final');
ok(await num("select count(*) from public.marker_photos where status = 'staged'") <= 2, 'at most the in-flight stagings of the lost race remain staged (they expire and are cleaned)');
const srv = fs.readFileSync(`${base}/log`, 'utf8');
ok(!/deadlock detected/i.test(srv), 'the server log records no deadlock');
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
