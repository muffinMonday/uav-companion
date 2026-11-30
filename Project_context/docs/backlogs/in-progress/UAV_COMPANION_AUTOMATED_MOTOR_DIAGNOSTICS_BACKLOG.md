# UAV Companion Automated Motor Diagnostics

**Status:** In progress. Phase 0 done; Phase 1 and Phase 2 (read-only) implemented 2026-11-16. The read-only lab is live with its flag on (owner decision, see status history). **Phase 3 review corrections 2026-11-17: four findings investigated, all confirmed and corrected in source (powered stop validation, verified marker deletion, DShot statistics fail-closed policy, stop-validation evidence bound to the allowlist); corrected build deployed to the isolated lab (gh-pages `d6567c4`); no real-hardware test is authorized yet.** **Phase 3 prototype implemented 2026-11-17: mock-tested, deployed only as an isolated developer lab (own flag, unlinked, noindex), NOT hardware-validated, no real motor command ever issued, no FC/ESC combination approved for nonzero testing, not complete for release. Phase 4 has not started.**
**Date:** 2026-11-17 (status); first written 2026-11-16
**Scope pivot 2026-11-17 (owner decision):** Blackbox binary decoding and follow-up flight-log analysis are **Deferred — not proportionate to pursue at present**. The current supported direction is the **live MSP/DShot bench analysis** (section 0, Phase 4, [MOTOR_DIAGNOSTICS_LIVE_ANALYSIS.md](../../MOTOR_DIAGNOSTICS_LIVE_ANALYSIS.md)). Blackbox readiness gates and `blackbox_mode = MOTOR_TEST` are no longer bench requirements. Where section 0 and a later section disagree about Blackbox or flight-log analysis, **section 0 wins**; the older text is kept as marked decision history. The physical-safety posture is unchanged.
**Authoritative:** This document is the **sole authoritative build specification**. It supersedes [Addendum 1](UAV_COMPANION_MOTOR_DIAGNOSTICS_ADDENDUM_1.md), which is kept only as decision history (the owner approved it with corrections on 2026-11-16 and it is merged here). The [Phase 0 research](UAV_COMPANION_MOTOR_DIAGNOSTICS_PHASE0_RESEARCH.md) is evidence (finding IDs F1 to F25), not specification.
**Related:** [Phase 3 handoff](../../handoffs/active/MOTOR_DIAGNOSTICS_PHASE3_HANDOFF.md) · [Phase 1 and 2 handoff](../../handoffs/active/MOTOR_DIAGNOSTICS_PHASE1_2_HANDOFF.md) · [Fault-injection matrix](../../MOTOR_DIAGNOSTICS_FAULT_INJECTION_MATRIX.md) · [Hazard analysis (Phase 3 entry gate)](../../MOTOR_DIAGNOSTICS_HAZARD_ANALYSIS.md)
**Authorization:** Documentation, Phase 1 and Phase 2 read-only implementation, commit and push to `main`; one live deployment of the read-only lab page with the flag on (2026-11-16, owner instruction). No motor command, CLI access, configuration write, log erasure, reflashing, 4-way interface or Phase 3 work. Each of those, and any further deployment, needs separate owner authorization.
**Phase 3 authorization (2026-11-17):** developer-only bench prototype behind its own flag with synthetic and mocked validation only, commit and push to `main`, and one isolated live deployment with synthetic-mode verification. **Not authorized:** any real motor command, automated browser tests against a real device, CLI, configuration or Blackbox writes, log erase, 4-way, reflashing, Phase 4, controls in the app or the read-only lab, or any claim of hardware validation. Real-hardware interaction is the owner's, manually.

## Status history

| Date | Event |
| --- | --- |
| 2026-11-16 | Backlog drafted (for review). |
| 2026-11-16 | Phase 0 research and Addendum 1 drafted; owner review requested revisions 1 to 8 (applied). |
| 2026-11-16 | Owner approved Addendum 1 with corrections. Merged into this document; addendum superseded. Moved to `in-progress/`. Phases 1 and 2 authorized (read-only). |
| 2026-11-16 | Phase 1 (`389cdaf`) and Phase 2 (`366af13`) pushed to `main`. Tests: `npm run test:unit` all pass; browser `preflight-lab` 31 pass. |
| 2026-11-17 | **Phase 3 prototype** (`96b9187`, pushed): `src/benchtest/` state machine, single guarded motor boundary, empty allowlist, marker, synthetic FC with fault injection, lab page `tools/motor-bench-lab/` behind `VITE_BENCH_PHASE3`. Also fixes the stale `NetworkError` message in the read-only lab. Tests: all unit suites and the full `npm test` (157 suites) pass; `bench-lab` 67, `preflight-lab` 31. Deployed with both flags (gh-pages `3b6d919` -> `933dd9e`; rollback `3b6d919`); live checks synthetic only. See the Phase 3 handoff. Hardware checks M1 to M8 and the stop validation per ESC family remain open. |
| 2026-11-17 | **Phase 3 review corrections** (source and tests, synthetic and mocked; deployed to the isolated lab only, gh-pages `933dd9e` -> `d6567c4`, both flags on; no hardware): (1) USB-only and powered stop validation separated; the powered flow runs the full safety checklist, marker, battery tracking and grace flow and can only send external 1000 (new state `POWERED_STOP_VALIDATION`); (2) marker deletion is a verified transition (`MARKER_CLEAR_RESULT`, `RETRY_MARKER_CLEAR`); (3) DShot error statistics: fail closed for real nonzero testing (owner decision), ignored while the ESCs are unpowered; (4) every real allowlist entry carries reviewed powered stop-validation evidence. Details: Phase 3 handoff section 12. Residual: the live route is outdated; the first allowlist entry and all hardware checks remain open. |
| 2026-11-17 | **Scope pivot (owner decision):** the available parser rejected Betaflight 2025.12.5 and owning a binary decoder means ongoing compatibility work, so Blackbox decoding and flight-log analysis are deferred. Blackbox gates, attestation and `MOTOR_TEST` removed from the live bench workflow (the owner restores `NORMAL` by hand; the app never enters CLI or changes Blackbox configuration). **Phase 4 redefined** as live MSP/DShot bench analysis: passive collector, derived metrics, observational result, derived local history, result screen; implemented behind the existing flag, synthetic and mocked tests only. Old phases 4 and 5 deferred. See section 0. |
| 2026-11-16 | Build input added (`10410c4`). Live deploy with `VITE_PREFLIGHT_DIAGNOSTICS=1`: gh-pages `49743e1` -> `3b6d919`. Lab at `/tools/preflight-spike/`, read-only, no dashboard or map entry. **Owner decision, sole user:** this overrides section 2's "no user-visible entry point before the final release gate" and the feature-flag rule for the lab page only; the main app is unchanged. Residual risk: the lab is reachable by anyone with the URL. Not tested on a real aircraft or phone (synthetic mock only). |

## Tags

**[SRC]** supported by a primary source (research finding ID). **[DEC]** owner decision. **[PROV]** provisional value, needs measurement before release. **[RES]** contradiction resolved. **[AC]** acceptance-criteria change.

## Product wording and ownership [DEC]

- The owner is the **provisional product-wording owner**. Legal review of wording is a separate pre-release decision and is not done.
- No UI, report, export or document may claim "safe to fly", airworthiness, certification, guaranteed fault detection or a definitive component diagnosis. The most positive label is **No anomaly detected**.
- **An aircraft that fails the compatibility gates is a normal, supported inventory outcome.** It is recorded with the exact detected and required values and the manual steps, and is not treated as an error.

## 0.1 Owner decisions 2026-11-17: automatic ESC identification and the workspace redesign [DEC]
- **4-way identification is a default powered step** (after the powered-zero check, before any nonzero output): read-only, through Betaflight's 4-way interface, original implementation in `src/fourway/`. Design, protocol evidence, prohibited commands, supported families, restoration proof and hazards: `docs/MOTOR_DIAGNOSTICS_FOURWAY_IDENTIFICATION.md`.
- **Failure policy:** identification unavailable with ordinary MSP proven restored = prominent warning plus explicit acknowledgement, the test may continue if every other gate passes, and the result records it. 4-way exit or MSP restoration not proven = blocking safety fault ("Disconnect the flight battery now.", marker kept, fresh connection required).
- **Manual ESC family selector and model/version input are removed** (UI, state, validation, stored records). The allowlist matched the flight controller identity and protocol only (superseded 2026-11-30: it now matches the firmware and API pair only); the old ESC text survives as informational `referenceEscFamily` and `referenceEscNote`. A reported firmware target or layout is not necessarily the retail model.
- **Workflow is nine steps:** connect, readiness, safety checklist, battery and zero check, ESC identification, restore and re-check, motor tests, stop check, result.
- **UI:** the workspace and the engineering lab mount the same components, built from the main app's own stylesheet and tokens (`src/styles.css`, `src/preflight/ui-parts.js`); no diagnostics theme.
- **Status:** implemented and synthetic-tested, **not enabled for real hardware**: by source reading Betaflight 2025.12.5 leaves the motor outputs off after 4-way exit, so the restoration proof would fail closed. Build switch `VITE_BENCH_FOURWAY` (default off; `synthetic` enables it for the simulated flight controller only). Owner to run one supervised check before it is enabled (identification doc, section 2). Blackbox stays deferred.

