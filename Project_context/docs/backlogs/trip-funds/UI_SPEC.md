# Trip Funds — UI and interaction specification

**Status:** Design reference only; no production implementation.  
**Authority:** [TRIP_FUNDS_BACKLOG.md](TRIP_FUNDS_BACKLOG.md) governs accounting, permissions, schema and implementation phases. [trip-funds-prototype.html](trip-funds-prototype.html) is a mock-only interactive reference.

## Repository-grounded design
- Follow tokens and dark theme in `src/styles.css`: `--bg`, `--surface`, `--surface-2`, `--fg`, `--muted`, `--line`, `--accent`, `--accent-fg`, existing radii, font and control sizes.
- Add compact summary and Open Trip Funds entry inside Party Members rendered by `src/party-ui.js`. `src/trips-ui.js` integrates it through `setParty()` / `party.attach()`. Do not add a new map navigation tab.
- Use a dedicated `trip-funds/index.html` and `user.js` entry (compare `motor-diagnostics/index.html`), lazy-loaded from the Party section. Validate authentication and joined trip membership at the server for every RPC.
- Prototype is self-contained and uses only mock data. Never copy its simulated authorization or in-memory ledger into production.

## Screens
| Screen | Expected UI and behavior |
| --- | --- |
| Party section | Disabled: owner sees Enable Trip Funds; other members do not see controls. Enabled: joined members see manager, currency, available physical pool and Open Trip Funds. Loading and unavailable states must not pretend the balance is zero. |
| Overview | Physical pool balance, contributed/spent totals, per-member contribution/allocated expenditure/net balance, recent activity. Negative individual balances display clearly. |
| Requests | Manager requests contribution from a joined member; member offers own deposit; only manager confirms receipt. Pending, approved, rejected and cancelled states. Pending requests do not affect cash. |
| Expenditure | Manager-only form: description, amount, optional date, included members, Equal/Manual/Proportional modes, live allocation preview, confirmation before posting. |
| Ledger | Joined members can inspect append-only transactions, timestamps, actors, allocations, corrections/reversals and retained historical members. |
| Settings | Owner-only enable/close fund and appoint/replace manager. Currency fixed for fund lifecycle; no manager authority to remove members or delete trips. |

## Allocation interaction
- Equal: split integer minor units across selected participants, deterministic remainder distribution.
- Manual: each selected participant receives an editable nonnegative amount; exact sum must match expense.
- Proportional: sliders express shares of 100%, redistributing remaining percentages as one slider changes. For one participant the share is 100%. Use deterministic cent rounding and show final amounts.
- Allow negative **individual** balances but block negative **physical pool** in v1.
- Show validation errors inline; prevent submission while invalid or in flight. All writes must be idempotent and atomic server-side.

## Responsive and accessible
- Test widths 320, 375 and 768 px; no horizontal page scrolling. Stack cards on mobile, touch targets ideally 44 px.
- Keyboard-operable navigation, labels, visible focus, `aria-live` for results, reduced-motion support.
- Mobile virtual-keyboard resize must not destroy focused fields (see fix in `src/areas/admin-ui.js`).
- Match main app light/dark/system preference. Show currency on every relevant amount.
- Confirm before posting an expense or confirming a received contribution; avoid double-submit.

## Prototype walkthrough
1. Open `trip-funds-prototype.html` locally in a browser; start at Party section.
2. Open funds, review balances and ledger, toggle light/dark theme.
3. Submit a contribution request; switch manager/member demo role; manager confirms receipt, and balances update.
4. Record an expense using equal, manual and slider allocations; exclude members and check validation.
5. Verify activity and member balances update in the demo. This is visual behavior only, not backend proof.

## Acceptance
- UI implements the approved backlog rules and uses real Supabase RPCs, not mock state.
- Correct empty/loading/error/permission states; all joined members have read access.
- Screens work on mobile and desktop in both themes.
- No regressions to shared-trip sync, Party location sharing, map, diagnostics or deployment configuration.
- Documentation-only push does **not** authorize production feature deployment.
