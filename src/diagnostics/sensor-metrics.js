// Aircraft diagnostics Phase 2: pure sensor metrics, provenance classification and conservative findings.
//
// Design rules:
//  - Pure math and classification only (no DOM, no storage, no network, no I/O).
//  - Metrics are ALWAYS computed from raw recorded MSP samples, never from visualization smoothing.
//  - Filtered/calibrated IMU counts are NEVER labelled raw ADC or converted into unverified g or deg/s units (D-2).
//  - General Reported Altitude Monitor is available whenever altitude telemetry exists; barometer-specific stability
//    verdicts are NOT issued when barometric provenance cannot be unambiguously established (D-1, blocker B-1).
//  - GPS coordinates are NEVER plotted or included in displacement metrics without a valid 3D fix (fix === true)
//    and fresh samples; absolute coordinates and MSL altitude are never persisted (D-7).
//  - Conservative evidence-based statuses only: never "healthy", "faulty", "passed", "safe to fly" or "GPS Rescue Ready".

export const FINDING_STATUS = Object.freeze({
  COMPLETED: 'observation-completed',
  VARIATION: 'variation-observed',
  REVIEW: 'review-recommended',
  INSUFFICIENT: 'insufficient-data',
  UNAVAILABLE: 'unavailable',
  SKIPPED: 'skipped',
  INTERRUPTED: 'interrupted',
});

export const FINDING_LABEL = Object.freeze({
  'observation-completed': 'Observation completed',
  'variation-observed': 'Variation observed',
  'review-recommended': 'Review recommended',
  'insufficient-data': 'Insufficient data',
  unavailable: 'Unavailable',
  skipped: 'Skipped',
  interrupted: 'Interrupted',
});

export const FRESH_WINDOW_MS = 1000;
export const ALTITUDE_JUMP_CM = 300; // 3.0 m consecutive jump threshold (Phase 0 sec 3.4)
export const GPS_ALT_MATCH_M = 1.5; // tolerance comparing MSP_ALTITUDE (cm) against uint16 truncated GPS MSL (m)

// ---------- basic deterministic statistics
export function mean(xs) {
  if (!xs.length) return null;
  let sum = 0;
  for (const x of xs) sum += x;
  return sum / xs.length;
}

export function stdDev(xs) {
  if (xs.length < 2) return xs.length === 1 ? 0 : null;
  const m = mean(xs);
  let acc = 0;
  for (const x of xs) { const d = x - m; acc += d * d; }
  return Math.sqrt(acc / xs.length);
}

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function percentile(xs, p) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

export function minMax(xs) {
  if (!xs.length) return { min: null, max: null, span: null };
  let min = xs[0], max = xs[0];
  for (const x of xs) { if (x < min) min = x; if (x > max) max = x; }
  return { min, max, span: max - min };
}

// Start-to-end drift comparing the first quarter mean to the last quarter mean (robust to single-sample noise).
export function quarterDrift(xs) {
  if (xs.length < 8) return null;
  const q = Math.max(2, Math.floor(xs.length / 4));
  const first = mean(xs.slice(0, q));
  const last = mean(xs.slice(xs.length - q));
  return last - first;
}

export function sampleQuality(samples, { nowMs = null, dropouts = 0, expectedGapMs = 250 } = {}) {
  const count = samples.length;
  if (count === 0) {
    return { count: 0, durationS: 0, effectiveHz: 0, dropouts, maxGapMs: 0, gapCount: 0, staleCount: 0, latestAgeMs: null, fresh: false };
  }
  let maxGapMs = 0, gapCount = 0, staleCount = 0;
  for (let i = 1; i < count; i++) {
    const dt = Math.max(0, samples[i].ts - samples[i - 1].ts);
    if (dt > maxGapMs) maxGapMs = dt;
    if (dt > expectedGapMs) gapCount++;
    if (dt > FRESH_WINDOW_MS) staleCount++;
  }
  const durationMs = Math.max(0, samples[count - 1].ts - samples[0].ts);
  const durationS = durationMs / 1000;
  const effectiveHz = durationMs > 0 && count > 1 ? ((count - 1) / durationS) : 0;
  const latestAgeMs = Number.isFinite(nowMs) ? Math.max(0, nowMs - samples[count - 1].ts) : 0;
  return {
    count,
    durationS: Math.round(durationS * 10) / 10,
    effectiveHz: Math.round(effectiveHz * 10) / 10,
    dropouts,
    maxGapMs: Math.round(maxGapMs),
    gapCount,
    staleCount,
    latestAgeMs: Math.round(latestAgeMs),
    fresh: latestAgeMs <= FRESH_WINDOW_MS,
  };
}

const r1 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const r2 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);

