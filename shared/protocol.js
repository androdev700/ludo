// Wire contract between server and client. Every message is a JSON object with a `t` field.

export const MAX_SEATS = 4;
export const NAME_MAX = 16;
export const TURN_SECONDS_OPTIONS = [10, 15, 20, 30];
export const PLAY_TO_OPTIONS = ['all', 'first'];
export const CODE_LENGTH = 4;
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Seat index -> token colour. Seats are fixed corners: 0 top-left, 1 top-right, 2 bottom-right, 3 bottom-left. */
export const COLORS = ['red', 'green', 'yellow', 'blue'];
export const COLOR_HEX = { red: '#e5484d', green: '#30a46c', yellow: '#f5c542', blue: '#3e82f7' };
/** New players fill opposite corners first, so a two-player game sits face to face. */
export const SEAT_FILL_ORDER = [0, 2, 1, 3];

// Sent as the WebSocket close code when another tab resumes the same seat; the old tab must not reconnect.
export const WS_CLOSE_REPLACED = 4001;

export const C2S = {
  CREATE: 'create',
  JOIN: 'join',
  RESUME: 'resume',
  START: 'start',
  ROLL: 'roll',
  MOVE: 'move',
  CLOSE: 'close',
  LEAVE: 'leave',
  BACK: 'back',
};

export const S2C = {
  WELCOME: 'welcome',
  ERROR: 'error',
  UPDATE: 'update',
  CLOSED: 'closed',
};

export const EV = {
  GAME_START: 'gameStart',
  TURN: 'turn',
  ROLL: 'roll',
  MOVE: 'move',
  PASS: 'pass',
  FINISH: 'finish',
  GAME_END: 'gameEnd',
};

export const ERR = {
  BAD_MESSAGE: 'bad_message',
  BAD_CONFIG: 'bad_config',
  BAD_NAME: 'bad_name',
  NO_ROOM: 'no_room',
  ROOM_FULL: 'room_full',
  ROOM_CLOSED: 'room_closed',
  BAD_TOKEN: 'bad_token',
  NOT_HOST: 'not_host',
  CANNOT_START: 'cannot_start',
  ILLEGAL_ACTION: 'illegal_action',
  STALE_ACTION: 'stale_action',
  RATE_LIMIT: 'rate_limit',
};

/**
 * Returns an error string, or null when the config is valid.
 * @param {RoomConfig} c
 */
export function validateConfig(c) {
  if (!c || typeof c !== 'object') return 'Missing config';
  if (!TURN_SECONDS_OPTIONS.includes(c.turnSeconds)) return 'Invalid turn timer';
  if (!PLAY_TO_OPTIONS.includes(c.playTo)) return 'Invalid finish rule';
  return null;
}