## 0. Scope decision 2026-11-17: live MSP/DShot analysis, Blackbox deferred [DEC]

**Decision (owner, 2026-11-17).** Automated Betaflight Blackbox binary decoding and follow-up flight-log analysis are **Deferred — not proportionate to pursue at present**. This is a scope decision, not a finding that it is impossible.

**Reason.** The available parser rejected Betaflight `2025.12.5`; owning a decoder would create compatibility work each time Betaflight changes its format; the cost is disproportionate for the current product. The useful pre-flight value can be delivered from live MSP and bidirectional-DShot telemetry already collected during the bench sweep.

**Status of the first hardware run (2026-11-17).** Phase 3 completed its first supervised run: propellers removed, one motor at a time, automatic sweep from external 1020 in steps of 5, cap 1100, plateau at most two seconds, external 1000 stop path, all four motors started consistently, expected positions matched, no fault observed, the approved allowlist entry present, traces retained. The retained bench transition traces are **safety and workflow evidence, not Blackbox diagnostic data**. The owner's Blackbox file from that run is not used or modified.

**What changes.**
- `blackbox_mode = MOTOR_TEST` is not required. The owner restores the aircraft to `NORMAL` by hand. UAV Companion never enters CLI and never changes Blackbox configuration.
- Blackbox mode attestation, logging device, mode, fields, sample rate and storage availability are **no longer blockers** of the live bench test; there is no switch-to-`MOTOR_TEST` and restore transaction. The gates remain in `evaluateReadiness` only behind `includeBlackbox: true` (deferred) and never block the bench policy.
- General Blackbox functionality elsewhere in UAV Companion is untouched; this change is limited to motor diagnostics.
- Not to be implemented now: binary decoding, CSV analysis, log matching, automated flight-log analysis, a custom Blackbox viewer. The parser investigation is closed.

**What stays.** Every Phase 3 safety interlock, the single command boundary, the 1100 output cap, the allowlist, the recovery marker, the four-part stop proof and the fail-closed state machine. `minSweepGapMs` (5 s) is kept as a settle interval between sweeps (it was the Blackbox shutdown period).

**Current direction.** Live MSP/DShot bench analysis answers: *What did UAV Companion directly observe during the controlled low-output sweep?* Conservative observational statements only. It never claims the aircraft is safe to fly, that a motor is mechanically healthy, that the battery is healthy, that motor direction is known, or that subtle vibration faults are ruled out. Full design, formulas, units and every provisional threshold: [MOTOR_DIAGNOSTICS_LIVE_ANALYSIS.md](../../MOTOR_DIAGNOSTICS_LIVE_ANALYSIS.md).

**Current result categories** (replacing the four levels of section 10 for the current scope; there is no safe, healthy, passed or airworthy state): *Completed — no issue observed in the live checks*; *Difference observed — inspect and monitor* (provisional peer comparison, never a confirmed fault); *Inspection recommended* (direct evidence only, exact reason stated); *Test incomplete*. A peer outlier alone never produces a critical Stop.

**Current phase numbering.**

| Phase | Scope | State |
| --- | --- | --- |
| 0 | Research | Done |
| 1 | Read-only foundations | Done |
| 2 | Read-only readiness (Blackbox gates removed from the current requirements) | Done |
| 3 | Bench prototype and first supervised hardware run | Done; first run reviewed 2026-11-17 |
| **4** | **Live MSP/DShot bench analysis** (collector, metrics, observational result, derived local history, result screen) | **Implemented 2026-11-17 with synthetic and mocked tests, behind the flag; needs another supervised hardware validation** |
| 5 | Release review (hardware matrix including Android, residual-risk acceptance, wording review, privacy, authorization) | Not started. The flagged user-facing beta (dashboard card and `/motor-diagnostics/`) is authorized separately, see below |
| D1 | Blackbox decoding and bench analysis from logs (old Phase 4) | **Deferred — not proportionate to pursue at present** |
| D2 | Flight-log capture and analysis (old Phase 5) | **Deferred — not proportionate to pursue at present** |

**Current acceptance criteria (Phases 4 and 5).**
- (a) No unsupported configuration can reach a nonzero motor command, and every Phase 3 safety test still passes.
- (b) The collector is passive: a failing collector never blocks or delays Stop & zero (tested).
- (c) Every sample is timestamped; missing and stale data are marked and never fabricated; memory and sample count are bounded; an incomplete sweep is identifiable.
- (d) Metrics use only contiguous fresh windows, with every unit documented.
- (e) The result uses only the four conservative categories, states the exact observed reason for Inspection recommended, and has no safe, healthy, passed or airworthy wording (tested).
- (f) Every comparison threshold is provisional, centralized and labelled in code, UI and documentation.
- (g) Derived records are local, separate from the Diagnostics log, excluded from trip export, sharing and sync, deletable in Privacy and schema-versioned; live-sample retention is off by default.
- (h) No raw FC UID in any export.
- (i) The workspace stays behind the feature flag until the synthetic tests pass and another supervised hardware validation succeeds.
- (j) The Android path, the legal wording review and release authorization of section 15 still apply to a public release.
- (k) Implementation, commit, push and deployment receive separate owner authorization.

The Blackbox-era criteria of section 15 are kept below as deferred history.

**User-facing beta (owner decision, 2026-11-17).** The diagnostic workspace is visible from the dashboard in the live flag-on build as an experimental beta, not an unrestricted release. The existing build flag `VITE_BENCH_PHASE3` is the single kill switch: with it off there is no dashboard card, no `/motor-diagnostics/` page and no active route in the production build (checked on the built output). Preserved unchanged: the exact allowlist, the session unlock, every readiness and physical-safety gate, the durable recovery marker, the 1100 cap, one-motor-only output, persistent one-tap Stop & zero, the four-part stop proof. Never shown: a safe-to-fly, airworthy or mechanical-health verdict. The stop-validation procedures (which exist to approve allowlist entries) are not offered in the user workspace. The developer lab (`/tools/motor-bench-lab/`, synthetic mode and fault injection) stays as a harness. Build, routes, entry and tests: [MOTOR_DIAGNOSTICS_LIVE_ANALYSIS.md](../../MOTOR_DIAGNOSTICS_LIVE_ANALYSIS.md) section 9. Hardware validation of the beta by the owner is still required before any wider promotion.

**Inter-sweep interval (owner decision, 2026-11-17).** `minSweepGapMs` is renamed `interSweepSettleMs`, kept at 5 s and treated as **provisional**: a clear zero-output interval between motors that lets RPM stay at zero and voltage and telemetry settle, spares back-to-back motor and ESC loading, and keeps adjacent sweeps' samples apart. It is not a validated cooling period and has no Blackbox meaning. It starts after the previous motor's complete stop proof and position confirmation, never delays the first motor, and applies only to starting a sweep: it cannot delay or bypass any stop (tested).

**Reconsidering Blackbox analysis** needs a new owner decision and a compatibility plan (supported firmware versions, who maintains the decoder, a fixture set per Betaflight format change).

## 1. Objective

> **Partly superseded by section 0** (owner decision 2026-11-17): the objective is now the live MSP/DShot bench analysis only. Item 2 (ordinary flight-log analysis) and the use of Blackbox data in item 1 are deferred.

Add a local-first diagnostic workflow that combines:

1. a propeller-free, low-output motor bench test using DShot telemetry and Blackbox data; and
2. analysis of a subsequent ordinary flight log with propellers installed.

The feature must identify repeatable anomalies, explain the supporting evidence, and recommend inspection. It must never certify an aircraft as safe or airworthy.

## 2. Agreed product decisions

