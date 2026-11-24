import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { ERR, WS_CLOSE_REPLACED } from '../shared/protocol.js';
import { animBudget } from '../shared/timing.js';
import { mulberry32 } from '../server/engine/rng.js';
import { AWAY_ACT_MS, EMPTY_ROOM_MS, HOST_GRACE_MS } from '../server/room.js';
import { RoomManager } from '../server/rooms.js';
import { startServer } from '../server/index.js';

const CONFIG = { turnSeconds: 15, playTo: 'first' };
const TURN_MS = CONFIG.turnSeconds * 1000;

function fakeTimers() {
  let now = 0;
  let nextId = 1;
  const pending = new Map();
  return {
    now: () => now,
    setTimeout: (fn, ms) => {
      pending.set(nextId, { at: now + ms, fn });
      return nextId++;
    },
    clearTimeout: (id) => pending.delete(id),
    pending: () => pending.size,
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let due = null;
        for (const [id, t] of pending) if (t.at <= end && (!due || t.at < due[1].at)) due = [id, t];
        if (!due) break;
        pending.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
  };
}

function fakeSocket() {
  return {
    readyState: 1,
    sent: [],
    closedWith: null,
    send(data) {
      this.sent.push(JSON.parse(data));
    },
    close(code) {
      this.closedWith = code ?? 1005;
      this.readyState = 3;
    },
    last(t = 'update') {
      return this.sent.filter((m) => m.t === t).at(-1);
    },
  };
}

/** rng that replays `script` first (die faces as {die: n}, raw floats otherwise), then a seeded stream. */
function scriptedRng(script, seed = 1) {
  const rest = mulberry32(seed);
  const queue = [...script];
  return () => {
    if (!queue.length) return rest();
    const next = queue.shift();
    return typeof next === 'object' ? (next.die - 0.5) / 6 : next;
  };
}

function setup(n, { config = CONFIG, seed = 1, pace = true, script = [] } = {}) {
  const timers = fakeTimers();
  const manager = new RoomManager({ roomOptions: { timers, rng: scriptedRng(script, seed), pace } });
  const sockets = [fakeSocket()];
  const { room, player: host } = manager.create('Host', config, sockets[0]);
  const players = [host];
  for (let i = 1; i < n; i++) {
    sockets.push(fakeSocket());
    players.push(room.join(`P${i}`, sockets[i]));
  }
  return { timers, manager, room, players, sockets };
}

const playerAt = (room, seat) => [...room.players.values()].find((p) => p.seat === seat);
const toActPlayer = (room) => playerAt(room, room.game.toAct);
const turnOf = (room) => ({ gameId: room.game.id, turnId: room.game.turnId });
const kinds = (msg) => msg.events.map((ev) => ev.e);

function step(room) {
  const p = toActPlayer(room);
  if (room.game.step === 'roll') room.roll(p.id, turnOf(room));
  else room.move(p.id, { ...turnOf(room), token: room.game.movable.at(-1) });
}

function playOut(room) {
  for (let i = 0; room.status === 'playing'; i++) {
    assert.ok(i < 5000, 'game ends');
    step(room);
  }
}

function assertRoomError(fn, code) {
  assert.throws(fn, (err) => err.code === code);
}

test('create and join send welcome then updates; seats fill opposite corners first', () => {
  const { room, players, sockets } = setup(4);
  assert.deepEqual(
    players.map((p) => p.seat),
    [0, 2, 1, 3],
  );
  const [hostSock, p1Sock] = sockets;
  assert.deepEqual(hostSock.sent[0], { t: 'welcome', playerId: players[0].id, token: players[0].token, code: room.code, seat: 0 });
  assert.match(room.code, /^[A-HJ-NP-Z2-9]{4}$/);
  assert.match(players[0].token, /^[0-9a-f]{32}$/);
  assert.equal(hostSock.sent[1].t, 'update');
  assert.deepEqual(hostSock.sent[1].events, []);
  assert.equal(hostSock.sent[1].state.room.status, 'lobby');
  assert.equal(p1Sock.sent[0].seat, 2);
  const u = hostSock.last();
  assert.equal(u.seq, sockets[3].last().seq);
  assert.deepEqual(
    u.state.seats.map((s) => [s.name, s.color]),
    [
      ['Host', 'red'],
      ['P2', 'green'],
      ['P1', 'yellow'],
      ['P3', 'blue'],
    ],
  );
  assertRoomError(() => room.join('Fifth', fakeSocket()), ERR.ROOM_FULL);
});

