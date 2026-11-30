// The Steam card (hours by simulator, the "?" help view) and the XP history dialog (height, sticky header, internal scroll, source context), drawn by the real modules with the real
// stylesheet in a small harness page served by the dev server: no Supabase project, no map, no region data. Checked at 320, 375 and 768 px in the light and the dark theme.
import { chromium, CHANNEL } from './lib.mjs';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);
const errs = [];

const HTML = `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="/src/styles.css"></head>
<body><div id="steam" style="padding:12px"></div><script type="module">
import { createSteamCard } from '/src/steam-ui.js';
import { openHistory } from '/src/progression-ui.js';
import { cleanHistory } from '/src/progression.js';
const APPS = [[410340, 'Liftoff®: FPV Drone Racing'], [1432320, 'Liftoff®: Micro Drones'], [2398030, 'FPV LOGIC'], [1682970, 'Uncrashed : FPV Drone Simulator'], [641780, 'The Drone Racing League Simulator'], [1881200, 'TRYP FPV: Drone Racer Simulator']];
window.scn = { steam: { enabled: true, linked: true, ever_linked: true, hours: 3, minutes_to_next: 20, last_synced_at: '2026-11-30T10:00:00Z', last_status: 'ok', xp_per_hour: 10 }, minutes: { 410340: 200, 1682970: 95 }, simsFail: false, apps: APPS, unlinked: 0, synced: 0 };
const client = { functions: { invoke: async () => ({ data: { status: 'ok', hours_added: 0 }, error: null }) }, rpc: async (fn) => {
  const s = window.scn;
  if (fn === 'my_steam') return { data: s.steam, error: null };
  if (fn === 'list_steam_apps') return { data: s.apps.map(([id, name]) => ({ app_id: id, name })), error: null };
  if (fn === 'my_steam_apps') return s.simsFail ? { data: null, error: { message: 'down' } } : { data: s.apps.map(([id, name]) => ({ app_id: id, name, minutes: s.minutes[id] ?? 0 })), error: null };
  if (fn === 'unlink_steam') { s.unlinked++; return { data: { status: 'unlinked' }, error: null }; }
  return { data: null, error: { message: 'unexpected ' + fn } };
} };
window.card = createSteamCard({ client }); window.card.mount(document.getElementById('steam')); window.card.reload();
window.openHistory = (n) => { const items = []; for (let i = n; i >= 1; i--) items.push(i === n ? { id: i, amount: 10, source: 'sim', created_at: '2026-11-29T10:00:00Z', context: { names: ['Liftoff®: FPV Drone Racing', 'Uncrashed : FPV Drone Simulator'] } } : i === n - 1 ? { id: i, amount: 50, source: 'attendance', created_at: '2026-11-28T10:00:00Z', context: { names: ['Sunday freestyle at the quarry'] } } : i === n - 2 ? { id: i, amount: 10, source: 'sim', created_at: '2026-11-27T10:00:00Z', context: { names: [] } } : { id: i, amount: 10, source: 'sim', created_at: '2026-11-01T10:00:00Z' });
  openHistory({ api: { history: async () => cleanHistory({ items, next: null }) } }); };
window.ready = true;
</script></body></html>`;

