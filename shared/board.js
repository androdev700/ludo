// Board geometry shared by the engine and the renderer. The board is a 15x15 grid; a point (x, y) is in
// cell units with x to the right and y down, so cell (c, r) spans [c, c+1] x [r, r+1] and its centre is
// (c + 0.5, r + 0.5). Seat 0's yard is the top-left corner, then clockwise: 1 top-right, 2 bottom-right,
// 3 bottom-left.

export const GRID = 15;
export const TRACK_LEN = 52;
export const LAST_TRACK = 50;
export const HOME_COLUMN_START = 51;
export const HOME = 56;
export const YARD = -1;
export const SEAT_OFFSET = 13;

function run(cells, c0, r0, dc, dr, n) {
  for (let i = 0; i < n; i++) cells.push([c0 + dc * i, r0 + dr * i]);
}

/** The 52 main-track cells as [col, row], index 0 = seat 0's start square, running clockwise. */
export const TRACK = (() => {
  const t = [];
  run(t, 1, 6, 1, 0, 5);
  run(t, 6, 5, 0, -1, 6);
  t.push([7, 0]);
  run(t, 8, 0, 0, 1, 6);
  run(t, 9, 6, 1, 0, 6);
  t.push([14, 7]);
  run(t, 14, 8, -1, 0, 6);
  run(t, 8, 9, 0, 1, 6);
  t.push([7, 14]);
  run(t, 6, 14, 0, -1, 6);
  run(t, 5, 8, -1, 0, 6);
  t.push([0, 7]);
  t.push([0, 6]);
  return t;
})();

/** Home column cells per seat, from the entry (pos 51) to the cell before home (pos 55). */
export const HOME_COLUMNS = [
  [1, 2, 3, 4, 5].map((c) => [c, 7]),
  [1, 2, 3, 4, 5].map((r) => [7, r]),
  [13, 12, 11, 10, 9].map((c) => [c, 7]),
  [13, 12, 11, 10, 9].map((r) => [7, r]),
];

export const START_SQUARES = [0, 13, 26, 39];
export const STAR_SQUARES = [8, 21, 34, 47];
export const SAFE_SQUARES = new Set([...START_SQUARES, ...STAR_SQUARES]);

/** Top-left cell of each seat's 6x6 yard. */
export const YARD_ORIGIN = [
  [0, 0],
  [9, 0],
  [9, 9],
  [0, 9],
];

const YARD_SLOTS = [
  [2, 2],
  [4, 2],
  [2, 4],
  [4, 4],
];

/** Where finished tokens stand, inside each seat's triangle of the centre square. */
const HOME_SPOTS = [
  [
    [6.55, 7.0],
    [6.55, 8.0],
    [7.05, 7.25],
    [7.05, 7.75],
  ],
];
function rotateSpot([x, y], quarterTurns) {
  let px = x;
  let py = y;
  for (let i = 0; i < quarterTurns; i++) [px, py] = [GRID - py, px];
  return [px, py];
}
for (let s = 1; s < 4; s++) HOME_SPOTS.push(HOME_SPOTS[0].map((p) => rotateSpot(p, s)));

/** Absolute track index of a token's relative position, or null when it is not on the main track. */
export function globalIndex(seat, pos) {
  if (pos < 0 || pos > LAST_TRACK) return null;
  return (pos + SEAT_OFFSET * seat) % TRACK_LEN;
}

export const isSafe = (seat, pos) => {
  const g = globalIndex(seat, pos);
  return g === null || SAFE_SQUARES.has(g);
};

/** Board point {x, y} (cell units) where token `token` of `seat` stands at relative position `pos`. */
export function pointOf(seat, pos, token = 0) {
  if (pos === YARD) {
    const [ox, oy] = YARD_ORIGIN[seat];
    const [sx, sy] = YARD_SLOTS[token];
    return { x: ox + sx, y: oy + sy };
  }
  if (pos >= HOME) {
    const [x, y] = HOME_SPOTS[seat][token];
    return { x, y };
  }
  const [c, r] = pos >= HOME_COLUMN_START ? HOME_COLUMNS[seat][pos - HOME_COLUMN_START] : TRACK[globalIndex(seat, pos)];
  return { x: c + 0.5, y: r + 0.5 };
}

/** Positions a token passes through moving from `from` to `to`, excluding `from`, including `to`. */
export function pathOf(from, to) {
  if (from === YARD) return [0];
  const out = [];
  for (let p = from + 1; p <= to; p++) out.push(p);
  return out;
}
