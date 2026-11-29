# UAV Companion — Trip Funds Implementation Backlog

Status: **COMPLETED 2026-11-29: the owner reviewed the live release and reported no remaining issues; moved from `trip-funds/` to `completed/trip-funds/`. Evidence: sections 10, 12 and 14 (commits `c4cd718` to `43d78c5`; gh-pages `c975b1511b99`, then `20cc614b3f0c`). Residual risks: section 13 and the end of section 14.** Status history: **Phase 7 (UX enhancements, section 14) DEPLOYED 2026-11-29 (migration `20261130100000` applied, gh-pages `20cc614b3f0c`).** Earlier: **Implemented on `main` 2026-11-29 (phases 0 to 6); **DEPLOYED to production 2026-11-29** (migrations applied, flag approved in `deploy-config.js`, gh-pages `c975b1511b99`); live two-account smoke test not yet run.** Implementation record, deviations, tests and rollout instructions: sections 10 to 13.
**Follow-up 2026-11-29:** late-joining member synchronization fixed in source; additive migration `20261130110000_trip_funds_member_sync.sql` awaits local-owner review/application to hosted Supabase. No frontend deployment. Details and verification: section 15. The earlier release history above is preserved.

Repository: `muffinMonday/uav-companion`, branch `main`
Scope: Opt-in common fund attached to an existing shared trip; bookkeeping only, no money transmission.


## Companion UI references

- [Interactive HTML prototype](trip-funds-prototype.html) — browser-viewable design reference with mock-only state.
- [UI and interaction specification](UI_SPEC.md) — required screens, responsive behavior, accessibility and prototype limitations.
- **Precedence:** This backlog is authoritative for business rules, security, accounting and schema. The UI specification is authoritative for intended interaction details. The HTML is illustrative and must never be treated as production code or a security implementation.

## 1. Confirmed product decisions

- Only the trip owner enables/disables the fund and appoints/replaces its manager. The manager must be a joined trip member; owner may appoint themselves.
- The manager initiates contribution requests to individual members; members can submit their own deposit offers/requests for manager approval. The fund manager alone confirms receipt of actual funds before a contribution is posted.
- All joined trip members can read the fund's current balance, requests, expenditure allocations, and full ledger; only authorized actors can mutate it.
- An individual member's accounting balance can be negative. The physical common fund cannot go negative in v1.
- Leaving/removal preserves financial history and the member's accounting balance, but revokes access to current fund data after departure. The former member's balance is still visible to remaining members in the ledger.
- Default expenditure allocation is equal among eligible selected participants. Manager can manually enter amounts or use proportional sliders; amounts must sum exactly to the expense.
- One fund currency per trip, fixed after the first posted transaction. No FX, card processing, payouts, or automatic banking integrations in v1.

## 2. Repository-grounded integration points

- `src/party-ui.js`: currently renders the Party Members section, owner actions, member list and invitation controls. Add owner-only activation/manager designation, status summary and Open Trip Funds button. Reuse `loadMembers`/membership refresh patterns; do not overload the existing live-location controls.
- `src/trips-ui.js`: integrates party UI using `setParty(p) { party = p; p.attach({ refresh: render }); render(); }`. Preserve this contract and current trip rendering.
- `src/sharedtrip/api.js`: existing RPC adapter for shared-trip collaboration. Implement separate `src/tripfunds/api.js` instead of mixing accounting into itinerary API.
- `src/sharedtrip/core.js` and `src/sharedtrip/engine.js`: shared trip is a revisioned `{v:1, trip, items}` document with three-way merge. Do NOT store funds or financial mutations in this document or local offline merge flow.
- `supabase/migrations/20261111140000_shared_trips.sql`: `shared_trips` keyed by UUID; `trip_members` has UUID membership ID, user ID, role `owner|editor`, status `invited|joined`, and unique `(trip_id,user_id)`; shared trips currently have max 10 members. Financial manager is a separate role, not a change to trip role.
- `motor-diagnostics/index.html` and `motor-diagnostics/user.js`: reference pattern for dedicated Vite entry page. New proposed entry: `trip-funds/index.html`, `trip-funds/user.js`. Inspect actual Vite multi-page config, build manifest, routing and GitHub Pages base handling before implementation.
- `supabase/migrations/`: use additive, reviewed migration(s). Follow the existing project's RPC / `security definer` / revoked table access conventions and Supabase deployment instructions.
- `tests/party.mjs`, `tests/sharedtrip-unit.mjs`, `tests/db-trips-unit.mjs`, `tests/trips-live.mjs`: regression coverage. Add dedicated financial model, DB integration and browser suites.
- `scripts/deploy-config.js`, `scripts/deploy-live.js`, `scripts/check-dist.js`: inspect and extend production bundle verification for the new page. Use the current validated deploy workflow; never bypass its environment checks.

## 3. Financial semantics and invariants

Amounts are stored as signed integer minor units (`bigint` or constrained numeric integers), never JavaScript floating-point money. The fund has an ISO-4217 currency and currency-specific minor unit precision (v1 may restrict supported currencies to those with 2 decimals, explicitly validated). All client inputs are converted and validated server-side. Choose and document supported currencies before UI launch.

Ledger concepts:
- Confirmed contribution: adds cash to common fund and increases contributor's member balance.
- Posted expense: subtracts cash from common fund and allocates expense shares to designated members; member balances may become negative.
- Correction: a new reversal and optional replacement entry, never a silent update or deletion of posted transactions.
- Pending contribution requests: no impact on balances.

