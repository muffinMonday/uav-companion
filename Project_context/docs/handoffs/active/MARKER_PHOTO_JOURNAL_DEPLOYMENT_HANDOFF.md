# Marker Photo Journal and Shared Check-in XP — deployment handoff

**Status (2026-12-01):** implemented on `main`, NOT deployed. No hosted migration, no bucket, no Edge Function, no secret, no `gh-pages` change, no production flag change was made by the implementation run.
**Related backlog:** `docs/backlogs/for-review/MARKER_PHOTO_JOURNAL_SHARED_CHECKIN_XP_BACKLOG.md` (section 12 is the implementation record, deviations and test results).
**Authorization needed from the owner before any step below:** every command in sections 2 to 8 changes the hosted project or production. Nothing here may be run by an agent without the owner's explicit instruction.

## 0. What ships, and how it is kept dark

| Layer | Artifact | Off switch |
|---|---|---|
| Database | 4 additive migrations (section 1) | server setting `marker_photos_enabled` ships `0`; every function raises `feature_disabled` |
| Storage | private bucket `marker-photos` created by migration 2 (public=false, 300000 bytes, image/jpeg, **no storage policy**) | not reachable by any client role |
| Edge Functions | `marker-photo-upload`, `marker-photo`, `marker-photo-cleanup` | not deployed until you deploy them |
| Frontend | `src/markerphotos/*`, built only with `VITE_MARKER_PHOTOS=1` | the flag is **not** in `scripts/deploy-config.js`, so `deploy:live` refuses it and a production bundle contains none of it (proved by `tests/markerphotos-build-unit.mjs`) |

Applying the migrations alone is therefore invisible to users: no UI, no function, no behaviour change (the existing `award_xp`, `my_xp_history`, `mp_shared_location`-free paths are redefined compatibly; see risks R6).

## 1. New database migrations — exact order

1. `20261202100000_marker_photo_foundation.sql` — settings, 7 tables (RLS on, no grants), guards, helpers, feature probe, shared-trip deletion trigger.
2. `20261202110000_marker_photo_pipeline.sql` — bucket, stage/commit/remove/access/cleanup functions, `list_marker_photos`, `marker_photo_counts`.
3. `20261202120000_marker_xp_engine.sql` — XP source `marker` (ledger check, `award_xp`), reversible entitlement state machine, check-in functions, `my_xp_history`, rejoin trigger, `admin_verify_marker_xp`.
4. `20261202130000_marker_lifecycle.sql` — marker deletion/restore/move trigger, replaced `mp_shared_location`, account/profile deletion forgetting.

Edge Functions (new): `marker-photo-upload` (verify_jwt), `marker-photo` (verify_jwt; GET view, DELETE), `marker-photo-cleanup` (secret header). Shared code: `supabase/functions/_shared/marker-photo-handlers.js` (also imports `_shared/area-photo.js`, whose community-area behaviour is unchanged).

**Secret:** `MARKER_PHOTO_CLEANUP_SECRET` (new, 32+ random characters). No other secret; the service-role key and URL are supplied by the platform. Never commit the value.

## 2. Preflight on your machine

```powershell
git pull origin main
git log --oneline -8                      # the four phase commits and this handoff are on main
npm run test:unit                          # expected: all pass except the 7 region-data suites if public/data is absent
npx supabase db push --remote --dry-run --skip-vault
```
The dry run must list **exactly** the four files above and nothing else. If it lists anything else, stop and investigate.

Optional on a machine with Docker-less Postgres 16 server binaries: `node tests/db-marker-parallel.mjs` (real parallel connections; SKIPs without binaries).

## 3. Apply the migrations

```powershell
npx supabase db push --remote --skip-vault --yes
npx supabase db push --remote --dry-run --skip-vault     # must say the remote database is up to date
```

Verify (read-only):

```powershell
npx supabase db query --remote "select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'marker-photos'"
# expect one row: marker-photos | false | 300000 | {image/jpeg}
npx supabase db query --remote "select count(*) from pg_policies where schemaname = 'storage' and (qual ilike '%marker-photos%' or with_check ilike '%marker-photos%')"
# expect 0 (no policy of any kind may mention the bucket)
npx supabase db query --remote "select key, value from public.progression_settings where key like 'marker_%' order by key"
# expect marker_photos_enabled = 0 and the numbers 30 / 10 / 10 / 5 / 5 / 2 / 300 / 150 / 60
```

If the bucket row is missing (the migration guards on the storage schema), create it in the dashboard with the same four properties and **no policies**.

## 4. Authorization verification (anonymous and signed-in), before anything is enabled

Use the project's publishable key as `apikey`. Every call below must be **refused**:

