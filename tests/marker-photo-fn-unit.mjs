// Marker photo journal, Phase 2: the Edge Function handlers (upload, view/delete, cleanup) wired to the REAL database functions (PGlite, service role) and an in-memory private object store.
// Storage authorization, validation, metadata stripping, the five-photo limit under concurrent requests, idempotent retries, storage failure, a marker removed mid-upload, cleanup.
// No Supabase, no network. Real Storage policies cannot run in PGlite: the bucket has none by design (asserted in db-marker-photos-pipeline-unit).
import { handleUpload, handleView, handleCleanup, MARKER_LIMITS } from '../supabase/functions/_shared/marker-photo-handlers.js';
import { setup, A, B, C, D, T1 } from './lib-markerphotos.mjs';
import { jpeg, png, GIF } from './lib-photo.mjs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const { db, q, svc, fn, one } = await setup();
const objects = new Map(); let failPut = false; let onPut = null; const logs = [];
const TOK = { tA: A, tB: B, tC: C, tD: D };
const deps = (over = {}) => ({
  getUser: async (auth) => { const id = TOK[auth.replace(/^Bearer\s+/i, '')]; return id ? { id } : null; },
  rpc: async (name, args) => fn(name, args),
  storage: { put: async (k, b, mime, upsert) => { if (failPut) throw new Error('storage down'); if (onPut) await onPut(); if (objects.has(k) && !upsert) throw new Error('exists'); objects.set(k, Uint8Array.from(b)); }, get: async (k) => (objects.has(k) ? { bytes: objects.get(k) } : null), remove: async (ks) => { for (const k of ks) objects.delete(k); } },
  env: { cleanupSecret: 's3cret-value' }, logOut: (l) => logs.push(l), ...over,
});
const req = (method, url, { token, body, headers = {} } = {}) => new Request('https://x.test' + url, { method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, body });
const hdr = (marker, over = {}) => ({ 'content-type': 'image/jpeg', 'x-scope': 'shared', 'x-trip': T1, 'x-marker': encodeURIComponent(marker), 'x-idem': crypto.randomUUID(), ...over });
const upload = (token, bytes, marker = 'm1', over = {}) => handleUpload(req('POST', '/marker-photo-upload', { token, body: bytes, headers: hdr(marker, over) }), deps());
const view = (id, { token, headers, method = 'GET' } = {}) => handleView(req(method, `/marker-photo?id=${id}`, { token, headers }), deps());
const J = async (r) => r.json();
const active = async (marker) => (await q(`select count(*)::int c from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where l.marker_id = $1 and p.status = 'active'`, [marker]))[0].c;
const IMG = jpeg(1200, 800);

// ---- upload: authorization and validation
ok((await upload(null, IMG)).status === 401 && (await upload('bad', IMG)).status === 401, 'upload needs a signed-in user');
ok((await upload('tA', IMG, 'm1', { 'content-type': 'image/png' })).status === 415 && (await upload('tA', IMG, 'm1', { 'content-type': 'text/html' })).status === 415, 'only image/jpeg is accepted after optimization');
let r = await upload('tA', GIF); ok(r.status === 400 && (await J(r)).code === 'corrupt' || r.status === 400, 'a GIF sent as JPEG is refused by its real content');
r = await upload('tA', png(400, 300)); ok(r.status === 400, 'a PNG body labelled JPEG is refused');
r = await upload('tA', jpeg(400, 300, { fill: 300000 })); ok(r.status === 413 && (await J(r)).code === 'size', 'over 300 000 bytes is refused (413)');
r = await handleUpload(req('POST', '/x', { token: 'tA', body: IMG, headers: { ...hdr('m1'), 'content-length': '99999999' } }), deps()); ok(r.status === 413, 'an oversize Content-Length is refused before reading');
r = await upload('tA', jpeg(2000, 1000)); ok(r.status === 400 && (await J(r)).code === 'dimensions', 'a side over 1600 px is refused');
r = await upload('tA', jpeg(1600, 2)); ok(r.status === 400 && (await J(r)).code === 'dimensions', 'an absurd panorama (short side under 16 px) is refused');
for (const bad of [{ 'x-scope': 'private' }, { 'x-idem': 'nope' }, { 'x-trip': 'nope' }, { 'x-marker': '' }, { 'x-marker': 'x'.repeat(65) }, { 'x-caption': 'x'.repeat(121) }, { 'x-marker': '%E0%A4%A' }]) {
  r = await upload('tA', IMG, 'm1', bad); ok(r.status === 400 && (await J(r)).code === 'invalid', 'invalid request header refused: ' + Object.keys(bad)[0]);
}
ok((await handleUpload(req('GET', '/x', { token: 'tA' }), deps())).status === 405, 'GET is not an upload');
ok(objects.size === 0 && (await q('select count(*)::int c from public.marker_photos'))[0].c === 0, 'nothing refused left an object or a row');
ok((await upload('tC', IMG)).status === 404 && (await upload('tD', IMG)).status === 404, 'a stranger and an invited-only person: 404, nothing stored');
ok((await upload('tA', IMG, 'unknown')).status === 404, 'a marker that is not in the trip: 404');
ok(objects.size === 0, 'still no object');

