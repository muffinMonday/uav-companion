# Motor Diagnostics: Phase 3 Fault-Injection Matrix

**Status:** 2026-11-17. Maps every hazard in [MOTOR_DIAGNOSTICS_HAZARD_ANALYSIS.md](MOTOR_DIAGNOSTICS_HAZARD_ANALYSIS.md) and every abort trigger of the Phase 3 task to the automated test that exercises it and to the hardware-only check that is still missing.
**Scope:** *mock* means the synthetic flight controller (`src/benchtest/mock-bench-fc.js`) on a mocked transport with a deterministic clock. Nothing here was run against real hardware. *HW* items are unverified and are the owner's supervised checks (handoff section 8).
**Review corrections 2026-11-17:** the "Review findings" section below maps the four confirmed findings to `tests/bench-findings-unit.mjs` (F). The corrected build is deployed to the isolated lab (gh-pages `d6567c4`); synthetic checks only.
**Test files:** `tests/bench-findings-unit.mjs` (F), `tests/bench-machine-unit.mjs` (M), `tests/bench-boundary-unit.mjs` (B), `tests/bench-controller-unit.mjs` (C), `tests/bench-safety-unit.mjs` (S), `tests/bench-lab.mjs` (browser, L), `tests/preflight-status-unit.mjs` (N). Injection flags live in `fc.inject` of the synthetic FC.

## Hazard rows

| ID | Hazard | Injected fault (mock) | Expected result | Automated test | Remaining HW-only test |
| --- | --- | --- | --- | --- | --- |
| H1 | Unexpected rotation | Another motor reports RPM while one runs (`extraRpm`); RPM above the ceiling; RPM during zero verification; RPM while idle | Immediate fault, external 1000, lock | C "unexpected RPM"; M permission matrix | Wrong-order mixer on a bench rig; noise on the signal line |
| H1 | Wrong motor spins | User reports another position or "none" after a stop | Lock, no relabelling | C "motor position"; L position mismatch | Real mapping versus the default quad-X order |
| H1 | Nonzero outside RUNNING | Every state asked for a nonzero value | Refused in all states but RUNNING; only the selected motor; 1020 to 1100 | M "permission matrix"; B hard limits; S static rule | none |
| H2 | Propellers fitted | Checklist incomplete, short hold, untick, reload, reconnect, fault, visibility loss | Final confirmation unavailable or cleared; marker not written | C "checklist expiry"; L checklist and short press | Loaded versus unloaded RPM and current (M1) |
| H3 | Battery or smoke-stopper fault | Voltage sag on nonzero output; temperature above limit | Fault and lock | C "arming, voltage, temperature, read-back" | Smoke-stopper behaviour under a controlled load; timed physical disconnect drill |
| H4 | USB or serial loss | `disconnect()` in POWERED_ZERO_VERIFICATION, MOTOR_READY, RUNNING (nonzero), VERIFYING_STOP | LOCKED_FAULT, leading instruction **Disconnect the flight battery now.**, nothing sent, no stop claimed | C "disconnect at every powered state"; L USB loss screen | USB removal during every bench state on real boards (M5) |
| H4 | Reset when the battery connects | Disconnect after the battery is declared connected; reconnect inside and outside 15 s; wrong FC; loss before declaring; loss during grace | POWER_CONNECT_RECONNECT then re-init and zero verification, or LOCKED_FAULT | C "power-connect reconnect grace" | Real re-enumeration time per FC (M5) |
| H5 | Browser loss, suspension, frozen page | Visibility, blur, pagehide while powered | Stop attempted at once, LOCKED_FAULT; never claimed guaranteed | C "page visibility and focus" | Swipe-away, lock, shade, app switch, process kill (M8); page freeze runs no code |
| H5 | Unclean exit | Reload with the marker present; marker write failure; unverifiable write; blocked storage | UNCLEAN_EXIT_RECOVERY leads with the battery instruction; powered testing blocked when the marker cannot be verified | C "durable recovery marker"; B marker; L reload with marker | Behaviour of site-data clearing and private windows on each browser |
| H6 | Stale or absent telemetry | `telemetrySilent`, `telemetryError` in three powered states; silence during a stop | Fault within about 200 ms; stale RPM never accepted as zero; stop proof fails closed | C "stale or unavailable telemetry"; C "stop proof" | Achieved poll rate and dropout (M4) |
| H7 | Retained nonzero command | Read-back stuck; RPM frozen; stop acknowledged but ignored | Proof never completes; battery instruction; user confirmation not offered | C "acknowledgement alone is not stop proof"; C "stop semantics" | External 1000 on each ESC family on the five aircraft |
| H7 | Acknowledgement | No ack or MSP error on motor frames | One failure tolerated; two consecutive lock | B "acknowledgement"; B "two consecutive" | ACK latency on hardware (M4) |
| H8 | Arming changes | `armed` true in three powered states; unreadable or unknown arming state | Fault | C "arming..."; C "unreadable arming state" | ARM bit identification per tag |
| H9 | Unsupported or misidentified firmware | Firmware or API not on the approved list (4.4.3, 2026.6.2, prerelease, wrong API, missing identity); synthetic entry on a real transport; real entry on the mock; malformed entry; the same firmware on any board is authorized (2026-11-30) | No nonzero path | C "unapproved hardware"; B allowlist; C stop-validation-only; `bench-firmware-authorization-unit` | Real API minor per aircraft |
| H10 | Logging configuration | NORMAL mode, disabled fields, no device, missing attestations | Readiness policy blocks | C "unapproved hardware"; Phase 2 readiness suite | Mode gating (RQ-1) is still open |

