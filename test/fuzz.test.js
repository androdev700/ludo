import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOME, SAFE_SQUARES, YARD, globalIndex } from '../shared/board.js';
import { mulberry32, rollDie } from '../server/engine/rng.js';
import { autoAct, createGame, legal, move, roll } from '../server/engine/game.js';

const GAMES = 3000;
const MAX_ACTIONS = 5000;
const SEAT_SETS = [[0, 2], [1, 3], [0, 1, 2], [0, 1, 3], [0, 1, 2, 3], [2, 3]];

function checkState(game) {
  const squares = new Map();
  for (const seat of game.players) {
    const tokens = game.tokens[seat];
    assert.equal(tokens.length, 4);
    for (const pos of tokens) {
      assert.ok(Number.isInteger(pos) && pos >= YARD && pos <= HOME, `token position ${pos}`);
      const g = globalIndex(seat, pos);
      if (g === null || SAFE_SQUARES.has(g)) continue;
      const other = squares.get(g);
      assert.ok(other === undefined || other === seat, `seats ${other} and ${seat} share unsafe square ${g}`);
      squares.set(g, seat);
    }
    // Once complete, places also ranks the players who never finished.
    if (game.phase === 'playing') assert.equal(tokens.every((p) => p === HOME), game.places.includes(seat), 'finished <=> all home');
    else if (tokens.every((p) => p === HOME)) assert.ok(game.places.includes(seat));
  }
  if (game.phase === 'playing') {
    assert.ok(game.players.includes(game.toAct) && !game.places.includes(game.toAct), 'toAct is a live player');
    assert.ok(game.sixes >= 0 && game.sixes < 3);
    for (const s of game.players) assert.equal(legal(game, s) !== null, s === game.toAct);
  }
}

/** Checks one batch of events against the state before (`prev`) and after it. */
function checkEvents(events, prev, game) {
  assert.ok(events.length >= 2, 'a step emits at least two events');
  const tokens = JSON.parse(JSON.stringify(prev.tokens));
  let dice = prev.dice;
  let turnId = prev.turnId;
  let awaitingTurn = false;
  for (const ev of events) {
    switch (ev.e) {
      case 'roll':
        assert.equal(ev.seat, prev.toAct);
        dice = ev.value;
        awaitingTurn = true;
        break;
      case 'move': {
        assert.equal(ev.seat, prev.toAct);
        assert.equal(ev.to, ev.from === YARD ? 0 : ev.from + dice);
        assert.equal(tokens[ev.seat][ev.token], ev.from);
        if (ev.from === YARD) assert.equal(dice, 6);
        tokens[ev.seat][ev.token] = ev.to;
        for (const c of ev.captured) {
          assert.notEqual(c.seat, ev.seat);
          assert.equal(globalIndex(c.seat, c.from), globalIndex(ev.seat, ev.to));
          assert.ok(!SAFE_SQUARES.has(globalIndex(ev.seat, ev.to)));
          assert.equal(tokens[c.seat][c.token], c.from);
          tokens[c.seat][c.token] = YARD;
        }
        awaitingTurn = true;
        break;
      }
      case 'pass':
        assert.equal(ev.seat, prev.toAct);
        awaitingTurn = true;
        break;
      case 'turn':
        assert.equal(ev.turnId, ++turnId);
        assert.equal(ev.movable.length > 0, ev.step === 'move');
        awaitingTurn = false;
        break;
      case 'finish':
        assert.ok(tokens[ev.seat].every((p) => p === HOME));
        break;
      case 'gameEnd':
        assert.equal(ev, events.at(-1));
        awaitingTurn = false;
        break;
      default:
        assert.fail(`unexpected event ${ev.e}`);
    }
  }
  assert.ok(!awaitingTurn, 'every roll/move/pass is followed by a turn or the end of the game');
  assert.deepEqual(tokens, game.tokens, 'events replay to the new state');
  const last = events.at(-1);
  if (game.phase === 'playing') {
    assert.equal(last.e, 'turn');
    assert.equal(last.seat, game.toAct);
    assert.equal(last.step, game.step);
    assert.equal(last.turnId, game.turnId);
    assert.deepEqual(last.movable, game.movable);
  }
}

test(`seeded fuzz: ${GAMES} random games keep every invariant and always finish`, () => {
  const rng = mulberry32(20261124);
  const stats = { captures: 0, threeSixes: 0, noMoves: 0, autoMoves: 0, choices: 0, first: 0, all: 0 };
  for (let n = 0; n < GAMES; n++) {
    const seats = SEAT_SETS[n % SEAT_SETS.length];
    const playTo = n % 2 ? 'all' : 'first';
    const first = seats[Math.floor(rng() * seats.length)];
    const { game, events: startEvents } = createGame({ id: n + 1, players: seats, first, playTo });
    assert.deepEqual(startEvents.map((e) => e.e), ['gameStart', 'turn']);
    const finishes = [];
    let actions = 0;
    while (game.phase === 'playing') {
      assert.ok(++actions < MAX_ACTIONS, 'game terminates');
      const prev = { toAct: game.toAct, dice: game.dice, turnId: game.turnId, tokens: JSON.parse(JSON.stringify(game.tokens)) };
      let events;
      const r = rng();
      if (game.step === 'roll') events = roll(game, game.toAct, rollDie(rng));
      else if (r < 0.3) events = autoAct(game);
      else events = move(game, game.toAct, game.movable[Math.floor(rng() * game.movable.length)]);
      if (events[0].e === 'roll' && events[1].e === 'move') stats.autoMoves++;
      if (events.at(-1).e === 'turn' && events.at(-1).step === 'move') stats.choices++;
      for (const ev of events) {
        if (ev.e === 'move') stats.captures += ev.captured.length;
        if (ev.e === 'pass') stats[ev.reason]++;
        if (ev.e === 'finish') finishes.push(ev);
      }
      checkEvents(events, prev, game);
      checkState(game);
    }
    stats[playTo]++;
    assert.deepEqual([...game.places].sort(), [...seats].sort(), 'places cover every player once');
    finishes.forEach((f, i) => {
      assert.equal(f.place, i + 1);
      assert.equal(game.places[i], f.seat);
    });
    assert.equal(finishes.length, playTo === 'first' ? 1 : seats.length - 1);
  }
  for (const [k, v] of Object.entries(stats)) assert.ok(v > 0, `fuzz exercised ${k}`);
});
