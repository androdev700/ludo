// Every sound is synthesized with WebAudio. Synth functions take (ctx, dest, t, opts) and return
// their end time, so they render the same into a live AudioContext or an OfflineAudioContext.

const MUTE_KEY = 'ludo:muted';
const SILENT = 0.0001;

let ctx = null;
let master = null;
let muted = readMuted();
let autoUnlockInstalled = false;
let gestureArmed = false;

const noiseBuffers = new WeakMap();

function readMuted() {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

function rand(min, max) {
  return min + Math.random() * (max - min);
}

function noiseBuffer(ac) {
  let buf = noiseBuffers.get(ac);
  if (!buf) {
    buf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noiseBuffers.set(ac, buf);
  }
  return buf;
}

function envelope(ac, dest, t, peak, attack, decay) {
  const g = ac.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(SILENT, t + attack + decay);
  g.connect(dest);
  return g;
}

function tone(ac, dest, { t, freq, to, glide, type = 'sine', peak, attack = 0.004, decay }) {
  const end = t + attack + decay;
  const osc = ac.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, t + (glide ?? attack + decay));
  osc.connect(envelope(ac, dest, t, peak, attack, decay));
  osc.start(t);
  osc.stop(end + 0.02);
  return end;
}

function noise(ac, dest, { t, peak, attack = 0.003, decay, filter = 'bandpass', freq, to, glide, q = 1 }) {
  const end = t + attack + decay;
  const src = ac.createBufferSource();
  src.buffer = noiseBuffer(ac);
  const bq = ac.createBiquadFilter();
  bq.type = filter;
  bq.Q.value = q;
  bq.frequency.setValueAtTime(freq, t);
  if (to) bq.frequency.exponentialRampToValueAtTime(to, t + (glide ?? attack + decay));
  src.connect(bq);
  bq.connect(envelope(ac, dest, t, peak, attack, decay));
  src.start(t, rand(0, 0.7));
  src.stop(end + 0.02);
  return end;
}

function bellNote(ac, dest, t, freq, peak, decay) {
  // Inharmonic upper partials decaying faster than the fundamental read as a bell.
  tone(ac, dest, { t, freq, peak, attack: 0.005, decay });
  tone(ac, dest, { t, freq: freq * 2.0, peak: peak * 0.35, attack: 0.004, decay: decay * 0.5 });
  tone(ac, dest, { t, freq: freq * 2.76, peak: peak * 0.15, attack: 0.003, decay: decay * 0.3 });
  return t + 0.005 + decay;
}

function clack(ac, dest, t, peak) {
  const f = rand(900, 1600);
  const decay = rand(0.025, 0.05);
  tone(ac, dest, { t, freq: f, to: f * 0.8, peak, attack: 0.001, decay });
  noise(ac, dest, { t, peak: peak * 0.8, attack: 0.001, decay: 0.018, freq: rand(2500, 4200), q: 1.2 });
  return t + decay + 0.001;
}

function arpeggio(ac, dest, t, notes, { gap, peak, decay, last, type = 'triangle' }) {
  let end = t;
  notes.forEach((freq, i) => {
    const d = i === notes.length - 1 ? last : decay;
    end = Math.max(end, tone(ac, dest, { t: t + i * gap, freq, type, peak, attack: 0.005, decay: d }));
  });
  return end;
}

