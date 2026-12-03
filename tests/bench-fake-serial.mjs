// The fake Web Serial port of tests/bench-lab.mjs (a canned in-page responder, not hardware), shared by the browser suites that need real-hardware mode.
import { defaultFc, payloadFor } from '../src/preflight/mock-fc.js';
import { ALLOWED_REQUESTS, encodeResponseV1 } from '../src/preflight/msp-codec.js';

export const fc = { ...defaultFc(), target: 'REALFAKE', motors: [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000] };
const cannedFor = (f) => { const c = {}; for (const [name, id] of Object.entries(ALLOWED_REQUESTS)) { const p = payloadFor(name, f); if (p) c[id] = Array.from(encodeResponseV1(id, p)); } return c; };
const fakeSerial = (canned) => `(() => {
  const canned = ${JSON.stringify(canned)};
  window.__written = [];
  let ctl;
  const readable = new ReadableStream({ start(c) { ctl = c; } });
  const port = {
    open: async () => {}, close: async () => {}, getInfo: () => ({}),
    readable: { getReader: () => readable.getReader() },
    writable: { getWriter: () => ({ releaseLock() {}, write: async (b) => {
      window.__written.push(Array.from(b));
      const id = b[4];
      if (id === 214) ctl.enqueue(Uint8Array.from([0x24, 0x4d, 0x3e, 0, 214, 214]));
      else if (canned[id]) ctl.enqueue(Uint8Array.from(canned[id]));
    } }) },
  };
  Object.defineProperty(navigator, 'serial', { value: { requestPort: async () => port, getPorts: async () => [], addEventListener() {} } });
})();`;
export const FAKE_SERIAL = fakeSerial(cannedFor(fc));
// a firmware that is NOT on the approved list (2026.6.3 / API 1.49 is in neither the diagnostic table nor the allowlist)
export const FAKE_SERIAL_UNLISTED = fakeSerial(cannedFor({ ...fc, firmware: '2026.6.3', api: '1.49' }));