```powershell
$u = "https://tgptrtcuaryyyfzhrffm.supabase.co"; $k = "<publishable key>"
curl.exe -s -o NUL -w "%{http_code}`n" -X POST "$u/rest/v1/rpc/marker_photos_feature" -H "apikey: $k" -H "Content-Type: application/json" -d "{}"
curl.exe -s -o NUL -w "%{http_code}`n" "$u/rest/v1/marker_photos?select=*" -H "apikey: $k"
curl.exe -s -o NUL -w "%{http_code}`n" "$u/rest/v1/marker_party_checkins?select=*" -H "apikey: $k"
curl.exe -s -o NUL -w "%{http_code}`n" -X POST "$u/rest/v1/rpc/mp_xp" -H "apikey: $k" -H "Content-Type: application/json" -d "{}"
curl.exe -s -o NUL -w "%{http_code}`n" -X POST "$u/rest/v1/rpc/marker_photos_forget" -H "apikey: $k" -H "Content-Type: application/json" -d "{}"
```
Expect 401/403/404 (permission denied / not found) for each. Then, after the functions are deployed (section 5):

```powershell
curl.exe -s -o NUL -w "%{http_code}`n" -X POST "$u/functions/v1/marker-photo-upload"            # 401
curl.exe -s -o NUL -w "%{http_code}`n" "$u/functions/v1/marker-photo?id=00000000-0000-0000-0000-000000000000"   # 401
curl.exe -s -o NUL -w "%{http_code}`n" -X POST "$u/functions/v1/marker-photo-cleanup"          # 401
curl.exe -s -o NUL -w "%{http_code}`n" -X POST "$u/functions/v1/marker-photo-cleanup" -H "x-cleanup-secret: wrong"   # 401
```
Signed-in, switch still 0: `list_marker_photos`, `marker_checkin`, `mp_*` return `feature_disabled` (RPC) / 503 (upload). Run `npx supabase db advisors --remote`: new "SECURITY DEFINER callable by signed-in users" notes for the people functions are expected (`marker_photos_feature`, `list_marker_photos`, `marker_photo_counts`, `marker_checkin`, `marker_checkin_status`, `marker_checkin_counts`, `admin_verify_marker_xp`); `mp_*`, `marker_photos_forget`, `marker_*` trigger functions must NOT be executable by `authenticated`/`anon` (check: `select proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (proname like 'mp\_%' or proname in ('marker_photos_forget','marker_doc_changed','marker_trip_deleting','marker_profile_deleting','marker_member_joined')) and has_function_privilege('authenticated', p.oid, 'execute')` returns no rows).

## 5. Deploy the Edge Functions and the cleanup schedule

```powershell
npx supabase secrets set MARKER_PHOTO_CLEANUP_SECRET=<32+ random characters>
npx supabase functions deploy marker-photo-upload
npx supabase functions deploy marker-photo
npx supabase functions deploy marker-photo-cleanup
```
`supabase/config.toml` carries `verify_jwt` per function (upload and view true, cleanup false). Add the repository secret `MARKER_PHOTO_CLEANUP_SECRET` (same value) and create `.github/workflows/marker-photo-cleanup.yml` (NOT committed by the implementation run, because a schedule on `main` would call production immediately):

```yaml
name: Marker photo cleanup
on:
  schedule:
    - cron: '*/15 * * * *'
  workflow_dispatch:
permissions: {}
jobs:
  cleanup:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - name: Call marker-photo-cleanup
        env:
          CLEANUP_SECRET: ${{ secrets.MARKER_PHOTO_CLEANUP_SECRET }}
        run: |
          if [ -z "$CLEANUP_SECRET" ]; then echo "MARKER_PHOTO_CLEANUP_SECRET is not set"; exit 1; fi
          code=$(curl -sS -o body.json -w '%{http_code}' --max-time 120 -X POST -H "x-cleanup-secret: $CLEANUP_SECRET" https://tgptrtcuaryyyfzhrffm.supabase.co/functions/v1/marker-photo-cleanup)
          echo "HTTP $code"; if [ "$code" = "200" ]; then cat body.json; echo; fi
          case "$code" in 2??) ;; *) exit 1 ;; esac
