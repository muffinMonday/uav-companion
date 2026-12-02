// Community flying areas: the ONE shared details panel for a flying area, shown in the existing adaptive marker host (src/marker-host.js, via poi-ui's external host).
// The host gives the side dock / bottom sheet, rotation-aware recentring, Escape, focus and the explorer/panel rules. This file only draws a "view" and wires selection.
//   - Presentation here is context-free: header, Navigate, actions, status, description, weather, setup spots, byline, disclaimer. Everything that differs between a
//     private draft, a pending/rejected/withdrawn submission and an approved public area comes from an adapter (adapter-private.js, adapter-public.js) as data + actions.
//   - A community area is never a Saved Place, trip or POI: it has its own key ("area:<id>") and nothing here touches the marker store.
//   - Weather reuses markerweather.js (own cache key, only the OPEN area is requested) and weather.js; with automatic weather off the existing "Show weather here" is used.
import { el, tile } from '../cards.js';
import { weatherBlock, forgetWeatherPage } from '../weather-carousel.js';
import { createMarkerElevation } from '../elevation.js';
import { getPrivacy } from '../privacy.js';
import { panelActions } from '../marker-actions.js';
import { mapLinkIcons } from '../maplinks-ui.js';
import { createMarkerWeather, formatWhen, rainOutlook, INTERVAL_MS } from '../markerweather.js';
import { getWindLimit } from '../weather.js';
import { avatarEl } from '../avatars.js';
import { profileTrigger } from '../profile-popover.js';
import { onPopupSwipe } from '../swipe.js';
import { formatArea, SPOT_LABELS, ENVIRONMENTS, ACCESS, ACTIVITIES, SURFACES, HAZARDS } from './core.js';
import { SPOT_ICONS, DISCLAIMER } from './layer.js';
import { photoAlt } from './photo.js';
import { privateView } from './adapter-private.js';
import { publicView } from './adapter-public.js';
import { pickArea } from './geo.js';

const WX_KEY = 'uavzones.v1.wxcache.areas'; // apart from the markers' own forecast cache
const ELEV_KEY = 'uavzones.v1.elevcache.areas'; // and from the markers' own elevation cache
const COMPACT = '(max-width: 899px)'; // phone, foldable and tablet: the host is a sheet or a narrow dock, so Navigate sits beside one More menu
const fmtDate = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); };
const f1 = (v, dp = 1) => (v === null || v === undefined ? '–' : v.toFixed(dp));
/** The forecast key of a place: the area's id plus its centre, so a change of shape (a new centre) is a new place and is fetched again. */
export const weatherId = (view) => `${view.key}@${view.centre[1].toFixed(4)},${view.centre[0].toFixed(4)}`;

/**
 * @param {object} o  map, store, layer, submit, ops (see adapter-private), draw ({isBusy}), host (poi's external host), weatherButton, showWeather
 */
