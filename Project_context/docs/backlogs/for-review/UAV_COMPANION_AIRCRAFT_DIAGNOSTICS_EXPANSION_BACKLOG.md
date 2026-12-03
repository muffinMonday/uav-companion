# UAV Companion — Aircraft Diagnostics Expansion Backlog

**Status:** For review — design decisions approved; implementation not authorized by this document. **Phase 0 (research gate): COMPLETE 2026-12-02, documentation only; owner decisions D-1 to D-7 APPROVED 2026-12-02** (report: [`../../AIRCRAFT_DIAGNOSTICS_PHASE0_RESEARCH.md`](../../AIRCRAFT_DIAGNOSTICS_PHASE0_RESEARCH.md), decision record in its section 10.3; D-1 approved with a refinement). **Phase 1 (hub and shared USB coordinator): IMPLEMENTED & DEPLOYED 2026-12-03 on `main`.** **Phase 2 (Flight Sensors): IMPLEMENTED & DEPLOYED 2026-12-03 on `main`.** **Phase 3 (Receiver Diagnostics): IMPLEMENTED 2026-12-03 on `main` (not deployed; hardware validation pending; details in `CURRENT_STATUS.md`).** Phases 4 to 5 not started.
**Status history:** 2026-12-02 backlog written (`d7fef76`). 2026-12-02 Phase 0 report added (commit "docs(aircraft-diag): Phase 0 research report"); verification: Betaflight 4.5.0 to 4.5.5 and 2025.12.5 source read, 27 existing preflight/bench/aircraft/fourway unit suites pass, working tree otherwise unchanged. Residual risks: nothing validated on hardware; blockers B-1 to B-8 in the report. 2026-12-02 owner decisions D-1 to D-7 recorded (documentation only; no source, test or deployment change); receiver provider-mapping correction and accelerometer-presence check added to Phase 1 scope.
**Date:** 2026-12-02
**Scope:** Expand the existing Motor Diagnostics page into a read-only-first Aircraft Diagnostics hub with Flight Sensors, Receiver, Motors & ESCs, and History. Preserve the current motor-test safety boundary.
**Source of truth:** Latest code and `Project_context/AGENTS.md` take precedence over stale documentation. This backlog is separate from, and does not supersede, the existing authoritative Motor Diagnostics backlog for powered motor control.

## 0. Owner-approved decisions

1. The current diagnostics entry opens a **2×2 Aircraft Diagnostics hub**: Flight Sensors, Receiver, Motors & ESCs, History. Module-specific workspaces (Option B); do not show a giant universal dashboard.
2. **One shared USB/Web Serial connection**, with explicit ownership and handoff; the existing guarded Motor Bench remains the only authority for motor output and recovery.
3. **Flight Sensors:** guided accelerometer → gyroscope → barometer → optional GPS sequence. GPS included by default but can be excluded; individual unavailable tests can be skipped with explicit status. Manual navigation to read-only steps is allowed.
4. **Receiver:** automatic read-only configuration inspection followed by an optional guided live stick/switch input check; no configuration writes.
5. **History:** local-only summaries plus compact, bounded graph traces; do not retain complete high-rate raw streams by default. Existing motor history remains readable.
6. **Progressive disclosure is mandatory:** one current action, one primary CTA, compact progress, completed steps summarized, future steps hidden, advanced telemetry and explanations collapsed by default. Never bury an urgent stop/recovery action.
7. **3D aircraft:** reuse existing viewer for accelerometer/gyro attitude, barometer altitude and Motor Bench; optional compact selector for ESC; GPS uses 2D position drift, Receiver uses channel bars. History shows 3D only when appropriate.
8. **Altitude:** physically scaled world coordinates (1 scene metre = 1 physical metre after geometry calibration), aircraft-following camera, stationary world-space reference grid, user-settable zero baseline, unclamped vertical range and accompanying raw-value trace. No artificial movement exaggeration; clearly distinguish processed altitude estimate from raw barometer data.
9. New sensor and receiver diagnostics are **read-only**, observational, and never claim flight readiness, component health, or GPS Rescue reliability. Motor control authorization, firmware allowlist, stop proof, watchdog and recovery are unchanged.
10. Keep the existing `/motor-diagnostics/` route and existing links/history shortcuts compatible. Do not deploy or send motor commands under this backlog without a separate explicit instruction.