- Initial firmware scope: Betaflight only.
- Initial aircraft scope: non-3D, four-motor DShot multirotors.
- Bidirectional DShot RPM telemetry is required for the active test. Extended DShot telemetry is optional.
- Active testing may ship without an FC-side stop-on-disconnect watchdog only with propellers removed, an immediately accessible battery plug, and a smoke stopper/current limiter.
- Desktop and Android support are both launch requirements. Unsupported devices must fail closed before any motor command.
- UAV Companion must not change Blackbox configuration. It must report incompatible settings and provide manual Betaflight setup instructions.
- Derived aircraft history is retained locally by default. Raw logs are retained only when the user opts in.
- No diagnostic data is uploaded or synced through Supabase in this scope.
- Existing Blackbox data is never erased automatically.
- The workflow uses a dedicated full-screen diagnostic workspace launched from the dashboard.
- After the flight battery is connected, normal exit is forbidden until zero output is commanded, zero RPM is verified, and battery disconnection is confirmed.
- Every motor sweep begins with a separate brief press-and-hold gesture, then runs as an automatic capped sequence.
- Desktop and Android are joint public-launch requirements. Desktop development may continue internally; the feature does not ship desktop-only without a new owner decision. [DEC]
- Empirical anomalies never produce **Stop** in the first release; only deterministic safety conditions do (section 17). [DEC]
- No 4-way interface access and no ESC configuration or flashing in this scope. The ESC firmware family is a manual inventory field (section 18). [DEC]
- Controlled fault collection is limited to contained, non-flying fixtures or naturally failed or retired components. A flyable aircraft is never modified to create damage. [DEC]

## 3. Supported-environment gate

Before exposing active controls, the app must verify (sources and versions in sections 19 and 20):

- a supported desktop or Android transport is available and permission was granted by a user gesture;
- the connected device identifies as `BTFL` with an exact firmware version and MSP API pair on the approved-firmware list (section 19; not board-keyed since 2026-11-30); anything else fails closed;
- the mixer has exactly four motors;
- the motor protocol is DShot with working bidirectional RPM telemetry (the flag is a hint; working RPM is proven by live RPM);
- 3D/reversible mode is off;
- the FC is disarmed (`ARMED` false), the ARM box state is inactive, and the user acknowledges the transmitter arm switch is off (the `ARM_SWITCH` arming-disable flag alone cannot prove this [SRC F15]);
- Blackbox is enabled on usable storage with adequate free capacity;
- **Blackbox mode** is `MOTOR_TEST` (preferred for the bench) or `ALWAYS`. These are the CLI-compatible tokens `NORMAL`, `MOTOR_TEST` and `ALWAYS`. The internal enum name `BLACKBOX_MODE_ALWAYS_ON` appears in no parser or user-facing text, and `ALWAYS_ON` is never a token. `NORMAL` logs only while armed and fails the bench gate [SRC F5, F6];
- Blackbox records unfiltered gyro, motor output and RPM: firmware 4.5 and newer need `gyroUnfilt` not disabled in the field mask; `MOTOR` and `RPM` must not be disabled; the log header must list the pole count [SRC F8, F10];
- the configured logged rate meets the 1 kHz sanity floor; analysis validity is decided per window (section 23);
- the configured motor-pole count is present and plausible (6..28, provisional).

If a requirement fails, show the exact value found, the required value, and manual steps in Betaflight. Do not alter settings or enable motor commands.

Android and desktop must use the same protocol, state machine, limits and analysis rules behind separate transport adapters where necessary.

**Android boundary [DEC]:** native Web Serial on Chrome for Android is the first path (Chrome 148 and newer; device coverage unproven [SRC F18]). A transport-only Capacitor / `usb-serial-for-android` prototype (serial open, read, write, close only) is allowed inside the Phase 1 spike. Adopting a native wrapper, build pipeline or distribution path needs a separate architecture and owner decision. The `web-serial-polyfill` route is a no-go [SRC F19]. The Android launch path is chosen from the spike results and approved by the owner.

**Blackbox mode attestation [DEC]:** `blackbox_mode` has no MSP source [SRC F7]. User attestation is acceptable only for the initial read-only and mock implementation. Production gating is unresolved pending the supervised RQ-1 experiment (section 21). Unknown or unexpected values fail closed.

## 4. Safety model

### 4.1 Mandatory physical preparation

Require a fresh acknowledgement that:

- every propeller has been physically removed;
- the aircraft is secured on a clear, nonconductive bench;
- loose wires and objects are clear of the motors;
- the battery plug is unobstructed and within immediate reach;
- a smoke stopper/current limiter is installed;
- the arm switch is off and throttle is at minimum.

Each motor sweep requires a separate user start action. The workflow must never run unattended and must never command multiple motors simultaneously.

### 4.2 Known residual risk

Stock `MSP_SET_MOTOR` does not provide a dependable motor-output timeout. A browser crash, USB loss, OS termination, page freeze or transport failure may prevent a stop command from reaching the FC [SRC F1, F2]. The guaranteed emergency action is physical battery disconnection. This limitation must appear immediately before testing and in the final report.

### 4.3 Software interlocks

- All motor commands go through one allowlisted motor-test state machine.
- **Stop validation has two flows [DEC, 2026-11-17].** USB-only (battery attested disconnected) is an FC command and read-back check and never proves a physical stop. Powered stop validation (external 1000 only, battery connected) needs the USB-only validation first and then the full physical-safety flow: fresh checklist, final hold, a recovery marker written and read back, an explicit "ready to connect power" step, battery declaration, the 15 s reconnect grace flow, powered-zero verification and the four-part stop proof; the marker stays until the battery is confirmed disconnected. Neither flow can send a nonzero value or reach `MOTOR_READY`.
- Nonzero commands are forbidden outside the active `RUNNING` state.
- **"Zero" means external value 1000** for non-3D DShot, not 0 [SRC F4][RES]. Every "zero output" in this document means external 1000.
- Starting or reconnecting always sends external 1000 before other motor commands, regardless of any stored marker.
- Any cancellation, timeout, stale telemetry, invalid frame, visibility loss, focus loss, over-temperature, unexpected RPM, voltage fault, arming change, or transport error triggers repeated external-1000 commands and locks the session.
- **Four-part stop proof [DEC]:** a stop is accepted only when all hold: (1) repeated external-1000 commands; (2) FC-side `MSP_MOTOR` read-back of 1000 for every enabled motor; (3) valid RPM telemetry reporting zero for every motor for the observation period; (4) the user visibly confirms that no motor is rotating. Read-back verifies only the FC-side command, never delivery to the ESC, physical stoppage or de-energisation [SRC F3]; it is never sufficient alone.
- **Fail closed on RPM loss [DEC]:** if RPM telemetry is stale or unavailable during a powered session, the stop is not accepted, the session locks, and the user must disconnect the battery.
- A hidden page cannot be relied upon to run commands or timers within the safety deadlines, and a frozen or terminated page runs no JavaScript [SRC F22]. A change to hidden during a powered state is a fault: attempt a stop at once where execution is still available, and never represent that attempt as guaranteed.
- A serial disconnect must immediately show: **Disconnect the flight battery now.**
- After a fault, require battery removal, FC reconnection, and a new zero-output verification.
- No master slider, free-form output field, CLI access, or command above the defined cap is permitted.
- `MSP_SET_MOTOR` is reachable only from the state machine and only in `RUNNING`. It is **not implemented in Phases 1 and 2**.
- Propeller-presence plausibility from RPM or current is a research item and at most a secondary warning; it never replaces the physical props-removed confirmation [DEC].
- The hazard analysis (section 24) is a mandatory Phase 3 entry gate.

## 5. Bench-test flow

> **Partly superseded by section 0** (owner decision 2026-11-17): step 2 no longer includes Blackbox gates and no Blackbox mode is required. The "repeat each motor once after a pause" line of step 7 is a procedure option, not an app requirement.

1. Connect the FC by USB with the flight battery disconnected.
2. Complete the supported-environment and Blackbox gates.
3. Complete the compatibility gates; the physical-preparation acknowledgement follows the USB-only safe state (step 4) [RES].
4. With USB power only (`SAFE_IDLE`), send external 1000 to all motors, receive a valid MSP acknowledgement, and confirm the application's commanded state is 1000. This is a software safe-state initialization; it does not claim physical zero RPM while the ESCs are unpowered. The physical-preparation acknowledgement is taken **after** this step and before battery connection (`READY_TO_POWER`), and expires on reload, reconnect or fault [RES].
5. Ask the user to connect the smoke stopper and flight battery.
6. After battery detection and ESC initialization, perform a powered-zero verification: confirm every motor remains stationary and every reported RPM value is zero (section 17 timings), then record baseline voltage, telemetry errors, and available ESC temperatures.
7. Test one motor at a time:
   - begin at external output `1020`; the ramp pauses at each candidate value while the observation window is established and never keeps rising while a window is open;
   - increase by `5` every 300–500 ms;
   - never exceed `1100`;
   - declare reliable rotation only after at least one second of continuous valid RPM, no zero-RPM dropout, no other motor rotating, and DShot errors below 1% where error data exists (section 20);
   - the **start threshold** is the first command value at which that window is sustained; record it [RES];
   - run the diagnostic plateau at **that motor's own** confirmed start threshold plus `15–20`, capped at `1100`, for no more than two seconds; no other motor's value is used;
   - on the first low-output test of each output, show the expected position on the quad and ask which motor physically spun; a mismatch returns to 1000 at once, locks testing, reports a mapping or configuration issue, and never silently relabels [DEC];
   - return all motors to external 1000 and complete the four-part stop proof before continuing;
   - repeat each motor once after a pause.
