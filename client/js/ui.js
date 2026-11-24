import { COLORS, COLOR_HEX } from '/shared/protocol.js';

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function button(className, text, onClick) {
  const b = el('button', className, text);
  b.type = 'button';
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

export const colorName = (seat) => COLORS[seat] ?? '';
export const colorHex = (seat) => COLOR_HEX[COLORS[seat]] ?? '#8f9cb2';
export const titleCase = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');

export function initialOf(name) {
  const first = [...(name || '?').trim()][0] || '?';
  return first.toUpperCase();
}

export function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/** A colour disc with the player's initial; `seat` picks the colour. */
export function avatar(className, seat, name) {
  const av = el('span', className, initialOf(name));
  av.style.setProperty('--seat', colorHex(seat));
  return av;
}

/** Small die face with pips for `value` 1..6 (empty face for anything else). */
const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
export function dieFace(className, value) {
  const face = el('span', className);
  setDieFace(face, value);
  return face;
}
export function setDieFace(face, value) {
  if (face._v === value) return;
  face._v = value;
  const on = new Set(PIPS[value] || []);
  const cells = [];
  for (let i = 0; i < 9; i++) cells.push(el('i', on.has(i) ? 'pip' : 'pip is-off'));
  face.replaceChildren(...cells);
  face.dataset.value = value ? String(value) : '';
}

function modal({ className = '', label, host, build, onDismiss }) {
  const scrim = el('div', 'dialog-scrim');
  const box = el('div', `dialog glass ${className}`.trim());
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  if (label) box.setAttribute('aria-label', label);
  scrim.append(box);
  (host || document.body).append(scrim);

  // Capture-phase so game shortcuts (Space, 1-4) never fire underneath an open dialog.
  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') dismiss();
  };
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    scrim.classList.remove('open');
    setTimeout(() => scrim.remove(), 180);
  }
  function dismiss() {
    close();
    onDismiss?.();
  }
  build(box, close);
  document.addEventListener('keydown', onKey, true);
  scrim.addEventListener('pointerdown', (e) => { if (e.target === scrim) dismiss(); });
  requestAnimationFrame(() => scrim.classList.add('open'));
  return { box, close };
}

/** Modal confirm. Resolves true on confirm, false on cancel / Esc / backdrop tap. */
export function confirmDialog({ title, body, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false, host }) {
  return new Promise((resolve) => {
    let cancel;
    modal({
      host,
      onDismiss: () => resolve(false),
      build(box, close) {
        box.setAttribute('role', 'alertdialog');
        const heading = el('h2', 'dialog-title', title);
        heading.id = `dlg-${Math.random().toString(36).slice(2)}`;
        box.setAttribute('aria-labelledby', heading.id);
        const actions = el('div', 'dialog-actions');
        const done = (v) => { close(); resolve(v); };
        cancel = button('btn btn-ghost', cancelLabel, () => done(false));
        const ok = button(danger ? 'btn btn-danger' : 'btn btn-primary', confirmLabel, () => done(true));
        actions.append(cancel, ok);
        box.append(heading);
        if (body) box.append(el('p', 'dialog-body', body));
        box.append(actions);
      },
    });
    cancel.focus({ preventScroll: true });
  });
}

const RULES = [
  ['Goal', 'Bring all four of your tokens around the board and into the centre before everyone else.'],
  ['Getting out', 'Roll a 6 to bring a token out of your yard onto your start square.'],
  ['Moving', 'Tap a glowing token to move it by the number rolled. Getting home needs the exact count.'],
  ['Capturing', 'Land on an opponent to send every token there back to its yard. Start squares and stars are safe.'],
  ['Extra rolls', 'Rolling a 6, capturing, or bringing a token home earns another roll. Three 6s in a row lose the turn.'],
  ['No move?', 'If the roll gives no legal move the turn passes. When every choice is the same, the move is made for you.'],
  ['Finishing', 'Players take places as they bring all four tokens home. The room decides whether the game ends at the first finisher or plays on for every place.'],
  ['Timer', 'When the clock runs out the game rolls or moves for you. Miss two turns in a row and you are marked away until you tap to play.'],
];

export function showRules(host) {
  modal({
    className: 'rules',
    label: 'How to play',
    host,
    build(box, close) {
      const list = el('dl', 'rules-list');
      for (const [term, text] of RULES) {
        const row = el('div', 'rules-row');
        row.append(el('dt', 'rules-term', term), el('dd', 'rules-text', text));
        list.append(row);
      }
      const keys = el('p', 'rules-foot', 'Keyboard: Space or Enter rolls, 1–4 moves that token.');
      box.append(el('h2', 'dialog-title', 'How to play'), list, keys, button('btn btn-primary', 'Got it', close));
    },
  });
}