### 0.1 Phase 0 owner decisions (2026-12-02; full record in the report, section 10.3)

- **D-1 (approved with refinement):** keep a general **Reported Altitude Monitor** whenever altitude telemetry exists; allow a **barometer-specific stability test** only when barometric provenance is sufficiently established; label ambiguous sources honestly; distinguish source-switch discontinuities from physical altitude changes. Amends section 5 (Barometer/altitude) and decision 8 above.
- **D-2:** filtered IMU counts and derived statistics; no calibrated physical units before hardware validation.
- **D-3:** read-only diagnostic testing must not run while the FC is armed or an active powered motor session exists.
- **D-4:** close/reopen USB handoff through the existing Motor Bench controller; state machine and safety boundaries preserved.
- **D-5:** the existing Motor Bench disconnect procedure is required before returning to the hub; Phase 1 verifies Web Serial reconnect across supported browsers.
- **D-6:** per-aircraft physical dimensions for 3D scale, with an explicitly labelled assumed default.
- **D-7:** diagnostic history stores only relative GPS displacement; no absolute coordinates or MSL altitude by default.

## 1. Existing repository integration points (verified 2026-12-02)

| Existing module | Responsibility / integration |
| --- | --- |
| `src/motor-diag-entry.js`, `motor-diagnostics/index.html`, `motor-diagnostics/user.js` | Feature-flagged entry and existing standalone page; add hub without changing flag semantics. |
| `src/preflight/transport.js` | Web Serial ownership and release; do not create competing port readers. |
| `src/preflight/session.js` | `ReadOnlySession`: sequential allowlisted MSP reads, timeout/retry; extend only with source-verified decoders. |
| `src/preflight/msp-codec.js`, `src/preflight/versions.js` | Read-only MSP codec and version interpretation. No generic arbitrary-message interface. |
| `src/preflight/fc-profile.js` | Receiver configuration already distinguishes configured protocol, compiled support, hardware identity. `COMPILED_RECEIVER_TABLES` is empty: do not infer build support. |
| `src/benchtest/controller.js`, `src/benchtest/state-machine.js`, `src/benchtest/interlocks.js`, `src/benchtest/motor-control.js` | Existing guarded motor control, stop/recovery and capabilities; never route motor commands through new hub. |
| `src/benchtest/bench-ui.js`, `src/benchtest/aircraft/guided-ui.js` | Existing progressive motor workflow; preserve it, adapt only the navigation shell. |
| `src/benchtest/aircraft/viewer.js`, `viewer3d.js`, `viewer2d.js`, `attitude.js`, `scene-spec.js` | Reusable 3D/2D visualization; current attitude mode and camera behavior must not regress. |
| `src/benchtest/history.js`, `src/aircraft-diag-data.js`, `src/benchtest/history-ui.js` | Existing local motor result storage; add versioned records without overwriting or misreading old data. |
| `Project_context/docs/MOTOR_DIAGNOSTICS_MSP_COMPARISON.md` | Prior firmware/source comparison; extend evidence rather than guessing MSP payloads. |

Current read-only allowlist includes receiver configuration (`MSP_RX_CONFIG`) and attitude, but raw accelerometer/gyro, altitude, GPS, live RC and serial-port reads require **Phase 0 verification** before enabling. The selected receiver protocol does not prove the firmware compiled that protocol.

## 2. UX architecture and progressive state contract

Hub shows four cards and a concise USB connection status; History is accessible disconnected. Entering a module reveals its current step only. Every guided screen uses a reusable presentation primitive (step title, short instruction, contextual help, progress, one primary action, Back/Continue/Skip as permitted, inline status, expandable advanced readings). The primitive **does not** own safety authorization; motor capability decisions remain in the existing machine.