8. Abort rather than raise the cap if a motor is not stable by `1100`.
9. Send repeated external-1000 commands, complete the four-part stop proof, and require flight-battery disconnection before leaving bench mode.

### 5.1 Blackbox segmentation [SRC F5][DEC]

> **Deferred — not proportionate to pursue at present** (owner decision 2026-11-17, section 0). Kept as decision history; do not implement without a new owner decision and a compatibility plan.

Under `MOTOR_TEST`, logging starts when any motor value leaves minimum while disarmed and stops 5 s after all return to minimum. The workflow never requires or encourages the next sweep within five seconds; safety confirmation and deliberate initiation take priority, and the logging shutdown period is never rushed. Every bench session accepts **multiple Blackbox segments**, associated by session metadata (aircraft, session start, motor order tested), device order, timestamps and detected motor activity. A gap that creates another log neither reduces safety nor invalidates the session when all required segments are present. A missing or unmatched segment makes that sweep's analysis unavailable and is never guessed; an uncertain match is shown with its rationale for the user to choose.

## 6. Bench analysis

> **Deferred — not proportionate to pursue at present** (owner decision 2026-11-17, section 0). Kept as decision history; do not implement without a new owner decision and a compatibility plan.
> The current analysis is the live MSP/DShot analysis of section 0; items that need Blackbox gyro data (unfiltered gyro RMS, vibration energy, order tracking) are deferred.

Use DShot telemetry and high-rate Blackbox data together to calculate:

- start-output threshold and repeatability per motor;
- RPM stability, acceleration, stopping response, and dropouts;
- DShot error rate and telemetry availability;
- ESC temperature, voltage, and current where available;
- unfiltered gyro RMS (valid contiguous windows only, section 23);
- vibration energy at each motor's rotational frequency and harmonics;
- comparison against peer motors at matched RPM;
- comparison against the aircraft's previous local baseline.

The analysis may identify an abnormal motor/ESC channel or RPM-correlated vibration. It must not claim that a bell, shaft, bearing, ESC, or mounting component is definitively defective.

## 7. Transition to flight

> **Deferred — not proportionate to pursue at present** (owner decision 2026-11-17, section 0). Kept as decision history; do not implement without a new owner decision and a compatibility plan.

Flight-log collection is offered only if no stop-level bench anomaly exists.

Before propellers are installed, the app must confirm:

- all RPM values are zero;
- the flight battery is disconnected;
- the motor-test session is closed and cannot issue further output;
- Blackbox remains in the user's already-compatible normal flight configuration;
- sufficient recording capacity remains.

If capacity is insufficient, block capture, instruct the user to download existing logs and erase storage manually in the Betaflight App, and recheck storage when the user returns. UAV Companion must not erase it in this release; `MSP_DATAFLASH_ERASE` is excluded from the allowlist.

## 8. Flight-log capture

> **Deferred — not proportionate to pursue at present** (owner decision 2026-11-17, section 0). Kept as decision history; do not implement without a new owner decision and a compatibility plan.

The default instruction is:

> Fly normally in a safe open area. If comfortable, include approximately five seconds of steady hover after takeoff and before landing. Do not attempt unfamiliar manoeuvres for this test.

Support ordinary circuits and spontaneous freestyle. Do not require full-throttle runs or a prescribed manoeuvre sequence. After landing, the user reconnects the FC and selects or downloads the new flight log.

**Log retrieval [DEC]:** onboard dataflash through the read-only path (`MSP_DATAFLASH_SUMMARY`, `MSP_DATAFLASH_READ`); local import of previously downloaded Blackbox files; SD-card logs by manual file import [SRC F16]; no automation of USB mass-storage mode; no automatic erase.

## 9. Flight-log analysis

> **Deferred — not proportionate to pursue at present** (owner decision 2026-11-17, section 0). Kept as decision history; do not implement without a new owner decision and a compatibility plan.

Automatically validate the log, then classify usable windows such as:

- hover-like or otherwise steady flight;
- low-, medium-, and high-RPM operation;
- smooth acceleration;
- hard manoeuvres and propwash;
- motor saturation;
- takeoff, landing, impacts, and unusable/corrupted data.

Analyse matched windows rather than one whole-flight spectrum. Use RPM-normalised order tracking at 1x, 2x, and 3x motor rotational frequency, plus:

- per-motor RPM response and telemetry loss;
- unfiltered and filtered gyro noise;
- D-term amplification and motor-command oscillation;
- fixed-frequency frame resonance;
- voltage sag versus measured current where a calibrated physical sensor exists;
- ESC temperature/current where available;
- bench-versus-flight and historical-baseline differences.

If coverage is inadequate, report which conclusions are unavailable and what optional, comfortable flight segment would improve them. Never convert missing evidence into a pass.

## 10. Results and retention

> **Partly superseded by section 0** (owner decision 2026-11-17): the four result levels below (including "Stop: do not continue testing" for empirical anomalies) are replaced by the four categories of section 0; raw Blackbox logs are deferred. Derived local history and the separate **Aircraft diagnostic data** Privacy section stand.

Use four result levels:

- **No anomaly detected**
- **Monitor**
- **Inspection recommended**
- **Stop: do not continue testing**

Every finding must include the observed signal, affected motor/system, repetition count, operating range, plausible causes, next inspection step, confidence, and limitations.

Store locally by aircraft profile:

- FC/firmware and relevant motor/telemetry configuration;
- derived bench and flight metrics;
- trend history and report summaries;
- raw Blackbox logs only after explicit opt-in, with per-log deletion controls.

**Privacy [DEC]:** the existing Privacy panel uses "Diagnostics" for the application's technical event log. Motor data lives in a separate section named **Aircraft diagnostic data** (derived history, retained raw Blackbox files, export and deletion controls). The two stay separate in the UI; Privacy delete-all clears both without implying they are the same data. Aircraft diagnostic data is excluded from sync, sharing and trip export.

Provide export of the report and raw log for advanced review in the Betaflight App. Do not reproduce Betaflight's full graphing, playback, tuning, or configuration interface.

## 11. UI and interaction specification

### 11.1 Experience principles

- Launch from a dashboard **Check aircraft** action into a dedicated full-screen workspace.
- Present one primary task per screen with plain-language guidance and progressive disclosure for technical evidence.
- Keep aircraft identity, FC connection, battery state, safety state, and progress visible throughout the workflow.
- Remove map controls, general navigation, and unrelated actions while powered testing is active.
- Never use colour, sound, or vibration as the only carrier of safety or diagnostic meaning.
- Desktop and Android must preserve the same task order, safeguards, terminology, result levels, and emergency actions.

### 11.2 Workspace navigation and responsive shell

Before the flight battery is connected, the user may revisit completed setup steps. After battery detection, back, close, browser navigation and ordinary workspace exit are **intercepted where the platform permits** until the system has commanded external 1000, completed the four-part stop proof, and the user confirms battery disconnection. The UI never implies a browser can prevent tab closure, OS termination or a crash (see `UNCLEAN_EXIT_RECOVERY`, section 22). A fault replaces normal navigation with the locked emergency state.

Desktop layout:

```mermaid
flowchart TB
    A["Workspace header: aircraft, FC, connection and battery"]
    B["Step rail"] --- C["Primary task and evidence"] --- D["Safety status"]
    E["Persistent Stop & zero during powered states"]
    A --> C
    C --> E
```

Android layout:

```mermaid
flowchart TB
    A["Compact header: aircraft and connection"]
    B["Current step and progress"]
    C["Primary task"]
    D["Expandable evidence and safety status"]
    E["Fixed Stop & zero during powered states"]
    A --> B --> C --> D --> E
```

On desktop, use a persistent step rail and a separate safety-status region. On Android, collapse these into a compact progress header and expandable status drawer. Primary controls must remain reachable without horizontal scrolling. The emergency action must remain visible above browser or device navigation areas.

### 11.3 Screen requirements