For each member, `net_balance = confirmed_contributions - allocated_expenses + applicable_adjustments`. Physical pool cash = sum(confirmed cash inflows) - sum(posted cash outflows). The sum of all member net balances must equal physical pool cash, including departed members. Refunds/settlements, if added, must debit both cash and the appropriate member balance in a balanced entry.

Important: A negative member balance is an accounting obligation, not an authorization to spend cash the pool does not possess. Reject an expense if it would make total physical cash negative. Member balances can be negative even when total cash is nonnegative.

Default split eligibility: joined members selected at expense creation; default select all currently joined members, including manager/owner. Preserve immutable participant user IDs and display-name snapshots. Departed members remain in historical allocations but are not automatically selected for new expenses. Explicit historical-member allocations should be a separately decided workflow, not implicit.

For an equal split, distribute integer rounding remainder deterministically (e.g., stable sorted member UUID order) and document it. For sliders, normalize weight values server-side and use largest-remainder allocation with deterministic ties. Manual values must sum exactly to expense total. Server recomputes allocations; never trust browser-provided computed totals.

## 4. Proposed database model

Names are provisional; Claude should confirm existing conventions and collisions before migration.

### `trip_funds`
- `id uuid primary key`, `trip_id uuid unique not null references shared_trips(id)`
- `enabled boolean not null default true`, `state text check (state in ('active','closed'))`
- `currency text not null`, `manager_user_id uuid not null`
- `created_by uuid not null`, `created_at`, `updated_at`, `closed_at`
- `revision bigint not null default 1` for efficient refresh / optimistic metadata changes
- Server validates manager is currently joined on activation and reassignment; owner-only settings RPC.

### `trip_fund_requests`
- `id uuid primary key`, `fund_id uuid not null`, `requester_user_id uuid not null`, `member_user_id uuid not null`
- `direction text check (direction in ('manager_to_member','member_to_manager'))`
- `amount_minor bigint not null check (amount_minor > 0)`, `note text`, `status text check (status in ('pending','approved','rejected','cancelled'))`
- `created_at`, `resolved_at`, `resolved_by`, `ledger_transaction_id uuid unique nullable`
- Manager-initiated request targets a member; member-initiated request represents a proposed deposit by that member. Only the manager's confirmation posts cash. Manager approval must not claim actual electronic payment verification.
- Consider a separate `acknowledged_at` / `acknowledged_by` for members acknowledging a manager request, without treating acknowledgement as receipt.

### `trip_fund_transactions`
- `id uuid primary key`, `fund_id uuid not null`, `kind text check (kind in ('contribution','expense','reversal'))`
- `amount_minor bigint not null check (amount_minor > 0)`, `description text`, `occurred_on date`, `created_at`, `created_by uuid`
- `related_request_id uuid nullable`, `reverses_transaction_id uuid nullable unique`, `idempotency_key uuid not null`, unique `(fund_id,idempotency_key)`
- Snapshot manager/actor display metadata as needed; avoid relying on mutable profile names.
- Define reversal direction by referencing original kind and amounts; do not permit reversal of a reversal without explicit validated workflow.

### `trip_fund_allocations`
- `transaction_id uuid references trip_fund_transactions(id)`, `member_user_id uuid`, `member_display_name_snapshot text`, `amount_minor bigint not null check (amount_minor >= 0)`
- primary key `(transaction_id,member_user_id)`
- Expense allocation amounts must sum to expense amount; contributions have one beneficiary allocation or an equivalent normalized ledger posting. If using separate ledger legs instead, ensure double-entry-like balance constraints are provable.

### `trip_fund_audit_events` (recommended)
- Immutable metadata for fund activation, manager reassignment, request state transitions, closure and corrections; actor, action, timestamp, entity ID, safe old/new state.

Identity / deletion consideration: `auth.users` cascade behavior may erase financial evidence. Use stable non-personally-identifying historical identity snapshots and explicit deletion handling; avoid FK cascades that silently delete historical ledger rows. Assess the existing `delete-account` Edge Function and shared-trip deletion RPC. Do not promise permanent retention after account deletion without reconciling privacy/deletion policy and applicable obligations.

## 5. RPC and authorization contract

Proposed RPCs (exact names can follow repo conventions):
- `get_trip_fund_summary(p_trip)` — joined member; returns fund state, currency, cash balance, member net balances, manager identity, revision.
- `list_trip_fund_activity(p_trip,p_cursor,p_limit)` — joined member; paginated immutable ledger and requests.
- `enable_trip_fund(p_trip,p_currency,p_manager)` — owner only; one fund per shared trip; idempotent activation rules.
- `set_trip_fund_manager(p_trip,p_manager)` — owner only; target joined; atomic reassignment.
- `create_fund_request(p_trip,p_target,p_amount_minor,p_note,p_idempotency_key)` — manager to member, or member to self/manager; validate direction from authenticated actor, never client-supplied role.
- `acknowledge_fund_request(p_request)` — targeted member optional acknowledgement; no ledger impact.
- `resolve_fund_request(p_request,p_action,p_idempotency_key)` — manager approves only after confirming external receipt; inserts contribution and resolves request in same transaction; rejects/cancels without posting.
- `record_trip_fund_expense(p_trip,p_amount_minor,p_description,p_date,p_allocations,p_idempotency_key)` — manager only; server validates currency, exact allocation sum, cash availability, membership/allowed historical allocations, atomic transaction.
- `reverse_trip_fund_transaction(p_transaction,p_reason,p_idempotency_key)` — manager only; preserve history; recheck resulting cash cannot go negative; audit.
- `close_trip_fund(p_trip)` — owner only; require explicit handling of remaining cash, pending requests, negative member balances; close read-only rather than delete.