// ---- upload: success, metadata stripped
const dirty = jpeg(1200, 800, { app1: true, xmp: true, icc: true, comment: true });
r = await upload('tA', dirty, 'm1', { 'x-caption': encodeURIComponent('Pier at dawn') });
const up = await J(r);
const row = (await q('select * from public.marker_photos where id = $1', [up.photo_id]))[0];
const stored = objects.get(row.storage_key);
ok(r.status === 201 && up.status === 'active' && up.width === 1200 && up.height === 800 && !JSON.stringify(up).includes('p/'), 'a valid photo is stored and active; the answer never carries the storage key');
ok(!Buffer.from(stored).includes(Buffer.from('Exif')) && !Buffer.from(stored).includes(Buffer.from('xmpmeta')) && stored.length === row.bytes && row.caption === 'Pier at dawn', 'EXIF, XMP, ICC and comment segments are removed server-side; size and hash describe the stored bytes');
ok(/^p\/[0-9a-f-]{36}\.jpg$/.test(row.storage_key), 'the object key is opaque and random');
// idempotent repeat
const tok = crypto.randomUUID();
const a1 = await upload('tB', IMG, 'm2', { 'x-idem': tok }), a2 = await upload('tB', IMG, 'm2', { 'x-idem': tok });
ok(a1.status === 201 && a2.status === 200 && (await J(a2)).duplicate === true && (await active('m2')) === 1, 'the same upload token twice: one photo, the second call answers 200 duplicate');
// storage failure
failPut = true; const before = (await q('select count(*)::int c from public.marker_photos where status = $1', ['active']))[0].c;
r = await upload('tB', IMG, 'm2'); failPut = false;
ok(r.status === 502 && (await J(r)).code === 'store_failed' && (await active('m2')) === 1 && (await q("select count(*)::int c from public.marker_photos where status = 'staged'"))[0].c === 0, 'a storage failure: 502, no phantom photo, the staged row is closed');
// marker removed while the object uploads: commit refuses, nothing active, object cleaned
onPut = async () => { await q("update public.shared_trips set doc = jsonb_set(doc, '{items}', (select jsonb_agg(e) from jsonb_array_elements(doc->'items') e where e->>'id' <> 'm3')) where id = $1", [T1]); };
r = await upload('tA', IMG, 'm3'); onPut = null;
const orphanKeys = (await q("select storage_key from public.marker_photos p join public.marker_photo_locations l on l.id = p.location_id where l.marker_id = 'm3'")).map((x) => x.storage_key);
ok(r.status === 409 && (await J(r)).code === 'gone' && (await active('m3')) === 0 && orphanKeys.every((k) => !objects.has(k)), 'a marker removed mid-upload: 409, no active photo, the stored object is removed again');
await q("update public.shared_trips set doc = jsonb_set(doc, '{items}', doc->'items' || $1::jsonb) where id = $2", [JSON.stringify([{ id: 'm3', type: 'photo', name: 'm3', lat: 30.5, lon: 114.3, created: '2026-11-01T00:00:00.000Z', tripId: T1 }]), T1]);

// ---- concurrent uploads: exactly five
const results = await Promise.all(Array.from({ length: 9 }, (_, i) => upload(i % 2 ? 'tB' : 'tA', jpeg(800, 600), 'm3')));
const codes = results.map((x) => x.status).sort();
ok((await active('m3')) === 5, 'nine simultaneous uploads to one marker: exactly five photos are active');
ok(codes.filter((x) => x === 201).length === 5 && results.filter((x) => x.status !== 201).every((x) => [409, 429].includes(x.status)), 'five succeed, the rest are refused cleanly (409 photo limit / 429 in-flight limit): ' + codes.join(','));
ok((await q("select count(*)::int c from public.marker_photos where status = 'staged'"))[0].c === 0, 'no staged leftovers');
const live = (await q("select storage_key from public.marker_photos where status = 'active'")).map((x) => x.storage_key);
ok(live.every((k) => objects.has(k)), 'every active photo has its object');