| Screen | Primary content and actions | Required behaviour |
| --- | --- | --- |
| Dashboard entry | **Check aircraft** card plus any **Resume flight analysis** session | A pending card shows aircraft, bench result, date, and missing flight-log status. |
| Connect aircraft | USB permission, detected FC, suggested aircraft profile, **Create profile** | Suggest a profile from stable FC identifiers/configuration fingerprints and require confirmation. Ambiguity must not attach history to the wrong aircraft. |
| Compatibility check | Blocking checklist with passed, warning, and failed rows | Failed rows expand to show detected value, required value, why it matters, and manual Betaflight steps. Provide **Recheck**; never alter FC settings. |
| Safety preparation | Individual physical-preparation checkboxes | Require a press-and-hold final confirmation. It expires after reload, FC reconnect, or a locked fault. |
| Safe-state and power | USB-only safe-state result, connection instructions, battery/ESC detection | Clearly distinguish commanded software zero from powered physical zero RPM. Keep the battery plug and smoke stopper instructions visible. |
| Powered-zero verification | Four motor indicators, RPM, voltage, telemetry errors, available temperatures | Any rotation produces an immediate stop/lock instruction. Continue only after all motors remain stationary and report zero RPM. |
| Active motor test | Top-down quad with active motor highlighted; active RPM, command, telemetry quality, timer; compact zero indicators for other motors | Require a brief press-and-hold to start each automatic sweep. Show essential readings by default; gyro, temperature, spectrum, and raw details are expandable. |
| Stop and emergency | Persistent red **Stop & zero** action | One tap, no confirmation. Send repeated zero, verify RPM where possible, and require battery disconnection before exit. |
| Bench result | Plain-language overall level and colour-coded, labelled quad diagram | Selecting a motor expands measurements, peer/baseline comparison, confidence, limitations, and inspection steps. Block the flight path after a stop-level finding. |
| Flight handoff | Flight instructions and **Finish bench session** | Close motor-control capability, verify zero, confirm battery removal, and save a pending diagnostic session. |
| Resume and log selection | Suggested new Blackbox log with time/order, duration, size, and match rationale | Require confirmation. Label uncertainty and allow selection of another available log; never silently analyse a guessed match. |
| Combined report | One combined conclusion with expandable **Bench evidence** and **Flight evidence** | Explicitly show agreement, contradiction, missing coverage, confidence, and next action. Do not average incompatible evidence into a score. |
| Aircraft history | Aircraft-specific diagnostic timeline and trends | Reachable from the latest result and dashboard aircraft card. Show finding level, affected motors, coverage, baseline changes, and raw-log retention independently. |

### 11.4 Active-test interaction rules

- A top-down quad diagram identifies the motor position before each sweep.
- The user briefly presses and holds **Test motor N** to begin; releasing before the hold completes cancels without commanding nonzero output.
- After initiation, the sweep is automatic, capped, timed, and governed by the shared safety state machine.
- **Stop & zero** is persistent, red, and actionable with one tap. It must not be hidden inside a menu or confirmation dialog.
- Other motors remain visible as compact zero-RPM indicators. Unexpected peer-motor RPM immediately aborts and locks the session.
- Live defaults are commanded output, RPM, telemetry quality, elapsed time, current step, and connection/battery state. Advanced telemetry is expandable and must not displace the emergency action.

### 11.5 Fault and attention behaviour

Critical conditions replace the workspace with a full-screen instruction. USB loss or loss of command confirmation during a powered state must lead with **Disconnect the flight battery now.** Where supported, also trigger vibration and a short alert tone. The message must remain understandable with audio disabled, haptics unavailable, or colour perception impaired.

The locked screen must state:

1. what was detected;
2. the immediate physical action;
3. whether software zero was confirmed or could not be confirmed;
4. the required recovery sequence: remove battery, reconnect FC, repeat safe-state and powered-zero verification.

### 11.6 Result, history, and retention UI

- Use the four agreed finding levels as text labels with distinct icons and colours.
- Lead with a layman summary, affected motor/system, confidence, and next inspection action.
- Use the quad diagram as the primary motor locator; technical plots and tables remain expandable.
- Save derived history automatically to the confirmed aircraft profile.
- After analysis, show an off-by-default **Keep raw log** toggle with raw-file size and a clear explanation that deleting the raw log does not remove derived history.
- Allow individual deletion and export of retained raw logs without deleting the diagnostic report.

### 11.7 UI state and navigation table

| State | Nonzero output allowed | Normal exit | Primary UI |
| --- | ---: | --- | --- |
| `DISCONNECTED` | No | Yes | Connect aircraft |
| `READINESS_BLOCKED` | No | Yes | Blocking checklist and manual fixes |
| `SAFE_IDLE` | No | Yes | USB-only safe-state initialization (external 1000) |
| `READY_TO_POWER` | No | Yes | Safety acknowledgement (after `SAFE_IDLE`) and battery instructions |
| `POWERED_ZERO` | No | No | Four-motor zero verification and Stop & zero |
| `MOTOR_READY` | No | No | Highlighted motor and hold-to-start control |
| `RUNNING` | One motor only | No | Live active-motor view and persistent Stop & zero |
| `VERIFY_ZERO` | No | No | Repeated external-1000 commands and four-part stop proof |
| `POWER_CONNECT_RECONNECT` | No | No | Reconnection progress, battery instructions, timeout action |
| `UNCLEAN_EXIT_RECOVERY` | No | After confirmed battery removal and recovery sequence | Full-screen "Disconnect the flight battery now" and recovery steps |
| `LOCKED` | No | No | Full-screen battery-disconnect and recovery instructions |
| `BENCH_COMPLETE` | No | After confirmed battery removal | Bench result and optional flight handoff |
| `PENDING_FLIGHT` | No motor session exists | Yes | Dashboard Resume flight analysis card |
| `ANALYSING` | No motor session exists | Yes | Log validation, coverage, and analysis progress |
| `COMPLETE` | No motor session exists | Yes | Combined report and aircraft history |

### 11.8 Accessibility and content requirements

- Maintain at least 44 by 44 CSS pixel touch targets and visible keyboard focus.
- Provide logical keyboard and screen-reader order matching visual workflow order.
- Announce state transitions, motor identity, test start/stop, zero verification, and critical faults through accessible live regions without flooding telemetry updates.
- Pair every icon and colour with text. Graphs require summaries and accessible values.
- Pointer press-and-hold remains. Add a keyboard and switch-control equivalent that preserves deliberate activation (hold a dedicated key or button for the same duration, visible progress, early release cancels). **Stop & zero** has an immediate keyboard command; the visible control is the primary path. The binding avoids common browser and assistive-technology shortcuts, and the chosen key and reason are documented in Phase 6 testing. [DEC]
- Critical controls must remain usable at 200% zoom and with Android font scaling.
- Use short sentences and explain MSP, DShot, RPM, telemetry, and confidence inline on first use.
- Do not use celebratory language or a green **Safe to fly** result. The most positive label remains **No anomaly detected**.

## 12. Architecture fit

Suggested ownership:

```text
src/preflight/
  transport.js       desktop/Android transport adapters
  msp-codec.js       minimal allowlisted MSP v1/v2 messages
  fc-session.js      connection, timeouts, zeroing, state machine
  readiness.js       firmware, DShot and Blackbox gates
  bench-test.js      adaptive per-motor sequence
  blackbox.js        independently implemented minimal decoder
  analysis.js        pure metrics, segmentation and comparisons
  history.js         versioned local aircraft profiles
  preflight-ui.js    guided workflow and reports
```

Entry point: a dashboard **Check aircraft** workflow, not the map's **More tools** menu. The feature remains guest-capable and local-first.

Repo fit [DEC]: raw logs and larger analysis data in IndexedDB; small metadata under `uavzones.` keys, and any shape change gets a version bump and a `DATABASE.md` note. Analysis runs in a Web Worker with a streaming decoder and bounded chunks; keep features and decimated series rather than raw sample arrays; provisional import caps 64 MB Android and 256 MB desktop with clear over-limit messages [PROV]. **Feature flag:** a build-time flag that defaults off; test overrides are explicit and non-persistent; it is not a stored user preference; no user-visible entry point (including the dashboard) exists until the final release gate.

Do not copy GPL-3.0 Betaflight App or Blackbox Viewer source into the MIT-licensed UAV Companion repository. Use documented protocols/formats, original implementation, and compatible test fixtures.

## 13. Verification requirements

### Automated

- MSP framing, parsing, compatibility, corruption, and timeout tests.
- State-machine proof that nonzero output is impossible outside `RUNNING`.
- Command-cap, one-motor-only, duration, zeroing, and lockout tests.
- Mock disconnect/crash/visibility/telemetry-loss scenarios.
- Blackbox decoding, sample-rate validation, segmentation, order tracking, and confidence tests using synthetic and recorded fixtures.
- Local-history versioning, raw-log opt-in, deletion, export, and no-network tests.
- Desktop and Android UI/accessibility/responsive coverage.
- Screen-state tests proving powered navigation cannot bypass zero verification and battery-removal confirmation.
- Visual regression coverage for desktop and Android workspace layouts, emergency state, quad status, expanded compatibility fixes, and report states.
- Accessibility tests for focus order, live-region announcements, non-colour meaning, font scaling, and emergency-control reachability.

### Additional automated verification [AC]

