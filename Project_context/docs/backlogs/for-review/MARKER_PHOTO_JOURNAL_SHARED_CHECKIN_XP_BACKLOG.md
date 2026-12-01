# Marker Photo Journal and Shared Check-in XP — Implementation Backlog

**Status (2026-12-01):** Phases 0-6 IMPLEMENTED on `main` (owner-authorized autonomous run; per-phase status, commits, deviations and test results in section 12; final report in 12.7). **NOT deployed, NOT production-ready:** no hosted migration, no bucket, no Edge Function, no secret, no feature flag in any production build. Deployment, authorization checks, smoke test, rollback and risks: `docs/handoffs/active/MARKER_PHOTO_JOURNAL_DEPLOYMENT_HANDOFF.md`. **Scope:** authenticated shared-trip markers plus owner-only private Home galleries. **Source of truth:** repository code and migrations; validate all integration assumptions in Phase 0. **Deployment:** separate owner approval; this document authorizes planning, not migrations or release.

## 1. Goals and non-goals

Make shared trips more social: every joined party member can contribute up to five location photos, see the shared gallery and who checked in, and earn XP for documented visits. Preserve the existing privacy-first offline/local marker experience, avoid photo bytes in JSONB documents, and limit Supabase Storage usage.

Non-goals: public photo hosting, automatic proof of physical flight, leaderboard, proximity-based anti-farming between different markers, daily XP cap, monetary rewards, photo XP for Home markers, and making all private markers remotely stored.

## 2. Approved product rules (normative)

| Item | Decision |
|---|---|
| Shared photo upload | Any currently joined party member; not invited, departed, guest or stranger |
| Shared gallery visibility | All currently joined party members; uploader identified by display name and date |
| Photo deletion | Original uploader or trip owner; other joined members read-only |
| Shared check-in visibility | Joined members see which members checked in and when, **not GPS coordinates** |
| Shared check-in | Unique and permanent per user per stable marker identity; ordinary users cannot clear, repeat or edit it |
| Check-in eligibility | Shared-trip marker, authenticated joined user, >=2 joined members including owner **at check-in time**, accepted position fix |
| Main marker | +30 XP per qualifying member after photo requirement met |
| Side quest | +10 XP per qualifying member after photo requirement met |
| Photo upload | +10 XP to uploader for each of the first five lifetime rewarded successful attachments to that marker |
| Photos | Max five active per marker; 300,000 bytes hard limit after optimization; longest side <=1600 px; preserve aspect ratio; JPEG output; strip EXIF/GPS |
| Upload/check-in ordering | Either may occur first; a later first photo activates previously eligible recorded check-ins |
| Last photo removed | Reverse active check-in XP, but **never delete check-in records** |
| Subsequent photo attached | Restore eligible check-in XP without double credit |
| Upload bonus after deletion | Previously earned upload XP remains; replacing deleted photos does not reset the five lifetime rewarded slots |
| Daily XP cap | None |
| Proximity between markers | No cross-marker proximity limit; retain existing check-in distance/accuracy rule |
| Member leaves | Lose gallery and party check-in visibility; preserve their check-in and earned XP subject to last-photo reversal while trip remains active |
| Trip deleted | Freeze previously earned check-in XP permanently; no further shared awards/reversals triggered by trip deletion |
| Marker survives as private marker | Keep photos for authorized private owner; no further shared XP |
| Home marker | Private owner-only photo gallery, up to five photos; no photo or check-in XP; never shared |
| Achievements | Existing permanent achievement unlocks and peak-tier semantics remain unchanged |

**Important:** Photo upload bonus does not require the uploader to check in; it does require an eligible shared marker, joined membership and a successful durable attachment. Check-in XP does not require that member to upload the photo themselves. Only the server may award/reverse XP.

### Worked examples

- Four joined members; A/B/C check in at a main marker, D does not. A uploads two photos and B uploads one. A +50 (30+20), B +40 (30+10), C +30, D 0. Total 120 XP.
- A/B check in while no photo exists: check-ins recorded, no XP. C uploads first photo: C +10; A/B +30 each. A later photo removal while another remains changes no check-in XP.
- Last active photo deleted: each active +30 check-in entitlement is reversed; uploader's +10 upload XP remains. A replacement photo restores check-in XP once; replacement photo upload XP only if fewer than five lifetime rewarded photo slots have been used.
- A joins later and checks in at a photographed marker while >=2 joined: A earns the usual reward. Joining alone never awards XP.
- Trip deletion does not reverse previously earned XP, even if photo objects are subsequently cleaned up.

## 3. Repository-grounded architecture and integration

