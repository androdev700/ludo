import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ERR } from '../shared/protocol.js';
import { globalIndex } from '../shared/board.js';
import {
  EngineError,
  autoAct,
  createGame,
  legal,
  move,
  pickMove,
  roll,
  threatened,
} from '../server/engine/game.js';

/** A game with tokens placed by hand; `toAct` defaults to `first`. */
function setup({ players = [0, 2], first = players[0], playTo = 'all', tokens = {}, places = [] } = {}) {
  const { game } = createGame({ id: 1, players, first, playTo });
  for (const [seat, pos] of Object.entries(tokens)) game.tokens[seat] = [...pos];
  game.places.push(...places);
  return game;
}

/** Seat `seat`'s relative position for the square `seat0Pos` of seat 0. */
const sameSquare = (seat, seat0Pos) => (seat0Pos - 13 * seat + 52) % 52;
const kinds = (events) => events.map((ev) => ev.e);
const lastTurn = (events) => events.filter((ev) => ev.e === 'turn').at(-1);

function assertEngineError(fn, code = ERR.ILLEGAL_ACTION) {
  assert.throws(fn, (err) => err instanceof EngineError && err.code === code);
}

test('createGame orders players clockwise from the first and opens with a roll', () => {
  const { game, events } = createGame({ id: 7, players: [3, 0, 2], first: 2, playTo: 'all' });
  assert.deepEqual(game.players, [2, 3, 0]);
  assert.deepEqual(events, [
    { e: 'gameStart', gameId: 7, players: [2, 3, 0], first: 2 },
    { e: 'turn', seat: 2, turnId: 1, step: 'roll', bonus: null, movable: [] },
  ]);
  assert.deepEqual(game.tokens, { 0: [-1, -1, -1, -1], 2: [-1, -1, -1, -1], 3: [-1, -1, -1, -1] });
  assert.deepEqual(legal(game, 2), { roll: true, move: [] });
  assert.equal(legal(game, 3), null);

  assertEngineError(() => createGame({ id: 1, players: [0], first: 0, playTo: 'all' }), ERR.CANNOT_START);
  assertEngineError(() => createGame({ id: 1, players: [0, 0], first: 0, playTo: 'all' }), ERR.CANNOT_START);
  assertEngineError(() => createGame({ id: 1, players: [0, 4], first: 0, playTo: 'all' }), ERR.CANNOT_START);
  assertEngineError(() => createGame({ id: 1, players: [0, 1], first: 2, playTo: 'all' }), ERR.CANNOT_START);
  assertEngineError(() => createGame({ id: 1, players: [0, 1], first: 0, playTo: 'most' }), ERR.CANNOT_START);
});

test('a token needs a 6 to leave the yard; no legal move passes the turn', () => {
  const game = setup();
  const events = roll(game, 0, 5);
  assert.deepEqual(events, [
    { e: 'roll', seat: 0, value: 5, sixes: 0 },
    { e: 'pass', seat: 0, reason: 'noMoves' },
    { e: 'turn', seat: 2, turnId: 2, step: 'roll', bonus: null, movable: [] },
  ]);
  assert.equal(game.dice, 5);
  assert.equal(game.diceSeat, 0);
});

test('a 6 with every token in the yard enters one automatically and earns an extra roll', () => {
  const game = setup();
  const events = roll(game, 0, 6);
  assert.deepEqual(events, [
    { e: 'roll', seat: 0, value: 6, sixes: 1 },
    { e: 'move', seat: 0, token: 0, from: -1, to: 0, captured: [] },
    { e: 'turn', seat: 0, turnId: 2, step: 'roll', bonus: 'six', movable: [] },
  ]);
  assert.deepEqual(game.tokens[0], [0, -1, -1, -1]);
  assert.equal(game.sixes, 1);
});

test('a 6 with no legal move still earns the extra roll, without a pass', () => {
  const game = setup({ tokens: { 0: [56, 56, 56, 53] } });
  const events = roll(game, 0, 6);
  assert.deepEqual(kinds(events), ['roll', 'turn']);
  assert.deepEqual(lastTurn(events), { e: 'turn', seat: 0, turnId: 2, step: 'roll', bonus: 'six', movable: [] });
});

test('a token cannot overshoot home', () => {
  const game = setup({ tokens: { 0: [53, 10, -1, -1] } });
  const events = roll(game, 0, 4);
  assert.deepEqual(kinds(events), ['roll', 'move', 'turn'], 'only token 1 can move a 4, so it moves itself');
  assert.deepEqual(events[1], { e: 'move', seat: 0, token: 1, from: 10, to: 14, captured: [] });
  assert.equal(lastTurn(events).seat, 2);
});

test('reaching home with the exact count earns an extra roll', () => {
  const game = setup({ tokens: { 0: [53, 10, -1, -1] } });
  const events = roll(game, 0, 3);
  assert.deepEqual(events.at(-1), { e: 'turn', seat: 0, turnId: 2, step: 'move', bonus: null, movable: [0, 1] });
  assertEngineError(() => move(game, 0, 2));
  const moved = move(game, 0, 0);
  assert.deepEqual(moved, [
    { e: 'move', seat: 0, token: 0, from: 53, to: 56, captured: [] },
    { e: 'turn', seat: 0, turnId: 3, step: 'roll', bonus: 'home', movable: [] },
  ]);
});