## Review findings (2026-11-17)

| Finding | Injected condition (mock) | Expected result | Automated test |
| --- | --- | --- | --- |
| 1 Powered stop validation | Powered validation from read-only readiness; after an unrecorded USB-only run; from a previous connection | Refused, nothing sent | F "cannot be entered directly" |
| 1 | Each of the six checklist items missing; short hold | Not ready to connect power, no marker | F "missing checklist item" |
| 1 | Marker write fails, reads back differently, storage unavailable | Powered flow blocked | F "failed, unverifiable or unavailable" |
| 1 | Full powered flow | Marker before power, battery tracked, repeated 1000, read-back, zero RPM, user confirmation; marker kept until battery removal; only 1000 sent | F "marker before power" |
| 1 | Reload or crash after the marker is set | UNCLEAN_EXIT_RECOVERY with the battery instruction | F "reload or crash"; L reload during powered validation |
| 1 | Visibility loss, USB loss, stale telemetry, rotation, arming, bad read-back in the powered validation | LOCKED_FAULT, battery instruction first, marker kept | F "visibility loss, USB loss" |
| 1 | USB reset after the battery is declared; grace expiry | Grace flow then powered validation (never MOTOR_READY); expiry locks | F "15-second USB-reset" |
| 1 | Every nonzero value in USB-only and powered validation; START_HOLD_COMPLETE; ZERO_VERIFIED | Refused at the machine, the boundary and the frame builder | F "permission ceiling is exactly 1000"; F "bench flow" |
| 2 Marker deletion | `removeItem` throws, or the marker stays readable; at normal completion and in fault/unclean recovery | State stays locked, Reset blocked, message shown, retry possible, success only when the marker is absent | F "failed marker deletion"; L failed deletion |
| 2 | Result nobody asked for | Refused | F "MARKER_CLEAR_RESULT" |
| 3 DShot statistics | Unavailable while USB-only; unavailable after power; low valid; excessive; lost during a sweep; never present | Stop validation not blocked; nonzero blocked with a reason; run aborted on loss or excess | F "DShot statistics" blocks; M single-condition failures |
| 4 Approved-firmware verification record (revised 2026-11-30; was stop-validation evidence per board) | Identity-only real entry; each verification field missing or malformed; malformed dates, flags, tags, version text; synthetic entries; changed firmware or API; a changed board still matches and is recorded | Malformed never matches | F "allowlist evidence"; B allowlist |

## Abort triggers of the Phase 3 task

| Trigger | Test |
| --- | --- |
| User Stop (ramp, validation, plateau) | C "cancellation during ramp, validation and plateau"; L Stop & zero |
| Stale, invalid or unavailable RPM while powered | C "stale or unavailable telemetry" |
| Unexpected RPM from another motor | C "unexpected RPM" |
| Unexpected rotation during zero verification | C "unexpected RPM" |
| Acknowledgement failure | B "two consecutive acknowledgement failures" |
| FC-side read-back mismatch | C "arming, voltage, temperature, read-back" |
| Arming-state change | C "arming, voltage, temperature, read-back" |
| Voltage or temperature fault | C "arming, voltage, temperature, read-back" |
| USB or serial loss | C "disconnect at every powered state" |
| Reconnect outside the grace state | C "power-connect reconnect grace" |
| Visibility or focus loss while powered | C "page visibility and focus" |
| Invalid state transition | M "invalid transitions" (501 pairs); M "unknown or corrupt state" |
| Timeout | C "run-timeout" and "stop-proof timeout"; C "reconnect-grace-expired" |
| Uncaught command-path error | C "command-path exception" and "handler exception" |
| Software abort stop sequence (1000 repeated, read-back, zero RPM, user confirmation) | C "stop semantics, cadence and count"; C "stop proof" |

## Other required checks

