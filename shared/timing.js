// Nominal animation durations. The client paces animations with these and the server adds the same
// budget to turn clocks, so animation time never eats a player's clock.

export const STEP_MS = 180;
export const ENTER_MS = 520;
export const CAPTURE_MS = 650;

const FIXED_MS = {
  gameStart: 900,
  turn: 0,
  roll: 950,
  pass: 650,
  finish: 1850,
  gameEnd: 0,
};

export function eventMs(ev) {
  if (ev.e === 'move') {
    const travel = ev.from === -1 ? ENTER_MS : (ev.to - ev.from) * STEP_MS + 120;
    return travel + (ev.captured.length ? CAPTURE_MS : 0);
  }
  return FIXED_MS[ev.e] ?? 0;
}

export function animBudget(events) {
  let total = 0;
  for (const ev of events) total += eventMs(ev);
  return total;
}