- `src/checkin.js`: current check-in uses `RADIUS_M = 300` and `MAX_ACCURACY_M = 150`; preserve behavior unless specifically approved. Geolocation is client-supplied and spoofable; no claim of strong anti-fraud verification.
- `src/checkin-ui.js`: currently saves `checkin` on a local marker and exposes `clear(id)`. Add a **separate shared, server-backed check-in path** and remove user Clear/Undo only for shared check-ins. Preserve private-marker local behavior and existing opt-in geolocation preference.
- `src/sharedtrip/core.js` explicitly excludes Home markers and check-ins from shared documents; do not add GPS/check-ins/photos to the merge document.
- `src/poi-ui.js`, `src/marker-content.js`, `src/marker-host.js`, `src/trips-ui.js`: integrate collapsed marker-list gallery, popup thumbnail/viewer, trip context and check-in status. Confirm actual render ownership before edits.
- `src/areas/photo.js` and `supabase/functions/_shared/area-photo*.js`: reuse safe resizing, decoding, metadata stripping, private-object handling and cleanup patterns, but do **not** modify community-area 1 MB rules.
- `supabase/migrations/20261128100000_community_area_photos.sql`: reference for private bucket, staged/attached lifecycle, service-role Edge Functions and cleanup.
- `supabase/migrations/20261114100000_progression_core.sql` and later progression/XP migrations: `xp_ledger`, `award_xp`, `user_xp`, `progression_settings`, `xp_ledger_guard`, `rank_for`, `evaluate_achievements`; extend with new migration, preserve existing XP invariants.
- `public.shared_trips`, `public.trip_members`, `public.profiles`, shared trip ownership-transfer/deletion RPCs: authoritative membership and owner permissions.
- Read `Project_context/AGENTS.md`, `DATABASE.md`, `PROGRESSION.md`, `DESIGN.md`, `DEVELOPMENT.md` before implementing relevant phases; source beats stale documentation.

## 4. Proposed data model (Phase 0 to validate exact keys)

Use new additive migrations, RLS enabled on every new table, direct table privileges revoked, tightly granted authenticated RPCs and service-role Edge Functions for private object access. Table names provisional:

1. `marker_photo_locations`: immutable `id uuid`, `marker_id` stable client marker identifier, `trip_id` nullable shared trip reference, `owner_user_id` nullable for private scope, `scope` shared/private/home, `marker_kind_snapshot` main/side, `state` active/archived, `created_at`, `archived_at`. Define unique identity and transition constraints so moving, renaming, merging or re-creating a marker never silently resets earned XP. **Phase 0 must verify how marker IDs behave across shared sync, local copies and private fallback.**
2. `marker_photos`: `id`, `location_id`, `uploader_user_id` (privacy-safe retained identity strategy), `storage_key` opaque random, `sha256`, `mime`, `bytes`, `width`, `height`, optional caption, `status` staged/active/removing/deleted, `created_at`, `deleted_at`. Never expose storage keys in public API.
3. `marker_party_checkins`: unique `(location_id,user_id)`, `checked_in_at`, eligibility snapshot including joined-party count and classification, server-side acceptance metadata; no precise coordinates in public responses. Immutable to ordinary users.
4. `marker_photo_reward_slots`: location + lifetime slot number (1..5) + photo + uploader + award reference, unique slot and photo. Deletion does not release a rewarded slot.
5. `marker_checkin_entitlements`: unique location/user, original awarded amount, eligibility snapshot, active/inactive state, transition generation and last XP reference. Reversible by state transition, not by deleting check-in.
6. `marker_photo_cleanup_jobs`: object key, action, attempts, next retry, state and timestamps; no credentials in table.

Prefer explicit FK constraints and indexes for `(location_id,status)`, `(trip_id,scope)`, `(location_id,user_id)`, XP refs, and cleanup due jobs. Check maximum object count under a location row lock; enforce all caps server-side. Avoid user-id FK cascades that silently delete another member's shared history. Define retention/anonymization explicitly.

### Stable identity and migration risk

Markers currently live inside versioned JSONB documents, not independent SQL rows. A server must validate that a marker belongs to the authenticated trip and is of eligible type before attaching a photo or check-in. Do not trust a caller-supplied marker ID, kind, coordinate or trip ID without comparing to the authoritative shared-trip document. Protect against a concurrent marker edit/deletion during upload or check-in (lock/transaction and version check). Do not let moving between shared/private trips create a second XP identity.

### XP accounting

- Add distinct ledger source(s) through additive migrations, extending every source check/validator, `award_xp` call site, history context, admin read, and achievement evaluation as needed. Configure 30/10/10 via progression settings, not client constants.
- Use immutable event refs with a generation/sequence: `photo-upload:<location>:<slot>`, `photo-checkin:<location>:<user>:award:<generation>`, `...:reverse:<generation>`. Existing `xp_ledger` unique `(user_id,source,ref)` ensures idempotency. Keep ledger append-only.
- Award/reverse only on a server-locked state transition; handle simultaneous photo attach/remove and check-ins; no double credit or double reversal.
- Existing XP cannot drop below zero. Use **applied** negative amount, not requested amount, in entitlement accounting; restoration must compensate actual prior reversal so cycles cannot inflate net XP. Design and test the corner case where an administrative deduction has already lowered total XP.
- No check-in cancellation RPC for ordinary users. Admin correction, if needed, must be a separate audited capability and not silently erase check-in history.
- Classification and qualifying-party size are snapshots at check-in; later marker edits or party departures do not retroactively increase award value. A previously eligible check-in can become photo-eligible later while the trip is active; no retroactive award from a newly formed party for a check-in recorded when fewer than two were joined.
- Distinguish photo deletion (may reverse) from trip deletion (freeze XP); ensure cleanup triggers do not conflate the two.
- Existing permanent achievements and peak-tier semantics remain, even if current XP is later reduced.

## 5. Storage and photo-processing contract

