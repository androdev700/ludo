import { eventMs, STEP_MS } from '/shared/timing.js';
import { HOME, YARD, SAFE_SQUARES, globalIndex } from '/shared/board.js';

// A throttled tab (occluded window, background) can run rAF at ~1 Hz without ever reporting hidden, so a
// run of slow frames counts as stalled; a single long frame (texture upload, GC) must not.
const STALL_MS = 1000;
const SLOW_FRAME_MS = 250;
const SLOW_FRAMES = 3;
const MAX_BACKLOG = 2;
const STEP_SLACK_MS = 1500;

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const clone = (v) => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));

const onStar = (seat, pos) => {
  const g = globalIndex(seat, pos);
  return g !== null && SAFE_SQUARES.has(g);
};

/**
 * Plays server updates as animation. Each event handler is a generator: plain statements patch the
 * display state, and each `yield`ed thunk starts scene work and sounds. Live playback runs the thunks and
 * awaits them; catch-up runs the same generators without them, so both paths reach the same state.
 */
export function createDirector({ stage, hud, sound, store, onPick }) {
  let ds = emptyDs();
  let queue = [];
  let current = null;
  let busy = false;
  let loopId = 0;
  let lastFrameTs = performance.now();
  let lastFrameEnd = performance.now();
  let slowFrames = 0;
  let raf = 0;

  let shownKey = null;
  let actedKey = null;
  let turnSoundKey = null;
  let tickKey = null;
  let lastTickSec = null;
  let movableKey = null;

  function emptyDs() {
    return { room: null, seats: [], game: null, you: null, turnEndsAt: null, lastRoll: {}, bonus: null, flash: null, ready: null };
  }

  const mySeat = () => ds.you?.seat ?? store.session?.seat ?? -1;
  const play = (name, opts) => sound.play(name, opts);

  function sceneState(d) {
    const g = d.game;
    return {
      players: g ? [...g.players] : [],
      tokens: g ? clone(g.tokens) : {},
      dice: g?.dice ?? null,
      diceSeat: g?.diceSeat ?? null,
    };
  }

  const handlers = {
    *gameStart(ev) {
      const tokens = {};
      for (const s of ev.players) tokens[s] = [YARD, YARD, YARD, YARD];
      ds.game = {
        gameId: ev.gameId,
        phase: 'playing',
        players: [...ev.players],
        toAct: null,
        step: null,
        turnId: ds.game?.turnId ?? 0,
        dice: null,
        diceSeat: null,
        sixes: 0,
        movable: [],
        tokens,
        places: [],
        remainingMs: 0,
        turnMs: 0,
      };
      if (ds.room) ds.room = { ...ds.room, status: 'playing' };
      ds.lastRoll = {};
      ds.bonus = null;
      ds.flash = null;
      ds.turnEndsAt = null;
      const scene = sceneState(ds);
      yield () => {
        play('start');
        stage.setActive(null);
        stage.sync(scene);
        return null;
      };
    },

    *turn(ev, entry) {
      const g = ds.game;
      if (!g) return;
      g.toAct = ev.seat;
      g.step = ev.step;
      g.turnId = ev.turnId;
      g.movable = [...(ev.movable || [])];
      ds.bonus = ev.step === 'roll' ? ev.bonus : ds.bonus;
      ds.flash = null;
      const snap = entry.state.game;
      const isLatest = snap && snap.toAct === ev.seat && snap.turnId === ev.turnId;
      g.turnMs = isLatest ? snap.turnMs : 0;
      ds.turnEndsAt = isLatest ? entry.turnEndsAt : null;
      yield () => {
        stage.setActive(ev.seat);
        return null;
      };
    },

    *roll(ev) {
      const g = ds.game;
      if (g) {
        g.dice = ev.value;
        g.diceSeat = ev.seat;
        g.sixes = ev.sixes;
        g.step = null;
        g.movable = [];
      }
      ds.lastRoll[ev.seat] = ev.value;
      ds.turnEndsAt = null;
      yield () => {
        play('dice');
        return stage.roll(ev.seat, ev.value);
      };
    },

    *move(ev) {
      const g = ds.game;
      if (g?.tokens?.[ev.seat]) g.tokens[ev.seat][ev.token] = ev.to;
      if (g) g.step = null;
      ds.turnEndsAt = null;
      const hops = ev.from === YARD ? 0 : ev.to - ev.from;
      yield () => {
        if (ev.from === YARD) play('enter');
        else for (let i = 1; i <= hops; i++) play('step', { delay: (i * STEP_MS - 30) / 1000 });
        return stage.move(ev.seat, ev.token, ev.from, ev.to);
      };
      for (const c of ev.captured || []) {
        if (g?.tokens?.[c.seat]) g.tokens[c.seat][c.token] = YARD;
      }
      if (ev.captured?.length) {
        yield () => {
          play('capture');
          return Promise.all(ev.captured.map((c) => stage.capture(c.seat, c.token, c.from)));
        };
      } else if (ev.to >= HOME) {
        yield () => {
          play('home');
          return null;
        };
      } else if (ev.from !== YARD && onStar(ev.seat, ev.to)) {
        yield () => {
          play('safe');
          return null;
        };
      }
    },

    *pass(ev) {
      const g = ds.game;
      if (g) {
        g.step = null;
        g.movable = [];
      }
      ds.flash = { seat: ev.seat, reason: ev.reason };
      ds.turnEndsAt = null;
      yield () => {
        play('pass');
        return null;
      };
    },

    *finish(ev) {
      const g = ds.game;
      if (g && !g.places.includes(ev.seat)) g.places.push(ev.seat);
      const mine = ev.seat === mySeat();
      yield () => {
        play('finish');
        if (mine && navigator.userActivation?.hasBeenActive !== false) navigator.vibrate?.([60, 40, 120]);
        return stage.celebrate(ev.seat);
      };
    },

    *gameEnd(ev) {
      const g = ds.game;
      if (g) {
        g.phase = 'complete';
        g.toAct = null;
        g.step = null;
        g.movable = [];
        g.places = [...ev.places];
      }
      if (ds.room) ds.room = { ...ds.room, status: 'lobby' };
      ds.flash = null;
      ds.bonus = null;
      ds.turnEndsAt = null;
      yield () => {
        stage.setActive(null);
        return null;
      };
    },
  };

  /** Replace the patched state with the server's truth, carrying over what the view does not hold. */
  function finalize(entry) {
    const prev = ds;
    const snap = clone(entry.state);
    const g = snap.game;
    const sameGame = (prev.game?.gameId ?? null) === (g?.gameId ?? null);
    const sameTurn = sameGame && prev.game?.turnId === g?.turnId;
    const live = g && g.phase === 'playing' && g.toAct != null;
    const lastRoll = sameGame ? { ...prev.lastRoll } : {};
    if (g?.dice != null && g.diceSeat != null) lastRoll[g.diceSeat] = g.dice;
    let bonus = sameTurn ? prev.bonus : null;
    if (!sameTurn && g?.step === 'roll' && g.sixes > 0) bonus = 'six';
    ds = {
      ...snap,
      turnEndsAt: live ? entry.turnEndsAt : null,
      lastRoll,
      bonus: live ? bonus : null,
      flash: sameTurn && live ? prev.flash : null,
      ready: null,
    };
    store.ds = ds;
  }

  function render() {
    store.ds = ds;
    if (ds.room) hud.render(ds);
  }

  function commit() {
    clearMovable();
    stage.sync(sceneState(ds));
    const g = ds.game;
    stage.setActive(g && g.phase === 'playing' ? g.toAct : null);
    render();
  }

  const stalled = () =>
    document.hidden || slowFrames >= SLOW_FRAMES || performance.now() - lastFrameEnd > STALL_MS;

  function drainSilently(gen) {
    try {
      while (!gen.next().done);
    } catch (err) {
      console.error('director (catch-up):', err);
    }
  }

  function applySilently(ev, entry) {
    const h = handlers[ev.e];
    if (h) drainSilently(h(ev, entry));
  }

  /** Skip every pending animation and show the newest snapshot. */
  function flush() {
    loopId++;
    busy = false;
    const pending = [];
    if (current) {
      if (current.gen) drainSilently(current.gen);
      for (let i = current.i; i < current.entry.events.length; i++) applySilently(current.entry.events[i], current.entry);
      pending.push(current.entry);
    }
    current = null;
    for (const entry of queue) {
      if (pending.length) finalize(pending.at(-1));
      for (const ev of entry.events) applySilently(ev, entry);
      pending.push(entry);
    }
    queue = [];
    if (pending.length) finalize(pending.at(-1));
    commit();
    afterDrain();
  }

  async function playEvent(ev, entry, id) {
    const h = handlers[ev.e];
    if (!h) return true;
    const t0 = performance.now();
    const min = eventMs(ev);
    const gen = h(ev, entry);
    current.gen = gen;
    let step = gen.next();
    render();
    while (!step.done) {
      const thunk = step.value;
      const p = typeof thunk === 'function' ? thunk() : null;
      if (p) await Promise.race([p, sleep(min + STEP_SLACK_MS)]);
      if (id !== loopId) return false;
      if (stalled()) {
        flush();
        return false;
      }
      step = gen.next();
      render();
    }
    current.gen = null;
    const rest = min - (performance.now() - t0);
    if (rest > 4) await sleep(rest);
    if (id !== loopId) return false;
    if (stalled()) {
      flush();
      return false;
    }
    return true;
  }

  async function run(id) {
    try {
      while (queue.length && id === loopId) {
        if (stalled()) {
          flush();
          return;
        }
        const entry = queue.shift();
        current = { entry, i: 0, gen: null };
        while (current.i < entry.events.length) {
          const ev = entry.events[current.i++];
          if (!(await playEvent(ev, entry, id))) return;
        }
        current = null;
        finalize(entry);
        commit();
      }
    } catch (err) {
      console.error('director:', err);
      if (id === loopId) flush();
    } finally {
      if (id === loopId) {
        busy = false;
        current = null;
        afterDrain();
      }
    }
  }

  function pump() {
    if (busy) return;
    busy = true;
    run(++loopId);
  }

  const turnKey = (g) => (g ? `${g.gameId}:${g.turnId}:${g.step}` : null);

  function myTurnIn(view) {
    const g = view?.game;
    const you = view?.you;
    return !!(you?.legal && g && g.phase === 'playing' && g.toAct === you.seat && (g.step === 'roll' || g.step === 'move'));
  }

  function clearMovable() {
    if (movableKey == null) return;
    movableKey = null;
    stage.setMovable(null);
  }

  function hideTurn() {
    clearMovable();
    shownKey = null;
    if (ds.ready) {
      ds.ready = null;
      render();
    }
  }

  function afterDrain() {
    if (busy || queue.length) return;
    if (!myTurnIn(ds)) {
      hideTurn();
      return;
    }
    const g = ds.game;
    const key = turnKey(g);
    if (key === actedKey) return;
    const legal = ds.you.legal;
    const movable = g.step === 'move' ? [...(legal.move || g.movable || [])] : [];
    if (g.step === 'roll' && !legal.roll) return hideTurn();
    if (g.step === 'move' && !movable.length) return hideTurn();
    shownKey = key;
    ds.ready = { gameId: g.gameId, turnId: g.turnId, step: g.step, movable };
    if (g.step === 'move' && movableKey !== key) {
      movableKey = key;
      stage.setMovable(ds.you.seat, movable, (token) => onPick?.(token));
    }
    render();
    if (turnSoundKey !== key) {
      turnSoundKey = key;
      lastTickSec = null;
      tickKey = key;
      if (g.step === 'roll' && !ds.bonus) play('yourTurn');
    }
  }

  function enqueue(msg, { snapshot = false } = {}) {
    const g = msg.state?.game;
    const entry = {
      events: Array.isArray(msg.events) ? msg.events : [],
      state: msg.state,
      turnEndsAt: g && g.phase === 'playing' && g.toAct != null && g.remainingMs > 0 ? performance.now() + g.remainingMs : null,
    };
    queue.push(entry);
    if (shownKey && !(myTurnIn(msg.state) && turnKey(g) === shownKey)) hideTurn();
    const backlog = queue.reduce((n, e) => n + (e.events.length ? 1 : 0), 0);
    if (snapshot || stalled() || backlog > MAX_BACKLOG) {
      flush();
      return;
    }
    pump();
  }

  /** The local player just sent an action for the turn on screen. */
  function acted() {
    actedKey = shownKey;
    hideTurn();
  }

  /** Re-offer the turn after the server rejected an action, if it is still ours. */
  function refreshTurn() {
    actedKey = null;
    hideTurn();
    afterDrain();
  }

  /** New socket session or leaving the room: drop pending playback; keep what is on screen. */
  function reset({ clear = false } = {}) {
    loopId++;
    busy = false;
    current = null;
    queue = [];
    clearMovable();
    shownKey = null;
    actedKey = null;
    ds.ready = null;
    if (clear) {
      ds = emptyDs();
      store.ds = ds;
      stage.setActive(null);
      stage.sync(sceneState(ds));
    }
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    slowFrames = now - lastFrameTs > SLOW_FRAME_MS ? slowFrames + 1 : 0;
    lastFrameTs = now;
    lastFrameEnd = performance.now();
    if (ds.turnEndsAt == null || !ds.room) return;
    hud.tick(ds);
    if (!shownKey || tickKey !== shownKey) return;
    const left = Math.max(0, ds.turnEndsAt - performance.now());
    const sec = Math.ceil(left / 1000);
    if (sec >= 1 && sec <= 5 && sec !== lastTickSec) {
      lastTickSec = sec;
      play(sec <= 2 ? 'tickUrgent' : 'tick');
    }
  }
  raf = requestAnimationFrame(frame);

  const onVisibility = () => {
    if (document.hidden && (busy || queue.length)) flush();
  };
  document.addEventListener('visibilitychange', onVisibility);

  return {
    enqueue,
    flush,
    acted,
    refreshTurn,
    reset,
    get ds() {
      return ds;
    },
    /** The local player's turn as shown on screen, once animations have caught up; null otherwise. */
    get turn() {
      return shownKey && ds.ready ? { ...ds.ready, movable: [...ds.ready.movable] } : null;
    },
    dispose() {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