// ---------- 1. Accelerometer (filtered/calibrated counts + guided tilt checks)
export const TILT_STEPS = Object.freeze([
  { id: 'nose-down', label: 'Tilt nose down gently (~20–30°)', expectedAxis: 'pitchDeg', expectedSign: 1, minDeltaDeg: 10 },
  { id: 'nose-up', label: 'Tilt nose up gently (~20–30°)', expectedAxis: 'pitchDeg', expectedSign: -1, minDeltaDeg: 10 },
  { id: 'left-down', label: 'Tilt left side down gently (~20–30°)', expectedAxis: 'rollDeg', expectedSign: -1, minDeltaDeg: 10 },
  { id: 'right-down', label: 'Tilt right side down gently (~20–30°)', expectedAxis: 'rollDeg', expectedSign: 1, minDeltaDeg: 10 },
  { id: 'level', label: 'Return the aircraft flat and level', expectedAxis: 'level', expectedSign: 0, minDeltaDeg: 8 },
]);

export function evaluateTiltStep(stepDef, baselineAtt, currentAtt, baselineAcc, currentAcc, userConfirmed) {
  const hasAtt = !!(baselineAtt && currentAtt && Number.isFinite(currentAtt.rollDeg) && Number.isFinite(currentAtt.pitchDeg));
  const hasAcc = !!(baselineAcc && currentAcc && currentAcc.length === 3);
  const dPitch = hasAtt ? r1(currentAtt.pitchDeg - baselineAtt.pitchDeg) : null;
  const dRoll = hasAtt ? r1(currentAtt.rollDeg - baselineAtt.rollDeg) : null;
  const accDelta = hasAcc ? [0, 1, 2].map((i) => Math.round(currentAcc[i] - baselineAcc[i])) : null;

  let directional = 'missing-telemetry';
  if (!userConfirmed) {
    directional = 'unconfirmed';
  } else if (hasAtt) {
    if (stepDef.expectedAxis === 'level') {
      const residual = Math.max(Math.abs(currentAtt.pitchDeg - baselineAtt.pitchDeg), Math.abs(currentAtt.rollDeg - baselineAtt.rollDeg));
      directional = residual <= stepDef.minDeltaDeg ? 'consistent' : 'inconsistent';
    } else {
      const delta = stepDef.expectedAxis === 'pitchDeg' ? dPitch : dRoll;
      const other = stepDef.expectedAxis === 'pitchDeg' ? Math.abs(dRoll) : Math.abs(dPitch);
      directional = (delta * stepDef.expectedSign >= stepDef.minDeltaDeg && Math.abs(delta) >= other * 0.6) ? 'consistent' : 'inconsistent';
    }
  }
  return {
    id: stepDef.id,
    label: stepDef.label,
    userConfirmed: !!userConfirmed,
    directional,
    attitudeDeltaDeg: hasAtt ? { pitchDeg: dPitch, rollDeg: dRoll } : null,
    accCountDelta: accDelta,
  };
}