test('names are trimmed, capped and de-duplicated; bad config is rejected', () => {
  const { room, manager } = setup(1);
  assert.equal(room.join('  Host  ').name, 'Host 2');
  assert.equal(room.join('ABCDEFGHIJKLMNOPQRSTUVWXYZ').name, 'ABCDEFGHIJKLMNOP');
  assert.equal(room.join('abcdefghijklmnopq').name, 'abcdefghijklmn 2');
  assertRoomError(() => room.join('   '), ERR.BAD_NAME);
  assertRoomError(() => room.join(42), ERR.BAD_NAME);

  assertRoomError(() => manager.create('', CONFIG), ERR.BAD_NAME);
  assertRoomError(() => manager.create('X', { ...CONFIG, turnSeconds: 7 }), ERR.BAD_CONFIG);
  assertRoomError(() => manager.create('X', { ...CONFIG, playTo: 'last' }), ERR.BAD_CONFIG);
  assertRoomError(() => manager.create('X', null), ERR.BAD_CONFIG);
  assert.equal(manager.get(room.code.toLowerCase()), room);
  assert.equal(manager.get('zzzz'), undefined);
});

test('only the host starts, and only with two connected players who are not away', () => {
  const { room, players, sockets } = setup(1);
  assertRoomError(() => room.start(players[0].id), ERR.CANNOT_START);
  const bobSock = fakeSocket();
  const bob = room.join('Bob', bobSock);
  assertRoomError(() => room.start(bob.id), ERR.NOT_HOST);
  assertRoomError(() => room.close(bob.id), ERR.NOT_HOST);
  room.disconnect(bob.id, bobSock);
  assertRoomError(() => room.start(players[0].id), ERR.CANNOT_START);
  room.resume(bob.token, fakeSocket());

  room.start(players[0].id);
  const u = sockets[0].last();
  assert.deepEqual(kinds(u), ['gameStart', 'turn']);
  assert.equal(u.state.room.status, 'playing');
  assert.equal(u.state.game.gameId, 1);
  assert.deepEqual([...u.state.game.players].sort(), [0, 2]);
  assert.equal(u.state.game.turnMs, TURN_MS);
  assert.equal(u.state.game.remainingMs, animBudget(u.events) + TURN_MS);
  assertRoomError(() => room.start(players[0].id), ERR.CANNOT_START);
});

