// Marker photo journal UI (only in a build with VITE_MARKER_PHOTOS=1, see gate.js). One collapsed-by-default "Photos (n/5)" disclosure per marker, for
//   * a marker of a SHARED trip (every joined member adds and sees photos, sees who checked in; the uploader and the trip owner delete), and
//   * a Home marker (owner-only gallery; never shared, never earns XP).
// Nothing is fetched until a person opens the disclosure (no automatic image loads); photo bytes come through the marker-photo function with the person's own session and are
// shown from short-lived object URLs. All text is set with textContent. The server decides everything (membership, limits, XP); this file only presents it.
import './markerphotos.css';
import { createMarkerPhotosApi, isUuid, explain } from './api.js';
import { prepareMarkerPhoto, MARKER_PHOTO } from './image.js';
import { createPhotoUrls } from './photo-urls.js';
import { createThumb } from './thumb.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const msg = (e) => (e?.code && e?.message ? e.message : explain(e).message); // api.js already turned database words into plain text
const dateLabel = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString([], { day: 'numeric', month: 'short' }); };
const timeLabel = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`; };

export const RULES_TEXT = [
  'Shared trip photos: every joined party member can add up to five photos per marker and see them. You can delete your own; the trip owner can delete any.',
  'Check-in XP needs a photo on the marker and at least two joined party members when you check in: +30 for a main stop, +10 for a Side Quest. Each member checks in once, and a check-in is permanent.',
  'Each of the first five photos ever added to a marker earns its uploader +10 XP. Deleting the last photo takes the check-in XP back until another photo is added; the upload XP stays.',
];

/** Which gallery a marker belongs to: { scope: 'shared', trip } | { scope: 'home' } | null (not offered). */
export function scopeOf(item, store) {
  if (!item) return null;
  if (item.type === 'residence') return { scope: 'home' };
  const t = item.tripId ? store.getTrip(item.tripId) : null;
  return t?.shared ? { scope: 'shared', trip: t.id } : null;
}

export function createMarkerPhotos({ getClient, store, toast = () => {}, confirmLast = null }) {
  let api = null, apiFor = null, feature = null, featureAt = 0;
  const A = () => { const c = getClient?.(); if (!c) return null; if (c !== apiFor) { apiFor = c; api = createMarkerPhotosApi(c); feature = null; } return api; };
  // Photo bytes as object URLs: one request per photo at a time, a small LRU of ready URLs (photo-urls.js).
  const photoUrls = createPhotoUrls({ fetchPhoto: (id) => A().fetchPhoto(id) });
  const imageUrl = (id) => photoUrls.get(id);
  const forget = (id) => photoUrls.forget(id);

  // The server's answer about the feature: 'on', 'off' (the server switch is 0: a real answer) or 'error' (the check itself failed: network or RPC).
  // Only a real answer is remembered (for a minute); a failed check is never cached, so the next open or Retry asks again.
  async function availability(force = false) {
    const a = A(); if (!a) return 'off';
    if (!force && feature !== null && Date.now() - featureAt <= 60000) return feature ? 'on' : 'off';
    try { const on = (await a.feature()).enabled === true; feature = on; featureAt = Date.now(); return on ? 'on' : 'off'; }
    catch { feature = null; return 'error'; }
  }
  async function enabled() { return (await availability()) === 'on'; }

  // ---- the shared check-in hook for checkin-ui.js: which shared markers this person already checked in at (from the server), and recording a new one
  const done = new Set(), listeners = new Set(), countsAt = new Map();
  const changed = () => { for (const f of listeners) { try { f(); } catch { /* a listener failed: ignore */ } } };
  async function loadCounts(trip) {
    if (Date.now() - (countsAt.get(trip) ?? 0) < 60000) return;
    countsAt.set(trip, Date.now());
    try { const c = await A().checkinCounts(trip); let any = false; for (const [id, v] of Object.entries(c || {})) if (v?.mine && !done.has(id)) { done.add(id); any = true; } if (any) changed(); } catch { countsAt.delete(trip); }
  }
  const hook = {
    handles: (item) => { const sc = scopeOf(item, store); if (sc?.scope !== 'shared' || feature !== true) return false; loadCounts(sc.trip); return true; },
    done: (id) => done.has(id),
    async record(item, fix) {
      const sc = scopeOf(item, store); if (!sc || sc.scope !== 'shared' || !A()) return { ok: false, message: 'Shared check-ins need a connection.' };
      try {
        const r = await A().checkin(sc.trip, item.id, fix);
        done.add(item.id); changed();
        toast(r.status === 'already_checked_in' ? 'You had already checked in here.' : !r.eligible ? 'Checked in. Fewer than two party members had joined, so this check-in earns no XP.' : r.active ? `Checked in · +${r.xp} XP` : `Checked in · +${r.award} XP once this marker has a photo`, 6000);
        if (r.xp > 0) document.dispatchEvent(new CustomEvent('markerphotos:xp'));
        return { ok: true, at: r.checked_in_at };
      } catch (e) { return { ok: false, message: msg(e) }; }
    },
  };
  enabled().then((on) => { if (on) changed(); });

  /** The gallery for one marker, or null when it has none to offer. Everything inside loads lazily. */
  function section(item, { onChange = () => {} } = {}) {
    const sc = scopeOf(item, store);
    if (!sc || !A()) return null;
    const box = el('details', 'mp'); box.dataset.scope = sc.scope;
    const sum = el('summary', '', 'Photos'); box.append(sum);
    const body = el('div', 'mp-body'); body.hidden = true; box.append(body);
    const status = el('p', 'mp-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const grid = el('ul', 'mp-grid');
    const actions = el('div', 'mp-actions');
    const file = el('input', 'mp-file'); file.type = 'file'; file.accept = 'image/jpeg,image/png,image/webp,image/heic,image/heif'; file.tabIndex = -1; file.setAttribute('aria-hidden', 'true');
    const add = el('button', 'btn', 'Add photo'); add.type = 'button';
    actions.append(add, file);
    const roster = el('div', 'mp-roster-box'); roster.hidden = true;
    const help = el('details', 'mp-help'); help.append(el('summary', '', sc.scope === 'home' ? 'Who can see this' : 'How photos and XP work'));
    if (sc.scope === 'home') help.append(el('p', '', 'Only you can see these photos. A Home marker is never shared and photos here never earn XP.'));
    else for (const t of RULES_TEXT) help.append(el('p', '', t));
    const retry = el('button', 'btn mp-retry', 'Try again'); retry.type = 'button'; retry.hidden = true;
    body.append(status, retry, grid, actions, roster, help);

    let data = null, loaded = false, busy = false, token = null;
    // Thumbnails of the current grid. Loads start only when a frame scrolls into view and the gallery is open; closing or repainting cancels the pending ones.
    let thumbs = [];
    const byFrame = new Map();
    const io = 'IntersectionObserver' in window ? new IntersectionObserver((es) => { for (const en of es) if (en.isIntersecting) { io.unobserve(en.target); byFrame.get(en.target)?.start(); } }) : null;
    const arm = () => { for (const t of thumbs) if (t.state === 'idle') { if (io) io.observe(t.frame); else t.start(); } };
    const disarm = () => { io?.disconnect(); for (const t of thumbs) t.cancel(); };
    const setStatus = (text, err = false) => { status.textContent = text; status.classList.toggle('err', !!err); status.hidden = !text; if (err) status.setAttribute('role', 'alert'); else status.setAttribute('role', 'status'); };
    const label = () => { sum.textContent = data ? `Photos (${data.count}/${data.max})` : 'Photos'; };
    label();
    // A failure is shown as an alert; only a transient one (no answer, or an unexplained server failure) offers Retry. The disclosure itself never goes away.
    const failed = (text, e) => { setStatus(text, true); retry.hidden = !(e === 'error' || e?.code === 'network' || e?.code === 'failed'); };
    // The server switch is off: say so, and offer no gallery, upload or Retry.
    const unavailable = (text) => { setStatus(text); actions.hidden = true; disarm(); grid.replaceChildren(); roster.hidden = true; retry.hidden = true; };
    retry.addEventListener('click', () => load(true));

    async function load(force = false) {
      setStatus('Loading…'); retry.hidden = true;
      const state = await availability(force);
      if (state === 'off') { unavailable('Photos are not available yet.'); return; }
      if (state === 'error') { failed('Could not check whether photos are available. Check your connection and try again.', 'error'); return; }
      try {
        data = await A().list(sc.scope, sc.trip, item.id);
        let ck = null;
        if (sc.scope === 'shared') { try { ck = await A().checkinStatus(sc.trip, item.id); } catch { ck = null; } }
        loaded = true; setStatus(''); paint(ck);
      } catch (e) {
        if (e?.code === 'feature_disabled') { feature = false; featureAt = Date.now(); unavailable(msg(e)); return; } // switched off since the check
        failed(msg(e), e);
      }
    }
    function paint(ck) {
      actions.hidden = false; label(); disarm(); thumbs = []; byFrame.clear(); grid.replaceChildren();
      if (!data.photos.length) setStatus(data.can_add ? 'No photos yet.' : ''); else if (!busy || status.textContent === 'No photos yet.') setStatus('');
      data.photos.forEach((p, i) => {
        const li = el('li', 'mp-cell'); const b = el('button', 'mp-thumb'); b.type = 'button';
        // The frame: a placeholder while pending, the image (revealed only once decoded), and a visible unavailable state with Retry when the load failed.
        const img = el('img'); img.alt = p.caption || `Photo ${i + 1}`; img.decoding = 'async'; img.width = 88; img.height = 88;
        const skel = el('span', 'mp-skel'); skel.setAttribute('aria-hidden', 'true');
        const fail = el('span', 'mp-fail'); fail.setAttribute('aria-hidden', 'true'); fail.append(el('span', '', 'Photo unavailable'), el('span', 'mp-fail-action', 'Retry'));
        b.append(skel, img, fail);
        const name = `Photo ${i + 1} of ${data.photos.length}${p.caption ? ': ' + p.caption : ''}, by ${p.uploader_name}`;
        b.setAttribute('aria-label', `${name}. Open`);
        const thumb = createThumb({ frame: b, img, fetchUrl: () => imageUrl(p.id), onState: (s) => b.setAttribute('aria-label', s === 'failed' ? `${name}. Not available. Try again` : `${name}. Open`) });
        b.addEventListener('click', () => { if (thumb.state === 'failed') thumb.retry(); else viewer(i, b); });
        thumbs.push(thumb); byFrame.set(b, thumb);
        li.append(b, el('span', 'mp-by', `${p.uploader_name} · ${dateLabel(p.created_at)}`));
        grid.append(li);
      });
      if (box.open) arm();
      add.hidden = !data.can_add; add.disabled = busy;
      if (!data.can_add && data.count >= data.max) setStatus(`This marker has ${data.max} photos. Delete one to add another.`);
      roster.replaceChildren(); roster.hidden = !ck;
      if (ck) {
        roster.append(el('p', 'mp-sub', `Party check-ins (${ck.roster.length})`));
        if (!ck.roster.length) roster.append(el('p', 'mp-status', 'Nobody has checked in here yet.'));
        else { const ul = el('ul', 'mp-roster'); for (const r of ck.roster) { const li = el('li', r.mine ? 'me' : ''); li.append(el('span', '', r.mine ? `${r.name} (you)` : r.name), el('span', '', timeLabel(r.checked_in_at))); ul.append(li); } roster.append(ul); }
        if (ck.mine) roster.append(el('p', 'mp-status', ck.mine.eligible ? (ck.mine.active ? `Your check-in earned +${ck.mine.xp} XP.` : `Your check-in earns +${ck.mine.award} XP once this marker has a photo.`) : `Your check-in was recorded when fewer than ${ck.min_party} party members had joined, so it earns no XP.`));
        else roster.append(el('p', 'mp-status', ck.party_size >= ck.min_party ? `Check in at the marker to earn +${ck.award} XP (needs a photo).` : `Check-in XP needs at least ${ck.min_party} joined party members.`));
      }
      sc.last = ck;
    }
    async function refresh() { try { data = await A().list(sc.scope, sc.trip, item.id); const ck = sc.scope === 'shared' ? await A().checkinStatus(sc.trip, item.id).catch(() => null) : null; paint(ck); onChange(data); } catch (e) { failed(msg(e), e); } }

    box.addEventListener('toggle', () => { body.hidden = !box.open; if (!box.open) disarm(); else if (!loaded) load(); else arm(); });
    add.addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
      const f = file.files?.[0]; file.value = '';
      if (!f || busy) return;
      busy = true; add.disabled = true; setStatus('Optimizing the photo…');
      try {
        const prep = await prepareMarkerPhoto(f);
        if (!prep.ok) { setStatus(prep.message, true); return; }
        setStatus('Uploading…');
        token = token || crypto.randomUUID();
        let res;
        try { res = await A().upload({ scope: sc.scope, trip: sc.trip, marker: item.id, blob: prep.blob, idem: token }); token = null; }
        catch (e) { if (e?.code !== 'network') token = null; throw e; } // keep the token only when no answer arrived (a retry must not add a second photo)
        setStatus('');
        const xpBits = [];
        if (res?.xp > 0) xpBits.push(`+${res.xp} XP`);
        if (res?.checkins_activated > 0) xpBits.push(`${res.checkins_activated} check-in${res.checkins_activated === 1 ? '' : 's'} now earn XP`);
        toast('Photo added' + (xpBits.length ? ' · ' + xpBits.join(' · ') : ''), 5000);
        await refresh();
        if (sc.scope === 'shared') document.dispatchEvent(new CustomEvent('markerphotos:xp'));
      } catch (e) {
        if (e?.code === 'feature_disabled') { feature = false; featureAt = Date.now(); unavailable(msg(e)); } // switched off while uploading: nothing was saved
        else setStatus(e?.message || msg(e), true);
      }
      finally { busy = false; add.disabled = !data?.can_add; }
    });

    // ---- full-screen viewer: the whole photo (object-fit: contain), previous / next, delete with confirmation, Escape to close, focus returns
    function viewer(start, opener) {
      let i = start;
      const ov = el('div', 'mp-viewer'); ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', 'Photo viewer');
      const stage = el('div', 'mp-viewer-stage'); const img = el('img'); stage.append(img);
      const bar = el('div', 'mp-viewer-bar'); const meta = el('div', 'mp-viewer-meta'); meta.setAttribute('aria-live', 'polite');
      const prev = el('button', '', '‹ Prev'), next = el('button', '', 'Next ›'), del = el('button', 'danger', 'Delete'), close = el('button', '', 'Close');
      for (const b of [prev, next, del, close]) b.type = 'button';
      const confirmBox = el('div', 'mp-viewer-meta'); confirmBox.hidden = true;
      bar.append(prev, next, meta, del, close); ov.append(stage, confirmBox, bar);
      const show = async () => {
        const p = data.photos[i]; if (!p) { done(); return; }
        meta.textContent = `${i + 1} of ${data.photos.length} · ${p.uploader_name} · ${timeLabel(p.created_at)}${p.caption ? ' · ' + p.caption : ''}`;
        prev.disabled = i === 0; next.disabled = i >= data.photos.length - 1; del.hidden = !p.can_delete; confirmBox.hidden = true;
        img.alt = p.caption || `Photo ${i + 1}`; img.removeAttribute('src');
        try { const u = await imageUrl(p.id); if (data.photos[i]?.id === p.id) img.src = u; } catch { meta.textContent += ' · not available'; }
      };
      const done = () => { document.removeEventListener('keydown', key, true); ov.remove(); (opener?.isConnected ? opener : add).focus?.(); };
      const key = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!confirmBox.hidden) { confirmBox.hidden = true; del.focus(); } else done(); }
        else if (e.key === 'ArrowLeft' && !prev.disabled) { i--; show(); } else if (e.key === 'ArrowRight' && !next.disabled) { i++; show(); }
        else if (e.key === 'Tab') { const f = [...ov.querySelectorAll('button:not([hidden]):not(:disabled)')]; if (!f.length) return; const first = f[0], last = f[f.length - 1]; if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); } }
      };
      prev.addEventListener('click', () => { i--; show(); }); next.addEventListener('click', () => { i++; show(); }); close.addEventListener('click', done);
      del.addEventListener('click', () => {
        const last = data.photos.length === 1 && sc.scope === 'shared' && (sc.last?.roster?.length ?? 0) > 0;
        confirmBox.replaceChildren(el('span', '', last ? 'Delete the last photo? Check-in XP for this marker is taken back until another photo is added.' : 'Delete this photo for everyone?'));
        const yes = el('button', 'danger', 'Delete'), no = el('button', '', 'Cancel'); yes.type = no.type = 'button';
        no.addEventListener('click', () => { confirmBox.hidden = true; del.focus(); });
        yes.addEventListener('click', async () => {
          yes.disabled = no.disabled = true;
          const p = data.photos[i];
          try { await A().remove(p.id); forget(p.id); toast('Photo deleted', 4000); await refresh(); if (sc.scope === 'shared') document.dispatchEvent(new CustomEvent('markerphotos:xp')); if (i >= data.photos.length) i = data.photos.length - 1; if (i < 0) done(); else show(); }
          catch (e) { confirmBox.replaceChildren(el('span', '', e?.message || 'That did not work. Try again.')); }
        });
        confirmBox.append(yes, no); confirmBox.hidden = false; no.focus();
      });
      document.addEventListener('keydown', key, true);
      document.body.append(ov); show(); close.focus();
    }
    return box;
  }

  return { section, enabled, hook: () => hook, onChange: (f) => { listeners.add(f); return () => listeners.delete(f); }, scopeOf: (item) => scopeOf(item, store), forget, RULES_TEXT, MARKER_PHOTO, isUuid };
}
