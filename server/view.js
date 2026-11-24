import { COLORS } from '../shared/protocol.js';
import { isLive, legal } from './engine/game.js';

function seatView(room, playerId, seat) {
  const player = room.players.get(playerId);
  return {
    seat,
    color: COLORS[seat],
    name: player.name,
    connected: player.connected,
    away: player.away,
    isHost: player.id === room.hostId,
    wins: player.wins,
    inGame: room.gamePlayerIds.has(player.id),
  };
}

function gameView(room, game) {
  const timed = isLive(game) && room.turnDeadline !== null;
  return {
    gameId: game.id,
    phase: game.phase,
    players: [...game.players],
    toAct: game.toAct,
    step: game.step,
    turnId: game.turnId,
    dice: game.dice,
    diceSeat: game.diceSeat,
    sixes: game.sixes,
    movable: [...game.movable],
    tokens: Object.fromEntries(game.players.map((s) => [s, [...game.tokens[s]]])),
    places: [...game.places],
    remainingMs: timed ? Math.max(0, room.turnDeadline - room.now()) : 0,
    turnMs: timed ? room.turnMs : 0,
  };
}

/** @returns {import('../shared/protocol.js').View} */
export function viewFor(room, playerId) {
  const { config, share, game } = room;
  const me = room.players.get(playerId);
  const mySeat = me ? me.seat : null;
  return {
    room: {
      code: room.code,
      status: room.status,
      hostId: room.hostId,
      config: { turnSeconds: config.turnSeconds, playTo: config.playTo },
      share: { lan: [...(share?.lan ?? [])], tunnel: share?.tunnel ?? null },
    },
    seats: room.seats.map((id, seat) => (id ? seatView(room, id, seat) : null)),
    game: game ? gameView(room, game) : null,
    you: {
      playerId,
      seat: mySeat ?? -1,
      isHost: playerId === room.hostId,
      legal: mySeat === null ? null : legal(game, mySeat),
    },
  };
}
