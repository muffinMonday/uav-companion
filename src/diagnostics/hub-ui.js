// Aircraft diagnostics: the hub (Phases 1 and 2). Four cards, one concise USB status, nothing else. It renders the shared coordinator's state and calls
// the callbacks the page gives it; it holds no transport, no session and no motor code. Flight Sensors is available; Receiver is listed as not available yet.
//
// Text goes in through textContent (the app's el() builder); nothing from the flight controller is interpreted as markup.
import { button, el, icon } from '../preflight/ui-parts.js';
import { COORD } from './coordinator.js';
import { evaluateSensorCompatibility } from './sensor-compat.js';

const VARIANT_NAMES = Object.freeze({ BTFL: 'Betaflight', CLFL: 'Cleanflight', INAV: 'INAV', EMUF: 'EmuFlight', QUIC: 'Quicksilver' });
const clip = (v, n = 32) => (typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, '').trim().slice(0, n) : '');

export function identityText(identity) {
  if (!identity) return '';
  const v = identity.variant && clip(identity.variant.variant, 4);
  const ver = identity.version && (clip(identity.version.versionString) || clip(identity.version.text));
  const api = identity.api && Number.isInteger(identity.api.major) ? `${identity.api.major}.${identity.api.minor}` : '';
  const name = v ? VARIANT_NAMES[v] || v : '';
  return [name, ver, api ? `(MSP API ${api})` : ''].filter(Boolean).join(' ');
}

export function usbSummary(view) {
  switch (view.state) {
    case COORD.READ_ONLY: {
      const id = identityText(view.identity);
      const idSt = view.identityStatus;
      if (id) {
        if (idSt === 'retrying') return { text: `Connected · ${id} (retrying identification…)`, kind: 'ok', icon: 'usb' };
        if (idSt === 'incomplete') return { text: `Connected · ${id} (identity incomplete)`, kind: 'ok', icon: 'usb' };
        return { text: `Connected · ${id}`, kind: 'ok', icon: 'usb' };
      }
      if (idSt === 'identifying' || idSt === 'retrying') return { text: 'Connected · Identifying…', kind: 'ok', icon: 'usb' };
      if (idSt === 'incomplete') return { text: 'Connected · Identity incomplete', kind: 'ok', icon: 'usb' };
      if (idSt === 'transport-error') return { text: 'Connected · Identification error', kind: 'no', icon: 'alert' };
      return { text: 'Connected', kind: 'ok', icon: 'usb' };
    }
    case COORD.CLOSING: return { text: 'Closing the USB connection…', kind: '', icon: 'clock' };
    case COORD.MOTOR_OWNED: return { text: 'In use by the Motor Bench', kind: '', icon: 'usb' };
    case COORD.RECOVERY: return { text: 'Motor Bench recovery in progress', kind: 'no', icon: 'alert' };
    default: return { text: view.connecting ? 'Connecting…' : 'Not connected', kind: '', icon: 'usb' };
  }
}