- Deterministic tests for the constants module and every timing.
- `MSP_SET_MOTOR` reachable only from the state machine and only in `RUNNING`; zero means external 1000; read-back is required but never sufficient.
- Stop verification: not accepted on read-back alone; stale or unavailable RPM in a powered session fails closed.
- State tests for `UNCLEAN_EXIT_RECOVERY` and `POWER_CONNECT_RECONNECT`, including reload, USB loss and timeout.
- Parser fail-closed tests for unknown firmware, API, response and `invalidPct` handling.
- Blackbox mode tokens: parser and UI accept `NORMAL`, `MOTOR_TEST`, `ALWAYS` only.
- Multi-segment bench sessions: a gap that creates another log neither invalidates the session nor shortens a safety step; a missing segment makes that sweep unavailable.
- Timing quality: gaps, duplicates and jitter reject or segment windows; resampling never converts missing data into a normal result; `fs` is per valid window.
- Resolvability: orders near, at and above the usable band; aliasing fixtures; unavailable is never reported as normal.
- Classification: a single provisional criterion cannot exceed Monitor; first-run result states no baseline.
- Unclean-exit marker: set durably before battery connection is allowed; cleared only after the four conditions in section 22; an unverifiable write or unavailable storage blocks powered testing; external 1000 is still sent on every new FC session.
- Privacy: Aircraft diagnostic data is separate from the Diagnostics log; delete-all clears both without implying equivalence; board-UID export warning present.
- Feature flag: defaults off, non-persistent override only, no stored preference.
- Accessibility: keyboard hold equivalent and Stop & zero binding.
- No complete raw log is committed.

### Hardware matrix

- The five named aircraft (inventory first, section 18), at least two Betaflight FC families and two DShot ESC firmware families, and measurements M1 to M8 (section 17).
- Desktop Chrome/Edge on supported operating systems.
- At least two representative Android devices using the production transport.
- USB removal during every bench-test state, including while output is nonzero.
- Battery removal, smoke-stopper operation, reconnect, stale telemetry, and app termination recovery.
- Healthy craft plus controlled known-fault fixtures; do not create unsafe faults on a flyable aircraft.

## 14. Delivery phases

> **Partly superseded by section 0** (owner decision 2026-11-17): phases 4 to 7 below are renumbered in section 0: Blackbox bench analysis (old 4) and flight analysis (old 5) are deferred; the live MSP/DShot analysis is the current Phase 4; release review is the current Phase 5.

0. **Research (done):** Phase 0 research and the amendments merged here.
1. **Read-only foundations and Android spike:** version/MSP comparison script, read-only MSP codec and transport (desktop Web Serial plus mock), inventory report, two-track Android spike. No motor commands. Supervised hardware checkpoints for M1 to M8 on the five aircraft; any powered motor test needs separate owner authorization.
2. **Read-only readiness:** firmware, DShot, Blackbox, storage, battery and telemetry validation behind the build-time flag (default off). No motor commands.
3. **Bench prototype:** adaptive capped motor sequence and local capture; not public until hardware/failure testing passes. **Entry gate: the hazard analysis (section 24) is complete, reviewed and every hazard has a passing verification test plan, plus separate owner authorization.** The motor-command state machine begins here.
4. **Bench analysis:** DShot plus Blackbox comparison and evidence report.
5. **Flight analysis:** import/download, automatic segmentation, bench comparison and confidence reporting.
6. **Local history and UX:** trends, optional raw logs, export, accessibility, manual setup guidance.
7. **Release review:** hardware matrix, residual-risk acceptance, legal wording review, documentation, privacy and production authorization.

## 15. Acceptance criteria

> **Partly superseded by section 0** (owner decision 2026-11-17): the current criteria are in section 0. The list below is the full-scope (Blackbox and flight-log) list, kept as deferred history.

The backlog is complete only when:

- both desktop and Android launch gates pass on the documented hardware matrix;
- no unsupported configuration can reach a nonzero motor command;
- every normal software abort reaches verified zero RPM;
- disconnect limitations and physical cutoff actions are prominent and tested;
- the dedicated workspace, responsive layouts, compatibility checklist, safety confirmation, active-motor view, emergency state, result summary, pending-session handoff, and aircraft history satisfy the UI specification;
- bench and flight reports distinguish evidence, inference, uncertainty, and unavailable data;
- Blackbox settings and existing logs are never altered or erased by the feature;
- all data stays local unless the user explicitly exports it;
- no result claims the aircraft is safe to fly;
- relevant unit, browser, hardware, documentation, and privacy checks pass;
- unclean exit and USB reset during power connection are tested on hardware;
- unknown firmware or API versions and an unverified logging mode fail closed;
- every analysis states which orders were resolvable per RPM range, and unresolved orders appear as unavailable;
- "Inspection recommended" is not enabled for users until the evidence bar in section 17.3 is met, or it ships with an explicit provisional-criteria statement;
- the Android launch path is chosen from the Phase 1 spike and approved by the owner; no desktop-only public release without a new owner decision;
- motor stop is accepted only with the four-part stop proof; stale or unavailable RPM in a powered session ends in required battery disconnection;
- no entry point is reachable unless the build-time flag is on;
- no complete raw log is committed to the repository;
- no UI or report uses "safe to fly", airworthiness, certification, guaranteed fault detection or definitive component diagnosis wording, and legal review of wording is completed;
- implementation, commit, push, and deployment receive separate owner authorization.

## 16. Version and wording notes

"Supported Betaflight" is never used without the table in section 19. Product wording follows the rules at the top of this document.

## 17. Thresholds, timings and validation

### 17.1 Category 1: deterministic safety and validity stops [DEC]

Conditions: communication loss, invalid or stale telemetry, unexpected peer-motor rotation, arming-state change, command-cap violation, failure to complete the four-part stop proof, MSP error or invalid frame, incompatible logging configuration, visibility or focus loss in a powered state, voltage fault, over-temperature, unexpected RPM.

- Non-overridable within the active diagnostic session.
- Recovery only through: battery removal, FC reconnection, safe-state initialization, powered-zero verification.
- A Stop result cannot continue the same powered session. The user may end it and start a fresh diagnostic after the full recovery sequence.
- Values come from one frozen constants module with deterministic tests.

### 17.2 Provisional timings [PROV]

All values are provisional, unmeasured and approved only as measurement values. They live in one frozen module (`src/preflight/constants.js`), each with a recorded hardware measurement required before release.

| Parameter | Value | Note |
| --- | --- | --- |
| Press-and-hold to start a sweep | 1.0 s pointer; 1.0 s keyboard/switch equivalent | Usability check on desktop and phone |
| MSP read timeout | 250 ms, one retry | Measure p99 on the five aircraft |
| Motor command acknowledgement | 150 ms; two consecutive failures are a fault | |
| Telemetry poll cadence | 25 Hz (40 ms) | |
| Stale-telemetry fault | 200 ms (5 missed polls) | Must be shorter than the 300 to 500 ms dwell |
| Stop cadence and count | External 1000 every 50 ms, at least 10 attempts (500 ms), then the four-part stop proof | RPM stale or unavailable fails closed |
| Reconnect grace (`POWER_CONNECT_RECONNECT`) | 15 s | Measure re-enumeration per FC |
| ESC-ready wait | 5 s | Adjust per measured boot time |
| Powered-zero observation | 3 s continuous, all RPM zero, at least 60 samples | |
| Start-threshold window | 1 s continuous valid RPM | Specified in section 5 |
| Battery detection | Voltage rise versus the USB-only baseline, sustained 1 s; no absolute threshold chosen | Needs measurement M3 |
| Battery removal | User confirmation plus electrical evidence where trustworthy; no numeric threshold | Needs measurement M3; voltage alone is never sufficient |

Measurements to take at supervised checkpoints (M-list): **M1** bench RPM per step to the 1100 cap per motor; **M2** start thresholds and repeatability; **M3** battery voltage USB-only, connected with and without smoke stopper, after removal over 60 s; **M4** achieved telemetry rate, ACK latency, `invalidPct` with and without stats; **M5** USB behaviour when the battery connects (reset, re-enumeration time); **M6** Blackbox `MOTOR_TEST` behaviour (start latency, log count, space, rate, fields); **M7** dataflash read throughput and storage size per board; **M8** Android tests (listing, permission dialogs, grant persistence, disconnect and re-enumeration, behaviour under shade, lock, app switch and swipe, timer drift, power, throughput).

### 17.3 Category 2: empirical classifications [DEC][PROV]

Covers RPM instability, vibration differences, start-threshold differences, acceleration differences and historical degradation.