Each read-only test has states: `not-started → preparing → collecting → reviewing → completed`, plus `skipped`, `unavailable`, `interrupted`, and `error`. Pausing stops sampling without fabricating continuity. Re-entering a completed test displays the result and offers an explicit Retest. Never silently repeat measurements or mark skipped tests as passed. Show sensor-specific graph/viewer only when relevant; update live nodes incrementally without rebuilding the whole page, losing focus, scroll, camera orientation, or form state. Compact folded-phone viewport must show current instruction, essential visualization and primary action without unrelated future content; support 320/375/720/820/1280 px and landscape.

Module switch: read-only module stops subscriptions, preserves completed observations, and returns USB lease to hub. An active powered motor test or recovery state **blocks switching or disconnection where required by the existing machine**; urgent Stop/recovery controls remain visible. On disconnect, freeze timestamps and label readings stale, release locks and invalidate outstanding UI callbacks.

### 2.1 Motors & ESCs workspace

Use module-specific subviews: **Guided Motor Test** (existing guarded workflow and 3D motor selection), **ESC Inspection** (read-only identity and available telemetry), **Results/Analysis** (observations already collected; no extra motor output), **History** (existing records). Motor Analysis belongs to results, not a second powered test. Keep existing hardware panel, mounting and rotation choices, live RPM labels, battery indication, 2D fallback, and recovery flows. Do not add automated sweeps or change thresholds.

## 3. Phase 0 — mandatory MSP and safety research gate

**Result (2026-12-02):** done in `AIRCRAFT_DIAGNOSTICS_PHASE0_RESEARCH.md`. Corrections to this section's premises: raw barometric pressure and an independent barometer altitude are **not exposed** by MSP; `MSP_ALTITUDE` switches between GPS MSL and barometer while disarmed; `MSP_RAW_IMU` is filtered, with unexposed scale; `MSP_RC` is failsafe-processed; compiled receiver support **is** readable from the `MSP_BUILD_INFO` option list (API 1.46+), contrary to the section 1 note that it cannot be inferred. The Phase 2/3 gates below still apply (hardware validation and decoder tests).

Before changing the read-only allowlist, inspect official tagged Betaflight sources for supported 4.5.x and 2025.12.x builds, documenting exact message IDs, payload lengths, units, endianness, availability, sensor fusion, version gates, failure semantics, and feasible polling frequency for:
- attitude and raw IMU (accelerometer and gyro) if exposed;
- altitude estimate, barometer presence and raw pressure if exposed;
- GPS raw/status/position/fix/satellites and any independent GPS altitude;
- live receiver channels, RX mode, serial-port configuration, failsafe/link status and build-option evidence.

Deliver a **firmware × message × measurement capability matrix** with source links and fixture bytes. Mark unverified measurements unsupported. A processed attitude/altitude estimate must not be labeled raw sensor health. For custom firmware, distinguish configured protocol, verified compiled support, and observed input; unknown remains unknown. Confirm how existing Web Serial session handles concurrent polling, retries, disconnection and motor ownership. Design coordinator without altering motor interlocks. **Gate:** no Phase 2/3 decoder or telemetry feature proceeds without validated layout and tests.

## 4. Phase 1 — hub and shared USB coordinator

Introduce a small diagnostics navigation shell and a single transport/session coordinator with explicit `disconnected`, `read-only`, `motor-owned`, `recovery`, `closing` lifecycle. Reuse existing transport and `ReadOnlySession`; ensure one active reader/writer and serialized requests. Read-only module polling is subscription-based, bounded, and stopped on exit/background/disconnect. Motor controller takes exclusive ownership via a safe handoff, not through a second unrestricted MSP API. Do not implicitly transition from a sensor pass to motor authorization. Preserve connect/reconnect and New Session behavior fixed in recent releases. Preserve feature flags, URL, dashboard entry and history deep links.

**Added scope (owner, 2026-12-02), each with targeted regression tests:** the existing receiver serial-provider mapping correction in `src/preflight/fc-profile.js` (version-keyed table: 0 None, 15 Spektrum 1024, 16 MAVLink from API 1.47) and the accelerometer-presence check that gates the existing attitude preview. Decision constraints: D-3 (refuse read-only modules while armed or while a powered motor session exists), D-4 (close/reopen through the unchanged controller), D-5 (existing disconnect before returning to the hub; reconnect verified across supported browsers). No allowlist addition in Phase 1.

