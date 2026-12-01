// Shared setup of the marker photo tests: a database with the feature switched on, four users (A owner, B joined, C stranger, D invited only), one shared trip with
// markers m1 (main), m2 (Side Quest), m3 (main), and service-role / signed-in call helpers.
import { makeDb, as, A, B, C, D } from './lib-db.mjs';
export { A, B, C, D };
export const T1 = '5a1c0000-0000-4000-8000-000000000001';
export const mk = (id, extra = {}, trip = T1) => ({ id, type: 'photo', name: 'Marker ' + id, note: '', lat: 30.5, lon: 114.3, created: '2026-11-01T00:00:00.000Z', tripId: trip, ...extra });
export const docOf = (items, trip = T1) => ({ v: 1, trip: { id: trip, name: 'Trip ' + trip.slice(-1) }, items });

export async function setup({ enable = true, items = [mk('m1'), mk('m2', { isSub: true, parentId: 'm1' }), mk('m3')], joinB = true, joinAll = false } = {}) {
  const db = await makeDb();
  const q = async (sql, params = []) => (await db.query(sql, params)).rows;
  // PGlite has ONE connection: role switches of overlapping calls would clobber each other, so every role-switching call runs under a mutex (statements themselves stay atomic).
  let lock = Promise.resolve();
  const serial = (f) => { const r = lock.then(f, f); lock = r.catch(() => {}); return r; };
  const one = (uid, sql, params = []) => serial(async () => (await as(db, uid, `select ${sql} as r`, params))[0].r);
  const svc = (sql, params = []) => serial(async () => { await db.exec('set role service_role'); try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); } });
  const fn = async (name, args) => { const names = Object.keys(args); return (await svc(`select public.${name}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, names.map((n) => args[n])))[0].r; };
  const fails = async (name, args) => { try { await fn(name, args); return null; } catch (e) { return String(e.message || e); } };
  for (const [u, n] of [[A, 'Alex'], [B, 'Bea'], [C, 'Cam'], [D, 'Dee']]) await one(u, 'public.ensure_profile($1)', [n]);
  const codeOf = async (u) => (await one(u, 'public.ensure_profile()')).friend_code;
  for (const other of (joinAll ? [B, C, D] : [B, D])) { const r = await one(A, 'public.request_friend($1)', [await codeOf(other)]); await one(other, 'public.respond_friend($1, true)', [r.id]); }
  const fid = async (uid, name) => (await as(db, uid, 'select * from public.list_friends()')).find((f) => f.display_name === name).id;
  await one(A, 'public.share_trip($1::jsonb)', [JSON.stringify(docOf(items))]);
  if (joinB) { await one(A, 'public.invite_to_trip($1, $2)', [T1, await fid(A, 'Bea')]); await one(B, 'public.respond_trip_invite($1, true)', [T1]); }
  if (joinAll) for (const [u, n] of [[C, 'Cam'], [D, 'Dee']]) { await one(A, 'public.invite_to_trip($1, $2)', [T1, await fid(A, n)]); await one(u, 'public.respond_trip_invite($1, true)', [T1]); }
  else await one(A, 'public.invite_to_trip($1, $2)', [T1, await fid(A, 'Dee')]);
  if (enable) await q("update public.progression_settings set value = 1 where key = 'marker_photos_enabled'");
  let n = 0;
  const key = () => `p/${crypto.randomUUID()}.jpg`;
  const idem = () => crypto.randomUUID();
  const sha = (c = 'a') => c.repeat(64);
  /** stages and commits one photo as `uid` on a marker of the trip; returns the commit result (and `photoId`). */
  const upload = async (uid, marker, { scope = 'shared', bytes = 120000, w = 1600, h = 900, caption = '', token = idem() } = {}) => {
    const st = await fn('mp_stage_photo', { p_uploader: uid, p_scope: scope, p_trip: scope === 'shared' ? T1 : null, p_marker: marker, p_idem: token, p_key: key(), p_bytes: bytes, p_sha256: sha(String(++n % 10)), p_width: w, p_height: h, p_caption: caption });
    const done = await fn('mp_commit_photo', { p_uploader: uid, p_photo: st.photo_id });
    return { ...done, photoId: st.photo_id };
  };
  const xp = async (uid) => (await q('select coalesce((select total from public.user_xp where user_id = $1), 0)::int t', [uid]))[0].t;
  const ledger = async (uid) => (await q("select amount, ref, meta from public.xp_ledger where user_id = $1 and source = 'marker' order by id", [uid]));
  /** a check-in as `uid` at (or near) the marker; defaults: standing on it, accuracy 10 m, fresh fix. */
  const checkin = (uid, marker, o = {}) => one(uid, 'public.marker_checkin($1, $2, $3, $4, $5, $6)', [o.trip ?? T1, marker, o.lat ?? 30.5, o.lon ?? 114.3, o.acc ?? 10, o.age ?? 0]);
  const checkinErr = (uid, marker, o = {}) => checkin(uid, marker, o).then(() => null, (e) => String(e.message));
  /** removes a photo through the service function (what the Edge Function does for the verified user) */
  const remove = (actor, photo) => fn('mp_remove_photo', { p_actor: actor, p_photo: photo });
  const members = (uid) => as(db, uid, 'select * from public.list_trip_members($1)', [T1]);
  return { db, q, one, svc, fn, fails, fid, upload, key, idem, sha, members, xp, ledger, checkin, checkinErr, remove };
}