test('roll and move go through the room; stale, illegal and malformed messages are rejected', () => {
  const { room, players, sockets } = setup(2, { script: [0.1, { die: 6 }, { die: 6 }] });
  room.start(room.hostId);
  const [me, other] = players;
  assert.equal(room.game.toAct, me.seat);
  const t0 = turnOf(room);
  assertRoomError(() => room.roll(other.id, t0), ERR.ILLEGAL_ACTION);
  assertRoomError(() => room.roll(me.id, { ...t0, gameId: 2 }), ERR.STALE_ACTION);
  assertRoomError(() => room.roll(me.id, { gameId: '1', turnId: t0.turnId }), ERR.BAD_MESSAGE);
  assertRoomError(() => room.roll(me.id, null), ERR.BAD_MESSAGE);
  assertRoomError(() => room.move(me.id, { ...t0, token: 0 }), ERR.ILLEGAL_ACTION);

  room.roll(me.id, t0);
  assert.deepEqual(kinds(sockets[1].last()), ['roll', 'move', 'turn'], 'all four in the yard: entered automatically');
  assertRoomError(() => room.roll(me.id, t0), ERR.STALE_ACTION);

  room.roll(me.id, turnOf(room));
  const choose = sockets[0].last();
  assert.deepEqual(choose.events.at(-1), { e: 'turn', seat: 0, turnId: 3, step: 'move', bonus: null, movable: [0, 1, 2, 3] });
  assert.deepEqual(choose.state.you.legal, { roll: false, move: [0, 1, 2, 3] });
  assert.equal(sockets[1].last().state.you.legal, null);
  const t = turnOf(room);
  assertRoomError(() => room.roll(me.id, t), ERR.ILLEGAL_ACTION);
  assertRoomError(() => room.move(me.id, { ...t, token: 4 }), ERR.BAD_MESSAGE);
  assertRoomError(() => room.move(me.id, { ...t, token: '1' }), ERR.BAD_MESSAGE);
  assertRoomError(() => room.move(other.id, { ...t, token: 1 }), ERR.ILLEGAL_ACTION);
  room.move(me.id, { ...t, token: 0 });
  assert.deepEqual(sockets[0].last().events[0], { e: 'move', seat: 0, token: 0, from: 0, to: 6, captured: [] });
  assert.deepEqual(room.game.tokens[0], [6, -1, -1, -1]);
});

test('a timeout auto-rolls and plays any resulting choice through in the same update', () => {
  const { room, timers, players, sockets } = setup(2, { script: [0.1, { die: 6 }, { die: 6 }] });
  room.start(room.hostId);
  const me = players[0];
  room.roll(me.id, turnOf(room));
  const budget = animBudget(sockets[0].last().events);
  timers.advance(budget + TURN_MS - 1);
  assert.equal(room.game.turnId, 2, 'not yet');
  timers.advance(1);
  const u = sockets[1].last();
  assert.deepEqual(kinds(u), ['roll', 'turn', 'move', 'turn']);
  assert.deepEqual(u.events[2], { e: 'move', seat: 0, token: 1, from: -1, to: 0, captured: [] }, 'heuristic enters a token');
  assert.equal(me.missed, 1);
  assert.equal(me.away, false, 'one miss is forgiven');
  assert.equal(u.state.game.remainingMs, animBudget(u.events) + TURN_MS);
});

test('two missed turns in a row mark a player away; away turns run on the short clock; back() clears it', () => {
  const { room, timers, players, sockets } = setup(2);
  room.start(room.hostId);
  const idle = toActPlayer(room);
  const other = players.find((p) => p !== idle);
  for (let guard = 0; !idle.away; guard++) {
    assert.ok(guard < 50);
    if (toActPlayer(room) === idle) timers.advance(room.turnDeadline - timers.now());
    else step(room);
  }
  assert.equal(idle.missed, 2);
  assert.equal(idle.connected, true);
  assert.equal(sockets[0].last().state.seats[idle.seat].away, true);

  while (toActPlayer(room) !== idle) step(room);
  const turnId = room.game.turnId;
  assert.equal(sockets[0].last().state.game.turnMs, AWAY_ACT_MS);
  timers.advance(room.turnDeadline - timers.now());
  assert.ok(room.game.turnId > turnId, 'played on the away clock');

  room.back(idle.id);
  assert.equal(idle.away, false);
  assert.equal(idle.missed, 0);
  assert.equal(other.away, false);
  while (toActPlayer(room) !== idle) step(room);
  assert.equal(sockets[0].last().state.game.turnMs, TURN_MS);
});

test('an offline player goes away on their first timeout and gets a full clock back on resume', () => {
  const { room, timers, players, sockets } = setup(2);
  room.start(room.hostId);
  const gone = toActPlayer(room);
  const goneSock = sockets[players.indexOf(gone)];
  const otherSock = sockets[1 - players.indexOf(gone)];
  goneSock.readyState = 3;
  room.disconnect(gone.id, goneSock);
  assert.equal(otherSock.last().state.seats[gone.seat].connected, false);
  timers.advance(room.turnDeadline - timers.now());
  assert.equal(gone.away, true);

  while (toActPlayer(room) !== gone) step(room);
  room.resume(gone.token, fakeSocket());
  assert.equal(gone.away, false);
  assert.equal(room.turnMs, TURN_MS, 'a returning player gets the full clock');
  assert.equal(room.turnDeadline, timers.now() + TURN_MS);
});

