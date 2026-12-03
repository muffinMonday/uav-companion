# Aircraft Diagnostics Expansion: Phase 0 research (MSP capability, shared USB, 3D altitude)

**Status:** Phase 0 complete 2026-12-02 (documentation only; no application source changed, no MSP request or allowlist entry added, nothing deployed). Phase 1 is **not started**.
**Owner decisions D-1 to D-7 recorded 2026-12-02** (all approved, D-1 with a refinement; section 10.3). Phase 1 was implemented on 2026-12-03 (see `DECISIONS.md`, "Aircraft diagnostics Phase 1", and `CURRENT_STATUS.md`); Phases 2 to 5 are not started.
**Backlog:** [`backlogs/for-review/UAV_COMPANION_AIRCRAFT_DIAGNOSTICS_EXPANSION_BACKLOG.md`](backlogs/for-review/UAV_COMPANION_AIRCRAFT_DIAGNOSTICS_EXPANSION_BACKLOG.md) (sections 3 and 9).
**Prior evidence reused, not repeated:** [`MOTOR_DIAGNOSTICS_MSP_COMPARISON.md`](MOTOR_DIAGNOSTICS_MSP_COMPARISON.md) (identity, status, attitude, motor layouts; 4.5.x vs 2025.12.5 mask bits), [`MOTOR_DIAGNOSTICS_HAZARD_ANALYSIS.md`](MOTOR_DIAGNOSTICS_HAZARD_ANALYSIS.md), `DECISIONS.md` ("Motor diagnostics: USB ownership, session lifecycle and aircraft refinements").

**Evidence labels.** **SRC** = read in the tagged Betaflight source (not run on hardware). **CFG** = observed in the Betaflight Configurator source at its `master` branch on 2026-12-02 (a consumer of the protocol, not a specification; a different version from the firmware tags). **REPO** = read in this repository. **HW** = needs a real flight controller. Nothing in this report was measured on hardware.

**Method.** `msp/msp.c`, `msp/msp_protocol.h`, `msp/msp_serial.c`, `msp/msp_build_info.[ch]`, `msp/msp_protocol_v2_*.h`, `sensors/{acceleration,gyro,gyro_init,gyro_filter_impl,barometer}.[ch]`, `flight/{position,imu,failsafe}.c`, `io/{gps,serial}.[ch]`, `rx/rx.[ch]`, `pg/rx.[ch]`, `fc/{core,tasks,runtime_config}`, `target/common_defaults_post.h` were downloaded for 4.5.0, 4.5.5 and 2025.12.5, and `msp.c` plus `msp_protocol.h` for 4.5.1 to 4.5.4 and 2026.6.2. Links: `https://github.com/betaflight/betaflight/blob/<tag>/src/main/<path>`. Everything below that is not marked otherwise holds for **4.5.0 to 4.5.5 (API 1.46)**, whose `msp.c` and `msp_protocol.h` are **byte-identical** (checked with `cmp` for all six tags), and is restated for **2025.12.5 (API 1.47)** where it differs. 2026.6.2 (API 1.48) is not authorized for motor tests and was not analysed beyond message ids (unchanged). Pre-4.5 tags (4.3.2, 4.4.3) are unsupported references; two differences that matter are noted.

---

## 1. Executive summary

**What can be read, read-only, with source-verified layouts (no hardware yet):**
- Processed attitude (`MSP_ATTITUDE`, already allowlisted), sensor presence bits (`MSP_STATUS_EX`, already allowlisted), **filtered/calibrated accelerometer and gyro counts** (`MSP_RAW_IMU`, id 102), **one processed altitude estimate** (`MSP_ALTITUDE`, id 109), **GPS fix, satellites, position, MSL altitude, speed, course, pDOP** (`MSP_RAW_GPS`, id 106), live receiver channels after failsafe processing (`MSP_RC`, id 105), channel map (`MSP_RX_MAP`, id 64), serial-port function masks (`MSP_CF_SERIAL_CONFIG`, id 54), receiver configuration (`MSP_RX_CONFIG`, already allowlisted) and **compiled-in receiver protocols** (the tail of `MSP_BUILD_INFO`, API 1.46 and later, already allowlisted).

**Five findings that change the design (each is a mandatory input to Phases 1 to 3):**
1. **No raw barometric pressure and no independent barometer altitude exist in MSP.** Barometer evidence is limited to "a barometer was detected" (`MSP_STATUS_EX` sensors bit 1) and the single `MSP_ALTITUDE` estimate. Reading pressure would need `debug_mode` changed (a configuration write): out of scope.
2. **`MSP_ALTITUDE` switches source while the aircraft is disarmed.** With a 3D GPS fix and default altitude source it returns **GPS altitude above mean sea level**; without a fix it returns **un-smoothed barometer altitude relative to a ground reference**. The two differ by tens or hundreds of metres, so the value **jumps** when a fix is gained or lost. A bench "barometer test" on an aircraft whose GPS has a fix does not test the barometer. The altitude source setting is not readable over MSP. Provenance must be classified per sample (section 3.4).
3. **"Raw" IMU is not raw.** `MSP_RAW_IMU` carries the accelerometer after board alignment, stored calibration trims and a 25 Hz low-pass (default), and the gyro **after the full filter chain** (notches, low-pass, RPM filter), both as rounded 16-bit counts with a **driver-dependent scale that MSP does not expose**. The Configurator's own scale for the gyro (4 / 16.4 per count) disagrees with the nominal ±2000 °/s scale (2000 / 32768 per count) by a factor of 4; this is unresolved. The app must present counts and derived statistics, not calibrated physical units, until hardware validates a scale.
4. **`MSP_RC` is failsafe-processed.** During signal loss it returns Stage 1 / Stage 2 substitute values (roll, pitch, yaw at `midrc`, throttle at `rx_min_usec` or the failsafe throttle). A quiet, centred, low-throttle reading is therefore **not** evidence of a live link. The FC's own link verdict is available through an already allowlisted read: `MSP_STATUS_EX` arming-disable bit 2 (`RX_FAILSAFE`), same bit in 4.5.x and 2025.12.5.
5. **Compiled receiver support is readable** from `MSP_BUILD_INFO` (API 1.46+) as a list of 16-bit option ids, which the existing codec ignores (`extraBytes`). This contradicts the repository's standing assumption (`COMPILED_RECEIVER_TABLES` is empty; fc-profile says "no stable read-only message exposes it"). It does **not** cover every protocol (SPI receivers, MSP receiver, parallel PWM and custom targets are not listed), so "unknown" remains a legitimate answer.

**Also found (existing code; no change made in Phase 0):**
- `fc-profile.js` maps serial-provider code 0 to "Spektrum 1024" for every API. In 4.5.0 to 4.5.5 and 2025.12.5 **0 is `SERIALRX_NONE` and Spektrum 1024 is 15**; 2025.12.5 adds 16 (MAVLink). The table is right only for 4.4 and earlier (section 4.1, handoff item P1-3).
- `imuUpdateAttitude` computes attitude only when an accelerometer is present; otherwise `MSP_ATTITUDE` returns stale/zero values. The existing attitude preview does not gate on the ACC bit (`att.sensors` is only used for the heading label, REPO `controller.js:472`, `attitude.js:71`).
- Unknown messages do **not** produce an error frame: the firmware answers a normal `>` frame with an empty payload (section 3.1).
- Serial-port identifiers change between 4.5.x (UART1 = 0) and 2025.12.5 (UART1 = 51).

**Shared USB (recommended):** one coordinator owns the Web Serial port lifecycle and a single `ReadOnlySession` for read-only modules; the guarded Motor Bench is entered by **closing and reopening** through the existing `controller.connect(transport)`, so **no motor, state-machine, interlock or controller file needs to change** (section 5). Read-only polling is one-request-at-a-time with lease epochs and is impossible while the Motor Bench owns the link.

**Phase 1 readiness:** the owner approved D-1 to D-7 on 2026-12-02 (section 10.3; D-1 with a refinement), so the Phase 1 decisions are closed; Phase 1 still needs a separate start instruction. Phases 2 and 3 are gated by the blockers in section 10.1 (mostly decisions about what to label, plus fixtures and decoder tests, which are specified here).

---

## 2. Firmware capability matrix

Classes: **A** directly available, source-verified. **B** available only under stated firmware or hardware conditions. **C** derived or inferred (the derivation is a stated rule). **D** unsupported or not independently verifiable.

