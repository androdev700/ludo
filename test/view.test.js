import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SEATS } from '../shared/protocol.js';
import { mulberry32 } from '../server/engine/rng.js';
import { Room } from '../server/room.js';
import { viewFor } from '../server/view.js';

const CONFIG = { turnSeconds: 20, playTo: 'all' };

function liveRoom(n = 3, seed = 7) {
  let now = 1000;
  const timers = { now: () => now, setTimeout: () => 1, clearTimeout: () => {}, tick: (ms) => (now += ms) };
  const room = new Room({ code: 'TEST', config: CONFIG, rng: mulberry32(seed), timers, pace: false });
  const players = [];
  for (let i = 0; i < n; i++) players.push(room.join(`P${i}`, { readyState: 1, send() {}, close() {} }));
  room.start(players[0].id);
  return { room, players, timers };
}

const actor = (room) => [...room.players.values()].find((p) => p.seat === room.game.toAct);

test('the view has the documented shape', () => {
  const { room, players } = liveRoom(3);
  const view = viewFor(room, players[1].id);
  assert.deepEqual(Object.keys(view).sort(), ['game', 'room', 'seats', 'you']);
  assert.deepEqual(view.room, {
    code: 'TEST',
    status: 'playing',
    hostId: players[0].id,
    config: CONFIG,
    share: { lan: [], tunnel: null },
  });
  assert.equal(view.seats.length, MAX_SEATS);
  assert.deepEqual(view.seats[0], {
    seat: 0,
    color: 'red',
    name: 'P0',
    connected: true,
    away: false,
    isHost: true,
    wins: 0,
    inGame: true,
  });
  assert.equal(view.seats[3], null);
  assert.deepEqual(Object.keys(view.game).sort(), [
    'dice',
    'diceSeat',
    'gameId',
    'movable',
    'phase',
    'places',
    'players',
    'remainingMs',
    'sixes',
    'step',
    'toAct',
    'tokens',
    'turnId',
    'turnMs',
  ]);
  assert.equal(view.game.phase, 'playing');
  assert.equal(view.game.step, 'roll');
  assert.equal(view.game.dice, null);
  assert.equal(view.game.diceSeat, null);
  assert.deepEqual(view.game.movable, []);
  assert.deepEqual(view.game.places, []);
  assert.deepEqual(Object.keys(view.game.tokens).sort(), ['0', '1', '2']);
  for (const t of Object.values(view.game.tokens)) assert.deepEqual(t, [-1, -1, -1, -1]);
  assert.equal(view.game.turnMs, CONFIG.turnSeconds * 1000);
  assert.deepEqual(Object.keys(view.you).sort(), ['isHost', 'legal', 'playerId', 'seat']);
  assert.equal(view.you.seat, players[1].seat);
  assert.equal(view.you.isHost, false);
  const json = JSON.stringify(view);
  for (const p of players) assert.ok(!json.includes(p.token), 'resume tokens never appear in a view');
});

test('legal is set only for the player to act, and follows the step', () => {
  const { room, players } = liveRoom(3);
  for (let i = 0; i < 200 && room.game.phase === 'playing'; i++) {
    const p = actor(room);
    for (const viewer of players) {
      const { legal } = viewFor(room, viewer.id).you;
      if (viewer !== p) assert.equal(legal, null);
      else if (room.game.step === 'roll') assert.deepEqual(legal, { roll: true, move: [] });
      else assert.deepEqual(legal, { roll: false, move: room.game.movable });
    }
    const v = viewFor(room, p.id).game;
    assert.deepEqual(v.movable, room.game.step === 'move' ? room.game.movable : []);
    const turn = { gameId: room.game.id, turnId: room.game.turnId };
    if (room.game.step === 'roll') room.roll(p.id, turn);
    else room.move(p.id, { ...turn, token: room.game.movable[0] });
  }
});

test('remainingMs counts down; the view is a copy of the game', () => {
  const { room, players, timers } = liveRoom(2);
  const before = viewFor(room, players[0].id).game;
  timers.tick(4000);
  assert.equal(viewFor(room, players[0].id).game.remainingMs, before.remainingMs - 4000);
  before.tokens[0][0] = 56;
  before.players.push(3);
  assert.equal(room.game.tokens[0][0], -1);
  assert.equal(room.game.players.length, 2);
});

test('a viewer without a seat sees seat -1 and no legal moves', () => {
  const { room } = liveRoom(2);
  const view = viewFor(room, 'nobody');
  assert.equal(view.you.seat, -1);
  assert.equal(view.you.legal, null);
  assert.equal(view.you.isHost, false);
});

test('before any game the view has no game and status lobby', () => {
  const room = new Room({ code: 'TEST', config: CONFIG });
  const p = room.join('Solo');
  const view = viewFor(room, p.id);
  assert.equal(view.game, null);
  assert.equal(view.room.status, 'lobby');
  assert.equal(view.you.legal, null);
  assert.equal(view.seats[0].inGame, false);
  assert.equal(view.seats[0].connected, false);
});