- New private `marker-photos` Supabase Storage bucket, `public=false`, hard maximum 300000 bytes, JPEG only for optimized output. All reads/writes via authenticated Edge Functions with server-side role and ownership checks; do not grant broad direct object listing/read/write to anon/authenticated.
- Input JPEG/PNG/WebP supported; inspect actual browser capabilities for HEIC/HEIF and show a clear unsupported-format message where decoding is unavailable. Reject excessive originals (suggest 20 MB; finalize in Phase 0 based on mobile memory testing). Validate magic bytes, decoded dimensions, file type and payload size server-side.
- Browser resize longest side to <=1600 without upscaling; preserve aspect ratio, strip EXIF/GPS via canvas re-encode, adapt JPEG quality and resolution to <=300000 bytes. Reject if acceptable minimum quality/dimensions cannot be met; never silently crop the stored original.
- Square/consistent thumbnails may be center-cropped by CSS `object-fit:cover`; viewer must display full uncropped image with `object-fit:contain`. Lazy-load thumbnails and avoid fetching all photos while marker sections are collapsed.
- Stage upload with short-lived idempotency token; validate before final attach; commit metadata and XP only on confirmed durable attachment. Failed, abandoned or partially removed objects enter cleanup queue. No XP on failed/staged upload.
- Return photo bytes or short-lived authorized URLs only after checking **current** joined membership or private ownership. Note signed URLs cannot be revoked after issuance until expiry; keep TTL short and do not cache sensitive URLs indefinitely.
- Preserve existing community-area photo bucket, its upload limits, functions and cleanup behavior.
- Monitor bucket size and egress; five 300 KB photos consume <=1.5 MB per fully populated location before overhead.

## 6. Shared/private/Home lifecycle

- **Shared:** any joined member uploads; all joined can view gallery and names/times of check-ins. Invitees, departed users and guests cannot read photo bytes or metadata. Uploader or trip owner deletes. Owner removal of a photo must be audited.
- **Private non-Home:** Phase 0 must confirm whether photo support is desired beyond retained shared-trip markers; minimum v1 obligation is retained private photos after a shared trip deletion, with owner-only access and no new shared XP.
- **Home:** owner-only private gallery, max five photos, no check-in/XP, no shared-trip document inclusion. Protect Home coordinates and media even when account's other trip data is shared.
- **Trip deletion:** before deleting shared trip, atomically mark locations archived/frozen for XP and transfer retained photos of markers that survive to the appropriate private owner. If multiple former party members retain local copies, choose a single authoritative owner/retention policy in Phase 0; do not assume one owner's local marker exists on the server. No automatic XP reversal on trip deletion. If a marker does not survive, delete photos according to retention policy, still without reversing earned XP.
- **Marker deletion:** specify shared deletion and private deletion independently; delete inaccessible/orphan photos and ensure last-photo XP reversal occurs only while active shared trip and actual photo removal. No XP reset by delete/recreate.
- **Member departure/removal:** immediately deny photo access and new check-ins/uploads; preserve their existing check-in, XP history and uploader attribution under account-deletion policy.
- **Account deletion:** reconcile anonymization and retained shared history with current privacy policy; remove personally owned Home/private photos, retain shared photos only where legitimate and anonymize attribution where required. No orphan storage.
- **Trip owner transfer:** keep gallery and check-in state attached to trip; new owner gains moderation authority; former owner no longer has it unless still joined.
- **Offline:** personal check-ins remain local. Shared XP check-ins require server acknowledgement; do not pretend an offline local check-in has been accepted for XP. If queuing offline submissions is introduced, validate location freshness and party eligibility and never grant retroactively without policy approval.

## 7. UI/UX acceptance

- Marker tab: collapsed-by-default `Photos (n/5)` disclosure per marker, responsive thumbnail grid, uploader name/time, Add Photo (when permitted), deletion confirmation and progress/error feedback.
- Map marker popup: photo preview thumbnails and accessible full-screen viewer; no automatic large image loads for every marker.
- Shared check-in row: party member names and check-in times; read-only once recorded. Existing shared check-in button becomes `Checked in` permanently, with no Clear/Undo; no unintended changes to private marker controls.
- Home: owner-only gallery with no XP affordance.
- Explain eligibility: photo required, >=2 joined at check-in, one check-in per member, 30 main/10 side, +10 upload per rewarded photo; photo deletion may reverse check-in XP.
- Show upload XP and check-in XP as separate, contextualized XP history entries. Last-photo removal and restoration must be understandable.
- Preserve light/dark tokens, keyboard and touch accessibility, 320/375/768 px, mobile keyboard focus, empty/loading/error states and photo permission privacy defaults.

## 8. Phased implementation backlog

### Phase 0 — architecture validation and decision gate
Inspect actual marker ID creation, shared merge/deletion, private fallback, trip ownership transfer, account deletion, XP source constraints, Storage/Edge setup, check-in privacy and current deployment configuration. Produce a concise schema/API plan, data-flow diagram and list of blockers. **Explicit blockers:** authoritative private owner on trip deletion with multiple local copies; definition of a surviving marker; whether photo-upload XP is available on shared markers with no check-in; this backlog resolves the latter as YES. Validate photo reward slot policy. No hosted changes.

### Phase 1 — database foundations
Add schema, RLS/grants, private/public scope checks, marker validation, immutable shared check-ins, membership and location indexes, lifecycle guards and audit events. Unit tests for every role and invalid marker identity. No frontend.

### Phase 2 — private photo storage pipeline
Bucket, Edge upload/read/delete, browser compression <=300 KB, EXIF removal, five-photo concurrency and cleanup. Verify shared and Home access separately; no XP yet. Reuse area-photo helpers safely.

### Phase 3 — check-in and reversible XP engine
Implement shared server check-ins and visibility; upload bonuses and entitlement transitions, last-photo reversals, restoration and frozen trip deletion. Add progression history context and extensive idempotency/concurrency tests.

