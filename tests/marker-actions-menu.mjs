// The More menu of the marker window (src/marker-actions.js panelActions): it opens below the button when it fits, above it when there is more room above, never taller than the
// room it has (it scrolls instead), never clipped by the scrolling body, and Escape returns the focus. Real browser, the app's own styles.
// Needs the app on http://localhost:5173. Screenshots: tests/out/marker-actions-menu-*.png.
import { OUT, CHANNEL, chromium } from './lib.mjs';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const b = await chromium.launch({ channel: CHANNEL });
const errs = [];

const ACTS = [['edit', 'Edit'], ['move', 'Move location'], ['visit', 'Add visit'], ['side', 'Make Side Quest'], ['delete', 'Delete'], ['eye', 'Open details when I click a marker: on (press to turn off)']];
async function harness(vp, { above, below, bodyH }) {
  const ctx = await b.newContext({ viewport: vp, hasTouch: vp.width < 600, isMobile: vp.width < 600 });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' });
  await p.addStyleTag({ content: 'dialog#splash,dialog.splash{display:none!important}' });
  await p.waitForTimeout(600);
  await p.evaluate(async ({ above, below, bodyH, ACTS }) => {
    const { panelActions } = await import('/src/marker-actions.js');
    const { mapLinkIcons } = await import('/src/maplinks-ui.js');
    document.getElementById('hx')?.remove();
    const host = document.createElement('aside'); host.id = 'hx'; host.className = 'marker-host'; host.dataset.mode = 'bottom'; host.style.cssText = `position:fixed;left:8px;right:8px;top:20px;height:${bodyH}px;z-index:2500;display:flex;flex-direction:column;background:var(--surface);border:1px solid var(--line)`;
    const body = document.createElement('div'); body.className = 'mh-body';
    const pop = document.createElement('div'); pop.className = 'pop poi-pop';
    const spacerTop = document.createElement('div'); spacerTop.style.height = above + 'px';
    window.__clicks = [];
    const mk = (id, label) => ({ id, icon: id === 'delete' ? 'trash' : 'edit', label, danger: id === 'delete', cls: id === 'move' ? 'pop-move' : '', onClick: () => window.__clicks.push(id) });
    const acts = panelActions({ navigate: mapLinkIcons({ lat: 30.5, lon: 114.3, name: 'Tower' }), layout: { secondary: [], overflow: ACTS.map(([id, l]) => mk(id, l)) } });
    const spacerBottom = document.createElement('div'); spacerBottom.style.height = below + 'px';
    pop.append(spacerTop, acts, spacerBottom); body.append(pop); host.append(body); document.body.append(host);
  }, { above, below, bodyH, ACTS });
  return { ctx, p };
}
const read = (p) => p.evaluate(() => {
  const m = document.querySelector('#hx .pop-overflow'), more = document.querySelector('#hx .pop-more'), body = document.querySelector('#hx .mh-body'), h = document.getElementById('hx');
  const r = m.getBoundingClientRect(), mr = more.getBoundingClientRect(), br = body.getBoundingClientRect(), hr = h.getBoundingClientRect();
  return { hidden: m.hidden, dir: m.dataset.dir, top: Math.round(r.top), bottom: Math.round(r.bottom), mTop: Math.round(mr.top), mBottom: Math.round(mr.bottom), bodyTop: Math.round(br.top), bodyBottom: Math.round(br.bottom), vh: innerHeight, scrolls: m.scrollHeight > m.clientHeight + 1, right: Math.round(r.right), left: Math.round(r.left), hostRight: Math.round(hr.right), hostLeft: Math.round(hr.left), expanded: more.getAttribute('aria-expanded'), items: [...m.querySelectorAll('[role=menuitem] .tool-label')].map((x) => x.textContent.trim()) };
});