| Requirement | Test |
| --- | --- |
| Every permitted transition | M "every permitted transition" (60 table entries driven by scenarios, including the powered stop validation and marker-deletion paths) |
| Rejection of every invalid transition | M "invalid transitions" |
| No command above 1100; one motor only; external 1000 semantics | B "hard limits"; B "one motor at a time"; B "exact external-1000" |
| No nonzero before all interlocks | M "single-condition failures" (21 cases) |
| Stop cadence 50 ms, at least 10 attempts | C "stop semantics, cadence and count" |
| Stop-validation (USB-only and powered) cannot send nonzero | C "stop-validation-only"; B "stop-only permission"; F "permission ceiling is exactly 1000" |
| Session unlock expires on reload, reconnect, fault | C "session unlock"; L reload removes the unlock |
| Recovery needs battery-removal confirmation | C "recovery needs battery-removal confirmation"; L recovery flow |
| No production or app entry exposes active controls | S "no entry point"; L flag-off and app pages |
| Existing read-only lab free of motor-command code | `tests/preflight-safety-unit.mjs` (unchanged rules for `src/preflight` and `tools/preflight-spike`); S "read-only lab does not reference the bench"; L read-only lab has no control |
| One module may name or build the motor message | S "MSP_SET_MOTOR ... only in motor-control.js" (three mutation checks were run by hand: a stray name, a raw `_write`, a stray send call each fail the test) |
| Successful reconnect clears an earlier `NetworkError` | N (`tests/preflight-status-unit.mjs`) |

## Not covered by software (unchanged)

The battery plug is the only guaranteed emergency action. A frozen, crashed or terminated page runs no JavaScript. An operator who ignores the screen, a mechanical motor failure and ESC or battery thermal events remain physical hazards.

## Live analysis layer (2026-11-17)

Synthetic and mocked only. Test files: `tests/bench-analysis-unit.mjs` (A), `tests/bench-analysis-controller-unit.mjs` (AC). Design: [MOTOR_DIAGNOSTICS_LIVE_ANALYSIS.md](MOTOR_DIAGNOSTICS_LIVE_ANALYSIS.md).

| ID | Injected fault (mock) | Expected result | Automated test | Remaining HW-only test |
| --- | --- | --- | --- | --- |
| H11 | Collector `begin`, `sample` and `end` all throw | The sweep still starts and runs; Stop & zero sends 1000 synchronously and keeps its cadence; no command-path error | AC "passive collection" | Timing of Stop & zero with the collector active on a phone |
| H11 | Static check | The motor-command message stays in `motor-control.js` only; no new storage in `src/benchtest` | `tests/bench-safety-unit.mjs` | none |
| H6 | Telemetry silent mid-sweep | Sweep incomplete, gap listed, no invented samples, Inspection recommended with the exact reason | AC "telemetry silence" | USB congestion on hardware |
| H6 | Stale, repeated or missing frames; 100 % DShot sentinel; 0 °C | Excluded from samples and windows; shown as unavailable | A "collector", "metrics" | none |
| H1 | Wrong motor confirmed; peer motor rotation; no rotation by the cap | Sweep incomplete, direct evidence stated, Inspection recommended | AC "wrong motor", "no stable rotation", "peer rotation" | Real mapping versus the default order |
| H3, H8 | Voltage fault, temperature fault, armed | Inspection recommended with the exact reason | AC fault table | Real sag and temperature under load |
| H12 | Result wording scan; single outlier; shared-command rule; fewer than three motors | No safe, healthy, passed or airworthy claim; outlier is Difference observed only; RPM compared only at a shared command | A "result" | Validation against known-bad motors (none exist yet) |
| H12 | Four identical sweeps | Completed — no issue observed in the live checks | A, AC "four completed motors" | A real four-motor run |
| H13 | 4-way exit gets no reply, a bad CRC, or never happens | `LOCKED_FAULT` (`fourway-exit-unproven`), battery instruction, marker kept, no nonzero command | `bench-fourway-unit` "exit unproven", `fourway-boundary-unit`, browser `fourway-ui` | Real firmware behaviour |
| H14 | Motor outputs stay off after leaving 4-way; ESC stuck in bootloader | No fresh zero RPM, `restore-incomplete` or stale telemetry fault, never reaches motor choice | `bench-fourway-unit` "motors stay off" | Real Betaflight 2025.12.5 behaviour (the blocker) |
| H15 | Any byte written while 4-way is active; Stop & zero pressed during the scan | Nothing written (`mspWhileFourWay` empty); Stop abandons the scan, leaves 4-way, then proves the stop; no delivery claimed | `bench-fourway-unit`, `fourway-static-unit` | Real link timing |
| H16 | Erase, write, configuration or unknown 4-way command | `buildRequest` throws for every non-allowlisted byte; static scan | `fourway-codec-unit`, `fourway-static-unit` | none |
| H17 | A different flight controller answers after the scan | `different-flight-controller-after-scan` fault | `bench-fourway-unit` | Real swap |


## Addendum 2026-11-19: combined four-motor confirmation (H15)
| H15 | USB loss, visibility loss, arming, stale or missing telemetry, read-back mismatch, a motor stopping, DShot excessive, over-temperature, voltage, Stop & zero, internal error during the combined run | Each reaches `LOCKED_FAULT` with external 1000 requested and no further output permission | `tests/bench-combined-unit.mjs` (fault cases), `tests/bench-machine-unit.mjs` (transition coverage) |