**Acceptance:** switching read-only modules never produces “port already open”; powered/recovery states cannot be escaped by hub navigation; stop/watchdog priority is unaffected; no new module can encode a motor write; reconnect and failed-release paths are tested.

## 5. Phase 2 — Flight Sensors

**Guided default:** accelerometer, gyro, barometer, GPS (optional toggle, default on). Each stage has preparation, measurement, optional physical interaction, review and explicit continue/skip. Tests may be revisited independently. Never auto-advance through a required physical confirmation.

**Accelerometer:** stationary observation (initial UX target 15–20 s), gentle guided tilts, compare observed attitude/gravity response where verified data exists. With only fused attitude, label as attitude response, not raw accelerometer noise.

**Gyroscope:** stationary observation (20–30 s), gentle rotations and settling; compute rate noise/drift only with validated raw gyro values. Otherwise show processed attitude response and limitations.

**Barometer/altitude (amended by D-1, 2026-12-02):** a general **Reported Altitude Monitor** is available whenever altitude telemetry exists; the barometer-specific stability test is offered only when barometric provenance is sufficiently established (rule to be defined in Phase 2 with hardware evidence); ambiguous sources are labelled as such; source-switch discontinuities (for example a GPS fix appearing) are marked and kept apart from physical altitude changes. Stationary 60 s trace; optional gentle 0.5–1 m raise/hold/lower exercise and repeatability observation. Report sample availability, median/variation, drift, jumps, settling and return-to-baseline without unsupported “healthy/faulty” thresholds. Show 3D aircraft centered while camera follows altitude, fixed world grid, metre ruler, reference-zero action and unmodified numeric graph. Do not use visualization smoothing for metrics. Zero affects only display, not FC calibration. If altitude is fused, label `Reported altitude estimate`; absent barometer or ambiguous provenance is explicitly shown.

**GPS:** optional 60–120 s stationary observation, preferably outdoors; show 2D relative-position scatter/trace, fix, satellite count, stale samples, horizontal variation and available altitude. No fix is not automatically a hardware failure; no GPS hardware means unavailable, not failed. No GPS Rescue Ready verdict.

Polling must be adaptive and capped, with one outstanding request per channel or coordinated queue; avoid starving USB. Record timestamp, sample interval, dropouts and unit provenance. When hardware or firmware cannot supply independent raw measurements, present honest fallback or unavailable state.

**Acceptance:** correct stage/skip semantics, GPS-off 3-stage flow, no hidden polling, no motor commands, stable altitude scale/camera, real-time graph does not reset scroll, stale and interrupted data visibly distinguished.

## 6. Phase 3 — Receiver Diagnostics

**Automatic inspection first:** read configured RX mode/provider, validated serial UART assignments, firmware/build evidence and observed channel availability. Flag only provable contradictions as confirmed (e.g., serial receiver selected but no Serial RX port, if supported config data proves it). Wrong physical wiring, unbound receiver and incompatible TX firmware are hypotheses, not automatic diagnoses.

**Optional guided live input:** propellers removed, motors inactive, transmitter on; prompt one stick axis at a time (roll, pitch, yaw, throttle), then optional AUX switches. Observe channel changes, endpoints, centers, mapped order, stale/failsafe indications; held failsafe values do not count as active link proof. Ask user to confirm physical action; do not infer from a static PWM-like number alone. Provide inline troubleshooting and concise evidence report. Never write UART settings, RX protocol, CLI, binding settings or firmware.

**Acceptance:** source-verified RX/serial decoders; wrong/absent UART and protocol cases; no signal vs static failsafe vs active changing channels; mapping mismatch; out-of-order responses; custom build marked unknown; no false declaration of receiver binding success.

## 7. Phase 4 — unified results and local history

