import { HOME } from '/shared/board.js';
import { el, button, confirmDialog, showRules, colorName, colorHex, initialOf, ordinal, dieFace, setDieFace } from './ui.js';

const ICON_MENU = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5.5" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="18.5" cy="12" r="1.8" fill="currentColor"/></svg>';
const ICON_CROWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z" fill="currentColor"/></svg>';
const ICON_CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const RING_R = 22;
const RING_C = 2 * Math.PI * RING_R;
const RING_SVG = `<svg class="plate-ring" viewBox="0 0 48 48" aria-hidden="true"><circle class="ring-bg" cx="24" cy="24" r="${RING_R}"/><circle class="ring-fg" cx="24" cy="24" r="${RING_R}" stroke-dasharray="${RING_C}" stroke-dashoffset="0"/></svg>`;
const WARN_MS = 5000;

// Mirrors the --top-h / --plate-* / --die / --status-h custom properties in style.css.
const DIMS = {
  compact: { bar: 50, plateW: 140, plateH: 54, die: 46, statusH: 40 },
  wide: { bar: 58, plateW: 184, plateH: 64, die: 56, statusH: 44 },
};
const GAP = 8;
const DIE_GAP = 6;
// Below this share of the board size it could have with no bands, plates sit over the board's yard corners.
const OVERLAY_RATIO = 0.72;
const RESULTS_MAX_W = 340;

const classify = (w, h) => (Math.min(w, h) < 540 ? 'compact' : 'wide');
const BONUS_YOU = { six: 'You rolled a 6 — roll again', capture: 'Capture! Roll again', home: 'Home! Roll again' };
const BONUS_OTHER = { six: 'rolled a 6 — extra roll', capture: 'captured — extra roll', home: 'reached home — extra roll' };

function setText(node, text) {
  if (node._t !== text) {
    node._t = text;
    node.textContent = text;
  }
}

function setHidden(node, hidden) {
  if (node.hidden !== hidden) node.hidden = hidden;
}

function toggle(node, name, on) {
  if (node.classList.contains(name) !== on) node.classList.toggle(name, on);
}

const finite = (...xs) => xs.every(Number.isFinite);
const rectOf = (p) => (p && finite(p.l, p.t, p.r, p.b) && p.r > p.l && p.b > p.t ? { l: p.l, t: p.t, r: p.r, b: p.b } : null);
const sameInsets = (a, b) => !!a && !!b && ['top', 'right', 'bottom', 'left'].every((k) => a[k] === b[k]);

/**
 * @param {HTMLElement} root
 * @param {{stage:object, isMuted:()=>boolean, onMuteToggle:()=>void, isConnected?:()=>boolean, onRoll:()=>void,
 *          onBack:()=>void, onStart:()=>void, onLeave:()=>void, onCloseTable:()=>void}} opts
 */