### Phase 4 — gallery and marker UI
Integrate marker list disclosure, popup gallery, viewer, shared check-in roster, upload progress, deletion confirmation, Home privacy, XP explanation and accessibility. Preserve current private/local check-in UX.

### Phase 5 — lifecycle hardening
Test and implement shared marker deletion, transfer, trip deletion/private retention, account deletion, owner changes, member departures, orphan cleanup, audit and privacy copy. Ensure no accidental XP reversals on trip deletion.

### Phase 6 — release readiness
PGlite tests plus true parallel PostgreSQL connections where available; Edge function/object-store integration, cross-account browser tests, mobile and dark theme; quota/egress checks; migration dry-run and rollback plan. Document all deviations, tests and unverified cases. **Do not deploy until explicitly authorized.**

## 9. Required test matrix

1. Joined owner/member upload/read; invited/departed/stranger/anon denied; Home owner-only.
2. JPEG/PNG/WebP processing, HEIC fallback, orientation/aspect ratio, 1600 px and 300000-byte cap, EXIF/GPS stripped, corrupt input refused.
3. Concurrent fifth/sixth photo: exactly five active; retry same token: exactly one attachment/reward.
4. Five lifetime upload XP slots remain exhausted after deleting/replacing photos; uploader bonus +10 only per qualifying slot.
5. One shared check-in per member/marker; no clear/update API; local private check-in clear unchanged.
6. GPS 300 m/150 m boundary, invalid/stale fix, membership and party-size eligibility at check-in time; do not claim GPS cannot be spoofed.
7. Photo first vs check-in first; correct +30 main/+10 side for each checked-in member; no XP to unchecked-in members.
8. Two joined minimum; invited users don't count; late joiners must check in; no party-size retroactive eligibility.
9. Delete one of multiple photos: no reversal; delete last: each active check-in XP reversed exactly once, check-ins retained.
10. Re-upload: restoration once, with no XP inflation after repeated cycles or clamped negative XP.
11. Renaming, moving and reclassifying marker never duplicates XP; original award amount stays fixed.
12. Departed member loses photo access but historical roster/XP persists as designed; ownership transfer and account deletion.
13. Trip deletion freezes XP, does not reverse it; surviving marker retains private photos, no new shared XP.
14. Shared-trip JSONB merge excludes Home/check-in/photo bytes and retains existing marker behavior.
15. Storage failure, metadata failure, cleanup retry and orphan removal never create phantom photo or XP.
16. Concurrent photo removal and check-in; concurrent upload and trip deletion; no unauthorized reads through signed URL after normal expiry.
17. XP ledger sum, user total, entitlement state and history reconcile after every transition; achievements/peak rank semantics preserved.
18. Browser 320/375/768, mobile keyboard, focus, gallery closed by default, popup lazy loading, viewer uncropped, accessible status.
19. Community-area photo, sessions, Steam, Trip Funds and existing public marker functionality regressions pass.
20. Hosted Supabase and real device tests clearly reported as verified or not verified, never assumed.

## 10. Rollout and rollback

1. Phase 0 decisions signed off; review new migrations, function grants, private bucket and Edge Function security.
2. Apply additive DB migrations first (dry-run lists exactly expected files), create bucket, deploy Edge Functions and cleanup scheduler; verify denied anon access and role boundaries.
3. Feature-gate shared UI until backend ready. Run two-account smoke: both joined, upload, photo-first/check-in-first, see each other's check-ins, delete last/reverse, replace/restore, Home private, depart/deny, trip deletion freeze.
4. Deploy frontend with existing validated production flags; monitor errors, storage bytes, bandwidth and cleanup queue.
5. Rollback frontend by disabling feature flag and redeploying prior bundle. Keep additive DB tables to preserve XP history. Never drop ledger/reward tables or storage bucket as an automatic rollback; dropping data is destructive and requires separate owner approval and backup.

## 11. Implementation acceptance and handoff

The feature is complete only when: all approved behaviors above work, no shared check-in can be undone by ordinary users, shared photo access follows current membership, five-photo/300 KB limits are enforced on server, reversible check-in XP reconciles, upload XP cannot be farmed by deletion, Home photos remain private, trip deletion retains earned XP, and deployment has documented migration order and rollback. Maintain per-phase commits, tests and deviation log in this file. Ask the owner only for decisions that materially affect data retention, authorization or irreversible migration behavior.

**Current status:** see section 12 (implementation record).

## 12. Implementation record (autonomous run, started 2026-12-01)

Authorization for this run (owner, 2026-12-01): implement Phases 0-6, commit and push to `main` after each phase, **no** hosted migration, bucket, Edge Function deployment, `gh-pages` change, `deploy:live`, production flag change or production credential. Everything is prepared and left unapplied. The file stays in `for-review/` (lifecycle move is not part of the approved task; AGENTS.md rule 10).

### 12.1 Phase 0 - validated architecture and decisions (2026-12-01)