- Provisional and conservative until the evidence bar below is met. The product never claims validated fault sensitivity.
- Drafted from peer-motor comparison, within-session repeatability, healthy-aircraft observations across the five aircraft, synthetic fixtures, and the aircraft's own history after more than one session.
- A single provisional criterion is capped at **Monitor**. **Inspection recommended** needs at least two independent observations and carries a "provisional criteria" statement until validation completes. No definitive component diagnosis.
- Only Category 1 conditions produce **Stop**. An empirical anomaly alone never does.
- First run: peer comparison and data-quality checks only; the result states "no historical baseline exists" and lowers confidence. Missing baseline or insufficient evidence is reported as unavailable, never as a pass.
- **Evidence bar before "Inspection recommended" is production-ready:** (1) enough healthy sessions per aircraft class to set false-positive rates (N proposed after M2; for example 10 sessions across at least 3 airframes per class is a starting suggestion, not validated); (2) controlled-fault recordings on non-flyable bench fixtures only, owner-approved; (3) documented sensitivity and specificity reviewed by the owner; (4) an independent experienced reviewer confirming the plain-language wording.

## 18. Aircraft inventory and Phase 1 inventory report [DEC]

The five-aircraft firmware, MSP API and storage matrix is collected first, without reflashing. The read-only Phase 1 harness displays and exports a local inventory report per connected aircraft:

| Group | Fields |
| --- | --- |
| Identity | FC variant, MCU/target, UID (kept local) |
| Firmware | Firmware version, MSP API version |
| Motors | Motor count, protocol, bidirectional DShot flag, pole count |
| **ESC (manual)** | **ESC firmware family, entered by the user** (for example BLHeli_S, Bluejay, BLHeli_32, AM32, other, unknown) plus an optional free-text note. **Never read from the ESC: the 4-way interface is not used.** |
| Blackbox | Device, configured rate fields, field mask (decoded names), capacity |
| Storage | Dataflash or SD, total and used size |
| Telemetry | The `MSP_MOTOR_TELEMETRY` fields actually returned and whether `invalidPct` is usable (F12) |
| Aircraft (manual) | Label, class (for example 5-inch, 2.5-inch, whoop), notes |
| Client | Android phone model, OS version, browser and version, transport used (native Web Serial or bridge), desktop equivalents |

Constraints: read-only messages only; no CLI; no write; no reflashing; the export is a local file the user chooses to save; nothing is uploaded or stored beyond the session. **The report may include the board UID, so the export screen warns that it identifies the board and the user decides whether to share it.** An aircraft that fails the compatibility gates is a normal inventory outcome and is recorded as such.

## 19. Firmware support table [DEC]

The version table is by exact firmware version and API pair, not a range. **Authorization for motor tests (2026-11-30, owner) is a separate reviewed list of exact source-verified pairs, not a per-board allowlist** (`APPROVED_FIRMWARE` in `src/benchtest/allowlist.js`; rules in `docs/MOTOR_DIAGNOSTICS_MSP_COMPARISON.md` section 8): 4.5.0 to 4.5.5 (API 1.46) and 2025.12.5 (API 1.47) are approved; 2026.6.2 stays a table candidate and is not approved. The board and target are recorded but never matched; each session still needs every readiness gate, interlock and the powered-zero verification. Older wording below: rows were candidates until source verification, the five-aircraft inventory and a supervised hardware check on at least one FC family. Candidate versions are 4.5.0, 4.5.1, 4.5.2, 4.5.3, 4.5.4, 4.5.5 (each with API 1.46), 2025.12.5 and 2026.6.2; none is "supported" yet. 4.5.0 to 4.5.4 were added 2026-11-30 after the source comparison showed the protocol, blackbox and field-definition files byte-identical to 4.5.5 (no hardware check).

**Source-verified** (read in code from tags `4.3.2`, `4.4.3`, `4.5.0` to `4.5.5`, `2025.12.5`, `2026.6.2`, master `09b90997`; not run on hardware):

| Firmware | API (F17) | `MOTOR_TEST` logging (F5, F6) | CLI `blackbox_mode` (F6) | `fields_disabled_mask` in `MSP_BLACKBOX_CONFIG` (F7) | Dedicated `gyroUnfilt` (F8) | Initial status |
| --- | --- | --- | --- | --- | --- | --- |
| 4.3.2 (4.3.x) | 1.44 | present | not checked | no (12-byte reply) | no (needs `GYRO_SCALED` debug) | Unsupported |
| 4.4.3 (4.4.x) | 1.45 | present | yes | yes (13-byte reply) | no (needs `GYRO_SCALED` debug) | Unsupported initially |
| 4.5.0, 4.5.1, 4.5.2, 4.5.3, 4.5.4, 4.5.5 | 1.46 | present | yes | yes | yes | **Candidate**, hardware pending (each exact version with API 1.46) |
| 2025.12.5 | 1.47 | present | yes | yes | yes | **Candidate**, hardware pending |
| 2026.6.2 | 1.48 | present | yes | yes | yes | **Candidate**, hardware pending |
| master / pre-release / RC | 1.49 | | | | | Unsupported |
| any 4.5.x not listed above (for example 4.5.6) | | | | | | Unsupported until that tag is checked |

**Phase 1 comparison result (2026-11-16, source only; produced by `scripts/motor-msp-compare.mjs`, [full report](../../MOTOR_DIAGNOSTICS_MSP_COMPARISON.md)):**

- `fields_disabled_mask` bit positions differ per tag. `GYRO` is 7 in all; `MOTOR` 10 (4.3.2 to 4.5.5, every 4.5.x identical) and 11 (2025.12.5, 2026.6.2); `RPM` 12 (4.5.5) and 13; `GYROUNFILT` 13 (4.5.5) and 14. The Phase 0 reading (11, 13, 14) holds only from 2025.12.5. The mask is tested as `mask & (1 << field)` in every tag (a set bit disables the group). Readiness uses the per-tag table in `src/preflight/versions.js`.
- `MSP_FC_VERSION` changes meaning at API 1.47: year minus 2000, month, patch, then a version string. Earlier tags send major, minor, patch.
- `MSP_MOTOR_CONFIG` is 10 bytes in all tags; from 2025.12.5 the first field (`minthrottle`) is sent as 0. `MSP_ADVANCED_CONFIG` is 20 bytes in all tags with the same offsets for protocol (3) and debug mode (18); some fields are renamed or zeroed from 2025.12.5. `MSP_ANALOG` (9 bytes) and `MSP_MOTOR_TELEMETRY` (1 + 13 per motor) are identical in all five tags. `MSP_BLACKBOX_CONFIG` is 7 bytes in 4.3.2 and 11 bytes from 4.4.3.
- DShot values of the motor protocol (5, 6, 7 for 150, 300, 600) are identical in all tags. The CLI tokens are `"NORMAL", "MOTOR_TEST", "ALWAYS"` in all tags. `MOTOR_TEST` logging exists in all tags; a dedicated `gyroUnfilt` field exists from 4.5.0.

**Still unresolved or hardware-dependent (never assume):**

- the actual API minor and `invalidPct` usability of a real build (hardware dependent, F12);
- the mixer-read message and custom motor-order mapping;
- the arm-switch position: the ARM flight-mode bit is the armed state (found through the `MSP_BOXIDS` order, never a fixed bit), so the switch itself is attested by the user;
- the `ARM_SWITCH` arming-disable bit position per tag (not used);
- the scale of `rpm` in `MSP_MOTOR_TELEMETRY` (not used in Phases 1 and 2).

## 20. Readability matrix and DShot error evidence

Read-only sources (`MSP_SET_MOTOR` is the only write and is confined to the Phase 3 state machine):

| Value | Source | From API | Notes |
| --- | --- | --- | --- |
| Variant, version, API | `MSP_FC_VARIANT`, `MSP_FC_VERSION`, `MSP_API_VERSION` | all | `BTFL` only; allowlist exact pair |
| Identity | `MSP_UID` | all | local only |
| Motor count, poles, DShot telemetry flag | `MSP_MOTOR_CONFIG` | 1.42+ | layout to compare |
| Motor protocol, debug mode | `MSP_ADVANCED_CONFIG` | 1.42+ | enum mapping to compare |
| 3D off | `MSP_FEATURE_CONFIG` bit 12 | all | |
| Armed state | `MSP_STATUS_EX` | all | ARM box bit unresolved |
| Blackbox support, device, rate, mask | `MSP_BLACKBOX_CONFIG` | mask 1.45+ | layout and bits to compare |
| **Blackbox mode** | none (CLI only) | | Attestation in the read-only phase; section 21 |
| Storage | `MSP_DATAFLASH_SUMMARY`, `MSP_SDCARD_SUMMARY` | all | `MSP_DATAFLASH_ERASE` excluded |
| Battery presence | `MSP_ANALOG` | all | scale and sensor vary per board |
| Commanded motor values | `MSP_MOTOR` | all | FC-side only (F3) |
| RPM, `invalidPct`, temperature, voltage, current | `MSP_MOTOR_TELEMETRY` | 1.42+ | `invalidPct` build dependent |