Security:
- Enable RLS and revoke direct writes to finance tables; expose least-privilege RPCs. If using `security definer`, set fixed `search_path`, qualify objects, check `auth.uid()` and trip membership on every call, and limit EXECUTE grants.
- Joined members can read; invited, departed, guest, unrelated user cannot. Owner is not automatically manager for financial mutations unless assigned.
- Use database transactions and row-level locking (`SELECT ... FOR UPDATE` on fund row) for approvals, expenses and reversals; enforce idempotency unique constraints and replay response semantics.
- No money amounts or financial records in public trip documents, map layers, logs, analytics, or shared URL query strings. Do not expose arbitrary user IDs in public endpoints.
- Rate limit request creation, enforce positive bounded amounts, note lengths, pagination, and abuse protections.

## 6. Delivery phases and acceptance criteria

### Phase 0 — Reconnaissance and decisions (no code changes)
- Inspect current Vite configuration, `party-ui.js` render/refresh lifecycle, session/auth handling, shared-trip deletion and account deletion, privacy policy, DB test harness, and deployment safeguards.
- Confirm currency policy, manager reassignment when manager leaves, outstanding requests on member removal, cash settlement/refunds, and how standalone page gets trip context securely (trip UUID in URL is an identifier, not authorization).
- Produce final migration and API design; identify backwards compatibility risks.
- **Acceptance:** design is repo-grounded; no existing collaboration semantics changed; unresolved choices are explicitly surfaced rather than guessed.

### Phase 1 — Database foundation and permissions
- Add schema, indexes, constraints, RLS and minimum RPCs for fund activation/manager assignment/read summary.
- Add DB tests for owner, manager, joined member, invited user, departed user, unrelated user and guest.
- **Acceptance:** unauthorized operations fail server-side; no funds in shared document; new migration applies cleanly and can be safely rolled forward; summary of new fund is zero.

### Phase 2 — Contribution requests and confirmation
- Implement both request directions, pending list, manager receipt confirmation, rejection/cancellation, audit and idempotency.
- Do not increment balances on request creation or member acknowledgement.
- **Acceptance:** one confirmed deposit creates exactly one posted contribution; duplicate approval or retries never double-credit; simultaneous approvals reconcile; non-manager cannot approve.

### Phase 3 — Expense engine and allocation math
- Implement expense posting with default equal split, manual amount allocation, weighted slider allocation, deterministic rounding and reversals.
- **Acceptance:** exact sums in minor units; negative individual balances allowed; physical cash never below zero; concurrent expenses cannot overspend; retries do not double-post; transaction history immutable.

### Phase 4 — Standalone UI and Party tab integration
- Add `trip-funds/index.html`, `trip-funds/user.js`, and modular `src/tripfunds/{api,core,ui}.js` (adjust to repo patterns).
- Party section shows Enable Trip Funds for owner when disabled; once active shows remaining cash, manager and Open Trip Funds for all joined members.
- Standalone UI: overview, member balances, pending requests, request creation, manager approvals, record expense, equal/manual/sliders, activity, settings (owner-only).
- Responsive touch-first design, accessible controls, keyboard focus persistence, loading/error/empty states, theme parity and no duplicate DOM rerender on virtual-keyboard resize.
- **Acceptance:** every role sees only allowed actions; page cannot expose data when user signs out or is removed; opening/closing preserves trip navigation; no regression in trip panel or map performance.

### Phase 5 — Membership and lifecycle hardening
- Manager reassignment before removing manager; define safe fallback if account disappears. Preserve financial history for departed members, including member balances and snapshots; remove their access immediately.
- Handle pending requests when member leaves, fund closure with nonzero balance, trip deletion and account deletion with explicit user-facing warnings and policy-compliant handling.
- Add transaction reversals and a server-side reconciliation diagnostic (sum of allocations equals ledger cash balance).
- **Acceptance:** no orphaned active manager, no disappearing historical balances, no unauthorized read after removal, and lifecycle actions never silently corrupt financial records.

### Phase 6 — Release and deployment
- Add unit tests, DB integration tests, browser tests and adversarial concurrency tests. Update existing test tier/impact mappings without deleting unrelated tests.
- Update privacy wording to explain financial records are shared with joined trip members, kept as bookkeeping data, and are not payments or bank verification.
- Extend build/deploy checks to include new page and avoid production flag regressions. Deploy DB migration before client; feature gate UI until backend available; document rollback strategy for code and additive migration.
- **Acceptance:** fast/release/full suites relevant to changed code pass; production bundle includes Trip Funds; no existing production feature flags lost; live smoke tests for manager and member pass.

## 7. Required test matrix

1. Owner can enable, assign/reassign manager; non-owner cannot.
2. Joined members can read all ledger entries; invited, departed, unrelated and guest cannot.
3. Manager requests a deposit; member acknowledges; cash unchanged until manager confirms receipt.
4. Member submits a deposit request; manager confirms; exactly one contribution posted.
5. Repeated submit, network timeout and two-device approval produce one transaction.
6. Expense of 100.00 across three participants allocates 33.34 / 33.33 / 33.33 deterministically.
7. Manual and slider allocation sum exactly, including zeros and fractional input validation.
8. A member may go negative, but physical fund may not.
9. Two concurrent expenses against limited cash cannot overspend.
10. A departed member remains in historical ledger and balance totals; loses read/write access.
11. Manager departure/removal and owner reassignment follow explicit lifecycle policy.
12. Reversal restores appropriate balances without mutating prior transaction.
13. Trip deletion and account deletion honor documented retention/deletion behavior.
14. Mobile keyboard does not dismiss while editing notes or allocations; focus/selection retained.
15. Vite multi-page build and production deployment check include new entry and existing flags.
16. Ledger summary reconciles to transactions and allocation legs under all test scenarios.