test('landing on a non-safe square captures every opponent token there', () => {
  const opp = sameSquare(2, 3);
  const game = setup({ players: [0, 1, 2], tokens: { 0: [1, -1, -1, -1], 2: [opp, opp, 40, -1], 1: [10, -1, -1, -1] } });
  assert.equal(globalIndex(2, opp), 3);
  const events = roll(game, 0, 2);
  assert.deepEqual(events, [
    { e: 'roll', seat: 0, value: 2, sixes: 0 },
    {
      e: 'move',
      seat: 0,
      token: 0,
      from: 1,
      to: 3,
      captured: [
        { seat: 2, token: 0, from: opp },
        { seat: 2, token: 1, from: opp },
      ],
    },
    { e: 'turn', seat: 0, turnId: 2, step: 'roll', bonus: 'capture', movable: [] },
  ]);
  assert.deepEqual(game.tokens[2], [-1, -1, 40, -1]);
  assert.deepEqual(game.tokens[1], [10, -1, -1, -1]);
});

test('no capture on star or start squares; opponents share them', () => {
  const star = sameSquare(2, 8);
  const game = setup({ tokens: { 0: [5, -1, -1, -1], 2: [star, -1, -1, -1] } });
  let events = roll(game, 0, 3);
  assert.deepEqual(events[1], { e: 'move', seat: 0, token: 0, from: 5, to: 8, captured: [] });
  assert.deepEqual(game.tokens[2], [star, -1, -1, -1]);
  assert.equal(lastTurn(events).seat, 2, 'no bonus without a capture');

  // Seat 2's start square is seat 0's position 26; entering there does not capture seat 0.
  game.tokens[0] = [26, -1, -1, -1];
  game.tokens[2] = [-1, -1, -1, -1];
  events = roll(game, 2, 6);
  assert.deepEqual(events[1], { e: 'move', seat: 2, token: 0, from: -1, to: 0, captured: [] });
  assert.deepEqual(game.tokens[0], [26, -1, -1, -1]);
});

test('own tokens stack; when every movable token shares a square the move is automatic', () => {
  const game = setup({ tokens: { 0: [12, 12, 56, -1] } });
  const events = roll(game, 0, 4);
  assert.deepEqual(kinds(events), ['roll', 'move', 'turn']);
  assert.deepEqual(events[1], { e: 'move', seat: 0, token: 0, from: 12, to: 16, captured: [] });

  game.tokens[0] = [16, 12, -1, -1];
  roll(game, 2, 1);
  const choose = roll(game, 0, 4);
  assert.deepEqual(choose.at(-1), { e: 'turn', seat: 0, turnId: 4, step: 'move', bonus: null, movable: [0, 1] });
  move(game, 0, 1);
  assert.deepEqual(game.tokens[0], [16, 16, -1, -1]);
});

test('three sixes in a row forfeit the turn with no move for the third', () => {
  const game = setup({ tokens: { 0: [10, 20, -1, -1] } });
  let events = roll(game, 0, 6);
  assert.deepEqual(events.at(-1).movable, [0, 1, 2, 3]);
  events = move(game, 0, 0);
  assert.deepEqual(lastTurn(events), { e: 'turn', seat: 0, turnId: 3, step: 'roll', bonus: 'six', movable: [] });
  events = roll(game, 0, 6);
  assert.equal(events[0].sixes, 2);
  move(game, 0, 1);
  const before = [...game.tokens[0]];
  events = roll(game, 0, 6);
  assert.deepEqual(events, [
    { e: 'roll', seat: 0, value: 6, sixes: 3 },
    { e: 'pass', seat: 0, reason: 'threeSixes' },
    { e: 'turn', seat: 2, turnId: 6, step: 'roll', bonus: null, movable: [] },
  ]);
  assert.deepEqual(game.tokens[0], before);
  assert.equal(game.sixes, 0);
});

test('the six count resets on a non-6 and on a new turn, and carries through a capture bonus', () => {
  const opp = sameSquare(2, 16);
  const game = setup({ tokens: { 0: [10, 30, -1, -1], 2: [opp, -1, -1, -1] } });
  roll(game, 0, 6);
  let events = move(game, 0, 0);
  assert.equal(events[0].captured.length, 1);
  assert.deepEqual(lastTurn(events).bonus, 'capture');
  assert.equal(game.sixes, 1);
  events = roll(game, 0, 6);
  assert.equal(events[0].sixes, 2);
  move(game, 0, 1);
  events = roll(game, 0, 2);
  assert.equal(events[0].sixes, 0);
  if (game.step === 'move') move(game, 0, game.movable[0]);
  assert.equal(game.toAct, 2);
  assert.equal(game.sixes, 0);
});

