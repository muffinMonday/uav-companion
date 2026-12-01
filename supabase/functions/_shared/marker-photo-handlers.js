// Marker Photo Journal: the Edge Function handlers (upload, view / delete, cleanup), free of Deno and Supabase so Node tests run them against the REAL database functions (PGlite)
// and an in-memory object store (tests/marker-photo-fn-unit.mjs). `deps` supplies everything that touches the outside world:
//   getUser(authorization) -> { id } | null      verifies a session
//   rpc(fn, args)          -> data (throws Error with the database's message) as the SERVICE ROLE
//   storage.put(key, bytes, mime, upsert) / get(key) -> { bytes } | null / remove([keys])    the PRIVATE bucket 'marker-photos' (no storage policy exists)
//   env.cleanupSecret      shared secret of the scheduled cleanup (absent = the secret path is off)
// Every decision (membership, custody, caps, XP) is made by the database functions for the user id this code verified; the browser never names a user, a storage key or a location.
// Answers never carry database or platform error text. The object key never leaves these handlers. Photos are served `no-cache` with an ETag, revalidated on each request, so
// a removal or a membership change takes effect on the next request; no signed URL is ever issued.
import { inspectJpeg } from './area-photo.js';
import { logEvent, classify } from './log.js';

export const MARKER_LIMITS = { maxBytes: 300000, minSide: 16, maxSide: 1600, maxCaption: 120 };
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, apikey, x-client-info, x-scope, x-trip, x-marker, x-idem, x-caption, x-cleanup-secret, if-none-match', 'access-control-expose-headers': 'etag', 'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS' };
const json = (status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bearer = (req) => { const a = req.headers.get('authorization') || ''; return /^Bearer\s+\S+/i.test(a) ? a : ''; };
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function who(req, deps) { const a = bearer(req); if (!a) return null; try { const u = await deps.getUser(a); return u?.id ? u : null; } catch { return null; } }

/** The database's error word -> an HTTP answer. Anything unknown is a 500 with no detail. */
const KNOWN = [
  ['feature_disabled', 503, 'Photos are not available yet.'],
  ['not_found', 404, 'That marker or photo is not available to you.'], ['marker_not_found', 404, 'That marker is not in the trip.'],
  ['marker_not_eligible', 400, 'Photos cannot be added to that marker.'], ['marker_in_other_trip', 409, 'That marker belongs to another shared trip.'],
  ['not_allowed', 403, 'You cannot do that.'],
  ['photo_limit', 409, 'This marker already has five photos. Delete one to add another.'],
  ['too_many_staged', 429, 'Other photos are still uploading. Wait a moment and try again.'], ['daily_limit', 429, 'You have uploaded the most photos allowed in one day. Try again tomorrow.'],
  ['invalid_photo', 400, 'The photo or caption is not valid.'], ['idempotency_conflict', 409, 'That upload token was used for a different photo.'], ['idempotency_used', 409, 'That upload was already removed. Choose the photo again.'],
  ['gone', 409, 'The marker or trip changed while the photo was uploading. Nothing was saved.'],
];
function fromDb(e, where, deps) {
  const m = String(e?.message ?? e);
  for (const [word, status, message] of KNOWN) if (m.includes(word)) return json(status, { error: message, code: word });
  logEvent('error', where, 'db_failed', { code: classify(e) }, deps.logOut);
  return json(500, { error: 'That did not work. Try again.', code: 'failed' });
}

/**
 * POST: the optimized JPEG as the body (Content-Type image/jpeg, <= 300000 bytes). Headers: X-Scope shared|home, X-Trip (shared), X-Marker (URL-encoded id), X-Idem (a fresh uuid per photo,
 * reused on a retry), X-Caption (URL-encoded, optional). -> 201 { photo_id, status, ... } (200 on an idempotent repeat).
 */
export async function handleUpload(req, deps) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'use POST' });
  const user = await who(req, deps);
  if (!user) return json(401, { error: 'not signed in' });
  const type = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (type !== 'image/jpeg') return json(415, { error: 'Photos must be JPEG after optimization.', code: 'type' });
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MARKER_LIMITS.maxBytes) return json(413, { error: 'The photo is larger than 300 KB after optimization.', code: 'size' });
  const scope = req.headers.get('x-scope') || '', trip = req.headers.get('x-trip') || '', idem = req.headers.get('x-idem') || '';
  let marker = '', caption = '';
  try { marker = decodeURIComponent(req.headers.get('x-marker') || ''); caption = decodeURIComponent(req.headers.get('x-caption') || ''); } catch { return json(400, { error: 'The request is not valid.', code: 'invalid' }); }
  if (!['shared', 'home'].includes(scope) || !UUID.test(idem) || (scope === 'shared' && !UUID.test(trip)) || !marker || marker.length > 64 || Array.from(caption).length > MARKER_LIMITS.maxCaption) return json(400, { error: 'The request is not valid.', code: 'invalid' });
  let bytes;
  try { bytes = new Uint8Array(await req.arrayBuffer()); } catch { return json(400, { error: 'The photo could not be read.', code: 'corrupt' }); }
  if (bytes.length > MARKER_LIMITS.maxBytes) return json(413, { error: 'The photo is larger than 300 KB after optimization.', code: 'size' });
  const seen = inspectJpeg(bytes, MARKER_LIMITS);
  if (!seen.ok) return json(seen.code === 'size' ? 413 : 400, { error: seen.message, code: seen.code });
  if (seen.data) bytes = seen.data; // metadata segments removed
  if (Math.max(seen.width, seen.height) > MARKER_LIMITS.maxSide) return json(400, { error: 'The photo is larger than 1600 px.', code: 'dimensions' });
  const sha = hex(await crypto.subtle.digest('SHA-256', bytes));
  const key = `p/${crypto.randomUUID()}.jpg`;
  let staged;
  try { staged = await deps.rpc('mp_stage_photo', { p_uploader: user.id, p_scope: scope, p_trip: scope === 'shared' ? trip : null, p_marker: marker, p_idem: idem, p_key: key, p_bytes: bytes.length, p_sha256: sha, p_width: seen.width, p_height: seen.height, p_caption: caption }); }
  catch (e) { return fromDb(e, 'marker-photo-upload', deps); }
  if (staged.duplicate) return json(200, { photo_id: staged.photo_id, status: 'active', duplicate: true });
  const objectKey = staged.resume ? staged.key : key;
  try { await deps.storage.put(objectKey, bytes, 'image/jpeg', !!staged.resume); }
  catch (e) {
    logEvent('error', 'marker-photo-upload', 'store_failed', { code: classify(e) }, deps.logOut);
    try { await deps.rpc('mp_discard_photo', { p_uploader: user.id, p_photo: staged.photo_id }); } catch { /* the stale-upload cleanup closes it */ }
    return json(502, { error: 'The photo could not be saved. Try again.', code: 'store_failed' });
  }
  let done;
  try { done = await deps.rpc('mp_commit_photo', { p_uploader: user.id, p_photo: staged.photo_id }); }
  catch (e) {
    try { await deps.rpc('mp_discard_photo', { p_uploader: user.id, p_photo: staged.photo_id }); } catch { /* cleaned later */ }
    try { await runCleanup(deps, { limit: 5 }); } catch { /* opportunistic */ }
    return fromDb(e, 'marker-photo-upload', deps);
  }
  try { await runCleanup(deps, { limit: 5 }); } catch { /* opportunistic: never blocks an upload */ }
  return json(done.duplicate ? 200 : 201, { ...done, width: seen.width, height: seen.height });
}