## 8. Suggested Claude execution instructions

> Implement only the current phase after reading this backlog and the named repository files. First inspect the current branch and migration state, then provide a short phase-specific plan. Do not change the shared-trip merge document, owner/editor membership roles, or unrelated trip UI. Use server-side authorization and atomic, idempotent financial RPCs. Test both positive and negative permission cases. Update this backlog with completed work and evidence. Commit each phase separately. Do not deploy financial migrations or the feature to production until explicitly authorized; identify any policy or lifecycle decisions that need owner approval before proceeding.

## 9. Open questions to resolve before coding financial mutations

- Which currencies will be supported in v1 (SGD only, any two-decimal currency, or full ISO-4217 minor-unit support)?
- Can a manager approve their own deposit request, or must the owner countersign it? Recommendation: owner countersign manager's own contributions for separation of duties, unless owner is manager, in which case clearly label self-confirmation.
- Should members be able to propose expenses, or only manager record them? Current scope: manager records expenses only.
- Is the pool cash physically held by the fund manager? Clarify that the app cannot verify custody or transfer.
- How are leftover funds refunded, or members' negative balances settled at close? Recommend separate, audited refund/settlement transactions in a follow-up scope rather than fabricating an adjustment.
- What is the retention policy if the trip is deleted or an account is erased? Must reconcile with current privacy/account deletion promises before deployment.


## 10. Implementation record (2026-11-29)

Status: Phases 0 to 6 implemented and pushed to `main`; **not deployed, no migration applied to any hosted project, UI absent from every production build** (build flag `VITE_TRIP_FUNDS=1`, deliberately not an approved production flag). Phase 5 (database lifecycle) was delivered before Phase 4 (UI) so the UI was built against the final API; the UI's Settings screen needed `close_trip_fund`.

| Phase | Commit | Delivered |
| --- | --- | --- |
| 0 | (this section) | Validated against `shared_trips`, `trip_members`, `leave_trip`, `remove_member`, `delete_shared_trip`, `leave_all_trips` (account deletion), the PGlite harness, the Vite multi-page config, `deploy-config.js`. Decisions in section 11. |
| 1 | `c4cd718` | Migration `20261129100000_trip_funds_foundation.sql`: six tables, RLS, immutability triggers, `enable_trip_fund`, `set_trip_fund_manager`, `get_trip_fund_summary`. |
| 2 | `cdfdd12` | `20261129110000_trip_funds_requests.sql`: both request directions, acknowledgement, manager confirmation (one idempotent contribution), `list_trip_fund_activity`. |
| 3 | `b33dc99` | `20261129120000_trip_funds_expenses.sql`: `tf_split` (equal / manual / weights), `record_trip_fund_expense`, `reverse_trip_fund_transaction`. |
| 5 | `3a4d172` | `20261129130000_trip_funds_lifecycle.sql`: departure trigger, `close_trip_fund`, `get_trip_fund_reconciliation`, guarded `delete_shared_trip`. |
| 4 | `2ec1030` | `src/tripfunds/{core,api,ui,party-section}.js`, `tripfunds.css`, `trip-funds/index.html` + `user.js`, Party Members integration, Vite entry behind the flag. |
| 6 | this documentation commit and the one before it | `tripfunds-build-unit`, test registration, docs, rollout instructions. |

**Deviations from the original design (all deliberate, simplest secure choice):**
- `trip_funds.enabled` was dropped: a closed fund is the disabled state, and it is permanent (no re-enable in v1).
- Allocations store a signed `balance_delta_minor` instead of an unsigned amount plus direction; transactions store a signed `cash_delta_minor`. The invariant "every transaction's allocations add up to its cash change" is checked by `get_trip_fund_reconciliation` and the tests.
- Members are named by a per-fund participant id (summary, activity), not by their user id; the owner appoints the manager by the existing trip-member id.
- Currency cannot change at all after enabling (stricter than "fixed after the first transaction").
- When the manager leaves, is removed or deletes their account, the owner becomes manager automatically instead of the departure being refused (section 11, item 4).
- Closing needs the owner to confirm that money was settled outside the app; there are no refund or settlement transactions in v1.
- The recommended owner countersignature for the manager's own deposit was not built; such an entry is marked `self_confirmed` and shown as "self-confirmed" (confirmed decision 1 says the manager alone confirms receipt).
- Reversing a reversal is refused (record the entry again); a contribution cannot be reversed while that would take the pool below zero.
- The browser suite needs a dev server started with `VITE_TRIP_FUNDS=1`; on any other server it prints SKIP and tests nothing.
- Privacy wording (Phase 6) is **not yet changed** in `public/privacy.html`, so the live page does not describe an unreleased feature; it is a rollout step (section 12, step 1).