```
Run it once by hand (Actions -> Run workflow) and expect `{"deleted":0,"failed":0}`. Uploads and deletions also run a bounded opportunistic cleanup.

## 6. Smoke test with two real accounts (feature on, frontend NOT yet deployed)

The development environment file already points at the hosted project, so a local build is enough:

```powershell
npx supabase db query --remote "update public.progression_settings set value = 1 where key = 'marker_photos_enabled'"
$env:VITE_MARKER_PHOTOS = "1"; npm run dev      # sign in as account A in one browser profile and B in another
```
1. A shares a trip with 3 markers (one main, one Side Quest); invites B; B accepts. A third member C optional.
2. Open a marker window -> `Photos` is collapsed; open it. A adds a photo (a 4000 px phone photo): it arrives <= 300 KB, thumbnail square, viewer shows it uncropped. B sees it, with "Alex" as uploader; B cannot delete it; A can delete B's.
3. Photo-first: A checks in near the marker (allow location; Settings -> check-in on). With >= 2 joined: "Checked in · +30 XP" (or "+30 XP once this marker has a photo" if no photo). B checks in: +30. Uploads: +10 per photo for the first five.
4. Check-in-first: on the second marker both check in first (no XP), then B uploads the first photo: both check-ins pay, B +10.
5. Delete the last photo: both lose the check-in XP (history shows negative "checkin_reversal" rows); add another: restored; upload XP only while lifetime slots remain.
6. `npx supabase db query --remote "select public.admin_verify_marker_xp()"` is not callable that way (needs a signed-in admin); instead call it from the app console as the admin account or run `select count(*) from public.marker_checkin_entitlements e where e.credited <> coalesce((select sum(amount) from public.xp_ledger l where l.user_id=e.user_id and l.source='marker' and l.ref like 'pc:'||e.location_id::text||':'||e.user_id::text||':%'),0)` -> 0.
7. Home marker: add a photo to the Home marker -> owner-only; sign in as B and confirm nothing is visible; no XP anywhere.
8. B leaves the trip: B cannot open the gallery; B's earned XP is unchanged. A removes a marker from the trip: its check-in XP is reversed; re-add it: restored.
9. Delete the throwaway trip: XP unchanged; the owner now has the surviving markers' photos as a private gallery (visible only through the old marker if kept locally).
10. Delete the throwaway B account via the app: its photos disappear from the gallery and the cleanup queue is processed (`select state, count(*) from public.marker_photo_cleanup_jobs group by 1`).
11. Mobile: repeat 2-3 on a real phone (camera photo, HEIC if iPhone set to "High efficiency").

Switch it back off after the smoke test if you are not releasing: `update public.progression_settings set value = 0 where key = 'marker_photos_enabled'`.

## 7. Releasing the frontend (separate approval)

The UI cannot ship with `deploy:live` until a reviewed code change approves the flag: add `VITE_MARKER_PHOTOS: '1'` to `PRODUCTION_FLAGS`, `ALLOWED_VITE`, `FLAG_MARKERS` (use the string `How photos and XP work`) in `scripts/deploy-config.js`; update `tests/deploy-config-unit.mjs` and replace the "is NOT approved" assertions of `tests/markerphotos-build-unit.mjs`; publish the privacy text from backlog 12.6; then `npm run deploy:check`, `npm test` / `npm run test:release`, and `npm run deploy:live` with nothing typed in front. Check afterwards that the served `main-*.js` is the one in `dist/`.

## 8. Rollback

- **Instant kill switch (no deploy):** `update public.progression_settings set value = 0 where key = 'marker_photos_enabled'` — every function refuses, photos stop being served, no XP moves. Existing data stays.
- **Frontend:** redeploy the previous bundle (or remove the flag from the build). No frontend release is part of this handoff.
- **Functions:** `npx supabase functions delete marker-photo-upload` etc. only if required; not needed with the switch at 0.
- **Database:** migrations are additive. **Do not** drop tables, the ledger rows (source `marker`), the bucket or the objects as an automatic rollback: that destroys XP history and user photos and needs a separate owner decision and a backup. If a bug mis-credits XP, correct it with `admin_adjust_xp` and a reason; if entitlements drift, `admin_verify_marker_xp()` finds them.
- **Dry-run of a code rollback:** the previous `award_xp` body does not know source `marker`; never roll the `award_xp` / `my_xp_history` definitions back to the pre-Phase-3 text while `marker` ledger rows exist (later migrations that redefine `award_xp` must keep `'marker'` and the `pc:%:r%` rule).

## 9. Outstanding risks and tests that need production or a device

| # | Risk / unverified item |
|---|---|
| R1 | Real Supabase Storage behaviour was never exercised: bucket limits, `upload(..., { upsert: true })` on the retry path, the platform's CORS preflight for custom headers with `verify_jwt = true`, function size/time limits for 300 KB bodies. Covered only by in-memory object-store tests and by reading the existing `area-photo-*` function, which uses the same calls. |
| R2 | No real device test: camera photos, iPhone HEIC (browsers without HEIC decode get a message), 20 MB originals on low-memory phones, mobile keyboard/file-picker focus, screen-reader output. Chromium emulation only. |
| R3 | Egress and cost: every view goes through the function (no CDN, revalidated each time). Five 300 KB photos per marker; watch function invocations/bandwidth, bucket size and the `marker_photo_cleanup_jobs` backlog. |
| R4 | Hosted `auth.users` deletion cascade order versus the `profiles` BEFORE DELETE trigger was tested on PGlite and on local Postgres 16, not on Supabase's auth schema. |
| R5 | Geolocation is client-supplied and spoofable; no anti-fraud claim. Delete-and-recreate of a marker (new id) earns again (approved: no cross-marker limit, no daily cap). Any editor can orphan a marker and thereby reverse others' check-in XP (documented, backlog 12.6). |
| R6 | `award_xp` and `my_xp_history` were redefined (bodies copied from the latest migrations). Any other migration that redefines them later must be rebased on these. |
| R7 | The XP-card does not refresh by itself after an upload (event `markerphotos:xp` is dispatched, nothing listens); list rows have no per-row photo count (backlog 12.5). |
| R8 | Owner-level data decisions recorded in backlog 12.6 (custodian takes other members' photos on trip deletion; account deletion removes the person's uploads). Review before release. |
| R9 | The two-account hosted smoke test (section 6) and the hosted advisor run are not done. |

Do not describe the feature as production-ready until sections 3-6 are done and R1, R2 and R9 are cleared.
