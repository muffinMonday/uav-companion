import L from 'leaflet';
import { checkPoint, describeCheck } from '../pointcheck.js';
import { weatherButton, getWindLimit } from '../weather.js';
import { mapLinkIcons } from '../maplinks-ui.js';
import { toolBar, tile, statsGrid, rainBlock, el } from '../cards.js';
import { weatherCarousel, forgetWeatherPage } from '../weather-carousel.js';
import { loadPointWeather } from '../pointweather.js';
import { rainOutlook, formatWhen } from '../markerweather.js';
import { onPopupSwipe } from '../swipe.js';
import { centreOn, popupWidths, pointCheckLayout } from '../view.js';
import { getPrivacy } from '../privacy.js';
import { lookupElevation } from '../elevation.js';

/**
 * The point-check popup shared by map clicks, searches, flying-area pins and the location button.
 * `addAt(latlng, label, opts)` saves a spot as a marker; it is called late, so the POI module may be created after this one.
 * Returns { showCheck, showWeather }.
 */
export function createPointCheckUI({ map, panel, weather, addAt, isHome = () => false }) {
  let checkSeq = 0; // the newest point check: a forecast that arrives for an older one (another point chosen, the window closed) is dropped
  function showWeather(lat, lon, label) {
    panel.closeIfPhone(); // the bottom sheet would sit on top of the forecast card
    weather.show(lat, lon, label);
  }
  const f = (v, dp) => (v === null || v === undefined ? '–' : v.toFixed(dp));
  /** Writes the forecast of a checked point into its tiles and rain page, or the reason there is none. Does nothing for a check that is no longer the newest. */
  function fillWeather({ wx, rain, note, content, latlng, seq, onResize }) {
    const unavailable = (why, rainWhy = 'Rain forecast unavailable right now.') => {
      for (const k of ['temp', 'wind', 'gust']) wx[k].querySelector('.v').textContent = '–';
      rain.replaceChildren(el('div', 'rain rain-empty', rainWhy)); note.textContent = why; onResize?.();
    };
    if (isHome(latlng.lat, latlng.lng)) { // the Home marker is the traveller's residence: never sent to a weather service automatically
      unavailable('Your Home location is never sent to a weather service automatically. Show weather here opens a forecast.', 'Use Show weather here for a forecast.'); return;
    }
    loadPointWeather(latlng.lat, latlng.lng).then((e) => {
      if (seq !== checkSeq || !content.isConnected) return; // another point was chosen, or the window closed
      if (!e) { unavailable('Automatic weather is off.'); return; }
      const limit = getWindLimit(), over = limit !== null && e.gust !== null && e.gust > limit;
      wx.temp.querySelector('.v').textContent = e.temp === null ? '–' : `${f(e.temp, 1)} °C`;
      wx.wind.querySelector('.v').textContent = e.wind === null ? '–' : `${f(e.wind, 1)} m/s`;
      wx.gust.querySelector('.v').textContent = e.gust === null ? '–' : `${f(e.gust, 1)} m/s`;
      wx.gust.classList.toggle('over', over);
      const outlook = rainOutlook(e);
      rain.replaceChildren(outlook ? rainBlock(outlook) : el('div', 'rain rain-empty', 'No rain forecast for this place.'));
      const lines = [];
      if (e.sd !== null && e.sd >= 0.01) lines.push(`❄ ${Math.round(e.sd * 100)} cm of snow on the ground`);
      if (e.temp !== null && e.temp <= 5) lines.push('Cold: batteries lose capacity and flight time');
      lines.push(`Next ${e.n} h · updated ${formatWhen(e.t)} · forecast from ${e.start} local time there`);
      note.textContent = lines.join(' · ');
      onResize?.();
    }).catch((err) => {
      if (seq !== checkSeq || !content.isConnected) return;
      unavailable(err?.message === 'busy' ? 'The weather service is busy. Try again in a minute.' : 'Weather unavailable right now.');
    });
  }
  /** Adds what the privacy settings allow to a point-check popup: ground elevation, the weather of the exact point, and the weather button. `seq` identifies this check. */
  function decorate(content, latlng, label, onResize, extras = {}, seq = 0) {
    // ground elevation and the weather tiles share the marker window's carousel. With automatic weather on, the forecast of the exact checked point is requested (once per place:
    // pointweather.js caches and shares requests) and written into the tiles and the rain page in place, so the window is never rebuilt and keeps its scroll position.
    const priv = getPrivacy();
    if (priv.fetchAltitude || priv.autoWeather) {
      const key = `${latlng.lat.toFixed(5)},${latlng.lng.toFixed(5)}`;
      forgetWeatherPage(key);
      const t = priv.fetchAltitude ? tile('elev', 'Elevation', '…') : null;
      const wx = priv.autoWeather ? { temp: tile('temp', 'Avg temp', '…'), wind: tile('wind', 'Avg wind', '…'), gust: tile('gust', 'Peak gust', '…') } : null;
      const tiles = [t, ...(wx ? [wx.temp, wx.wind, wx.gust] : [])].filter(Boolean);
      const box = document.createElement('div');
      box.className = 'stats-wrap';
      const grid = statsGrid(tiles);
      let rain = null, note = null;
      if (wx) {
        rain = el('div', 'rain-slot'); rain.append(el('div', 'rain rain-empty', 'Rain forecast loading…'));
        // no onPage: the pages have one fixed height, so turning one needs no resize (a popup.update() here would reset the window's scroll position)
        box.append(weatherCarousel({ key, pages: [{ label: 'Conditions', node: grid }, { label: 'Rain forecast', node: rain }] }));
        note = el('small', 'stats-note', 'Loading the forecast for this point…'); box.append(note);
      } else box.append(grid);
      content.insertBefore(box, content.querySelector('.disclaimer'));
      if (t) {
        const set = (text) => { t.querySelector('.v').textContent = text; onResize?.(); };
        lookupElevation(latlng.lat, latlng.lng).then((m) => set(m === null ? '–' : `${Math.round(m)} m`)).catch(() => set('–'));
      }
      if (wx) fillWeather({ wx, rain, note, content, latlng, seq, onResize });
    }
    content.append(weatherButton(() => { map.closePopup(); showWeather(latlng.lat, latlng.lng, label); }));
    // the map-app icons sit right after the title (or, with no title, a line of coordinates)
    let sub = content.querySelector('.pop-sub');
    if (!sub) { sub = document.createElement('div'); sub.className = 'pop-sub'; sub.textContent = `${latlng.lat.toFixed(5)}, ${latlng.lng.toFixed(5)}`; content.querySelector('.pop-bar')?.after(sub); }
    sub.classList.add('has-icons');
    sub.append(mapLinkIcons({ lat: latlng.lat, lon: latlng.lng, name: label }));
    if (extras.official) { // the region's own authoritative map (Singapore: OneMap), in a new tab
      const a = document.createElement('a');
      a.className = 'btn small maplink official-link'; a.href = extras.official.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = extras.official.label;
      content.append(a);
    }
    // save the spot as a marker (a searched spot also has a pin that can be removed): icons in the bar at the top
    const tools = [{ icon: 'pin', label: 'Add as marker', onClick: () => setTimeout(() => { map.closePopup(); extras.onAdded?.(); addAt(latlng, label); }, 0) },
      { icon: 'flag', label: 'Add as Side Quest', onClick: () => setTimeout(() => { map.closePopup(); extras.onAdded?.(); addAt(latlng, label, { sub: true }); }, 0) }];
    if (extras.onRemovePin) tools.push({ icon: 'unpin', label: 'Remove pin', onClick: () => setTimeout(() => { map.closePopup(); extras.onRemovePin(); }, 0) });
    content.prepend(toolBar({ caption: 'Point check', tools }));
    return content;
  }

  // Point check popup shared by map clicks and the location pin
  // opts: offsetY (how far above the spot the window starts: a pin is in the way), zoom (to zoom to), onRemovePin, onAdded
  async function showCheck(latlng, title, opts = {}) {
    const seq = ++checkSeq, offsetY = opts.offsetY ?? 0;
    const phone = () => window.innerWidth <= 520;
    let layout = pointCheckLayout(map, offsetY); // where the spot sits and how tall the window may be, from the visible viewport
    centreOn(map, latlng, { zoom: opts.zoom, low: layout.low }); // the spot is placed at once, before the check has read its tile
    const res = await checkPoint(latlng.lat, latlng.lng);
    if (seq !== checkSeq) return; // a newer check started while this one was reading its tile
    // a window taller than the room above the spot scrolls inside instead of pushing the map around
    const { minWidth, maxWidth } = popupWidths(window.innerWidth);
    layout = pointCheckLayout(map, offsetY);
    const popup = L.popup({ maxWidth, minWidth, offset: [0, offsetY], autoPan: false, closeOnClick: false, maxHeight: layout.maxHeight }).setLatLng(latlng);
    // Leaflet's update() measures the window again, which also resets its scroll position (it clears the height before putting it back). It is therefore only called when the
    // size really changed, and the scroll position is put back afterwards. Turning the weather pages never comes here.
    let lastSize = '';
    const scroller = () => popup.getElement()?.querySelector('.leaflet-popup-content');
    // The point sits only as low as the window needs (view.js pointCheckLayout). When the measured content turns out taller than planned, and there is room, the spot moves down
    // once to make room instead of scrolling the window.
    const fit = (c) => {
      if (c.scrollHeight <= layout.maxHeight + 1 || layout.low >= layout.lowMax - 0.002) return;
      layout = pointCheckLayout(map, offsetY, c.scrollHeight);
      popup.options.maxHeight = layout.maxHeight;
      centreOn(map, latlng, { animate: false, low: layout.low });
    };
    const resize = ({ force = false } = {}) => {
      const c = scroller();
      if (!c || !popup.isOpen()) return;
      const size = `${c.offsetWidth}x${c.scrollHeight}`;
      if (!force && size === lastSize) return;
      fit(c);
      const top = c.scrollTop;
      popup.update();
      c.scrollTop = top;
      lastSize = `${c.offsetWidth}x${c.scrollHeight}`;
    };
    const content = decorate(describeCheck(res, title, opts.note), latlng, title, () => resize(), { ...opts, official: res.region?.officialMap }, seq);
    popup.setContent(content).openOn(map);
    resize({ force: true }); // measured now: the spot moves down if the window turned out taller than planned
    // opening or closing "What does this mean?" changes the height: Leaflet measures again, so a taller window scrolls inside instead of running off the screen
    content.addEventListener('toggle', () => resize({ force: true }), true);
    // on a phone the window is wide enough to run under the map buttons and the rail (its own close button would be covered): they step aside while it is open
    const paintPhone = () => document.body.classList.toggle('pc-open', phone());
    paintPhone(); popup.once('remove', () => document.body.classList.remove('pc-open'));
    // the viewport changed (resize, rotation, folding or unfolding, the keyboard): size the window again and, only if the spot has drifted, put it back where it belongs
    let timer = 0;
    const relayout = () => { // a short debounce: the map and the navigation bar adapt to the new size first, and rotation fires several events
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!popup.isOpen()) return;
        map.invalidateSize({ animate: false });
        layout = pointCheckLayout(map, offsetY, scroller()?.scrollHeight || undefined);
        const w = popupWidths(window.innerWidth);
        Object.assign(popup.options, { maxHeight: layout.maxHeight, minWidth: w.minWidth, maxWidth: w.maxWidth });
        paintPhone();
        const pt = map.latLngToContainerPoint(latlng), want = layout.low * map.getSize().y;
        if (Math.abs(pt.y - want) > 6 || pt.x < 0 || pt.x > map.getSize().x) centreOn(map, latlng, { animate: false, low: layout.low });
        resize({ force: true });
      }, 120);
    };
    window.addEventListener('resize', relayout); window.addEventListener('orientationchange', relayout);
    window.visualViewport?.addEventListener('resize', relayout);
    popup.once('remove', () => { clearTimeout(timer); window.removeEventListener('resize', relayout); window.removeEventListener('orientationchange', relayout); window.visualViewport?.removeEventListener('resize', relayout); });
    // swipe left or right anywhere, or up or down from the top bar or the bottom row (the weather button or the official map link)
    onPopupSwipe(content, { close: () => popup.close(), borders: (t, root) => !!t.closest('.pop-bar') || !!root.lastElementChild?.contains(t) });
  }

  return { showCheck, showWeather };
}