/**
 * ---------- rules (server/engine/game.js is the reference) ----------
 * - 2-4 players, 4 tokens each. Token position `pos` is relative to its owner (see shared/board.js):
 *   -1 = yard, 0..50 = main track (0 = own start square), 51..55 = own home column, 56 = home (finished).
 * - A 6 is needed to bring a token out of the yard onto pos 0. Moving into home needs the exact count.
 * - Landing on a square held by opponent tokens captures all of them (back to the yard) unless the square
 *   is safe (every start square and every star square, see SAFE_SQUARES). Any number of tokens may share a square.
 * - Extra roll after: rolling a 6, capturing, or bringing a token home. Three 6s in a row forfeits the turn
 *   with no move for the third 6.
 * - If the roll gives no legal move the turn passes (a 6 with no legal move still earns the extra roll).
 *   If every legal move is the same (all movable tokens share a square) the server moves automatically.
 * - A player who has all four tokens home takes the next place. playTo 'first' ends the game at the first
 *   finisher; 'all' plays on until one player is left, who takes last place.
 *
 * @typedef {Object} RoomConfig
 * @property {number} turnSeconds  one of TURN_SECONDS_OPTIONS
 * @property {'all'|'first'} playTo
 *
 * ---------- client -> server ----------
 * @typedef {{t:'create', name:string, config:RoomConfig}} CreateMsg
 * @typedef {{t:'join', code:string, name:string}} JoinMsg
 * @typedef {{t:'resume', code:string, token:string}} ResumeMsg
 * @typedef {{t:'start'}} StartMsg      host only; starts a game from the lobby or after a game has ended
 * @typedef {{t:'roll', gameId:number, turnId:number}} RollMsg
 * @typedef {{t:'move', gameId:number, turnId:number, token:number}} MoveMsg   token = 0..3
 * @typedef {{t:'close'}} CloseMsg      host only
 * @typedef {{t:'leave'}} LeaveMsg      outside a game the seat is freed; during a game the player is marked
 *   away and auto-played until the game ends, then removed
 * @typedef {{t:'back'}} BackMsg        clears the sender's away state (set after two missed turns in a row)
 *
 * ---------- server -> client ----------
 * @typedef {{t:'welcome', playerId:string, token:string, code:string, seat:number}} WelcomeMsg
 * @typedef {{t:'error', code:string, message:string}} ErrorMsg
 * @typedef {{t:'update', seq:number, events:GameEvent[], state:View}} UpdateMsg
 *   Events say what to animate, in order; `state` is the truth once they have all played.
 *   Lobby changes and reconnects send events: [].
 * @typedef {{t:'closed', scoreboard:ScoreRow[]}} ClosedMsg
 * @typedef {{name:string, color:string, wins:number, played:number, points:number}} ScoreRow
 *   points per game: 1st = players-1, 2nd = players-2, ... last = 0. Sorted by wins, then points.
 *
 * ---------- events (seat = absolute seat index 0..3) ----------
 * @typedef {{e:'gameStart', gameId:number, players:number[], first:number}} GameStartEv
 *   players = seats in this game in turn order starting from `first`
 * @typedef {{e:'turn', seat:number, turnId:number, step:'roll'|'move', bonus:null|'six'|'capture'|'home', movable:number[]}} TurnEv
 *   step 'roll': seat must roll (bonus says why it is an extra roll, null for a fresh turn).
 *   step 'move': seat must pick one of `movable` (token indices); movable is [] for step 'roll'.
 * @typedef {{e:'roll', seat:number, value:number, sixes:number}} RollEv   sixes = consecutive 6s this turn incl. this roll
 * @typedef {{e:'move', seat:number, token:number, from:number, to:number, captured:{seat:number, token:number, from:number}[]}} MoveEv
 *   from -1 means the token entered the board (to = 0). captured tokens go to -1.
 * @typedef {{e:'pass', seat:number, reason:'noMoves'|'threeSixes'}} PassEv
 * @typedef {{e:'finish', seat:number, place:number}} FinishEv   place is 1-based
 * @typedef {{e:'gameEnd', places:number[]}} GameEndEv          seats in finishing order (every player of the game)
 * @typedef {GameStartEv|TurnEv|RollEv|MoveEv|PassEv|FinishEv|GameEndEv} GameEvent
 *
 * ---------- per-player view ----------
 * @typedef {Object} View
 * @property {{code:string, status:'lobby'|'playing'|'closed', hostId:string, config:RoomConfig,
 *             share:{lan:string[], tunnel:string|null}}} room
 *   status 'lobby' = no game running (before the first game or after one ended)
 * @property {(null|SeatView)[]} seats   length MAX_SEATS, indexed by seat
 * @property {null|GameView} game        the running game, or the last finished one (phase 'complete')
 * @property {{playerId:string, seat:number, isHost:boolean, legal:null|Legal}} you
 *
 * @typedef {{seat:number, color:string, name:string, connected:boolean, away:boolean, isHost:boolean,
 *            wins:number, inGame:boolean}} SeatView
 *   inGame = the seat plays in the current/last game (false for someone who joined mid-game)
 *
 * @typedef {Object} GameView
 * @property {number} gameId
 * @property {'playing'|'complete'} phase
 * @property {number[]} players          seats in turn order
 * @property {null|number} toAct         seat whose turn it is (null when complete)
 * @property {null|'roll'|'move'} step
 * @property {number} turnId
 * @property {null|number} dice          last rolled value (null before the first roll)
 * @property {null|number} diceSeat      who rolled it
 * @property {number} sixes              consecutive sixes of the current turn
 * @property {number[]} movable          tokens toAct may move (step 'move' only, else [])
 * @property {Object<number, number[]>} tokens   seat -> four token positions
 * @property {number[]} places           seats that have finished, in order
 * @property {number} remainingMs        time before toAct is auto-played (0 when nobody is to act);
 *                                       may exceed turnMs while the preceding animations play
 * @property {number} turnMs             the full clock for this turn, for drawing the timer ring
 *
 * @typedef {{roll:boolean, move:number[]}} Legal
 *   Present only when it is the viewer's turn: roll true in step 'roll'; move = movable tokens in step 'move'.
 */
