import { randomBytes } from 'node:crypto';
import { COLORS, ERR, MAX_SEATS, NAME_MAX, SEAT_FILL_ORDER, WS_CLOSE_REPLACED } from '../shared/protocol.js';
import { animBudget } from '../shared/timing.js';
import { cryptoRng, rollDie } from './engine/rng.js';
import { EngineError, TOKENS, autoAct, createGame, isLive, move, roll } from './engine/game.js';
import { viewFor } from './view.js';

export const AWAY_ACT_MS = 1000;
export const EMPTY_ROOM_MS = 30 * 60 * 1000;
// Only the host can start the next game or close the room, so a host who stays offline hands that over.
export const HOST_GRACE_MS = 30 * 1000;
const WS_OPEN = 1;

export class RoomError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RoomError';
    this.code = code;
  }
}

/** Trims, strips control characters, collapses whitespace and caps at NAME_MAX; null when nothing is left. */
export function normalizeName(name) {
  if (typeof name !== 'string') return null;
  const clean = name.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim();
  const capped = Array.from(clean).slice(0, NAME_MAX).join('').trim();
  return capped || null;
}

function send(socket, msg) {
  if (!socket || socket.readyState !== WS_OPEN) return;
  try {
    socket.send(JSON.stringify(msg));
  } catch {
    // A socket that fails mid-send is reaped by its close handler.
  }
}

export class Room {
  constructor({ code, config, share = { lan: [], tunnel: null }, rng = cryptoRng, timers = {}, pace = true, onEmpty = () => {} }) {
    this.code = code;
    this.config = { turnSeconds: config.turnSeconds, playTo: config.playTo };
    this.share = share;
    this.rng = rng;
    this.timers = { setTimeout, clearTimeout, now: Date.now, ...timers };
    this.pace = pace;
    this.onEmpty = onEmpty;

    /** @type {Map<string, {id, token, name, seat, socket, connected, away, missed, leaving, wins, played, points}>} */
    this.players = new Map();
    this.byToken = new Map();
    /** seat -> playerId */
    this.seats = new Array(MAX_SEATS).fill(null);
    this.hostId = null;
    this.game = null;
    this.gamePlayerIds = new Set();
    this.gamesStarted = 0;
    this.seq = 0;
    this.closed = false;
    this.closedAt = null;

    this.turnTimer = null;
    this.emptyTimer = null;
    this.hostTimer = null;
    this.turnDeadline = null;
    this.turnMs = 0;
  }

  now() {
    return this.timers.now();
  }

  get status() {
    if (this.closed) return 'closed';
    return this.#live() ? 'playing' : 'lobby';
  }

  /** @returns the new player; with a socket, it is bound and sent `welcome` before the broadcast. */
  join(name, socket = null) {
    this.#assertOpen();
    const clean = normalizeName(name);
    if (!clean) throw new RoomError(ERR.BAD_NAME, `Enter a name of 1 to ${NAME_MAX} characters`);
    const seat = SEAT_FILL_ORDER.find((s) => this.seats[s] === null);
    if (seat === undefined) throw new RoomError(ERR.ROOM_FULL, 'This table is full');

    const id = randomBytes(8).toString('hex');
    const token = randomBytes(16).toString('hex');
    const player = {
      id,
      token,
      name: this.#dedupeName(clean),
      seat,
      socket: null,
      connected: false,
      away: false,
      missed: 0,
      leaving: false,
      wins: 0,
      played: 0,
      points: 0,
    };
    this.players.set(id, player);
    this.byToken.set(token, player);
    this.seats[seat] = id;
    this.hostId ??= id;
    if (socket) this.#attach(player, socket);
    this.#broadcast([]);
    return player;
  }

  hasToken(token) {
    return typeof token === 'string' && this.byToken.has(token);
  }

  resume(token, socket) {
    this.#assertOpen();
    const player = typeof token === 'string' ? this.byToken.get(token) : undefined;
    if (!player) throw new RoomError(ERR.BAD_TOKEN, 'That seat could not be found; join again');
    const old = player.socket;
    const wasAway = player.away;
    this.#attach(player, socket);
    if (old && old !== socket) {
      try {
        old.close(WS_CLOSE_REPLACED, 'Opened in another tab');
      } catch {
        // already closing
      }
    }
    if (wasAway) this.#rescheduleIfActing(player);
    this.#broadcast([]);
    return player;
  }