// samples: [{ ts, acc: [x, y, z] }]
export function analyzeAccelerometer(samples, { accPresent = true, tiltResults = [], dropouts = 0, nowMs = null, interrupted = false } = {}) {
  const limitations = [
    'MSP_RAW_IMU reports aligned, trim-corrected, low-pass filtered accelerometer counts — not raw ADC samples.',
    'The driver 1g count scale is not exposed over MSP, so values are reported in counts rather than calibrated g.',
    'Processed attitude (MSP_ATTITUDE) is fused from the IMU and is never treated as independent raw accelerometer health.',
  ];
  if (accPresent === false) {
    return {
      status: FINDING_STATUS.UNAVAILABLE,
      statusLabel: FINDING_LABEL[FINDING_STATUS.UNAVAILABLE],
      available: false,
      unit: 'filtered counts (unscaled)',
      quality: sampleQuality([], { dropouts }),
      axes: null,
      magnitudeMedianCounts: null,
      tiltResults,
      findings: ['MSP_STATUS_EX does not report an accelerometer on this flight controller.'],
      limitations,
    };
  }
  const quality = sampleQuality(samples, { nowMs, dropouts, expectedGapMs: 200 });
  if (interrupted && samples.length < 5) {
    return {
      status: FINDING_STATUS.INTERRUPTED,
      statusLabel: FINDING_LABEL[FINDING_STATUS.INTERRUPTED],
      available: true,
      unit: 'filtered counts (unscaled)',
      quality,
      axes: null,
      magnitudeMedianCounts: null,
      tiltResults,
      findings: ['Observation was interrupted before enough stationary samples were collected.'],
      limitations,
    };
  }
  if (samples.length < 10) {
    return {
      status: FINDING_STATUS.INSUFFICIENT,
      statusLabel: FINDING_LABEL[FINDING_STATUS.INSUFFICIENT],
      available: true,
      unit: 'filtered counts (unscaled)',
      quality,
      axes: null,
      magnitudeMedianCounts: null,
      tiltResults,
      findings: [`Only ${samples.length} stationary sample(s) collected; at least 10 are needed to summarise variation.`],
      limitations,
    };
  }

  const axes = ['x', 'y', 'z'].map((name, idx) => {
    const vals = samples.map((s) => s.acc[idx]);
    const mm = minMax(vals);
    return {
      axis: name,
      mean: r1(mean(vals)),
      stdDev: r1(stdDev(vals)),
      min: mm.min,
      max: mm.max,
      span: mm.span,
      drift: r1(quarterDrift(vals)),
    };
  });
  const mags = samples.map((s) => Math.hypot(s.acc[0], s.acc[1], s.acc[2]));
  const magnitudeMedianCounts = r1(median(mags));
  const magnitudeStdCounts = r1(stdDev(mags));
  const allZero = mags.every((m) => m === 0);

  const inconsistentTilts = tiltResults.filter((t) => t.directional === 'inconsistent');
  const confirmedTilts = tiltResults.filter((t) => t.userConfirmed);
  const maxAxisStd = Math.max(...axes.map((a) => a.stdDev || 0));
  const relNoise = magnitudeMedianCounts > 0 ? maxAxisStd / magnitudeMedianCounts : null;

  const findings = [];
  if (allZero) findings.push('All recorded accelerometer counts were 0 despite the sensor flag being set.');
  else findings.push(`Derived stationary vector magnitude: median ${magnitudeMedianCounts} counts (variation SD ${magnitudeStdCounts} counts).`);
  if (relNoise !== null && relNoise > 0.05) {
    findings.push(`Noticeable stationary count variation observed (max axis SD ${maxAxisStd} counts, ~${r1(relNoise * 100)}% of stationary magnitude).`);
  }
  if (inconsistentTilts.length > 0) {
    findings.push(`${inconsistentTilts.length} user-confirmed tilt step(s) did not match the expected reported attitude direction (${inconsistentTilts.map((t) => t.id).join(', ')}).`);
  } else if (confirmedTilts.length > 0) {
    findings.push(`${confirmedTilts.length} user-confirmed tilt step(s) matched the expected reported attitude direction.`);
  }
  if (quality.staleCount > 0 || quality.dropouts > 0) {
    findings.push(`Sampling quality: ${quality.dropouts} timeout dropout(s), ${quality.staleCount} gap(s) over 1 s.`);
  }

  let status = FINDING_STATUS.COMPLETED;
  if (interrupted) status = FINDING_STATUS.INTERRUPTED;
  else if (allZero || inconsistentTilts.length > 0) status = FINDING_STATUS.REVIEW;
  else if (relNoise !== null && relNoise > 0.05) status = FINDING_STATUS.VARIATION;

  return {
    status,
    statusLabel: FINDING_LABEL[status],
    available: true,
    unit: 'filtered counts (unscaled)',
    quality,
    axes,
    magnitudeMedianCounts,
    magnitudeStdCounts,
    tiltResults,
    findings,
    limitations,
  };
}