const SYNTHS = {
  dice(ac, dest, t) {
    // A shake in the hand, a tumble across the board that slows down, then the die settles.
    let at = t;
    let end = t;
    for (let i = 0; i < 4; i++) {
      end = Math.max(end, clack(ac, dest, at, 0.12 * rand(0.7, 1)));
      at += rand(0.035, 0.05);
    }
    at += 0.12;
    let gap = 0.05;
    for (let i = 0; i < 6; i++) {
      end = Math.max(end, clack(ac, dest, at, 0.22 * (1 - i * 0.12)));
      at += gap;
      gap *= 1.28;
    }
    tone(ac, dest, { t: at, freq: 160, to: 90, glide: 0.08, peak: 0.3, attack: 0.002, decay: 0.09 });
    return Math.max(end, at + 0.1);
  },

  step(ac, dest, t) {
    const f = rand(620, 760);
    noise(ac, dest, { t, peak: 0.05, attack: 0.001, decay: 0.012, filter: 'highpass', freq: 3000, q: 0.7 });
    return tone(ac, dest, { t, freq: f, to: f * 0.7, glide: 0.04, peak: 0.16, attack: 0.002, decay: 0.05 });
  },

  enter(ac, dest, t) {
    noise(ac, dest, { t, peak: 0.22, attack: 0.16, decay: 0.12, freq: 500, to: 3200, glide: 0.28, q: 1.3 });
    return tone(ac, dest, { t: t + 0.28, freq: 520, to: 1100, glide: 0.05, peak: 0.3, attack: 0.002, decay: 0.12 });
  },

  capture(ac, dest, t) {
    tone(ac, dest, { t, freq: 130, to: 48, glide: 0.25, peak: 0.6, attack: 0.003, decay: 0.32 });
    noise(ac, dest, { t, peak: 0.35, attack: 0.002, decay: 0.08, filter: 'lowpass', freq: 900, q: 0.7 });
    return arpeggio(ac, dest, t + 0.12, [659.25, 523.25, 415.3, 329.63], { gap: 0.09, peak: 0.13, decay: 0.12, last: 0.35 });
  },

  safe(ac, dest, t) {
    return bellNote(ac, dest, t, 1567.98, 0.12, 0.35);
  },

  home(ac, dest, t) {
    let end = t;
    [783.99, 987.77, 1174.66, 1567.98].forEach((f, i) => {
      end = Math.max(end, bellNote(ac, dest, t + i * 0.07, f, 0.22, i === 3 ? 0.9 : 0.35));
    });
    return end;
  },

  finish(ac, dest, t) {
    const end = arpeggio(ac, dest, t, [523.25, 659.25, 783.99, 1046.5], { gap: 0.11, peak: 0.2, decay: 0.22, last: 0.25 });
    let chord = end;
    for (const f of [523.25, 659.25, 783.99, 1046.5]) {
      chord = Math.max(chord, tone(ac, dest, { t: t + 0.5, freq: f, type: 'triangle', peak: 0.09, attack: 0.02, decay: 1.2 }));
    }
    for (let i = 0; i < 6; i++) bellNote(ac, dest, t + 0.55 + i * 0.08, rand(1800, 3200), 0.05, 0.25);
    return chord;
  },

  start(ac, dest, t) {
    return arpeggio(ac, dest, t, [392.0, 523.25, 659.25], { gap: 0.08, peak: 0.16, decay: 0.12, last: 0.35, type: 'sine' });
  },

  pass(ac, dest, t) {
    tone(ac, dest, { t, freq: 392.0, type: 'triangle', peak: 0.16, attack: 0.006, decay: 0.16 });
    return tone(ac, dest, { t: t + 0.14, freq: 311.13, type: 'triangle', peak: 0.16, attack: 0.006, decay: 0.3 });
  },

  yourTurn(ac, dest, t) {
    bellNote(ac, dest, t, 880, 0.5, 0.45);
    return bellNote(ac, dest, t + 0.16, 1318.5, 0.5, 0.8);
  },

  tick(ac, dest, t) {
    noise(ac, dest, { t, peak: 0.06, attack: 0.001, decay: 0.012, filter: 'highpass', freq: 3500, q: 0.7 });
    return tone(ac, dest, { t, freq: 1250, peak: 0.1, attack: 0.001, decay: 0.03 });
  },

  tickUrgent(ac, dest, t) {
    noise(ac, dest, { t, peak: 0.08, attack: 0.001, decay: 0.012, filter: 'highpass', freq: 4000, q: 0.7 });
    return tone(ac, dest, { t, freq: 1650, peak: 0.14, attack: 0.001, decay: 0.035 });
  },

  join(ac, dest, t) {
    return tone(ac, dest, { t, freq: 420, to: 760, glide: 0.035, peak: 0.22, attack: 0.003, decay: 0.07 });
  },

  error(ac, dest, t) {
    tone(ac, dest, { t, freq: 220, type: 'square', peak: 0.07, attack: 0.004, decay: 0.09 });
    return tone(ac, dest, { t: t + 0.11, freq: 175, type: 'square', peak: 0.07, attack: 0.004, decay: 0.14 });
  },
};