test('resume swaps the socket, closes the old one with WS_CLOSE_REPLACED and sends a snapshot', () => {
  const { room, players, sockets } = setup(2);
  const fresh = fakeSocket();
  const seqBefore = sockets[0].last().seq;
  room.resume(players[1].token, fresh);
  assert.equal(sockets[1].closedWith, WS_CLOSE_REPLACED);
  assert.equal(players[1].socket, fresh);
  assert.deepEqual(fresh.sent[0], { t: 'welcome', playerId: players[1].id, token: players[1].token, code: room.code, seat: 2 });
  assert.deepEqual(fresh.sent[1].events, []);
  assert.equal(fresh.sent[1].seq, seqBefore + 1);

  room.disconnect(players[1].id, sockets[1]);
  assert.equal(players[1].connected, true, 'the replaced socket closing does not disconnect the seat');
  assert.equal(room.isBound(players[1].id, sockets[1]), false);
  assertRoomError(() => room.resume('nope', fakeSocket()), ERR.BAD_TOKEN);
});

test('leaving outside a game frees the seat and passes the host on; the last one out closes the room', () => {
  const { room, manager, players, sockets } = setup(3);
  room.leave(players[1].id);
  assert.equal(room.seats[2], null);
  assert.equal(sockets[0].last().state.seats[2], null);
  assertRoomError(() => room.resume(players[1].token, fakeSocket()), ERR.BAD_TOKEN);
  assert.equal(room.join('Again').seat, 2, 'the freed seat is reused');

  room.leave(players[0].id);
  assert.equal(room.hostId, players[2].id);
  assert.equal(sockets[2].last().state.you.isHost, true);
  for (const p of [...room.players.values()]) room.leave(p.id);
  assert.equal(room.closed, true);
  assert.equal(manager.get(room.code), undefined);
});

test('leaving during a game: auto-played as away, host passes at once, seat freed when the game ends', () => {
  const { room, timers, players, sockets } = setup(3, { config: { ...CONFIG, playTo: 'all' } });
  room.start(room.hostId);
  const [host, p1, p2] = players;
  room.leave(host.id);
  assert.equal(host.away, true);
  assert.equal(room.hostId, p1.id);
  assert.equal(room.seats[0], host.id, 'the seat stays for the rest of the game');
  assert.equal(sockets[1].last().state.seats[0].away, true);
  assert.equal(sockets[0].last().state.seats[0].away, false, 'the leaver gets no more updates');
  assertRoomError(() => room.start(p1.id), ERR.CANNOT_START);

  for (let i = 0; room.status === 'playing'; i++) {
    assert.ok(i < 5000);
    if (toActPlayer(room) === host) {
      assert.equal(room.turnMs, AWAY_ACT_MS);
      timers.advance(room.turnDeadline - timers.now());
    } else step(room);
  }
  assert.equal(room.seats[0], null);
  assert.equal(room.players.has(host.id), false);
  const end = sockets[1].last();
  assert.equal(end.state.seats[0], null);
  assert.equal(end.state.game.phase, 'complete');
  assert.equal(end.state.room.status, 'lobby');
  assert.equal(timers.pending(), 0);
  room.start(p1.id);
  assert.deepEqual([...room.game.players].sort(), [p1.seat, p2.seat].sort());
});