export function createAreaDetails({ map, store, layer, submit, ops, isBusy = () => false, host, weatherButton, showWeather, publicAreas = null, toast = () => {}, photoUrl = () => null }) {
  let current = null;
  let ownSeq = 0, ownUrl = null; // the owner's photo: only the latest request may fill its place; the blob URL is revoked when replaced     // { view, render, hostApi } for the open panel
  let publicView_ = null; // the open public view (a fixture today), kept so "View flying area" can come back to it
  const wxItems = () => (current ? [{ id: weatherId(current.view), lat: current.view.centre[1], lon: current.view.centre[0] }] : []);
  const mw = createMarkerWeather({ getItems: wxItems, onChange: () => current?.renderWeather?.(), storageKey: WX_KEY });
  // Ground elevation at the area's centre: the markers' elevation service (same provider, same opt-in, same cache rules), with its own cache key like the forecast.
  const elev = createMarkerElevation({ getItems: wxItems, onChange: () => current?.renderWeather?.(), storageKey: ELEV_KEY });
  const compactMq = typeof matchMedia === 'function' ? matchMedia(COMPACT) : null;
  compactMq?.addEventListener?.('change', () => current?.render?.());

  const viewOf = (key) => {
    if (publicView_?.key === key) return publicView_;
    const id = key.slice(5);
    return privateView({ store, submit, ops }, id);
  };

  // ---- presentation ----
  function build(key, _edit, hostApi) {
    const root = el('div', 'pop poi-pop area-pop');
    let confirming = null;
    const weatherBox = el('div', 'area-wx');
    forgetWeatherPage(key); // a panel opened for an area starts on the Conditions page
    onPopupSwipe(root, { close: () => hostApi.closeSelf(), enabled: () => !confirming, vertical: false, borders: () => false });

    function renderWeather() {
      const view = current?.view;
      weatherBox.replaceChildren();
      if (!view) return;
      const [lng, lat] = view.centre, id = weatherId(view);
      const wxOn = mw.enabled(), elOn = getPrivacy().fetchAltitude;
      if (!elOn) elev.prune([]); // switching ground elevation off forgets what was fetched
      if (!wxOn && !elOn) { weatherBox.append(weatherButton(() => { hostApi.close(); showWeather(lat, lng, view.area.name); })); return; }
      const tiles = [], notes = [];
      if (elOn) {
        const g = elev.get(id);
        tiles.push(tile('elev', 'Elevation', g.value !== null ? `${Math.round(g.value)} m` : g.loading ? '…' : '–'));
        notes.push(g.value !== null ? 'Ground elevation from a terrain model, approximate.' : g.failed ? 'Elevation unavailable right now.' : '');
      }
      const s = wxOn ? mw.get(id) : null, e = s?.entry;
      if (wxOn) {
        if (!e) {
          const v = s.loading ? '…' : '–';
          tiles.push(tile('temp', 'Avg temp', v), tile('wind', 'Avg wind', v), tile('gust', 'Peak gust', v));
          if (!s.loading) notes.push('Weather unavailable right now.');
        } else {
          const limit = getWindLimit(), over = limit !== null && e.gust !== null && e.gust > limit;
          tiles.push(tile('temp', 'Avg temp', `${f1(e.temp)} °C`), tile('wind', 'Avg wind', `${f1(e.wind)} m/s`), tile('gust', 'Peak gust', `${f1(e.gust)} m/s`, over ? 'over' : ''));
          if (e.temp !== null && e.temp <= 5) notes.push('Cold: batteries lose capacity and flight time');
          notes.push(`${s.outdated ? 'Outdated. ' : ''}Next ${e.n} h · updated ${formatWhen(e.t)}${s.failed ? ' (latest refresh failed)' : ''} · forecast for the centre of the area, ${e.start} local time there`);
        }
      }
      // the shared two-page carousel (conditions, rain forecast): the same component and the same tiles as the marker and point-check windows
      weatherBox.append(weatherBlock({
        key: key, tiles, withRain: wxOn, outlook: wxOn ? rainOutlook(e) : null,
        rainNote: s?.loading ? 'Rain forecast loading…' : e ? 'No rain forecast for this place.' : 'Rain forecast unavailable right now.',
      }));
      for (const n of notes.filter(Boolean)) weatherBox.append(el('small', 'stats-note', n));
      if (!wxOn) weatherBox.append(weatherButton(() => { hostApi.close(); showWeather(lat, lng, view.area.name); }));
      const failedAny = (wxOn && !e && !s.loading) || (elOn && elev.get(id).failed);
      if (failedAny) { const r = el('button', 'btn', 'Try again'); r.type = 'button'; r.dataset.act = 'weather-retry'; r.addEventListener('click', () => { if (wxOn) mw.refresh([id]); if (elOn) { elevAsked.delete(id); askElevation(id); } }); weatherBox.append(r); }
      if (elOn) askElevation(id);
      if (wxOn && !s.loading && (!e || Date.now() - e.t > INTERVAL_MS) && !loadedOnce.has(id)) { loadedOnce.add(id); mw.refresh([id]); }
    }
    const elevAsked = new Set(); // one elevation request per place and open panel (a failure is not retried by a redraw)
    const askElevation = (id) => { if (elevAsked.has(id)) return; elevAsked.add(id); elev.ensure(id); };
    const loadedOnce = new Set();

    function render() {
      const view = viewOf(key);
      if (!view) { hostApi.close(); return; }
      current = { view, render, renderWeather, hostApi };
      const focus = document.activeElement?.closest?.('.area-pop') ? document.activeElement?.dataset?.act : null;
      const a = view.area, [lng, lat] = view.centre;
      root.replaceChildren();
      const close = el('button', 'pop-close'); close.type = 'button'; close.setAttribute('aria-label', 'Close'); close.title = 'Close';
      close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      close.addEventListener('click', () => hostApi.close());
      root.append(close);
      // header: caption, name, status chip, size, dates
      const head = el('div', 'pop-head area-head'), titles = el('div', 'pop-titles');
      titles.append(el('div', 'area-caption', view.caption), el('h3', '', a.name));
      const chip = el('span', `area-chip ctx-${view.context}`, view.badge); chip.dataset.context = view.context;
      const meta = [`About ${formatArea(a.areaM2 ?? 0)}`, view.dates.modified ? `${view.dates.modifiedLabel ?? 'Last edited'} ${fmtDate(view.dates.modified)}` : null, view.dates.observed ? `Last observed ${fmtDate(view.dates.observed)}` : null].filter(Boolean);
      titles.append(el('div', 'area-badges', ''), el('div', 'area-meta', meta.join(' · ')));
      titles.querySelector('.area-badges').append(chip);
      head.append(titles); root.append(head);
      // Navigate (the app-wide control: map app and coordinate conversion from the Maps settings) and the adapter's actions
      const navigate = mapLinkIcons({ lat, lon: lng, name: a.name });
      if (compactMq?.matches && view.actions.length) root.append(compactActions(navigate, view.actions));
      else {
        const row = el('div', 'pop-actions area-actions');
        const nav = el('div', 'pop-primary'); nav.append(navigate); row.append(nav);
        if (view.actions.length) row.append(actionsEl(view.actions));
        root.append(row);
      }
      if (view.status) { const st = el('p', 'area-status', view.status); st.dataset.status = view.context; root.append(st); }
      if (a.description) { root.append(el('h4', 'area-h', 'Description')); root.append(el('p', 'area-desc', a.description)); }
      { const ph = photoEl(view); if (ph) root.append(el('h4', 'area-h', 'Photo'), ph); }
      root.append(el('h4', 'area-h', 'Site details'), siteEl(view));
      root.append(el('h4', 'area-h', 'Weather forecast'), weatherBox); renderWeather();
      root.append(el('h4', 'area-h', `Pilot setup spots (${a.spots.length})`), spotsEl(view));
      root.append(bylineEl(view.byline), el('p', 'area-disclaimer', DISCLAIMER));
      hostApi.update?.();
      if (focus) root.querySelector(`[data-act="${focus}"]`)?.focus({ preventScroll: true });
    }

    /** The confirmation step of an action (unchanged): the sentence, the confirming button and Cancel. */
    function confirmEl(a) {
      const box = el('div', 'pop-secondary area-secondary');
      box.append(el('span', 'area-confirm', a.confirm));
      const go = el('button', `btn${a.danger ? ' danger' : ' primary'}`, a.label); go.type = 'button'; go.dataset.act = `confirm-${a.act}`;
      go.addEventListener('click', () => { confirming = null; a.run(); });
      const no = el('button', 'btn', 'Cancel'); no.type = 'button'; no.dataset.act = 'cancel';
      no.addEventListener('click', () => { confirming = null; render(); (root.querySelector(`[data-act="${a.act}"]`) ?? root.querySelector('.pop-more'))?.focus({ preventScroll: true }); });
      box.append(go, no);
      return box;
    }
    const press = (a) => { if (a.confirm) { confirming = a.act; render(); root.querySelector('[data-act^="confirm-"]')?.focus({ preventScroll: true }); } else a.run(); };

    /** Compact layouts: Navigate and one More menu holding every action (the marker window's component). A confirmation, when one is pending, sits under that row. */
    function compactActions(navigate, list) {
      const pending = confirming ? list.find((x) => x.act === confirming) : null;
      if (confirming && !pending) confirming = null;
      const box = el('div', 'area-actions-compact');
      const overflow = list.map((a) => ({ act: a.act, label: a.label, cls: a.danger ? 'danger' : '', onClick: () => press(a) }));
      box.append(panelActions({ navigate, layout: { secondary: [], overflow }, noun: 'flying area' }));
      if (pending) box.append(confirmEl(pending));
      return box;
    }

    function actionsEl(list) {
      const box = el('div', 'pop-secondary area-secondary');
      if (confirming) {
        const a = list.find((x) => x.act === confirming);
        if (a) return confirmEl(a);
        confirming = null;
      }
      for (const a of list) {
        const b = el('button', `btn${a.primary ? ' primary' : ''}${a.danger ? ' danger' : ''}`, a.label); b.type = 'button'; b.dataset.act = a.act;
        b.addEventListener('click', () => press(a));
        box.append(b);
      }
      return box;
    }

    /**
     * Site details: environment and access first and plainly (access other than "public" is marked, and a missing one says "not provided", never "public"); activities and surface as
     * secondary tags; hazards without alarm ("None reported" is not "hazard-free"); the observation date or its absence. Text only. Nothing here changes a point check.
     */
    function siteEl(view) {
      const at = view.area.attributes ?? {}, box = el('div', 'area-site-view'); box.dataset.site = 'details';
      const line = (label, value, cls = '') => { const d = el('div', 'area-attr-prominent ' + cls); d.append(el('small', 'area-attr-label', label), el('strong', '', value)); return d; };
      box.append(line('Site environment', at.environment ? ENVIRONMENTS[at.environment] : 'Not provided'));
      const open = at.access === 'public';
      const acc = line('Access / permission', at.access ? ACCESS[at.access] : 'Not provided', open ? '' : 'is-caution'); acc.dataset.access = at.access ?? 'none';
      if (!open) acc.append(el('small', '', 'Do not assume you may enter this place or fly here. Check who controls the land and the current rules.'));
      else acc.append(el('small', '', 'Subject to local rules. Not a permission to fly.'));
      box.append(acc);
      const tags = (title, map, values) => { if (!values?.length) return; const s = el('div', 'area-attr-sec'); s.append(el('h4', '', title)); const ul = el('ul', 'area-attr-tags'); for (const v of values) ul.append(el('li', '', map[v] ?? v)); s.append(ul); box.append(s); };
      tags('Suitable activities (community tags, not a safety rating)', ACTIVITIES, at.activities);
      if (at.surface) tags('Ground / launch surface', SURFACES, [at.surface]);
      tags('Known hazards (contributor observations)', HAZARDS, at.hazards);
      if (!at.observed_on) box.append(el('small', 'area-attr-observed', 'Last observation date not provided.'));
      if (view.context === 'private' && (!at.environment || !at.access)) box.append(el('small', 'area-hint', 'Choose the site environment and the access / permission status (Edit) to be able to submit this area.'));
      return box;
    }

    /** The contributor's photo of an approved, published area: loaded by its id from the access-checking function (the private bucket has no public address). Alt text is the caption, else a plain fallback. */
    /** The owner's own approved area (their local copy is what they tap): the public photo is not on the page, so it is read here with the owner's session (an <img> cannot send one). */
    function ownPhotoEl(view) {
      const fig = el('figure', 'area-photo-fig'); fig.dataset.photo = 'own';
      fig.append(el('small', 'area-hint', 'Loading the photo…'));
      const seq = ++ownSeq;
      submit.myAreaPhoto(view.area.submission.areaId).then(async (p) => {
        if (seq !== ownSeq) return;
        if (!p) { fig.replaceChildren(el('small', 'area-hint', 'No photo on the published version.')); return; }
        const r = await submit.backend.fetchPhoto?.(p.id);
        if (seq !== ownSeq) return;
        if (!(r?.data instanceof Blob)) { fig.replaceChildren(el('small', 'area-hint', 'The photo is not available.')); return; }
        if (ownUrl) URL.revokeObjectURL(ownUrl);
        ownUrl = URL.createObjectURL(r.data);
        const img = el('img', 'area-photo-img'); img.src = ownUrl; img.alt = photoAlt(view.area.name, p.caption); img.decoding = 'async';
        if (p.width && p.height) { img.width = p.width; img.height = p.height; }
        fig.replaceChildren(img);
        if (p.caption) fig.append(el('figcaption', '', p.caption));
      }).catch(() => { if (seq === ownSeq) fig.replaceChildren(el('small', 'area-hint', 'The photo could not be loaded.')); });
      return fig;
    }

    function photoEl(view) {
      // the owner's local copy of an approved area: read the photo with the owner's own session
      if (view.context === 'public-approved' && view.key === `area:${view.area.id}` && view.area.submission?.areaId) return ownPhotoEl(view);
      const p = view.photo, url = p ? photoUrl(p.id) : null;
      if (!p || !url) return null;
      const fig = el('figure', 'area-photo-fig'); fig.dataset.photo = p.id;
      const img = el('img', 'area-photo-img'); img.alt = photoAlt(view.area.name, p.caption); img.loading = 'lazy'; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
      if (p.width && p.height) { img.width = p.width; img.height = p.height; }
      img.addEventListener('error', () => { fig.replaceChildren(el('small', 'area-hint', 'The photo is not available.')); });
      img.src = url; fig.append(img);
      if (p.caption) fig.append(el('figcaption', '', p.caption));
      return fig;
    }

    function spotsEl(view) {
      const list = el('ul', 'area-spots-list'); list.setAttribute('aria-label', 'Pilot setup spots');
      if (!view.area.spots.length) { list.append(el('li', 'area-empty', 'No setup spots marked.')); return list; }
      for (const s of view.area.spots) {
        const li = el('li', ''), b = el('button', 'area-spot-item'); b.type = 'button'; b.dataset.spot = s.id;
        b.setAttribute('aria-label', `Show ${SPOT_LABELS[s.type] ?? SPOT_LABELS.other} on the map`);
        const ic = el('span', `area-spot-ic area-spot-${s.type in SPOT_ICONS ? s.type : 'other'}`); ic.innerHTML = SPOT_ICONS[s.type] ?? SPOT_ICONS.other; // constant markup
        const tx = el('span', 'area-spot-tx'); tx.append(el('strong', '', SPOT_LABELS[s.type] ?? SPOT_LABELS.other)); if (s.note) tx.append(el('small', '', s.note));
        b.append(ic, tx);
        b.addEventListener('click', () => layer.showSpot(view.area.id, s.id));
        li.append(b); list.append(li);
      }
      return list;
    }

    function bylineEl(by) {
      const p = el('p', 'area-byline'); p.dataset.byline = by.profileRow ? 'named' : 'text';
      if (by.profileRow) {
        const who = el('span', 'area-who'); who.append(avatarEl(by.profileRow.avatar, by.profileRow.display_name, 24), el('span', '', by.profileRow.display_name));
        p.append('Shared by ', profileTrigger(who, by.profileRow, 'Chose to be shown on approved community flying areas.'));
      } else p.textContent = by.text;
      return p;
    }

    render();
    return root;
  }

  // ---- the provider poi-ui's marker host asks (owns / build / latlngOf / onOpen / onClose / returnFocusTo) ----
  const provider = {
    owns: (key) => typeof key === 'string' && key.startsWith('area:'),
    build,
    latlngOf: (key) => { const v = current?.view?.key === key ? current.view : viewOf(key); return v ? { lat: v.centre[1], lng: v.centre[0] } : null; },
    onOpen(key) {
      const v = viewOf(key); if (!v) return;
      if (publicView_?.key === key) { layer.setExtra(publicView_.area); publicAreas?.skip(publicView_.area.id.slice(4)); } else { layer.setExtra(null); publicAreas?.skip(null); }
      layer.select(v.area.id);
      const live = [weatherId(v), ...store.list().map((a) => weatherId(privateView({ store, submit, ops }, a.id)))];
      mw.prune(live); elev.prune(live); // forget forecasts and elevations of deleted or reshaped areas
    },
    onClose() { layer.select(null); layer.setExtra(null); publicAreas?.skip(null); current = null; publicView_ = null; },
    returnFocusTo: () => document.querySelector('#areas-panel:not([hidden]) .area-item .btn') ?? null,
  };
  host.register(provider);

  /** Opens the details of a local area. */
  function open(id) {
    if (!store.get(id)) return false;
    publicView_ = null;
    host.open(`area:${id}`);
    return true;
  }
  /** Opens a public area from an already fetched record. Only an approved, published, valid record is accepted (adapter-public.js). Today: tests with fixtures. */
  function openPublic(record) {
    const v = publicView(record);
    if (!v) return false;
    publicView_ = v; host.open(v.key);
    return true;
  }
  /** Opens a public area from the public layer's view, at once from what was fetched for the viewport, then re-reads it from the server: a contributor's attribution change or an unpublication since the viewport was fetched shows up now. */
  function openPublicArea(pv) {
    if (!pv || !openPublic(pv.record)) return false;
    const id = pv.areaId, key = `area:pub-${id}`;
    publicAreas?.api.get(id).then((rec) => {
      if (host.id() !== key) return;
      if (!rec || !publicView(rec)) { publicAreas.forget(id); host.close(); toast('This community flying area is no longer published.'); return; }
      publicView_ = publicView(rec); layer.setExtra(publicView_.area); current?.render();
      if (rec.revision_id !== pv.record?.revision_id) publicAreas.invalidate(); // a replacement was published since the viewport was fetched: reload the layer
    }).catch(() => { /* offline: the details already shown stay */ });
    return true;
  }
  /**
   * Explorer: reads one area as it is published right now, calls beforeOpen (the Explore dialog steps aside), brings the whole area into view and opens the panel, which centres it
   * in the free part of the map. -> false when the area is no longer published (it is dropped from the public caches); throws when offline.
   */
  async function showPublicById(areaId, beforeOpen = () => {}) {
    const rec = await publicAreas?.api.get(areaId);
    const v = rec ? publicView(rec) : null;
    if (!v) { publicAreas?.forget(areaId); return false; }
    beforeOpen();
    const ring = v.area.geometry.coordinates[0], lats = ring.map((p) => p[1]), lngs = ring.map((p) => p[0]);
    map.fitBounds([[Math.min(...lats), Math.min(...lngs)], [Math.max(...lats), Math.max(...lngs)]], { maxZoom: 17, padding: [48, 48], animate: false });
    return openPublic(rec);
  }
  layer.setOnView((areaId) => { if (!open(areaId) && publicView_?.area.id === areaId) host.open(publicView_.key); });

  // keep the open panel current: an edit, a status change, a deletion
  const refresh = () => { if (current && current.view.key.startsWith('area:') && host.id() === current.view.key) current.render(); };
  store.onChange(refresh); submit.onChange(refresh);

  /** A tap on the map: opens the area under it. -> true when it did (the caller then leaves the tap alone). Never while drawing/editing; never for a tap on a control, popup or handle. */
  function handleMapClick(e) {
    if (isBusy()) return false;
    if (e.originalEvent?.target?.closest?.('.area-vtx, .area-spot, .leaflet-popup, .leaflet-control, .marker-host')) return false;
    const a = layer.areaAt(e.latlng.wrap());
    if (a) { if (host.id() !== `area:${a.id}`) open(a.id); return true; }
    if (publicView_ && host.id() === publicView_.key && pickArea([publicView_.area], e.latlng.lng, e.latlng.lat)) return true; // a tap inside the public area that is already open keeps it open
    const p = publicAreas?.areaAt(e.latlng.wrap()); // an approved public area (never a private draft), shown in the same panel
    if (!p) return false;
    if (host.id() !== `area:pub-${p.areaId}`) openPublicArea(p);
    return true;
  }
  return { open, openPublic, openPublicArea, showPublicById, close: () => host.close(), handleMapClick, isOpen: () => host.id()?.startsWith?.('area:') ?? false, id: () => host.id() };
}