**Findings from the code (source beats this document's section 3-4 wording):**

| Topic | Finding |
|---|---|
| Marker identity | A marker is an element of `shared_trips.doc->'items'` (JSONB), `id` is a client string (<= 64 chars, `newId()`), there is no SQL marker row. Shared docs exclude `type='residence'` (Home) and the `checkin` field (`check_trip_doc`, `buildSharedDoc`). Side Quest = `isSub === true`, everything else is a main stop. |
| Check-ins today | Purely local (`checkin` on the local marker, lat/lon/acc), 300 m / 150 m rule in `src/checkin.js`, never synced. A shared check-in is therefore a new, separate server record; the local one is untouched. |
| Trip deletion | `delete_shared_trip` and `leave_all_trips` (account deletion, owner without successor) delete the `shared_trips` row; members and versions cascade. Each former member keeps a **local private copy** of the trip and markers (same marker ids). The server cannot see those copies. |
| Ownership transfer | Only through account deletion (`leave_all_trips`: first joined member becomes owner). Gallery and check-ins hang off the trip, so they follow it automatically. |
| XP | `award_xp` (latest body in `20261127130000`) whitelists sources and refuses negative amounts except admin / `attendance` `session:%:rev` / `hosting` `session:%:adj:%`; clamps to the user's total; **a clamped amount of 0 would violate the ledger check**; calls `evaluate_achievements`. Peak tier is a high-water mark. |
| Storage / Edge | `area-photos` private bucket, no storage policy, only service-role Edge handlers (`_shared/area-photo-handlers.js`, Node-testable with PGlite + in-memory store). `inspectJpeg` hard-codes a 200-2000 px rule; community-area rules (1 MB) must stay unchanged. |
| Hosted gating | `deploy-config.js` refuses any unapproved `VITE_` variable and a bundle check; a new flag `VITE_MARKER_PHOTOS` (same pattern as `VITE_TRIP_FUNDS`) is therefore never in a production build. |
| Test infra | `tests/lib-db.mjs` applies every migration to PGlite; `tests/run.mjs` lists suites (new suites must be registered in `UNIT`/`BROWSER`). `psql` client exists locally; no Postgres server was found, so true parallel connections are decided in Phase 6. |

**Decisions (resolving the explicit blockers and minor ambiguities):**

1. **Location identity.** `marker_photo_locations` row per shared marker. Unique key for shared scope is **`marker_id` alone** (partial unique index, `scope='shared'`), not `(trip_id, marker_id)`: a marker that is removed from one shared trip and appears in another is re-bound to the existing row (check-ins, reward slots and entitlements follow, so moving cannot create a second XP identity). A marker that is still active in a different trip is refused (`marker_in_other_trip`). Home/private rows are unique per `(owner_user_id, marker_id)`.
2. **Server validates the marker** against the authoritative `shared_trips.doc` under a `FOR SHARE` lock on the trip row (`save_shared_trip` takes `FOR UPDATE`, so edits and photo/check-in operations serialize). Residence markers are refused. Kind (main/side) is read from the document, never from the caller. **Lock order everywhere: trip row -> location row -> `user_xp` row.**
3. **Check-in record stores no coordinates.** The client sends lat/lon/accuracy/fix age; the server applies the existing 300 m / 150 m rule plus a max fix age (60 s, a setting), stores only distance and accuracy as integers. Rosters show names and times only. (Position is still client-supplied and spoofable; no anti-fraud claim.)
4. **XP entitlement model (reversal without inflation).** Per eligible check-in one entitlement `(location, user)` with `award_amount` (snapshot 30/10), `credited` (net XP currently credited, 0..award_amount), `active`, `generation`. Activate = award `award_amount - credited`; deactivate = reverse `credited`, then `credited -= applied` (the *applied*, possibly clamped, amount). Ledger refs `pc:<loc>:<user>:a<gen>` / `r<gen>` (short form of the proposed refs; the 100-char ref limit forbids the long form), `pu:<loc>:<slot>` for upload XP. If the user's total is 0 no ledger row is written (amount 0 is illegal) but state and generation still move. Activation additionally requires the user to be **currently joined** (a departed member's still-inactive entitlement is not activated; an already active one is still reversible); rejoining triggers a re-sync.
5. **Upload XP** needs an eligible shared marker, joined uploader and a durable attachment; no party-size or check-in requirement; 5 lifetime slots per location, never released.
6. **Marker deleted from an active shared trip** (doc save/restore): the location becomes `orphaned`, its photos are hidden and check-in XP is reversed (consistent with "last photo gone"); photo objects are kept for **14 days** so a re-added marker (merge restore, version restore) gets them and the XP back; after that they are purged. Check-in records and slots are never deleted. *Deviation note:* any editor can thereby cause reversals by deleting a marker; accepted, documented.
7. **Trip deletion custody (owner decision applied).** For markers present in the final document ("surviving": every former member holds a private copy with the same id) location becomes `scope='private'`, **custodian = trip owner at deletion time**, photos retained, entitlements `frozen`, no further shared XP and no reversal. Other members' photos are **not deleted** but become owner-custody only; their uploaders lose view access (they still own the copy of the marker locally, but not the photo). Photos of orphaned markers are queued for deletion. Implication recorded: a non-owner's photos pass into the owner's custody.
8. **Account deletion.** The leaving user's own uploads and Home/private photos are removed (objects queued for deletion; ordinary last-photo rules apply while a trip lives), their check-ins/entitlements/ledger go with the account, reward slots keep the slot with the uploader cleared (slot stays spent), audit rows keep the actor as null. A sweep re-queues photos whose custodian vanished (orphan backstop).
9. **Photos limits.** Optimized JPEG only, <= 300 000 bytes, longest side <= 1600 px, short side >= 16 px (panoramas allowed; community-area limits untouched through an optional limits argument), original <= 20 MB, caption <= 120. Five active+staged (unexpired, 10 min) photos per location counted under the location lock; idempotency token per `(uploader, token)`.
10. **Access path.** Bytes are served only by an Edge Function after a live membership/custody check (`no-store`); no signed URLs are issued, so revocation is immediate. Gallery listing and rosters use authenticated SECURITY DEFINER RPCs; mutation of photos goes through service-role RPCs only.
11. **Feature gate.** Server: `progression_settings` key `marker_photos_enabled` ships `0`; every function refuses with `feature_disabled` until the owner sets it to 1. Client: build flag `VITE_MARKER_PHOTOS=1` (not an approved production flag).
12. **Accepted, documented risks.** Delete-and-recreate of a marker yields a new marker (new id) and so a new reward; the approved rules explicitly allow no cross-marker proximity limit and no daily cap, so this is inherent. Geolocation spoofing is not prevented.