// ---------- 2. Gyroscope (filtered counts + guided rotation check)
// samples: [{ ts, gyro: [x, y, z] }]
export function analyzeGyroscope(samples, { gyroPresent = true, rotationCheck = null, dropouts = 0, nowMs = null, interrupted = false } = {}) {
  const limitations = [
    'MSP_RAW_IMU reports gyro counts after Betaflight\'s full filter chain (notches, low-pass, RPM filter), not raw unfiltered sensor samples.',
    'Degrees-per-second scaling is driver-dependent and unresolved without hardware validation, so values are reported strictly in filtered counts.',
    'Processed attitude changes (MSP_ATTITUDE) are shown separately from gyro counts because attitude is a fused estimate.',
  ];
  if (gyroPresent === false) {
    return {
      status: FINDING_STATUS.UNAVAILABLE,
      statusLabel: FINDING_LABEL[FINDING_STATUS.UNAVAILABLE],
      available: false,
      unit: 'filtered counts (unscaled)',
      quality: sampleQuality([], { dropouts }),
      axes: null,
      rotationCheck,
      findings: ['MSP_STATUS_EX does not report a gyroscope on this flight controller.'],
      limitations,
    };
  }
  const quality = sampleQuality(samples, { nowMs, dropouts, expectedGapMs: 200 });
  if (interrupted && samples.length < 5) {
    return {
      status: FINDING_STATUS.INTERRUPTED,
      statusLabel: FINDING_LABEL[FINDING_STATUS.INTERRUPTED],
      available: true,
      unit: 'filtered counts (unscaled)',
      quality,
      axes: null,
      rotationCheck,
      findings: ['Observation was interrupted before enough stationary gyro samples were collected.'],
      limitations,
    };
  }
  if (samples.length < 10) {
    return {
      status: FINDING_STATUS.INSUFFICIENT,
      statusLabel: FINDING_LABEL[FINDING_STATUS.INSUFFICIENT],
      available: true,
      unit: 'filtered counts (unscaled)',
      quality,
      axes: null,
      rotationCheck,
      findings: [`Only ${samples.length} stationary sample(s) collected; at least 10 are needed to summarise offset and variation.`],
      limitations,
    };
  }

  const axes = ['x', 'y', 'z'].map((name, idx) => {
    const vals = samples.map((s) => s.gyro[idx]);
    const mm = minMax(vals);
    return {
      axis: name,
      meanOffset: r1(mean(vals)),
      stdDev: r1(stdDev(vals)),
      min: mm.min,
      max: mm.max,
      span: mm.span,
      drift: r1(quarterDrift(vals)),
    };
  });
  const maxOffset = Math.max(...axes.map((a) => Math.abs(a.meanOffset || 0)));
  const maxStd = Math.max(...axes.map((a) => a.stdDev || 0));
  const maxDrift = Math.max(...axes.map((a) => Math.abs(a.drift || 0)));

  const findings = [];
  findings.push(`Stationary filtered gyro counts — max axis mean offset ${r1(maxOffset)} counts, max SD ${r1(maxStd)} counts.`);
  if (maxDrift >= 5) findings.push(`Stationary trend observed across the window (max axis shift ${r1(maxDrift)} counts).`);
  if (rotationCheck) {
    if (rotationCheck.userConfirmed) {
      findings.push(
        `User-confirmed rotation: peak filtered gyro excursion ${rotationCheck.peakGyroCounts} counts` +
        (rotationCheck.attitudeSpanDeg !== null ? `; separate processed attitude change ${r1(rotationCheck.attitudeSpanDeg)}°.` : '.')
      );
      if (rotationCheck.peakGyroCounts < 5) {
        findings.push('Little or no gyro count excursion was observed during the user-confirmed rotation.');
      }
    } else if (rotationCheck.skipped) {
      findings.push('Guided rotation check was skipped.');
    }
  }
  if (quality.staleCount > 0 || quality.dropouts > 0) {
    findings.push(`Sampling quality: ${quality.dropouts} timeout dropout(s), ${quality.staleCount} gap(s) over 1 s.`);
  }

  let status = FINDING_STATUS.COMPLETED;
  if (interrupted) status = FINDING_STATUS.INTERRUPTED;
  else if (rotationCheck && rotationCheck.userConfirmed && rotationCheck.peakGyroCounts < 5) status = FINDING_STATUS.REVIEW;
  else if (maxStd >= 15 || maxOffset >= 25 || maxDrift >= 10) status = FINDING_STATUS.VARIATION;

  return {
    status,
    statusLabel: FINDING_LABEL[status],
    available: true,
    unit: 'filtered counts (unscaled)',
    quality,
    axes,
    rotationCheck,
    findings,
    limitations,
  };
}

export function summarizeRotationSamples(gyroSamples, attSamples, { userConfirmed = false, skipped = false } = {}) {
  let peakGyroCounts = 0;
  for (const s of gyroSamples) {
    const m = Math.max(Math.abs(s.gyro[0]), Math.abs(s.gyro[1]), Math.abs(s.gyro[2]));
    if (m > peakGyroCounts) peakGyroCounts = m;
  }
  let attitudeSpanDeg = null;
  if (attSamples && attSamples.length >= 2) {
    const rolls = attSamples.map((a) => a.rollDeg);
    const pitches = attSamples.map((a) => a.pitchDeg);
    attitudeSpanDeg = Math.max(minMax(rolls).span, minMax(pitches).span);
  }
  return {
    userConfirmed: !!userConfirmed,
    skipped: !!skipped,
    gyroSampleCount: gyroSamples.length,
    peakGyroCounts,
    attitudeSpanDeg: r1(attitudeSpanDeg),
  };
}

// ---------- 3. Barometer & Reported Altitude (D-1 & Phase 0 Blocker B-1)
export const PROVENANCE = Object.freeze({
  NONE: 'none',
  LIKELY_GPS_MSL: 'likely-gps-msl',
  AMBIGUOUS_GPS_ACTIVE: 'ambiguous-gps-active',
  PROBABLE_BARO_CALIBRATING: 'probable-baro-calibrating',
  PROBABLE_BARO_RELATIVE: 'probable-baro-relative',
  UNKNOWN: 'unknown',
});