**DShot error evidence [SRC F12, F13]:** use `MSP_MOTOR_TELEMETRY` `invalidPct`; no debug mode is needed. On builds without DShot stats `invalidPct` reads 100% regardless of health, so the parser treats "RPM present and 100% invalid" as **error data unavailable**, not as a failing channel. Without error data the bench may continue only if RPM data is valid, and confidence is lowered. **Decision for the first hardware release (owner, 2026-11-17): fail closed.** Real nonzero testing is blocked if DShot error statistics remain unavailable after the ESCs are powered; the "unavailable" semantics are preserved (never a motor-health verdict). Statistics are ignored while the ESCs are unpowered, so USB-only and external-1000 stop validation are not blocked. Statistics lost or excessive during a run abort to the stop path. The excessive limit (1.00 %) and the 1 s usable period are provisional and centralized (`DSHOT_STATS`). Relaxing this needs a new owner decision after the supervised M4 evidence.

## 21. Read-only configuration access [DEC]

"No CLI access" means no user-facing CLI, no arbitrary command entry, no write commands and no configuration changes. The fixed query **RQ-1** (`get blackbox_mode`, entering CLI mode then an immediate `exit`) is **not implemented and not permitted in Phases 1 and 2**. It needs owner approval after a supervised hardware check shows CLI entry and exit are side-effect-free on every supported family (entering CLI sets `ARMING_DISABLED_CLI`; some boards re-enumerate or reboot). Expected response `blackbox_mode = <NORMAL|MOTOR_TEST|ALWAYS>`; unknown or malformed responses fail closed. Until then, the Blackbox mode gate uses user attestation in the mock and read-only implementation only.

## 22. Exit, recovery and reconnect states [RES][DEC]

**`UNCLEAN_EXIT_RECOVERY`** (Phase 3):

- Persist only the minimum local marker that a powered session may have ended abnormally (a boolean and a timestamp under a `uavzones.` key; no telemetry).
- The marker is set durably **before** battery connection is allowed, and cleared only after all of: nonzero output is no longer permitted; FC read-back is 1000 for every enabled motor; valid RPM zero is verified; battery removal is confirmed.
- **Fail closed:** if durable storage is unavailable or a marker write cannot be verified (written, then read back), active powered testing is not allowed. **Deletion is verified too [DEC, 2026-11-17]:** the machine only requests the deletion; it is cleared in state (and recovery or Reset become available) only when the controller reports the marker confirmed absent. A failed deletion keeps the locked recovery or complete state, shows that the battery must stay disconnected and ordinary testing cannot resume, and allows a deliberate retry.
- Defence in depth, not a substitute: external 1000 is still sent on every new or reconnected FC session regardless of the marker.
- On next load or FC reconnection: treat battery state as unknown; do not restore an active motor state; prohibit nonzero commands; lead with "Disconnect the flight battery now"; require battery removal, reconnection, safe-state initialization and powered-zero verification before a new test.

**`POWER_CONNECT_RECONNECT`** (Phase 3): entered from `READY_TO_POWER` on an expected USB reset while the battery is connected. Nonzero output stays prohibited and battery state is unknown. A controlled reconnection may repeat safe-state initialization and the reboot-affected compatibility conditions, then powered-zero verification. If reconnection does not complete within the grace period (15 s, provisional), instruct battery disconnection. Any communication loss **after** a nonzero command was permitted is a locked fault, not a normal reset.

## 23. Blackbox timing quality and resolvability [DEC][PROV]

> **Deferred — not proportionate to pursue at present** (owner decision 2026-11-17, section 0). Kept as decision history; do not implement without a new owner decision and a compatibility plan.

- `order_frequency_hz = k * r / 60`.
- **Timing quality:** reconstruct a timestamp for every main frame (with rollover handling); detect missing frames, gaps, duplicates and excessive jitter; form contiguous valid windows for spectral and order analysis; reject or segment around gaps; document every resampling rule (only inside a valid contiguous window, to a stated uniform grid; interpolation across a gap is forbidden); test that resampling cannot turn missing data into a normal result. Validity is never derived from median frame spacing.
- The effective sample rate `fs` is computed **per valid window** from that window's reconstructed frame times.
- Usable band `u * fs / 2` with **`u = 0.8` (provisional)**, validated against recorded logs before release.
- An order is resolvable for a window only if its frequency at the window's maximum RPM (plus spread) lies inside the usable band. Reports state per analysed RPM range which of 1x, 2x and 3x were resolvable. An unresolved order is **unavailable**, never normal.
- Aliasing: the logger takes unfiltered point samples with no anti-alias filter [SRC F11]; reports carry an aliasing note when folded energy cannot be excluded.
- Recommended rates [PROV]: 2 kHz or higher for useful 1x; 2x and 3x at flight RPM need 4 kHz or more and are often unavailable; the bench and flight requirements are separate, bench RPM to be measured (M1). Flight analysis reports coverage and never blocks.
- **Open: the timestamp-jitter limit** is set from recorded logs and is provisional until measured.

## 24. Hazard analysis (mandatory Phase 3 entry gate)

[MOTOR_DIAGNOSTICS_HAZARD_ANALYSIS.md](../../MOTOR_DIAGNOSTICS_HAZARD_ANALYSIS.md) maps each hazard to its initiating failure, mitigation, detection, recovery and verification test. It covers at least unexpected rotation, propellers fitted, battery or smoke-stopper fault, USB/serial loss, browser loss, suspension or frozen execution, stale telemetry and retained nonzero motor command. **Phase 3 must not start until it is reviewed by the owner and every row has a verification test defined.** It is documentation only; it authorizes nothing.

## 25. Open decisions and limits

- Production gating for `blackbox_mode` (RQ-1 experiment result; attestation is read-only/mock only).
- **Unavailable DShot error statistics:** decided for the first hardware release (blocking for nonzero testing, section 20). Revisit only after the supervised M4 evidence.
- **Timestamp-jitter limit** for the timing-quality rule, set from recorded logs.
- Whether CLI enter/exit is side-effect-free on every supported family.
- The Android path after the Phase 1 spike and any native-wrapper decision.
- The five-aircraft inventory and promotion of any firmware row to supported.
- Measurements M1 to M8; `u = 0.8` and all timings stay provisional.
- Legal review of product wording (separate pre-release decision).
- Controlled-fault fixtures and the "Inspection recommended" evidence bar.

## References

- [Betaflight Motors tab](https://betaflight.com/docs/wiki/app/motors-tab)
- [Betaflight MSP protocol reference](https://betaflight.com/docs/development/MSP-Protocol-Reference-Dev)
- [Betaflight Blackbox logging](https://betaflight.com/docs/wiki/guides/current/Black-Box-logging-and-usage)
- [Betaflight Blackbox internals](https://betaflight.com/docs/development/Blackbox-Internals)
- [Betaflight DShot RPM filtering](https://betaflight.com/docs/wiki/guides/current/DSHOT-RPM-Filtering)
- [Chrome Web Serial documentation](https://developer.chrome.com/docs/capabilities/serial)


## Addendum 2026-11-19: aircraft electronics profile and combined motor confirmation (owner-authorized; synthetic and mocked tests only)
- **Scope delivered:** (1) a read-only flight-controller profile in every result (firmware, board, MCU, motor configuration, receiver as configured protocol, compiled support and hardware, kept as three separate statements); (2) ESC profiles from the default 4-way scan in the same block, with firmware family and version, target, MCU and bootloader, status and evidence; (3) both in the current result, saved history and the JSON export, versioned, old records shown as not recorded; (4) a fifth test, **Combined motor confirmation**, inside Motor tests (cap external 1100 unchanged). Detail, eligibility, fields and limits: `docs/MOTOR_DIAGNOSTICS_LIVE_ANALYSIS.md` section 10.
- **Limits recorded:** compiled receiver support is reported as "not reported by this firmware" because no verified build-option mapping exists (empty, version-gated table; decoder tested with an injected table); receiver hardware is never identified; BLHeli_32 family and version are not decoded (ARM bootloader found, settings layout unverified; reported as Unsupported with MCU and bootloader); the 4-way step still runs only on the simulated aircraft (`VITE_BENCH_FOURWAY`); the configured receiver UART is not shown.
- **Unchanged:** allowlist (one real entry), cap 1100, Stop & zero, stop proof, session unlock, recovery marker, no configuration write, no CLI, no Blackbox, no manual ESC fields. New read-only MSP requests: `MSP_BUILD_INFO` (5) and `MSP_RX_CONFIG` (44), payload-free like every other allowlisted request.
- **Owed (owner, supervised, props off):** one real-hardware run of the combined confirmation after four individual sweeps on the approved aircraft; a first look at the new FC profile on the real aircraft (MCU name, receiver provider, build date); a verified source for BLHeli_32 settings and compiled receiver build options if those fields are wanted.
