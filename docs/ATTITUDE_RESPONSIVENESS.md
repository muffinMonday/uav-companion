# Attitude responsiveness (aircraft preview)

Scope: how smooth and how current the 3D/2D aircraft is while Motor Bench or Flight Sensors shows `MSP_ATTITUDE`. Numbers below come from the synthetic flight controller and a deterministic clock (`tests/aircraft-poll-unit.mjs`); they describe the app's scheduling, **not** a real USB link. Nothing here was measured on hardware.

## What limits responsiveness

| Stage | Where | Finding |
|---|---|---|
| Sampling | `controller.js` `ATTITUDE_GAP_MS` (55 / 70 / 250 ms), `attitudeGap()` = max(gap, 3 x round trip) | Effective synthetic rates: readiness 18.0 Hz, checklist 14.3 Hz, motor-ready (battery connected) 4.0 Hz, none during powered-zero check or a motor run. A change on the synthetic FC reached the viewer callback in 44 ms. On a slow link (30 ms answers) the rate adapts down to 2 Hz instead of queueing. |
| Priority | `attitudeTick()` | Lowest priority: one request at a time, only with an idle session, never when RPM telemetry is late, never within 8 ms + round trip of the next safety tick. Telemetry stays 25 Hz with attitude polling on. |
| Rendering | `viewer3d.js` | On-demand frames (no loop when idle). Before: per-axis exponential easing (55 ms) with an immediate snap at 20 deg per axis, so a fast compound tilt jumped and axes moved independently. |

At 18 Hz the interval between readings (about 55 ms) is the same order as the easing time constant, so visible stutter on a real aircraft comes from the sample interval plus any link jitter; the renderer can only hide it, not create information.

## Changes (renderer only)

- `attitude.js` `smoothQuat`: quaternion slerp toward the latest measured reading. Step fraction `1 - exp(-dt/tau)` is always below 1 (no overshoot); `tau` = 55 ms shortened as the angular error grows (`tau / (1 + angle/45 deg)`), so a large change catches up quickly instead of snapping. Only an error of 170 deg or more (not a physical motion in one reading, e.g. after Zero yaw) is applied at once. "Zero yaw" re-bases the view immediately. Reduced motion shows the reading directly.
- No extrapolation: the display never goes past the latest measured orientation. Stale, paused, lost and unavailable states are unchanged (`describeAttitude`, the badge and the greyed canvas).
- The old `smoothAttitude` is kept (tested, used nowhere in the viewer now).

## Instrumentation (optional, off by default)

`aircraft/perf.js`: enabled by `?perf=1` or `localStorage['uavzones.aircraftperf'] = '1'`. Bounded ring buffers (120) of timings only (milliseconds): reading interval and round trip per source (`bench`, `sensors`) and renderer frame gaps inside continuous animation (an idle pause is not counted as a dropped frame). `window.__attPerf.summary()` returns `{ sampling: { bench: { hz, meanIntervalMs, p95IntervalMs, meanRttMs, p95RttMs }, ... }, rendering: { fps, meanFrameMs, p95FrameMs, over33ms } }`. No identifiers, nothing stored or sent. Low sampling `hz` with good frame pacing means a sampling limit; high `hz` with `over33ms` frames means a rendering limit.

## Polling decision

No polling interval or priority was changed (owner decision: interpolation and instrumentation only). Raising the 55 ms read-only gap toward 20-25 Hz needs a real-hardware measurement with `?perf=1` showing telemetry and stop-proof reads unaffected; it stays a follow-up.

Flight Sensors uses `createSensorPoller` (`MSP_ATTITUDE`, priority 3, 80 ms floor, adaptive `max(80, 3 x RTT)`), one request in flight, below status and the primary sensor stream. That is at most about 12.5 Hz and already adaptive; it is deliberately not raised, since every other Flight Sensors stream shares the same link. The viewer there uses the same quaternion smoothing.

## 3D model budget

Static airframe 336 triangles (21 meshes, built once); each motor with its three-blade propeller 224; rings and arrow per motor 596 (932 with the double ring). Whole scene about 3.7k typical, 5.0k worst case (budget 6k, checked in `tests/aircraft-quad-unit.mjs`). All geometry and materials come from shared registries created once and disposed in `destroy()`; attitude and telemetry updates create nothing.
