// The marker window's actions (Review 01 S6, MD-E): ONE list of what can be done to a marker, and two layouts of it.
//   markerActions(it, h)    the list, with today's availability rules (no Visit for Home, no Side Quest for a Home point, Hotel or Home marker)
//   popupLayout(acts, phone) the Leaflet popup's icon bar and ⋯ menu, exactly as before S6
//   panelLayout(acts)        the adaptive host: one row, Navigate beside "More"; Edit, Move location (S7), Add visit and the rest are all in the More menu
// Navigate is not here: it is an external link built by maplinks-ui.js `mapLinkIcons` (it keeps its Home confirmation).
import { isSub, NOT_SUB } from './poi.js';
import { el, toolButton } from './cards.js';

/**
 * `h` = { eyeOn, eyeLabel, edit(), visit(), side(), remove(), toggleEye(), move() (host only) }: what each action does (supplied by poi-ui.js through marker-content.js).
 * -> { eye, edit, visit?, side?, delete }, each { id, icon, label, onClick, cls?, danger? }. Nothing here changes data: the handlers do.
 */
export function markerActions(it, h) {
  const home = it.type === 'residence';
  const acts = {
    eye: { id: 'eye', icon: 'eye', label: h.eyeLabel, cls: h.eyeOn ? 'pop-eye' : 'pop-eye off', onClick: h.toggleEye },
    edit: { id: 'edit', icon: 'edit', label: 'Edit', onClick: h.edit },
    delete: { id: 'delete', icon: 'trash', label: 'Delete', danger: true, onClick: h.remove }, // keeps the two-press confirmation of toolButton
  };
  if (h.move) acts.move = { id: 'move', icon: 'move', label: 'Move location', cls: 'pop-move', onClick: h.move }; // the host only: the popup keeps its drag
  if (!home) acts.visit = { id: 'visit', icon: 'visit', label: 'Add visit', onClick: h.visit };
  if (!home && !NOT_SUB.has(it.type)) acts.side = { id: 'side', icon: 'flag', label: isSub(it) ? 'Make main stop' : 'Make Side Quest', onClick: h.side };
  return acts;
}

const list = (...a) => a.filter(Boolean);

/** The popup's bar: icons on a wide popup, fewer icons and a menu on a phone. Same sets and order as before the extraction. */
export function popupLayout(a, phone) {
  return {
    tools: phone ? [a.eye, a.edit] : list(a.eye, a.edit, a.visit, a.side, a.delete),
    menu: phone ? list(a.visit, a.side, a.delete) : [],
  };
}

/** The adaptive host: Navigate and one More menu holding every other action (the frequent ones first, the rare and destructive ones after). */
export function panelLayout(a) {
  return { secondary: [], overflow: list(a.edit, a.move, a.visit, a.side, a.delete, a.eye) };
}

let uid = 0;

/**
 * The generic "More" disclosure: one `role=menu` box wired with the marker host's keyboard/outside-press contract (Enter/Space/an
 * arrow opens it, focused at the first or last item; Up/Down/Home/End move; Escape closes and returns focus to the trigger without
 * reaching whatever hosts this (a marker panel, a trip card); Tab leaves and closes it; a press outside closes it). First built for
 * the marker host's More menu (S6, MD-E); reused verbatim by `panelActions` below and by Trips' card/detail overflow (Review 01
 * S10.8, TRIP-03) - one implementation, not two. `root`/`more`/`menu`/`itemEls` are already-built elements; this function only wires
 * the open/close/keyboard behavior onto them, so each caller keeps building its own trigger/menu markup and its own item buttons
 * (with whatever danger-confirm wording they already have) exactly as before.
 */