export function createHud(root, opts) {
  const { stage } = opts;
  root.classList.add('hud');
  root.replaceChildren();

  // ---------- top bar ----------
  const top = el('div', 'hud-top');
  const info = el('div', 'hud-info glass');
  const codeEl = el('span', 'hud-code');
  const gameEl = el('span', 'hud-gameno');
  info.append(codeEl, gameEl);

  const tools = el('div', 'hud-tools');
  const menuBtn = button('icon-btn glass hud-menu-btn', null, (e) => {
    e.stopPropagation();
    toggleMenu();
  });
  menuBtn.innerHTML = ICON_MENU;
  menuBtn.setAttribute('aria-label', 'Game menu');
  menuBtn.setAttribute('aria-haspopup', 'menu');
  const menu = el('div', 'hud-menu glass');
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  const soundItem = button('menu-item', null, () => {
    opts.onMuteToggle?.();
    syncMute();
  });
  soundItem.setAttribute('role', 'menuitemcheckbox');
  const soundState = el('span', 'menu-state');
  soundItem.append(el('span', null, 'Sound'), soundState);
  const rulesItem = button('menu-item', 'How to play', () => { toggleMenu(false); showRules(overlayHost()); });
  rulesItem.setAttribute('role', 'menuitem');
  const leaveItem = button('menu-item menu-item-danger', 'Leave game…', () => { toggleMenu(false); askLeave(); });
  const closeItem = button('menu-item menu-item-danger', 'Close room…', () => { toggleMenu(false); askClose(); });
  leaveItem.setAttribute('role', 'menuitem');
  closeItem.setAttribute('role', 'menuitem');
  menu.append(soundItem, rulesItem, el('div', 'menu-sep'), leaveItem, closeItem);
  tools.append(menuBtn, menu);
  top.append(info, tools);

  // ---------- plates, status, results ----------
  const plateLayer = el('div', 'hud-layer');

  const status = el('div', 'hud-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const statusDot = el('span', 'status-dot-c');
  const statusText = el('span', 'status-text');
  status.append(statusDot, statusText);
  status.hidden = true;
  const backBtn = button('hud-status is-back', 'You’re away — tap to play', () => opts.onBack?.());
  backBtn.hidden = true;

  const results = el('section', 'results');
  results.setAttribute('aria-label', 'Game results');
  results.hidden = true;
  const resultsHead = button('results-head', null, () => {
    collapsed = !collapsed;
    paintResults();
    layout();
  });
  const resultsTitle = el('span', 'results-title');
  const chevron = el('span', 'results-chevron');
  chevron.innerHTML = ICON_CHEVRON;
  resultsHead.append(resultsTitle, chevron);
  const resultsBody = el('div', 'results-body');
  const resultsRows = el('ol', 'results-rows');
  const againBtn = button('btn btn-primary btn-block btn-lg', 'Play again', () => opts.onStart?.());
  const againHint = el('p', 'results-hint');
  const resultsWait = el('p', 'results-wait');
  resultsWait.append(el('span', 'dots'), document.createTextNode(' Waiting for host…'));
  const resultsBack = button('btn btn-block results-back', 'You’re away — tap to play', () => opts.onBack?.());
  resultsBody.append(resultsRows, resultsBack, againBtn, againHint, resultsWait);
  results.append(resultsHead, resultsBody);

  const safeProbe = el('div', 'hud-safe-probe');
  root.append(safeProbe, plateLayer, status, backBtn, results, top);

  const seatEls = [];
  let lastDs = null;
  let layoutSig = '';
  let menuOpen = false;
  let busy = false;
  let size = '';
  let insets = null;
  let mode = 'v';
  let timerSeat = null;
  let collapsed = false;
  let collapsedFor = null;
  let resultsKey = '';
  let resultsModel = null;

  const overlayHost = () => root.parentElement || document.body;
  const connected = () => opts.isConnected?.() ?? true;

  function onDocPointer(e) {
    if (menuOpen && !menu.contains(e.target) && e.target !== menuBtn) toggleMenu(false);
  }
  function onDocKey(e) {
    if (menuOpen && e.key === 'Escape') toggleMenu(false);
  }
  document.addEventListener('pointerdown', onDocPointer);
  document.addEventListener('keydown', onDocKey);

  let roQueued = false;
  const ro = new ResizeObserver(() => {
    if (roQueued) return;
    roQueued = true;
    requestAnimationFrame(() => {
      roQueued = false;
      layout();
    });
  });
  ro.observe(root);
  ro.observe(status);
  ro.observe(results);

  function toggleMenu(force) {
    menuOpen = force ?? !menuOpen;
    menu.hidden = !menuOpen;
    menuBtn.setAttribute('aria-expanded', String(menuOpen));
    if (menuOpen) syncMute();
  }

  async function askLeave() {
    if (busy) return;
    busy = true;
    const g = lastDs?.game;
    const me = lastDs?.you?.seat;
    const playing = g?.phase === 'playing' && g.players.includes(me) && !g.places.includes(me);
    const ok = await confirmDialog({
      title: playing ? 'Leave this game?' : 'Leave the room?',
      body: playing
        ? 'Your tokens are played automatically until the game ends, then your seat is freed.'
        : 'Your seat is freed for someone else.',
      confirmLabel: 'Leave',
      danger: true,
      host: overlayHost(),
    });
    busy = false;
    if (ok) opts.onLeave?.();
  }

  async function askClose() {
    if (busy) return;
    busy = true;
    const ok = await confirmDialog({
      title: 'Close the room?',
      body: 'This ends the game for everyone and shows the final scoreboard.',
      confirmLabel: 'Close room',
      danger: true,
      host: overlayHost(),
    });
    busy = false;
    if (ok) opts.onCloseTable?.();
  }

  function syncMute() {
    const muted = !!opts.isMuted?.();
    setText(soundState, muted ? 'Off' : 'On');
    soundItem.setAttribute('aria-checked', String(!muted));
  }

  function viewport() {
    const host = root.parentElement;
    return { w: root.clientWidth || host?.clientWidth || 0, h: root.clientHeight || host?.clientHeight || 0 };
  }

  function safe() {
    const cs = getComputedStyle(safeProbe);
    return {
      t: parseFloat(cs.paddingTop) || 0,
      r: parseFloat(cs.paddingRight) || 0,
      b: parseFloat(cs.paddingBottom) || 0,
      l: parseFloat(cs.paddingLeft) || 0,
    };
  }

  function applySize() {
    const { w, h } = viewport();
    if (!w || !h) return;
    const next = classify(w, h);
    if (next === size) return;
    size = next;
    root.dataset.size = size;
    layoutSig = '';
  }

  // ---------- seats ----------
  function makeSeat(seat) {
    const plate = el('div', 'plate');
    plate.dataset.seat = String(seat);
    const avWrap = el('div', 'plate-av-wrap');
    avWrap.innerHTML = RING_SVG;
    const ring = avWrap.querySelector('.ring-fg');
    const av = el('span', 'plate-av');
    const medal = el('span', 'plate-medal');
    medal.hidden = true;
    avWrap.append(av, medal);
    const infoEl = el('div', 'plate-info');
    const head = el('div', 'plate-head');
    const name = el('span', 'plate-name');
    const crown = el('span', 'plate-crown');
    crown.innerHTML = ICON_CROWN;
    crown.title = 'Host';
    head.append(name, crown);
    const sub = el('div', 'plate-sub');
    const homeEl = el('span', 'plate-home');
    const pips = [0, 1, 2, 3].map(() => el('i'));
    homeEl.append(...pips);
    const tag = el('span', 'plate-tag');
    sub.append(homeEl, tag);
    infoEl.append(head, sub);
    const last = dieFace('die-face plate-last', null);
    last.setAttribute('aria-hidden', 'true');
    const dieBtn = button('die-btn', null, () => opts.onRoll?.());
    const bigFace = dieFace('die-face', 6);
    dieBtn.append(bigFace, el('span', 'die-btn-label', 'Roll'));
    dieBtn.setAttribute('aria-label', 'Roll the die');
    dieBtn.hidden = true;
    plate.append(avWrap, infoEl, last, dieBtn);
    plateLayer.append(plate);
    return { seat, plate, ring, av, medal, name, crown, homeEl, pips, tag, last, dieBtn, bigFace, w: 0 };
  }

  function removeSeat(i) {
    const s = seatEls[i];
    if (!s) return;
    s.plate.remove();
    seatEls[i] = undefined;
  }

  function tagOf(sv, ds, place, inGame) {
    if (!sv.connected) return ['Offline', 'offline'];
    if (sv.away) return ['Away', 'away'];
    if (place) return [ordinal(place), 'place'];
    if (ds.game && !inGame) return ['Watching', 'watching'];
    if (sv.seat === ds.you?.seat) return ['You', 'you'];
    return ['', ''];
  }

  function updateSeat(s, sv, ds) {
    const g = ds.game;
    const me = ds.you?.seat;
    const inGame = !!g && g.players.includes(s.seat) && !!sv.inGame;
    const placeIdx = inGame ? g.places.indexOf(s.seat) : -1;
    const place = placeIdx >= 0 ? placeIdx + 1 : 0;
    const color = colorName(s.seat);
    if (s.plate.dataset.color !== color) {
      s.plate.dataset.color = color;
      s.plate.style.setProperty('--seat', colorHex(s.seat));
    }
    setText(s.name, sv.name);
    if (s.name.title !== sv.name) s.name.title = sv.name;
    setText(s.av, initialOf(sv.name));
    setHidden(s.crown, !sv.isHost);

    setHidden(s.medal, !place);
    if (place) {
      setText(s.medal, String(place));
      s.medal.className = `plate-medal medal-${Math.min(place, 4)}`;
    }

    const tokens = g?.tokens?.[s.seat] || [];
    const home = tokens.filter((p) => p >= HOME).length;
    setHidden(s.homeEl, !inGame);
    s.pips.forEach((p, i) => toggle(p, 'is-on', i < home));
    const [tag, kind] = tagOf(sv, ds, place, inGame);
    setText(s.tag, tag);
    if (s.tag.dataset.kind !== kind) s.tag.dataset.kind = kind;

    const mine = s.seat === me;
    const hasDie = mine && inGame && g.phase === 'playing' && !place;
    setHidden(s.dieBtn, !hasDie);
    toggle(s.plate, 'has-die', hasDie);
    const ready = hasDie && ds.ready?.step === 'roll';
    toggle(s.dieBtn, 'is-ready', ready);
    toggle(s.dieBtn, 'is-mine', g?.diceSeat === me && !ready);
    s.dieBtn.disabled = !ready;
    const lastVal = ds.lastRoll?.[s.seat] ?? null;
    setDieFace(s.bigFace, lastVal || 6);
    setHidden(s.last, hasDie || !inGame || g.phase !== 'playing');
    setDieFace(s.last, lastVal);
    toggle(s.last, 'is-stale', g?.diceSeat !== s.seat);

    const live = g?.phase === 'playing';
    toggle(s.plate, 'is-you', mine);
    toggle(s.plate, 'is-turn', !!live && g.toAct === s.seat);
    toggle(s.plate, 'is-away', !!(sv.away || !sv.connected));
    toggle(s.plate, 'is-watching', !!g && !inGame);
    toggle(s.plate, 'is-done', !!place);
  }

  // ---------- status ----------
  function statusOf(ds) {
    const g = ds.game;
    const me = ds.you?.seat;
    const nameOf = (seat) => ds.seats?.[seat]?.name ?? titleOf(seat);
    if (!g || g.phase !== 'playing') return null;
    if (ds.flash) {
      const { seat, reason } = ds.flash;
      const mine = seat === me;
      const text = reason === 'threeSixes'
        ? (mine ? 'Three 6s — turn lost' : `${nameOf(seat)} rolled three 6s — turn lost`)
        : (mine ? 'No moves' : `${nameOf(seat)} has no moves`);
      return { seat, text, kind: 'alert' };
    }
    const seat = g.toAct;
    if (seat == null) return null;
    if (seat === me) {
      if (ds.ready?.step === 'move') return { seat, text: 'Pick a token to move', kind: 'you' };
      if (ds.ready?.step === 'roll') return { seat, text: BONUS_YOU[ds.bonus] || 'Your turn — roll', kind: 'you' };
      if (g.step !== 'roll' && g.diceSeat === me && g.dice != null) return { seat, text: `You rolled a ${g.dice}`, kind: 'you' };
      return { seat, text: 'Your turn', kind: 'you' };
    }
    const name = nameOf(seat);
    if (g.step === 'roll' && ds.bonus) return { seat, text: `${name} ${BONUS_OTHER[ds.bonus]}`, kind: '' };
    if (g.step !== 'roll' && g.step !== 'move' && g.diceSeat === seat && g.dice != null) return { seat, text: `${name} rolled a ${g.dice}`, kind: '' };
    return { seat, text: `Waiting for ${name}`, kind: '' };
  }

  const titleOf = (seat) => {
    const c = colorName(seat);
    return c ? c[0].toUpperCase() + c.slice(1) : 'Player';
  };

  function updateStatus(ds) {
    const me = ds.you?.seat;
    const sv = me != null ? ds.seats?.[me] : null;
    const away = !!sv?.away && connected();
    const complete = ds.game?.phase === 'complete';
    setHidden(backBtn, !away || complete);
    const st = away || complete ? null : statusOf(ds);
    setHidden(status, !st);
    if (!st) return;
    setText(statusText, st.text);
    status.style.setProperty('--seat', colorHex(st.seat));
    toggle(status, 'is-you', st.kind === 'you');
    toggle(status, 'is-alert', st.kind === 'alert');
  }

  // ---------- results ----------
  function resultsOf(ds) {
    const g = ds.game;
    if (!g || g.phase !== 'complete') return null;
    // A seat freed after the game may now hold someone who did not play it.
    const played = (seat) => !!ds.seats?.[seat]?.inGame;
    const me = played(ds.you?.seat) ? ds.you.seat : null;
    const nameOf = (seat) => (played(seat) ? ds.seats[seat].name : titleOf(seat));
    const order = [...g.places, ...g.players.filter((s) => !g.places.includes(s))];
    const winner = g.places[0];
    const title = winner == null ? 'Game over' : winner === me ? 'You win!' : `${nameOf(winner)} wins!`;
    const sv = ds.seats?.[ds.you?.seat] ?? null;
    const present = (ds.seats || []).filter((s) => s && s.connected && !s.away).length;
    return {
      gameId: g.gameId,
      title,
      rows: order.map((seat, i) => ({ seat, name: nameOf(seat), you: seat === me, place: i + 1 })),
      host: !!ds.you?.isHost,
      canStart: present >= 2,
      away: !!sv?.away && connected(),
    };
  }

  function paintResults() {
    const m = resultsModel;
    setHidden(results, !m);
    if (!m) return;
    if (collapsedFor !== m.gameId) {
      collapsedFor = m.gameId;
      collapsed = false;
    }
    resultsTitle.textContent = m.title;
    resultsHead.setAttribute('aria-expanded', String(!collapsed));
    resultsHead.setAttribute('aria-label', `${m.title}. ${collapsed ? 'Show' : 'Hide'} results`);
    results.toggleAttribute('data-collapsed', collapsed);
    resultsRows.replaceChildren(...m.rows.map((r) => {
      const li = el('li', 'results-row');
      li.style.setProperty('--seat', colorHex(r.seat));
      if (r.place === 1) li.classList.add('is-first');
      const medal = el('span', `medal medal-${Math.min(r.place, 4)}`, String(r.place));
      const nm = el('span', 'results-name');
      nm.append(el('span', 'color-dot'), el('span', 'results-name-text', r.name));
      if (r.you) nm.append(el('span', 'badge-you-sm', 'You'));
      li.append(medal, nm, el('span', 'results-place', ordinal(r.place)));
      return li;
    }));
    setHidden(againBtn, !m.host);
    againBtn.disabled = !m.canStart;
    setHidden(againHint, !m.host || m.canStart);
    setText(againHint, 'Need at least 2 players present to start');
    setHidden(resultsWait, m.host);
    setHidden(resultsBack, !m.away);
  }

  function updateResults(ds) {
    resultsModel = resultsOf(ds);
    const k = JSON.stringify(resultsModel);
    if (k === resultsKey) return;
    resultsKey = k;
    paintResults();
  }

  // ---------- timer ----------
  function tick(ds) {
    const g = ds?.game;
    const live = g && g.phase === 'playing' && g.toAct != null && ds.turnEndsAt != null && g.turnMs > 0;
    const seat = live ? g.toAct : null;
    if (timerSeat !== seat && timerSeat != null) {
      const prev = seatEls[timerSeat];
      if (prev) {
        prev.ring.style.strokeDashoffset = '0';
        toggle(prev.plate, 'is-warn', false);
        toggle(prev.plate, 'has-timer', false);
      }
    }
    timerSeat = seat;
    if (seat == null) return;
    const left = Math.max(0, ds.turnEndsAt - performance.now());
    const s = seatEls[seat];
    if (!s) return;
    s.ring.style.strokeDashoffset = String(RING_C * (1 - Math.min(1, left / g.turnMs)));
    toggle(s.plate, 'has-timer', true);
    toggle(s.plate, 'is-warn', left <= WARN_MS);
  }

  // ---------- render ----------
  function render(ds) {
    lastDs = ds;
    const { room, seats, game, you } = ds;
    if (!room) return;
    applySize();
    syncMute();
    setText(codeEl, room.code);
    setText(gameEl, game ? `#${game.gameId}` : '');
    setHidden(gameEl, !game);

    const isHost = !!you?.isHost;
    setHidden(closeItem, !isHost);
    setHidden(leaveItem, isHost);

    for (let i = 0; i < seats.length; i++) {
      const sv = seats[i];
      if (!sv) { removeSeat(i); continue; }
      if (!seatEls[i]) seatEls[i] = makeSeat(i);
      updateSeat(seatEls[i], sv, ds);
    }
    for (let i = seats.length; i < seatEls.length; i++) removeSeat(i);

    updateStatus(ds);
    updateResults(ds);
    tick(ds);

    const sig = [
      seatEls.map((s) => (s ? (s.plate.classList.contains('has-die') ? 2 : 1) : 0)).join(''),
      you?.seat ?? '',
      results.hidden ? 0 : collapsed ? 1 : 2,
      status.hidden ? 0 : 1,
      backBtn.hidden ? 0 : 1,
      size,
    ].join('|');
    if (sig !== layoutSig) {
      layoutSig = sig;
      layout();
    }
  }

  // ---------- layout ----------
  function myCorner() {
    const me = lastDs?.you?.seat;
    try {
      return (Number.isInteger(me) && me >= 0 && stage.cornerOf(me)) || 'bl';
    } catch {
      return 'bl';
    }
  }

  function cornerOf(seat) {
    try {
      return stage.cornerOf(seat) || null;
    } catch {
      return null;
    }
  }

  function chooseInsets(w, h, sa, d) {
    const me = lastDs?.you?.seat;
    const hasDie = !!seatEls[me]?.plate.classList.contains('has-die');
    const band = d.plateW + (hasDie ? d.die + DIE_GAP : 0);
    const topBar = Math.round(sa.t + d.bar + GAP);
    const side = (ins) => Math.min(w - ins.left - ins.right, h - ins.top - ins.bottom);
    const cands = {
      v: { top: topBar + d.plateH + GAP, bottom: Math.round(sa.b) + GAP + d.statusH + GAP + d.plateH + GAP, left: Math.round(sa.l) + GAP, right: Math.round(sa.r) + GAP },
      h: { top: topBar, bottom: Math.round(sa.b) + GAP, left: Math.round(sa.l) + GAP + band + GAP, right: Math.round(sa.r) + GAP + band + GAP },
      o: { top: topBar, bottom: Math.round(sa.b) + GAP + d.statusH + GAP, left: Math.round(sa.l) + GAP, right: Math.round(sa.r) + GAP },
    };
    const best = side(cands.v) >= side(cands.h) ? 'v' : 'h';
    const pick = side(cands[best]) >= OVERLAY_RATIO * side(cands.o) ? best : 'o';
    return { mode: pick, insets: cands[pick], band };
  }

  /** The board's screen rect: the stage's when it has one, else the square the insets leave. */
  function boardRect(w, h) {
    try {
      const r = rectOf(stage.boardRect());
      if (r) return r;
    } catch {}
    const ins = insets || { top: 0, right: 0, bottom: 0, left: 0 };
    const aw = w - ins.left - ins.right;
    const ah = h - ins.top - ins.bottom;
    const s = Math.max(0, Math.min(aw, ah));
    const l = ins.left + (aw - s) / 2;
    const t = ins.top + (ah - s) / 2;
    return { l, t, r: l + s, b: t + s };
  }

  const place = (node, x, y) => {
    node.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  };
  // The results panel animates `transform` on entry, so it is positioned with left/top instead.
  const placeLT = (node, x, y) => {
    node.style.left = `${Math.round(x)}px`;
    node.style.top = `${Math.round(y)}px`;
  };

  function layout() {
    if (!root.offsetWidth || !root.offsetHeight) return;
    applySize();
    const { w, h } = viewport();
    const sa = safe();
    const d = DIMS[size] || DIMS.wide;
    const pick = chooseInsets(w, h, sa, d);
    mode = pick.mode;
    root.dataset.mode = mode;
    if (!sameInsets(insets, pick.insets)) {
      insets = pick.insets;
      try {
        stage.setInsets({ ...insets });
      } catch (err) {
        console.error('stage.setInsets:', err);
      }
    }
    positionAll(w, h, sa, d, pick.band);
  }

  function positionAll(w, h, sa, d, band) {
    const board = boardRect(w, h);
    const box = { l: sa.l + GAP / 2, t: sa.t + d.bar + GAP / 2, r: w - sa.r - GAP / 2, b: h - sa.b - GAP / 2 };
    const clampX = (x, wd) => Math.min(Math.max(x, box.l), Math.max(box.l, box.r - wd));
    const clampY = (y, ht) => Math.min(Math.max(y, box.t), Math.max(box.t, box.b - ht));

    const placed = {};
    for (const s of seatEls) {
      if (!s) continue;
      const corner = cornerOf(s.seat);
      if (!corner) {
        s.plate.style.visibility = 'hidden';
        continue;
      }
      s.plate.style.visibility = '';
      const pw = s.plate.offsetWidth || d.plateW;
      const ph = d.plateH;
      const isTop = corner[0] === 't';
      const isLeft = corner[1] === 'l';
      let x;
      let y;
      if (mode === 'v') {
        x = isLeft ? board.l : board.r - pw;
        y = isTop ? board.t - GAP - ph : board.b + GAP;
      } else if (mode === 'h') {
        x = isLeft ? board.l - GAP - pw : board.r + GAP;
        y = isTop ? board.t : board.b - ph;
      } else {
        x = isLeft ? board.l + 6 : board.r - 6 - pw;
        y = isTop ? board.t + 6 : board.b - 6 - ph;
      }
      placed[corner] = { s, x: clampX(x, pw), y: clampY(y, ph), w: pw };
    }
    // Two plates in one row (portrait) must not overlap; the plate on the right gives way.
    for (const [a, b] of [['tl', 'tr'], ['bl', 'br']]) {
      const L = placed[a];
      const R = placed[b];
      if (L && R && Math.abs(L.y - R.y) < d.plateH && L.x + L.w + GAP > R.x) R.x = Math.min(L.x + L.w + GAP, box.r - R.w);
    }
    for (const p of Object.values(placed)) place(p.s.plate, p.x, p.y);

    // Status / away button / collapsed results share one slot beside your plate.
    const corner = myCorner();
    let slot;
    if (mode === 'h') {
      const left = corner[1] === 'l';
      const x0 = left ? board.l - GAP - band : board.r + GAP;
      const bottom = corner[0] === 'b' ? board.b - d.plateH - GAP : board.t + d.plateH + GAP;
      slot = { l: Math.max(box.l, x0), w: Math.min(band, box.r - box.l), anchorBottom: corner[0] === 'b', y: bottom };
    } else {
      const bw = Math.max(0, Math.min(board.r - board.l, box.r - box.l));
      const y = mode === 'v' ? board.b + GAP + d.plateH + GAP : board.b + GAP;
      slot = { l: board.l, w: bw, anchorBottom: false, y };
    }
    for (const node of [status, backBtn]) {
      if (node.hidden) continue;
      node.style.maxWidth = `${Math.round(slot.w)}px`;
      placeInSlot(node, slot, clampY);
    }

    if (!results.hidden) {
      if (collapsed) {
        results.style.width = `${Math.round(Math.min(slot.w, 280))}px`;
        results.style.maxHeight = '';
        placeInSlot(results, slot, clampY, true);
      } else {
        const bw = board.r - board.l;
        const width = Math.min(RESULTS_MAX_W, Math.max(240, bw - 24), box.r - box.l);
        results.style.width = `${Math.round(width)}px`;
        results.style.maxHeight = `${Math.round(Math.max(160, Math.min(board.b - board.t - 16, box.b - box.t)))}px`;
        const rh = results.offsetHeight;
        placeLT(results, clampX((board.l + board.r - width) / 2, width), clampY((board.t + board.b - rh) / 2, rh));
      }
    }
  }

  function placeInSlot(node, slot, clampY, lt = false) {
    const nw = node.offsetWidth;
    const nh = node.offsetHeight;
    const x = slot.l + (slot.w - nw) / 2;
    const y = slot.anchorBottom ? slot.y - nh : slot.y;
    (lt ? placeLT : place)(node, x, clampY(y, nh));
  }

  /** Re-place plates against the stage's current board rect (stage.onLayout). */
  function reposition() {
    if (!root.offsetWidth || !root.offsetHeight) return;
    const { w, h } = viewport();
    const d = DIMS[size] || DIMS.wide;
    const me = lastDs?.you?.seat;
    const hasDie = !!seatEls[me]?.plate.classList.contains('has-die');
    positionAll(w, h, safe(), d, d.plateW + (hasDie ? d.die + DIE_GAP : 0));
  }

  function destroy() {
    document.removeEventListener('pointerdown', onDocPointer);
    document.removeEventListener('keydown', onDocKey);
    ro.disconnect();
    root.replaceChildren();
    root.classList.remove('hud');
    delete root.dataset.size;
    seatEls.length = 0;
  }

  applySize();
  syncMute();
  const refresh = () => lastDs && render(lastDs);

  return { render, refresh, tick, layout, reposition, destroy };
}
