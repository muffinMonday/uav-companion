// Marker photo journal: the client side of the database functions (migrations 20261202100000 and later) and the Edge Functions marker-photo-upload, marker-photo, marker-photo-cleanup.
// Nothing is cached on the device: the server is the only record, and it decides on every request (membership, custody). Failures throw { code, message } from the server's own words
// (never database text). The storage key never reaches the client; a photo is addressed by its id only, and fetched with the person's own session (an <img> cannot send a token).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === 'string' && UUID.test(v);

const MESSAGES = {
  feature_disabled: 'Photos are not available yet.', not_found: 'That marker or photo is not available to you.', marker_not_found: 'That marker is not in the trip.',
  marker_not_eligible: 'Photos cannot be added to that marker.', marker_in_other_trip: 'That marker belongs to another shared trip.', not_allowed: 'You cannot do that.',
  photo_limit: 'This marker already has five photos. Delete one to add another.', too_many_staged: 'Other photos are still uploading. Wait a moment and try again.',
  daily_limit: 'You have uploaded the most photos allowed in one day. Try again tomorrow.', gone: 'The marker or trip changed while the photo was uploading. Nothing was saved.',
  already_checked_in: 'You have already checked in here.', not_eligible: 'Check-in is not available for this marker.', too_far: 'You are too far from this marker to check in.',
  inaccurate: 'Your location is not accurate enough to check in.', stale_fix: 'Your location is out of date. Wait for a fresh position and try again.',
};
/** The known word inside a server answer -> { code, message }; anything else is a generic failure. */
export function explain(raw) {
  const text = String(raw?.message ?? raw ?? '');
  for (const [code, message] of Object.entries(MESSAGES)) if (text.includes(code)) return { code, message };
  return { code: 'failed', message: 'That did not work. Try again.' };
}

export function createMarkerPhotosApi(client) {
  const rpc = async (fn, args) => {
    const { data, error } = await client.rpc(fn, args);
    if (error) throw explain(error);
    return data;
  };
  const base = () => { const u = client?.functions?.url; return u ? String(u).replace(/\/+$/, '') : null; };
  const token = async () => { try { return (await client.auth.getSession())?.data?.session?.access_token || ''; } catch { return ''; } };
  async function call(path, init) {
    const b = base(); if (!b) throw { code: 'unavailable', message: 'Photos need an account.' };
    let r;
    try { r = await fetch(`${b}/${path}`, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${await token()}` }, cache: 'no-store' }); }
    catch { throw { code: 'network', message: 'Could not reach the server. Try again.' }; }
    return r;
  }
  const fail = async (r) => { let body = null; try { body = await r.json(); } catch { body = null; } return { code: body?.code ?? 'failed', message: typeof body?.error === 'string' ? body.error : 'That did not work. Try again.', status: r.status }; };
  return {
    /** { enabled, max_photos, max_bytes, ... }: whether the server feature is on, and its numbers. */
    feature: () => rpc('marker_photos_feature', {}),
    /** { scope, marker_id, max, count, can_add, photos: [{ id, uploader_name, mine, created_at, width, height, caption, can_delete }] } */
    list: (scope, trip, marker) => rpc('list_marker_photos', { p_scope: scope, p_trip: trip ?? null, p_marker: marker }),
    /** The caller's own check-in, the roster of current members (names and times only) and the rules: see marker_checkin_status. */
    checkinStatus: (trip, marker) => rpc('marker_checkin_status', { p_trip: trip, p_marker: marker }),
    /** Records a shared check-in. -> { status: 'checked_in' | 'already_checked_in', eligible, xp, active, needs_photo, ... } */
    checkin: (trip, marker, fix) => rpc('marker_checkin', { p_trip: trip, p_marker: marker, p_lat: fix.lat, p_lon: fix.lon, p_accuracy: fix.accuracy, p_fix_age_seconds: Math.max(0, Math.round((Date.now() - (fix.t ?? Date.now())) / 1000)) }),
    /** { markerId: { n, mine } } for the list headers. */
    checkinCounts: (trip) => rpc('marker_checkin_counts', { p_trip: trip }),
    /** { markerId: count } for the markers that have photos. */
    counts: (scope, trip) => rpc('marker_photo_counts', { p_scope: scope, p_trip: trip ?? null }),
    /** Uploads one optimized JPEG. `idem` is a fresh uuid per photo, reused when the same photo is retried. -> { photo_id, status, ... } */
    async upload({ scope, trip, marker, blob, caption = '', idem }) {
      if (!isUuid(idem)) throw { code: 'invalid', message: 'The upload could not start.' };
      const r = await call('marker-photo-upload', { method: 'POST', body: blob, headers: { 'Content-Type': 'image/jpeg', 'X-Scope': scope, 'X-Trip': trip || '', 'X-Marker': encodeURIComponent(marker), 'X-Idem': idem, 'X-Caption': encodeURIComponent(caption || '') } });
      if (!r.ok) throw await fail(r);
      return r.json();
    },
    /** The image bytes as a Blob for an object URL, or throws { code: 'not-found' | ... }. */
    async fetchPhoto(id) {
      if (!isUuid(id)) throw { code: 'not-found', message: 'The photo is not available.' };
      const r = await call(`marker-photo?id=${encodeURIComponent(id)}`, { method: 'GET' });
      if (!r.ok) throw { code: r.status === 404 ? 'not-found' : 'network', message: 'The photo is not available.' };
      return r.blob();
    },
    async remove(id) {
      if (!isUuid(id)) throw { code: 'not-found', message: 'The photo is not available.' };
      const r = await call(`marker-photo?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!r.ok) throw await fail(r);
      return r.json();
    },
  };
}