export const PROVENANCE_LABEL = Object.freeze({
  none: 'No altitude source reported',
  'likely-gps-msl': 'Likely GPS altitude (MSL)',
  'ambiguous-gps-active': 'Ambiguous source (GPS fix active)',
  'probable-baro-calibrating': 'Probable barometer (zero plateau / may be calibrating)',
  'probable-baro-relative': 'Probable relative barometer (altitude_source unreadable via MSP)',
  unknown: 'Unknown source',
});

// Classifies probable provenance of one MSP_ALTITUDE reading.
// Per Phase 0 Blocker B-1 and Owner Decision D-1: Betaflight's altitude_source config is not exposed via MSP,
// so barometer-only provenance is NOT assumed solely from a missing GPS fix without hardware/firmware verification.
export function classifyAltitudeProvenance({ sensors, gps = null, altitudeCm = 0, prevFix = null, pollsSinceFixChange = Infinity, prevAltCm = null, dtMs = null, zeroPlateauMs = 0 }) {
  if (!sensors || !sensors.known) {
    return {
      provenance: PROVENANCE.UNKNOWN,
      label: PROVENANCE_LABEL.unknown,
      barometerTestEligible: false,
      uncertainty: 'Sensor presence bits from MSP_STATUS_EX have not been read yet.',
      sourceSwitch: false,
      jump: false,
    };
  }
  const hasBaro = !!sensors.baro;
  const hasGps = !!sensors.gps;
  const hasFix = !!(gps && gps.fix);
  const fixChanged = prevFix !== null && prevFix !== hasFix;
  const sourceSwitch = fixChanged || pollsSinceFixChange <= 2;
  const jump = prevAltCm !== null && Number.isFinite(altitudeCm) && Math.abs(altitudeCm - prevAltCm) >= ALTITUDE_JUMP_CM && (dtMs === null || dtMs <= 1000);

  if (!hasBaro && !hasGps) {
    return {
      provenance: PROVENANCE.NONE,
      label: PROVENANCE_LABEL.none,
      barometerTestEligible: false,
      uncertainty: 'Neither a barometer nor a GPS sensor is reported in MSP_STATUS_EX.',
      sourceSwitch: false,
      jump: false,
    };
  }

  let provenance = PROVENANCE.UNKNOWN;
  let uncertainty = 'Betaflight does not expose raw barometric pressure or the altitude_source setting over standard MSP.';

  if (hasGps && hasFix) {
    const altM = altitudeCm / 100;
    const gpsM = gps && Number.isFinite(gps.altitudeM) ? gps.altitudeM : null;
    if (gpsM !== null && Math.abs(altM - gpsM) <= GPS_ALT_MATCH_M) {
      provenance = PROVENANCE.LIKELY_GPS_MSL;
      uncertainty = 'While disarmed with a 3D GPS fix, Betaflight defaults to reporting GPS altitude (MSL). Independent barometer altitude cannot be isolated.';
    } else {
      provenance = PROVENANCE.AMBIGUOUS_GPS_ACTIVE;
      uncertainty = 'A 3D GPS fix is active, yet reported altitude differs from GPS MSL (possible BARO_ONLY setting or truncation). Source cannot be confirmed over MSP.';
    }
  } else if (hasBaro) {
    if (altitudeCm === 0 && zeroPlateauMs >= 2000) {
      provenance = PROVENANCE.PROBABLE_BARO_CALIBRATING;
      uncertainty = 'Reported altitude is a constant 0 cm; the barometer may still be calibrating (~12.5 s after boot) or altitude_source may be GPS-only.';
    } else {
      provenance = PROVENANCE.PROBABLE_BARO_RELATIVE;
      uncertainty = 'Barometer is reported and no GPS fix is active, so MSP_ALTITUDE likely reflects relative barometer altitude; however, altitude_source is unreadable over MSP and hardware provenance verification (Phase 0 B-1) remains open.';
    }
  } else {
    // GPS present, no baro, no fix -> Betaflight returns exact 0
    provenance = PROVENANCE.NONE;
    uncertainty = 'No barometer is reported and GPS has no 3D fix, so MSP_ALTITUDE reports 0.';
  }

  return {
    provenance,
    label: PROVENANCE_LABEL[provenance],
    // B-1 conservative rule: do not declare barometer-specific stability test eligible when MSP cannot verify altitude_source
    barometerTestEligible: false,
    uncertainty,
    sourceSwitch,
    jump,
  };
}

