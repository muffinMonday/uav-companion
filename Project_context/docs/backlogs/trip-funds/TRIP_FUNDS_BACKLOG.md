# UAV Companion — Trip Funds Implementation Backlog

Status: Proposed / approved design decisions; not implemented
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
