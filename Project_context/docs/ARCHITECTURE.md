# Architecture

A static front end (GitHub Pages) that works fully without a server, plus an **optional** Supabase backend used only when the build has a project address. No server code of our own: the browser talks to Supabase directly.

## Components
| Component | Responsibility |
|---|---|
| Build pipeline (`scripts/`, Node, local) | Region shapefiles/GeoJSON/OneMap themes to one content-hashed PMTiles per region, manifests in `public/data/` (no place index: place names are searched online only) |
| Static data (`public/data/`, generated, not in git) | `index.json`, `<country>/manifest.json`, `tiles/<country>/<region>.<hash>.pmtiles` (under `tiles/` so the CDN never serves a stale Range response for an old path), `places/`. Browser: each archive is downloaded whole, checked against its name's hash, and kept in the Cache API (`uavzones-pmtiles-v1`, with a last-use index); older hash-named archives are kept, and one is evicted only when a save hits a full store (`src/pmtiles-source.js`) |
| Web app (`src/`, `index.html`) | Leaflet map, zones from PMTiles, point check, search, opt-in weather/elevation, markers, trips, AI import, dashboard, privacy; side panel tabs Map Configs, Trips, Points of Interest, and Friends (only in a build with accounts) |
| Static AI assets (`public/ai/`, `public/llms.txt`) | Prompt, schema, example for any AI assistant |
| Supabase (`supabase/migrations/`) | Auth (email link), Postgres with RLS, SQL functions as the only write path. See `DATABASE.md` |
| Hosting | GitHub Pages `gh-pages` branch, manual `npm run deploy`, no CI |

## Front end
- Local-first: `poi.js` store (markers, trips) persists to `localStorage` and notifies listeners; the UI re-renders from it. Signed-out users never touch the network except basemaps and opted-in services.
- Pure logic modules (no DOM) are unit-tested in Node; `*-ui.js` modules hold DOM. Module map: `MODULES.md`.
- Startup (`main.js`, with `src/app/` modules): theme and preferences, map, panel, POI/trips/AI/dashboard; `initSyncUI` starts without being awaited (only if configured and signed in does it start presence, party and friends) while the region data, country menu, pins, zones and legend load concurrently.

## Backend integration
- **Gating:** `sync/supabase.js` `configured()` requires `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` at build time. `.env.development.local` supplies them to `npm run dev` only; `npm run build`/`deploy` omit them unless set in the shell, so the live site shows no sign-in by default. `@supabase/supabase-js` is a dynamic import, never downloaded when unconfigured.
- **Auth:** email magic link (`signInWithOtp`) and Google (`signInWithOAuth`, default identity scopes, returns to the same `redirectTo`); implicit flow for both (decision D1), session persisted by supabase-js. A failed or cancelled Google return that reaches the app carries `error` in the address; `takeAuthReturnError` (`sync-ui.js`) reads it once, clears it and the account popover opens with a message. Denying Google's own consent screen stays on Google's page and never returns. Supabase links Google to an existing user with the same verified email; the app never matches by email. The redirect URL must be in Supabase's allow-list (`supabase/config.toml` lists localhost and the Pages address). The browser holds only the project address and publishable key; the service-role key and DB password never enter the repo.
- **Client to server:** one read, `select` on `user_data` (RLS: own row). Everything else is an RPC to a `security definer` SQL function that reads `auth.uid()` and validates role, size and shape. No table is writable directly; no function returns another user's id.