// ---- plenty of room below: opens downward, whole menu visible, no inner scroll
{
  const { ctx, p } = await harness({ width: 390, height: 844 }, { above: 0, below: 100, bodyH: 700 });
  const row = await p.evaluate(() => { const a = document.querySelector('#hx .pop-actions'), n = a.querySelector('.pop-primary').getBoundingClientRect(), m = a.querySelector('.pop-more').getBoundingClientRect(); return { rows: new Set([n.top, m.top].map(Math.round)).size, ratio: n.width / (n.width + m.width + 8) }; });
  ok(row.rows === 1 && row.ratio > 0.62 && row.ratio < 0.72, `one row, Navigate about two thirds wide (${Math.round(row.ratio * 100)}%)`);
  await p.locator('#hx .pop-more').click(); await p.waitForTimeout(150);
  const g = await read(p);
  ok(!g.hidden && g.dir === 'down' && g.top >= g.mBottom && g.bottom <= g.bodyBottom && !g.scrolls, `room below: it opens downward and fits (${g.top}..${g.bottom} under the button at ${g.mBottom})`);
  ok(g.items.join('|') === ACTS.map((a) => a[1]).join('|') && g.expanded === 'true', 'it holds every action, in order');
  ok(g.left >= g.hostLeft && g.right <= g.hostRight, 'it stays inside the window horizontally');
  await p.screenshot({ path: `${OUT}/marker-actions-menu-down.png` });
  // an item acts and closes the menu
  await p.locator('#hx [role=menuitem]', { hasText: 'Add visit' }).click(); await p.waitForTimeout(100);
  ok((await p.evaluate(() => window.__clicks.join())) === 'visit' && (await read(p)).hidden, 'choosing Add visit runs its handler and closes the menu');
  // Escape closes it and returns the focus to More
  await p.locator('#hx .pop-more').click(); await p.keyboard.press('Escape'); await p.waitForTimeout(100);
  ok((await read(p)).hidden && await p.evaluate(() => document.activeElement?.classList.contains('pop-more')), 'Escape closes it and the focus returns to More');
  await ctx.close();
}
// ---- little room below, more above: opens upward, inside the body, not covering the button
{
  const { ctx, p } = await harness({ width: 390, height: 844 }, { above: 330, below: 10, bodyH: 440 });
  await p.evaluate(() => { const b = document.querySelector('#hx .mh-body'); b.scrollTop = b.scrollHeight; });
  await p.waitForTimeout(100);
  await p.locator('#hx .pop-more').click(); await p.waitForTimeout(150);
  const g = await read(p);
  ok(g.dir === 'up' && g.bottom <= g.mTop && g.top >= Math.max(g.bodyTop, 0), `little room below: it opens upward (${g.top}..${g.bottom} above the button at ${g.mTop})`);
  ok(g.top >= g.bodyTop - 1 && g.bottom <= g.bodyBottom + 1, 'and is not cut by the scrolling body');
  await p.screenshot({ path: `${OUT}/marker-actions-menu-up.png` });
  await ctx.close();
}
// ---- little room either way: the menu is no taller than the room and scrolls inside, all items reachable by keyboard
{
  const { ctx, p } = await harness({ width: 360, height: 420 }, { above: 0, below: 0, bodyH: 190 });
  await p.locator('#hx .pop-more').click(); await p.waitForTimeout(150);
  const g = await read(p);
  ok(g.scrolls && g.bottom <= g.vh && g.top >= 0, `a short window: the menu is limited to the room (${g.top}..${g.bottom} of ${g.vh}) and scrolls inside`);
  await p.keyboard.press('End'); await p.waitForTimeout(100);
  ok(await p.evaluate(() => { const a = document.activeElement, m = document.querySelector('#hx .pop-overflow'), ar = a.getBoundingClientRect(), mr = m.getBoundingClientRect(); return /Open details/.test(a.textContent) && ar.top >= mr.top - 1 && ar.bottom <= mr.bottom + 1; }), 'End reaches the last item and scrolls it into view');
  await ctx.close();
}
// ---- 320 px wide: Navigate and More share one row without clipping
{
  const { ctx, p } = await harness({ width: 320, height: 640 }, { above: 0, below: 100, bodyH: 500 });
  const g = await p.evaluate(() => { const a = document.querySelector('#hx .pop-actions'), ar = a.getBoundingClientRect(), n = a.querySelector('.map-action'), m = a.querySelector('.pop-more'); const lab = n.querySelector('.map-action-label'); return { inside: [n, m].every((x) => { const r = x.getBoundingClientRect(); return r.left >= ar.left - 0.5 && r.right <= ar.right + 0.5; }), clip: lab.scrollWidth > lab.clientWidth + 1, h: Math.min(n.getBoundingClientRect().height, m.getBoundingClientRect().height), over: document.documentElement.scrollWidth > innerWidth + 1 }; });
  ok(g.inside && !g.clip && g.h >= 43.5 && !g.over, `320 px: Navigate and More fit one row, touch targets are 44 px (${Math.round(g.h)})`);
  await ctx.close();
}
ok(errs.length === 0, 'no page errors ' + errs.slice(0, 2).join('|'));
await b.close();
process.exit(fails ? 1 : 0);
