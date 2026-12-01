// Shared by the test suites. Paths and the browser come from here, so nothing in a suite is machine-specific.
import fs from 'node:fs';
import path from 'node:path';

/** Project root, with forward slashes. */
export const ROOT = path.resolve(import.meta.dirname, '..').replace(/\\/g, '/');
/** Where suites write screenshots and downloads. Gitignored. */
export const OUT = `${ROOT}/tests/out`;
fs.mkdirSync(OUT, { recursive: true });
/** Playwright browser channel. The suites were written against Microsoft Edge; set BROWSER_CHANNEL=chrome to use Chrome. */
export const CHANNEL = process.env.BROWSER_CHANNEL || 'msedge';

// Review 01 S9: the adaptive marker host is the single window for a saved marker (the Leaflet popup path was removed from poi-ui.js). HOST/MW are kept as
// plain constants so suites written during the S9-1 migration (`if (HOST) {...} else {...}`, `${MW} ...`) still parse; the `else`/`if (!HOST)` branches in
// those suites are dead now (that code path no longer exists) and are being retired suite by suite, not all at once.
/** Always true: there is only one saved-marker window now. */
export const HOST = true;
/** Selector of the saved-marker window: the adaptive host. A point check and a live pin still use their own, separate '.leaflet-popup'. */
export const MW = '#marker-host';
// The browser, with the welcome screen switched off in every new context (it would cover the page the suites click on).
// The welcome suite uses playwright-core directly to see the real thing.
import { chromium as real } from 'playwright-core';
import { WHATS_NEW } from '../src/whatsnew.js';
import { HELP } from '../src/help-content.js';
import { TYPE_GROUPS } from '../src/poi.js';
import { regionLabel } from '../src/app/region-labels.js';
/** The id of the newest What's new entry: what a returning visitor has already seen. Suites use it so announcing something new does not reopen the dashboard in every test. */
export const LATEST_SEEN = WHATS_NEW[0].id;
/** The labels of China's Fly in menu in the order the app lists them (sorted), read from the published manifest in public/data. The exact list is pinned once, in region-labels-unit and country-groups-unit; browser suites use this so a new region does not need another hand-copied list. */
export const CHINA_REGION_LABELS = JSON.parse(fs.readFileSync(`${ROOT}/public/data/cn/manifest.json`, 'utf8')).regions.map(regionLabel).sort((a, b) => a.localeCompare(b));
/** Basemap providers (OpenStreetMap and its France-hosted styles, OpenTopoMap, CARTO) answer every raster tile request of a test context with one fixed image. The suites then never reach a real
 *  provider (no quota, no network dependence, no load on volunteer-run tile servers); a suite that counts or fails tile requests registers its own route, which takes precedence over this one.
 *  TILES_LIVE=1 switches the mock off (only for a deliberate provider integration check). */
export const TILE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
export const TILE_HOSTS = /^https?:\/\/[^/]*(openstreetmap|opentopomap|cartocdn)[^/]*\/.*\.png(\?|$)/i;
const mockTiles = (ctx) => process.env.TILES_LIVE === '1' ? Promise.resolve() : ctx.route(TILE_HOSTS, (r) => r.fulfill({ status: 200, contentType: 'image/png', headers: { 'cache-control': 'no-store' }, body: TILE_PNG }));
/**
 * The marker window keeps ONE row of actions, Navigate and More: Edit, Move location and Add visit live in the More menu (marker-actions.js panelLayout). A click or tap on one of
 * those three by name opens the menu first when it is closed, so the many suites that edit a marker or add a visit keep reading as before. Nothing else is changed.
 */