  disconnect(playerId, socket) {
    const player = this.players.get(playerId);
    if (!player || player.socket !== socket) return;
    player.socket = null;
    player.connected = false;
    if (this.closed) return;
    this.#broadcast([]);
    if (!this.#anyConnected()) this.#armEmptyTimer();
    else if (player.id === this.hostId) this.#armHostTimer();
  }

  leave(playerId) {
    const player = this.players.get(playerId);
    if (!player || this.closed) return;
    const { socket } = player;
    player.socket = null;
    player.connected = false;
    if (this.#live() && this.game.players.includes(player.seat)) {
      player.away = true;
      player.leaving = true;
      this.#passHost(player);
      this.#rescheduleIfActing(player);
    } else {
      this.#remove(player);
    }
    if ([...this.players.values()].every((p) => p.leaving)) {
      this.forceClose();
      this.onEmpty();
      return socket;
    }
    this.#broadcast([]);
    if (!this.#anyConnected()) this.#armEmptyTimer();
    return socket;
  }

  back(playerId) {
    this.#assertOpen();
    const player = this.players.get(playerId);
    if (!player) return;
    player.missed = 0;
    if (!player.away) return;
    player.away = false;
    this.#rescheduleIfActing(player);
    this.#broadcast([]);
  }

  isBound(playerId, socket) {
    return this.players.get(playerId)?.socket === socket;
  }

  start(playerId) {
    this.#assertOpen();
    if (playerId !== this.hostId) throw new RoomError(ERR.NOT_HOST, 'Only the host can start a game');
    const host = this.players.get(playerId);
    host.away = false;
    host.missed = 0;
    const ready = this.#ready();
    if (this.#live() || ready.length < 2)
      throw new RoomError(ERR.CANNOT_START, 'At least two players who are online are needed to start');
    const seats = ready.map((p) => p.seat);
    const first = seats[Math.floor(this.rng() * seats.length)];
    const { game, events } = createGame({ id: ++this.gamesStarted, players: seats, first, playTo: this.config.playTo });
    this.game = game;
    this.gamePlayerIds = new Set(ready.map((p) => p.id));
    for (const p of ready) p.missed = 0;
    this.#afterEvents(events);
  }

  roll(playerId, msg) {
    const player = this.#checkTurn(playerId, msg);
    if (this.game.step !== 'roll') throw new RoomError(ERR.ILLEGAL_ACTION, 'Pick a token to move');
    this.#play(player, () => roll(this.game, player.seat, rollDie(this.rng)));
  }

  move(playerId, msg) {
    const player = this.#checkTurn(playerId, msg);
    if (!Number.isInteger(msg.token) || msg.token < 0 || msg.token >= TOKENS)
      throw new RoomError(ERR.BAD_MESSAGE, 'Token must be 0 to 3');
    this.#play(player, () => move(this.game, player.seat, msg.token));
  }

  close(playerId) {
    this.#assertOpen();
    if (playerId !== this.hostId) throw new RoomError(ERR.NOT_HOST, 'Only the host can close the table');
    this.forceClose();
  }

  forceClose() {
    if (this.closed) return;
    this.#clearTurnTimer();
    this.#clearEmptyTimer();
    this.#clearHostTimer();
    this.closed = true;
    this.closedAt = this.now();
    const msg = { t: 'closed', scoreboard: this.scoreboard() };
    for (const player of this.players.values()) {
      const { socket } = player;
      player.socket = null;
      player.connected = false;
      if (!socket) continue;
      send(socket, msg);
      try {
        socket.close(1000, 'Table closed');
      } catch {
        // already closing
      }
    }
  }

  /** @returns {import('../shared/protocol.js').ScoreRow[]} */
  scoreboard() {
    return [...this.players.values()]
      .map((p) => ({ name: p.name, color: COLORS[p.seat], wins: p.wins, played: p.played, points: p.points }))
      .sort((a, b) => b.wins - a.wins || b.points - a.points);
  }

  #assertOpen() {
    if (this.closed) throw new RoomError(ERR.ROOM_CLOSED, 'This table has been closed');
  }

  #anyConnected() {
    return [...this.players.values()].some((p) => p.connected);
  }

  #live() {
    return this.game !== null && isLive(this.game);
  }

