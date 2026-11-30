// My sessions, a page at a time (supabase/migrations/20261201100000_sessions_my_page.sql): categories, keyset paging, totals, and the same access as list_sessions. Real Postgres (PGlite), no browser.
import { makeDb, as, refused, A, B, C, D } from './lib-db.mjs';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);

const db = await makeDb();
const one = async (uid, sql, params = []) => (await as(db, uid, `select ${sql} as r`, params))[0].r;
const rows = (uid, sql, params = []) => as(db, uid, sql, params);
const hr = (h) => new Date(Date.now() + h * 3600_000).toISOString();
for (const [u, n] of [[A, 'Alex'], [B, 'Bea'], [C, 'Cam'], [D, 'Dee']]) await one(u, 'public.ensure_profile($1)', [n]);
const page = (u, cat, lim = 15, after = null) => rows(u, 'select * from public.list_my_sessions_page($1, $2, $3, $4)', [cat, lim, after?.starts_at ?? null, after?.id ?? null]);
const add = async (host, title, startH, endH, status = 'scheduled', vis = 'private') => (await db.query(
  `insert into public.flight_sessions (title, starts_at, ends_at, status, created_by, latitude, longitude, timezone, visibility) values ($1, $2, $3, $4, $5, 30.5, 114.3, 'UTC', $6) returning id`,
  [title, hr(startH), hr(endH), status, host, vis])).rows[0].id;

// C hosts: 35 upcoming, 2 awaiting, 3 closed, 2 cancelled, 1 closed older than 90 days. B hosts one public upcoming that C joins and one C never touches.
for (let i = 0; i < 35; i++) await add(C, 'Up ' + i, 10 + i, 11 + i);
for (let i = 0; i < 2; i++) await add(C, 'Wait ' + i, -5 - i, -4 - i);
for (let i = 0; i < 3; i++) await add(C, 'Done ' + i, -30 - i, -29 - i, 'closed');
for (let i = 0; i < 2; i++) await add(C, 'Gone ' + i, 50 + i, 51 + i, 'cancelled');
await add(C, 'Old', -24 * 120, -24 * 120 + 1, 'closed');
const bPub = await add(B, 'B public', 3, 4, 'scheduled', 'public'), bOther = await add(B, 'B other', 4, 5, 'scheduled', 'public');
await db.query(`insert into public.session_rsvps (session_id, user_id) values ($1, $2)`, [bPub, C]);
const stranger = await add(D, 'D private', 6, 7);

ok(/permission denied/.test(await refused(db, null, `select * from public.list_my_sessions_page('upcoming')`)), 'a guest cannot call it');
ok(/invalid category/.test(await refused(db, C, `select * from public.list_my_sessions_page('everything')`)) && /invalid category/.test(await refused(db, C, `select * from public.list_my_sessions_page(null)`)), 'an unknown category is refused');

// ---------- paging: upcoming (soonest first), 36 rows (35 hosted + 1 joined), 15 per page
let p1 = await page(C, 'upcoming'), p2 = await page(C, 'upcoming', 15, p1[14]), p3 = await page(C, 'upcoming', 15, p2[14]), p4 = await page(C, 'upcoming', 15, p3.at(-1));
ok(p1.length === 15 && p2.length === 15 && p3.length === 6 && p4.length === 0, 'pages of 15, 15, 6, then nothing');
ok(p1.every((r) => r.category_total === '36' || Number(r.category_total) === 36), 'every row carries the category total (36)');
const all = [...p1, ...p2, ...p3];
ok(new Set(all.map((r) => r.id)).size === 36 && all[0].id === bPub, 'no duplicate, none missing; the joined session is first (soonest)');
ok(all.every((r, i) => i === 0 || Date.parse(all[i - 1].starts_at) <= Date.parse(r.starts_at)), 'upcoming is soonest first');
ok(!all.some((r) => r.id === bOther || r.id === stranger), 'sessions of others that C neither hosts, joined nor attended are not in it');
ok((await page(C, 'upcoming', 1000)).length === 36 && (await page(C, 'upcoming', 0)).length === 1, 'the limit is clamped to 1..50');

// a row arriving while paging: nothing shifts forward
const newSoon = await add(C, 'Arrives', 1, 2);
const p2b = await page(C, 'upcoming', 15, p1[14]);
ok(JSON.stringify(p2b.map((r) => r.id)) === JSON.stringify(p2.map((r) => r.id)), 'a new session before the cursor does not change the next page (no duplicate, no skip)');
ok(Number((await page(C, 'upcoming', 1))[0].category_total) === 37, 'the total follows the new row');
await db.query('delete from public.flight_sessions where id = $1', [newSoon]);

// ---------- the other categories (newest first)
const aw = await page(C, 'awaiting'), cl = await page(C, 'closed'), ca = await page(C, 'cancelled');
ok(aw.length === 2 && aw[0].title === 'Wait 0' && aw.every((r) => r.status === 'scheduled' && Date.parse(r.ends_at) <= Date.now() && Number(r.category_total) === 2), 'awaiting closure: scheduled, ended, newest first');
ok(cl.length === 3 && cl[0].title === 'Done 0' && cl.every((r) => r.status === 'closed') && Number(cl[0].category_total) === 3, 'closed: three; the one older than 90 days is outside the window');
ok(ca.length === 2 && ca.every((r) => r.status === 'cancelled') && Number(ca[0].category_total) === 2, 'cancelled: two');
ok(!(await page(C, 'upcoming', 50)).some((r) => r.status !== 'scheduled' || Date.parse(r.ends_at) <= Date.now()), 'upcoming holds only scheduled sessions that have not ended');
const cl2 = await page(C, 'closed', 2), cl3 = await page(C, 'closed', 2, cl2[1]);
ok(cl2.length === 2 && cl3.length === 1 && cl3[0].title === 'Done 2', 'descending keyset paging works');

// ---------- classification changes nothing in the data
const before = (await db.query(`select status, closed_at from public.flight_sessions where id = $1`, [aw[0].id])).rows[0];
ok(before.status === 'scheduled' && before.closed_at === null, 'awaiting closure is only a read: the session is still scheduled and open');

// ---------- same access as list_sessions
const mineAll = (await rows(C, 'select * from public.list_sessions()')).filter((r) => r.is_host || r.i_rsvped || r.my_attended).map((r) => r.id).sort();
const paged = [...(await page(C, 'upcoming', 50)), ...aw, ...cl, ...ca].map((r) => r.id).sort();
ok(JSON.stringify(mineAll) === JSON.stringify(paged), 'the four categories together are exactly the caller\'s own sessions from list_sessions (host, RSVP, attendance)');
ok((await page(D, 'upcoming')).map((r) => r.id).join() === stranger, 'another user sees only their own');
const sample = (await page(C, 'upcoming', 1))[0], full = (await rows(C, 'select * from public.list_sessions()')).find((r) => r.id === sample.id);
ok(Object.keys(full).every((k) => JSON.stringify(full[k]) === JSON.stringify(sample[k])), 'a row carries the same fields and values as list_sessions');
// attendance without an RSVP (revoked does not count)
await db.query(`insert into public.session_attendance (session_id, user_id, source) values ($1, $2, 'rsvp')`, [bOther, A]).catch(async () => { await db.query(`insert into public.session_attendance (session_id, user_id) values ($1, $2)`, [bOther, A]); });
ok((await page(A, 'upcoming')).some((r) => r.id === bOther && r.my_attended), 'a session someone attended counts as theirs');