export function wireDisclosure({ root, more, menu, itemEls, onOpen }) {
  let opened = false;
  const items = () => itemEls();
  const reveal = (t) => { if (!t || menu.scrollHeight <= menu.clientHeight + 1) return; const tr = t.getBoundingClientRect(), mr = menu.getBoundingClientRect(); if (tr.top < mr.top) menu.scrollTop -= mr.top - tr.top; else if (tr.bottom > mr.bottom) menu.scrollTop += tr.bottom - mr.bottom; }; // a menu that scrolls (little room) keeps the focused item in view
  const onDown = (e) => { if (!root.isConnected) { close(false); return; } if (!root.contains(e.target)) close(false); };
  function close(restoreFocus) {
    if (!opened) return;
    opened = false; menu.hidden = true; more.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onDown, true);
    if (restoreFocus) more.focus({ preventScroll: true });
  }
  function openMenu(focusAt = 0) {
    if (opened) return;
    opened = true; menu.hidden = false; more.setAttribute('aria-expanded', 'true');
    onOpen?.();
    document.addEventListener('pointerdown', onDown, true);
    const it = items(); const t = it[focusAt < 0 ? it.length + focusAt : focusAt]; t?.focus({ preventScroll: true }); reveal(t);
    if (!onOpen) menu.scrollIntoView?.({ block: 'nearest' }); // a menu that places itself (onOpen) keeps the row in view and needs no scrolling here
  }
  more.addEventListener('click', () => { if (opened) close(true); else openMenu(0); });
  more.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); openMenu(0); } else if (e.key === 'ArrowUp') { e.preventDefault(); openMenu(-1); }
  });
  menu.addEventListener('keydown', (e) => {
    const it = items(), at = it.indexOf(document.activeElement);
    const go = (i) => { e.preventDefault(); const t = it[(i + it.length) % it.length]; t?.focus({ preventScroll: true }); reveal(t); };
    if (e.key === 'ArrowDown') go(at + 1); else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0); else if (e.key === 'End') go(-1);
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'Tab') close(false);
  });
  root.addEventListener('focusout', (e) => { if (opened && e.relatedTarget && !root.contains(e.relatedTarget)) close(false); });
  return { close, openMenu, isOpen: () => opened };
}

/**
 * The host's action area: ONE row, Navigate (the `navigate` element, about two thirds) and a "More" menu button (the rest). Everything else is in the menu.
 * The menu is a disclosure inside the panel (not a Leaflet popup, not a dialog), so it cannot take the map's clicks. It floats over the content under the row, below the
 * button or, when there is not room below inside the scrolling body or the screen, above it (`data-dir`), and is kept inside the visible area with its own scroll.
 * Delete keeps its confirmation: the first press only arms it.
 */
export function panelActions({ navigate, layout, noun = 'marker' }) {
  const root = el('div', 'pop-actions'); root.setAttribute('role', 'group'); root.setAttribute('aria-label', `${noun[0].toUpperCase()}${noun.slice(1)} actions`);
  const primary = el('div', 'pop-primary'); if (navigate) primary.append(navigate);
  const row = el('div', 'pop-secondary');
  for (const a of layout.secondary) row.append(toolButton({ ...a, cls: ['tool-text', a.cls].filter(Boolean).join(' ') }));
  root.append(primary, row);
  if (!layout.overflow.length) return root;

  const id = `mh-more-${++uid}`;
  const more = toolButton({ icon: 'chevdown', label: 'More', cls: 'tool-text pop-more', onClick: () => {} });
  more.setAttribute('aria-haspopup', 'menu'); more.setAttribute('aria-expanded', 'false'); more.setAttribute('aria-controls', id);
  more.title = 'More actions';
  const menu = el('div', 'pop-overflow'); menu.id = id; menu.hidden = true; menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', `More ${noun} actions`);
  /** Below the button when the menu fits there; otherwise on the side with more room, and no taller than that room (it scrolls). The room is the scrolling body's visible part, within the screen. */
  const place = () => {
    const sc = root.closest('.mh-body, .leaflet-popup-content') ?? document.documentElement;
    const room = () => {
      const sr = sc.getBoundingClientRect(), br = more.getBoundingClientRect(), top = Math.max(sr.top, 0), bottom = Math.min(sr.bottom, window.visualViewport?.height ?? window.innerHeight, window.innerHeight);
      return { below: bottom - br.bottom - 6, above: br.top - top - 6, br, sr };
    };
    menu.style.maxHeight = ''; menu.dataset.dir = 'down';
    const need = menu.scrollHeight + 2;
    let { below, above, br, sr } = room();
    if (need > below && need > above && sc !== document.documentElement) { // fits on neither side: bring the row to the top of the scrolling body first (more room below it)
      const shift = Math.min(br.top - sr.top - 8, sc.scrollHeight - sc.clientHeight - sc.scrollTop);
      if (shift > 0) { sc.scrollTop += shift; ({ below, above } = room()); }
    }
    const up = need > below && above > below;
    menu.dataset.dir = up ? 'up' : 'down';
    menu.style.maxHeight = Math.max(120, Math.floor(Math.min(need, up ? above : below))) + 'px';
  };
  const wiring = wireDisclosure({ root, more, menu, itemEls: () => [...menu.querySelectorAll('[role=menuitem]')], onOpen: place });
  for (const a of layout.overflow) {
    const b = toolButton({ ...a, cls: ['tool-text', a.cls].filter(Boolean).join(' '), onClick: (e) => { wiring.close(false); a.onClick(e); } }); // only the confirmed press gets here
    b.setAttribute('role', 'menuitem'); b.tabIndex = -1; if (a.act) b.dataset.act = a.act;
    menu.append(b);
  }
  row.append(more);
  root.append(menu);
  return root;
}