// samples: [{ ts, altitudeCm, varioCmS, provenance, sourceSwitch, jump, gpsAltM }]
export function analyzeAltitude(samples, { sensors = null, heightExercise = null, dropouts = 0, nowMs = null, interrupted = false } = {}) {
  const limitations = [
    'Raw barometric pressure and independent barometer altitude are not exposed over standard MSP.',
    'MSP_ALTITUDE returns Betaflight\'s processed altitude estimate, which may switch between GPS MSL and relative barometer altitude while disarmed.',
    'Because Betaflight\'s altitude_source setting is unreadable via MSP (Phase 0 blocker B-1), a barometer-specific stability verdict is unavailable.',
  ];
  const barometerSpecificTest = {
    status: FINDING_STATUS.UNAVAILABLE,
    statusLabel: FINDING_LABEL[FINDING_STATUS.UNAVAILABLE],
    reason: 'Barometer-specific stability testing requires unambiguously verified barometric provenance. Standard MSP does not expose raw barometric pressure or the firmware altitude_source setting (Phase 0 blocker B-1), so only the general Reported Altitude Monitor is active.',
  };
  const hasAnySource = !sensors || !sensors.known || sensors.baro || sensors.gps;
  if (!hasAnySource) {
    return {
      status: FINDING_STATUS.UNAVAILABLE,
      statusLabel: FINDING_LABEL[FINDING_STATUS.UNAVAILABLE],
      available: false,
      unit: 'm (reported altitude estimate)',
      quality: sampleQuality([], { dropouts }),
      stats: null,
      barometerSpecificTest,
      heightExercise,
      findings: ['Neither a barometer nor a GPS sensor is reported by MSP_STATUS_EX.'],
      limitations,
    };
  }
  const quality = sampleQuality(samples, { nowMs, dropouts, expectedGapMs: 300 });
  if (interrupted && samples.length < 5) {
    return {
      status: FINDING_STATUS.INTERRUPTED,
      statusLabel: FINDING_LABEL[FINDING_STATUS.INTERRUPTED],
      available: true,
      unit: 'm (reported altitude estimate)',
      quality,
      stats: null,
      barometerSpecificTest,
      heightExercise,
      findings: ['Altitude observation was interrupted before enough samples were recorded.'],
      limitations,
    };
  }
  if (samples.length < 5) {
    return {
      status: FINDING_STATUS.INSUFFICIENT,
      statusLabel: FINDING_LABEL[FINDING_STATUS.INSUFFICIENT],
      available: true,
      unit: 'm (reported altitude estimate)',
      quality,
      stats: null,
      barometerSpecificTest,
      heightExercise,
      findings: [`Only ${samples.length} altitude sample(s) recorded; collect more samples before summarising.`],
      limitations,
    };
  }

  // Split into contiguous physical segments whenever a source switch or sudden jump occurs,
  // so GPS/baro discontinuities are NEVER conflated with physical aircraft movement!
  const sourceSwitches = samples.filter((s) => s.sourceSwitch).length;
  const jumps = samples.filter((s) => s.jump).length;
  const segments = [];
  let curSeg = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (i > 0 && (s.sourceSwitch || s.jump)) {
      if (curSeg.length) segments.push(curSeg);
      curSeg = [s];
    } else {
      curSeg.push(s);
    }
  }
  if (curSeg.length) segments.push(curSeg);
  // Longest continuous segment without discontinuities is used for stationary variation & drift
  const primarySeg = segments.reduce((a, b) => (b.length > a.length ? b : a), segments[0]);
  const segMeters = primarySeg.map((s) => s.altitudeCm / 100);
  const allMeters = samples.map((s) => s.altitudeCm / 100);
  const mm = minMax(segMeters);
  const medM = r2(median(segMeters));
  const sdM = r2(stdDev(segMeters));
  const driftM = r2(quarterDrift(segMeters));
  const allZero = allMeters.every((m) => m === 0);

  const provenanceCounts = {};
  for (const s of samples) {
    const k = s.provenance || PROVENANCE.UNKNOWN;
    provenanceCounts[k] = (provenanceCounts[k] || 0) + 1;
  }
  const dominantProvenance = Object.entries(provenanceCounts).sort((a, b) => b[1] - a[1])[0][0];

  const findings = [];
  if (allZero) {
    findings.push('Reported altitude stayed at 0.00 m throughout the window (barometer may still be calibrating or no active altitude source).');
  } else {
    findings.push(`Reported altitude estimate (${PROVENANCE_LABEL[dominantProvenance] || dominantProvenance}): median ${medM} m, variation SD ${sdM} m, span ${r2(mm.span)} m (computed on raw unsmoothed samples).`);
  }
  if (driftM !== null && Math.abs(driftM) >= 0.3) {
    findings.push(`Observed drift across the continuous segment: ${driftM > 0 ? '+' : ''}${driftM} m.`);
  }
  if (sourceSwitches > 0) {
    findings.push(`${sourceSwitches} sample(s) occurred across a GPS fix / probable source transition and were separated from physical movement statistics.`);
  }
  if (jumps > 0) {
    findings.push(`${jumps} sudden jump(s) (>= ${ALTITUDE_JUMP_CM / 100} m between consecutive samples) detected and separated from continuous variation.`);
  }
  if (heightExercise && heightExercise.completed) {
    findings.push(`Optional height-change exercise: observed rise ${heightExercise.riseM >= 0 ? '+' : ''}${heightExercise.riseM} m, return-to-baseline difference ${heightExercise.returnOffsetM >= 0 ? '+' : ''}${heightExercise.returnOffsetM} m.`);
  }

  let status = FINDING_STATUS.COMPLETED;
  if (interrupted) status = FINDING_STATUS.INTERRUPTED;
  else if (allZero || jumps > 0 || sourceSwitches > 0) status = FINDING_STATUS.REVIEW;
  else if ((sdM !== null && sdM >= 0.5) || (driftM !== null && Math.abs(driftM) >= 1.0)) status = FINDING_STATUS.VARIATION;

  return {
    status,
    statusLabel: FINDING_LABEL[status],
    available: true,
    unit: 'm (reported altitude estimate)',
    quality,
    stats: {
      medianM: medM,
      stdDevM: sdM,
      minM: r2(mm.min),
      maxM: r2(mm.max),
      spanM: r2(mm.span),
      driftM,
      jumps,
      sourceSwitches,
      segmentSamples: primarySeg.length,
      dominantProvenance,
      dominantProvenanceLabel: PROVENANCE_LABEL[dominantProvenance] || dominantProvenance,
      provenanceCounts,
      allZero,
    },
    barometerSpecificTest,
    heightExercise,
    findings,
    limitations,
  };
}

