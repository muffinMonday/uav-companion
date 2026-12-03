// Motor diagnostics, Phase 1: scripted comparison of Betaflight source across candidate tags.
// READ-ONLY: it only downloads public source files over HTTPS and writes a report. It never touches hardware.
//
//   node scripts/motor-msp-compare.mjs [--cache <dir>] [--out <file.md>] [--json <file.json>]
//
// Every fact is labelled:
//   VERIFIED-SOURCE    extracted from the tagged source text by this script (not run on hardware)
//   HARDWARE-DEPENDENT depends on the build target or a real board; cannot be settled from source
//   UNRESOLVED         not found in source by this script, or ambiguous; needs a person or a hardware check
//
// The extraction is textual (regular expressions over C source). It is a screening tool: a human still reads
// the cited lines before a row is promoted to supported (backlog section 19).
import fs from 'node:fs';
import path from 'node:path';

const REF = 'https://raw.githubusercontent.com/betaflight/betaflight';
export const TAGS = ['4.3.2', '4.4.3', '4.5.0', '4.5.1', '4.5.2', '4.5.3', '4.5.4', '4.5.5', '2025.12.5', '2026.6.2'];
export const REFERENCE_MASTER = '09b90997'; // master at Phase 0 (2026-11-15); informational only, never supported

const FILES = {
  protocol: 'src/main/msp/msp_protocol.h',
  msp: 'src/main/msp/msp.c',
  bbH: 'src/main/blackbox/blackbox.h',
  bbDefs: 'src/main/blackbox/blackbox_fielddefs.h',
  bbC: 'src/main/blackbox/blackbox.c',
  settings: 'src/main/cli/settings.c',
  motorH: 'src/main/drivers/motor.h',
  pwmH: 'src/main/drivers/pwm_output.h',
  motorTypes: 'src/main/drivers/motor_types.h', // the protocol enum moved here in newer tags
  rcModes: 'src/main/fc/rc_modes.h',
  common: 'src/main/target/common_post.h',
  rxH: 'src/main/rx/rx.h', // PWM_RANGE_MIN / PWM_RANGE_MAX: the external 1000..2000 scale of MSP_SET_MOTOR
  dshotH: 'src/main/drivers/dshot.h', // DSHOT_MIN_THROTTLE / DSHOT_MAX_THROTTLE
  dshotC: 'src/main/drivers/dshot.c', // dshotConvertFromExternal: external 1000 -> DSHOT_CMD_MOTOR_STOP (non-3D)
  motorC: 'src/main/drivers/motor.c', // motorConvertFromExternal dispatch
  // where the DShot motor device registers dshotConvertFromExternal as its convertExternalToMotor (the file moved between tags)
  dpwmC: ['src/main/drivers/dshot_dpwm.c', 'src/platform/common/stm32/dshot_dpwm.c', 'src/platform/common/dshot_dpwm.c'],
};

// Messages the readiness inventory needs (read-only). MSP_SET_MOTOR is listed only to prove it is excluded here.
export const MESSAGES = ['MSP_API_VERSION', 'MSP_FC_VARIANT', 'MSP_FC_VERSION', 'MSP_BOARD_INFO', 'MSP_UID', 'MSP_FEATURE_CONFIG',
  'MSP_MOTOR_CONFIG', 'MSP_ADVANCED_CONFIG', 'MSP_ANALOG', 'MSP_BLACKBOX_CONFIG', 'MSP_MOTOR_TELEMETRY',
  'MSP_MOTOR', 'MSP_STATUS_EX', 'MSP_MOTOR_3D_CONFIG', 'MSP_DATAFLASH_SUMMARY', 'MSP_SDCARD_SUMMARY', 'MSP_BOXIDS'];
const LAYOUT_MESSAGES = ['MSP_FC_VERSION', 'MSP_MOTOR_CONFIG', 'MSP_ADVANCED_CONFIG', 'MSP_ANALOG', 'MSP_BLACKBOX_CONFIG', 'MSP_MOTOR_TELEMETRY', 'MSP_MOTOR'];

const SIZES = { sbufWriteU8: 1, sbufWriteU16: 2, sbufWriteU32: 4, sbufWriteU16BigEndian: 2, sbufWritePString: null, sbufWriteString: null, sbufWriteData: null };

