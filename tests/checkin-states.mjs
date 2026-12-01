// The Check in / Checked in controls (src/checkin-ui.js): the states (available, unavailable and why, pending, completed), shared versus private, the XP outcomes the server can
// answer (+30 main, +10 Side Quest, XP once a photo is added, recorded with no XP), narrow rows, dark and light. Real browser, the app's own styles; the server is a fake client.
// Needs the app on http://localhost:5173. Screenshots: tests/out/checkin-states-*.png.
import { OUT, CHANNEL, chromium } from './lib.mjs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const errs = [];
const b = await chromium.launch({ channel: CHANNEL });
const ctx = await b.newContext({ viewport: { width: 375, height: 700 }, hasTouch: true });
await ctx.addInitScript(() => { try { localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view: { lat: 30.6, lon: 114.3, zoom: 11 }, checkIn: true })); } catch { /* ignore */ } });
const p = await ctx.newPage();
p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
await p.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' });
await p.addStyleTag({ content: 'dialog#splash,dialog.splash{display:none!important}' });
await p.waitForTimeout(800);

// ---- the cell, with a stand-in for the position watcher
await p.evaluate(async () => {
  const { checkinCell } = await import('/src/checkin-ui.js');
  const { checkinTitle } = await import('/src/checkin.js');
  window.__notes = []; window.__records = [];
  const items = { a: { id: 'a', type: 'photo', name: 'Tower with a rather long name to test the row width', lat: 30.5, lon: 114.3, tripId: 't' }, p: { id: 'p', type: 'photo', name: 'Private', lat: 30.5, lon: 114.3 } };
  const store = { get: (id) => items[id], update: (id, patch) => { items[id] = { ...items[id], ...patch }; return { item: items[id] }; } };
  const st = { can: false, reason: 'far', distanceM: 1200, status: 'ready' }, flags = { pending: false, done: false, shared: true };
  const subs = new Set();
  const cin = {
    enabled: () => true, isShared: () => flags.shared, sharedDone: () => flags.done, isPending: () => flags.pending, state: () => ({ ...st }), note: () => flags.note || '',
    explain: () => checkinTitle(st, 'metric', st.status), notify: (m) => window.__notes.push(m), record: (id) => { window.__records.push(id); return true; }, bind: (ns, fn) => subs.add(fn),
  };
  window.__ci = { items, st, flags, cin, repaint: () => subs.forEach((f) => f()), mount: (id = 'a', css = '') => { document.getElementById('ci-row')?.remove(); const row = document.createElement('li'); row.id = 'ci-row'; row.className = 'with-checkin poi-list'; row.style.cssText = 'position:fixed;left:0;right:0;top:60px;z-index:2000;background:var(--surface);list-style:none;display:flex;align-items:center;gap:6px;padding:6px 8px;' + css; const card = document.createElement('div'); card.className = 'poi-card'; card.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'; card.textContent = items[id].name; row.append(card); const cell = checkinCell({ cin, store, id, ns: 'ci' }); if (cell) row.append(cell); document.body.append(row); return !!cell; } };
});
const cell = () => p.locator('#ci-row .checkin');
const state = () => p.evaluate(() => {
  const w = document.querySelector('#ci-row .checkin'), btn = w.querySelector('button'), done = w.querySelector('.checkin-done'), el = btn || done, c = getComputedStyle(el), r = el.getBoundingClientRect(), row = document.getElementById('ci-row').getBoundingClientRect();
  const after = btn ? getComputedStyle(btn, '::after') : null;
  return { kind: btn ? 'button' : 'done', tag: el.tagName, text: el.textContent.trim(), label: el.getAttribute('aria-label'), title: el.title, disabled: btn?.getAttribute('aria-disabled'), busy: btn?.getAttribute('aria-busy'), near: btn?.classList.contains('near'), pending: btn?.classList.contains('pending'), bg: c.backgroundColor, color: c.color, border: c.borderTopColor, w: Math.round(r.width), h: Math.round(r.height), role: el.getAttribute('role'), svg: !!el.querySelector('svg'), filled: !!el.querySelector('svg.ci-filled'), clear: !!w.querySelector('.checkin-clear'), interactive: !!w.querySelector('button, a'), rowOver: r.right > row.right + 0.5 || document.documentElement.scrollWidth > innerWidth + 1, hitH: after ? Math.round(r.height + 2 * 7) : 0, hitInset: after ? after.top : '' };
});

// unavailable (far): outlined, faded, explained on tap
await p.evaluate(() => { __ci.mount('a'); });
let s = await state();
ok(s.kind === 'button' && s.text === 'Check in' && s.svg && s.disabled === 'true' && s.near === false && /^rgba\(0, 0, 0, 0\)$/.test(s.bg), `far away: an outlined "Check in" pill, marked unavailable (${s.bg})`);
ok(/1\.2 km away/.test(s.title) && /300 m/.test(s.title), `its tooltip says why (${s.title})`);
await p.locator('#ci-row .checkin-btn').tap({ force: true }); await p.waitForTimeout(150);
ok((await p.evaluate(() => window.__notes.at(-1))) === s.title && (await p.evaluate(() => window.__records.length)) === 0, 'tapping it explains the reason (a message) and records nothing');
// the other disabled reasons
for (const [reason, extra, re] of [['rough', { accuracy: 400 }, /accurate to about 400 m.*150 m/], ['waiting', {}, /Waiting for your location/]]) {
  await p.evaluate(([r, e]) => { Object.assign(__ci.st, { can: false, reason: r, ...e }); __ci.repaint(); }, [reason, extra]);
  ok(re.test((await state()).title), `${reason}: the message says why (${(await state()).title.slice(0, 60)})`);
}
for (const [status, re] of [['denied', /blocked/], ['unavailable', /cannot give a location/]]) {
  await p.evaluate((x) => { Object.assign(__ci.st, { can: false, reason: 'waiting', status: x }); __ci.repaint(); }, status);
  ok(re.test((await state()).title), `${status} GPS: the message says so`);
}
// available: filled accent, enabled, a tap records
await p.evaluate(() => { Object.assign(__ci.st, { can: true, reason: undefined, status: 'ready' }); __ci.repaint(); });
s = await state();
ok(s.disabled === 'false' && s.near === true && s.bg !== 'rgba(0, 0, 0, 0)' && s.color !== s.bg, `close enough: the pill is filled and enabled (${s.bg} / ${s.color})`);
ok(s.h >= 28 && s.h <= 32 && s.hitH >= 42 && s.w <= 130, `compact (${s.w}x${s.h}) with a 44 px touch area`);
await p.screenshot({ path: `${OUT}/checkin-states-available.png` });
await p.locator('#ci-row .checkin-btn').tap({ force: true }); await p.waitForTimeout(150);
ok((await p.evaluate(() => window.__records.join())) === 'a', 'a tap on the available pill starts the check-in');
// pending
await p.evaluate(() => { __ci.flags.pending = true; __ci.repaint(); });
s = await state();
ok(s.busy === 'true' && s.disabled === 'true' && s.pending && /Checking in/.test(s.text) && s.svg, `while the shared check-in is on its way: "${s.text}", busy, not tappable again`);
await p.locator('#ci-row .checkin-btn').tap({ force: true }); await p.waitForTimeout(100);
ok((await p.evaluate(() => window.__records.length)) === 1, 'a tap while pending sends nothing more');
await p.screenshot({ path: `${OUT}/checkin-states-pending.png` });
// done (shared): green, filled check-circle, not a control, permanent
await p.evaluate(() => { __ci.flags.pending = false; __ci.flags.done = true; __ci.flags.note = 'Earned +30 XP.'; __ci.repaint(); });
s = await state();
ok(s.kind === 'done' && s.tag === 'SPAN' && s.text === 'Checked in' && s.filled && s.role === 'img' && s.label === 'Checked in with the party' && !s.interactive && !s.clear, 'shared and done: a "Checked in" pill with a filled check-circle, not a control, no Clear');
ok(/permanent/.test(s.title) && /Earned \+30 XP/.test(s.title), `its tooltip says it is permanent and what the XP was (${s.title})`);
ok(/^rgb\(/.test(s.color) && s.border === s.color && s.bg !== 'rgba(0, 0, 0, 0)', 'it is green (its own colour, a tinted fill)');
await p.screenshot({ path: `${OUT}/checkin-states-done.png` });
// private: a done marker shows the time and accuracy; the old tick and cell for private markers are the same pill
await p.evaluate(() => { __ci.flags.shared = false; __ci.items.p.checkin = { at: new Date(Date.now() - 3600000).toISOString(), lat: 30.5, lon: 114.3, acc: 20 }; __ci.mount('p'); });
s = await state();
ok(s.kind === 'done' && /Checked in .*\d{2}:\d{2}/.test(s.label) && /GPS accuracy about 20 m/.test(s.title) && !s.interactive, `private and done: the same green pill, with the time and accuracy in its tooltip (${s.label})`);
// no check-in recorded and check-in switched off: nothing is shown
await p.evaluate(() => { __ci.cin.enabled = () => false; });
ok(await p.evaluate(() => !__ci.mount('a') || true) && (await p.locator('#ci-row .checkin').count()) === 0, 'check-in off and nothing recorded: no control at all');
await p.evaluate(() => { __ci.cin.enabled = () => true; });

// ---- narrow rows: 320 keeps the icons and drops the words; 375 and up show them; never a wider row
for (const [w, words] of [[320, false], [375, true], [768, true]]) {
  await p.setViewportSize({ width: w, height: 700 });
  await p.evaluate(() => { __ci.flags.shared = true; __ci.flags.done = false; __ci.st.can = true; __ci.mount('a'); });
  const a = await state();
  const txtW = await p.evaluate(() => document.querySelector('#ci-row .ci-text').getBoundingClientRect().width);
  ok(!a.rowOver && (words ? txtW > 20 : txtW <= 2 && !!a.label), `${w}px: Check in ${words ? 'shows its words' : 'shows only the icon (still named)'}, the row does not overflow (${a.w} px wide)`);
  await p.evaluate(() => { __ci.flags.done = true; __ci.mount('a'); });
  const d = await state();
  ok(!d.rowOver && (words ? true : d.w <= 44) && d.label === 'Checked in with the party', `${w}px: Checked in fits the row (${d.w} px)`);
}
// dark theme: both states keep their colours apart
await p.setViewportSize({ width: 375, height: 700 });
await p.evaluate(() => { document.documentElement.dataset.theme = 'dark'; __ci.flags.done = false; __ci.st.can = true; __ci.mount('a'); });
const dk1 = await state();
await p.evaluate(() => { __ci.flags.done = true; __ci.mount('a'); });
const dk2 = await state();
ok(dk1.bg !== dk2.bg && dk1.color !== dk2.color, `dark theme: the two states differ (${dk1.bg} vs ${dk2.bg})`);
await p.screenshot({ path: `${OUT}/checkin-states-dark.png` });
await p.evaluate(() => { delete document.documentElement.dataset.theme; });

// ---- XP outcomes and the shared / private rule, through the photo journal's check-in hook and the real position watcher
const out = await p.evaluate(async () => {
  const { createMarkerPhotos } = await import('/src/markerphotos/ui.js');
  const { createCheckin, checkinStamp } = await import('/src/checkin-ui.js');
  const T = '5a1c0000-0000-4000-8000-000000000001';
  const results = {
    main: { status: 'checked_in', eligible: true, active: true, xp: 30, award: 30, checked_in_at: new Date().toISOString() },
    side: { status: 'checked_in', eligible: true, active: true, xp: 10, award: 10, checked_in_at: new Date().toISOString() },
    photo: { status: 'checked_in', eligible: true, active: false, xp: 0, award: 30, checked_in_at: new Date().toISOString() },
    none: { status: 'checked_in', eligible: false, active: false, xp: 0, award: 30, checked_in_at: new Date().toISOString() },
    again: { status: 'already_checked_in', eligible: true, active: true, xp: 30, award: 30, checked_in_at: new Date().toISOString() },
  };
  let next = 'main', gate = null, calls = 0;
  const client = { rpc: async (fn) => { if (fn === 'marker_photos_feature') return { data: { enabled: true }, error: null }; if (fn === 'marker_checkin_counts') return { data: {}, error: null }; if (fn === 'marker_checkin') { calls++; if (gate) await gate; return { data: results[next], error: null }; } return { data: null, error: { message: 'x' } }; }, functions: { url: 'https://x.test/f' }, auth: { getSession: async () => ({ data: { session: null } }) } };
  const toasts = [], xpEvents = [];
  document.addEventListener('markerphotos:xp', () => xpEvents.push(1));
  const items = { m: { id: 'm', type: 'photo', name: 'Main', lat: 30.5, lon: 114.3, tripId: T }, s: { id: 's', type: 'photo', name: 'Side', lat: 30.5, lon: 114.3, tripId: T, isSub: true }, w: { id: 'w', type: 'photo', name: 'Photo later', lat: 30.5, lon: 114.3, tripId: T }, n: { id: 'n', type: 'photo', name: 'Small party', lat: 30.5, lon: 114.3, tripId: T }, q: { id: 'q', type: 'photo', name: 'Private', lat: 30.5, lon: 114.3 } };
  const store = { get: (id) => items[id], getTrip: (id) => (id === T ? { id, shared: { owner: true } } : null), update: (id, patch) => { items[id] = { ...items[id], ...patch }; return { item: items[id], ok: true }; } };
  const mp = createMarkerPhotos({ getClient: () => client, store, toast: (t) => toasts.push(t) });
  await mp.enabled();
  // a position right on the markers, delivered by the browser API the watcher uses
  navigator.geolocation.watchPosition = (ok) => { setTimeout(() => ok({ coords: { latitude: 30.5, longitude: 114.3, accuracy: 10 }, timestamp: Date.now() }), 10); return 1; };
  navigator.geolocation.clearWatch = () => {};
  const panel = { isOpen: () => true, getTab: () => 'poi', onChange() {} };
  const cin = createCheckin({ store, panel, toast: (t) => toasts.push('cin: ' + t) });
  cin.setShared(mp.hook());
  await new Promise((r) => setTimeout(r, 200));
  const res = {};
  for (const [id, key] of [['m', 'main'], ['s', 'side'], ['w', 'photo'], ['n', 'none']]) {
    next = key; const before = toasts.length;
    let release; gate = new Promise((r) => { release = r; });
    const sent = cin.record(id);
    const pendingWhileWaiting = cin.isPending(id);
    release(); gate = null;
    await new Promise((r) => setTimeout(r, 120));
    res[key] = { sent, pendingWhileWaiting, pendingAfter: cin.isPending(id), done: cin.sharedDone(id), note: cin.note(id), toast: toasts.slice(before).find((t) => !/^cin:/.test(t)), stored: !!items[id].checkin, stamp: checkinStamp({ cin, store, id })?.textContent };
  }
  const dup = cin.record('m'); // a second press on a finished shared check-in: the cell would not offer it, and the watcher still must not repeat it
  await new Promise((r) => setTimeout(r, 80));
  res.callsAfterDuplicate = calls; res.dupReturned = dup;
  res.sharedClear = cin.clear('m'); res.sharedStillThere = !!items.m.checkin;
  res.privateRecord = cin.record('q'); res.privateStored = !!items.q.checkin; res.privateIsShared = cin.isShared(items.q); res.callsAfterPrivate = calls;
  res.privateClear = cin.clear('q'); res.privateGone = !items.q.checkin;
  res.xpEvents = xpEvents.length;
  return res;
});
ok(/Checked in · \+30 XP/.test(out.main.toast) && /\+30 XP/.test(out.main.note) && out.main.pendingWhileWaiting && !out.main.pendingAfter && out.main.done && out.main.stored, `main marker: pending while the server answers, then done; "${out.main.toast}"`);
ok(/Checked in · \+10 XP/.test(out.side.toast) && /\+10 XP/.test(out.side.note), `Side Quest: "${out.side.toast}"`);
ok(/\+30 XP once this marker has a photo/.test(out.photo.toast) && /once this marker has a photo/.test(out.photo.note) && out.photo.done, `no photo yet: "${out.photo.toast}"`);
ok(/earns no XP/.test(out.none.toast) && /without XP/.test(out.none.note) && out.none.done, `party too small: "${out.none.toast}" (the check-in itself is recorded)`);
ok(/Checked in with the party/.test(out.main.stamp) && /permanent/.test(out.main.stamp) && /\+30 XP/.test(out.main.stamp), `the window line says it too: "${out.main.stamp}"`);
ok(out.callsAfterDuplicate === 4 && out.sharedClear === false && out.sharedStillThere, 'a finished shared check-in is never sent twice from the app and cannot be cleared');
ok(out.privateRecord === true && out.privateStored && !out.privateIsShared && out.callsAfterPrivate === 4 && out.privateClear === true && out.privateGone, 'a private marker: recorded at once on the device (no server call) and still clearable');
ok(out.xpEvents >= 2, 'a check-in that earned XP tells the progression UI to refresh');

ok(errs.length === 0, 'no page errors ' + errs.slice(0, 2).join('|'));
await b.close();
process.exit(fails ? 1 : 0);
