// Aircraft information panel: the data model. PURE. It only reorganizes what the controller view already holds (identity, the configuration
// reads, the ESC observations); it owns none of it and adds no request. Anything not read yet is "not read yet", never a guess, and when
// the connection is gone everything shown is marked as the last connection's data, not as currently verified.
import { EXPECTED_POSITIONS } from '../constants.js';
import { STATE } from '../state-machine.js';

const clip = (v, n = 32) => (typeof v === 'string' ? v.slice(0, n) : '');
const dash = 'not read yet';
const yn = (b) => (b === true ? 'yes' : b === false ? 'no' : dash);

const ESC_TEXT = Object.freeze({ waiting: 'waiting', connecting: 'reading', identified: 'identified', unavailable: 'unavailable', mismatch: 'mismatch' });

export function connectionOf(v) {
  const c = v.caps;
  const a = v.aircraft || {};
  if (c.state === STATE.DISCONNECTED) return { kind: a.identityCurrent ? 'last' : 'none', text: a.identityCurrent ? 'Not connected. The values below are from the last connection.' : 'Not connected.', historical: !!a.identityCurrent };
  if (!c.transportAvailable) return { kind: 'reconnecting', text: 'Connection lost or restarting. The values below are from before; they are not currently verified.', historical: true };
  return { kind: 'connected', text: c.mode === 'mock' ? 'Practice mode: a simulated flight controller.' : 'USB connected.', historical: false };
}

function escRows(v) {
  const c = v.caps;
  const scanned = c.esc && c.esc.scanned && c.esc.result && Array.isArray(c.esc.result.channels) ? c.esc.result.channels : null;
  const live = v.escScan && Array.isArray(v.escScan.channels) ? v.escScan.channels : [];
  return [0, 1, 2, 3].map((i) => {
    const r = (scanned && scanned.find((x) => x && x.channel === i + 1)) || live.find((x) => x && x.channel === i + 1) || { state: 'waiting' };
    const state = ESC_TEXT[r.state] ? r.state : 'unavailable';
    return {
      channel: i + 1, position: EXPECTED_POSITIONS[i], state, text: ESC_TEXT[state],
      family: clip(r.family), version: clip(r.version), target: clip(r.target), mcu: clip(r.mcu), signature: clip(r.signature, 40),
    };
  });
}

// -> { connection, summary: [[label, value]], sections: [{ title, rows: [[k, v]] }], esc: { enabled, rows, identified, text }, historical }
export function buildAircraftInfo(v) {
  const conn = connectionOf(v);
  const a = v.aircraft || {};
  const current = a.identityCurrent === true;
  const i = current ? (v.identity || {}) : {};
  const snap = current && v.snapshot ? v.snapshot.reads || {} : {};
  const read = (n) => (snap[n] && snap[n].ok ? snap[n].value : null);
  const mc = read('MSP_MOTOR_CONFIG'), bi = read('MSP_BOARD_INFO');
  const cfg = current && a.config ? a.config : { status: 'idle', boardAlignment: null, mixerMode: null, yawMotorsReversed: null, errors: {} };
  const esc = escRows(v);
  const escOn = !!(v.caps.esc && v.caps.esc.enabled);
  const identified = esc.filter((r) => r.state === 'identified').length;
  const fw = i.firmware ? `${i.variant || ''} ${i.firmware}`.trim() : null;

  const summary = [];
  summary.push(['Firmware', fw ? `${fw}${i.api ? ' · MSP API ' + i.api : ''}` : (current ? dash : 'not identified yet')]);
  summary.push(['Board', i.targetName ? `${clip(i.targetName)}${i.boardId ? ' / ' + clip(i.boardId, 8) : ''}` : (current ? dash : 'not identified yet')]);
  summary.push(['Motor protocol', i.motorProtocol || (current ? dash : 'not identified yet')]);
  summary.push(['ESCs', !escOn ? 'identification is not part of this session' : esc.every((r) => r.state === 'waiting') ? 'not identified yet' : `${identified} of 4 identified`]);

  const board = cfg.boardAlignment;
  const sections = [
    { title: 'Firmware', rows: [['Variant', i.variant || dash], ['Version', i.firmware || dash], ['MSP API version', i.api || dash], ['Build', [i.buildDate, i.buildTime, i.gitRevision].filter(Boolean).join(' ') || dash]] },
    { title: 'Board', rows: [['Target', i.targetName || dash], ['Board id', i.boardId || dash], ['Board name', (bi && bi.boardName) || dash], ['Manufacturer', (bi && bi.manufacturer) || dash], ['Derived aircraft id', i.fcFingerprint || 'unavailable']] },
    { title: 'Motors', rows: [['Motor protocol', i.motorProtocol || dash], ['Motors configured', mc ? String(mc.motorCount) : dash], ['Motor poles', mc ? String(mc.poleCount) : dash], ['Bidirectional DShot (RPM telemetry)', mc ? yn(mc.dshotTelemetry) : dash], ['ESC sensor', mc ? yn(mc.escSensor) : dash]] },
    { title: 'Orientation and direction (read from the flight controller)', rows: [
      ['Board alignment (roll, pitch, yaw)', board ? `${board.rollDeg}°, ${board.pitchDeg}°, ${board.yawDeg}°` : cfg.status === 'reading' ? 'reading…' : cfg.status === 'unsupported' ? 'not available for this firmware' : cfg.errors && cfg.errors.MSP_BOARD_ALIGNMENT_CONFIG ? 'could not be read' : dash],
      ['Mixer mode', Number.isInteger(cfg.mixerMode) ? (cfg.mixerMode === 3 ? 'quad X' : `mode ${cfg.mixerMode} (not mapped by the preview)`) : cfg.status === 'unsupported' ? 'not available for this firmware' : cfg.errors && cfg.errors.MSP_MIXER_CONFIG ? 'could not be read' : dash],
      ['Motor direction reversed', typeof cfg.yawMotorsReversed === 'boolean' ? yn(cfg.yawMotorsReversed) : dash],
    ] },
  ];
  return {
    connection: conn, historical: conn.historical, summary, sections,
    esc: { enabled: escOn, rows: esc, identified, text: !escOn ? 'The ESC identification step is not part of this session.' : `${identified} of 4 ESCs identified` },
    hasIdentity: !!fw,
  };
}