| Measurement | MSP message (id) | Class | Conditions and notes |
|---|---|---|---|
| Accelerometer presence | `MSP_STATUS_EX` (150) sensors bit 0 | A | Detected and initialised ACC. Not calibration, not health. Already decoded. |
| Accelerometer values | `MSP_RAW_IMU` (102) bytes 0-5 | **B** | Counts, **not** raw ADC: aligned, trim-corrected, PT2 low-pass (default 25 Hz). Scale = driver `acc_1G`, not exposed. Zeros when no ACC (payload alone cannot tell dead from absent). 1 g scale only derivable (C). |
| Gyroscope presence | `MSP_STATUS_EX` sensors bit 5 | A | "always present" in firmware source comment; boards without a gyro cannot arm. |
| Gyroscope values | `MSP_RAW_IMU` bytes 6-11 | **B** | Counts of the **filtered** gyro (not raw); dps-per-count driver dependent, not exposed; Configurator uses 4/16.4, nominal is 2000/32768: **unresolved (HW)**. Integer rounding (no sub-count resolution). |
| Magnetometer | `MSP_RAW_IMU` bytes 12-17 | D (out of scope) | Zeros when MAG is not compiled; unscaled counts. Not used. |
| Processed attitude | `MSP_ATTITUDE` (108) | A (processed) | Roll/pitch deci-degrees, yaw degrees (comparison doc section 9). Updated at 100 Hz **only if ACC is present**. A fused estimate, never evidence of sensor health. |
| Barometer presence | `MSP_STATUS_EX` sensors bit 1 | A | Set only when a baro driver detected a device (`baroDetect`). |
| Barometer hardware (configured / detected) | `MSP_SENSOR_CONFIG` (96); v2 `0x300A` | B | v1 id 96 gives the *configured* hardware id (0 = auto); detected ids need MSP v2 framing. Optional; not required for any Phase 2 claim. |
| Raw barometric pressure / temperature | none | **D** | No MSP payload carries it in any analysed tag. Visible only as debug values after a configuration write. |
| Independent barometer altitude | none | **D** | See `MSP_ALTITUDE`. Not isolable when a GPS fix exists. |
| Processed altitude estimate | `MSP_ALTITUDE` (109) | **B / C** | Int32 cm + int16 cm/s. **Source depends on arming and GPS fix** (section 3.4). Provenance is derived (C). Exactly 0 while the baro calibrates (about 12.5 s after boot) and when neither baro nor GPS exists. |
| GPS presence | `MSP_STATUS_EX` sensors bit 3; build option `GPS` in `MSP_BUILD_INFO` | A / B | Bit set when the GPS driver initialised; `MSP_RAW_GPS` is absent (empty reply) if GPS was not compiled. |
| GPS fix | `MSP_RAW_GPS` (106) byte 0 | A | **Boolean 3D fix only** (u-blox: valid 3D; NMEA path differs). No 2D-fix state is exposed. |
| Satellites used | `MSP_RAW_GPS` byte 1 | A | Satellites in the nav solution (u-blox `numSV`), not satellites in view. 0 after communication loss. |
| Satellites in view / signal | `MSP_GPSSVINFO` (164) | B | Needs the provider to deliver SV info (u-blox NAV-SAT/SVINFO, NMEA GSV). Empty list is valid. Optional. |
| Latitude / longitude | `MSP_RAW_GPS` bytes 2-9 | A (with fix) | int32, 1e-7 degree. **Without a fix the firmware keeps the last coordinates** (NMEA) or updates them with garbage (u-blox): never plot without `fix = 1`. |
| GPS altitude | `MSP_RAW_GPS` bytes 10-11 | A (with fix) | uint16 **whole metres MSL, clipped to 0..65535**: below-sea-level altitudes read 0. Independent of the barometer. |
| Ground speed / course / pDOP | `MSP_RAW_GPS` bytes 12-17 | A | cm/s, degrees x 10, pDOP x 100 (pDOP present in API 1.44+ payloads; decide by length, not by API). |
| GPS update freshness | `MSP_COMP_GPS` (107) byte 4 bit 0 | C | Toggles on each new nav solution: weak freshness evidence only. No timestamp exists. |
| Live receiver channels | `MSP_RC` (105) | **B** | Failsafe-processed internal order (roll, pitch, yaw, throttle, AUX1...). Length 0 when no receiver configured (valid, not an error). |
| Receiver link verdict | `MSP_STATUS_EX` arming-disable bit 2 | A | `RX_FAILSAFE`: set after 100 ms without valid data, cleared only after the recovery period. Already decoded (`armingDisableFlags`). |
| RSSI | `MSP_ANALOG` (110) bytes 3-4 | B | Meaningful only when an RSSI source is configured; value passes through scale/offset/invert. Weak link evidence. |
| Receiver mode / provider | `MSP_FEATURE_CONFIG`, `MSP_RX_CONFIG` | A | Configured only. Provider enumeration differs by version (section 4.1). |
| UART assignment of serial RX | `MSP_CF_SERIAL_CONFIG` (54) | A | Function mask `FUNCTION_RX_SERIAL` = bit 6 per port id. 16-bit mask in v1. Identifier numbering differs by version. |
| Channel mapping | `MSP_RX_MAP` (64) | A | 8 entries. |
| Per-channel failsafe configuration | `MSP_RXFAIL_CONFIG` (77) | B | Optional; one (mode u8, value u16) per channel, 3 bytes each. |
| Compiled receiver protocols | `MSP_BUILD_INFO` (5) tail | **B** | API 1.46+; covers serial protocols and PPM only (section 4.2). |
| Receiver hardware identity | none | D | A wire protocol names no brand or model. |
| Observed live input | `MSP_RC` over time + user action | C | Only with a guided physical action; static values prove nothing. |

---

## 3. MSP payload and decoding specifications

All multi-byte fields are little-endian. All ids are MSP v1 unless stated. "Frame" means the standard `$M>` response. Lengths are exact payload lengths. Decoder rule for every message: **check length first and throw a typed error; never default a missing field** (the existing `need()` convention). Optional trailing fields are decided by payload length, not by the API number (the Configurator gates pDOP at API 1.46 while the firmware writes it from API 1.44: length is the safe test).

### 3.1 Error, unsupported and malformed replies (SRC `msp_serial.c`, `msp.c`)

| Situation | What the firmware does | What the client sees | Rule |
|---|---|---|---|
| Command handled | `>` frame, payload | normal | decode |
| `MSP_RESULT_ERROR` (invalid arguments) | `!` frame | `flagError` | existing `fc-rejected`, no retry |
| **Unknown command** (not compiled, e.g. GPS messages without `USE_GPS`) | `MSP_RESULT_CMD_UNKNOWN` is **encoded as a normal `>` frame with an empty payload**; only `ERROR` selects `!` | zero-length payload | Treat a zero-length reply to a message whose valid replies are never empty (102, 106, 107, 109, 150, 64, 44, 5) as **`unsupported-by-build`**, not as a transport fault. `MSP_RC` (105), `MSP_RXFAIL_CONFIG` (77) and `MSP_CF_SERIAL_CONFIG` (54) can be legitimately empty. |
| No answer | none | timeout | existing `timeout` (retries 0 for streams) |
| Corrupt frame | n/a | `bad-checksum`/`oversize` | existing parser resyncs on `$` |
| Throughput | one command per serial-task run, `serial_update_rate_hz` default 100 | at most about 100 requests/s per port, realistic round trips far longer | polling budget in section 6 |

`msp_serial.c` was **refactored inside the 4.5.x line** (4.5.0 differs from 4.5.5 by 264 diff lines: packet-state handling). Request and reply framing used here is unaffected, but it is the one analysed file that is not identical across 4.5.0 to 4.5.5, so the first hardware run should use the newest and oldest approved tag.

### 3.2 `MSP_RAW_IMU` (102): 18 bytes, same in 4.5.0 to 4.5.5 and 2025.12.5

| Offset | Type | Field | Interpretation |
|---|---|---|---|
| 0, 2, 4 | int16 x3 | acc X, Y, Z | Counts after alignment, trims, low-pass. At rest and level, |a| is about 1 g in counts (`acc_1G`, driver-set: the firmware default is 256 and the Configurator assumes 2048 "because we cannot tell sensor types apart"). |
| 6, 8, 10 | int16 x3 | gyro X, Y, Z | Filtered gyro, counts (see finding 3). |
| 12, 14, 16 | int16 x3 | mag X, Y, Z | 0 without MAG. Ignore. |

