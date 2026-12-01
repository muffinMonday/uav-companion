import L from 'leaflet';
import { checkPoint, describeCheck } from '../pointcheck.js';
import { weatherButton } from '../weather.js';
import { mapLinkIcons } from '../maplinks-ui.js';
import { toolBar, tile } from '../cards.js';
import { weatherBlock, forgetWeatherPage } from '../weather-carousel.js';
import { onPopupSwipe } from '../swipe.js';
import { centreOn, popupMaxHeight, popupWidths, pointLow, POINT_TOP } from '../view.js';
import { getPrivacy } from '../privacy.js';
import { lookupElevation } from '../elevation.js';

/**
 * The point-check popup shared by map clicks, searches, flying-area pins and the location button.
 * `addAt(latlng, label, opts)` saves a spot as a marker; it is called late, so the POI module may be created after this one.
 * Returns { showCheck, showWeather }.
 */
export function createPointCheckUI({ map, panel, weather, addAt }) {
  function showWeather(lat, lon, label) {
    panel.closeIfPhone(); // the bottom sheet would sit on top of the forecast card
    weather.show(lat, lon, label);
  }
  /** Adds what the privacy settings allow to a point-check popup: ground elevation, and the weather button. */
  function decorate(content, latlng, label, onResize, extras = {}) {
    // ground elevation and the weather tiles share the marker window's carousel. Weather is only ever requested for saved markers or by Show weather here (privacy text),
    // so a checked point has no forecast of its own: its weather tiles say so and the button below loads the full forecast.
    const priv = getPrivacy();
    if (priv.fetchAltitude || priv.autoWeather) {
      const key = `${latlng.lat.toFixed(5)},${latlng.lng.toFixed(5)}`;
      forgetWeatherPage(key);
      const t = priv.fetchAltitude ? tile('elev', 'Elevation', '…') : null;
      const tiles = [t, ...(priv.autoWeather ? [tile('temp', 'Avg temp', '–'), tile('wind', 'Avg wind', '–'), tile('gust', 'Peak gust', '–')] : [])].filter(Boolean);
      const box = document.createElement('div');
      box.className = 'stats-wrap';
      box.append(weatherBlock({ key, tiles, withRain: priv.autoWeather, rainNote: 'The hourly rain chance comes with Show weather here.', onPage: () => onResize?.() }));
      if (priv.autoWeather) { const n = document.createElement('small'); n.className = 'stats-note'; n.textContent = 'No forecast is loaded for a checked point. Show weather here opens it.'; box.append(n); }
      content.insertBefore(box, content.querySelector('.disclaimer'));
      if (t) {
        const set = (text) => { t.querySelector('.v').textContent = text; onResize?.(); };
        lookupElevation(latlng.lat, latlng.lng).then((m) => set(m === null ? '–' : `${Math.round(m)} m`)).catch(() => set('–'));
      }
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
    const offsetY = opts.offsetY ?? 0;
    const phone = window.innerWidth <= 520, low = phone ? pointLow(map) : 0.5; // on a phone the spot sits low on the map, so the window has more room above it
    centreOn(map, latlng, { zoom: opts.zoom, low }); // the spot is placed at once, before the check has read its tile
    const res = await checkPoint(latlng.lat, latlng.lng);
    // a window too tall to fit above the spot scrolls inside instead of pushing the map around
    const { minWidth, maxWidth } = popupWidths(window.innerWidth);
    const popup = L.popup({ maxWidth, minWidth, offset: [0, offsetY], autoPan: false, closeOnClick: false, maxHeight: popupMaxHeight(map, offsetY, low, phone ? POINT_TOP : 64) }).setLatLng(latlng);
    const content = decorate(describeCheck(res, title, opts.note), latlng, title, () => popup.update(), { ...opts, official: res.region?.officialMap });
    popup.setContent(content).openOn(map);
    // opening or closing "What does this mean?" changes the height: Leaflet measures again, so a taller window scrolls inside instead of running off the screen
    content.addEventListener('toggle', () => popup.update(), true);
    // on a phone the window is wide enough to run under the map buttons and the rail (its own close button would be covered): they step aside while it is open
    if (phone) { document.body.classList.add('pc-open'); popup.once('remove', () => document.body.classList.remove('pc-open')); }
    // swipe left or right anywhere, or up or down from the top bar or the bottom row (the weather button or the official map link)
    onPopupSwipe(content, { close: () => popup.close(), borders: (t, root) => !!t.closest('.pop-bar') || !!root.lastElementChild?.contains(t) });
  }

  return { showCheck, showWeather };
}