## Data flows
| Flow | Modules | Cadence and rule |
|---|---|---|
| Cloud copy (markers + trips as one document) | `sync/core.js` rules, `sync/engine.js`, `sync/supabase.js`, `sync-ui.js` | Push about 2.5 s after a change; revision per device (`baseRev`, `dirty`); true conflict asks the user (backup of the losing side offered); 20 versions or 30 days kept. Check-ins excluded unless the user opts in. Sign-out (`signOut({ wipe: true })`) syncs first, then clears this device's markers and trips (data stays in the cloud copy); it refuses while changes are unsynced or check-ins exist only here, and a forced sign-out downloads a backup first. Identical data on a never-synced device and the cloud is adopted without a question |
| Friends | `social.js`, `friends-ui.js` | Friend code, no search; tab refreshes every 30 s while shown, badge every 2 min |
| Shared trips | `sharedtrip/{api,core,engine}.js`, `party-ui.js` | One document per trip with revision; poll every 10 s (every 20 s after about a minute with nothing new, every 30 s after about three; back to 10 s on a change, an edit or coming back to the page; a failed poll waits longer each time), save about 2 s after a change; three-way field-level merge in the client (edit beats delete); owner-only delete and membership; Home markers and check-ins refused by the database |
| Online status | `presence.js` | Heartbeat every 30 s while signed in and visible; online within 75 s; hideable (symmetric) |
| Live locations | `live.js`, `livemap.js`, `party-ui.js` | Per-trip switch, off on every app start; send at most every 5 s; others polled every 5 s, and only while `list_my_trips` says someone else in the party is sharing (`live_active`); server keeps latest row only (stale 2 min, deleted after 10 min; ends a day after the trip) |
| Zones and point check | `map.js`, `zones.js`, `pointcheck.js`, `pmtiles-source.js` | Each archive is downloaded whole, when its bounds meet the view (see Fly In regions); check reads the max-zoom tile. A region's layer exists only while its bounds meet the view; leaving the view detaches it and releases its in-memory archive after a 20 s grace period (the Cache API copy stays, so a return needs no download); a point check holds its archive while it reads (`createArchiveRegistry` in `pmtiles-source.js`, test `zones-lifecycle`) |
| AI import | `aiimport.js`, `ai-ui.js` | Lenient parse, strict sanitize, preview; optional name geocoding |

## Itinerary routes
Legs (`route/legs.js`) come from the same sequencing as before. For each leg on show the router answers at once from what is known: a road (memory, this device's cache, a shared trip's cache) or a dashed straight line with the reason; missing roads of eligible legs (same country by the conservative outlines, 30 m to 3,000 km, both ends valid) are asked of the `route-leg` edge function only while signed in, bounded and backed off. The function checks the session, validates the input, asks the database (`route_begin`: membership, the two end points must be markers of that shared trip and never a Home marker, cache hit, then budget), calls HeiGIT with the two coordinate pairs only, validates the answer, and stores it for a shared trip (`route_store`). Failures are controlled codes; a valid cached road always wins over an outage. A private trip is routed the same way but cached only on the device. Drawing (`route/render.js`) is in layer pixels and happens again on zoom and pan, never a new request; the map's rotation turns the layer pane, and labels stay upright through `maprotate.js`. Home point, Accommodation and Home marker links are separate: Haversine, thin dotted, no arrow, no request. Pins of different trips on one screen point fan out on click (`spider.js`); same-trip visits keep the top pin and visit chips.

**Endpoint snapping (off-road stops).** A stop that is not on the road network used to give HeiGIT error 2010 ("point was not found", HTTP 404, default search radius about 350 to 400 m) and the leg fell back to a straight line. Now the first request is unchanged; only on 404 with code 2010 the function makes ONE recovery request with `radiuses: [500, 500]` (counted against the budgets through a second `route_begin`, which also re-checks the cache). It is never made after an authentication failure, an outage, a 429, a full budget or code 2009 ("route could not be found": the roads are not connected). The directions answer already carries the snapped end points (the geometry begins and ends on the road), so no separate Snapping API call is made: the displacement is the haversine distance between each requested stop and the matching end of the geometry, derived when a route is read, not stored (`ROUTE_SCHEMA` stays 1; no migration). The thresholds are in one frozen object, `SNAP` in `supabase/functions/_shared/route-rules.js`: up to 30 m is the ordinary pin beside the road (nothing drawn), up to 100 m minor, up to 500 m an off-road gap, beyond that the leg stays a straight line; `ANSWER_SANITY_M` (2 km) is a separate check for wrong answers. A road is `road` (reaches both stops), `road-gap` (one or two displacements) or `fallback`; `distanceM`/`durationS` are the provider's driving figures and exclude any displacement. The map draws the driving band as before and each displacement as a dotted connector to the stop's own coordinates, labelled "Off-road gap: 340 m direct" (tooltip: "Driving route ends at the nearest reachable road point. Remaining distance is straight-line displacement, not a verified walking route."); the summary says "driving + direct" and never merges them. No parking, trailhead, walking path or walking time is ever implied.