Written as unsigned 16-bit; **decode as signed**. Availability: the ACC task is scheduled at the accelerometer sample rate (1 kHz target); the payload is a snapshot of the latest value, not a buffer, so a poll at 20 to 50 Hz **undersamples** both. Consequence: Phase 2 may report **noise level (standard deviation), mean offset and drift of the filtered signals**, not spectra and not "raw noise floor". Derived rules (class C): scale = median of |a| over a stationary window; gyro noise only in counts. Absent ACC: payload zeros, so gate on STATUS_EX bit 0 first.

### 3.3 `MSP_ATTITUDE` (108): 6 bytes, existing decoder correct

Unchanged from the comparison doc. New: `imuUpdateAttitude` runs only when `sensors(SENSOR_ACC)` and an accelerometer update has occurred; otherwise acc values are forced to 0 and attitude is **not updated**. Disarmed, the attitude filter gain is raised after 250 ms of quiet and for the first 20 s after boot, so the estimate converges quickly but is **not independent of the accelerometer**: it must never be labelled raw accelerometer or gyro health.

### 3.4 `MSP_ALTITUDE` (109): 6 bytes, same layout in both tags

| Offset | Type | Field |
|---|---|---|
| 0 | int32 | `getEstimatedAltitudeCm()`: altitude in **cm** (written unsigned, decode signed) |
| 4 | int16 | vario in **cm/s** (0 when `USE_VARIO` is absent; 10 cm/s dead-band) |

What the value is (SRC `flight/position.c`, identical in 4.5.0 to 4.5.5, and the same logic in 2025.12.5, which only adds `isAltitudeAvailable`, `getAltitudeCm` and a position-config version bump):

| Firmware state | Value returned | Provenance class |
|---|---|---|
| Disarmed, a **3D GPS fix** exists, `altitude_source` is not baro-only (default) | **GPS altitude MSL**, absolute | GPS |
| Disarmed, no fix (or no GPS) | Barometer altitude, **un-smoothed**, minus an offset (0 until the first arming after boot, afterwards the smoothed baro at the last arming); the barometer itself is zeroed to a ground average after calibration | Barometer, relative |
| Disarmed, no baro and no fix | **exactly 0** (the altitude task still runs if the GPS feature is on) | None |
| Baro still calibrating | 0 (the baro reports 0 until about 12.5 s after boot: 10 s delay + 100 samples at the baro rate) | None (looks like a real 0) |
| Armed | Fused GPS+baro relative altitude, low-passed (default 3 Hz) | Fused; **diagnostics refuse this state** |

`altitude_source`, `altitude_prefer_baro` and the filter cut-offs are **not readable via MSP** (searched; no message). Hence provenance is derived per sample:
1. Read `MSP_STATUS_EX` (already): `ARMED` via `armedFromStatus`, sensors bits BARO and GPS.
2. Neither BARO nor GPS: altitude source = none.
3. GPS bit set: read `MSP_RAW_GPS` at least every 200 ms. `fix = 0`: barometer (relative). `fix = 1`: compare with `gps_alt_m` (integer metres, truncated): `|altitude_m - gps_alt_m| <= 1` means GPS MSL; otherwise baro (config `BARO_ONLY`). Label the result "likely GPS", never "verified".
4. Samples within two GPS polls of a `fix` change are tagged **discontinuity candidates**; any consecutive difference above a documented jump threshold (default 3 m between samples at >= 5 Hz) is tagged **jump** regardless of provenance.
5. Barometer-test labelling requires **barometer relative, disarmed, no fix**. Otherwise show "Altitude is coming from GPS: the barometer cannot be isolated. Move indoors or continue as a GPS altitude check." (UX is Phase 2.)

Resolution and rate: cm integer; the baro driver caps at 40 Hz (`TASK_BARO_RATE_HZ`, overwritten per driver), the altitude task is 100 Hz, so **10 to 20 Hz polling is sufficient**. Device noise is hardware dependent (HW). An exactly constant 0 for the first seconds with BARO present is flagged "possibly still calibrating or no source".

### 3.5 GPS (SRC `msp.c`, `io/gps.c`; same layouts in 4.5.x and 2025.12.5)

`MSP_RAW_GPS` (106), **18 bytes**: fix u8 (`STATE(GPS_FIX)`: valid 3D), numSat u8, lat int32 (1e-7 deg), lon int32 (1e-7 deg), altitude uint16 (whole metres MSL, `altCm / 100` clipped to 0..65535), groundSpeed uint16 (cm/s, both NMEA and u-blox paths), groundCourse uint16 (degrees x 10), pDOP uint16 (x 100; **16-byte payloads without pDOP are valid**). Fix semantics: u-blox needs valid flag and 3D fix type; the MSP-provider path appears to use "more than 3 satellites" (line seen, context not traced). After 2025.12 no layout change. Freshness: the GPS task runs at 100 Hz, real navigation rate 1 to 10 Hz (`navIntervalMs`), no timestamp is exposed, so **freshness is changes in the toggle bit of `MSP_COMP_GPS` (5 bytes: distance-to-home u16 m, direction u16 degrees, update u8 bit 0) or changing coordinates**, both weak. Stationary data may be bit-identical for seconds; "stale" is therefore decided by the toggle bit being constant across two nav intervals plus no change in numSat/lat/lon, and is shown as "no new GPS update" not "GPS failed".

`MSP_GPSSVINFO` (164): numCh u8 then numCh x 4 bytes (channel or GNSS id, satellite id, quality flags, C/N0 dB-Hz). Up to 42 entries. Optional (Phase 2 stretch).

Privacy: **never store absolute latitude/longitude or MSL altitude** (section 8). Home point is not read (`MSP_COMP_GPS` distance is read only as a freshness toggle; its distance value is discarded).

### 3.6 Status, sensors (already decoded)

`MSP_STATUS_EX` (150): sensors u16 at offset 4: bit 0 ACC, 1 BARO, 2 MAG, 3 GPS, 4 RANGEFINDER, 5 GYRO, **6 OPTICALFLOW in 2025.12.5**. 2025.12.5 appends one extra byte (`CONTROL_RATE_PROFILE_COUNT`) at the end; the existing decoder ignores tails, so no change. Arming-disable flags (u32 after the mode-flag header): **identical for the bits used here in both tags** (bit 1 `FAILSAFE`, bit 2 `RX_FAILSAFE`, bit 4 `BOXFAILSAFE`); 2025.12.5 inserts `CRASHFLIP`, `ALTHOLD`, `POSHOLD` before the arm-switch bit, which **moves `ARM_SWITCH` from bit 25 to bit 28**. Any code that names that bit must be version-keyed.

`MSP_SENSOR_CONFIG` (96): 4.5.x **4 bytes** acc, baro, mag, rangefinder hardware ids (configured, not detected; the source comment lists a gyro first but the code writes acc first); 2025.12.5 **5 bytes** (+ opticalflow). `BARO_NONE = 1`, `BARO_DEFAULT = 0`, ids 2 to 11 name drivers. v2 `0x300A` returns the *detected* ids (gyro, acc, baro, mag, rangefinder [, opticalflow]; `0xFF` = option not compiled) but needs v2 request encoding, which the transport cannot send today: **not recommended for Phases 1 to 3**.

---

## 4. Receiver compatibility findings

### 4.1 Provider enumeration (SRC `rx/rx.h`)

| Code | 4.3.2 / 4.4.3 (reference) | 4.5.0 to 4.5.5 and 2025.12.5 |
|---|---|---|
| 0 | Spektrum 1024 | **None** |
| 1 | Spektrum 2048 | Spektrum 2048 |
| 2 SBUS, 3 SUMD, 4 SUMH, 5 XBUS mode B, 6 XBUS RJ01, 7 IBUS, 8 JETI EX Bus, 9 CRSF, 10 SRXL, 11 target custom, 12 FPORT, 13 SRXL2, 14 GHST | same | same |
| 15 | n/a | **Spektrum 1024** |
| 16 | n/a | **MAVLink (2025.12.5 only, API 1.47)** |