// opts: { coordinator, backHref, realAvailable, onConnectReal, onConnectMock (tests and local development only), onOpenSensors, onOpenMotors, onOpenHistory }
export function mountHub(root, opts) {
  const { coordinator } = opts;
  const shell = el('div', 'dg-app hub'); shell.id = 'hub-shell';
  const head = el('header', 'dg-header');
  const row = el('div', 'dg-header-row');
  if (opts.backHref) { const a = el('a', 'btn small dg-back'); a.href = opts.backHref; a.id = 'hub-back'; a.append(icon('back'), document.createTextNode('Dashboard')); a.setAttribute('aria-label', 'Back to the dashboard'); row.append(a); }
  const title = el('h1', 'dg-title', 'Aircraft diagnostics '); title.append(el('span', 'badge', 'Experimental beta')); row.append(title);
  head.append(row); shell.append(head);

  const usb = el('section', 'dash-card hub-usb'); usb.id = 'hub-usb'; usb.setAttribute('aria-label', 'USB connection');
  const usbLine = el('p', 'hub-usb-line'); usbLine.id = 'hub-usb-status'; usbLine.setAttribute('role', 'status');
  const usbNote = el('p', 'hint hub-usb-note'); usbNote.id = 'hub-usb-note';
  const usbActions = el('div', 'dg-actions hub-usb-actions');
  usb.append(usbLine, usbNote, usbActions);

  const cards = el('ul', 'hub-cards'); cards.setAttribute('aria-label', 'Diagnostic modules');
  const card = (id, iconName, titleText, text, action) => {
    const li = el('li', 'dash-card hub-card'); li.id = id;
    const pic = el('span', 'hub-card-icon'); pic.setAttribute('aria-hidden', 'true'); pic.append(icon(iconName, 'hub-icon'));
    li.append(pic, el('h2', 'section-title', titleText), el('p', 'hub-card-text', text));
    if (action) li.append(action);
    return li;
  };
  const sensorsBtn = button('Open Flight Sensors', () => opts.onOpenSensors && opts.onOpenSensors(), { id: 'hub-open-sensors', primary: true });
  const receiverBtn = button('Open Receiver', () => opts.onOpenReceiver && opts.onOpenReceiver(), { id: 'hub-open-receiver', primary: true });
  const motorsBtn = button('Open Motors & ESCs', () => opts.onOpenMotors(), { id: 'hub-open-motors', primary: true });
  const historyBtn = button('View saved results', () => opts.onOpenHistory(), { id: 'hub-open-history' });
  const sensorsNote = el('p', 'hint hub-card-note'); sensorsNote.id = 'hub-sensors-note';
  const receiverNote = el('p', 'hint hub-card-note'); receiverNote.id = 'hub-receiver-note';
  const motorsNote = el('p', 'hint hub-card-note'); motorsNote.id = 'hub-motors-note';
  cards.append(
    card('hub-card-sensors', 'imu', 'Flight Sensors', 'Guided accelerometer, gyroscope, barometer/altitude and optional GPS checks. Read-only.', sensorsBtn),
    card('hub-card-receiver', 'radio', 'Receiver', 'Automatic receiver configuration check and optional guided stick and switch test. Read-only.', receiverBtn),
    card('hub-card-motors', 'motor', 'Motors & ESCs', 'Guided, low-output motor test with propellers removed, and ESC inspection.', motorsBtn),
    card('hub-card-history', 'history', 'History', 'Results saved on this device. No flight controller needed.', historyBtn),
  );
  cards.children[0].append(sensorsNote);
  cards.children[1].append(receiverNote);
  cards.children[2].append(motorsNote);
  shell.append(usb, cards);
  root.replaceChildren(shell);

  function draw() {
    const v = coordinator.view();
    const s = usbSummary(v);
    usbLine.replaceChildren(icon(s.icon), document.createTextNode(s.text));
    usbLine.dataset.state = v.state; usbLine.dataset.kind = s.kind;
    const idCompat = v.state === COORD.READ_ONLY && (v.identityStatus === 'incomplete' || v.identityStatus === 'transport-error' || v.identityStatus === 'retrying')
      ? evaluateSensorCompatibility(v.identity)
      : null;
    usbNote.textContent = v.error || (idCompat ? idCompat.reason : v.state === COORD.DISCONNECTED ? (opts.realAvailable ? 'Connect a flight controller over USB, or open the Motor Bench or the saved results without one.' : 'Web Serial is not available in this browser, so no flight controller can be connected here. Saved results can still be viewed.') : '');
    usbActions.replaceChildren();
    if (v.canConnect) {
      if (opts.realAvailable) usbActions.append(button('Connect USB', () => opts.onConnectReal(), { id: 'hub-connect', primary: true }));
      if (opts.onConnectMock) usbActions.append(button('Connect simulated aircraft', () => opts.onConnectMock(), { id: 'hub-connect-mock' }));
    }
    if (v.canReconnect) usbActions.append(button('Reconnect USB', () => opts.onReconnect && opts.onReconnect(), { id: 'hub-reconnect' }));
    if (v.canRetryIdentity && coordinator.retryIdentity) usbActions.append(button('Retry identification', () => coordinator.retryIdentity(), { id: 'hub-retry-id' }));
    if (v.canDisconnect) usbActions.append(button('Disconnect USB', () => coordinator.disconnect(), { id: 'hub-disconnect' }));
    const readBlocked = v.state === COORD.MOTOR_OWNED || v.state === COORD.RECOVERY || v.state === COORD.CLOSING || v.connecting;
    sensorsBtn.disabled = readBlocked;
    sensorsNote.textContent = v.state === COORD.READ_ONLY ? 'Uses this read-only USB session directly (disarmed only).' : '';
    receiverBtn.disabled = readBlocked;
    receiverNote.textContent = v.state === COORD.READ_ONLY ? 'Uses this read-only USB session directly (disarmed only).' : '';
    motorsBtn.disabled = !v.canOpenMotorBench;
    motorsNote.textContent = v.state === COORD.READ_ONLY ? 'Opening it closes this USB connection and reopens it for the Motor Bench, which keeps its own safety checks.' : '';
  }
  const off = coordinator.subscribe(draw);
  draw();
  return { el: shell, draw, destroy() { off(); } };
}