export async function getFile(tag, key, cacheDir) {
  const rels = [].concat(FILES[key]);
  const f = path.join(cacheDir, `${tag}__${key}.txt`);
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
  let text = null, status = 0;
  for (const rel of rels) { // the first path that exists in this tag wins; a file that moved is tried at each known location
    const res = await fetch(`${REF}/${tag}/${rel}`);
    status = res.status;
    if (res.ok) { text = await res.text(); break; }
  }
  fs.writeFileSync(f, text ?? `__MISSING__ ${status}`);
  return text;
}
const read = (t) => (t && !t.startsWith('__MISSING__') ? t : null);

export function apiVersion(protocolText) {
  const g = (n) => protocolText?.match(new RegExp(`#define\\s+${n}\\s+(\\d+)`))?.[1];
  const major = g('API_VERSION_MAJOR'), minor = g('API_VERSION_MINOR');
  return major != null && minor != null ? `${major}.${minor}` : null;
}

export function messageId(protocolText, name) {
  const m = protocolText?.match(new RegExp(`#define\\s+${name}\\s+(\\d+)`));
  return m ? Number(m[1]) : null;
}

// Body of `case NAME:` at 4-space indent inside the first function that has it, up to the next top-level case.
export function caseBlock(src, name) {
  if (!src) return null;
  const re = new RegExp(`^    case ${name}\\s*:[^\\n]*\\n`, 'm');
  const m = re.exec(src);
  if (!m) return null;
  const rest = src.slice(m.index + m[0].length);
  // a block ends at the next top-level case label; preprocessor lines inside it are handled by layout()
  const nextCase = rest.search(/^    (case MSP\w*\s*:|default:)/m);
  return { start: m.index, text: rest.slice(0, nextCase < 0 ? rest.length : nextCase) };
}