export const SOUND_NAMES = Object.keys(SYNTHS);

export function synth(ac, dest, name, t, opts) {
  const fn = SYNTHS[name];
  if (!fn) throw new Error(`unknown sound: ${name}`);
  return fn(ac, dest, t, opts);
}

export function createOutput(ac) {
  const gain = ac.createGain();
  gain.gain.value = 0.8;
  const comp = ac.createDynamicsCompressor();
  comp.threshold.value = -10;
  comp.knee.value = 10;
  comp.ratio.value = 4;
  comp.attack.value = 0.003;
  comp.release.value = 0.15;
  gain.connect(comp);
  comp.connect(ac.destination);
  return gain;
}

function ensureContext() {
  if (ctx) return ctx;
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  master = createOutput(ctx);
  if (muted) master.gain.value = 0;
  noiseBuffer(ctx);
  return ctx;
}

export function isRunning() {
  return !!ctx && ctx.state === 'running';
}

export function isMuted() {
  return muted;
}

export function setMuted(value) {
  muted = !!value;
  try {
    localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
  } catch {}
  if (ctx && master) master.gain.setTargetAtTime(muted ? 0 : 0.8, ctx.currentTime, 0.02);
}

export function play(name, opts = {}) {
  if (muted) return;
  // Chrome logs an intervention error for vibrate() before the first user gesture.
  if (name === 'yourTurn' && navigator.userActivation?.hasBeenActive !== false) navigator.vibrate?.(80);
  if (!isRunning()) return;
  try {
    synth(ctx, master, name, ctx.currentTime + 0.005 + (opts.delay ?? 0), opts);
  } catch (err) {
    console.warn('sound:', err);
  }
}

export async function unlock() {
  const ac = ensureContext();
  if (!ac) return false;
  // iOS only unlocks output once a buffer has started inside a user gesture.
  try {
    const src = ac.createBufferSource();
    src.buffer = ac.createBuffer(1, 1, ac.sampleRate);
    src.connect(ac.destination);
    src.start(0);
  } catch {}
  if (ac.state !== 'running') {
    try {
      await ac.resume();
    } catch {}
  }
  return isRunning();
}

const GESTURES = ['pointerdown', 'keydown', 'touchend'];

function onGesture() {
  unlock().then((running) => {
    if (running) disarm();
  });
}

function arm() {
  if (gestureArmed) return;
  gestureArmed = true;
  for (const type of GESTURES) addEventListener(type, onGesture, { capture: true, passive: true });
}

function disarm() {
  if (!gestureArmed) return;
  gestureArmed = false;
  for (const type of GESTURES) removeEventListener(type, onGesture, { capture: true });
}

function onVisibility() {
  if (document.visibilityState !== 'visible' || !ctx || ctx.state === 'running') return;
  // iOS can leave the context "interrupted"; resume may need a fresh gesture, so re-arm on failure.
  ctx.resume().catch(() => {}).then(() => {
    if (!isRunning()) arm();
  });
}

export function installAutoUnlock() {
  if (autoUnlockInstalled) return;
  autoUnlockInstalled = true;
  try {
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
  } catch {}
  arm();
  document.addEventListener('visibilitychange', onVisibility);
}
