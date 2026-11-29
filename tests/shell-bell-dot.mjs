// The unread dot on the new shell's Activity bell (src/shell/nav.js + src/notifications.js), desktop and phone. Starts its own VITE_NEW_SHELL dev server.
// The page's real shell is removed and a second one is built with a stub panel and a real notification feed, so no sign-in or database is needed.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { CHANNEL, chromium, ROOT } from './lib.mjs';

let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const VITE = path.join(ROOT, 'node_modules/vite/bin/vite.js');
const env = { ...process.env, VITE_NEW_SHELL: '1' };
const child = spawn(process.execPath, [VITE, '--port', '5208', '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('vite did not start')), 60000); child.stdout.on('data', (d) => { if (/Local:|ready in/i.test(String(d))) { clearTimeout(t); res(); } }); });
const b = await chromium.launch({ channel: CHANNEL, headless: true });
const errs = [];

async function run(label, viewport) {
  const ctx = await b.newContext({ viewport });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(`${label}: ${e.message}`));
  await p.goto('http://127.0.0.1:5208/', { waitUntil: 'networkidle' });
  await p.waitForTimeout(500);
  const setup = await p.evaluate(async () => {
    document.getElementById('shell-nav')?.remove(); document.getElementById('shell-topbar')?.remove();
    const nav = await import('/src/shell/nav.js'), nf = await import('/src/notifications.js');
    const state = { items: [] };
    const api = { unread: async () => state.items.filter((n) => !n.read).length, list: async () => ({ unread: state.items.filter((n) => !n.read).length, items: state.items }), markRead: async (ids) => { for (const n of state.items) if (!ids || ids.includes(n.id)) n.read = true; return state.items.filter((n) => !n.read).length; } };
    const feed = nf.createNotificationsFeed(api);
    const noop = () => {};
    const panel = { addTab: () => ({ badge: noop }), onChange: noop, onOpen: noop, isOpen: () => false, getTab: () => 'map', open: noop, close: noop, setExpanded: noop, openPrivacy: noop };
    const cloud = { notifications: feed, friends: { incoming: 0, invites: 0 } };
    const shell = nav.initShellNav({ panel, getSessionsHub: () => null, getAccount: () => null, toast: noop, trips: { onDetailChange: noop, isDetailOpen: () => false, closeDetail: noop }, cloud, getDash: () => null });
    shell.bindNotifications(feed);
    window.__t = { state, feed, shell };
    return !!shell;
  });
  ok(setup, `${label}: a shell with the notification feed is built`);
  const bell = p.locator('.shell-nav-global[data-action=activity]'), dot = bell.locator('.bell-dot');
  const box = async () => bell.boundingBox();
  const b0 = await box();
  ok(await dot.count() === 1 && !(await dot.isVisible()), `${label}: no dot while every notification is read`);
  ok((await bell.getAttribute('aria-label')) === 'Activity', `${label}: the bell's name is plain "Activity" with nothing unread`);
  await p.evaluate(async () => { window.__t.state.items.push({ id: 'n1', read: false }); await window.__t.feed.refreshCount(); });
  ok(await dot.isVisible(), `${label}: the dot appears as soon as a notification arrives`);
  ok((await bell.getAttribute('aria-label')) === 'Activity, unread notifications', `${label}: the bell is labelled "unread notifications" for assistive technology, not by colour alone`);
  const b1 = await box(), d = await dot.boundingBox();
  ok(Math.abs(b0.width - b1.width) < 0.5 && Math.abs(b0.height - b1.height) < 0.5 && Math.abs(b0.x - b1.x) < 0.5 && Math.abs(b0.y - b1.y) < 0.5, `${label}: the bell's size and position do not change when the dot shows`);
  ok(d.x + d.width <= b1.x + b1.width + 0.5 && d.y >= b1.y - 0.5 && (d.x + d.width / 2) > (b1.x + b1.width / 2) && (d.y + d.height / 2) < (b1.y + b1.height / 2), `${label}: the dot sits in the top-right corner of the bell`);
  const bg = await dot.evaluate((e) => getComputedStyle(e).backgroundColor);
  ok(/^rgb\(/.test(bg) && bg !== 'rgba(0, 0, 0, 0)', `${label}: the dot has a solid colour (${bg})`);
  await p.evaluate(async () => { await window.__t.feed.load(); await window.__t.feed.markRead(['n1']); });
  ok(!(await dot.isVisible()) && (await bell.getAttribute('aria-label')) === 'Activity', `${label}: marking it read hides the dot immediately`);
  await p.evaluate(async () => { window.__t.state.items.push({ id: 'n2', read: false }); await window.__t.feed.refreshCount(); });
  ok(await dot.isVisible(), `${label}: a later notification shows it again`);
  ok(await bell.isVisible() && (await bell.boundingBox()).width >= 36, `${label}: the bell stays visible and tappable`);
  await ctx.close();
}

try {
  await run('desktop 1400', { width: 1400, height: 900 });
  await run('phone 390', { width: 390, height: 800 });
  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
} finally { await b.close(); child.kill(); }
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