// Walk a block: keep the first branch of #if/#ifdef (the feature-enabled one), drop #else..#endif.
export function layout(blockText) {
  if (!blockText) return null;
  const fields = [];
  let gate = 'base';
  const stack = []; // entries: { skipping: bool }
  const skipping = () => stack.some((s) => s.skipping);
  for (const line of blockText.split('\n')) {
    const t = line.trim();
    if (/^#\s*if/.test(t)) { stack.push({ skipping: false }); continue; }
    if (/^#\s*else|^#\s*elif/.test(t)) { if (stack.length) stack[stack.length - 1].skipping = true; continue; }
    if (/^#\s*endif/.test(t)) { stack.pop(); continue; }
    if (skipping()) continue;
    const g = t.match(/API(?:\s+version)?\s*(1\.\d+)/i);
    if (g && !/sbufWrite/.test(t)) gate = g[1];
    const w = t.match(/^(sbufWriteU8|sbufWriteU16BigEndian|sbufWriteU16|sbufWriteU32|sbufWritePString)\(dst,\s*(.*)\);\s*(\/\/\s*(.*))?$/);
    if (w) {
      const gm = t.match(/(?:API|Added in MSP API)\s*(1\.\d+)/i);
      fields.push({ type: w[1].replace('sbufWrite', ''), bytes: SIZES[w[1]], expr: w[2].slice(0, 90), note: (w[4] || '').slice(0, 80), gate: gm ? gm[1] : gate });
    }
    // loops of writes make the size data-dependent; record the marker, do not guess
    if (/^for\s*\(/.test(t)) fields.push({ type: 'LOOP', bytes: null, expr: t.slice(0, 90), note: 'size depends on a loop', gate });
  }
  return fields;
}

export function enumValues(src, startRe, stopRe) {
  if (!src) return null;
  const m = startRe.exec(src);
  if (!m) return null;
  const body = src.slice(m.index);
  const end = body.search(stopRe || /^\s*\}/m); // default: the enum's closing brace
  const text = end < 0 ? body : body.slice(0, end);
  const out = []; let v = -1;
  for (const raw of text.split('\n')) {
    const mm = raw.trim().match(/^([A-Z][A-Z0-9_]+)\s*(?:=\s*([^,/]+?))?\s*,?\s*(?:\/\/.*|\/\*.*)?$/);
    if (!mm || /^(typedef|enum)/.test(raw.trim())) continue;
    if (mm[2] != null) {
      const n = Number(String(mm[2]).trim().replace(/^\(?\s*1\s*<<\s*(\d+)\s*\)?$/, (_, b) => String(2 ** b)));
      v = Number.isFinite(n) ? n : v + 1;
    } else v += 1;
    out.push({ name: mm[1], value: v });
  }
  return out;
}

export async function collect(tag, cacheDir) {
  const f = {};
  for (const k of Object.keys(FILES)) f[k] = read(await getFile(tag, k, cacheDir));
  const r = { tag, files: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v != null])) };
  r.api = apiVersion(f.protocol);
  r.ids = Object.fromEntries(MESSAGES.concat(['MSP_SET_MOTOR']).map((n) => [n, messageId(f.protocol, n)]));
  r.layouts = {};
  for (const n of LAYOUT_MESSAGES) {
    const b = caseBlock(f.msp, n);
    r.layouts[n] = b ? layout(b.text) : null;
  }
  // Blackbox field-select enum lives in blackbox_fielddefs.h or blackbox.h depending on the tag.
  const fieldSrc = [f.bbDefs, f.bbH].filter(Boolean).join('\n');
  r.fieldMask = enumValues(fieldSrc, /^\s*FLIGHT_LOG_FIELD_SELECT_PID\b/m, null);
  r.bbMode = enumValues(f.bbH, /^\s*BLACKBOX_MODE_NORMAL\b/m, null);
  r.bbModeCli = f.settings ? (f.settings.match(/lookupTableBlackboxMode\[\]\s*=\s*\{([^}]*)\}/)?.[1].replace(/\s+/g, ' ').trim() ?? null) : null;
  r.bbModeCliSetting = f.settings ? /"blackbox_mode"/.test(f.settings) : null;
  r.motorTestMode = f.bbC ? /BLACKBOX_MODE_MOTOR_TEST/.test(f.bbC) : null;
  r.gyroUnfilt = f.bbC ? /gyroUnfilt/.test(f.bbC) : null;
  r.maskIsShift = f.bbC ? /fields_disabled_mask\s*&\s*\(1\s*<<\s*\w+\)\s*\)\s*==\s*0/.test(f.bbC) : null;
  r.fieldsDisabledMaskInMsp = f.msp ? /fields_disabled_mask/.test(f.msp) : null;
  r.dshotStatsUndef = f.common ? (f.common.match(/#undef USE_DSHOT_TELEMETRY_STATS/g) || []).length : null;
  const proto = enumValues([f.motorTypes, f.motorH, f.pwmH].filter(Boolean).join('\n'), /^\s*(PWM_TYPE_STANDARD|MOTOR_PROTOCOL_PWM)\b/m, null);
  r.motorProtocol = proto;
  r.armBoxId = f.rcModes ? (f.rcModes.match(/PERMANENT_ID_BOXARM\s*=\s*(\d+)/)?.[1] ?? null) : null;
  r.setMotorWritesMotorDisarmed = f.msp ? /case MSP_SET_MOTOR:[\s\S]{0,400}motor_disarmed/.test(f.msp) : null;
  // External stop semantics (firmware authorization rule): MSP_SET_MOTOR stores motorConvertFromExternal(value) into motor_disarmed[];
  // for DShot, external PWM_RANGE_MIN (1000) outside 3D mode is DSHOT_CMD_MOTOR_STOP and 1001..2000 map to DSHOT_MIN_THROTTLE..DSHOT_MAX_THROTTLE.
  const defNum = (src, n) => { const m = src?.match(new RegExp(`#define\\s+${n}\\s+\\(?(\\d+)\\)?`)); return m ? Number(m[1]) : null; };
  r.pwmRange = { min: defNum(f.rxH, 'PWM_RANGE_MIN'), max: defNum(f.rxH, 'PWM_RANGE_MAX') };
  r.dshotThrottle = { min: defNum(f.dshotH, 'DSHOT_MIN_THROTTLE'), max: defNum(f.dshotH, 'DSHOT_MAX_THROTTLE') };
  r.setMotorConvertsExternal = f.msp ? /case MSP_SET_MOTOR:[\s\S]{0,300}motor_disarmed\[i\]\s*=\s*motorConvertFromExternal\(sbufReadU16\(src\)\)/.test(f.msp) : null;
  r.motorConvertDispatch = f.motorC ? /motorConvertFromExternal\(uint16_t externalValue\)\s*\{\s*return motorDevice(?:->|\.)vTable(?:->|\.)convertExternalToMotor\(externalValue\)/.test(f.motorC) : null;
  r.dshotDeviceUsesConverter = f.dpwmC ? /\.convertExternalToMotor\s*=\s*dshotConvertFromExternal\s*,/.test(f.dpwmC) : null;
  // Two source shapes: scaleRangef(...) written inline (4.5.x, 2025.12.5) or the same scale in a DEFINE_SCALE_FN helper (2026.6.2). The helper form
  // only counts when its definition carries exactly the (PWM_RANGE_MIN + 1 .. PWM_RANGE_MAX) -> (DSHOT_MIN_THROTTLE .. DSHOT_MAX_THROTTLE) scale.
  const stopInline = f.dshotC ? /externalValue\s*==\s*PWM_RANGE_MIN\)\s*\?\s*DSHOT_CMD_MOTOR_STOP\s*:\s*scaleRangef\(externalValue,\s*PWM_RANGE_MIN \+ 1,\s*PWM_RANGE_MAX,\s*DSHOT_MIN_THROTTLE,\s*DSHOT_MAX_THROTTLE\)/.test(f.dshotC) : null;
  const helper = f.dshotC ? /DEFINE_SCALE_FN\(\s*(\w+)\s*,\s*PWM_RANGE_MIN \+ 1\s*,\s*PWM_RANGE_MAX\s*,\s*DSHOT_MIN_THROTTLE\s*,\s*DSHOT_MAX_THROTTLE\s*\)/.exec(f.dshotC) : null;
  const stopViaHelper = !!(helper && new RegExp(`externalValue\\s*==\\s*PWM_RANGE_MIN\\)\\s*\\?\\s*DSHOT_CMD_MOTOR_STOP\\s*:\\s*${helper[1]}\\(externalValue\\)`).test(f.dshotC));
  r.externalMinIsMotorStop = f.dshotC ? !!(stopInline || stopViaHelper) : null;
  r.threeDStopIsMiddle = f.dshotC ? /FEATURE_3D[\s\S]{0,200}externalValue\s*==\s*PWM_RANGE_MIDDLE\)\s*\{\s*motorValue\s*=\s*DSHOT_CMD_MOTOR_STOP/.test(f.dshotC) : null;
  return r;
}

const bytesOf = (fs_) => (fs_ && !fs_.some((x) => x.bytes == null) ? fs_.reduce((a, x) => a + x.bytes, 0) : null);
const sig = (fs_) => (fs_ ? fs_.map((x) => `${x.type}:${x.expr.replace(/\s+/g, '')}`).join('|') : null);

export function compare(results) {
  const diffs = [];
  for (const m of LAYOUT_MESSAGES) {
    const base = results[0];
    for (const r of results.slice(1)) {
      if (sig(r.layouts[m]) !== sig(base.layouts[m])) diffs.push({ message: m, from: base.tag, to: r.tag, bytesFrom: bytesOf(base.layouts[m]), bytesTo: bytesOf(r.layouts[m]) });
    }
  }
  return diffs;
}

function md(results) {
  const L = [];
  const tags = results.map((r) => r.tag);
  L.push('# Motor Diagnostics: MSP and Blackbox comparison across candidate Betaflight tags', '');
  L.push('**Generated by** `scripts/motor-msp-compare.mjs` (Phase 1, read-only; it downloads public source and sends nothing to any aircraft). **Backlog:** [section 19](backlogs/in-progress/UAV_COMPANION_AUTOMATED_MOTOR_DIAGNOSTICS_BACKLOG.md).', '');
  L.push('Labels: **VERIFIED-SOURCE** = extracted from the tagged source text (not run on hardware); **HARDWARE-DEPENDENT** = depends on target or board; **UNRESOLVED** = not settled by this script. Extraction is textual and a person still reads the cited code before a row is promoted.', '');
  L.push(`Tags: ${tags.join(', ')}. Diagnostic-table candidates: 4.5.0 to 4.5.5, 2025.12.5, 2026.6.2 (4.5.0 to 4.5.5, 2025.12.5 and 2026.6.2 are approved for motor tests, section 8). 4.3.2 and 4.4.3 are compared as unsupported references. Reference master \`${REFERENCE_MASTER}\` is not part of this run unless listed.`, '');

  L.push('## Key findings (computed)', '');
  const bit = (r, n) => r.fieldMask?.find((x) => x.name === `FLIGHT_LOG_FIELD_SELECT_${n}`)?.value ?? '-';
  L.push('| Tag | API | GYRO bit | MOTOR bit | RPM bit | GYROUNFILT bit | Mask in `MSP_BLACKBOX_CONFIG` | Dedicated gyroUnfilt |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of results) L.push(`| ${r.tag} | ${r.api} | ${bit(r, 'GYRO')} | ${bit(r, 'MOTOR')} | ${bit(r, 'RPM')} | ${bit(r, 'GYROUNFILT')} | ${r.fieldsDisabledMaskInMsp ? 'yes' : 'no'} | ${r.gyroUnfilt ? 'yes' : 'no'} |`);
  L.push('');
  const ref = results.find((r) => r.tag === '4.5.5');
  if (ref) {
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const FACTS = ['api', 'ids', 'layouts', 'fieldMask', 'bbMode', 'bbModeCli', 'motorTestMode', 'gyroUnfilt', 'maskIsShift', 'fieldsDisabledMaskInMsp', 'motorProtocol', 'armBoxId', 'setMotorWritesMotorDisarmed', 'pwmRange', 'dshotThrottle', 'setMotorConvertsExternal', 'motorConvertDispatch', 'dshotDeviceUsesConverter', 'externalMinIsMotorStop', 'threeDStopIsMiddle'];
    const lines = results.filter((r) => /^4\.5\./.test(r.tag) && r !== ref).map((r) => `${r.tag}: ${FACTS.filter((k) => !same(r[k], ref[k])).join(', ') || 'identical'}`);
    L.push(`- **4.5.x versus 4.5.5** (every extracted fact: API, message ids, layouts, mask bits, mode enum and CLI tokens, MOTOR_TEST, gyroUnfilt, DShot enum, arm id, MSP_SET_MOTOR): ${lines.join(' | ')}. A tag is called identical only when all of those are equal; versions.js shares one mask table for 4.5.0 to 4.5.5 on that basis.`);
  }
  const fcv = (r) => (r.layouts.MSP_FC_VERSION || []).map((x) => x.expr.replace(/\s+/g, '')).join(' ; ');
  L.push(`- **Mask bit positions differ between tags** (4.5.x versus 2025.12.5 and later); a single fixed bit number is wrong for at least one candidate.`);
  L.push(`- **\`MSP_FC_VERSION\` changes meaning:** ${results.map((r) => `${r.tag}: ${fcv(r) || 'n/a'}`).join(' | ')}. From API 1.47 the three bytes are year minus 2000, month, patch, then a length-prefixed version string.`);
  L.push(`- Layout differences by byte count are in section 3; field expressions that were renamed or replaced with a constant (for example \`minthrottle\` replaced by 0 in \`MSP_MOTOR_CONFIG\` from 2025.12.5) are visible in section 2 even where the byte count is unchanged.`);
  L.push('');
  L.push('## 1. API version and message identifiers [VERIFIED-SOURCE]', '');
  L.push(`| Item | ${tags.join(' | ')} |`, `| --- |${tags.map(() => ' --- |').join('')}`);
  L.push(`| MSP API | ${results.map((r) => r.api ?? 'n/a').join(' | ')} |`);
  for (const n of MESSAGES.concat(['MSP_SET_MOTOR'])) L.push(`| ${n}${n === 'MSP_SET_MOTOR' ? ' (never sent in Phases 1-2)' : ''} | ${results.map((r) => r.ids[n] ?? 'absent').join(' | ')} |`);
  L.push('');

  L.push('## 2. Message layouts [VERIFIED-SOURCE, textual extraction]', '');
  L.push('Each row is one `sbufWrite` in the reply, in order, using the feature-enabled preprocessor branch. "gate" is the nearest preceding API comment, a hint, not a guarantee.', '');
  for (const m of LAYOUT_MESSAGES) {
    L.push(`### ${m}`, '');
    L.push(`| Tag | Fixed bytes | Fields (type: expression [gate]) |`, '| --- | --- | --- |');
    for (const r of results) {
      const lay = r.layouts[m];
      L.push(`| ${r.tag} | ${lay ? (bytesOf(lay) ?? 'loop-dependent') : 'not found'} | ${lay ? lay.map((x) => `${x.type}: \`${x.expr}\` [${x.gate}]`).join('<br>') : 'UNRESOLVED'} |`);
    }
    L.push('');
  }

  L.push('## 3. Differences between tags [VERIFIED-SOURCE]', '');
  const diffs = compare(results);
  if (!diffs.length) L.push('No layout differences found.', '');
  else {
    L.push('| Message | Baseline tag | Compared tag | Bytes (baseline -> compared) |', '| --- | --- | --- | --- |');
    for (const d of diffs) L.push(`| ${d.message} | ${d.from} | ${d.to} | ${d.bytesFrom ?? '?'} -> ${d.bytesTo ?? '?'} |`);
    L.push('');
  }

  L.push('## 4. Blackbox configuration, field mask and mode', '');
  L.push(`| Item | ${tags.join(' | ')} |`, `| --- |${tags.map(() => ' --- |').join('')}`);
  L.push(`| \`fields_disabled_mask\` in \`MSP_BLACKBOX_CONFIG\` reply | ${results.map((r) => (r.fieldsDisabledMaskInMsp == null ? 'UNRESOLVED' : r.fieldsDisabledMaskInMsp ? 'yes' : 'no')).join(' | ')} |`);
  L.push(`| \`BLACKBOX_MODE_MOTOR_TEST\` used in blackbox.c | ${results.map((r) => (r.motorTestMode == null ? 'UNRESOLVED' : r.motorTestMode ? 'yes' : 'no')).join(' | ')} |`);
  L.push(`| Dedicated \`gyroUnfilt\` in blackbox.c | ${results.map((r) => (r.gyroUnfilt == null ? 'UNRESOLVED' : r.gyroUnfilt ? 'yes' : 'no')).join(' | ')} |`);
  L.push(`| CLI \`blackbox_mode\` setting present | ${results.map((r) => (r.bbModeCliSetting == null ? 'UNRESOLVED' : r.bbModeCliSetting ? 'yes' : 'no')).join(' | ')} |`);
  L.push(`| CLI value table | ${results.map((r) => (r.bbModeCli ? `\`${r.bbModeCli}\`` : 'not found')).join(' | ')} |`);
  L.push(`| Internal mode enum | ${results.map((r) => (r.bbMode ? r.bbMode.map((x) => `${x.name}=${x.value}`).join(', ') : 'not found')).join(' | ')} |`);
  L.push('');
  L.push('The internal enum name `BLACKBOX_MODE_ALWAYS_ON` appears only as a source identifier. The app accepts the CLI tokens `NORMAL`, `MOTOR_TEST`, `ALWAYS` and never `ALWAYS_ON`.', '');
  L.push('### Field-mask bit positions (set = field group disabled)', '');
  const names = new Set(); results.forEach((r) => (r.fieldMask || []).forEach((x) => names.add(x.name)));
  L.push(`| Name | ${tags.join(' | ')} |`, `| --- |${tags.map(() => ' --- |').join('')}`);
  for (const n of names) L.push(`| ${n} | ${results.map((r) => (r.fieldMask?.find((x) => x.name === n)?.value ?? '-')).join(' | ')} |`);
  if (!names.size) L.push('| (no enum extracted) | UNRESOLVED |');
  const shiftNote = results.map((r) => `${r.tag}=${r.maskIsShift == null ? '?' : r.maskIsShift ? 'yes' : 'no'}`).join(', ');
  L.push('', 'Bit semantics (set = disabled, tested as "fields_disabled_mask & (1 << field)" in blackbox.c): ' + shiftNote + '. The bit position of a field is its enum index in the table above **for that tag**. Positions differ between tags (RPM and GYROUNFILT move when fields are inserted), so the readiness code must use the per-tag table in `src/preflight/versions.js`, never one fixed number.', '');

  L.push('## 5. Motor protocol enum (for `MSP_ADVANCED_CONFIG` `motorPwmProtocol`)', '');
  L.push(`| Tag | Enum extracted |`, '| --- | --- |');
  for (const r of results) L.push(`| ${r.tag} | ${r.motorProtocol ? r.motorProtocol.map((x) => `${x.name}=${x.value}`).join(', ') : 'UNRESOLVED'} |`);
  L.push('');

  L.push('## 6. Arm state and motor-stop semantics', '');
  L.push(`| Item | ${tags.join(' | ')} | Label |`, `| --- |${tags.map(() => ' --- |').join('')} --- |`);
  L.push(`| \`PERMANENT_ID_BOXARM\` | ${results.map((r) => r.armBoxId ?? 'UNRESOLVED').join(' | ')} | VERIFIED-SOURCE (id only) |`);
  L.push(`| \`MSP_SET_MOTOR\` writes \`motor_disarmed\` | ${results.map((r) => (r.setMotorWritesMotorDisarmed == null ? 'UNRESOLVED' : r.setMotorWritesMotorDisarmed ? 'yes' : 'no')).join(' | ')} | VERIFIED-SOURCE |`);
  L.push(`| \`MSP_SET_MOTOR\` stores \`motorConvertFromExternal(u16)\` per motor | ${results.map((r) => (r.setMotorConvertsExternal == null ? 'UNRESOLVED' : r.setMotorConvertsExternal ? 'yes' : 'no')).join(' | ')} | VERIFIED-SOURCE |`);
  L.push(`| \`motorConvertFromExternal\` dispatches to the protocol converter | ${results.map((r) => (r.motorConvertDispatch == null ? 'UNRESOLVED' : r.motorConvertDispatch ? 'yes' : 'no')).join(' | ')} | VERIFIED-SOURCE |`);
  L.push(`| DShot motor device registers \`dshotConvertFromExternal\` as \`convertExternalToMotor\` | ${results.map((r) => (r.dshotDeviceUsesConverter == null ? 'UNRESOLVED' : r.dshotDeviceUsesConverter ? 'yes' : 'no')).join(' | ')} | VERIFIED-SOURCE |`);
  L.push(`| External scale \`PWM_RANGE_MIN\`..\`PWM_RANGE_MAX\` | ${results.map((r) => (r.pwmRange.min == null ? 'UNRESOLVED' : `${r.pwmRange.min}..${r.pwmRange.max}`)).join(' | ')} | VERIFIED-SOURCE |`);
  L.push(`| DShot throttle range \`DSHOT_MIN_THROTTLE\`..\`DSHOT_MAX_THROTTLE\` | ${results.map((r) => (r.dshotThrottle.min == null ? 'UNRESOLVED' : `${r.dshotThrottle.min}..${r.dshotThrottle.max}`)).join(' | ')} | VERIFIED-SOURCE |`);
  L.push(`| External 1000 is \`DSHOT_CMD_MOTOR_STOP\` (non-3D); 1001..2000 scale to throttle | ${results.map((r) => (r.externalMinIsMotorStop == null ? 'UNRESOLVED' : r.externalMinIsMotorStop ? 'yes' : 'no')).join(' | ')} | VERIFIED-SOURCE |`);
  L.push(`| 3D mode: the stop is the external midpoint, so 1000 is NOT a stop there (the app refuses 3D mode) | ${results.map((r) => (r.threeDStopIsMiddle == null ? 'UNRESOLVED' : r.threeDStopIsMiddle ? 'yes' : 'no')).join(' | ')} | VERIFIED-SOURCE |`);
  L.push('', 'The bit index of ARM inside the flight-mode flags of `MSP_STATUS_EX` depends on which boxes are active on the board, so it must be mapped at runtime with `MSP_BOXIDS` plus the status flags: **HARDWARE-DEPENDENT**. The readiness gate does not rely on a fixed bit.', '');

  L.push('## 7. Hardware-dependent and unresolved facts (not settled by source)', '');
  L.push('| Fact | Label | Why |', '| --- | --- | --- |');
  L.push(`| \`USE_DSHOT_TELEMETRY_STATS\` compiled in, so \`invalidPct\` is real | HARDWARE-DEPENDENT | Per target; \`#undef\` count in \`common_post.h\`: ${results.map((r) => `${r.tag}=${r.dshotStatsUndef ?? '?'}`).join(', ')}. A board may still lack it. |`);
  L.push('| Actual API minor reported by a flashed build | HARDWARE-DEPENDENT | A build may differ from its tag if the constant was bumped later. |');
  L.push('| Bidirectional DShot actually working | HARDWARE-DEPENDENT | The flag is a hint; only live RPM proves it. |');
  L.push('| Mixer and custom motor order | UNRESOLVED | No mixer-read message confirmed. |');
  L.push('| `ARM_SWITCH` arming-disable bit and the arm-switch position | UNRESOLVED | Not read by this script and not used by the gate: the switch position is attested by the user (backlog section 3). |');
  L.push('| Value scale of `rpm` in `MSP_MOTOR_TELEMETRY` (electrical versus mechanical) | UNRESOLVED | Needs a fixture or powered telemetry; not used in Phases 1 and 2. |');
  L.push('| Whether `blackbox_mode` can be read safely | UNRESOLVED | CLI only; RQ-1 is not permitted in Phases 1-2. |');
  L.push('| `MSP_ANALOG` voltage scale and presence of a battery divider | HARDWARE-DEPENDENT | Board specific (measurement M3). |');
  L.push('| Dataflash size and free space | HARDWARE-DEPENDENT | Per board (measurement M7). |');
  L.push('| Android phone behaviour | HARDWARE-DEPENDENT | See the Android spike notes. |');
  L.push('');

  L.push('## 8. Use for motor-test authorization (firmware-based, 2026-11-30)', '');
  L.push('Motor-test authorization is by EXACT firmware version and MSP API pair, from the reviewed `APPROVED_FIRMWARE` list in `allowlist.js` in the bench module. The target name and board id are collected and recorded but are not authorization keys. Approved pairs: 4.5.0, 4.5.1, 4.5.2, 4.5.3, 4.5.4, 4.5.5 (API 1.46), 2025.12.5 (API 1.47) and 2026.6.2 (API 1.48). 2026.6.2 (API 1.48) was added on 2026-12-03 after the review in section 10 of the report. Every other version is not approved.', '');
  L.push('A tag may be added to that list only by a reviewed code change, and only when this report shows for that tag:', '');
  L.push('1. its exact MSP API (section 1);', '2. every consumed MSP layout verified or explicitly implemented (sections 2 and 3);', '3. `MSP_SET_MOTOR` storing `motorConvertFromExternal` and external 1000 as `DSHOT_CMD_MOTOR_STOP` outside 3D mode (section 6);', '4. the DShot enum (section 5), the telemetry message layouts and the Blackbox field-mask bits (section 4) recorded in `src/preflight/versions.js`;', '5. focused regression tests passing (`tests/bench-firmware-authorization-unit.mjs`, `tests/motor-msp-compare-unit.mjs`).', '');
  L.push('This is **source-verified firmware compatibility**, not a statement about any aircraft. Each session still has to pass every readiness gate and runtime interlock, and a per-session powered-zero verification, before any nonzero command. Earlier supervised hardware traces are kept as engineering evidence (`HARDWARE_EVIDENCE`); a separate powered-stop trace per board is no longer required for firmware authorization.', '');
  L.push('Review notes for the tags approved on 2026-11-30: `msp.c`, `msp_protocol.h`, `blackbox.c`, `blackbox.h`, `blackbox_fielddefs.h`, `drivers/dshot.c`, `drivers/motor.h`, `drivers/motor_types.h` and `cli/settings.c` are byte-identical across 4.5.0 to 4.5.5; `drivers/motor.c` differs only in `motorShutdown` (shutdown delay for PWM protocols, and a bitbang reboot condition) and not in the command or stop conversion. 2025.12.5 differs in layouts and mask bits (kept in its own `versions.js` row); its stop conversion is textually unchanged. 2026.6.2 moved the DShot throttle scaling into DEFINE_SCALE_FN helpers; the script recognises that shape (the helper must carry the same 1001..2000 to 48..2047 scale) and the conversion was also read by hand (report section 10).', '');
  return L.join('\n');
}

export async function main(argv) {
  const get = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
  const cache = get('--cache', path.join(process.env.TEMP || '.', 'bf-source-cache'));
  const out = get('--out', null), json = get('--json', null);
  fs.mkdirSync(cache, { recursive: true });
  const results = [];
  for (const tag of TAGS) results.push(await collect(tag, cache));
  const text = md(results);
  if (out) fs.writeFileSync(out, text); else console.log(text);
  if (json) fs.writeFileSync(json, JSON.stringify(results, null, 2));
  return results;
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('motor-msp-compare.mjs')) {
  main(process.argv.slice(2)).catch((e) => { console.error(e); process.exit(1); });
}
