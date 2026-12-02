// One setting row with its explanation behind a "?" button (Party Members and Friends use it: one implementation).
//   row  = [label ? control]; the caller appends the switch/checkbox to `row`, and `note` (the full original description) after the row.
// The note is hidden until "?" is pressed, opens inline, closes on a second press, and only one note per group is open at a time. `group` is { get(), set(id|null) }, kept by the
// caller so a redraw of the section (toggling a switch redraws it) keeps the open note. The "?" button is never inside the label, so it cannot toggle the control.
import { el } from './cards.js';

export function settingHelp({ group, id, label, text, inputId, noteId }) {
  const row = el('div', 'switch party-setting');
  const name = el('label', 'party-setting-name', label); name.htmlFor = inputId;
  const q = el('button', 'help-btn party-help-owner', '?'); q.type = 'button';
  q.setAttribute('aria-label', `About “${label}”`); q.setAttribute('aria-controls', noteId);
  const note = el('p', 'hint party-help', text); note.id = noteId;
  const paint = () => { const on = group.get() === id; note.hidden = !on; q.setAttribute('aria-expanded', String(on)); };
  q.addEventListener('click', () => {
    group.set(group.get() === id ? null : id);
    for (const o of row.parentElement?.querySelectorAll('.party-help-owner') ?? []) o.dispatchEvent(new CustomEvent('repaint'));
    paint();
  });
  q.addEventListener('repaint', paint);
  const lab = el('span', 'party-setting-label'); lab.append(name, q); row.append(lab);
  paint();
  return { row, note };
}