**Tests (run 2026-11-29, this machine, PGlite and headless Chromium; no real Postgres, hosted Supabase, phone or other browser):**
- `db-tripfunds-unit` 136/0: grants and RLS for all six tables, owner / manager / joined / invited / removed / stranger / visitor on every function, summary and activity (no user ids), both request directions, no balance change from a pending request, one contribution under retry and a second device, the 20-open-request limit, `tf_split` rules and 300 random splits, 100.00 over three, a member negative while the pool is not, overspend refused to the cent, reversals (original untouched, once only, pool never below zero), departures, manager fallback, account deletion (`leave_all_trips`), closing, trip deletion guard and cascade, reconciliation.
- `tripfunds-core-unit` 45/0: parsing and formatting, sliders (500 random moves), and 400 random splits compared with the database's `tf_split` (the browser preview and the server agree on validity and every share).
- `tripfunds-build-unit` 10/0: real Vite builds with and without the flag; the production-profile build has no Trip Funds code or page and passes `checkDist`; `deploy:live` aborts if `VITE_TRIP_FUNDS` is set.
- Browser `tripfunds` 58/0 (against `VITE_TRIP_FUNDS=1 npm run dev`): Party section for owner and member, signed-out / invalid / stranger pages, both roles end to end, XSS note stays text, inline confirmations, keyboard focus and selection kept across a resize and a refresh, reversal, manager change, removal blanks the page, 320 / 375 / 768 px without sideways scroll, 44 px tabs, dark theme.
- Regression: `party` 33/0 with the flag on; `db-trips-unit`, `db-account-unit`, `db-friends-unit`, `delete-account-unit`, `deploy-config-unit` pass; `npm run test:release` on the default (flag-off) dev server: all 161 suites passed (408 s); the `tripfunds` browser suite reports SKIP there by design.
- **Not verified:** true concurrency (PGlite has one connection: the `for update` lock is exercised only by sequential retries, not two simultaneous transactions); the hosted Supabase gateway, grants and `functions` behaviour for the new RPCs; a real phone keyboard; Safari and Firefox; the live smoke test with real accounts; load.

## 11. Phase 0 decisions (open questions of section 9, resolved)

1. **Currencies:** SGD, USD, EUR, GBP, AUD, CAD, NZD, MYR, CNY, HKD, CHF (all two decimals); chosen at enable time; no FX.
2. **Manager approving their own deposit:** allowed, marked self-confirmed in the ledger and the audit log; no owner countersignature (a follow-up if wanted).
3. **Expenses:** only the manager records them. Only current trip members can share a new expense; a departed member is never charged.
4. **Manager leaves, is removed, or the account is deleted:** the owner becomes manager at once, pending requests of the departing member are cancelled, an audit event is written. (`leave_trip` and `remove_member` are unchanged, so existing trips behave as before.)
5. **Custody:** the UI states on every screen that it is bookkeeping only and that the app cannot verify custody, payment or transfer.
6. **Leftover cash and negative balances at close:** no refund transactions in v1; the owner confirms settlement outside the app, the figures stay on the closed ledger.
7. **Trip deletion:** refused while the fund is active and has entries or open requests; the owner closes the fund first. A closed or empty fund is deleted with the trip. **Account deletion:** `leave_all_trips` already hands the trip to the member who joined first (or deletes it when nobody else is in it); the fund follows the trip; if the manager is the deleted account the new owner becomes manager. A person's financial ids and the name snapshot they had are kept in other members' fund history. **Owner decision needed before rollout:** whether account deletion should replace that snapshot with "Former member" (not built; see section 12).
8. **Standalone window context:** `/trip-funds/?trip=<id>`; the id is only an identifier. Same origin, same Supabase session as the app; every RPC is authorised by the database; signed out, removed or never a member shows nothing.

## 12. Production rollout (steps 1 to 5 performed 2026-11-29 on the owner's instruction; step 6, the live two-account smoke test, is NOT done)

Order matters: database first, then privacy text and the flag, then the frontend. Nothing below has been run.

1. **Privacy wording** (commit before the deploy): in `public/privacy.html` and the in-app privacy text, state that Trip Funds records (amounts, descriptions, names and who confirmed what) are shared with every joined member of the trip, are bookkeeping only and not payments or bank verification, stay after a member leaves (visible to the remaining members), are deleted with the trip once its fund is closed, and that an account deletion does not erase the other members' record of it (or implement the anonymisation decision first).
2. **Migrations** (owner): `npx supabase db push --remote --dry-run` must list exactly `20261129100000`, `20261129110000`, `20261129120000`, `20261129130000` (and nothing earlier that is pending: `20261121100000_trip_routes.sql` is separately not applied; confirm what the dry run lists). Then `npx supabase db push --remote --yes`, then a second dry run that says up to date. The migrations are additive; the only existing function replaced is `delete_shared_trip` (new guard).
3. **Backend smoke checks** (read-only, as anonymous): `get_trip_fund_summary` with a random trip returns 401/permission denied; the six tables are not selectable; `tf_*` helpers are not callable.
4. **Enable the flag in the deployment configuration** (a reviewed commit): in `scripts/deploy-config.js` add `VITE_TRIP_FUNDS: '1'` to `PRODUCTION_FLAGS`, `VITE_TRIP_FUNDS: 'Enable Trip Funds'` to `FLAG_MARKERS`, `VITE_TRIP_FUNDS: ['trip-funds/index.html']` to `FLAG_PAGES`; update `tests/deploy-config-unit.mjs` (the four-flags assertion) and `tests/tripfunds-build-unit.mjs` (its first assertions expect the flag to be absent), then `npm run deploy:check`.
5. **Frontend:** `npm run deploy:live` with nothing typed in front of it. Afterwards: the served `main-*.js` is the one in `dist/`; `/trip-funds/` returns 200; the Party Members section of a shared trip you own shows the Enable form; the live page still shows the new shell.
6. **Live smoke test with two real accounts** (owner and member): enable with a test trip, offer and confirm a deposit, record an expense, reverse it, remove the member (their window blanks on the next refresh), close the fund, delete the test trip. Not yet done anywhere; not covered by any claim above.
7. **Rollback:** frontend: redeploy the previous gh-pages commit (the section and page disappear; nothing else changes). Database: nothing needs rolling back for the app to work (the functions are only called by the flagged UI); to remove the feature entirely, drop the six `trip_fund_*` / `trip_funds` tables and the `tf_*`, `*_trip_fund_*`, `*_fund_request*` functions and the trigger `trip_fund_member_left` on `trip_members`, and restore `delete_shared_trip` from `20261111140000_shared_trips.sql`. **Dropping the tables deletes all fund records irreversibly**; take a backup first if any real fund has entries.

