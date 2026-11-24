import { ERR, MAX_SEATS, PLAY_TO_OPTIONS } from '../../shared/protocol.js';
import { HOME, LAST_TRACK, TRACK_LEN, YARD, globalIndex, isSafe } from '../../shared/board.js';

export class EngineError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
  }
}

export const TOKENS = 4;
const SIXES_LIMIT = 3;

const isSeat = (s) => Number.isInteger(s) && s >= 0 && s < MAX_SEATS;

/**
 * @returns {{game: object, events: object[]}} events = gameStart + the first turn.
 * Turn order is clockwise (ascending seat number) starting from `first`.
 */
export function createGame({ id, players, first, playTo }) {
  const seats = [...new Set(players)].sort((a, b) => a - b);
  if (seats.length < 2 || seats.length !== players.length || !seats.every(isSeat))
    throw new EngineError(ERR.CANNOT_START, 'A game needs 2 to 4 distinct seats');
  if (!seats.includes(first)) throw new EngineError(ERR.CANNOT_START, 'The first player must be in the game');
  if (!PLAY_TO_OPTIONS.includes(playTo)) throw new EngineError(ERR.CANNOT_START, 'Invalid finish rule');

  const at = seats.indexOf(first);
  const order = [...seats.slice(at), ...seats.slice(0, at)];
  const game = {
    id,
    playTo,
    phase: 'playing',
    players: order,
    tokens: Object.fromEntries(order.map((s) => [s, new Array(TOKENS).fill(YARD)])),
    toAct: null,
    step: null,
    turnId: 0,
    dice: null,
    diceSeat: null,
    sixes: 0,
    movable: [],
    places: [],
  };
  const events = [{ e: 'gameStart', gameId: id, players: [...order], first }];
  beginTurn(game, first, null, events);
  return { game, events };
}

export const isLive = (game) => game !== null && game.phase === 'playing';

export function legal(game, seat) {
  if (!game || !isLive(game) || game.toAct !== seat) return null;
  return { roll: game.step === 'roll', move: game.step === 'move' ? [...game.movable] : [] };
}

export function movableTokens(positions, value) {
  const out = [];
  positions.forEach((pos, token) => {
    if (pos === YARD ? value === 6 : pos + value <= HOME) out.push(token);
  });
  return out;
}

export const targetOf = (from, value) => (from === YARD ? 0 : from + value);

/** Opponent tokens a token of `seat` landing on `to` would capture. */
export function capturesAt(game, seat, to) {
  if (isSafe(seat, to)) return [];
  const g = globalIndex(seat, to);
  const out = [];
  for (const other of game.players) {
    if (other === seat) continue;
    game.tokens[other].forEach((pos, token) => {
      if (globalIndex(other, pos) === g) out.push({ seat: other, token, from: pos });
    });
  }
  return out;
}

export function roll(game, seat, value) {
  assertTurn(game, seat, 'roll');
  if (!Number.isInteger(value) || value < 1 || value > 6) throw new EngineError(ERR.ILLEGAL_ACTION, 'Bad die value');
  const events = [];
  game.dice = value;
  game.diceSeat = seat;
  game.sixes = value === 6 ? game.sixes + 1 : 0;
  events.push({ e: 'roll', seat, value, sixes: game.sixes });

  if (game.sixes === SIXES_LIMIT) {
    pass(game, seat, 'threeSixes', events);
    return events;
  }
  const movable = movableTokens(game.tokens[seat], value);
  if (movable.length === 0) {
    if (value === 6) beginTurn(game, seat, 'six', events);
    else pass(game, seat, 'noMoves', events);
    return events;
  }
  const positions = new Set(movable.map((t) => game.tokens[seat][t]));
  if (positions.size === 1) {
    applyMove(game, seat, movable[0], events);
    return events;
  }
  game.step = 'move';
  game.movable = movable;
  events.push({ e: 'turn', seat, turnId: ++game.turnId, step: 'move', bonus: null, movable: [...movable] });
  return events;
}

export function move(game, seat, token) {
  assertTurn(game, seat, 'move');
  if (!game.movable.includes(token)) throw new EngineError(ERR.ILLEGAL_ACTION, 'That token cannot move');
  const events = [];
  applyMove(game, seat, token, events);
  return events;
}