// Evaluates the optional 0.5–1 m raise/hold/lower exercise from raw recorded samples.
export function evaluateHeightExercise({ referenceCm, raisedSamples = [], loweredSamples = [], skipped = false } = {}) {
  if (skipped) return { completed: false, skipped: true, riseM: null, returnOffsetM: null, note: 'Optional height-change exercise was skipped.' };
  if (!Number.isFinite(referenceCm) || !raisedSamples.length || !loweredSamples.length) {
    return { completed: false, skipped: false, riseM: null, returnOffsetM: null, note: 'Not enough samples in the raised or lowered stages.' };
  }
  const raisedMedCm = median(raisedSamples.map((s) => s.altitudeCm));
  const loweredMedCm = median(loweredSamples.map((s) => s.altitudeCm));
  const riseM = r2((raisedMedCm - referenceCm) / 100);
  const returnOffsetM = r2((loweredMedCm - referenceCm) / 100);
  let note = 'Observed altitude change and return-to-baseline recorded without requiring exact agreement with hand-estimated movement.';
  if (riseM <= 0.05) note = 'Little upward altitude change was observed during the user-confirmed raise.';
  return {
    completed: true,
    skipped: false,
    referenceM: r2(referenceCm / 100),
    raisedMedianM: r2(raisedMedCm / 100),
    loweredMedianM: r2(loweredMedCm / 100),
    riseM,
    returnOffsetM,
    note,
  };
}

// ---------- 4. GPS (optional, relative displacement only; no absolute persistence; no Rescue verdict)
const METERS_PER_DEG_LAT = 111320;

export function projectRelativeMeters(originLatE7, originLonE7, latE7, lonE7) {
  const lat0 = originLatE7 / 1e7;
  const dLat = (latE7 - originLatE7) / 1e7;
  const dLon = (lonE7 - originLonE7) / 1e7;
  const northM = dLat * METERS_PER_DEG_LAT;
  const eastM = dLon * METERS_PER_DEG_LAT * Math.cos((lat0 * Math.PI) / 180);
  return { eastM: r2(eastM), northM: r2(northM), distM: r2(Math.hypot(eastM, northM)) };
}

