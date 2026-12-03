// A straight leg of thousands of kilometres on a day's chain (the flight in from another country, then a hotel and streets in the city): selecting a stop of that day must not
// make the map work on the leg's whole length in pixels. The structure is the one observed on a real itinerary (Singapore airport, Wuhan airport, check-in hotel, two streets,
// the last stop with no stored order after a Side Quest was made a main stop); the coordinates are the public airport and street positions, nothing private.
import { chromium, CHANNEL, MW } from './lib.mjs';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);
const errs = [];
const D = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10), D2 = new Date(Date.now() + 8 * 86400000).toISOString().slice(0, 10);
const trips = [{ id: 't1', name: 'Wuhan', startDate: D, endDate: D2, description: '', color: '#e91e63', created: '2026-01-01T00:00:00.000Z' }];
const mk = (id, name, lat, lon, extra = {}) => ({ id, type: 'photo', name, note: '', lat, lon, created: `2026-11-01T00:00:0${id.length}.000Z`, ...extra });
const items = [
  mk('a1', 'Changi', 1.362714, 103.989526, { tripId: 't1', date: D, order: 1, type: 'airport' }),
  mk('a2', 'Tianhe', 30.775663, 114.217115, { tripId: 't1', date: D, order: 2, type: 'airport' }),
  mk('h', 'Stay', 30.592124, 114.256064, { tripId: 't1', date: D, endDate: D2, order: 3, type: 'hotel' }),
  mk('s1', 'Jianghan Road', 30.585245, 114.283628, { tripId: 't1', date: D, order: 4 }),
  mk('s2', 'Night street', 30.578129, 114.283734, { tripId: 't1', date: D }), // no stored order: the fifth stop
];
const b = await chromium.launch({ channel: CHANNEL });
const ctx = await b.newContext({ viewport: { width: 1300, height: 900 } });
await ctx.addInitScript(([po, tr, z]) => {
  if (sessionStorage.__seeded) return; sessionStorage.__seeded = '1';
  localStorage.setItem('uavzones.v1.pois', JSON.stringify({ v: 1, items: po })); localStorage.setItem('uavzones.v1.trips', JSON.stringify({ v: 1, trips: tr }));
  localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view: { lat: 30.578, lon: 114.2837, zoom: z }, basemap: 'osm', markerDetails: false }));
}, [items, trips, 15]);
const p = await ctx.newPage();
p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
await p.goto('http://localhost:5173/', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200);
await p.click('#panel-close'); await p.waitForTimeout(250);
const reach = () => p.$$eval('path.route-band, path.route-case', (e) => e.reduce((m, x) => Math.max(m, ...((x.getAttribute('d') || '').match(/-?\d+\.?\d*/g) || [0]).map((n) => Math.abs(+n))), 0));
await p.evaluate(() => { window.__lt = []; new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__lt.push(e.duration))).observe({ entryTypes: ['longtask'] }); });

await p.locator('.leaflet-marker-icon[title="Night street"]').first().click(); await p.waitForSelector('path.route-band', { timeout: 10000 }); await p.waitForTimeout(600);
const bands = await p.$$eval('path.route-band', (e) => e.length);
ok(bands === 3, 'the legs near the view are drawn (hotel, street, street); the flight leg ends 20 km away, so none of it is on screen: ' + bands);
ok(await reach() < 20000, 'no band or case path reaches far past the view (largest coordinate ' + Math.round(await reach()) + ' px, not millions)');

// zoom in to street level: the cost used to double with every level
for (let i = 0; i < 3; i++) { await p.click('.leaflet-control-zoom-in'); await p.waitForTimeout(500); }
const reach2 = await reach();
ok(reach2 < 20000, 'three zoom levels closer the paths are still window-sized (' + Math.round(reach2) + ' px)');
const longTasks = await p.evaluate(() => window.__lt.filter((d) => d > 100).length);
ok(longTasks === 0, 'no main-thread task over 100 ms while selecting and zooming (' + longTasks + ')');
ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
await b.close();