const b = await chromium.launch({ channel: CHANNEL });
async function open(w, h, theme) {
  const ctx = await b.newContext({ viewport: { width: w, height: h } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await p.route('http://localhost:5173/__ux', (r) => r.fulfill({ contentType: 'text/html', body: HTML }));
  await p.goto('http://localhost:5173/__ux');
  await p.waitForFunction(() => window.ready === true);
  await p.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
  await p.waitForSelector('.steam-card[data-status=ready]', { timeout: 5000 });
  return { ctx, p };
}
const card = '.steam-card';
const noOverflow = (p, sel) => p.evaluate((s) => { const e = document.querySelector(s); return e.scrollWidth <= e.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1; }, sel);

// ---------- the Steam card, linked
{
  const { ctx, p } = await open(375, 700, 'light');
  ok(await p.locator(card + ' .steam-help-btn').count() === 1 && await p.locator(card + ' .steam-help-btn').getAttribute('aria-label') === 'How Steam playtime works', 'a small "?" button with an accessible name sits beside the Steam heading');
  const box = await p.locator(card + ' .steam-help-btn').boundingBox();
  ok(box.width >= 32 && box.height >= 32, 'and is at least 32 px square');
  ok(await p.locator(card + ' .steam-sims').evaluate((d) => d.open) === false && /Hours by simulator/.test(await p.textContent(card + ' .steam-sims summary')), '"Hours by simulator" is collapsed by default');
  await p.click(card + ' .steam-sims summary');
  const rows = await p.$$eval(card + ' .steam-sim-list li', (ls) => ls.map((l) => [l.dataset.app, l.querySelector('.steam-sim-hours').textContent]));
  ok(rows.length === 6 && rows.find((r) => r[0] === '410340')[1] === '3.3 h' && rows.find((r) => r[0] === '1682970')[1] === '1.6 h' && rows.find((r) => r[0] === '641780')[1] === 'none', 'every simulator is listed with its recorded hours; unplayed ones say "none"');
  ok(await p.textContent(card + ' .steam-recorded') === '4.9 h' && /3 hours/.test(await p.textContent(card + ' .steam-credited')) && /Recorded by Steam/.test(await p.textContent(card + ' .steam-sim-sum')) && /Credited as XP/.test(await p.textContent(card + ' .steam-sim-sum')), 'recorded hours and XP-credited hours are shown separately');

  // help view
  await p.click(card + ' .steam-help-btn');
  ok(await p.locator(card).getAttribute('data-view') === 'help' && await p.locator(card + ' .steam-help').count() === 1 && await p.locator(card + ' [data-act=sync]').count() === 0, 'the "?" switches the card to the help view');
  ok(await p.evaluate(() => document.activeElement?.id === 'steam-title'), 'focus moves to the help title');
  const helpApps = await p.$$eval(card + ' .steam-help-apps li', (ls) => ls.map((l) => l.textContent));
  const expected = await p.evaluate(() => window.scn.apps.map((a) => a[1]));
  ok(JSON.stringify([...helpApps].sort()) === JSON.stringify([...expected].sort()), 'the help lists the simulators the application configuration returns (list_steam_apps), not a copy');
  const txt = await p.textContent(card + ' .steam-help');
  ok(/10 XP for every completed hour/.test(txt) && /about once a day/.test(txt) && /Game details/.test(txt) && /Unlinking keeps the XP/.test(txt), 'it explains XP, synchronisation and the limits');
  await p.evaluate(() => { window.scn.apps = window.scn.apps.concat([[1, 'New Sim']]); });
  await p.click(card + ' [data-act=help-back]');
  ok(await p.locator(card).getAttribute('data-view') === 'card' && await p.locator(card + ' [data-act=sync]').count() === 1 && await p.locator(card + ' [data-act=unlink]').count() === 1, 'Back restores the card with Sync and Unlink');
  ok(await p.locator(card + ' .steam-sims').evaluate((d) => d.open) === true && /1 hour|3 hours/.test(await p.textContent(card)) && await p.evaluate(() => document.activeElement?.classList.contains('steam-help-btn')), 'the disclosure stays open, the account state is kept and focus returns to the "?"');
  // keyboard
  await p.keyboard.press('Enter');
  ok(await p.locator(card).getAttribute('data-view') === 'help', 'Enter on the focused "?" opens the help');
  await p.keyboard.press('Tab');
  ok(await p.evaluate(() => document.activeElement?.dataset?.act === 'help-back'), 'Tab reaches Back');
  await p.keyboard.press('Space');
  ok(await p.locator(card).getAttribute('data-view') === 'card', 'Space on Back returns to the card');
  await ctx.close();
}

// ---------- states: private, no playtime, hours unavailable, not linked, switched off
{
  const { ctx, p } = await open(375, 700, 'light');
  await p.evaluate(async () => { window.scn.steam.last_status = 'private'; window.scn.minutes = {}; await window.card.reload(); });
  await p.waitForSelector(card + ' .steam-sims');
  await p.click(card + ' .steam-sims summary');
  ok(/private/.test(await p.textContent(card + ' .steam-sims')) && /No playtime is recorded/.test(await p.textContent(card + ' .steam-sims')) && /none/.test(await p.textContent(card + ' .steam-sim-recorded, .steam-recorded')), 'a private profile and zero hours are said plainly');
  await p.evaluate(async () => { window.scn.simsFail = true; await window.card.reload(); });
  await p.waitForSelector(card + ' .steam-sims');
  ok(/unavailable/.test(await p.textContent(card + ' .steam-sims')) && await p.locator(card + ' [data-act=sync]').count() === 1, 'if the per-simulator call fails the rest of the card still works');
  await p.evaluate(async () => { window.scn.steam = { enabled: true, linked: false }; await window.card.reload(); });
  await p.waitForSelector(card + '[data-state=unlinked]');
  ok(await p.locator(card + ' .steam-help-btn').count() === 1 && await p.locator(card + ' .steam-sims').count() === 0, 'not linked: help is available, no hours disclosure');
  await p.evaluate(async () => { window.scn.steam = { enabled: false }; await window.card.reload(); });
  await p.waitForSelector(card + '[data-state=disabled]');
  ok(await p.locator(card + ' .steam-help-btn').count() === 1, 'switched off: help is still available');
  await ctx.close();
}

// ---------- layouts and the XP history dialog at three widths, both themes
for (const [w, h] of [[320, 568], [375, 667], [768, 1024]]) for (const theme of ['light', 'dark']) {
  const tag = `${w}px ${theme}`;
  const { ctx, p } = await open(w, h, theme);
  await p.click(card + ' .steam-sims summary');
  ok(await noOverflow(p, card), `${tag}: Steam card (with the disclosure open) does not overflow sideways`);
  await p.click(card + ' .steam-help-btn');
  ok(await noOverflow(p, card), `${tag}: help view does not overflow sideways`);
  await p.click(card + ' [data-act=help-back]');

  const y0 = await p.evaluate(() => window.scrollY);
  await p.evaluate(() => window.openHistory(40));
  await p.waitForSelector('#prog-dialog .prog-hist-row');
  const g = await p.evaluate(() => { const d = document.getElementById('prog-dialog'), r = d.getBoundingClientRect(), body = d.querySelector('.prog-body'), head = d.querySelector('.prog-head-bar'); return { top: r.top, bottom: r.bottom, h: r.height, vh: window.innerHeight, bodyScrolls: body.scrollHeight > body.clientHeight, headTop: head.getBoundingClientRect().top, scroll: getComputedStyle(body).overscrollBehaviorY, padB: getComputedStyle(body).paddingBottom }; });
  ok(g.h <= g.vh * 0.76 && g.h >= g.vh * 0.5, `${tag}: dialog is ${Math.round(g.h / g.vh * 100)}% of the viewport (target 70 to 75%)`);
  ok(g.bodyScrolls && g.scroll === 'contain', `${tag}: the list scrolls inside the dialog and does not chain to the page`);
  await p.evaluate(() => { const b = document.querySelector('#prog-dialog .prog-body'); b.scrollTop = b.scrollHeight; });
  const after = await p.evaluate(() => { const d = document.getElementById('prog-dialog'), b = d.querySelector('.prog-body'), rows = b.querySelectorAll('.prog-hist-row'), last = rows[rows.length - 1].getBoundingClientRect(), br = b.getBoundingClientRect(), cl = d.querySelector('.prog-close').getBoundingClientRect(), dr = d.getBoundingClientRect(); return { lastBottom: last.bottom, bodyBottom: br.bottom, closeVisible: cl.top >= dr.top && cl.bottom <= dr.bottom && cl.height > 0, dialogBottomInView: dr.bottom <= window.innerHeight, pageScrolled: window.scrollY }; });
  ok(after.lastBottom <= after.bodyBottom + 0.5 && after.closeVisible && after.dialogBottomInView && after.pageScrolled === y0, `${tag}: after scrolling to the end the last entry is not clipped, Close stays in view and the page did not move`);
  if (w === 375 && theme === 'light') {
    const lis = await p.$$eval('#prog-dialog .prog-hist-row', (ls) => ls.slice(0, 3).map((l) => l.innerText.replace(/\n+/g, ' | ')));
    ok(/Simulator playtime.*Liftoff.*Uncrashed/.test(lis[0]) && /Flight session attended.*Sunday freestyle at the quarry/.test(lis[1]), 'simulator rows name the simulators and session rows name the session: ' + lis.slice(0, 2).join(' || '));
    ok(/Simulator playtime/.test(lis[2]) && !/synced from/.test(lis[2]), 'a row with no attribution gets the generic description only');
    ok(await p.locator('#prog-dialog .prog-close').getAttribute('aria-label') === 'Close XP history', 'Close has an accessible name');
    await p.focus('#prog-dialog .prog-close'); await p.keyboard.press('Enter');
    ok(await p.evaluate(() => !document.getElementById('prog-dialog').open), 'Close works from the keyboard');
  }
  await ctx.close();
}
ok(errs.length === 0, 'no console or page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' / ') : ''));
await b.close();