**Blockers:** none requiring the owner. The three owner-level decisions (custodian, upload-without-check-in XP, reward slots) were answered by the owner/this backlog.

**Phase 0 status:** COMPLETE (documentation only).

### 12.2 Phase 1 - database foundation (2026-12-01): COMPLETE
- **Changed:** `supabase/migrations/20261202100000_marker_photo_foundation.sql` (new, unapplied), `tests/db-marker-photos-unit.mjs` (new; registered in `tests/run.mjs`), `supabase/README.md`, `DATABASE.md`.
- **Deviation:** the shared-trip deletion trigger (`marker_trip_deleting`, Phase 5 scope) was pulled forward because the location FK / scope constraint would otherwise break trip deletion. Phase 5 adds the document-update (orphan) hook, account deletion and the purge job.
- **Deviation:** `private` locations may repeat per (custodian, marker) - only `home` is unique per owner - so retention after trip deletion can never collide.
- **Tests:** `node tests/db-marker-photos-unit.mjs` all pass (privileges on all 7 tables and 12 internal functions for visitor and signed-in users, RLS, feature gate, invalid/foreign/Home/cross-trip marker identity, immutable check-ins and photos, size and dimension constraints, no coordinate columns, trip-deletion freeze/retention/purge with no ledger row, account-deletion cascade).
- **Limitation:** PGlite cannot exercise real multi-connection concurrency (Phase 6).

### 12.3 Phase 2 - private photo storage pipeline (2026-12-01): COMPLETE
- **Changed:** `supabase/migrations/20261202110000_marker_photo_pipeline.sql`; `supabase/functions/_shared/marker-photo-handlers.js`; Edge Functions `marker-photo-upload`, `marker-photo`, `marker-photo-cleanup` (+ `config.toml`); `src/markerphotos/image.js` (client optimizer) and `api.js`; `supabase/functions/_shared/area-photo.js` (`inspectJpeg` / `size` take an optional limits argument; default = unchanged community-area rules, `areas-photo-*` suites still pass); tests `db-marker-photos-pipeline-unit` (73), `marker-photo-fn-unit` (46), `markerphotos-image-unit` (23), browser `markerphotos-image` (real Chromium canvas); docs.
- **Behaviour:** see DATABASE.md. Server limits enforced independently of the client (300000 bytes, <= 1600 px, short side >= 16 px, JPEG structure, metadata segments stripped, caption 120). Five-photo cap counts active + live staged under the location row lock; nine simultaneous uploads leave exactly five active. Retried upload token returns the same photo (`duplicate`). Storage failure, marker removed mid-upload and trip deleted mid-upload leave no active photo and no phantom row; the object is removed by the cleanup.
- **Deviation:** Chromium adds an sRGB ICC profile to canvas JPEGs, so the client additionally strips APP1-APP15/COM segments (`stripJpegMetadata`), and the server strips again. No XP yet (hooks are no-ops).
- **Deviation:** the object bytes are streamed through the `marker-photo` function (no signed URLs), so revocation is immediate; cost is function egress. A browser-side object-URL cache is the UI's job (Phase 4).
- **Secrets / deployment (owner, later):** `MARKER_PHOTO_CLEANUP_SECRET` for `marker-photo-cleanup`; a scheduler (e.g. Supabase cron / external) must POST to it every 5-15 minutes with header `x-cleanup-secret`. Uploads and deletions also run a bounded opportunistic cleanup.
- **Not verified here:** real Supabase Storage (bucket limits, upsert semantics of `upload(..., { upsert: true })` on the resume path, function CORS preflight with `verify_jwt = true`), real device HEIC decoding, mobile memory limits with 20 MB originals.

