// Aircraft diagnostics: the shared USB coordinator (Phase 1). It decides WHO may talk to the flight controller; it never decides anything
// about motors.
//
// Ownership model (one USB connection, one owner at a time):
//   disconnected  nothing is open.
//   read-only     the coordinator owns the port and ONE ReadOnlySession. A read module holds an epoch-stamped lease and may send allowlisted reads only,
//                 one at a time. The session has no write path: this module cannot reach a motor command, a CLI line or any configuration write.
//   motor-owned   the Motor Bench owns the link. The coordinator holds NO session, sends NO traffic and grants NO lease.
//   recovery      the Motor Bench is in a recovery state (unclean exit, battery removal, locked fault, reconnect grace). Same rules as motor-owned,
//                 and the hub cannot be used to get out of it.
//   closing       a close is in progress; nothing may open the port until it has finished.
//
// The handoff to the Motor Bench is a CLOSE and REOPEN: the coordinator disposes its session, awaits the full release of the port and hands out an
// unopened transport for the same port. The Motor Bench controller then opens it through its own, unchanged connect path. The coordinator never shares an
// open port with the controller and never calls into it. Leaving the Motor Bench requires the Bench's own disconnect: the hub is told the Bench's state
// (motorOwnerChanged) and returnFromMotorBench() refuses until that state is DISCONNECTED.
//
// Read modules do not run while the aircraft is armed or while a powered motor session exists (owner decision D-3): a lease is refused in those cases,
// and verifyDisarmed() revokes a running lease the moment the aircraft reports armed or the state cannot be read.
import { MspError, armedFromStatus } from '../preflight/msp-codec.js';
import { ReadOnlySession } from '../preflight/session.js';

export const COORD = Object.freeze({ DISCONNECTED: 'disconnected', READ_ONLY: 'read-only', MOTOR_OWNED: 'motor-owned', RECOVERY: 'recovery', CLOSING: 'closing' });

// Names of the Motor Bench machine states that are recovery states. Everything else that is not DISCONNECTED is "motor-owned". The names are data only:
// this module imports nothing from the Motor Bench.
const BENCH_DISCONNECTED = 'DISCONNECTED';
const BENCH_RECOVERY = new Set(['UNCLEAN_EXIT_RECOVERY', 'BATTERY_REMOVAL_RECOVERY', 'LOCKED_FAULT', 'POWER_CONNECT_RECONNECT']);

const REFUSALS = Object.freeze({
  'not-connected': 'Connect a flight controller over USB first.',
  'motor-owned': 'The Motor Bench is using the USB connection. Disconnect it there first.',
  recovery: 'The Motor Bench is in a recovery step. Finish it there first.',
  closing: 'The USB connection is being closed. Wait a moment.',
  busy: 'Another diagnostic step is using the connection.',
  armed: 'The aircraft reports that it is armed. Disarm it (and remove the propellers) before running read-only diagnostics.',
  'armed-unknown': 'The armed state could not be read, so read-only diagnostics will not start.',
});