const MENU_ACTION = /:has-text\("(Edit|Add visit|Move location)"\)/;
async function openMoreFirst(page) {
  const more = page.locator('#marker-host .pop-more').first();
  if (await more.count() && await more.isVisible() && await page.locator('#marker-host .pop-overflow').first().isHidden()) await more.click();
}
function menuAware(page) {
  if (page.__menuAware) return page;
  page.__menuAware = true;
  for (const m of ['click', 'tap']) {
    const orig = page[m].bind(page);
    page[m] = async (sel, ...rest) => { if (typeof sel === 'string' && MENU_ACTION.test(sel) && !/pop-overflow/.test(sel)) await openMoreFirst(page); return orig(sel, ...rest); };
  }
  return page;
}
export const chromium = {
  async launch(options) {
    const browser = await real.launch(options);
    const newContext = browser.newContext.bind(browser);
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async (opts) => { const page = await newPage(opts); await mockTiles(page.context()); return menuAware(page); };
    browser.newContext = async ({ addFolded, listFolded, hubeiView, ...opts } = {}) => {
      const ctx = await newContext({ reducedMotion: 'reduce', ...opts }); // moving elements make timing flaky; motion.mjs asks for it back
      await mockTiles(ctx);
      const ctxNewPage = ctx.newPage.bind(ctx); ctx.newPage = async (...a) => menuAware(await ctxNewPage(...a));
      // hubeiView: start on Hubei (the suites that use its Wuhan points). A first visit now opens on Singapore.
      if (hubeiView) await ctx.addInitScript(() => { try { if (localStorage.getItem('uavzones.v1.prefs') === null) localStorage.setItem('uavzones.v1.prefs', JSON.stringify({ view: { lat: 30.6, lon: 114.3, zoom: 7 } })); } catch { /* ignore */ } });
      // (the contextual hints are marked as seen too, or a hint at the top of a pane would move what the suites click on; the discover suite starts without them)
      await ctx.addInitScript(([seen, hints]) => { try { if (localStorage.getItem('uavzones.v1.dash') === null) localStorage.setItem('uavzones.v1.dash', JSON.stringify({ v: 1, showOnStart: false, welcomed: true, seen })); if (localStorage.getItem('uavzones.v1.help') === null) localStorage.setItem('uavzones.v1.help', JSON.stringify({ v: 1, seen: hints })); } catch { /* ignore */ } }, [LATEST_SEEN, HELP.map((h) => h.id)]);
      // Add a marker is folded on every page load (by design). The older suites click its controls, so they get it opened; `addFolded: true` keeps the real first state (the picker suite).
      if (!addFolded) await ctx.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => document.getElementById('poi-add')?.setAttribute('open', '')); });
      // The saved list starts with its trips and days folded (by design). The older suites click rows, so every fold button is pressed whenever the list is drawn; `listFolded: true` keeps the real first state.
      if (!listFolded) await ctx.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { const l = document.getElementById('poi-list'); if (!l) return; const open = () => l.querySelectorAll('.sec-toggle[aria-expanded=false]:not(:disabled)').forEach((b) => b.click()); new MutationObserver(open).observe(l, { childList: true }); open(); }); });
      return ctx;
    };
    return browser;
  },
};

/** Chooses a marker type in the Add a marker picker, opening the group it lives in first. */
export async function pickType(p, id) {
  const g = TYPE_GROUPS.find((x) => x.types.includes(id)).id;
  if (await p.locator(`#poi-types [data-type=${id}]`).isHidden()) await p.click(`#type-tab-${g}`);
  await p.click(`#poi-types [data-type=${id}]`);
}

/** Opens the dashboard if it is tucked away, clicks something inside it, and folds it to the strip again. */
export async function dashClick(p, selector) {
  if (await p.locator('#dash').isHidden()) await p.locator('#dash-tab:visible, #dash-peek:visible').first().click();
  await p.waitForSelector('#dash:not([hidden])');
  if (await p.locator('#dash-back').count()) await p.click('#dash-back'); // back from Help to the default view
  await p.evaluate(() => { const d = document.querySelector('#dash .dash-data'); if (d) d.open = true; }); // import, export and share live in the folded data row
  await p.click(selector);
  await p.waitForTimeout(150);
  await p.click('#dash-collapse');
}

/** Presses one of the tools in the More tools menu (opening the menu first), then puts the menu away again unless `keepOpen`. */
export async function moreTool(p, tool, { keepOpen = false } = {}) {
  const isOpen = () => p.evaluate(() => !document.getElementById('more-tools-menu').hidden);
  if (!(await isOpen())) await p.click('.more-btn');
  await p.click(`#more-tools-menu .more-row[data-tool="${tool}"]`);
  if (!keepOpen && tool !== 'sessions' && (await isOpen())) await p.click('.more-btn');
}