### 12.4 Phase 3 - check-in and reversible XP engine (2026-12-01): COMPLETE
- **Changed:** `supabase/migrations/20261202120000_marker_xp_engine.sql`; `tests/db-marker-xp-unit.mjs` (new, 80+ checks), `tests/lib-markerphotos.mjs` (shared fixture, role-switch mutex because PGlite has one connection); docs (`PROGRESSION.md`, `DATABASE.md`, `supabase/README.md`).
- **Verified (PGlite):** worked example (A +50, B +40, C +30, D 0 = 120); photo-first / check-in-first; unchecked-in members earn nothing; >= 2 joined at check-in time, lone check-in never retroactively eligible, late joiner earns on check-in; 299 m ok / 302 m refused, accuracy 150 ok / 150.5 refused, fix age 61 s refused; duplicate and five simultaneous check-ins -> one record, one award; delete one of many photos -> no change, delete last -> reversal once, check-in records kept; replacement restores once; five lifetime upload slots never released; ten delete/re-upload cycles -> identical XP; clamp at 0 and partial clamp restore exactly what was reversed; peak tier unchanged by a reversal; renaming / moving / reclassifying leaves the award at 30; departed member keeps XP and reversibility but is not re-credited until they rejoin (rejoin trigger restores exactly once); roster shows current members only and no coordinates; history rows with kind; Home photos earn nothing; no function or table path can undo a shared check-in; trip deletion writes no ledger row, freezes entitlements, retained photos deletable with no reversal; `admin_verify_marker_xp` and `admin_verify_xp` both 0 after every scenario.
- **Design decisions made here:** (1) activation of an entitlement requires CURRENT membership, reversal does not (a departed member's XP is still reversed with the marker's last photo, as specified, but they are not credited again by a later photo until they rejoin); (2) the roster shows current members only; (3) `award_xp` allows negative `marker` rows only for refs `pc:%:r%`; (4) an unexpected duplicate ledger key raises and rolls the transition back instead of being ignored (integrity over availability).
- **Not covered by PGlite:** true parallel connections (the mutex serializes them); see Phase 6.

### 12.5 Phase 4 - gallery and marker UI (2026-12-01): COMPLETE (behind `VITE_MARKER_PHOTOS=1`)
- **Changed:** `src/markerphotos/{gate,ui,api,image}.js`, `markerphotos.css`; `src/main.js` (loads the module after sign-in), `src/poi-ui.js` (`setMarkerPhotos`, `photos` dependency), `src/marker-content.js` (disclosure), `src/checkin-ui.js` (shared hook: server check-in for shared-trip markers, no Clear for them, "Checked in with the party (permanent)", private/local behaviour unchanged); tests `tests/markerphotos-ui.mjs` (real Chromium; real migrations, real Edge handlers, in-memory object store) and registration in `tests/run.mjs`.
- **Verified in Chromium (emulated 320 / 375 / 768 px, light and dark tokens):** collapsed by default and no request before opening; list, upload through the real optimizer (<= 300 000 bytes sent), thumbnails square with `object-fit: cover` over the full image, viewer `object-fit: contain` with the aspect ratio kept, focus trap, Escape returns focus, delete with confirmation, five-photo limit hides Add, a member cannot delete another's photo, a stranger gets an alert, Home gallery owner-only with no XP wording, bad GIF/HEIC messages, check-in hook (server record, idempotent repeat, too-far message), roster with times and no positions, no horizontal overflow, controls >= 44 px, no page errors. Existing `checkin` browser suite shows only the baseline "zone data did not load" error; `marker-content` shows the same one failure ("window DOM unchanged: checked-in") with and without this change (verified by stashing).
- **Deviations:** (1) the disclosure lives in the marker WINDOW (detail panel and map popup share it) rather than inside every list row; list rows keep the existing check-in cell (now server-backed for shared markers); a per-row count chip is a follow-up. (2) Photos load only after the disclosure is opened, so the popup shows thumbnails only after opening. (3) After an upload or deletion the module dispatches `document` event `markerphotos:xp`; nothing refreshes the XP card yet (it updates on the next profile open).
- **Not verified:** a real signed-in two-account run through the full app (the harness reaches the real backend code but not `main.js` sign-in), real phones, Safari/Firefox, screen reader output, mobile keyboard behaviour of the file picker.