test('a plain roll hands the turn on with no bonus', () => {
  const game = setup({ tokens: { 0: [4, -1, -1, -1] } });
  const events = roll(game, 0, 3);
  assert.deepEqual(kinds(events), ['roll', 'move', 'turn']);
  assert.equal(lastTurn(events).seat, 2);
  assert.equal(lastTurn(events).bonus, null);
});

test("playTo 'first': the first finisher ends the game; the rest are placed by progress", () => {
  const game = setup({
    players: [0, 1, 2],
    playTo: 'first',
    tokens: { 0: [56, 56, 56, 55], 1: [10, -1, -1, -1], 2: [30, 5, -1, -1] },
  });
  const events = roll(game, 0, 1);
  assert.deepEqual(events.slice(1), [
    { e: 'move', seat: 0, token: 3, from: 55, to: 56, captured: [] },
    { e: 'finish', seat: 0, place: 1 },
    { e: 'gameEnd', places: [0, 2, 1] },
  ]);
  assert.equal(game.phase, 'complete');
  assert.deepEqual(game.places, [0, 2, 1]);
  assert.equal(game.toAct, null);
  assert.equal(game.step, null);
  for (const s of [0, 1, 2]) assert.equal(legal(game, s), null);
  assertEngineError(() => roll(game, 0, 1));
  assertEngineError(() => autoAct(game, 1));
});

test("playTo 'all': finishers are skipped, their bonus is dropped, the last player takes last place", () => {
  const game = setup({
    players: [0, 1, 2],
    tokens: { 0: [56, 56, 56, 50], 1: [56, 56, 56, 54], 2: [3, -1, -1, -1] },
  });
  let events = roll(game, 0, 6);
  assert.deepEqual(events.slice(1), [
    { e: 'move', seat: 0, token: 3, from: 50, to: 56, captured: [] },
    { e: 'finish', seat: 0, place: 1 },
    { e: 'turn', seat: 1, turnId: 2, step: 'roll', bonus: null, movable: [] },
  ]);
  roll(game, 1, 1);
  events = roll(game, 2, 1);
  assert.equal(lastTurn(events).seat, 1, 'seat 0 is skipped');
  events = roll(game, 1, 1);
  assert.deepEqual(events.slice(1), [
    { e: 'move', seat: 1, token: 3, from: 55, to: 56, captured: [] },
    { e: 'finish', seat: 1, place: 2 },
    { e: 'gameEnd', places: [0, 1, 2] },
  ]);
  assert.equal(game.phase, 'complete');
});

test('turn validation: wrong seat, wrong step, unmovable token', () => {
  const game = setup({ tokens: { 0: [10, 20, -1, -1] } });
  assertEngineError(() => roll(game, 2, 3));
  assertEngineError(() => move(game, 0, 0));
  assertEngineError(() => roll(game, 0, 7));
  assertEngineError(() => roll(game, 0, 0));
  roll(game, 0, 3);
  assert.deepEqual(legal(game, 0), { roll: false, move: [0, 1] });
  assertEngineError(() => roll(game, 0, 3));
  assertEngineError(() => move(game, 0, 2));
  assertEngineError(() => move(game, 2, 0));
});

test('autoAct rolls in step roll and picks with the heuristic in step move', () => {
  const capture = sameSquare(2, 14);
  const game = setup({ tokens: { 0: [10, 40, 52, -1], 2: [capture, -1, -1, -1] } });
  autoAct(game, 4);
  assert.equal(game.step, 'move');
  assert.equal(pickMove(game), 0, 'capture beats everything');
  const events = autoAct(game);
  assert.equal(events[0].captured.length, 1);

  const g = (tokens, value, extra = {}) => {
    const x = setup({ tokens: { 0: tokens, ...extra } });
    roll(x, 0, value);
    return pickMove(x);
  };
  assert.equal(g([10, 40, 50, -1], 6), 2, 'reaching home beats entering');
  assert.equal(g([10, 40, 20, -1], 6), 3, 'entering beats running');
  const hunter = sameSquare(2, 8);
  assert.equal(g([12, 30, -1, -1], 2, { 2: [hunter, -1, -1, -1] }), 0, 'escape the threatened token');
  assert.equal(g([12, 30, -1, -1], 2), 1, 'otherwise the furthest token');
});

test('threatened sees opponents 1..6 behind on the main track only', () => {
  const game = setup({ tokens: { 0: [12, 9, 14, -1], 2: [sameSquare(2, 6), -1, -1, -1] } });
  assert.equal(threatened(game, 0, 12), true);
  assert.equal(threatened(game, 0, 9), true);
  assert.equal(threatened(game, 0, 47), false, 'star squares are safe');
  assert.equal(threatened(game, 0, 14), false, 'eight behind is out of reach');
  // An opponent near its own home column turns off before reaching the square.
  const g2 = setup({ tokens: { 0: [-1, -1, -1, -1], 2: [49, -1, -1, -1] } });
  assert.equal(threatened(g2, 0, 24), true, 'one ahead of it, still on its track');
  assert.equal(threatened(g2, 0, 25), false, 'two ahead of it is past its home column entry');
  assert.equal(threatened(g2, 0, -1), false);
  assert.equal(threatened(g2, 0, 53), false);
});