export function createCoordinator() {
  let state = COORD.DISCONNECTED;
  let transport = null, session = null, portHandle = null, boxIds = null;
  let epoch = 0, leaseSeq = 0, lease = null, benchState = null, benchSeenActive = false;
  let identity = null, error = '', lastRefusal = null, connecting = false;
  const listeners = new Set();
  const emit = () => { for (const l of listeners) { try { l(view()); } catch { /* a listener never breaks the coordinator */ } } };
  const set = (s) => { if (s !== state) { state = s; } };

  function view() {
    return {
      state, epoch, identity, error, benchState, connecting,
      leaseHolder: lease && lease.active ? lease.module : null,
      canConnect: state === COORD.DISCONNECTED && !connecting,
      canReconnect: state === COORD.DISCONNECTED && !connecting && !!portHandle,
      canDisconnect: state === COORD.READ_ONLY && !connecting,
      canOpenMotorBench: (state === COORD.READ_ONLY || state === COORD.DISCONNECTED) && !connecting,
      canReturnFromMotorBench: (state === COORD.MOTOR_OWNED || state === COORD.RECOVERY) && benchState === BENCH_DISCONNECTED,
      refusal: lastRefusal,
    };
  }

  function endLease(reason) { if (lease && lease.active) { lease.active = false; lease.endedBecause = reason; } lease = null; }
  function dropSession() { if (session) { session.dispose(); session = null; } transport = null; boxIds = null; endLease('connection-ended'); epoch++; }
  const lostHandler = (r) => {
    // device unplugged or the stream ended: one `lost` event for the coordinator, its leases and its UI
    if (state === COORD.READ_ONLY || state === COORD.CLOSING) { error = `The USB connection ended (${String(r)}).`; }
    if (state === COORD.READ_ONLY) { dropSession(); set(COORD.DISCONNECTED); emit(); }
  };

  async function readIdentity() {
    const out = { api: null, variant: null, version: null };
    for (const [k, n] of [['api', 'MSP_API_VERSION'], ['variant', 'MSP_FC_VARIANT'], ['version', 'MSP_FC_VERSION']]) {
      try { out[k] = await session.request(n); } catch { /* identity is information only */ }
    }
    return out;
  }

  // Opens `t` (a transport for a permitted port) and starts the read-only session. Must be called from a user gesture when `t` was just requested.
  async function connect(t) {
    if (state !== COORD.DISCONNECTED || connecting) return { ok: false, reason: view().canConnect ? 'busy' : REFUSALS[state === COORD.MOTOR_OWNED || state === COORD.RECOVERY || state === COORD.CLOSING ? state : 'busy'] };
    connecting = true; error = ''; emit();
    try {
      await t.open();
    } catch (e) {
      connecting = false; error = 'Could not connect: ' + (e && e.message ? e.message : e); emit();
      return { ok: false, reason: error };
    }
    transport = t; portHandle = t; epoch++;
    session = new ReadOnlySession(t);
    t.onClose(lostHandler);
    set(COORD.READ_ONLY); connecting = false; emit();
    const mine = epoch;
    const id = await readIdentity();
    if (mine === epoch && state === COORD.READ_ONLY) { identity = id; emit(); }
    return { ok: true };
  }

  async function closeTransport(t) {
    t.offClose && t.offClose(lostHandler);
    try { await t.close(); return null; } catch (e) { return e; }
  }

  async function disconnect() {
    if (state !== COORD.READ_ONLY) return { ok: false, reason: REFUSALS[state === COORD.DISCONNECTED ? 'not-connected' : state] };
    const t = transport; set(COORD.CLOSING); dropSession(); emit();
    const failure = await closeTransport(t);
    identity = null; set(COORD.DISCONNECTED);
    if (failure) error = failure.message || 'The USB port could not be released.';
    emit();
    return failure ? { ok: false, reason: error } : { ok: true };
  }

  // D-5: after the Motor Bench has disconnected, the hub reopens the same permitted port without a new user gesture.
  async function reconnect() {
    if (state !== COORD.DISCONNECTED || !portHandle) return { ok: false, reason: 'There is no earlier connection to reopen. Connect again.' };
    const t = portHandle.sibling && portHandle.sibling();
    if (!t) return { ok: false, reason: 'This connection cannot be reopened without choosing the device again.' };
    return connect(t);
  }

  async function ensureBoxIds() {
    if (boxIds) return boxIds;
    boxIds = await session.request('MSP_BOXIDS');
    return boxIds;
  }
  // A fresh armed reading. true = armed, false = disarmed, null = unknown (fail closed).
  async function readArmed() {
    const ids = await ensureBoxIds();
    return armedFromStatus(await session.request('MSP_STATUS_EX'), ids);
  }

  function refuse(code) { lastRefusal = { code, reason: REFUSALS[code] }; emit(); return { ok: false, code, reason: REFUSALS[code] }; }

  // Grants the one lease. D-3: refused while armed (or unknown) and whenever the Motor Bench owns the link.
  async function acquire(moduleName) {
    if (state === COORD.DISCONNECTED) return refuse('not-connected');
    if (state !== COORD.READ_ONLY) return refuse(state);
    if (lease && lease.active) return refuse('busy');
    const mine = epoch;
    let armed;
    try { armed = await readArmed(); } catch { armed = null; }
    if (mine !== epoch || state !== COORD.READ_ONLY) return refuse(state === COORD.READ_ONLY ? 'closing' : state === COORD.DISCONNECTED ? 'not-connected' : state);
    if (armed === true) return refuse('armed');
    if (armed !== false) return refuse('armed-unknown');
    if (lease && lease.active) return refuse('busy');
    lastRefusal = null;
    const l = { id: ++leaseSeq, module: String(moduleName), epoch: mine, active: true, endedBecause: null };
    lease = l;
    const gate = () => { if (!l.active || l.epoch !== epoch || state !== COORD.READ_ONLY || !session) throw new MspError('lease-ended', `The diagnostic step no longer owns the connection (${l.endedBecause || 'ended'}).`); };
    const handle = {
      get active() { return l.active && l.epoch === epoch && state === COORD.READ_ONLY; },
      get epoch() { return l.epoch; },
      get module() { return l.module; },
      get endedBecause() { return l.endedBecause; },
      // The only way a module reaches the flight controller: one allowlisted read through the session (serialised there). A reply that arrives after the
      // lease ended is discarded, never delivered.
      async request(name) { gate(); const v = await session.request(name); gate(); return v; },
      // Re-reads the armed state; revokes the lease when the aircraft is armed or the state cannot be read. Returns whether the lease is still valid.
      async verifyDisarmed() {
        const r = await handle.readStatus();
        return r.ok;
      },
      // Re-reads MSP_STATUS_EX, verifies the aircraft is disarmed (D-3), and returns the status payload (including sensor presence bits)
      // in a single serial request. Revokes the lease if armed or if the armed state cannot be read.
      async readStatus() {
        gate();
        let status = null, armed = null;
        try {
          const ids = await ensureBoxIds();
          status = await session.request('MSP_STATUS_EX');
          armed = armedFromStatus(status, ids);
        } catch { armed = null; }
        if (!l.active || l.epoch !== epoch || state !== COORD.READ_ONLY) return { ok: false, reason: l.endedBecause || 'ended', status: null };
        if (armed !== false) {
          l.active = false; l.endedBecause = armed === true ? 'armed' : 'armed-unknown';
          if (lease === l) lease = null;
          emit();
          return { ok: false, reason: l.endedBecause, status: null };
        }
        return { ok: true, reason: null, status };
      },
      release() { if (l.active) { l.active = false; l.endedBecause = 'released'; } if (lease === l) lease = null; emit(); },
    };
    emit();
    return { ok: true, lease: handle };
  }

  // The page went to the background, the user navigated away, a module was left: the lease ends and is never resumed silently.
  function interrupt(reason = 'interrupted') { if (lease && lease.active) { endLease(reason); emit(); } }

  // Entering the Motor Bench: close, await the release, reopen through the Motor Bench's own controller. Returns an unopened transport for the same port
  // (or null when there was no hub connection: the Motor Bench then has its own Connect step).
  async function beginMotorBench() {
    if (state === COORD.MOTOR_OWNED || state === COORD.RECOVERY) return { ok: true, transport: null, already: true };
    if (state === COORD.CLOSING || connecting) return { ok: false, reason: REFUSALS.closing };
    benchState = BENCH_DISCONNECTED; benchSeenActive = false;
    if (state === COORD.DISCONNECTED) { set(COORD.MOTOR_OWNED); emit(); return { ok: true, transport: null }; }
    const t = transport; set(COORD.CLOSING); dropSession(); emit();
    const failure = await closeTransport(t);
    if (failure) { identity = null; set(COORD.DISCONNECTED); error = failure.message || 'The USB port could not be released, so the Motor Bench was not opened.'; emit(); return { ok: false, reason: error }; }
    const next = t.sibling ? t.sibling() : null;
    portHandle = next;
    set(COORD.MOTOR_OWNED); emit();
    return { ok: true, transport: next };
  }

  // The Motor Bench reports its machine state; the coordinator only mirrors it.
  function motorOwnerChanged(bench) {
    benchState = String(bench);
    if (state !== COORD.MOTOR_OWNED && state !== COORD.RECOVERY) return;
    if (benchState !== BENCH_DISCONNECTED) benchSeenActive = true;
    set(BENCH_RECOVERY.has(benchState) ? COORD.RECOVERY : COORD.MOTOR_OWNED);
    emit();
  }

  // D-5: only after the Motor Bench's own disconnect. Refuses otherwise (a powered or recovery state cannot be left through the hub).
  function returnFromMotorBench() {
    if (state !== COORD.MOTOR_OWNED && state !== COORD.RECOVERY) return { ok: false, reason: 'The Motor Bench is not open.' };
    if (benchState !== BENCH_DISCONNECTED) return { ok: false, reason: 'Disconnect USB in the Motor Bench first: the hub cannot be used while anything may be powered.' };
    identity = null; set(COORD.DISCONNECTED); emit();
    return { ok: true };
  }

  return {
    view, subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
    connect, disconnect, reconnect, acquire, interrupt, beginMotorBench, motorOwnerChanged, returnFromMotorBench,
  };
}