## 13. Residual risks and follow-ups

- Concurrency under real parallel connections is argued from the row lock and unique keys but not exercised (PGlite is single-connection); the owner's live smoke test should include two devices confirming the same request.
- Retention and anonymisation on account deletion (section 11, item 7) is an open owner decision; the name snapshot stays in other members' history.
- No refund or settlement transactions, no FX, no expense proposals by members, no owner countersignature, no re-opening a closed fund (all deliberately out of v1).
- The party section's fund summary can lag by up to 20 seconds or the next party refresh for a member whose trip just got a fund.
- Older cached app versions do not know the section; they simply do not show it.

## 14. Phase 7 — UX enhancements (2026-11-29/30)

Status: **implemented on `main`; migration `20261130100000` and frontend deployment: see the evidence table at the end of this section.** Authorised by the owner as an autonomous release for this phase only.

**Delivered**
1. **Controls relocated.** Enable / Open Trip Funds moved from Party Members to a Trip Funds block on the trip's detail page (`party.fundsDetail`, called from `trips-ui.js` after the Party Members section). Same rules: only the owner is offered Enable; every joined member sees manager, currency, cash left and Open. Party Members is unchanged apart from no longer containing the block. Each trip card in the Trips list shows a read-only line (manager, remaining common fund, "(closed)") only for a shared trip whose fund is on (`party.fundsCard`).
2. **Batch contribution requests.** "Everyone in party" in the manager's recipient list; the amount is **per member** (never divided). The preview states recipients, per-member amount and aggregate; the manager can include themselves (their own entry is an ordinary deposit offer). One atomic, idempotent call, `create_fund_requests_batch`; the server chooses the recipients; separate pending requests keep individual acknowledgement, confirmation and rejection.
3. **Balance chart.** Diverging horizontal bars on the Overview, below the common fund balance and above the member breakdown: one scale for all members, the zero line placed between the most negative and most positive balance, minimum visible width, zero balance = no bar, departed members marked, long names wrap, rows are at least 44 px, no dependency (CSS only; tokens `--ok`, `--danger`, `--surface-2`, `--fg`).
4. **Member ledger.** Every bar (name, bar, balance) is one `<button>`; it opens a read-only page inside the same window (no second browser window) fed by the paginated `get_trip_fund_member_ledger`. Header: name, balance, confirmed contributions, allocated expenditure. Entries newest first with date and time, description, type and the member's signed amount; expanding one shows the running balance, the whole transaction amount, the full allocation breakdown, the entry it reverses and the reversal that corrected it (with its reason). Back, Escape and the browser Back button return to the overview with its scroll position and the focus on the member's bar.

**Design decisions and deviations**
- *Recipients are chosen by the server, not sent by the browser.* At the phase 7 release, a member who joined after the fund was switched on had no participant row until something created one; the batch created it. This synchronization bug is fixed by the pending additive migration in section 15: the membership trigger now registers late joiners immediately. A browser-supplied recipient list would have excluded such members or needed an "expected count" check the browser cannot compute. The confirm dialog shows the browser's preview; the reply says how many requests were created and how many members were skipped.
- *Skipped, not duplicated:* a member who already has an open request from the manager is skipped and reported (the preview says so beforehand). A batch where everyone is skipped is refused. The 20-open-requests and 60-per-hour limits count the batch's requests.
- *Retry:* the browser keeps one batch key per attempt until it succeeds or an input changes; a retry after a lost answer is sent as the first attempt was, bypassing the "everyone already has an open request" screen check that the first attempt's own requests would otherwise trigger. The server returns the requests the first call created ("Already sent").
- *Zero-baseline scale:* the zero line moves (left edge when all balances are positive, right edge when all are negative) instead of a fixed centre, so the full width is used; bars of different members remain comparable.
- *Ledger order:* newest first (as the main ledger), with a running balance on each entry; a "chronological" oldest-first view was not built.
- *Card line while loading:* nothing is shown until the first answer arrives (the card cannot know whether a fund exists, and a "checking" line on every shared card would be noise); a fund already known keeps its line, marked "unavailable right now" without a figure when a refresh fails.
- *Back button:* opening a member pushes one history entry so the phone's Back returns to the overview; closing through the page's own Back uses `history.back()` so no entry is left behind.
- The summary cache refreshes at most every 20 s per trip; repaints are merged into one and held back while someone is typing in a field.

**Not built / residual risks:** true two-connection concurrency of `create_fund_requests_batch` is argued from the fund-row lock and the unique index, not exercised (PGlite has one connection); a trip with 10 participants is covered by the pure scale tests and a five-person browser run, not a ten-person browser run; the live smoke test with two real accounts is still the owner's step (section 12, step 6).

**Evidence (2026-11-29, this machine; PGlite and headless Chromium, no real phone or second browser engine)**