test('a mid-game joiner watches, then plays the next game', () => {
  const { room, players, sockets } = setup(2);
  room.start(room.hostId);
  const lateSock = fakeSocket();
  const late = room.join('Late', lateSock);
  assert.equal(late.seat, 1);
  const u = lateSock.last();
  assert.deepEqual(u.events, []);
  assert.equal(u.state.seats[1].inGame, false);
  assert.equal(u.state.seats[0].inGame, true);
  assert.equal(u.state.game.players.includes(1), false);
  assert.equal(u.state.you.legal, null);
  assert.equal(u.state.game.tokens[1], undefined);

  playOut(room);
  assert.equal(sockets[0].last().state.seats[1].inGame, false);
  room.start(players[0].id);
  assert.equal(room.game.id, 2);
  assert.equal(room.game.players.includes(1), true);
  assert.equal(lateSock.last().state.seats[1].inGame, true);
});

test('a finished game leaves the room in lobby with the results up, scores counted, host restarts', () => {
  const { room, timers, players, sockets } = setup(3, { config: { ...CONFIG, playTo: 'all' }, seed: 3 });
  room.start(room.hostId);
  playOut(room);
  const u = sockets[1].last();
  assert.equal(u.events.at(-1).e, 'gameEnd');
  assert.equal(u.state.room.status, 'lobby');
  assert.equal(u.state.game.phase, 'complete');
  assert.equal(u.state.game.toAct, null);
  assert.equal(u.state.game.remainingMs, 0);
  assert.equal(u.state.game.turnMs, 0);
  assert.equal(u.state.you.legal, null);
  const places = u.events.at(-1).places;
  assert.deepEqual(u.state.game.places, places);
  assert.equal(places.length, 3);
  const winner = playerAt(room, places[0]);
  assert.equal(winner.wins, 1);
  assert.equal(u.state.seats[places[0]].wins, 1);
  assert.deepEqual(
    places.map((s) => playerAt(room, s).points),
    [2, 1, 0],
  );
  for (const p of players) assert.equal(p.played, 1);
  assert.equal(timers.pending(), 0, 'no timer runs between games');

  assertRoomError(() => room.start(players[1].id), ERR.NOT_HOST);
  room.start(room.hostId);
  assert.equal(room.game.id, 2);
  assert.deepEqual(kinds(sockets[0].last()), ['gameStart', 'turn']);
});

test('close mid-game broadcasts the scoreboard sorted by wins then points; nothing is left running', () => {
  const { room, timers, players, sockets } = setup(3, { seed: 5 });
  room.start(room.hostId);
  playOut(room);
  room.start(room.hostId);
  playOut(room);
  room.start(room.hostId);
  step(room);
  assert.ok(timers.pending() > 0);
  room.close(room.hostId);
  assert.equal(room.status, 'closed');
  assert.equal(timers.pending(), 0);
  for (const sock of sockets) {
    const closed = sock.sent.at(-1);
    assert.equal(closed.t, 'closed');
    assert.equal(sock.closedWith, 1000);
    assert.equal(closed.scoreboard.length, 3);
    for (const row of closed.scoreboard) assert.deepEqual(Object.keys(row).sort(), ['color', 'name', 'played', 'points', 'wins']);
  }
  const board = sockets[0].sent.at(-1).scoreboard;
  assert.equal(board.reduce((n, r) => n + r.wins, 0), 2);
  assert.equal(board.reduce((n, r) => n + r.points, 0), 2 * (2 + 1 + 0));
  for (const r of board) assert.equal(r.played, 2);
  for (let i = 1; i < board.length; i++) {
    const [a, b] = [board[i - 1], board[i]];
    assert.ok(a.wins > b.wins || (a.wins === b.wins && a.points >= b.points), 'sorted');
  }
  const host = board.find((r) => r.name === 'Host');
  assert.equal(host.color, 'red');
  assertRoomError(() => room.join('Again', fakeSocket()), ERR.ROOM_CLOSED);
  assertRoomError(() => room.roll(players[0].id, { gameId: 3, turnId: 1 }), ERR.ROOM_CLOSED);
  assertRoomError(() => room.close(room.hostId), ERR.ROOM_CLOSED);
});