### 12.6 Phase 5 - lifecycle hardening (2026-12-01): COMPLETE
- **Changed:** `supabase/migrations/20261202130000_marker_lifecycle.sql`; `tests/db-marker-lifecycle-unit.mjs`; docs. (The trip-deletion trigger itself shipped in Phase 1, see 12.2.)
- **Verified (PGlite):** marker deleted by a save -> orphaned, check-in XP reversed once for all, records/slots untouched, photos hidden and unservable, no check-in at a deleted marker; marker returns -> photos and XP restored exactly once; version restore that lacks a marker -> same; 14-day purge, then the marker returns without photos (XP stays reversed until a new photo; slot 1 stays spent, slot 2 rewarded); re-created marker with a new id is a separate identity (accepted, approved rules); marker moved to another shared trip -> same location row re-bound, old photos queued not handed over, audited; owner account deletion -> ownership to the first joined member, new owner moderates, former owner does not; deleting an account queues its photos, wipes its XP, freezes its entitlements, ledger reconciles (`admin_verify_marker_xp`, `admin_verify_xp` = 0); deleting only the sign-in record (profile cascade) still queues photos, removes the person's check-in rows and reverses the check-in XP of a marker whose last photo was theirs; Home and retained private galleries go with the custodian; cleanup completion leaves no `removing` photo.
- **Decisions / implications (owner-visible):**
  1. **Retained galleries and other members' photos.** On trip deletion every surviving marker's photos pass to the trip owner as a private gallery, including photos uploaded by other members; those uploaders lose access to their own uploads. If the owner later deletes their account those retained photos (and the others' uploads inside them) are deleted with it. Alternative (not built): copy-on-delete per uploader, or let uploaders keep read access.
  2. **Account deletion deletes the person's uploaded photos from shared galleries** (privacy-first), which can reverse check-in XP of others when it was the last photo.
  3. **Marker deletion by any editor reverses others' check-in XP** while the marker is gone (restored on return within the same trip, whatever the time; photos only within 14 days).
  4. **Privacy copy (rollout step, NOT edited in the public privacy page because the feature is not live):** "Shared trip photos are stored privately and are visible only to the members currently in the trip. Photos are re-encoded in your browser, which removes location and camera metadata. Shared check-ins record that you were at a marker and when (not where) and are visible to current members. Deleting your account deletes the photos you uploaded."
- **Not verified:** real parallel connections (Phase 6), hosted `auth.users` cascade ordering (PGlite approximates it).

### 12.7 Phase 6 - release readiness and final implementation report (2026-12-01): COMPLETE (not deployed)
**Phase commits on `main`** (each pushed and verified on the remote before the next phase): Phase 0 `fe05e66`, Phase 1 `c0ddc9b`, Phase 2 `94d7605`, Phase 3 `5679bbe`, Phase 4 `49f8f60`, Phase 5 `87cbad6`, Phase 6 = the commit titled "Phase 6 release readiness" (see `git log`).

**New migrations (apply in this order, all additive):** `20261202100000_marker_photo_foundation.sql`, `20261202110000_marker_photo_pipeline.sql`, `20261202120000_marker_xp_engine.sql`, `20261202130000_marker_lifecycle.sql`. **New Edge Functions:** `marker-photo-upload`, `marker-photo`, `marker-photo-cleanup`. **Bucket:** `marker-photos` (private, 300000 bytes, image/jpeg, no policies; created by migration 2). **Secret:** `MARKER_PHOTO_CLEANUP_SECRET`. **Flags:** server `marker_photos_enabled` (ships 0), build `VITE_MARKER_PHOTOS=1` (not approved for production).

**Phase 6 changes:** `tests/db-marker-parallel.mjs` (real PostgreSQL 16 server, one psql process per caller; SKIPs without server binaries; `MARKER_STRESS_OPS` scales the race), `tests/markerphotos-build-unit.mjs` (production-profile build contains nothing of the feature, flagged build does, `deploy:live` refuses the flag), `tests/lib-db.mjs` (exports `PRELUDE`), `src/markerphotos/gate.js` comment, the deployment handoff, `AGENTS.md`, `CURRENT_STATUS.md`.

**Test results (this container, 2026-12-01):**
| Suite | Result |
|---|---|
| `db-marker-photos-unit` (74), `db-marker-photos-pipeline-unit` (73), `db-marker-xp-unit` (80+), `db-marker-lifecycle-unit`, `marker-photo-fn-unit` (46), `markerphotos-image-unit` (23) | all pass |
| `db-marker-parallel` (real Postgres, parallel connections): 14 parallel uploads -> exactly 5 active; same-token stagings -> 1 row; 10 parallel check-ins -> 1 record; 60 and (twice) 200 racing uploads / removals / check-ins / marker deletions -> no deadlock, only domain errors, entitlement state equals photo situation, ledger reconciles; double photo removal -> one wins; trip deletion racing uploads and removals -> no deadlock, all frozen, reconciled | all pass (3 runs) |
| `markerphotos-build-unit` | all pass (flag off: no feature code/strings/CSS/backend calls and `checkDist` ok; flag on: present; no secret names in bundle) |
| `markerphotos-image` (real Chromium canvas), `markerphotos-ui` (real Chromium, real handlers + migrations, 320/375/768 px, dark tokens) | all pass |
| Community-area photo regression: `areas-photo-unit` (48), `areas-photo-fn-unit` (49), `db-areas-photos-unit` (87) | all pass (the shared `inspectJpeg` only gained an optional limits argument) |
| All `db-*` suites (Trip Funds, trips, friends, progression, sessions, Steam, audit, account, XP context ...) | all pass |
| `npm run test:unit` full | 138 pass; failures are exactly the 7 baseline region-data suites (`public/data` is absent here: `region-labels`, `yunnan`, `my-enr51`, `my-atz`, `vn-enr51`, `vn-ad`, `country-groups`), identical to the baseline recorded in `CURRENT_STATUS.md` |
| `deploy-config-unit` | pass (one failure during the full run was my own comment in `gate.js` naming the config file; fixed and re-run) |
| Browser regression with the flag OFF and ON: `checkin`, `marker-host`, `stops`, `poi1`, `marker-content` | only the baseline messages ("zone data did not load", rail/Friends needs the Supabase env, `window DOM unchanged: checked-in`; the last verified identical on stashed baseline code) |
| `npm run build` with and without `VITE_MARKER_PHOTOS=1` | both build (inside `markerphotos-build-unit`) |

**Not run / not possible here (never assumed):** the full `npm test` / `test:release` browser tiers (no `.env.development.local`, no `public/data`; they were never green in this container), hosted Supabase (Storage, CORS preflight, auth cascade, advisors), real devices, Safari/Firefox, a real two-account run through the whole app, `npm run deploy:check` (needs the real public values). **Outstanding risks:** handoff section 9 (R1-R9).

**Deviations from the approved backlog text (consolidated):** location identity is the marker id alone (not trip+marker); refs are the short `pc:` / `pu:` forms; activation needs current membership; rosters show current members only; the gallery disclosure lives in the marker window, not every list row; objects of orphaned markers live 14 days; account deletion removes the person's uploads; the retained-gallery custodian is the trip owner (owner decision) and other members' retained photos become owner-custody only; trip-deletion trigger pulled into Phase 1; no scheduled workflow committed (template in the handoff); XP card does not auto-refresh.

**Verdict:** feature-complete and locally verified, with no unresolved security, XP-integrity or data-loss defect found. It is **not** declared production-ready: hosted Storage behaviour, the two-account smoke test and real-device checks remain (handoff R1, R2, R9).