  /** Seated players who would be dealt into a game started now, in seat order. */
  #ready() {
    return [...this.players.values()].filter((p) => p.connected && !p.away).sort((a, b) => a.seat - b.seat);
  }

  #dedupeName(name) {
    const taken = new Set([...this.players.values()].map((p) => p.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let n = 2; ; n++) {
      const suffix = ` ${n}`;
      const candidate = Array.from(name).slice(0, NAME_MAX - suffix.length).join('').trimEnd() + suffix;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  }

  #attach(player, socket) {
    player.socket = socket;
    player.connected = true;
    player.away = false;
    player.leaving = false;
    player.missed = 0;
    this.#clearEmptyTimer();
    if (player.id === this.hostId) this.#clearHostTimer();
    else if (this.hostTimer === null && this.players.get(this.hostId)?.connected === false) this.#armHostTimer();
    send(socket, { t: 'welcome', playerId: player.id, token: player.token, code: this.code, seat: player.seat });
  }

  #remove(player) {
    this.seats[player.seat] = null;
    this.players.delete(player.id);
    this.byToken.delete(player.token);
    this.#passHost(player);
  }

  #passHost(player) {
    if (this.hostId !== player.id) return;
    const candidates = [...this.players.values()].filter((p) => p !== player && !p.leaving);
    this.hostId = (candidates.find((p) => p.connected) ?? candidates[0])?.id ?? null;
  }

  #checkTurn(playerId, msg) {
    this.#assertOpen();
    const player = this.players.get(playerId);
    if (!player) throw new RoomError(ERR.BAD_TOKEN, 'Unknown player');
    const { gameId, turnId } = msg ?? {};
    if (!Number.isInteger(gameId) || !Number.isInteger(turnId)) throw new RoomError(ERR.BAD_MESSAGE, 'Malformed move');
    const game = this.game;
    if (!this.#live() || game.id !== gameId || game.turnId !== turnId)
      throw new RoomError(ERR.STALE_ACTION, 'That turn is already over');
    if (game.toAct !== player.seat) throw new RoomError(ERR.ILLEGAL_ACTION, 'Not your turn');
    return player;
  }

  #play(player, fn) {
    let events;
    try {
      events = fn();
    } catch (err) {
      if (err instanceof EngineError) throw new RoomError(ERR.ILLEGAL_ACTION, err.message);
      throw err;
    }
    player.missed = 0;
    player.away = false;
    this.#afterEvents(events);
  }

  #playerAt(seat) {
    return this.players.get(this.seats[seat]);
  }

  #rescheduleIfActing(player) {
    if (!this.#live() || this.game.toAct !== player.seat) return;
    this.#clearTurnTimer();
    this.#scheduleTurn([]);
  }

  #afterEvents(events) {
    this.#clearTurnTimer();
    if (this.#live()) this.#scheduleTurn(events);
    else this.#endGame();
    this.#broadcast(events);
  }

  #endGame() {
    const { places } = this.game;
    places.forEach((seat, i) => {
      const p = this.#playerAt(seat);
      p.played++;
      p.points += places.length - 1 - i;
      if (i === 0) p.wins++;
    });
    for (const p of [...this.players.values()]) if (p.leaving) this.#remove(p);
  }

  #scheduleTurn(events) {
    const player = this.#playerAt(this.game.toAct);
    const span = player.away ? AWAY_ACT_MS : this.config.turnSeconds * 1000;
    const total = (this.pace ? animBudget(events) : 0) + span;
    this.turnMs = span;
    this.turnDeadline = this.now() + total;
    this.turnTimer = this.timers.setTimeout(() => this.#onTurnTimeout(), total);
  }

  #onTurnTimeout() {
    this.turnTimer = null;
    if (this.closed || !this.#live()) return;
    const seat = this.game.toAct;
    const player = this.#playerAt(seat);
    player.missed++;
    // Two missed turns in a row: stop making the table wait a full clock for someone who walked off.
    if (!player.connected || player.missed >= 2) player.away = true;
    const events = autoAct(this.game, rollDie(this.rng));
    // A missed roll that leaves a choice is played through, so one timeout costs one turn, not two.
    if (this.#live() && this.game.toAct === seat && this.game.step === 'move') events.push(...autoAct(this.game));
    this.#afterEvents(events);
  }

  #broadcast(events) {
    const seq = ++this.seq;
    for (const player of this.players.values()) {
      if (!player.socket) continue;
      send(player.socket, { t: 'update', seq, events, state: viewFor(this, player.id) });
    }
  }

  #clearTurnTimer() {
    if (this.turnTimer !== null) this.timers.clearTimeout(this.turnTimer);
    this.turnTimer = null;
    this.turnDeadline = null;
    this.turnMs = 0;
  }

  #armEmptyTimer() {
    this.#clearEmptyTimer();
    this.emptyTimer = this.timers.setTimeout(() => {
      this.emptyTimer = null;
      this.forceClose();
      this.onEmpty();
    }, EMPTY_ROOM_MS);
  }

  #armHostTimer() {
    this.#clearHostTimer();
    this.hostTimer = this.timers.setTimeout(() => {
      this.hostTimer = null;
      const host = this.players.get(this.hostId);
      if (this.closed || !host || host.connected) return;
      if (![...this.players.values()].some((p) => p.connected && !p.leaving)) return;
      this.#passHost(host);
      this.#broadcast([]);
    }, HOST_GRACE_MS);
  }

  #clearHostTimer() {
    if (this.hostTimer !== null) this.timers.clearTimeout(this.hostTimer);
    this.hostTimer = null;
  }

  #clearEmptyTimer() {
    if (this.emptyTimer !== null) this.timers.clearTimeout(this.emptyTimer);
    this.emptyTimer = null;
  }
}