test('disconnecting every socket closes the room after 30 minutes', () => {
  const { room, timers, manager, players, sockets } = setup(2);
  room.start(room.hostId);
  players.forEach((p, i) => room.disconnect(p.id, sockets[i]));
  timers.advance(EMPTY_ROOM_MS - 1);
  assert.equal(room.closed, false);
  timers.advance(1);
  assert.equal(room.closed, true);
  assert.equal(manager.get(room.code), undefined);
  assert.equal(timers.pending(), 0);
});

test('a reconnect cancels the empty-room timer', () => {
  const { room, timers, players, sockets } = setup(2);
  players.forEach((p, i) => room.disconnect(p.id, sockets[i]));
  timers.advance(EMPTY_ROOM_MS - 1);
  room.resume(players[0].token, fakeSocket());
  timers.advance(EMPTY_ROOM_MS);
  assert.equal(room.closed, false);
});

test('pace:false leaves the bare turn clock', () => {
  const { room, sockets } = setup(2, { pace: false });
  room.start(room.hostId);
  const { game } = sockets[0].last().state;
  assert.equal(game.turnMs, TURN_MS);
  assert.equal(game.remainingMs, TURN_MS);
});

function client(url) {
  const ws = new WebSocket(url);
  const inbox = [];
  const waiters = [];
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    inbox.push(msg);
    for (const w of [...waiters])
      if (w.pred(msg)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(msg);
      }
  });
  const opened = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return {
    ws,
    inbox,
    opened,
    send: (msg) => ws.send(JSON.stringify(msg)),
    waitFor(pred, ms = 5000) {
      const found = inbox.find(pred);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for message')), ms);
        waiters.push({ pred, resolve: (m) => (clearTimeout(timer), resolve(m)) });
      });
    },
  };
}

test('real sockets: create, join, start, play a whole game, then shut down cleanly', async () => {
  const server = await startServer({ port: 0, quiet: true, roomOptions: { pace: false } });
  const url = `ws://127.0.0.1:${server.port}/ws`;
  const a = client(url);
  const b = client(url);
  await Promise.all([a.opened, b.opened]);

  a.send({ t: 'nope' });
  assert.equal((await a.waitFor((m) => m.t === 'error')).code, ERR.BAD_MESSAGE);
  a.ws.send('{not json');
  a.send({ t: 'start' });
  await a.waitFor((m) => m.t === 'error' && m.message === 'Join a table first');
  b.send({ t: 'join', code: 'ZZZZ', name: 'Bob' });
  assert.equal((await b.waitFor((m) => m.t === 'error')).code, ERR.NO_ROOM);

  a.send({ t: 'create', name: 'Alice', config: CONFIG });
  const welcomeA = await a.waitFor((m) => m.t === 'welcome');
  b.send({ t: 'join', code: welcomeA.code.toLowerCase(), name: 'Bob' });
  const welcomeB = await b.waitFor((m) => m.t === 'welcome');
  assert.equal(welcomeB.seat, 2);
  await a.waitFor((m) => m.t === 'update' && m.state.seats[2]?.name === 'Bob');

  b.send({ t: 'start' });
  await b.waitFor((m) => m.t === 'error' && m.code === ERR.NOT_HOST);
  for (const c of [a, b]) {
    c.ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      const legal = msg.t === 'update' && msg.state.you.legal;
      if (!legal) return;
      const { gameId, turnId } = msg.state.game;
      if (legal.roll) c.send({ t: 'roll', gameId, turnId });
      else c.send({ t: 'move', gameId, turnId, token: legal.move[0] });
    });
  }
  const done = Promise.all([a, b].map((c) => c.waitFor((m) => m.t === 'update' && m.events.some((e) => e.e === 'gameEnd'), 20_000)));
  a.send({ t: 'start' });
  const [endA] = await done;
  assert.equal(endA.state.game.phase, 'complete');
  assert.equal(endA.state.room.status, 'lobby');
  const gameErrors = [ERR.ILLEGAL_ACTION, ERR.STALE_ACTION];
  for (const c of [a, b]) assert.ok(!c.inbox.some((m) => m.t === 'error' && gameErrors.includes(m.code)));

  const closedA = a.waitFor((m) => m.t === 'closed');
  const sockClosed = Promise.all([a, b].map((c) => new Promise((r) => c.ws.once('close', r))));
  await server.close();
  const { scoreboard } = await closedA;
  assert.equal(scoreboard.reduce((s, r) => s + r.wins, 0), 1);
  await sockClosed;
});

