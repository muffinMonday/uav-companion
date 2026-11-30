// The shared Previous / Next pager (src/areas/pager.js): text and button state, in a minimal DOM stub (no browser).
import { pagerText } from '../src/areas/pager.js';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
ok(pagerText({ page: 2, total: 28, pageSize: 15, noun: 'area' }).where === 'Page 2 of 2' && pagerText({ page: 1, total: 28, pageSize: 15, noun: 'area' }).count === '28 areas', 'page x of y and the count (28 records, 15 per page = 2 pages)');
ok(pagerText({ page: 1, total: 15, pageSize: 15 }).pages === 1 && pagerText({ page: 1, total: 16, pageSize: 15 }).pages === 2 && pagerText({ page: 1, total: 30, pageSize: 15 }).pages === 2, 'page count rounds up at the boundaries');
ok(pagerText({ page: 1, total: 0, pageSize: 15 }).where === 'Page 1 of 1' && pagerText({ page: 1, total: 1, pageSize: 15, noun: 'area' }).count === '1 area', 'an empty set is one page; the singular is used for 1');
ok(pagerText({ page: 3, pageSize: 15 }).where === 'Page 3' && pagerText({ page: 3, pageSize: 15 }).count === '', 'without a total only the page number is shown');
// DOM part with a stub document (el() from cards.js uses document.createElement)
globalThis.document = { createElement: (t) => ({ tag: t, children: [], dataset: {}, attrs: {}, listeners: {}, className: '', textContent: '', disabled: false, setAttribute(k, v) { this.attrs[k] = v; }, append(...c) { this.children.push(...c); }, addEventListener(e, f) { this.listeners[e] = f; } }) };
const { buildPager } = await import('../src/areas/pager.js');
let went = '';
const nav = buildPager({ page: 2, total: 40, pageSize: 15, hasPrev: true, hasNext: false, noun: 'area', label: 'X pages', onPrev: () => { went = 'prev'; }, onNext: () => { went = 'next'; } });
const [prev, mid, next] = nav.children;
ok(nav.attrs['aria-label'] === 'X pages' && prev.dataset.act === 'page-prev' && next.dataset.act === 'page-next' && mid.attrs.role === 'status' && /Page 2 of 3 · 40 areas/.test(mid.textContent), 'nav is labelled; buttons and a status line carry the state');
ok(!prev.disabled && next.disabled && prev.type === 'button', 'Previous enabled, Next disabled at the end; buttons are type=button');
prev.listeners.click(); ok(went === 'prev', 'a click calls the handler');
const busy = buildPager({ page: 1, total: 40, pageSize: 15, hasPrev: false, hasNext: true, busy: true, onPrev() {}, onNext() {} });
ok(busy.attrs['aria-busy'] === 'true' && busy.children[0].disabled && busy.children[2].disabled, 'while loading both buttons are disabled and the nav is aria-busy');
console.log(fails ? `\n${fails} FAILED` : '\nAll passed'); process.exit(fails ? 1 : 0);