Use versioned discriminated records (`type: motor | flight-sensors | receiver`) with common `schemaVersion`, local record ID, timestamps, optional non-unique aircraft association, firmware/board context, modules/status, observation summaries, compact decimated traces, units, sampling quality, source/provenance and limitations. Keep old motor history intact; compatibility reader, not destructive migration. Prefer a new versioned local key or documented compatible extension following `src/aircraft-diag-data.js` conventions. No Supabase table or upload.

Use bounded sample counts, size limits, pruning/retention controls and explicit export/delete. Protect privacy: no raw FC UID, unnecessary exact GPS trail, transmitter identifiers or account linkage. GPS trace can be stored as **relative displacement only**, with no absolute coordinates by default. Local quota failure must be visible and export remain possible. History list compact by default; detailed graphs and 3D historical motor results open on selection.

**Acceptance:** legacy motor records readable; new records round-trip and export; quota, corrupt JSON, old schema, absent aircraft identity and deleted history handled; no unexpected network transmission.

## 8. Phase 5 — validation and rollout

Tests:
- MSP fixtures and version gates (including short/malformed/unsupported replies);
- shared USB exclusivity, lease transitions, watchdog/stop priority, reconnect and browser close;
- no new motor writes reachable from sensors/receiver;
- progressive step transitions, skip, pause, retest, physical confirmation, back navigation and interrupted state;
- telemetry staleness, late/out-of-order replies, adaptive polling and background visibility;
- 3D physically scaled geometry, camera-follow, grid, zero, WebGL fallback and reduced motion;
- sensor metrics on deterministic synthetic traces, missing GPS/barometer, processed vs raw labeling;
- receiver port/protocol findings, channel mapping and ambiguous diagnoses;
- history compatibility, privacy, storage bounds and exports;
- 320/375/720/820/1280 px, folded/unfolded and landscape browser tests;
- existing Motor Bench, preflight, fourway, recovery and firmware authorization suites.

Follow `AGENTS.md` testing requirements before any source commit; distinguish pre-existing failures with a baseline. Real FC validation remains a separate owner-run gate: attitude signs, firmware replies, sensor/altitude scaling, receiver input, USB re-enumeration, phone WebGL, and all motor safety behavior. No automated tests should send live motor commands. No release may claim sensor health, safe-to-fly, or GPS Rescue reliability.

## 9. Phase gates, Claude execution and scope

- **Phase 0:** research report + decision log + verified fixture matrix; owner review for unresolved protocol/safety issues.
- **Phase 1:** hub/connection tests green; motor state machine behavior unchanged.
- **Phase 2:** guided sensor UI, validated available data and 3D altitude; incomplete capability is explicitly marked, not guessed.
- **Phase 3:** receiver inspection and live-input tests, evidence-grounded findings.
- **Phase 4:** versioned local summaries and compact history; old records still work.
- **Phase 5:** regression, hardware handoff, rollout decision.

Each implementation phase should be a reviewable, independently testable commit with documentation and clear remaining gaps. Work may be resumed after quota reset; checkpoint in `CURRENT_STATUS.md`. **This backlog commit authorizes documentation only, not autonomous source implementation, motor testing, production deployment, schema changes, or firmware writes.** Implementation and deployment require a separate user instruction. Never weaken motor safety gates to make the new hub convenient.

## 10. Explicit non-goals / deferred

- Automatic FC calibration, UART changes, receiver binding, CLI writes, firmware flashing or GPS Rescue activation.
- Definitive barometer/gyro/accelerometer fault diagnosis or flightworthiness certificate.
- Full raw telemetry archival or cloud synchronization.
- A new motor-command API, expanded powered test profile, or relaxed interlocks.
- Goggle telemetry integration (separate research backlog).
- Automatic aircraft profile migration; retain optional local association and revisit later.
- Full Betaflight Configurator replacement.

## 11. Definition of done

The user can open Aircraft Diagnostics, choose one of four modules, connect once, complete a progressively revealed read-only sensor session with optional GPS, inspect receiver configuration and optionally verify live channels, use the unchanged guarded motor workflow, and review/export bounded local results. All data provenance, unavailable states and limitations are honest; USB ownership and safety invariants are tested; no unsolicited data leaves the browser; and the release is hardware-reviewed before any stronger diagnostic claims.