// samples: [{ ts, fix, positionValid, numSat, latE7, lonE7, altitudeM, altitudeClipped, pdopCenti, updateToggle, freshUpdate }]
export function analyzeGps(samples, { gpsPresent = true, unsupported = false, dropouts = 0, nowMs = null, interrupted = false } = {}) {
  const limitations = [
    'GPS does not expose a navigation timestamp over MSP; freshness is inferred from the MSP_COMP_GPS toggle bit and changing values.',
    'Lack of a 3D fix indoors or under obstructed sky is normal and is not evidence of faulty GPS hardware.',
    'Absolute coordinates and MSL altitude are never persisted (relative displacement only).',
    'This observation never declares the aircraft GPS Rescue Ready.',
  ];
  if (gpsPresent === false || unsupported) {
    return {
      status: FINDING_STATUS.UNAVAILABLE,
      statusLabel: FINDING_LABEL[FINDING_STATUS.UNAVAILABLE],
      available: false,
      unit: 'm (relative horizontal displacement)',
      quality: sampleQuality([], { dropouts }),
      stats: null,
      relativePoints: [],
      findings: [unsupported ? 'GPS messages returned an empty reply (GPS support not compiled into this firmware build).' : 'MSP_STATUS_EX does not report a GPS receiver.'],
      limitations,
    };
  }
  const quality = sampleQuality(samples, { nowMs, dropouts, expectedGapMs: 500 });
  if (interrupted && samples.length === 0) {
    return {
      status: FINDING_STATUS.INTERRUPTED,
      statusLabel: FINDING_LABEL[FINDING_STATUS.INTERRUPTED],
      available: true,
      unit: 'm (relative horizontal displacement)',
      quality,
      stats: null,
      relativePoints: [],
      findings: ['GPS observation was interrupted before samples were recorded.'],
      limitations,
    };
  }
  if (samples.length === 0) {
    return {
      status: FINDING_STATUS.INSUFFICIENT,
      statusLabel: FINDING_LABEL[FINDING_STATUS.INSUFFICIENT],
      available: true,
      unit: 'm (relative horizontal displacement)',
      quality,
      stats: null,
      relativePoints: [],
      findings: ['No GPS samples were recorded.'],
      limitations,
    };
  }

  const sats = samples.map((s) => s.numSat);
  const satMM = minMax(sats);
  // Only samples with a valid 3D fix and non-stale flag are plotted or used for displacement
  const validFixSamples = samples.filter((s) => s.fix === true && s.positionValid === true && !s.stale);
  const noUpdateCount = samples.filter((s) => s.freshUpdate === false).length;
  const pdops = samples.map((s) => s.pdopCenti).filter((v) => Number.isFinite(v));

  let relativePoints = [];
  let dispStats = null;
  let relAltStats = null;
  let anyClippedAlt = false;

  if (validFixSamples.length > 0) {
    const origin = validFixSamples[0];
    relativePoints = validFixSamples.map((s) => {
      const p = projectRelativeMeters(origin.latE7, origin.lonE7, s.latE7, s.lonE7);
      return { ts: s.ts, eastM: p.eastM, northM: p.northM, distM: p.distM, numSat: s.numSat, relAltM: s.altitudeM - origin.altitudeM };
    });
    const dists = relativePoints.map((p) => p.distM);
    const relAlts = relativePoints.map((p) => p.relAltM);
    anyClippedAlt = validFixSamples.some((s) => s.altitudeClipped);
    dispStats = {
      medianM: r2(median(dists)),
      p95M: r2(percentile(dists, 95)),
      maxM: r2(minMax(dists).max),
      latestM: relativePoints[relativePoints.length - 1].distM,
    };
    const altMM = minMax(relAlts);
    relAltStats = {
      spanM: r1(altMM.span),
      stdDevM: r1(stdDev(relAlts)),
      clippedObserved: anyClippedAlt,
    };
  }

  const latest = samples[samples.length - 1];
  const findings = [];
  if (validFixSamples.length === 0) {
    findings.push(`No valid 3D GPS fix was observed during the session (satellites seen: ${satMM.min}–${satMM.max}). No coordinates were plotted. Indoors this is expected and does not indicate a hardware fault.`);
  } else {
    findings.push(`3D fix observed in ${validFixSamples.length} of ${samples.length} sample(s); satellites used: ${satMM.min}–${satMM.max} (latest ${latest.numSat}).`);
    findings.push(`Relative horizontal displacement from first valid fix: median ${dispStats.medianM} m, 95th percentile ${dispStats.p95M} m, max ${dispStats.maxM} m.`);
    if (anyClippedAlt) findings.push('GPS altitude read 0 m on one or more samples (MSP uint16 clips sea-level/below-sea-level altitude to 0 m).');
  }
  if (noUpdateCount > 0) {
    findings.push(`${noUpdateCount} sample(s) showed no new GPS update toggle between nav intervals.`);
  }

  let status = FINDING_STATUS.COMPLETED;
  if (interrupted) status = FINDING_STATUS.INTERRUPTED;
  else if (validFixSamples.length === 0) status = FINDING_STATUS.INSUFFICIENT;
  else if (dispStats.p95M >= 15) status = FINDING_STATUS.VARIATION;

  return {
    status,
    statusLabel: FINDING_LABEL[status],
    available: true,
    unit: 'm (relative horizontal displacement)',
    quality,
    stats: {
      totalSamples: samples.length,
      validFixSamples: validFixSamples.length,
      latestFix: latest.fix === true,
      latestSat: latest.numSat,
      minSat: satMM.min,
      maxSat: satMM.max,
      latestPdop: pdops.length ? r2(pdops[pdops.length - 1] / 100) : null,
      noUpdateCount,
      displacement: dispStats,
      relativeAltitude: relAltStats,
    },
    relativePoints,
    findings,
    limitations,
  };
}