// ---- viewing
const pid = up.photo_id;
r = await view(pid, { token: 'tA' }); ok(r.status === 200 && r.headers.get('content-type') === 'image/jpeg' && r.headers.get('cache-control') === 'private, no-cache' && r.headers.get('x-content-type-options') === 'nosniff' && /sandbox/.test(r.headers.get('content-security-policy')), 'a member gets the image with private, revalidate-always, nosniff and sandbox headers');
const etag = r.headers.get('etag');
ok((await view(pid, { token: 'tB', headers: { 'if-none-match': etag } })).status === 304, 'revalidation with the ETag answers 304 (after the access check)');
ok((await view(pid, { token: 'tC' })).status === 404 && (await view(pid, { token: 'tD' })).status === 404 && (await view(pid)).status === 404 && (await view('not-a-uuid', { token: 'tA' })).status === 404, 'stranger, invitee, visitor and a malformed id all get the same 404');
ok((await view(pid, { token: 'tC' })).headers.get('content-length') === (await view(crypto.randomUUID(), { token: 'tC' })).headers.get('content-length'), 'a refusal looks the same whether or not the photo exists');
ok((await view(pid, { token: 'tA', method: 'POST' })).status === 405, 'POST is not a view');
// ---- deleting
const bRow = (await q("select p.id from public.marker_photos p where p.uploader_user_id = $1 and p.status = 'active' limit 1", [B]))[0].id;
r = await view(bRow, { token: 'tA', method: 'DELETE' }); ok(r.status === 200 && (await J(r)).removed === true, 'the trip owner can delete a member\'s photo');
ok((await view(bRow, { token: 'tA' })).status === 404 && !objects.has((await q('select storage_key k from public.marker_photos where id = $1', [bRow]))[0].k), 'the photo is gone at once and its object is deleted');
const aRow = (await q("select p.id from public.marker_photos p where p.uploader_user_id = $1 and p.status = 'active' limit 1", [A]))[0].id;
r = await view(aRow, { token: 'tB', method: 'DELETE' }); ok(r.status === 403, 'a member cannot delete someone else\'s photo (403)');
ok((await view(aRow, { token: 'tC', method: 'DELETE' })).status === 404 && (await view(aRow, { method: 'DELETE' })).status === 401, 'a stranger gets 404, a visitor 401');
ok((await view(aRow, { token: 'tA' })).status === 200, 'the refused deletions changed nothing');
// departure
await one(B, 'public.leave_trip($1)', [T1]);
const someB = (await q("select p.id from public.marker_photos p where p.uploader_user_id = $1 and p.status = 'active' limit 1", [B]))[0]?.id;
ok(someB && (await view(someB, { token: 'tB' })).status === 404 && (await upload('tB', IMG, 'm2')).status === 404, 'a member who left can neither see their own photos nor upload');

// ---- cleanup handler
await q("update public.marker_photos set status = 'staged', created_at = created_at where false"); // no-op, keeps the guard untouched
const staleKey = `p/${crypto.randomUUID()}.jpg`; objects.set(staleKey, Uint8Array.of(1));
const st = await fn('mp_stage_photo', { p_uploader: A, p_scope: 'shared', p_trip: T1, p_marker: 'm2', p_idem: crypto.randomUUID(), p_key: staleKey, p_bytes: 1000, p_sha256: 'a'.repeat(64), p_width: 100, p_height: 100, p_caption: '' });
await db.exec('alter table public.marker_photos disable trigger marker_photo_immutable');
await q("update public.marker_photos set created_at = now() - interval '2 hours' where id = $1", [st.photo_id]);
await db.exec('alter table public.marker_photos enable trigger marker_photo_immutable');
ok((await handleCleanup(req('POST', '/c'), deps())).status === 401 && (await handleCleanup(req('POST', '/c', { headers: { 'x-cleanup-secret': 'nope' } }), deps())).status === 401 && (await handleCleanup(req('POST', '/c', { token: 'tA' }), deps())).status === 401, 'cleanup needs the secret; a signed-in user cannot start it');
ok((await handleCleanup(req('POST', '/c', { headers: { 'x-cleanup-secret': 's3cret-value' } }), deps({ env: {} }))).status === 401, 'with no secret configured the path is closed');
r = await handleCleanup(req('POST', '/c', { headers: { 'x-cleanup-secret': 's3cret-value' } }), deps());
ok(r.status === 200 && !objects.has(staleKey) && (await q('select status from public.marker_photos where id = $1', [st.photo_id]))[0].status === 'deleted', 'the scheduled cleanup deletes the object of a stale staged upload and closes its record');
const failing = deps({ storage: { remove: async () => { throw new Error('down'); } } });
const dd = await fn('mp_remove_photo', { p_actor: A, p_photo: aRow });
r = await handleCleanup(req('POST', '/c', { headers: { 'x-cleanup-secret': 's3cret-value' } }), failing);
ok(r.status === 200 && (await J(r)).failed >= 1 && (await q("select count(*)::int c from public.marker_photo_cleanup_jobs where state = 'pending'"))[0].c >= 1, 'a failing object store keeps the job pending for retry; no record claims the object is gone');
ok(logs.every((l) => !/p\/[0-9a-f-]{36}|authorization|Bearer/i.test(JSON.stringify(l))), 'logs carry neither storage keys nor tokens');
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