Existing `fc-profile.js` `SERIAL_PROVIDERS` follows the left column: it labels 0 "Spektrum 1024" and 15 "Unknown" for API 1.46/1.47. Safe handling: the table becomes version-keyed (`API >= 1.46`: the right column, with 16 gated to API >= 1.47); anything else stays "Unknown" with the raw number (the file's own rule). Existing test `bench-electronics-unit.mjs` only pins 200 and 14-at-API-1.42, so correcting it breaks no test but must add the cases in section 9.

Receiver mode comes from `MSP_FEATURE_CONFIG` feature bits (existing). A serial provider byte is meaningful only when the serial feature is on; SPI protocol/id live at `MSP_RX_CONFIG` bytes 16 and 17-20 (the id is a binding identifier and stays unread).

### 4.2 Compiled-in support from `MSP_BUILD_INFO` (API 1.46+; SRC `msp_build_info.[ch]`, auto-generated)

Layout: 11-byte date, 8-byte time, 7-byte git revision (existing decoder), then **a list of uint16 option ids until the end of the payload** (even length). Table (identical in 4.5.0 to 4.5.5; 2025.12.5 adds the marked rows):

| Option id | Name | Maps to provider codes |
|---|---|---|
| 4097 | SERIALRX_CRSF | 9 |
| 4098 | SERIALRX_FPORT | 12 |
| 4099 | SERIALRX_GHST | 14 |
| 4100 | SERIALRX_IBUS | 7 |
| 4101 | SERIALRX_JETIEXBUS | 8 |
| 4102 | RX_PPM | PPM feature (not a serial provider) |
| 4103 | SERIALRX_SBUS | 2 |
| 4104 | SERIALRX_SPEKTRUM | 1, 15 and 10 (SRXL v1 shares this define in the init switch) |
| 4105 | SERIALRX_SRXL2 | 13 |
| 4106 | SERIALRX_SUMD | 3 |
| 4107 | SERIALRX_SUMH | 4 |
| 4108 | SERIALRX_XBUS | 5, 6 |
| 4109 | SERIALRX_MAVLINK (2025.12.5) | 16 |
| 16412 | GPS | GPS compiled |
| 16415 | MAG | MAG compiled |

Other ids (telemetry 12301+, motor protocols 8230+, general 16404+) are ignored. **Not listed: provider 11 (target custom), SPI receivers (for example ExpressLRS SPI), MSP receiver, parallel PWM.** There is also **no barometer or accelerometer option**; sensor presence comes from STATUS_EX.

Interpretation rules (verified only against source; **HW** for a real build):
1. API < 1.46, or the tail absent, or an odd tail length: compiled support = **not reported** (never "none").
2. API >= 1.46 with at least one id: a protocol with a mapped id present = **compiled (reported)**; a mapped protocol absent = **not reported as compiled** (so "unsupported by this build" is allowed only for firmware whose generator is known to be the tagged one: API 1.46 or 1.47 with variant `BTFL`); a code with no mapped id = **unknown**.
3. A custom or forked build may emit different ids or none. Id numbers outside the table are ignored, never remapped. "Configured but not compiled" is shown as a **finding only for the two approved tags with variant BTFL and a non-empty list**, otherwise as a hypothesis.
4. The list is generated at build time from the cloud build option set; it says a protocol was compiled in, not that the receiver is wired or works.

### 4.3 Serial-port assignment (`MSP_CF_SERIAL_CONFIG`, id 54, v1)

Concatenated 7-byte records, no count: identifier u8, function mask u16, MSP / GPS / telemetry / Blackbox baud-index u8 (1 + 2 + 4 = 7 bytes per port; MSP2 `0x1009` uses 9 bytes for a 32-bit mask). Payload length must be a multiple of 7 (else reject). `FUNCTION_RX_SERIAL` = bit 6 (64), GPS = bit 1, MSP = bit 0 (in the low 16 bits; bits >= 16 such as VTX MSP are truncated in v1, irrelevant to RX). **Identifiers:** 4.5.x: USART1 = 0 ... UART9..USART10 (0 to 9 area), USB VCP = 20, soft-serial 30/31, LPUART 40. 2025.12.5: USB VCP 20, soft-serial 30/31, LPUART 40, **UART1 = 51** (50 on targets with a UART0), up to 60, PIO UARTs from 70. The identifier is displayed as the firmware names it, never translated between versions. A serial receiver configured with **no port carrying `FUNCTION_RX_SERIAL`** is a provable contradiction (class A evidence) when the provider mode is serial. The reverse (a port flagged for serial RX while the receiver mode is not serial) is shown as information. The v2 variant (`0x1009`, 32-bit mask) needs v2 requests and is not needed.

### 4.4 Live input, mapping and link state

- **`MSP_RC` (105):** channelCount x uint16, channelCount = the receiver's runtime channel count (SBUS/CRSF up to 16, protocol dependent, 0 with no receiver, max 18). Values are floats cast to uint16 in the range **750 to 2250** after range scaling and failsafe processing. Order is internal: index 0 roll (A), 1 pitch (E), 2 yaw (R), 3 throttle (T), 4.. AUX.
- **`MSP_RX_MAP` (64):** 8 bytes, `rcmap[internal] = received channel`. Default letters "AETR1234" produce `[0, 1, 3, 2, 4, 5, 6, 7]`. A user who moves the throttle stick and sees `MSP_RC[3]` move is seeing the **mapped** result; a mismatch between the stick the user moved and the internal index that responds is a mapping finding, and the map shows which received channel feeds it.
- **`MSP_RX_CONFIG` (44):** 4.5.x **38 bytes**, 2025.12.5 **39 bytes** (+ ELRS model id at the end). Used fields: provider (0), `maxcheck` (1-2, default 1900), `midrc` (3-4, default 1500), `mincheck` (5-6, default 1050), `rx_min_usec` (8-9) and `rx_max_usec` (10-11) (loss thresholds; the cloud/target default values are not fixed, **read, never assume**). Bytes 17-20 (SPI id) and the 6-byte ELRS UID near the end are **binding identifiers: never decode, store or display** (existing code already never reads them).
- **Failsafe processing (SRC `rx.c`):** a channel is valid when inside `[rx_min_usec, rx_max_usec]`. After 100 ms without a valid packet, `RX_FAILSAFE` arming-disable is set and Stage 1 begins: flight channels hold the last value for up to 300 ms, then take Stage 1 values (`AUTO`: roll/pitch/yaw = `midrc`, throttle = `rx_min_usec`; `HOLD`; `SET`); in Stage 2 invalid flight channels read `midrc` and throttle reads `failsafe_throttle`. AUX channels hold or take their configured values. A **valid-looking signal** is therefore: `RX_FAILSAFE` bit clear **and** at least one channel changing in response to the guided action. `RX_FAILSAFE` is set from boot until valid data has been received for the recovery period, and again on any loss. `BOXFAILSAFE` (bit 4) means a switch holds failsafe on. RSSI (`MSP_ANALOG`) is supporting evidence only.
- **Ambiguities that stay open:** PPM/PWM receivers average samples (movement is smoothed); a provider byte alone proves nothing (the wire could be silent); a held-failsafe `SET` value can equal a real stick position; the bit semantics were read from source on two tags only.

---

## 5. Shared USB coordinator architecture (design only)

### 5.1 Existing ownership model (REPO, verified 2026-12-02)

- The Connect click creates the `WebSerialTransport` (`motor-diagnostics/user.js:32`), then `controller.connect(t)` opens it (`controller.js:605-646`, `t.open()` at 612). `attach(t)` (`controller.js:552-566`) creates the controller's own `ReadOnlySession(t, {retries: 0})` and `MotorBoundary`, both closure-private.
- Release is awaited on every close path in the transport (`transport.js:54-75`); the controller closes and detaches the transport whenever the machine returns to DISCONNECTED (`controller.js:588-595`).
- **The only writers of non-read bytes** are `MotorBoundary._send` (`motor-control.js:117-144`: authorisation, caps, one-motor rule, stop ceiling) and the 4-way boundary during an ESC scan (`src/fourway/boundary.js`), enforced statically by `bench-safety-unit.mjs` and `fourway-static-unit.mjs`. `Transport.write()` rejects everything but one allowlisted payload-free read (`transport.js:18-21`).
- **Limits the coordinator must respect:** `Transport` has `onData`/`onClose` registration but **no removal**, and `ReadOnlySession` has no `dispose()`: a second session on the same transport would parse the same bytes and could resolve the same command id as the first. `ReadOnlySession.request()` queues on a promise chain that **cannot be cancelled**; the existing attitude poller avoids queueing by checking `session.idle()` and issuing one request at a time (`controller.js:408-437`). No code listens for the Web Serial `disconnect` event; device loss is detected through the read-stream error (`transport.js:41-47`). The lifecycle listener (`lifecycle.js`) covers `visibilitychange`, `pagehide`, `blur`, `freeze`, `pageshow`, `beforeunload`, `popstate` and routes them to the controller's `VISIBILITY_LOST` (`controller.js:701`).
- The **history store** accepts only records with `result.category` and `motors`; anything else is dropped on read and **overwritten on the next save** (`aircraft-diag-data.js:34-37, 77`). New record types must therefore not share its key (section 8).

### 5.2 Design

**One `UsbCoordinator`** in a new module (not inside `benchtest/`), owning: the `SerialPort` (a granted port stays usable after close without a new user gesture, only `requestPort` needs one), the current `WebSerialTransport`, the connection state, and at most **one active lease**.

States: `disconnected`, `read-only` (idle or leased to a read module), `motor-owned`, `recovery`, `closing`, as in the backlog. Transitions:

| From | Event | To | Rule |
|---|---|---|---|
| disconnected | user Connect (gesture) | read-only | `requestPort`, `open`, create the **single** `ReadOnlySession` for this connection, read identity (existing 19-read snapshot) |
| read-only | acquire(read module) | read-only | lease transfer only if the previous lease is released and its in-flight request has settled; no port reopen |
| read-only | user selects Motors & ESCs | motor-owned | quiesce (below), dispose the read-only session, **awaited** `transport.close()`, then call the **unchanged** `controller.connect(newTransport-on-same-port)`; the controller then runs its own identity, readiness and gates |
| motor-owned | controller reaches DISCONNECTED (user disconnect, or fault resolved) | disconnected, then optionally read-only | coordinator observes the controller's view only; reopening for read-only is explicit, never automatic after a fault or recovery |
| motor-owned | controller in `UNCLEAN_EXIT_RECOVERY` / reconnect states | recovery | hub navigation disabled; the controller drives |
| any | transport close event (device lost) | disconnected | leases receive `lost`, timestamps freeze, readings are labelled stale, epoch increments |
| any | failed release | `closing` error | show "The USB port could not be released" (existing message); further connects wait for the release, as the controller already does |

**Why close/reopen instead of passing an open port to the controller:** it keeps the motor controller, state machine and interlocks untouched (the strongest possible "no weakened safety interlock" argument), uses the close path that the 2026-12-02 USB fix and `bench-session-lifecycle-unit` already prove, and guarantees every motor session starts from the full readiness path with no carried-over read-only state ("do not implicitly transition from a sensor pass to motor authorisation"). Cost: one extra open (about the existing connect time) and an identity re-read; whether a given board re-enumerates on close is **HW**. If measured to be flaky, the fallback (needs a safety review, not designed here) is an additive `controller.adoptOpenTransport(t)`.

**Lease rules.**
1. A lease names a module and carries an **epoch number**; every request is stamped; a reply whose epoch differs is dropped (the session already ignores replies nobody awaits; the epoch protects module state from a late result that resolves after a module switch).
2. Only one request in flight on the session. A module asks the scheduler for work; it never calls `session.request` directly (a static test asserts this, as for the motor path).
3. Release is idempotent; releasing stops the module's timers, increments the epoch and awaits the in-flight request (with its timeout) before another lease can start.
4. Leases cannot exist in `motor-owned`, `recovery` or `closing`. The coordinator exposes **no** write capability, holds **no** reference to `MotorBoundary`, and its code is covered by the existing static checks extended to forbid `_write`, id 214, 4-way and CLI in the new directory.
5. **Motor priority is preserved by construction:** while `motor-owned`, the coordinator issues zero requests; the controller's stop loop, watchdog, telemetry poll and attitude gating (`ATTITUDE_GAP_MS`, suspended in every powered state) are the only traffic.

**Switching rules (hub and modules).** Read module to read module: lease transfer, in-flight request settles, new epoch. History view: no lease, works disconnected (reads local storage only). Motor module to hub: allowed only when the controller's own `caps.canDisconnectUsb` is true or the state is DISCONNECTED; otherwise the hub shows why navigation is disabled and **the motor UI's Stop and recovery controls remain mounted** (the hub never hides them). Leaving a read-only module never auto-starts anything.

**Visibility and lifecycle (read-only modules).** `visibilitychange` hidden / `pagehide` / `freeze`: stop the scheduler at once, increment the epoch, mark in-progress tests **interrupted** (no fabricated continuity), keep the connection while only hidden, best-effort awaited close on `pagehide`. `pageshow`/visible: no automatic resume; the test shows "interrupted, continue or retest". `beforeunload`: close attempt (the browser releases the port on unload regardless). The existing motor lifecycle listener is untouched and keeps its fault behaviour in powered states.

**Failure handling.** Device lost: coordinator state, leases and UI all see one `lost` event; locks are released by the existing transport path; stale labels use the last-sample age. Failed release: the coordinator refuses a new open until the release promise settles and shows the error. Port busy in another tab: `open()` errors are shown, not retried silently. Web Serial absent: History and the hub still work; connect-dependent cards explain why.

**Tests required (Phase 1):** exclusivity (only one session ever registered on a transport), no "port already open" across 20 module switches and across motor handoff both ways (fake serial `bench-fake-serial.mjs`), lease epoch drops a late reply, hub navigation impossible in powered/recovery states, zero coordinator traffic while motor-owned, static no-write checks, USB loss in each state, failed release, hidden/visible, and the existing bench suites unchanged.

---

## 6. Polling and concurrency recommendations

| Stream | Messages | Target rate | Notes |
|---|---|---|---|
| Link/status (all read modules) | `MSP_STATUS_EX` | 1 to 2 Hz (4 Hz in Receiver) | armed state, sensor bits, `RX_FAILSAFE` |
| Accelerometer / gyro test | `MSP_RAW_IMU` + `MSP_ATTITUDE` | IMU up to 50 Hz, attitude 10 to 20 Hz | 100 Hz firmware attitude; fast polling only undersamples noise, so a modest rate is enough and leaves USB free |
| Barometer / altitude | `MSP_ALTITUDE`, `MSP_RAW_GPS` (provenance) | altitude 10 to 20 Hz, GPS 5 Hz | baro driver <= 40 Hz |
| GPS | `MSP_RAW_GPS` 5 Hz, `MSP_COMP_GPS` 2 Hz (toggle), `MSP_GPSSVINFO` 1 Hz optional | | no timestamps: freshness by toggle |
| Receiver live | `MSP_RC` 20 to 30 Hz, `MSP_STATUS_EX` 4 Hz, `MSP_ANALOG` 1 Hz optional | | RX task is event driven, 33 Hz fallback |
| One-shot config | `MSP_RX_CONFIG`, `MSP_RX_MAP`, `MSP_CF_SERIAL_CONFIG`, `MSP_BUILD_INFO`, `MSP_FEATURE_CONFIG`, `MSP_SENSOR_CONFIG` | once per entry | cached for the connection; refresh on explicit retest |

Scheduling: a **single scheduler** per connection with four priority bands (1 status evidence, 2 module primary stream, 3 secondary stream, 4 one-shot configuration), earliest-deadline-first within a band, strictly one request outstanding, and the existing rule "skip a tick if the session is busy". Adaptive interval = `max(target interval, 3 x smoothed round-trip)` (the existing attitude poller's EMA 0.7/0.3 and factor 3), capped so total read traffic stays far below the firmware's single command per 10 ms serial task. After 5 consecutive failures a stream backs off to a 2 s retry and is shown as "not answering"; a zero-length reply to a never-empty message disables that stream as **unsupported** (no retry). Retries 0 for streams (as the controller does), 1 for one-shot configuration. Sampling bookkeeping per stream: monotonic timestamp of request and reply, sample interval, dropouts (timeouts), and epoch. No stream is polled without a visible module that needs it ("no hidden polling").

---

## 7. 3D altitude visualization architecture (design only)

**Existing viewer (REPO).** Units are abstract (`ARM = 2.1` units from centre to motor, `scene-spec.js:7`; frame x right, y up, front -z). Camera: pure orbit math in `camera.js` (azimuth/polar/distance, polar 6 to 174 deg, distance 3.6 to 14) with a three.js `PerspectiveCamera(38, ..., near 0.1, far 80)` looking at a fixed point; rendering is on demand; public API `update(spec, att)`, `liveAttitude`, `getCamera/setCamera/resetCamera`, `zeroYaw`, `hitTest`, `destroy`; 3D loads lazily and falls back to a 2D SVG on failure or context loss. No metre scaling exists.

**Design.**
1. **Metric mode is an additive mode, not a rewrite:** the viewer gains `setScaleMode('schematic' | 'metric')` with default `schematic`; every existing caller and test keeps its behaviour. In metric mode the aircraft group is scaled by `diagonal_m / 4.2` (two opposite motors are 2 x ARM = 4.2 model units apart), so **1 world unit = 1 metre**.
2. **Geometry calibration:** the physical size is **not known to the app**. Add a per-aircraft "motor-to-motor diagonal (mm)" choice in the existing `uavzones.aircraftviz.v1` store (schema bump with defaults for old records, the existing sanitiser pattern). Until set, a clearly labelled assumed default is used (for example 225 mm, a 5-inch class) and the scale label reads "assumed size". Decision D-6 (section 10.3).
3. **Camera:** separate limits for metric mode (distance 0.4 to 12 m, near 0.01 m, far at least 600 m, polar and orbit unchanged in feel); the camera **follows the aircraft vertically** (target y = aircraft altitude) and the world grid is fixed. To avoid float precision loss and jitter at large altitudes the implementation keeps the **aircraft at the scene origin and moves the world** (grid and ruler offset = minus display altitude, computed in double precision), which is visually identical to a following camera. Orbit, zoom, reset, keyboard and pinch use the existing `camera.js` functions.
4. **World reference:** a fixed ground grid and vertical metre ruler with level of detail (0.1, 0.5, 1, 5, 10 m by visible range), labelled in metres; the altitude-zero plane drawn distinctively. **Zero is display-only** (stored as an offset applied to display and graph, never written to the FC).
5. **Data path:** the recorded series is the **raw MSP value (cm, integer) with timestamp, provenance tag and epoch**; the viewer receives a *display* altitude = raw minus zero offset, passed through a viewer-side critically damped follower (time constant 80 to 150 ms) that exists **only in the renderer**; metrics (median, spread, drift, jumps, return-to-baseline) are computed from the recorded series, never from the smoothed one (the backlog rule, tested by feeding the same series with smoothing on and off and asserting identical metrics).
6. **Graph:** a live strip chart of the recorded altitude (unsmoothed), a second trace for GPS altitude when provenance classification is available, gap breaks at interruptions and jumps, incremental redraw (no page re-render, so scroll and focus survive).
7. **Stale / unavailable / discontinuous:** age > 1 s: "stale" badge, aircraft and world freeze (no extrapolation); no source (no BARO/GPS bits, or an exact-zero plateau): aircraft at zero, graph empty, explicit "No altitude source" message; calibrating plateau: "may still be calibrating"; provenance change or jump: **snap** the follower (no animated flight across 100 m), break the graph line, mark the event, offer "Set zero here". Armed: refuse the test.
8. **Preserved behaviours:** the existing 3D attitude mode (orbit, zoom, Reset view, keyboard, on-demand rendering, motor selection, labels) is unchanged in `schematic` mode; the 2D fallback keeps working, and in metric mode shows a **vertical strip diagram** (aircraft marker on a metre ruler) instead of nothing; `prefers-reduced-motion` disables the follower animation (values step).
9. **Which estimate it is, per firmware:** identical logic in 4.5.0 to 4.5.5 and 2025.12.5 (table in 3.4). It is **never "barometric altitude"**: it is "reported altitude estimate", labelled "barometer (relative)" only when disarmed, no fix, BARO present, and "GPS MSL (likely)" when it matches the GPS altitude. Custom firmware: unknown, labelled "estimate".

---

## 8. Safety and privacy boundaries

**Safety (unchanged and restated):** no new write path; the allowlist additions required later (section 11) are all pure reads; `Transport.write()` stays the last gate; the coordinator is a new consumer of the existing `ReadOnlySession`, not a second command API; motor authorisation, firmware allowlist, stop proof, watchdog, recovery and `NEW_SESSION` are not touched; no UI text may claim sensor health, safe to fly, GPS Rescue readiness, certification or a definitive diagnosis (existing rule); processed values are never called raw health; "no data / unsupported / not reported" are never shown as pass or fail; read-only modules refuse to run armed. Reading a message cannot arm or disarm (no reviewed read message sets state), and all added reads are `out` messages in `msp_protocol.h`.

**Privacy:** no raw FC UID (not read, existing), no SPI receiver id, no ELRS UID or model id, no transmitter or binding identifiers, no absolute GPS coordinates or MSL altitude in storage by default (relative displacement from the first valid fix in metres, and altitude relative to the zero baseline), an optional "keep coordinates" choice is **not** proposed; GPS values on screen are not sent anywhere; nothing leaves the browser (existing `aircraft-diag-privacy` suite is extended). GPS lat/lon in the live view is shown only with `fix = 1` and only as a relative 2D scatter; the home distance is not stored. Local storage is bounded and visible in the Privacy panel (section 10, risk R-7).

---

## 9. Proposed test fixtures and decoder test cases

Frames below were generated by a throw-away script (Phase 0 scratchpad, not committed) from independent field descriptions and **parsed with the existing `MspParser`** (all frame types accepted, the bad checksum rejected, the request echo rejected). Values are synthetic (no real aircraft, coordinates or identifiers). Phase 2/3 tests should regenerate them with an in-test encoder and assert both frame bytes and decoded values; the hex is given so the layout can be reviewed without running anything.

| Id | Message and meaning | Frame (hex) | Expected decode / verdict |
|---|---|---|---|
| F-IMU-1 | `MSP_RAW_IMU` level | `24 4d 3e 12 66 f4 ff 05 00 fe 07 01 00 fe ff 00 00 00 00 00 00 00 00 83` | acc (-12, 5, 2046), gyro (1, -2, 0), mag 0 |
| F-IMU-2 | all zero | `24 4d 3e 12 66` + 18 x `00` + `74` | decodes; presentation gated on STATUS_EX ACC bit |
| F-IMU-3 | 17 bytes | `24 4d 3e 11 66` + 17 x `01` + `76` | `short-payload` |
| F-ALT-1 | `MSP_ALTITUDE` | `24 4d 3e 06 6d db ff ff ff 00 00 4f` | -37 cm, vario 0 |
| F-ALT-2 | GPS-ASL case | `24 4d 3e 06 6d f3 05 00 00 0c 00 91` | 1523 cm, 12 cm/s |
| F-ALT-3 | sign check | `24 4d 3e 06 6d c0 1d fe ff fb ff b3` | -123456 cm, -5 cm/s |
| F-GPS-1 | `MSP_RAW_GPS` fix | `24 4d 3e 12 6a 01 0c 15 cd 5b 07 4f 97 21 c5 0f 00 03 00 84 03 78 00 3e` | fix 1, 12 sats, lat 123456789, lon -987654321, 15 m, 3 cm/s, 90.0 deg, pDOP 120 |
| F-GPS-2 | no fix, stale coordinates | `24 4d 3e 12 6a 00 00 15 cd 5b 07 4f 97 21 c5 0f 00 00 00 00 00 0f 27 e7` | `fix` false: position fields flagged unusable |
| F-GPS-3 | 16 bytes, no pDOP | `24 4d 3e 10 6a 01 08 01 00 00 00 02 00 00 00 03 00 04 00 05 00 72` | pDOP null |
| F-GPS-4 | altitude clipped | `24 4d 3e 12 6a 01 09 01 00 00 00 02 00 00 00 00 00 00 00 00 00 96 00 e5` | altitude 0 = "<= 0 m" |
| F-GPS-5 | `MSP_COMP_GPS` | `24 4d 3e 05 6b 00 00 00 00 01 6f` | toggle 1; distance discarded |
| F-GPS-6 / 7 | `MSP_GPSSVINFO` | `24 4d 3e 09 a4 02 00 05 1f 26 01 0c 0b 1e 8b` / `24 4d 3e 01 a4 00 a5` | 2 channels / 0 channels (valid) |
| F-RC-1 | failsafe-substituted | `24 4d 3e 10 69 dc 05 dc 05 dc 05 75 03 e8 03 e8 03 e8 03 e8 03 d6` | 1500,1500,1500,885,1000 x4; with STATUS_EX bit 2 set = not live |
| F-RC-2 | live variation | `24 4d 3e 10 69 df 05 d9 05 dc 05 e8 03 e8 03 d0 07 e8 03 dc 05 43` | 1503,1497,1500,1000,1000,2000,1000,1500 |
| F-RC-3 | no receiver | `24 4d 3e 00 69 69` | 0 channels, valid |
| F-RC-4 | odd length | `24 4d 3e 07 69` + 7 x `00` + `6e` | rejected |
| F-MAP-1 | `MSP_RX_MAP` | `24 4d 3e 08 40 00 01 03 02 04 05 06 07 48` | AETR: roll 0, pitch 1, yaw 3, throttle 2 |
| F-RXC-1 / 2 | `MSP_RX_CONFIG` | 38-byte (4.5.x) / 39-byte (2025.12.5) frames: payload starts `09 6c 07 dc 05 1a 04 00 75 03 43 08 00 00 e2 04` then zeros; checksums `74` / `75` | provider 9, maxcheck 1900, midrc 1500, mincheck 1050, min 885, max 2115; the two tail identifiers never decoded |
| F-SER-1 | `MSP_CF_SERIAL_CONFIG` 4.5.x | `24 4d 3e 15 36 14 01 00 05 00 00 00 00 40 00 05 00 00 00 01 02 00 05 00 00 00 70` | ports 20 (MSP), 0 (serial RX), 1 (GPS) |
| F-SER-2 | 2025.12.5 ids | `24 4d 3e 0e 36 14 01 00 05 00 00 00 33 40 00 05 00 00 00 5e` | ports 20 and 51 (serial RX) |
| F-SER-3 | 17 bytes | `24 4d 3e 11 36` + 17 x `00` + `27` | rejected (not a multiple of 7) |
| F-BI-1 | `MSP_BUILD_INFO` with options | `24 4d 3e 20 05 44 65 63 20 20 32 20 32 30 32 36 31 32 3a 30 30 3a 30 30 61 62 63 64 65 66 30 01 10 07 10 1c 40 1d` | options 4097 (CRSF), 4103 (SBUS), 16412 (GPS) |
| F-BI-2 / 3 | no tail / odd tail | 26-byte frame (`... 7d`) / 27-byte frame | not reported / tail rejected |
| F-ST-1 | `MSP_STATUS_EX` | `24 4d 3e 18 96 7d 00 00 00 23 00 00 00 00 00 00 0a 00 03 00 00 1a 04 00 00 00 00 00 00 c7` | sensors 0x0023 (ACC, BARO, GYRO), arming-disable 0x4 (`RX_FAILSAFE`) |
| F-V2-1 / 2 | v2 `0x300A` response / request | `24 58 3e 00 0a 30 05 00 01 01 01 ff ff ce` / `24 58 3c 00 0a 30 00 00 f6` | not used in Phases 1 to 3; request must stay blocked by `isAllowedRequestFrame` (the parser reports the request as `unexpected-request-echo`) |
| F-ERR-1 | error frame | `24 4d 21 00 66 66` | `fc-rejected` |
| F-ERR-2 | unknown command | `24 4d 3e 00 6a 6a` | zero-length `>` reply to 106: **unsupported-by-build** |
| F-ERR-3 | bad checksum | F-IMU-1 shape with the last byte changed | `bad-checksum`, parser resyncs |

**Decoder and behaviour test cases (to be written in the phase that adds each decoder, written first and failing):** signed decoding (negative altitude, vario, accelerations, longitude); length gates and optional pDOP by length; fix-false coordinates and altitude-zero clipping are flagged, never shown as measurements; zero-length reply classification per message (never-empty versus legitimately empty); `RX_FAILSAFE` bit with substitute channel values (not live) versus the same channels with the bit clear and changing; provider enumeration by API (0, 15, 16); build-option tail parsing (absent, odd, unknown ids, API gate); serial-port identifiers 4.5.x versus 2025.12.5; arming-disable bit 25/28 versioning; altitude provenance classification (no sensor, baro, GPS, match tolerance, fix transition marks a discontinuity, jump marking, armed refusal); metrics identical with and without viewer smoothing; out-of-order and late replies dropped by epoch; session-level: busy skip, timeout, backoff, unsupported disables the stream, transport close mid-poll, no polling while motor-owned.

---

## 10. Risks, limitations and unresolved decisions

### 10.1 Mandatory blockers (must be closed before the named phase)

| Id | Blocker | Phase | Resolution |
|---|---|---|---|
| B-1 | Altitude provenance cannot be isolated when a GPS fix exists; the setting is unreadable | 2 | **Partially resolved** (D-1, refined): general Reported Altitude Monitor whenever altitude telemetry exists; the barometer-specific stability test only when barometric provenance is sufficiently established; ambiguous sources labelled honestly; source-switch discontinuities distinguished from physical change. The criteria for "sufficiently established" provenance are deliberately not defined yet: they are to be determined in Phase 2 from verified firmware behaviour and hardware evidence, not invented now |
| B-2 | Accelerometer and gyro scales unknown; "raw" is filtered | 2 | Decided (D-2): counts and derived statistics only; an HW check of the scales is still needed before any physical unit is claimed |
| B-3 | Coordinator handoff needs a decision between close/reopen (recommended) and an additive controller change | 1 | Decided (D-4): close/reopen through the existing Motor Bench controller; state machine and safety boundaries preserved |
| B-4 | `Transport`/`ReadOnlySession` lack listener removal and disposal; two sessions on one transport are unsafe | 1 | Additive changes in the preflight layer with tests (handoff P1-2); no motor file |
| B-5 | `fc-profile.js` provider table is wrong for API 1.46/1.47 | 3 | Version-keyed table plus tests (handoff P1-3 can be done earlier, it is read-only data) |
| B-6 | Compiled receiver support needs a `MSP_BUILD_INFO` tail decoder and per-version id table | 3 | Phase 3 decoder with the fixtures above |
| B-7 | New history record types must not share the v1 key (an older tab would delete them) | 4 | Separate versioned keys; Privacy panel updated (section 8) |
| B-8 | Hardware validation of every layout, scale, arming-flag bit and the close/reopen handoff | 2, 3 gate | Owner-run (backlog section 8): not done here |

### 10.2 Optional refinements

R-1 MSP v2 framing and `0x300A` (detected sensor ids) and `0x1009` (32-bit serial masks): only if v1 evidence proves insufficient. R-2 `MSP_SENSOR_CONFIG` (configured baro/acc hardware) as extra context. R-3 `MSP_GPSSVINFO` satellite-quality display. R-4 `MSP_RXFAIL_CONFIG` and `MSP_RSSI_CONFIG` to explain failsafe values. R-5 an additive `controller.adoptOpenTransport` if reopen latency or re-enumeration proves a problem. R-6 a derived gyro scale from a guided rotation integrated against attitude. R-7 history bounds and export controls (section 8). R-8 gate the existing attitude preview on the ACC bit (attitude without an accelerometer is not live). **Promoted into Phase 1 by the owner on 2026-12-02** (section 10.3, section 11 item P1-4).

### 10.3 Owner decision record (decided 2026-12-02)

All seven decisions are **approved**; D-1 is approved with a refinement. The table below keeps the original proposals; the authoritative outcome is the list that follows it. Approval of a decision does not authorize implementation, a deployment or a motor command.

**Outcomes (owner, 2026-12-02):**

- **D-1 Approved with refinement.** Keep a general **Reported Altitude Monitor** available whenever altitude telemetry exists. Permit a **barometer-specific stability test** only when the measurement's barometric provenance is sufficiently established. Label ambiguous sources honestly. Distinguish source-switch discontinuities (for example the jump when a GPS fix appears or goes, section 3.4) from physical altitude changes. This replaces the proposal below that the barometer test refuses to start whenever any fix exists; the exact provenance rule (what counts as "sufficiently established") is a Phase 2 design item and needs hardware evidence (B-1, B-8).
- **D-2 Approved.** Filtered IMU counts and derived statistics; no calibrated physical units (g, degrees per second) until hardware validation.
- **D-3 Approved.** Read-only diagnostic testing must not run while the FC is armed or while an active powered motor session exists.
- **D-4 Approved.** Close/reopen USB handoff through the existing Motor Bench controller; its state machine and safety boundaries are preserved.
- **D-5 Approved.** The existing Motor Bench disconnect procedure is required before returning to the hub. Phase 1 verifies that reconnecting through Web Serial works correctly across the supported browsers.
- **D-6 Approved.** Per-aircraft physical dimensions for the 3D scale, with an explicitly labelled assumed default.
- **D-7 Approved.** Diagnostic history stores only relative GPS displacement; no absolute coordinates or MSL altitude by default.

**Added to Phase 1 scope (owner, 2026-12-02), each with targeted regression tests:** (a) the receiver serial-provider mapping correction in `fc-profile.js` (handoff P1-3); (b) the accelerometer-presence check that gates the existing attitude preview (refinement R-8, section 10.2).

**Original proposals (kept for history):**

| Id | Decision | Recommendation |
|---|---|---|
| D-1 | How is altitude labelled: "reported altitude estimate" always, plus a provenance chip (barometer-relative, GPS-MSL likely, none), and the "barometer test" refuses to start while a fix exists (**superseded in part by the refinement above**) | Yes |
| D-2 | Accelerometer and gyro shown as counts with derived statistics (noise, offset, drift, 1 g derived), no degrees-per-second or g units until hardware validates a scale | Yes |
| D-3 | Read-only modules refuse to run while armed, and refuse while a powered motor session exists (structural) | Yes |
| D-4 | Handoff into the Motor Bench by close and reopen through the unchanged controller (recommended), versus an additive controller change | Close/reopen |
| D-5 | Leaving the Motor Bench for the hub requires disconnecting USB (existing user action), then the hub may reconnect without a new gesture | Yes |
| D-6 | Aircraft size for metric scaling: per-aircraft diagonal in mm with an "assumed size" default, stored in `uavzones.aircraftviz.v1` | Yes |
| D-7 | GPS history stores relative displacement only, no absolute coordinates or MSL altitude, with no opt-in | Yes |

### 10.4 Edge cases and recommendations

- **Firmware variants and custom builds:** only the two approved version/API groups are decoded; other API values are shown as "not verified" (existing fail-closed rule); build options, sensors and altitude semantics are **configured-or-reported, not proven**; a fork with the same API but changed payloads is undetectable: tail-length and length-gate checks catch some, nothing catches a same-length change (HW and the version gate are the only defence).
- **Missing barometer / GPS:** STATUS_EX bits decide presence; the unknown-command empty reply proves absence of compiled GPS support. "No GPS" is unavailable, not failed; "no fix" is not a hardware fault.
- **Unsupported raw messages:** none expected on the approved tags; on any other tag the empty-reply rule disables the stream.
- **Receiver protocol ambiguity:** three separate facts kept apart (configured, compiled by the option list where available, observed); SPI and custom protocols stay unknown for compilation.
- **Failsafe versus genuine input:** section 4.4; the guided input check must show the FC's `RX_FAILSAFE` verdict next to the channel bars and refuse to count held values.
- **MSP polling versus motor safety:** none by construction (section 5.2, rule 5); the firmware processes one command per serial task, so read-only traffic cannot starve the FC's flight tasks (low-priority serial task) but could delay a later stop reply: hence zero read traffic in `motor-owned`.
- **Shared USB lifecycle and backgrounding:** section 5.2; the hidden-tab behaviour for read modules is "interrupt, never resume silently".
- **History storage limits:** the v1 key allows 20 records and 1.5 MB per key; the new keys need their own caps (suggest 20 sensor/receiver records, decimated traces at most 600 points each, 1.5 MB per key), a quota-failure message and export-before-delete; localStorage is shared with the rest of the app.
- **Privacy of GPS:** section 8. **Compatibility with Motor Bench history:** untouched; the History view merges the two stores at read time; the main-app dashboard card keeps reading `latestSaved` of the v1 key.
- **Gaps in the analysis (honest list):** `msp_serial.c` differs inside 4.5.x; the NMEA fix path was not traced for every provider; the NAV-SAT versus SVINFO selection by u-blox version was not analysed; baro driver sample rates were not read; 2026.6.2 was only checked for message ids; none of this was run on hardware.

---

## 11. Phase 1 implementation handoff (documentation; the owner decided D-1 to D-7 on 2026-12-02, but Phase 1 itself still needs a separate start instruction)

Scope of Phase 1 (hub and shared USB coordinator, backlog section 4), in reviewable commits:

- **P1-1 Coordinator module** (new, outside `src/benchtest/`), states and leases per section 5.2, a scheduler that cannot call anything but `ReadOnlySession.request`, hub shell with four cards, History reachable disconnected, keeping `/motor-diagnostics/`, the flag semantics (`VITE_BENCH_PHASE3`), the dashboard card and `#history` deep link.
- **P1-2 Preflight-layer additions with tests:** `Transport` listener removal, `ReadOnlySession.dispose()` and an epoch-aware request wrapper; **no change** to `controller.js`, `state-machine.js`, `interlocks.js`, `motor-control.js` or `allowlist.js`.
- **P1-3 (can be a standalone read-only data fix; owner-confirmed in Phase 1, 2026-12-02):** version-keyed serial provider table in `fc-profile.js` (0 None, 15 Spektrum 1024, 16 MAVLink from API 1.47) with targeted regression tests (each id for API 1.46 and 1.47, unknown ids and unapproved API values stay "not verified").
- **P1-4 (owner-confirmed in Phase 1, 2026-12-02):** accelerometer-presence check (R-8): the existing attitude preview is shown as live only when `MSP_STATUS_EX` reports the accelerometer sensor bit; without it the preview says unavailable. Targeted regression tests (ACC bit set, clear, status not yet read, status lost mid-session). Read-only; no allowlist change.
- **Decision constraints on P1-1 (D-3 to D-5):** the coordinator refuses read-only modules while the FC is armed or a powered motor session exists; the Motor Bench is entered by close/reopen through the unchanged controller; leaving it requires its existing disconnect procedure; Phase 1 includes a tested reconnect through Web Serial (fake-port tests here; real-browser checks on the supported browsers are an owner-run item in the hardware gate).
- **Allowlist additions are NOT part of Phase 1.** Later phases add, each with its decoder, fixtures and the codec/allowlist tests: Phase 2: 102 `MSP_RAW_IMU`, 109 `MSP_ALTITUDE`, 106 `MSP_RAW_GPS`, 107 `MSP_COMP_GPS` (optionally 164). Phase 3: 105 `MSP_RC`, 64 `MSP_RX_MAP`, 54 `MSP_CF_SERIAL_CONFIG` (optionally 77, 50). No MSP v2 and no write id.
- **Phase 1 tests:** section 5.2 list; existing suites that must stay green: `preflight-*`, `bench-*`, `aircraft-*`, `fourway-*`, `motor-msp-compare-unit`, and browser `motor-diagnostics-ui`, `bench-lab`, `combined-ui`, `fourway-ui`, `preflight-lab`, `aircraft-diag-privacy`, `readiness-flow-ui`, `history-view-ui`, `aircraft-preview-ui`.
- **Hardware gate (owner):** an owner-run check list for the first real-FC session of Phases 2/3 (attitude/ACC gating, IMU counts and scale, altitude with and without a GPS fix and arming, baro calibration time, GPS fix/altitude clipping, receiver failsafe flag timing, build-option list contents, serial identifiers per tag, close/reopen handoff on the oldest and newest approved tags).

### Validation run for this report (2026-12-02, Windows, Node 24.19.0, no source changed, working tree clean before and after)

27 existing unit suites run one at a time (`node tests/<suite>.mjs`), all exit code 0: `preflight-codec-unit`, `preflight-session-unit`, `preflight-inventory-unit`, `preflight-readiness-unit`, `preflight-safety-unit`, `preflight-status-unit`, `motor-msp-compare-unit` (its real-source check is skipped without `MOTOR_COMPARE_CACHE`), `aircraft-msp-unit`, `aircraft-poll-unit`, `aircraft-preview-unit`, `aircraft-viz-unit`, `bench-machine-unit`, `bench-boundary-unit`, `bench-controller-unit`, `bench-safety-unit`, `bench-session-lifecycle-unit`, `bench-firmware-authorization-unit`, `bench-combined-unit`, `bench-electronics-unit`, `bench-findings-unit`, `bench-analysis-unit`, `bench-analysis-controller-unit`, `bench-fourway-unit`, `fourway-codec-unit`, `fourway-boundary-unit`, `fourway-static-unit`, `readiness-ui-unit`. Browser suites were not run (nothing under test changed). The fixtures were additionally parsed with the real `MspParser` as described in section 9.