## Fly In regions
The dashboard's **Fly in** card and Map Config's **Go to** card show the same country buttons (`app/country-menu.js`, `countryPicker`; no dropdown). Each supported country gets one button, and the rule is fixed:
- A country with **one** supported region navigates directly: its button fits the map to that region's bounds and opens no menu (Singapore).
- A country with **several** supported regions opens a menu of its regions below the buttons; choosing one fits the map to it and closes the menu (China).
- There is no country-wide item (no "China" entry in its menu), and the region labels are capitalised.

The zone layers then load only the archives whose bounds meet the visible map (`map.js` `createZones`, on every `moveend`), so a region outside the view is not downloaded. The index and manifests are small JSON and load first; no archive is fetched by them. The choice is not remembered: a button has no selected state.

**Adding or removing shape coverage:** keep in the same change the country's button (a country appears once it has zone data), its menu items (one per region, or none if it has one region), the display labels, the tests (`tests/country-groups-unit.mjs`, `tests/region-labels-unit.mjs`, `tests/country-buttons.mjs`, `tests/fly-in.mjs`) and this list.

Region menu items, in the order shown (capitalised labels, sorted). **China** opens a menu of 30: Anhui, Chongqing, Fujian, Gansu, Guangdong, Guangxi, Guizhou, Hainan, Hebei, Heilongjiang, Henan, Hubei, Hunan, Inner Mongolia, Jiangsu, Jiangxi, Jilin, Liaoning, Ningxia, Qinghai, Shaanxi, Shandong, Shanghai, Shanxi, Sichuan, Tianjin, Tibet, Xinjiang, Yunnan, Zhejiang. **Malaysia**, **Singapore** and **Vietnam** have one region each, so their buttons navigate directly (no menu).

The label of each region ID is in `src/app/region-labels.js` (`REGION_LABELS`): one entry per region in `public/data` (33 on 2026-11-28); a region with no entry would show its manifest name instead. A China ID is `cn-` plus the lower-case name of the province, except `cn-neimenggu` (Inner Mongolia) and `cn-xizang` (Tibet); `my-enr51` is Malaysia, `vn-enr51` Vietnam and `sg-nofly` Singapore.

**Keep in sync:** whenever a region's shape archive is added or removed, check the Fly in options, `REGION_LABELS` and this list in the same change. `tests/region-labels-unit.mjs` fails when a region in `public/data` has no label, a label has no region, or the choices differ from its expected list (update that list with the change). `tests/fly-in.mjs` checks the buttons and the downloads in the browser; `tests/country-buttons.mjs` checks the menu by keyboard, outside presses, one menu at a time and narrow screens.

## External services (browser side)
| Service | Use | Sent | Gate |
|---|---|---|---|
| OpenStreetMap, OSM France (Humanitarian, CyclOSM), OpenTopoMap | Tiles | Tile coordinates, IP | Always |
| Open-Meteo forecast / elevation | Weather / ground height | Coordinates (about 1 km rounded unless precise; elevation 4 decimals) | Opt-in |
| Photon, then Nominatim | Place search, AI name lookup | Query text | On use; lookup opt-in |
| Supabase | Accounts, cloud copy, friends, shared trips | Signed-in user's data as described above | Build config plus sign-in |
| Google Maps, Amap | Links only (opened by the user) | Coordinates in the URL | User click |

## Boundaries and constraints
- The Home (residence) marker is never sent automatically, never in share links or shared trips; it is in the user's own export and, if they sign in, in the personal cloud copy.
- Client checks are convenience; the database functions enforce permissions and limits.
- Hosting must support HTTP range requests; GitHub Pages is limited (about 1 GB per site).
- `localStorage` can be blocked or cleared (falls back to memory); export or cloud copy is the backup.
- Not built: offline mode (service worker), realtime push (polling is used), flight sessions/lobby (W6), diagnostics (W7 to W10).
- Tests run in Edge via Playwright against `localhost:5173`; Open-Meteo, Photon, Nominatim and Supabase HTTP are mocked (Supabase calls run the real SQL on in-memory Postgres, PGlite).
