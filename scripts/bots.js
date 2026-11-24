import { WebSocket } from 'ws';
import { startServer } from '../server/index.js';
import { mulberry32 } from '../server/engine/rng.js';
import { COLORS, MAX_SEATS, WS_CLOSE_REPLACED } from '../shared/protocol.js';
import { HOME, SAFE_SQUARES, YARD, globalIndex } from '../shared/board.js';

const TURN_SECONDS = 15;
const GAMES_PER_TABLE = 5;
const WATCHDOG_MS = 10_000;
const DROP_RATE = 0.002;
const RECONNECT_KINDS = ['replace', 'close', 'terminate'];
const AGREEMENT_WINDOW = 512;
const STATUSES = ['lobby', 'playing'];

const isInt = Number.isInteger;
const isNonNeg = (n) => isInt(n) && n >= 0;
const isPos = (n) => isInt(n) && n > 0;
const isSeat = (s) => isInt(s) && s >= 0 && s < MAX_SEATS;
const isToken = (t) => isInt(t) && t >= 0 && t < 4;
const isPos56 = (p) => isInt(p) && p >= YARD && p <= HOME;
const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);
const isArr = (a, f) => Array.isArray(a) && a.every(f);
const sum = (xs, f = (x) => x) => xs.reduce((t, x) => t + f(x), 0);
const sameKeys = (o, keys) => isObj(o) && Object.keys(o).sort().join() === [...keys].sort().join();
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (x) => JSON.parse(JSON.stringify(x));

function usage(problem) {
  console.error(`${problem}\nUsage: npm run bots -- --players 4 --games 50 --seed 1`);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { players: 4, games: 50, seed: 1 };
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z]+)(?:=(.*))?$/.exec(argv[i]);
    if (!m || !(m[1] in opts)) usage(`Unknown argument: ${argv[i]}`);
    const n = Number(m[2] ?? argv[++i]);
    if (!isInt(n)) usage(`--${m[1]} needs an integer`);
    opts[m[1]] = n;
  }
  if (opts.players < 2 || opts.players > MAX_SEATS) usage(`--players must be 2..${MAX_SEATS}`);
  if (opts.games < 1) usage('--games must be at least 1');
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const masterRng = mulberry32(opts.seed);
const stats = {
  tables: 0,
  games: 0,
  rolls: 0,
  moves: 0,
  choices: 0,
  autoMoves: 0,
  entries: 0,
  captures: 0,
  homes: 0,
  bonus: { six: 0, capture: 0, home: 0 },
  pass: { noMoves: 0, threeSixes: 0 },
  finishes: 0,
  playTo: { first: 0, all: 0 },
  reconnects: { replace: 0, close: 0, terminate: 0 },
  replacedVerified: 0,
  actionsAfterResume: 0,
  lateJoins: 0,
  closedMidGame: 0,
  updates: 0,
};
const SINK = clone(stats);
let currentTable = null;
let lastUpdateAt = Date.now();

