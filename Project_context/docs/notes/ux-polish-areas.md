# UX polish, item 4: Flying areas tab pagination

## What changed
- **Database (additive):** `supabase/migrations/20261201130000_community_area_explorer_cursor.sql`.
  - `explore_filter_parts(jsonb)`: the filter validation of `explore_public_areas` as an internal helper (no API role may call it). The old function is untouched.
  - `explore_public_areas_page(p_filter, p_limit default 15, p_cursor, p_snapshot)`: anon + authenticated, read-only, stable, security definer. Same eligibility as `explore_public_areas` (current published, approved revision, not unpublished) and the same summary fields. Returns `{ areas, has_more, next_cursor, total, snapshot }`.
  - Order as before: nearest first with a centre (distance rounded to 1 m so a JSON cursor compares exactly), else most recently approved first, ties by id. Keyset cursor `{ k, at, id }`, not an offset: a publication or unpublication elsewhere cannot shift later pages.
  - `p_snapshot`: null on page 1 (the server returns its own time); later pages pass it back and areas approved after it are excluded; an area unpublished meanwhile disappears. A future snapshot is clamped to server time. `total` counts the same snapshot set, with search and radius applied before paging.
  - Errors (22023): invalid_filter, invalid_query, invalid_center, invalid_radius, invalid_limit, invalid_cursor.
- **Client:** `src/areas/explorer-api.js` (`PAGE` = 15, `page()`, `cleanCursor()`), `src/areas/explorer.js` (page state: cursor stack for Previous, snapshot, total; a new search or distance resets to page 1 and drops cursors and snapshot; the state lives in the explorer closure so filters and page survive opening an area and coming back), new `src/areas/pager.js` (reusable Previous / Next with "Page x of y · n areas", live-region status, 44 px targets), `src/styles.css` (`.pager`).
- A failed page change keeps the current page on screen with an alert line; the pager is disabled and `aria-busy` while loading; focus moves to the list (`tabindex=-1`, labelled "Flying areas, page n") after Previous/Next. The old offset `list()` and `MAX_OFFSET` stay in `explorer-api.js` (still tested) but the screen no longer uses them; the 520-result limit and "Show more" are gone.

## Tests (this container; no Supabase env, no region data)
- `db-areas-explore-cursor-unit` (new, in-memory Postgres): all pass. Covers grants, walks by 4 and by 3 (recency and nearest-first) with no duplicates, radius and search before paging, empty result, publish-after-snapshot excluded, unpublished disappears, an already shown area unpublished leaves the next page unchanged, cursor validation, clamped snapshot.
- `db-areas-explore-unit` (existing): all pass, unchanged.
- `areas-explorer-unit` (extended: `cleanCursor`, `page()` validation), `areas-pager-unit` (new), `contrast-unit`: pass.
- `areas-pager` (new browser suite, stub API, no Supabase): 48/48 pass at 320, 375 and 768 px, light and dark (paging, busy state, focus, current page kept on failure, reset on new search, no overflow, buttons at least 40 px). Run with `APP_URL=http://localhost:<port>/ BROWSER_CHANNEL=chromium node tests/areas-pager.mjs` because no Edge exists here.
- `areas-explorer` (browser, needs `.env.development.local` and the mocked Supabase server): updated for 15 per page, cursor calls, pager, state kept after Show on map, but **not run here** (baseline: environment absent, see `TEST_TIERS.md`). Run it where the env exists.
- The unit and browser suites need an untracked `public/data/cn/manifest.json` (a `{"regions":[]}` stub was used here) because `tests/lib.mjs` reads it; not committed.

## Deviations and limits
- An area whose published revision is re-approved after the snapshot leaves that browsing session (its `reviewed_at` is newer than the snapshot); a fresh search shows it. Chosen over showing it twice or in a shifted position.
- Page numbers come from `total` at the snapshot; unpublishing during the session can make the last page shorter than `total` implies.
- Previous re-reads the page from its stored cursor (one request), not from a client cache.
- Not tested on a real phone; not applied to any hosted database.

## Deployment order
1. `supabase db push --dry-run`, then apply `20261201130000_community_area_explorer_cursor.sql` (additive; the old function stays, so an older front end keeps working).
2. Deploy the front end. A new front end against a database without the migration shows "could not be loaded" with Try again on the Flying areas tab.
