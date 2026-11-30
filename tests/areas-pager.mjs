// Flying areas pager in a real browser, without Supabase: the real explorer (src/areas/explorer.js) draws into a host element with a stub cursor API (28 areas, 15 per page).
// Checks Previous / Next, indicator and count, cursor + snapshot reuse, focus after a page change, a failed page change keeping the page, and layout at 320 / 375 / 768 px in both themes.
import { chromium, CHANNEL } from './lib.mjs';
const b = await chromium.launch({ channel: CHANNEL });
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
for (const theme of ['light', 'dark']) for (const w of [320, 375, 768]) {
  const ctx = await b.newContext({ viewport: { width: w, height: 700 }, reducedMotion: 'reduce' }), p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto((process.env.APP_URL || 'http://localhost:5173/'), { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1500);
  const r = await p.evaluate(async (theme) => {
    document.documentElement.dataset.theme = theme; document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    const { createAreasExplorer } = await import('/src/areas/explorer.js');
    const id = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const all = Array.from({ length: 28 }, (_, i) => ({ areaId: id(i + 1), name: 'Area ' + (i + 1) + ' with a fairly long name to wrap on small screens', areaM2: 1000, spotCount: 1, approvedAt: null, center: { lat: 1, lng: 1 }, distanceKm: null, attributes: { environment: 'park', access: 'public' } }));
    const calls = []; let fail = false;
    const api = { async page(f, cur, snap, lim) { calls.push({ cur, snap, f }); await new Promise((r) => setTimeout(r, 30)); if (fail) throw { code: 'network', message: 'Community flying areas could not be loaded.' }; const start = cur ? cur.n : 0; const more = start + lim < 28; return { items: all.slice(start, start + lim), hasMore: more, next: more ? { n: start + lim } : null, total: 28, snapshot: 'S1' }; } };
    const host = document.createElement('div'); host.style.cssText = 'position:fixed;inset:0;overflow:auto;background:var(--bg);color:var(--fg);padding:8px;z-index:99999'; document.body.append(host);
    const ex = createAreasExplorer({ api, map: { getCenter: () => ({ wrap: () => ({ lat: 1, lng: 1 }) }) }, showOnMap: async () => true });
    const repaint = () => { host.replaceChildren(); const f = document.createDocumentFragment(); ex.draw(f, { repaint, close() {} }); host.append(f); };
    const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms)), q = (s) => host.querySelector(s), rows = () => host.querySelectorAll('.area-ex-row').length;
    const first = () => host.querySelector('.area-ex-row .ses-title')?.textContent;
    const out = {}; repaint(); await wait();
    out.p1 = [rows(), q('.pager-status').textContent, q('[data-act=page-prev]').disabled, q('[data-act=page-next]').disabled, first()];
    q('[data-act=page-next]').click(); out.busy = [q('.pager')?.getAttribute('aria-busy'), rows()]; await wait();
    out.p2 = [rows(), q('.pager-status').textContent, q('[data-act=page-prev]').disabled, q('[data-act=page-next]').disabled, document.activeElement?.className, first()];
    out.cur2 = calls.at(-1);
    fail = true; q('[data-act=page-prev]').click(); await wait();
    out.kept = [rows(), q('.pager-status').textContent, !!q('.area-ex-error'), first()];
    fail = false; q('[data-act=page-prev]').click(); await wait();
    out.back = [rows(), q('.pager-status').textContent, first()];
    out.m = { doc: document.documentElement.scrollWidth - innerWidth, host: host.scrollWidth - host.clientWidth, pager: (() => { const r = q('.pager').getBoundingClientRect(); return [r.left, r.right]; })(), btn: [...host.querySelectorAll('.pager button')].map((x) => x.getBoundingClientRect().height) };
    // a new search starts again at page 1 with no cursor and no snapshot
    q('[data-act=page-next]').click(); await wait();
    const inp = q('#area-ex-q'); inp.value = 'area'; inp.dispatchEvent(new Event('input')); q('form').dispatchEvent(new Event('submit', { cancelable: true })); await wait();
    out.reset = [calls.at(-1).cur, calls.at(-1).snap, calls.at(-1).f.query, q('.pager-status')?.textContent];
    return out;
  }, theme);
  const t = `${theme} ${w}px`;
  ok(r.p1[0] === 15 && /Page 1 of 2 · 28 areas/.test(r.p1[1]) && r.p1[2] && !r.p1[3] && r.p1[4].startsWith('Area 1 '), `${t}: page 1 shows 15 areas, "${r.p1[1]}", Previous disabled`);
  ok(r.busy[0] === 'true' && r.busy[1] === 15, `${t}: while the next page loads the old page stays and the pager is busy`);
  ok(r.p2[0] === 13 && /Page 2 of 2/.test(r.p2[1]) && !r.p2[2] && r.p2[3] && /area-ex-list/.test(r.p2[4]) && r.p2[5].startsWith('Area 16 ') && r.cur2.cur?.n === 15 && r.cur2.snap === 'S1', `${t}: Next loads the last 13 with the cursor and the snapshot; focus moves to the list`);
  ok(r.kept[0] === 13 && /Page 2 of 2/.test(r.kept[1]) && r.kept[2], `${t}: a failed page change keeps the current page and says so`);
  ok(r.back[0] === 15 && /Page 1 of 2/.test(r.back[1]) && r.back[2].startsWith('Area 1 '), `${t}: Previous returns to page 1`);
  ok(r.reset[0] === null && r.reset[1] === null && r.reset[2] === 'area' && /Page 1 of 2/.test(r.reset[3]), `${t}: a changed search restarts at page 1 with no cursor or snapshot`);
  ok(r.m.doc <= 0 && r.m.host <= 0 && r.m.pager[0] >= 0 && r.m.pager[1] <= w + 0.5 && r.m.btn.every((x) => x >= 40), `${t}: no horizontal overflow; pager inside the screen; buttons at least 40 px (${r.m.btn.map(Math.round)})`);
  ok(errs.length === 0, `${t}: no page errors ${errs.slice(0, 2)}`);
  await ctx.close();
}
await b.close(); process.exit(fails ? 1 : 0);
