// Marker photo journal UI (only in a build with VITE_MARKER_PHOTOS=1, see gate.js). The journal is one panel per marker, for
//   * a marker of a SHARED trip (every joined member adds and sees photos, sees who checked in; the uploader and the trip owner delete), and
//   * a Home marker (owner-only gallery; never shared, never earns XP).
// Its ONE entry point is the shortcut under the action row (`shortcut()`): the first photo as a small thumbnail with "Photos (N)", or "Add photo" / "Photos" when there are
// none. A tap opens the journal right beneath it (`section()`, summary hidden): the thumbnails (each opens the full-screen viewer, where a person who may delete does so),
// Add photo, the party check-ins, upload messages and the explanation. The shortcut reads the same one-marker metadata list the journal uses (cached for a short time and
// shared) and loads only its one preview image. Nothing else is fetched until a person opens the journal (no automatic image loads); photo bytes come through the marker-photo
// function with the person's own session and are shown from short-lived object URLs. All text is set with textContent. The server decides everything (membership, limits,
// XP); this file only presents it.
import './markerphotos.css';
import { createMarkerPhotosApi, isUuid, explain } from './api.js';
import { prepareMarkerPhoto, MARKER_PHOTO } from './image.js';
import { createPhotoUrls } from './photo-urls.js';
import { createThumb } from './thumb.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const msg = (e) => (e?.code && e?.message ? e.message : explain(e).message); // api.js already turned database words into plain text
const dateLabel = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString([], { day: 'numeric', month: 'short' }); };
const dayLabel = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }); };
const timeLabel = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`; };

// Icons for the viewer's toolbar and the shortcut: constants only (never data).
const ICONS = {
  prev: 'M15 6l-6 6 6 6', next: 'M9 6l6 6-6 6', trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6', x: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14', camera: 'M4 8h3l2-3h6l2 3h3v11H4zM12 11.5a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4z',
};
const svg = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;
function iconButton(name, label, cls = '') { const b = el('button', cls); b.type = 'button'; b.innerHTML = svg(name); b.setAttribute('aria-label', label); b.title = label; return b; }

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

const META_TTL = 20000; // a marker's photo list is reused for this long (a redraw of the window, the shortcut and the disclosure share it); every change of it refreshes at once

export function createMarkerPhotos({ getClient, store, toast = () => {}, confirmLast = null }) {
  let api = null, apiFor = null, feature = null, featureAt = 0;
  const A = () => { const c = getClient?.(); if (!c) return null; if (c !== apiFor) { apiFor = c; api = createMarkerPhotosApi(c); feature = null; metaCache.clear(); } return api; };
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

  // ---- the metadata of one marker's photos (ids, uploaders, dates; no image bytes), shared by the shortcut and the gallery
  const metaCache = new Map(), metaSubs = new Map(); // marker key -> { at, data, p } ; marker key -> Set of repaint functions
  let journalSeq = 0; // unique ids for the journals on screen (the shortcut's aria-controls)
  const mkey = (sc, id) => `${sc.scope}:${sc.trip ?? ''}:${id}`;
  function listFor(sc, id, force = false) {
    const k = mkey(sc, id), c = metaCache.get(k);
    if (!force && c?.data && Date.now() - c.at < META_TTL) return Promise.resolve(c.data);
    if (!force && c?.p) return c.p;
    const p = A().list(sc.scope, sc.trip, id).then((d) => { metaCache.set(k, { at: Date.now(), data: d }); if (force) tell(k, d); return d; }, (e) => { if (metaCache.get(k)?.p === p) metaCache.delete(k); throw e; });
    metaCache.set(k, { at: 0, data: c?.data, p });
    return p;
  }
  const subscribe = (k, fn, node) => { if (!metaSubs.has(k)) metaSubs.set(k, new Set()); const s = metaSubs.get(k); const w = { fn, node }; s.add(w); return () => s.delete(w); };
  function tell(k, d) { const s = metaSubs.get(k); if (!s) return; for (const w of [...s]) { if (!w.node.isConnected) { s.delete(w); continue; } try { w.fn(d); } catch { /* a listener failed: ignore */ } } }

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
        // the four outcomes: XP now (+30 main, +10 Side Quest: the server's amount), XP once a photo is added, recorded with no XP (party too small), already there
        const note = r.status === 'already_checked_in' ? 'You had already checked in here.' : !r.eligible ? 'Recorded without XP: fewer than two party members had joined.' : r.active ? `Earned +${r.xp} XP.` : `+${r.award} XP once this marker has a photo.`;
        toast(r.status === 'already_checked_in' ? 'You had already checked in here.' : !r.eligible ? 'Checked in. Fewer than two party members had joined, so this check-in earns no XP.' : r.active ? `Checked in · +${r.xp} XP` : `Checked in · +${r.award} XP once this marker has a photo`, 6000);
        if (r.xp > 0) document.dispatchEvent(new CustomEvent('markerphotos:xp'));
        return { ok: true, at: r.checked_in_at, note };
      } catch (e) { return { ok: false, message: msg(e) }; }
    },
  };
  enabled().then((on) => { if (on) changed(); });

  /** The gallery for one marker, or null when it has none to offer. Everything inside loads lazily. `box.mp` is the handle the shortcut uses. */
  function section(item, { onChange = () => {} } = {}) {
    const sc = scopeOf(item, store);
    if (!sc || !A()) return null;
    // The journal opens only from the shortcut (shortcut()): its summary is hidden, the shortcut toggles `open` and says so with aria-expanded.
    const box = el('details', 'mp mp-inline'); box.dataset.scope = sc.scope; box.id = `mp-journal-${++journalSeq}`;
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
    const upStatus = (text, err = false) => { setStatus(text, err); box.dispatchEvent(new CustomEvent('mp:status', { detail: { text, err, busy: !!text && !err } })); }; // upload messages: the shortcut shows them too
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
        data = await listFor(sc, item.id, force);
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
    async function refresh() { try { data = await listFor(sc, item.id, true); const ck = sc.scope === 'shared' ? await A().checkinStatus(sc.trip, item.id).catch(() => null) : null; paint(ck); onChange(data); } catch (e) { failed(msg(e), e); } }

    box.addEventListener('toggle', () => { body.hidden = !box.open; if (!box.open) disarm(); else if (!loaded) load(); else arm(); });
    add.addEventListener('click', () => file.click());
    async function upload(f) {
      if (!f || busy) return;
      busy = true; add.disabled = true; upStatus('Optimizing the photo…');
      try {
        const prep = await prepareMarkerPhoto(f);
        if (!prep.ok) { upStatus(prep.message, true); return; }
        upStatus('Uploading…');
        token = token || crypto.randomUUID();
        let res;
        try { res = await A().upload({ scope: sc.scope, trip: sc.trip, marker: item.id, blob: prep.blob, idem: token }); token = null; }
        catch (e) { if (e?.code !== 'network') token = null; throw e; } // keep the token only when no answer arrived (a retry must not add a second photo)
        upStatus('');
        const xpBits = [];
        if (res?.xp > 0) xpBits.push(`+${res.xp} XP`);
        if (res?.checkins_activated > 0) xpBits.push(`${res.checkins_activated} check-in${res.checkins_activated === 1 ? '' : 's'} now earn XP`);
        toast('Photo added' + (xpBits.length ? ' · ' + xpBits.join(' · ') : ''), 5000);
        await refresh();
        if (sc.scope === 'shared') document.dispatchEvent(new CustomEvent('markerphotos:xp'));
      } catch (e) {
        if (e?.code === 'feature_disabled') { feature = false; featureAt = Date.now(); unavailable(msg(e)); box.dispatchEvent(new CustomEvent('mp:status', { detail: { text: msg(e), err: true, busy: false } })); } // switched off while uploading: nothing was saved
        else upStatus(e?.message || msg(e), true);
      }
      finally { busy = false; add.disabled = !data?.can_add; }
    }
    file.addEventListener('change', () => { const f = file.files?.[0]; file.value = ''; upload(f); });

    // ---- full-screen viewer: the whole photo (object-fit: contain) between a compact icon toolbar (previous, position, next | delete, close) above and one metadata line below;
    // delete with confirmation, Escape to close, focus returns to what opened it
    function viewer(start, opener) {
      let i = start, shown = 0; // shown: the newest show() call (an older one that finishes is ignored)
      const ov = el('div', 'mp-viewer'); ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', 'Photo viewer');
      const bar = el('div', 'mp-viewer-bar');
      const nav = el('div', 'mp-viewer-nav'); const tools = el('div', 'mp-viewer-tools');
      const prev = iconButton('prev', 'Previous photo'), next = iconButton('next', 'Next photo'), del = iconButton('trash', 'Delete photo', 'danger'), close = iconButton('x', 'Close photo viewer');
      const pos = el('span', 'mp-viewer-pos'); pos.setAttribute('aria-live', 'polite');
      nav.append(prev, pos, next); tools.append(del, close); bar.append(nav, tools);
      const stage = el('div', 'mp-viewer-stage'); stage.dataset.state = 'loading';
      const img = el('img'); img.decoding = 'async';
      const wait = el('span', 'mp-viewer-wait'); wait.setAttribute('aria-hidden', 'true');
      const err = el('div', 'mp-viewer-err'); const errText = el('span', '', 'Photo unavailable'); const again = el('button', 'mp-viewer-retry', 'Retry'); again.type = 'button'; err.append(errText, again); err.setAttribute('role', 'alert');
      stage.append(img, wait, err);
      const info = el('div', 'mp-viewer-info');
      const confirmBox = el('div', 'mp-viewer-meta'); confirmBox.hidden = true;
      ov.append(bar, stage, confirmBox, info);
      const fix = () => { const a = document.activeElement; if (!ov.contains(a) || a.hidden || a.disabled || a.closest('[hidden]')) close.focus(); }; // a control that just went away must not take the focus with it
      const show = async () => {
        const p = data.photos[i]; if (!p) { done(); return; }
        const my = ++shown, n = data.photos.length;
        pos.textContent = `${i + 1} / ${n}`; pos.setAttribute('aria-label', `Photo ${i + 1} of ${n}`);
        nav.hidden = n < 2; prev.disabled = i === 0; next.disabled = i >= n - 1; del.hidden = !p.can_delete; confirmBox.hidden = true;
        info.textContent = [p.uploader_name, dayLabel(p.created_at), p.caption].filter(Boolean).join(' · ');
        img.alt = p.caption || `Photo ${i + 1} of ${n}`; img.classList.remove('is-ready'); img.removeAttribute('src'); stage.dataset.state = 'loading';
        fix();
        try {
          const u = await imageUrl(p.id); if (my !== shown) return;
          img.src = u;
          if (typeof img.decode === 'function') await img.decode(); else await new Promise((ok, bad) => { img.onload = ok; img.onerror = bad; });
          if (my !== shown) return;
          img.classList.add('is-ready'); stage.dataset.state = 'ready';
        } catch (e) {
          if (my !== shown) return;
          if (e?.name !== 'AbortError') forget(p.id); // a URL that would not decode is not kept
          img.removeAttribute('src'); stage.dataset.state = 'error';
        }
      };
      const finish = () => { document.removeEventListener('keydown', key, true); ov.remove(); shown++; (opener?.isConnected ? opener : add.isConnected && !add.hidden ? add : null)?.focus?.(); };
      const done = finish;
      const go = (d) => { const n = i + d; if (n < 0 || n >= data.photos.length) return; i = n; show(); };
      const key = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!confirmBox.hidden) { confirmBox.hidden = true; del.focus(); } else done(); }
        else if (e.key === 'ArrowLeft' && confirmBox.hidden) go(-1); else if (e.key === 'ArrowRight' && confirmBox.hidden) go(1);
        else if (e.key === 'Tab') { const f = [...ov.querySelectorAll('button:not([hidden]):not(:disabled)')].filter((b) => !b.closest('[hidden]') && b.offsetParent !== null); if (!f.length) return; const first = f[0], last = f[f.length - 1]; if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); } }
      };
      prev.addEventListener('click', () => go(-1)); next.addEventListener('click', () => go(1)); close.addEventListener('click', done); again.addEventListener('click', () => show());
      del.addEventListener('click', async () => {
        // the warning about check-in XP needs to know whether anyone checked in; when the roster was never loaded (opened from the shortcut), ask once
        if (sc.scope === 'shared' && sc.last === undefined) sc.last = await A().checkinStatus(sc.trip, item.id).catch(() => null);
        const last = data.photos.length === 1 && sc.scope === 'shared' && (sc.last ? (sc.last.roster?.length ?? 0) > 0 : true);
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

    // The handle for the shortcut: the list (shared cache) and the repaint on every change of it.
    box.mp = {
      sc, item,
      async meta(force = false) {
        const state = await availability(force);
        if (state !== 'on') return { state };
        try { data = await listFor(sc, item.id, force); return { state: 'on', data }; }
        catch (e) { if (e?.code === 'feature_disabled') { feature = false; featureAt = Date.now(); return { state: 'off' }; } return { state: 'error', code: e?.code }; }
      },
      imageUrl,
      subscribe: (fn) => subscribe(mkey(sc, item.id), fn, box),
    };
    return box;
  }

  /**
   * The one entry point to the photo journal, under the action row: a button showing the first photo (or a camera) with "Photos (N)" / "Add photo" / "Photos".
   * A tap opens or closes the journal (`gallery`, section()'s element, placed right beneath it): the thumbnails (each opens the full-screen viewer), Add photo when
   * allowed, the party check-ins (shared trips), the upload messages and the explanation. Returns null when there is no journal to open.
   */
  function shortcut(gallery) {
    const mp = gallery?.mp; if (!mp) return null;
    const shared = gallery.dataset.scope === 'shared'; // Home markers have no party check-ins
    const box = el('div', 'mp-short'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Photos');
    const btn = el('button', 'mp-short-btn'); btn.type = 'button'; btn.setAttribute('aria-controls', gallery.id); btn.setAttribute('aria-expanded', String(gallery.open));
    const frame = el('span', 'mp-short-thumb'); frame.setAttribute('aria-hidden', 'true');
    const img = el('img'); img.alt = ''; img.decoding = 'async'; img.width = 48; img.height = 48;
    const skel = el('span', 'mp-skel'); const fail = el('span', 'mp-fail'); const glyph = el('span', 'mp-short-glyph');
    frame.append(skel, img, fail, glyph);
    const text = el('span', 'mp-short-text'); const title = el('span', 'mp-short-title'); const sub = el('span', 'mp-short-sub');
    const caret = el('span', 'mp-short-caret'); caret.setAttribute('aria-hidden', 'true');
    text.append(title, sub); btn.append(frame, text, caret);
    const note = el('p', 'mp-short-note'); note.setAttribute('role', 'status'); note.hidden = true;
    box.append(btn, note);
    const toggle = () => { gallery.open = !gallery.open; };
    gallery.addEventListener('toggle', () => btn.setAttribute('aria-expanded', String(gallery.open)));

    let mode = 'loading', sig = '', thumb = null, firstId = null, action = toggle;
    const io = 'IntersectionObserver' in window ? new IntersectionObserver((es) => { for (const en of es) if (en.isIntersecting) { io.unobserve(en.target); thumb?.start(); } }) : null;
    const lazyStart = () => { if (!thumb || thumb.state !== 'idle') return; if (io) io.observe(frame); else thumb.start(); };
    function set(m, t, s, label, interactive, glyphName) {
      mode = m; btn.dataset.mode = m; title.textContent = t; sub.textContent = s; btn.setAttribute('aria-label', label); btn.disabled = false;
      btn.setAttribute('aria-disabled', String(!interactive)); btn.classList.toggle('is-static', !interactive); btn.setAttribute('aria-busy', String(m === 'loading'));
      glyph.innerHTML = glyphName ? svg(glyphName) : ''; // constants only
      frame.dataset.has = glyphName ? 'glyph' : 'photo';
      if (!interactive) btn.removeAttribute('aria-controls'); else btn.setAttribute('aria-controls', gallery.id);
    }
    // what a tap on the shortcut does, said in words: the journal, not a photo or the picker
    const more = shared ? ' · party check-ins' : '';
    function paint(d) {
      const photos = d.photos ?? [], n = d.count ?? photos.length;
      const next = `${n}|${photos[0]?.id ?? ''}|${d.can_add}|${d.max}`; if (next === sig) return; sig = next;
      note.hidden = true; action = toggle;
      if (n > 0 && photos[0]) {
        set('view', `Photos (${n})`, `View, add${shared ? ' and check in' : ''}`, `Photos (${n}). Open the photo journal`, true, null);
        if (firstId !== photos[0].id) { // a new first photo: its one preview image is loaded when it is in view (and nothing else is requested)
          firstId = photos[0].id; thumb?.cancel(); frame.dataset.state = 'idle'; img.classList.remove('is-ready'); img.removeAttribute('src');
          thumb = createThumb({ frame, img, fetchUrl: () => mp.imageUrl(firstId) }); lazyStart();
        }
      } else if (d.can_add) { set('add', 'Add photo', `No photos yet${more}`, `Add photo. No photos yet${more}. Open the photo journal`, true, 'camera'); firstId = null; }
      else { set('none', 'Photos', `No photos yet${more}`, `Photos. No photos yet${more}. Open the photo journal`, true, 'camera'); firstId = null; }
      btn.setAttribute('aria-expanded', String(gallery.open));
    }
    function problem(state) {
      sig = '';
      if (state === 'off') set('off', 'Photos', 'Not available yet', 'Photos are not available yet', false, 'camera');
      else { set('error', 'Photos unavailable', 'Tap to retry', 'Photos unavailable. Tap to retry', true, 'camera'); btn.removeAttribute('aria-controls'); btn.removeAttribute('aria-expanded'); action = () => { set('loading', 'Photos', 'Loading…', 'Photos. Loading', false, null); load(true); }; }
    }
    async function load(force = false) {
      const r = await mp.meta(force);
      if (!box.isConnected && !force && r.state === 'on') { /* still fine: the data is cached for the gallery */ }
      if (r.state === 'on') paint(r.data);
      else if (r.state === 'error' && (r.code === 'not_found' || r.code === 'not_allowed')) box.hidden = true; // not a member of this trip (or the marker is gone): nothing to offer
      else problem(r.state);
    }
    btn.addEventListener('click', (e) => { e.stopPropagation(); if (btn.getAttribute('aria-disabled') === 'true') return; action?.(); });
    btn.addEventListener('keydown', (e) => e.stopPropagation()); // a key on the shortcut is not the window's (Escape still reaches it from elsewhere)
    mp.subscribe((d) => paint(d)); // a change of the list (upload, delete, check-in) repaints the thumbnail and the count
    // upload messages are shown here while the journal is closed (its own status line shows them when open); a tap on the shortcut never waits for an upload
    gallery.addEventListener('mp:status', (e) => {
      const { text, err } = e.detail ?? {};
      note.hidden = !text || gallery.open; note.textContent = text || ''; note.classList.toggle('err', !!err); note.setAttribute('role', err ? 'alert' : 'status'); // the journal shows its own status when it is open
    });
    set('loading', 'Photos', 'Loading…', 'Photos. Loading', false, null);
    load();
    return box;
  }

  return { section, shortcut, enabled, hook: () => hook, onChange: (f) => { listeners.add(f); return () => listeners.delete(f); }, scopeOf: (item) => scopeOf(item, store), forget, RULES_TEXT, MARKER_PHOTO, isUuid };
}