function fail(message, details = {}) {
  const lines = ['', `FAIL: ${message}`, `  repro: npm run bots -- --players ${opts.players} --games ${opts.games} --seed ${opts.seed}`];
  if (currentTable) lines.push(`  table: #${currentTable.no} code=${currentTable.code}`);
  for (const [k, v] of Object.entries(details)) lines.push(`  ${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
  console.error(lines.join('\n'));
  process.exit(1);
}

const EVENT_SCHEMAS = {
  gameStart: [
    ['e', 'gameId', 'players', 'first'],
    (ev) => isPos(ev.gameId) && isArr(ev.players, isSeat) && ev.players.length >= 2 && ev.players[0] === ev.first,
  ],
  turn: [
    ['e', 'seat', 'turnId', 'step', 'bonus', 'movable'],
    (ev) =>
      isSeat(ev.seat) &&
      isPos(ev.turnId) &&
      ['roll', 'move'].includes(ev.step) &&
      [null, 'six', 'capture', 'home'].includes(ev.bonus) &&
      isArr(ev.movable, isToken) &&
      (ev.step === 'move' ? ev.movable.length >= 2 && ev.bonus === null : ev.movable.length === 0),
  ],
  roll: [['e', 'seat', 'value', 'sixes'], (ev) => isSeat(ev.seat) && isInt(ev.value) && ev.value >= 1 && ev.value <= 6 && isNonNeg(ev.sixes)],
  move: [
    ['e', 'seat', 'token', 'from', 'to', 'captured'],
    (ev) =>
      isSeat(ev.seat) &&
      isToken(ev.token) &&
      isPos56(ev.from) &&
      isPos56(ev.to) &&
      isArr(ev.captured, (c) => sameKeys(c, ['seat', 'token', 'from']) && isSeat(c.seat) && isToken(c.token) && isPos56(c.from)),
  ],
  pass: [['e', 'seat', 'reason'], (ev) => isSeat(ev.seat) && ['noMoves', 'threeSixes'].includes(ev.reason)],
  finish: [['e', 'seat', 'place'], (ev) => isSeat(ev.seat) && isPos(ev.place)],
  gameEnd: [['e', 'places'], (ev) => isArr(ev.places, isSeat) && ev.places.length >= 2],
};

const GAME_KEYS = [
  'gameId', 'phase', 'players', 'toAct', 'step', 'turnId', 'dice', 'diceSeat',
  'sixes', 'movable', 'tokens', 'places', 'remainingMs', 'turnMs',
];

function movableOf(tokens, value) {
  const out = [];
  tokens.forEach((p, t) => {
    if (p === YARD ? value === 6 : p + value <= HOME) out.push(t);
  });
  return out;
}

/** Independent replica of the rules, rebuilt from events; a bot fails as soon as the server disagrees. */
class Replica {
  constructor(bot) {
    this.bot = bot;
    this.g = null;
  }

  /** Every bot replays every game; only the host's replica counts, so each event is tallied once. */
  get stats() {
    return this.bot.isHost ? stats : SINK;
  }

  check(cond, message, ev) {
    if (!cond) this.bot.fail(`rules: ${message}`, { event: ev, replica: this.g });
  }

  /** After a resume the snapshot is the truth; replay continues from it. */
  seed(game) {
    this.g = game && { ...clone(game), expect: game.step === 'roll' ? 'roll' : game.step === 'move' ? 'pick' : 'none', lastActor: game.toAct };
  }

  apply(ev, playTo) {
    if (ev.e === 'gameStart') {
      const sorted = [...ev.players].sort((a, b) => a - b);
      const at = sorted.indexOf(ev.first);
      this.check(eq(ev.players, [...sorted.slice(at), ...sorted.slice(0, at)]), 'players not clockwise from first', ev);
      this.check(!this.g || this.g.phase === 'complete', 'gameStart while a game is running', ev);
      this.g = {
        gameId: ev.gameId,
        phase: 'playing',
        players: [...ev.players],
        tokens: Object.fromEntries(ev.players.map((s) => [s, [YARD, YARD, YARD, YARD]])),
        toAct: null,
        step: null,
        turnId: 0,
        dice: null,
        diceSeat: null,
        sixes: 0,
        movable: [],
        places: [],
        expect: 'turn',
        nextBonus: null,
        nextSeat: ev.first,
        lastActor: null,
      };
      return;
    }
    const g = this.g;
    this.check(g && g.phase === 'playing', `${ev.e} outside a running game`, ev);
    const want = (...kinds) => this.check(kinds.includes(g.expect), `${ev.e} but expected ${g.expect}`, ev);
    switch (ev.e) {
      case 'turn': {
        this.check(ev.turnId === g.turnId + 1, `turnId ${ev.turnId} after ${g.turnId}`, ev);
        g.turnId = ev.turnId;
        if (g.expect === 'choose') {
          this.check(ev.step === 'move' && ev.seat === g.toAct, 'expected a move turn', ev);
          this.check(eq(ev.movable, g.pendingMovable), 'movable differs from the rules', ev);
          g.step = 'move';
          g.movable = [...ev.movable];
          g.expect = 'pick';
          this.stats.choices++;
          break;
        }
        want('turn');
        this.check(ev.step === 'roll', 'a new turn must start with a roll', ev);
        this.check(ev.seat === g.nextSeat && ev.bonus === g.nextBonus, `turn to ${ev.seat}/${ev.bonus}, expected ${g.nextSeat}/${g.nextBonus}`, ev);
        if (ev.bonus) this.stats.bonus[ev.bonus]++;
        if (ev.bonus === null) g.sixes = 0;
        g.toAct = ev.seat;
        g.step = 'roll';
        g.movable = [];
        g.expect = 'roll';
        break;
      }
      case 'roll': {
        want('roll');
        this.check(ev.seat === g.toAct, 'roll by the wrong seat', ev);
        g.sixes = ev.value === 6 ? g.sixes + 1 : 0;
        this.check(ev.sixes === g.sixes, `sixes ${ev.sixes}, expected ${g.sixes}`, ev);
        g.dice = ev.value;
        g.diceSeat = ev.seat;
        g.lastActor = ev.seat;
        this.stats.rolls++;
        const movable = movableOf(g.tokens[ev.seat], ev.value);
        const positions = new Set(movable.map((t) => g.tokens[ev.seat][t]));
        if (g.sixes === 3) g.expect = 'threeSixes';
        else if (movable.length === 0) {
          if (ev.value === 6) this.#handOn(ev.seat, 'six');
          else g.expect = 'noMoves';
        } else if (positions.size === 1) {
          g.expect = 'auto';
          g.autoPos = [...positions][0];
        } else {
          g.expect = 'choose';
          g.pendingMovable = movable;
        }
        break;
      }
      case 'pass': {
        want(ev.reason);
        this.check(ev.seat === g.toAct, 'pass by the wrong seat', ev);
        this.stats.pass[ev.reason]++;
        this.#handOn(ev.seat, null);
        break;
      }
      case 'move': {
        want('auto', 'pick');
        this.check(ev.seat === g.toAct, 'move by the wrong seat', ev);
        const mine = g.tokens[ev.seat];
        if (g.expect === 'auto') {
          this.check(mine[ev.token] === g.autoPos && movableOf(mine, g.dice).includes(ev.token), 'auto-move picked an odd token', ev);
          this.stats.autoMoves++;
        } else this.check(g.movable.includes(ev.token), 'moved a token that was not movable', ev);
        this.check(ev.from === mine[ev.token], `move from ${ev.from} but token is at ${mine[ev.token]}`, ev);
        this.check(ev.to === (ev.from === YARD ? 0 : ev.from + g.dice), `move ${ev.from}->${ev.to} with a ${g.dice}`, ev);
        const g2 = globalIndex(ev.seat, ev.to);
        const expected = [];
        if (g2 !== null && !SAFE_SQUARES.has(g2)) {
          for (const other of g.players) {
            if (other === ev.seat) continue;
            g.tokens[other].forEach((p, t) => {
              if (globalIndex(other, p) === g2) expected.push({ seat: other, token: t, from: p });
            });
          }
        }
        this.check(eq(ev.captured, expected), 'captured list differs from the rules', ev);
        mine[ev.token] = ev.to;
        for (const c of ev.captured) g.tokens[c.seat][c.token] = YARD;
        this.#checkSquares(ev);
        this.stats.moves++;
        if (ev.from === YARD) this.stats.entries++;
        if (ev.to === HOME) this.stats.homes++;
        this.stats.captures += ev.captured.length;
        g.step = null;
        g.movable = [];
        if (mine.every((p) => p === HOME)) {
          g.expect = 'finish';
          break;
        }
        const bonus = ev.captured.length ? 'capture' : ev.to === HOME ? 'home' : g.dice === 6 ? 'six' : null;
        this.#handOn(ev.seat, bonus);
        break;
      }
      case 'finish': {
        want('finish');
        g.places.push(ev.seat);
        this.check(ev.place === g.places.length, `place ${ev.place}, expected ${g.places.length}`, ev);
        this.stats.finishes++;
        const left = g.players.length - g.places.length;
        if (playTo === 'first' || left <= 1) g.expect = 'gameEnd';
        else this.#handOn(ev.seat, null);
        break;
      }
      case 'gameEnd': {
        want('gameEnd');
        const rest = g.players.filter((s) => !g.places.includes(s));
        const progress = (s) => sum(g.tokens[s]);
        this.check(eq(ev.places.slice(0, g.places.length), g.places), 'gameEnd places do not start with the finishers', ev);
        this.check(eq([...ev.places].sort(), [...g.players].sort()), 'gameEnd places are not every player once', ev);
        const tail = ev.places.slice(g.places.length);
        this.check(eq([...tail].sort(), [...rest].sort()), 'unfinished players misplaced', ev);
        for (let i = 1; i < tail.length; i++) this.check(progress(tail[i - 1]) >= progress(tail[i]), 'unfinished players not ordered by progress', ev);
        g.places = [...ev.places];
        g.phase = 'complete';
        g.toAct = null;
        g.step = null;
        g.movable = [];
        g.expect = 'none';
        break;
      }
    }
  }

  #handOn(seat, bonus) {
    const g = this.g;
    g.nextBonus = bonus;
    if (bonus) {
      g.nextSeat = seat;
    } else {
      const at = g.players.indexOf(seat);
      for (let i = 1; i <= g.players.length; i++) {
        const s = g.players[(at + i) % g.players.length];
        if (!g.places.includes(s)) {
          g.nextSeat = s;
          break;
        }
      }
    }
    g.expect = 'turn';
  }

  #checkSquares(ev) {
    const owner = new Map();
    for (const s of this.g.players)
      for (const p of this.g.tokens[s]) {
        const gi = globalIndex(s, p);
        if (gi === null || SAFE_SQUARES.has(gi)) continue;
        this.check(!owner.has(gi) || owner.get(gi) === s, `seats ${owner.get(gi)} and ${s} share unsafe square ${gi}`, ev);
        owner.set(gi, s);
      }
  }

  compare(game) {
    const g = this.g;
    if (!g) return this.bot.check(game === null, 'state has a game the events never started');
    const mine = {
      gameId: g.gameId,
      phase: g.phase,
      players: g.players,
      toAct: g.toAct,
      step: g.step,
      turnId: g.turnId,
      dice: g.dice,
      diceSeat: g.diceSeat,
      sixes: g.sixes,
      movable: g.movable,
      tokens: g.tokens,
      places: g.places,
    };
    const theirs = Object.fromEntries(Object.keys(mine).map((k) => [k, game?.[k]]));
    this.bot.check(eq(theirs, mine), 'state.game differs from the replayed events', { replica: mine });
    this.bot.check(['turn', 'roll', 'pick', 'none'].includes(g.expect), `update ended mid-sequence (expecting ${g.expect})`);
  }
}

/** The parts of an update every seat must see identically. */
function publicProjection(msg) {
  const { state } = msg;
  return JSON.stringify({
    events: msg.events,
    room: { ...state.room, share: undefined },
    seats: state.seats,
    game: state.game && { ...state.game, remainingMs: undefined },
  });
}

class Table {
  constructor(no, wsUrl) {
    this.no = no;
    this.wsUrl = wsUrl;
    this.code = null;
    this.hostId = null;
    this.playTo = no % 2 ? 'first' : 'all';
    this.config = { turnSeconds: TURN_SECONDS, playTo: this.playTo };
    this.target = Math.min(GAMES_PER_TABLE, opts.games - stats.games);
    this.bots = [];
    this.gamesDone = 0;
    this.startSentFor = 0;
    this.closing = false;
    this.reconnecting = false;
    this.lateState = 'none';
    this.lateAtTurn = 3 + Math.floor(masterRng() * 20);
    this.forcedDropGame = 1 + Math.floor(masterRng() * this.target);
    this.forcedDropTurn = 2 + Math.floor(masterRng() * 60);
    this.forcedDropDone = false;
    this.dropRng = mulberry32(Math.floor(masterRng() * 2 ** 32));
    this.decided = new Set();
    this.seqViews = new Map();
    this.pendingReplace = new Set();
    this.score = new Map();
    this.recorded = new Set();
    this.done = new Promise((resolve) => (this.resolveDone = resolve));
  }

  get host() {
    return this.bots[0];
  }

  get held() {
    return this.closing || this.reconnecting || this.lateState === 'joining';
  }

  agree(seq, projection, bot) {
    const seen = this.seqViews.get(seq);
    if (!seen) {
      this.seqViews.set(seq, { projection, by: bot.name });
      if (this.seqViews.size > AGREEMENT_WINDOW) this.seqViews.delete(this.seqViews.keys().next().value);
      return;
    }
    if (seen.projection !== projection)
      bot.fail(`bots disagree on public state for seq ${seq}`, { [seen.by]: JSON.parse(seen.projection), [bot.name]: JSON.parse(projection) });
  }

  /** Late join and socket drops are decided once per turn while the server waits on a bot, so seeds replay exactly. */
  decide(msg) {
    const turn = msg.events.findLast((ev) => ev.e === 'turn');
    const game = msg.state.game;
    if (!turn || !game || game.phase !== 'playing' || this.closing) return;
    const key = `${game.gameId}:${turn.turnId}`;
    if (this.decided.has(key)) return;
    this.decided.add(key);
    if (this.decided.size > 64) this.decided.delete(this.decided.values().next().value);

    if (this.lateState === 'waiting' && turn.turnId >= this.lateAtTurn) {
      this.lateState = 'joining';
      this.late.open({ t: 'join', code: this.code, name: this.late.name });
      return;
    }
    const forced = !this.forcedDropDone && game.gameId >= this.forcedDropGame && turn.turnId >= this.forcedDropTurn;
    if (!forced && this.dropRng() >= DROP_RATE) return;
    this.forcedDropDone = true;
    this.reconnecting = true;
    this.dropper.reconnect().catch((err) => this.dropper.fail(`reconnect threw: ${err.stack}`));
  }

  release() {
    if (this.host.lastState) this.host.hostLogic(this.host.lastState);
    for (const bot of this.bots) if (bot.lastState && bot.session && !bot.session.retiring) bot.maybeAct(bot.lastState);
  }

  recordGame(gameId, places) {
    if (this.recorded.has(gameId)) return;
    this.recorded.add(gameId);
    stats.games++;
    stats.playTo[this.playTo]++;
    this.gamesDone++;
    places.forEach((seat, i) => {
      const row = this.score.get(seat) ?? { wins: 0, played: 0, points: 0 };
      row.played++;
      row.points += places.length - 1 - i;
      if (i === 0) row.wins++;
      this.score.set(seat, row);
    });
  }

  checkDone() {
    if (!this.closing || this.reconnecting || this.pendingReplace.size > 0) return;
    if (this.bots.every((b) => !b.joined || (b.closedMsg && b.session.closeCode !== null))) this.resolveDone();
  }

  finalChecks() {
    const joined = this.bots.filter((b) => b.joined);
    const [first] = joined;
    const board = first.closedMsg.scoreboard;
    for (const b of joined)
      if (!eq(b.closedMsg.scoreboard, board)) b.fail('scoreboards differ between bots', { [first.name]: board, [b.name]: b.closedMsg.scoreboard });
    if (board.length !== joined.length) first.fail('scoreboard row count != players at the table', { board });
    for (let i = 1; i < board.length; i++) {
      const [a, b] = [board[i - 1], board[i]];
      if (a.wins < b.wins || (a.wins === b.wins && a.points < b.points)) first.fail('scoreboard not sorted by wins then points', { board });
    }
    for (const bot of joined) {
      const row = board.find((r) => r.name === bot.name);
      if (!row || !sameKeys(row, ['name', 'color', 'wins', 'played', 'points'])) first.fail(`bad scoreboard row for ${bot.name}`, { board });
      const want = { name: bot.name, color: COLORS[bot.seat], ...(this.score.get(bot.seat) ?? { wins: 0, played: 0, points: 0 }) };
      if (!eq({ name: row.name, color: row.color, wins: row.wins, played: row.played, points: row.points }, want))
        first.fail(`scoreboard row for ${bot.name} differs from the games played`, { row, want });
    }
    if (sum(board, (r) => r.wins) !== this.gamesDone) first.fail('scoreboard wins != games played', { board });
  }
}

class Bot {
  constructor(table, index) {
    this.table = table;
    this.index = index;
    this.name = `T${table.no}-B${index}`;
    this.rng = mulberry32(Math.floor(masterRng() * 2 ** 32));
    this.replica = new Replica(this);
    this.session = null;
    this.sessions = 0;
    this.joined = false;
    this.token = null;
    this.playerId = null;
    this.seat = null;
    this.pending = null;
    this.lastMsg = null;
    this.lastState = null;
    this.closedMsg = null;
    this.awaitingSnapshot = false;
    this.resumedNoActionYet = false;
    this.inGameSince = null;
  }

  get isHost() {
    return this.index === 0;
  }

  fail(message, extra = {}) {
    fail(message, {
      bot: `${this.name} seat=${this.seat} session=${this.sessions}`,
      seq: this.lastMsg?.seq ?? null,
      ...extra,
      message: this.lastMsg,
    });
  }

  check(cond, message, extra) {
    if (!cond) this.fail(message, extra);
  }

  open(firstMsg) {
    return new Promise((resolve) => {
      const ws = new WebSocket(this.table.wsUrl);
      const session = {
        ws,
        id: ++this.sessions,
        lastSeq: null,
        welcomed: false,
        retiring: false,
        selfClosed: false,
        expectCloseCode: null,
        closeCode: null,
        gotClosed: false,
        onWelcome: resolve,
      };
      this.session = session;
      ws.on('open', () => ws.send(JSON.stringify(firstMsg)));
      ws.on('message', (data, isBinary) => this.onMessage(session, data, isBinary));
      ws.on('close', (code) => this.onClose(session, code));
      ws.on('error', (err) => {
        if (!session.retiring) this.fail(`socket error: ${err.message}`);
      });
    });
  }

  send(msg) {
    this.session.ws.send(JSON.stringify(msg));
  }

  onMessage(session, data, isBinary) {
    let msg;
    try {
      if (isBinary) throw new Error('binary frame');
      msg = JSON.parse(data.toString('utf8'));
    } catch (err) {
      this.fail(`unparseable message: ${err.message}`, { raw: String(data) });
    }
    this.lastMsg = msg;
    this.check(!session.gotClosed, 'message received after closed');
    switch (msg?.t) {
      case 'welcome':
        return this.onWelcome(session, msg);
      case 'update':
        return this.onUpdate(session, msg);
      case 'closed':
        return this.onClosed(session, msg);
      case 'error':
        return this.fail(`unexpected error from server: ${msg.code} - ${msg.message}`);
      default:
        return this.fail('unknown message type');
    }
  }

  onWelcome(session, msg) {
    const t = this.table;
    this.check(!session.welcomed, 'second welcome on one socket');
    this.check(
      sameKeys(msg, ['t', 'playerId', 'token', 'code', 'seat']) &&
        typeof msg.playerId === 'string' &&
        typeof msg.token === 'string' &&
        typeof msg.code === 'string' &&
        isSeat(msg.seat),
      'malformed welcome',
    );
    if (this.playerId !== null) {
      this.check(msg.playerId === this.playerId && msg.seat === this.seat && msg.token === this.token, 'resume welcome changed identity');
    } else {
      Object.assign(this, { playerId: msg.playerId, token: msg.token, seat: msg.seat, joined: true });
    }
    if (this.isHost && t.code === null) {
      t.code = msg.code;
      t.hostId = msg.playerId;
    }
    this.check(msg.code === t.code, 'welcome code differs from table code');
    session.welcomed = true;
    if (this === t.late && t.lateState === 'joining') {
      t.lateState = 'joined';
      stats.lateJoins++;
      t.release();
    }
    session.onWelcome();
  }

  onUpdate(session, msg) {
    stats.updates++;
    lastUpdateAt = Date.now();
    this.check(session.welcomed, 'update before welcome');
    this.check(sameKeys(msg, ['t', 'seq', 'events', 'state']) && isPos(msg.seq) && Array.isArray(msg.events), 'malformed update');
    if (session.lastSeq !== null) this.check(msg.seq === session.lastSeq + 1, `seq ${session.lastSeq} -> ${msg.seq} on one socket`);
    session.lastSeq = msg.seq;

    for (const ev of msg.events) {
      const schema = isObj(ev) && EVENT_SCHEMAS[ev.e];
      this.check(schema, 'unknown event', { event: ev });
      this.check(sameKeys(ev, schema[0]) && schema[1](ev), `malformed ${ev.e} event`, { event: ev });
      if (ev.e === 'gameEnd') this.table.recordGame(msg.state.game.gameId, ev.places);
    }
    this.checkState(msg.state);
    this.table.agree(msg.seq, publicProjection(msg), this);
    if (session.retiring) return;

    const resumed = this.awaitingSnapshot;
    if (resumed) {
      this.check(msg.events.length === 0, 'first update after resume is not an events-free snapshot');
      this.awaitingSnapshot = false;
      this.resumedNoActionYet = true;
      this.replica.seed(msg.state.game);
    } else if (this.replica.g === null && msg.state.game && !msg.events.some((ev) => ev.e === 'gameStart')) {
      // Joined mid-game: the snapshot is where this bot's replay starts.
      this.replica.seed(msg.state.game);
    }
    for (const ev of msg.events) this.replica.apply(ev, msg.state.room.config.playTo);
    this.replica.compare(msg.state.game);
    this.lastState = msg.state;

    const game = msg.state.game;
    if (this.pending && (!game || game.gameId !== this.pending.gameId || game.turnId !== this.pending.turnId || game.phase !== 'playing'))
      this.pending = null;

    this.table.decide(msg);
    if (this.isHost) this.hostLogic(msg.state);
    if (resumed) {
      this.table.reconnecting = false;
      this.table.release();
    } else {
      this.maybeAct(msg.state);
    }
  }

  checkState(state) {
    const t = this.table;
    this.check(sameKeys(state, ['room', 'seats', 'game', 'you']), 'malformed state');
    const { room, seats, game, you } = state;
    this.check(
      sameKeys(room, ['code', 'status', 'hostId', 'config', 'share']) &&
        room.code === t.code &&
        STATUSES.includes(room.status) &&
        room.hostId === t.hostId &&
        eq(room.config, t.config),
      'bad state.room',
    );
    this.check(Array.isArray(seats) && seats.length === MAX_SEATS, 'state.seats must have MAX_SEATS entries');
    const live = game !== null && game.phase === 'playing';
    this.check(room.status === (live ? 'playing' : 'lobby'), `status ${room.status} with game phase ${game?.phase}`);
    seats.forEach((s, i) => {
      if (s === null) return;
      this.check(
        sameKeys(s, ['seat', 'color', 'name', 'connected', 'away', 'isHost', 'wins', 'inGame']) &&
          s.seat === i &&
          s.color === COLORS[i] &&
          s.isHost === (t.host.seat === i) &&
          isNonNeg(s.wins) &&
          s.wins === (t.score.get(i)?.wins ?? 0) &&
          s.inGame === Boolean(game && game.players.includes(i)),
        `bad seat ${i}`,
      );
      this.check(!s.away, `seat ${i} is away: a turn timed out`);
      this.check(s.connected || (t.dropper && i === t.dropper.seat), `seat ${i} shows disconnected`);
    });
    this.check(
      sameKeys(you, ['playerId', 'seat', 'isHost', 'legal']) &&
        you.playerId === this.playerId &&
        you.seat === this.seat &&
        you.isHost === this.isHost &&
        seats[this.seat]?.name === this.name,
      'bad state.you',
    );
    if (game) {
      this.check(
        sameKeys(game, GAME_KEYS) &&
          isPos(game.gameId) &&
          isArr(game.players, isSeat) &&
          sameKeys(game.tokens, game.players.map(String)) &&
          Object.values(game.tokens).every((ts) => ts.length === 4 && ts.every(isPos56)) &&
          isNonNeg(game.remainingMs) &&
          isNonNeg(game.turnMs),
        'malformed state.game',
      );
      if (live) {
        this.check(game.turnMs === TURN_SECONDS * 1000, `turnMs ${game.turnMs}: pace:false should leave the bare turn clock`);
        this.check(game.remainingMs > 0 && game.remainingMs <= game.turnMs, 'remainingMs out of range');
      } else {
        this.check(game.toAct === null && game.step === null && game.remainingMs === 0 && game.turnMs === 0, 'complete game still has a turn');
        this.check(eq([...game.places].sort(), [...game.players].sort()), 'complete game places do not cover every player');
      }
    }
    const myTurn = live && game.toAct === this.seat;
    this.check((you.legal !== null) === myTurn, `you.legal ${you.legal ? 'set' : 'null'} but toAct=${game?.toAct}`);
    if (you.legal)
      this.check(
        sameKeys(you.legal, ['roll', 'move']) &&
          you.legal.roll === (game.step === 'roll') &&
          eq(you.legal.move, game.step === 'move' ? game.movable : []),
        'legal inconsistent with the game',
      );
  }

  hostLogic(state) {
    const t = this.table;
    if (t.closing || state.room.status !== 'lobby') return;
    if (t.gamesDone >= t.target) return this.closeTable();
    const expected = Math.max(t.early, t.bots.filter((b) => b.joined).length);
    const present = state.seats.filter((s) => s && s.connected && !s.away).length;
    if (present < expected || t.held || t.startSentFor > t.gamesDone) return;
    t.startSentFor = t.gamesDone + 1;
    this.send({ t: 'start' });
  }

  closeTable() {
    const t = this.table;
    t.closing = true;
    if (t.lateState === 'waiting') t.lateState = 'skipped';
    this.send({ t: 'close' });
  }

  async reconnect() {
    const t = this.table;
    const total = sum(Object.values(stats.reconnects));
    const kind = RECONNECT_KINDS[total % RECONNECT_KINDS.length];
    stats.reconnects[kind]++;
    const old = this.session;
    old.retiring = true;
    this.awaitingSnapshot = true;
    if (kind === 'replace') {
      old.expectCloseCode = WS_CLOSE_REPLACED;
      t.pendingReplace.add(old);
    } else {
      old.selfClosed = true;
      if (kind === 'close') old.ws.close(1000, 'bot drop');
      else old.ws.terminate();
      await sleep(5);
    }
    await this.open({ t: 'resume', code: t.code, token: this.token });
  }

  maybeAct(state) {
    const legal = state.you.legal;
    if (!legal || this.table.held) return;
    const { gameId, turnId } = state.game;
    if (this.pending && this.pending.gameId === gameId && this.pending.turnId === turnId) return;
    if (this.resumedNoActionYet) {
      stats.actionsAfterResume++;
      this.resumedNoActionYet = false;
    }
    this.pending = { gameId, turnId };
    if (legal.roll) this.send({ t: 'roll', gameId, turnId });
    else this.send({ t: 'move', gameId, turnId, token: legal.move[Math.floor(this.rng() * legal.move.length)] });
  }

  onClosed(session, msg) {
    this.check(!session.retiring, 'closed sent to a replaced/dropped socket');
    this.check(this.table.closing, 'closed received but the host never closed the table');
    this.check(sameKeys(msg, ['t', 'scoreboard']) && Array.isArray(msg.scoreboard), 'malformed closed message');
    session.gotClosed = true;
    this.closedMsg = msg;
  }

  onClose(session, code) {
    session.closeCode = code;
    const t = this.table;
    if (session.expectCloseCode !== null) {
      if (code !== session.expectCloseCode) this.fail(`replaced socket closed with ${code}, expected ${session.expectCloseCode}`);
      stats.replacedVerified++;
      t.pendingReplace.delete(session);
    } else if (session.selfClosed) {
      // our own drop
    } else if (session.gotClosed) {
      this.check(code === 1000, `socket closed with ${code} after 'closed', expected 1000`);
    } else {
      this.fail(`socket closed unexpectedly with code ${code}`);
    }
    t.checkDone();
  }
}

async function runTable(no, wsUrl) {
  const t = new Table(no, wsUrl);
  currentTable = t;
  stats.tables++;
  for (let i = 0; i < opts.players; i++) t.bots.push(new Bot(t, i));
  t.dropper = t.bots[1];
  if (opts.players >= 3 && t.target >= 2) {
    t.late = t.bots[opts.players - 1];
    t.lateState = 'waiting';
  }
  t.early = t.late ? opts.players - 1 : opts.players;
  await t.host.open({ t: 'create', name: t.host.name, config: t.config });
  for (const bot of t.bots.slice(1, t.early)) await bot.open({ t: 'join', code: t.code, name: bot.name });
  await t.done;
  t.finalChecks();
  if (t.late) t.late.check(t.lateState === 'joined' && (t.score.get(t.late.seat)?.played ?? 0) === t.gamesDone - 1, 'late joiner did not sit out exactly one game');
}

function startWatchdog() {
  return setInterval(() => {
    if (Date.now() - lastUpdateAt < WATCHDOG_MS) return;
    const t = currentTable;
    fail(`stall: no update for ${WATCHDOG_MS / 1000}s`, {
      flags: t && { gamesDone: t.gamesDone, closing: t.closing, reconnecting: t.reconnecting, lateState: t.lateState },
      lastMessages: t ? Object.fromEntries(t.bots.map((b) => [b.name, b.lastMsg])) : null,
    });
  }, 1000);
}

async function main() {
  const startedAt = Date.now();
  const server = await startServer({ port: 0, quiet: true, roomOptions: { pace: false, rng: mulberry32(opts.seed ^ 0x5bd1e995) } });
  const wsUrl = `ws://127.0.0.1:${server.port}/ws`;
  const watchdog = startWatchdog();
  for (let no = 1; stats.games < opts.games; no++) await runTable(no, wsUrl);
  clearInterval(watchdog);
  currentTable = null;
  await server.close();

  const r = stats.reconnects;
  if (r.replace > 0 && stats.replacedVerified !== r.replace)
    fail(`replaced sockets: ${r.replace} attempted, ${stats.replacedVerified} closed with ${WS_CLOSE_REPLACED}`);
  if (stats.replacedVerified < 1) fail('the replaced-socket (4001) path was never exercised');
  if (sum(Object.values(r)) >= 3 && stats.actionsAfterResume === 0) fail('the reconnecting bot never acted after a resume');

  const b = stats.bonus;
  const p = stats.pass;
  console.log(
    [
      `bots OK  seed=${opts.seed} players=${opts.players} games=${stats.games} (first ${stats.playTo.first}, all ${stats.playTo.all})`,
      `  tables ${stats.tables}  late joins ${stats.lateJoins}  finishes ${stats.finishes}`,
      `  rolls ${stats.rolls}  moves ${stats.moves} (auto ${stats.autoMoves}, chosen ${stats.choices})  entries ${stats.entries}  captures ${stats.captures}  tokens home ${stats.homes}`,
      `  extra rolls: six ${b.six}, capture ${b.capture}, home ${b.home}   passes: no moves ${p.noMoves}, three sixes ${p.threeSixes}`,
      `  reconnects ${sum(Object.values(r))} (replace ${r.replace} [4001 verified ${stats.replacedVerified}], close ${r.close}, terminate ${r.terminate}; acted after resume ${stats.actionsAfterResume})`,
      `  updates checked ${stats.updates}  elapsed ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
    ].join('\n'),
  );

  setTimeout(() => {
    console.error(`FAIL: process did not exit 3s after shutdown; live handles: ${JSON.stringify(process.getActiveResourcesInfo())}`);
    process.exit(1);
  }, 3000).unref();
}

main().catch((err) => fail(`crashed: ${err.stack}`));
