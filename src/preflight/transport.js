// Motor diagnostics: transports. Backlog sections 3 (Android boundary) and 12.
//
// A transport moves bytes. It also enforces the read-only rule at the last step: write() throws unless the bytes are
// exactly one allowlisted read request (isAllowedRequestFrame). So even a bug above this layer cannot send a motor
// command, a CLI line or any other write.
//
// Adapters: WebSerialTransport (desktop Chrome/Edge, and Chrome for Android 148+ where the device exposes the serial port)
// and MockTransport (tests, synthetic fixtures). A Capacitor / usb-serial-for-android bridge is a spike prototype only
// (tools/preflight-spike/CAPACITOR_BRIDGE.md); it is not adopted and implements this same interface.
import { isAllowedRequestFrame, MspError } from './msp-codec.js';

export class Transport {
  constructor(kind) { this.kind = kind; this._data = []; this._close = []; }
  onData(cb) { this._data.push(cb); }
  onClose(cb) { this._close.push(cb); }
  // Listener removal: a session that is finished must be able to detach, or a second session on the same transport would see its traffic.
  offData(cb) { this._data = this._data.filter((f) => f !== cb); }
  offClose(cb) { this._close = this._close.filter((f) => f !== cb); }
  // A transport for the same underlying port, to open again after this one was closed (the USB handoff closes and reopens; it never shares an open port).
  // Null when the kind cannot be reopened by the caller.
  sibling() { return null; }
  _emitData(bytes) { for (const cb of this._data) cb(bytes); }
  _emitClose(reason) { for (const cb of this._close) cb(reason); }
  write(bytes) {
    if (!isAllowedRequestFrame(bytes)) throw new MspError('write-blocked', 'only allowlisted read requests may be written');
    return this._write(bytes);
  }
}

export const hasWebSerial = (nav = globalThis.navigator) => !!nav && 'serial' in nav;

export class WebSerialTransport extends Transport {
  constructor(port, opts = {}) { super('web-serial'); this.port = port; this.baudRate = opts.baudRate || 115200; this._open = false; this._releasing = null; this._userClose = false; }
  // Must be called from a user gesture (Chrome requires it for requestPort).
  static async request(nav = globalThis.navigator, filters = []) {
    if (!hasWebSerial(nav)) throw new MspError('no-web-serial', 'Web Serial is not available in this browser');
    return new WebSerialTransport(await nav.serial.requestPort({ filters }));
  }
  async open() {
    await this.port.open({ baudRate: this.baudRate });
    this._open = true; this._userClose = false; this._releasing = null;
    this._writer = this.port.writable.getWriter();
    this._reader = this.port.readable.getReader();
    this._readLoop = (async () => {
      let reason = 'closed';
      try {
        for (;;) { const { value, done } = await this._reader.read(); if (done) break; if (value) this._emitData(value); }
      } catch (e) { reason = e && e.name ? e.name : 'read-error'; }
      // The read loop ends because the user closed the port, the device went away (the stream errors) or the stream ended. In every case
      // the port is released HERE: an unreleased reader/writer lock keeps the SerialPort open, and the next open() of the same port then
      // fails with "already open" until the cable is physically removed.
      const failure = await this._release();
      this._emitClose(this._userClose ? 'closed' : failure ? reason + '; cleanup failed: ' + failure.message : reason);
    })();
  }
  info() { try { return this.port.getInfo ? this.port.getInfo() : {}; } catch { return {}; } }
  sibling() { return new WebSerialTransport(this.port, { baudRate: this.baudRate }); } // a permitted port reopens without a new user gesture
  _write(bytes) { return this._writer.write(bytes); }
  // Cancels the reader, releases both locks and closes the port, once. Resolves to null, or to the first real failure (an already
  // closed or already lost port is not a failure). Never throws.
  _release() {
    if (this._releasing) return this._releasing;
    this._open = false;
    this._releasing = (async () => {
      let failure = null;
      const step = async (fn) => { try { await fn(); } catch (e) { if (!(e && (e.name === 'InvalidStateError' || e.name === 'NetworkError')) && !failure) failure = e; } };
      await step(() => this._reader && this._reader.cancel());
      await step(() => this._reader && this._reader.releaseLock());
      await step(() => this._writer && this._writer.releaseLock());
      await step(() => this.port.close());
      return failure;
    })();
    return this._releasing;
  }
  // Awaits the full release. Throws when the port could not be released, so the caller reports it instead of leaving the port open silently.
  async close() {
    this._userClose = true;
    const failure = await this._release();
    try { await this._readLoop; } catch { /* the loop never rejects */ }
    if (failure) throw new MspError('close-failed', 'The USB port could not be released: ' + (failure.message || failure.name));
  }
}

// Synthetic transport. `respond(id)` returns a Uint8Array response frame, 'error' for an MSP error frame, or null for silence.
export class MockTransport extends Transport {
  constructor(respond, opts = {}) { super('mock'); this.respond = respond; this.sent = []; this.delayMs = opts.delayMs ?? 0; this.closed = false; this.openCount = 0; this.closeCount = 0; this.failClose = opts.failClose === true; }
  async open() { if (this.openCount > this.closeCount) throw new MspError('already-open', 'The serial port is already open'); this.opened = true; this.closed = false; this.openCount++; }
  _write(bytes) {
    this.sent.push(Uint8Array.from(bytes));
    const id = bytes[4];
    const r = this.respond(id);
    if (r == null) return;
    const out = r === 'error' ? Uint8Array.from([0x24, 0x4d, 0x21, 0, id, id]) : r;
    const send = () => { if (!this.closed) this._emitData(out); };
    if (this.delayMs) setTimeout(send, this.delayMs); else queueMicrotask(send);
  }
  sibling() { return this; } // the synthetic port reopens after a close
  disconnect(reason = 'disconnected') { this.closed = true; this._emitClose(reason); }
  async close() { if (this.openCount > this.closeCount) this.closeCount++; this.closed = true; if (this.failClose) throw new MspError('close-failed', 'The USB port could not be released'); }
}