test('real sockets: rate limit, one binding per socket, resume replaces the old tab, resume after close', async () => {
  const server = await startServer({ port: 0, quiet: true, roomOptions: { pace: false } });
  const url = `ws://127.0.0.1:${server.port}/ws`;
  const a = client(url);
  const spam = client(url);
  await Promise.all([a.opened, spam.opened]);

  for (let i = 0; i < 40; i++) spam.send({ t: 'bogus' });
  await spam.waitFor((m) => m.code === ERR.RATE_LIMIT);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(spam.inbox.filter((m) => m.code === ERR.RATE_LIMIT).length, 1);
  assert.equal(spam.inbox.filter((m) => m.code === ERR.BAD_MESSAGE).length, 30);

  a.send({ t: 'create', name: 'Alice', config: CONFIG });
  const welcome = await a.waitFor((m) => m.t === 'welcome');
  a.send({ t: 'join', code: welcome.code, name: 'Again' });
  assert.equal((await a.waitFor((m) => m.t === 'error')).code, ERR.BAD_MESSAGE);

  const tab2 = client(url);
  await tab2.opened;
  const replaced = new Promise((r) => a.ws.once('close', (code) => r(code)));
  tab2.send({ t: 'resume', code: welcome.code, token: 'f'.repeat(32) });
  assert.equal((await tab2.waitFor((m) => m.t === 'error')).code, ERR.BAD_TOKEN);
  tab2.send({ t: 'resume', code: welcome.code, token: welcome.token });
  assert.equal((await tab2.waitFor((m) => m.t === 'welcome')).playerId, welcome.playerId);
  await tab2.waitFor((m) => m.t === 'update' && m.state.you.playerId === welcome.playerId);
  assert.equal(await replaced, WS_CLOSE_REPLACED);

  const joiner = client(url);
  await joiner.opened;
  joiner.send({ t: 'join', code: welcome.code, name: 'Bob' });
  await joiner.waitFor((m) => m.t === 'welcome');
  tab2.send({ t: 'close' });
  await tab2.waitFor((m) => m.t === 'closed');
  const late = client(url);
  await late.opened;
  late.send({ t: 'resume', code: welcome.code, token: welcome.token });
  const closed = await late.waitFor((m) => m.t === 'closed');
  assert.equal(closed.scoreboard.length, 2);
  late.send({ t: 'join', code: welcome.code, name: 'Carol' });
  assert.equal((await late.waitFor((m) => m.t === 'error')).code, ERR.ROOM_CLOSED);

  await server.close();
});

test('a host offline for HOST_GRACE_MS hands the host to a connected player; returning in time keeps it', () => {
  const { room, timers, players, sockets } = setup(3);
  room.disconnect(players[0].id, sockets[0]);
  timers.advance(HOST_GRACE_MS - 1);
  room.resume(players[0].token, fakeSocket());
  timers.advance(HOST_GRACE_MS);
  assert.equal(room.hostId, players[0].id);

  const sock = room.players.get(players[0].id).socket;
  room.disconnect(players[0].id, sock);
  timers.advance(HOST_GRACE_MS);
  assert.notEqual(room.hostId, players[0].id);
  assert.equal(room.players.get(room.hostId).connected, true);
  assert.equal(sockets[1].last().state.room.hostId, room.hostId);
});

test('an away host who starts the next game is dealt back in', () => {
  const { room, players } = setup(3);
  const host = room.players.get(players[0].id);
  host.away = true;
  room.start(host.id);
  assert.equal(host.away, false);
  assert.ok(room.game.players.includes(host.seat));
});