| Item | Result |
| --- | --- |
| Commits on `main` | `68ec512` database (migration + `db-tripfunds-ux-unit`), `00de351` UI and browser tests, `327e384` documentation |
| `db-tripfunds-ux-unit` | 82/0: permissions (visitor, stranger, invited, non-manager, departed), validation, per-member amount, atomicity (an injected failure on the second request rolls the batch back; the retry then creates it once), idempotent replay, key reuse, skipped open requests, departed and invited people never asked, late joiners asked, one acknowledgement / confirmation / rejection each, ledger totals equal to the summary for every member over pages of two, running balances, reversal links, departed member readable, limits, no write, no user id |
| `db-tripfunds-unit` (existing) | 136/0 |
| `tripfunds-core-unit` | 58/0 (chart scale incl. all-positive, all-negative, all-zero, ten members, minimum width; batch preview) |
| Browser `tripfunds-ux` | 73/0: controls only on the trip page, Party Members untouched, card line (read-only, loading/unavailable/recovered after a forced failure, no request for unshared trips, no per-repaint requests), batch preview and confirmation, lost-answer retry with the same key, separate tracking, chart values equal to the server's, proportional bars, zero balance, long name, departed member, 320/375/768 px, dark theme, keyboard open / Back / Escape / browser Back, loading / empty / error states, 37-entry pagination, read-only for the manager, focus kept across resize and refresh, stranger and removed member see nothing |
| Browser `tripfunds` (existing, selectors moved) | 58/0; `party` 33/0 |
| `npm run test:release` (dev server with `VITE_TRIP_FUNDS=1`) | 160 of 161 suites clean; `dashboard` had one failing assertion (the Fly in country buttons) in that run and passed 102/0 on three separate repeats: the same load flake recorded on 2026-11-28 |
| Production | migration dry run listed only `20261130100000`; applied with `npx supabase db push --remote --yes`; second dry run up to date; anonymous calls to both new functions get 42501; `npm run deploy:check` then `npm run deploy:live` (check-dist ok, preflight 33 regions, 0 added or removed), gh-pages `20cc614b3f0c`, bundle `main-Bh6VWwV-.js`; served `index.html`, `main-*.js`, `tripFunds-*.js` and `core-*.js` are byte-identical to `dist/`; `/trip-funds/` 200; a headless load of the live site shows the new shell, 0 page errors, and the anonymous Trip Funds page asks to sign in |
| **Not verified live** | the signed-in flows (trip card line, batch request, chart, member ledger) on the real project: no real account was used and no real fund was touched. The owner's two-account smoke test (section 12, step 6) should now also cover: enable from the trip page, the card line, one "Everyone in party" request and its single confirmation, the chart, and a member ledger |

## 15. Late-joining member synchronization fix (2026-11-29)

**Status:** implemented, locally verified, and **hosted migration applied 2026-11-29** (`db push --remote --skip-vault --yes`; post-push dry run: remote up to date). No frontend deployment was required. Live late-joiner smoke test not yet recorded. Earlier status: hosted migration application was pending. Owner authorized a focused commit and push to `main` only, with no hosted database access, frontend deployment, `gh-pages` modification or production flag changes. The original completed release remains in this backlog location; this follow-up does not claim production deployment.

**Bug/root cause:** activation in `20261129100000_trip_funds_foundation.sql` registered the members joined at that moment. `respond_trip_invite` later changed `trip_members.status` to `joined` without registering a fund participant; the lifecycle migration handled only departures. `tf_summary` enumerates participants, so late joiners were absent from balances and the expense picker until another operation happened to register them.

**Fix:** additive `20261130110000_trip_funds_member_sync.sql` (after phase 7). Internal SECURITY DEFINER `trip_fund_member_joined`, empty search path, execution revoked from public/anon/authenticated; AFTER INSERT OR UPDATE OF status on `trip_members`. Joined INSERTs and invited-to-joined transitions lock the fund, exclude closed funds, check for a missing participant and call the existing idempotent `tf_participant`. Revision and updated_at change once per new registration, never for an invitation, duplicate joined update or returning participant. An idempotent backfill repairs currently joined members of active funds and increments revision per inserted participant. No deployed migration is edited.

**Accounting/lifecycle:** a new participant has no allocations and therefore zero balance and no past spending. Future contribution requests, batch requests and expense allocations can target them immediately. Rejoining retains the same participant id, snapshot and historical balance. No transactions, allocations, departed participants or balances are rewritten; closed funds are unchanged. Departure/removal still cancel requests, revoke access and fall back to the owner when the manager departs. RPC permissions and financial accounting functions remain unchanged.

**Test evidence:** `db-tripfunds-joins-unit` reproduces the original failure before the migration (accepted member missing from summary), then passes 38 checks with it: no-fund membership, joined INSERT, invitation acceptance/decline, rollback atomicity, duplicate prevention/revision, internal-function and direct-table denial, zero history, single/batch contributions, future expense allocation, departure/removal and manager fallback, rejoining identity/balance, pre-fix missing-participant fixture, idempotent migration/backfill, invited-only exclusion, closed-fund exclusion, immutable history comparisons and reconciliation. Regression evidence:

| Check | Result |
| --- | --- |
| `node tests/db-tripfunds-joins-unit.mjs` | 38 passed; failed at the missing accepted participant before the migration was added |
| Existing `db-tripfunds-unit` / `db-tripfunds-ux-unit` | 136 / 82 passed |
| `tripfunds-core-unit` / `tripfunds-build-unit` | 58 / 9 passed |
| Shared-trip `db-trips-unit` / `sharedtrip-unit` / `sharedtrip-engine-unit` | 82 / 27 / 50 passed |
| `node tests/run.mjs tripfunds party --jobs 2` (temporary system-Chromium launcher adapter) | All 8 selected suites passed in 135 s, including browser `tripfunds` 58, `tripfunds-ux` 73, `party` 33 |