/** GET ?id=<photo id> -> the image, if the person may see it NOW. DELETE ?id= -> removes it (uploader, trip owner, or the custodian of a private gallery). */
export async function handleView(req, deps) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const id = new URL(req.url).searchParams.get('id') || '';
  const gone = () => json(404, { error: 'not found' });
  const user = await who(req, deps);
  if (req.method === 'DELETE') {
    if (!user) return json(401, { error: 'not signed in' });
    if (!UUID.test(id)) return gone();
    let r;
    try { r = await deps.rpc('mp_remove_photo', { p_actor: user.id, p_photo: id }); } catch (e) { return fromDb(e, 'marker-photo', deps); }
    try { await runCleanup(deps, { limit: 5 }); } catch { /* opportunistic */ }
    return json(200, r);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: 'use GET' });
  if (!UUID.test(id) || !user) return gone();
  let acc = null;
  try { acc = await deps.rpc('mp_photo_access', { p_photo: id, p_viewer: user.id }); } catch (e) { logEvent('error', 'marker-photo', 'access_failed', { code: classify(e) }, deps.logOut); return json(500, { error: 'try again' }); }
  if (!acc) return gone();
  const etag = `"${acc.sha256}"`;
  const headers = { ...CORS, 'content-type': 'image/jpeg', etag, 'cache-control': 'private, no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cross-origin-resource-policy': 'cross-origin', 'content-disposition': 'inline', 'referrer-policy': 'no-referrer' };
  if ((req.headers.get('if-none-match') || '').split(',').map((s) => s.trim()).includes(etag)) return new Response(null, { status: 304, headers });
  let obj = null;
  try { obj = await deps.storage.get(acc.storage_key); } catch { obj = null; }
  if (!obj) return gone();
  return new Response(req.method === 'HEAD' ? null : obj.bytes, { status: 200, headers: { ...headers, 'content-length': String(obj.bytes.length) } });
}

/** Deletes the objects of queued photos and closes their jobs. A failed delete keeps the job (it is leased and retried). -> { deleted, failed } */
export async function runCleanup(deps, { limit = 20 } = {}) {
  const jobs = await deps.rpc('mp_cleanup_due', { p_limit: limit });
  let deleted = 0, failed = 0;
  for (const j of Array.isArray(jobs) ? jobs : []) {
    try { await deps.storage.remove([j.object_key]); await deps.rpc('mp_cleanup_done', { p_job: j.id }); deleted++; }
    catch (e) { failed++; logEvent('error', 'marker-photo-cleanup', 'delete_failed', { code: classify(e) }, deps.logOut); }
  }
  return { deleted, failed };
}

function sameSecret(a, b) { if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }

/** POST with the header x-cleanup-secret (the scheduled run). Nothing else can start a cleanup; it takes no input and returns counts only. */
export async function handleCleanup(req, deps) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'use POST' });
  const secret = deps.env?.cleanupSecret;
  if (!(secret && sameSecret(req.headers.get('x-cleanup-secret') || '', secret))) return json(401, { error: 'not allowed' });
  try { return json(200, await runCleanup(deps, { limit: 100 })); } catch (e) { logEvent('error', 'marker-photo-cleanup', 'run_failed', { code: classify(e) }, deps.logOut); return json(500, { error: 'cleanup failed' }); }
}