/** Plays the current step for whoever is to act: rolls `value` in step 'roll', else picks a token. */
export function autoAct(game, value) {
  if (!isLive(game)) throw new EngineError(ERR.ILLEGAL_ACTION, 'The game is over');
  if (game.step === 'roll') return roll(game, game.toAct, value);
  return move(game, game.toAct, pickMove(game));
}

/** Timeout/away heuristic: capture > reach home > enter > escape a threat > furthest token. */
export function pickMove(game) {
  const seat = game.toAct;
  const mine = game.tokens[seat];
  let best = null;
  for (const token of game.movable) {
    const from = mine[token];
    const to = targetOf(from, game.dice);
    let rank = 0;
    if (capturesAt(game, seat, to).length) rank = 4;
    else if (to === HOME) rank = 3;
    else if (from === YARD) rank = 2;
    else if (threatened(game, seat, from)) rank = 1;
    if (!best || rank > best.rank || (rank === best.rank && from > best.from)) best = { token, rank, from };
  }
  return best.token;
}

/** True when an opponent token on the main track is 1..6 squares behind `pos` and would still be on the track. */
export function threatened(game, seat, pos) {
  if (isSafe(seat, pos)) return false;
  const g = globalIndex(seat, pos);
  for (const other of game.players) {
    if (other === seat) continue;
    for (const p of game.tokens[other]) {
      const og = globalIndex(other, p);
      if (og === null) continue;
      const d = (g - og + TRACK_LEN) % TRACK_LEN;
      if (d >= 1 && d <= 6 && p + d <= LAST_TRACK) return true;
    }
  }
  return false;
}

/** Sum of positions; orders unfinished players when the game ends early. */
export const progress = (game, seat) => game.tokens[seat].reduce((sum, pos) => sum + pos, 0);

function assertTurn(game, seat, step) {
  if (!isLive(game)) throw new EngineError(ERR.ILLEGAL_ACTION, 'The game is over');
  if (game.toAct !== seat) throw new EngineError(ERR.ILLEGAL_ACTION, 'Not your turn');
  if (game.step !== step)
    throw new EngineError(ERR.ILLEGAL_ACTION, step === 'roll' ? 'Pick a token to move' : 'Roll the die first');
}

function beginTurn(game, seat, bonus, events) {
  if (bonus === null) game.sixes = 0;
  game.toAct = seat;
  game.step = 'roll';
  game.movable = [];
  events.push({ e: 'turn', seat, turnId: ++game.turnId, step: 'roll', bonus, movable: [] });
}

function pass(game, seat, reason, events) {
  events.push({ e: 'pass', seat, reason });
  beginTurn(game, nextSeat(game, seat), null, events);
}

function nextSeat(game, seat) {
  const { players, places } = game;
  const at = players.indexOf(seat);
  for (let i = 1; i <= players.length; i++) {
    const s = players[(at + i) % players.length];
    if (!places.includes(s)) return s;
  }
  return null;
}

function applyMove(game, seat, token, events) {
  const value = game.dice;
  const mine = game.tokens[seat];
  const from = mine[token];
  const to = targetOf(from, value);
  const captured = capturesAt(game, seat, to);
  mine[token] = to;
  for (const c of captured) game.tokens[c.seat][c.token] = YARD;
  events.push({ e: 'move', seat, token, from, to, captured });

  if (mine.every((pos) => pos === HOME)) {
    game.places.push(seat);
    events.push({ e: 'finish', seat, place: game.places.length });
    const left = game.players.length - game.places.length;
    if (game.playTo === 'first' || left <= 1) endGame(game, events);
    else beginTurn(game, nextSeat(game, seat), null, events);
    return;
  }
  const bonus = captured.length ? 'capture' : to === HOME ? 'home' : value === 6 ? 'six' : null;
  beginTurn(game, bonus ? seat : nextSeat(game, seat), bonus, events);
}

function endGame(game, events) {
  const rest = game.players.filter((s) => !game.places.includes(s));
  rest.sort((a, b) => progress(game, b) - progress(game, a));
  game.places.push(...rest);
  game.phase = 'complete';
  game.toAct = null;
  game.step = null;
  game.movable = [];
  events.push({ e: 'gameEnd', places: [...game.places] });
}