Browser verification used a local Vite server with the development-only Trip Funds flag, a dummy `.invalid` Supabase URL/key and intercepted HTTP backed by PGlite. No production variables, API keys or hosted database were used. `test-impact/impact.mjs --dry` selected all 135 unit suites because the suite registry changed; `node tests/run.mjs --unit --jobs 2` completed in 157 s: **133/135 suites passed; all 30 database suites passed**, including `db-audit-unit` (63 checks). Two unrelated, unchanged Vietnam airspace suites failed: `vn-enr51-unit` cannot find git-ignored `data/regions/vn/vn-enr51/approx-provenance.json`; `vn-ad-unit` has a pinned hash mismatch for the approximate restricted/danger GeoJSON fixtures (their pinned hashes match CRLF; this checkout is LF). The tests and fixture bytes are unchanged from the starting `main` commit `23ce1b7` (verified against `git show HEAD:<path>`). No airspace files or assertions were changed to clear these failures. The initial default-sandbox runner lost child stdout; the reported full run used the environment's normal network-enabled execution so assertion output was captured correctly.

**Later local rollout (not executed in this task):** from an updated checkout linked to the intended Supabase project, with your normal local CLI login/database credentials already configured:

```sh
git switch main
git pull --ff-only origin main
npx supabase migration list --remote
npx supabase db push --remote --dry-run --skip-vault
```

The commands above inspect pending migrations and perform a **dry run**, without applying SQL. Verify the project link and the complete pending list: expect `20261130110000_trip_funds_member_sync.sql` if previous release migrations are already applied. Stop and review any other pending migrations before proceeding; `db push` applies all pending migrations, not just this fix. Preserve the normal database backup/recovery point.

**Actual deployment, only after reviewing that dry run locally:**

```sh
npx supabase db push --remote --skip-vault --yes
npx supabase migration list --remote
npx supabase db push --remote --dry-run --skip-vault
```

The first command above **applies pending SQL and the backfill**; the final two verify that nothing remains pending. No frontend deployment is required. These flags were checked against CLI help only; no remote command was executed in this task. `--skip-vault` restricts the push to migrations without updating configured Vault secrets.

**Residual risk:** PGlite uses one connection, so real multi-connection lock contention is not exercised. The fund-row lock serializes registration with existing financial writes/closing, and the existing `(fund_id, user_id)` unique constraint protects identity. The backfill locks active funds while repairing them; actual duration depends on hosted data size. Production application and signed-in live verification were intentionally not performed.

## 16. Notifications and the Activity bell's unread dot (2026-11-30; owner-approved new notification backend)
- **Decision:** the repo had no stored notifications (the bell counted in-memory friend/trip/session items; G1 spec ACT-02 forbade a new backend without approval). The owner approved one small backend on 2026-11-30 for this work. Migration `20261130120000_notifications.sql`: table `notifications` (RLS on, no table grants; unique `(user_id, dedupe_key)`; no FK on `trip_id` so a deleted trip leaves a stale row), internal `tf_notify` / `tf_money`, `unread_notification_count()`, `list_notifications(limit, before)`, `mark_notifications_read(ids|null)` (authenticated only). It also `create or replace`s `create_fund_request`, `acknowledge_fund_request`, `resolve_fund_request` and `create_fund_requests_batch` with only `tf_notify` calls added: accounting, states, permissions and batch rules are unchanged.
- **Events (written in the request's own transaction):** manager asks (single or batch) -> that member; member offers -> current manager; member acknowledges -> current manager; manager confirms -> the member the contribution is for; manager rejects -> the member. Never the actor (so no self-confirmation or own-offer noise); a cancel notifies nobody; recipients must be joined members when written. Idempotency: replayed requests and batches return before the insert and `on conflict do nothing` covers the rest (keys `tf-req:<id>`, `tf-ack:<id>`, `tf-res:<id>`).
- **Privacy:** text (trip, amount, currency, member name) is built server-side only for a caller who is still a joined member of a trip that still has a fund; otherwise the row is an "unavailable" stub with no trip, request, amount or name. Manager reassignment: offers and acknowledgements go to the manager at that moment.
- **Frontend:** `src/notifications.js` (feed, link builder) is the only state, held in `cloud.notifications`; the count rides on the existing friends poll (`friends-ui.js`, no new timer) and the list loads when the Activity tab opens; mark-read is optimistic and reverts on failure. `src/shell/nav.js` shows a `.bell-dot` (top-right, absolutely positioned, moves left of the count badge when both show) and sets the bell's name to "Activity, unread notifications". `src/shell/activity.js` lists the rows (Open marks read then goes to `trip-funds/?trip=&tab=requests&request=`; stale rows only offer Mark as read; Mark all as read). `trip-funds/user.js` honours `?tab=`. The legacy (non-shell) UI has no bell and is unchanged.
- **Tests:** `db-notifications-unit` 44/0 (recipients, batch, dedupe, replay, read state, other users' ids, anonymous and direct-table refusal, rollback, reassignment, left member, deleted trip, account deletion), `notifications-unit` 19/0, browser `shell-bell-dot` (desktop 1400 and phone 390: dot, label, geometry, read/unread cycle) all pass; full unit run 137/137; browser `shell*`, `friends`, `party` on the default build and `tripfunds*` with `VITE_TRIP_FUNDS=1` pass.
- **Not verified:** a signed-in flow against hosted Supabase; real concurrency; a real phone; the inbox-row click-through in a browser (the link builder is unit-tested). Retention/pruning of old notifications is not implemented (rows are small; list returns the newest 50).

