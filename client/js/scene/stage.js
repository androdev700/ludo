import * as THREE from 'three';
import { YARD, HOME, YARD_ORIGIN, pointOf, pathOf } from '/shared/board.js';
import { STEP_MS, ENTER_MS, CAPTURE_MS } from '/shared/timing.js';
import { Tweener, ease, lerp } from './tween.js';
import { createBoard, JEWELS, HALF, LIP, PLINTH_Y } from './board.js';
import { createPawnKit, Pawn, PAWN_H } from './pawns.js';
import { createDie } from './dice.js';

const DEG = Math.PI / 180;
const FOV = 30;
const FIT_MARGIN = 8;
const ROLL_MS = 900;
const SETTLE_MS = 100;
const HOP_H = 0.42;
const ENTER_H = 1.5;
const CAPTURE_H = 2.4;
const GLOW = 0.6;
const CORNERS = ['tl', 'tr', 'br', 'bl'];
const YARD_CORNER = [
  [0, 0],
  [15, 0],
  [15, 15],
  [0, 15],
];
const HOME_TRIANGLE = [
  [6.5, 7.5],
  [7.5, 6.5],
  [8.5, 7.5],
  [7.5, 8.5],
];
// Offsets (screen-aligned, cell units) and scale for several tokens sharing one cell.
const CLUSTER = [
  null,
  [[0, 0]],
  [
    [-0.21, 0],
    [0.21, 0],
  ],
  [
    [-0.22, 0.13],
    [0.22, 0.13],
    [0, -0.17],
  ],
  [
    [-0.19, -0.19],
    [0.19, -0.19],
    [-0.19, 0.19],
    [0.19, 0.19],
  ],
];
const CLUSTER_SCALE = [1, 1, 0.78, 0.68, 0.62];
const CROWD_SCALE = 0.54;
const HOME_SCALE = 0.6;

const emptyRect = () => ({ l: Infinity, t: Infinity, r: -Infinity, b: -Infinity });

function createConfetti() {
  const N = 180;
  const LIFE = 1800;
  const geo = new THREE.PlaneGeometry(0.2, 0.11);
  const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false });
  const mesh = new THREE.InstancedMesh(geo, mat, N);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.visible = false;
  const P = new Float32Array(N * 3);
  const V = new Float32Array(N * 3);
  const A = new Float32Array(N * 3);
  const W = new Float32Array(N);
  const color = new THREE.Color();
  const axis = new THREE.Vector3();
  const dummy = new THREE.Object3D();
  let t = 0;
  let done = null;

  function burst(x, z, palette) {
    for (let i = 0; i < N; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 1 + Math.random() * 3.2;
      P[i * 3] = x + (Math.random() - 0.5) * 0.4;
      P[i * 3 + 1] = 0.4;
      P[i * 3 + 2] = z + (Math.random() - 0.5) * 0.4;
      V[i * 3] = Math.cos(a) * sp;
      V[i * 3 + 1] = 5 + Math.random() * 4.5;
      V[i * 3 + 2] = Math.sin(a) * sp;
      axis.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      A[i * 3] = axis.x;
      A[i * 3 + 1] = axis.y;
      A[i * 3 + 2] = axis.z;
      W[i] = 6 + Math.random() * 12;
      mesh.setColorAt(i, color.set(palette[i % palette.length]));
    }
    mesh.instanceColor.needsUpdate = true;
    t = 0;
    mesh.visible = true;
    done?.(true);
    return new Promise((resolve) => {
      done = resolve;
    });
  }

  function update(dt) {
    if (!mesh.visible) return false;
    t += dt;
    const s = dt / 1000;
    const fade = t > LIFE * 0.65 ? Math.max(0, 1 - (t - LIFE * 0.65) / (LIFE * 0.35)) : 1;
    for (let i = 0; i < N; i++) {
      const j = i * 3;
      V[j + 1] = Math.max(-1.8, V[j + 1] - 11 * s);
      V[j] *= 1 - 1.5 * s;
      V[j + 2] *= 1 - 1.5 * s;
      P[j] += V[j] * s;
      P[j + 1] += V[j + 1] * s;
      P[j + 2] += V[j + 2] * s;
      if (P[j + 1] < 0.03) {
        P[j + 1] = 0.03;
        V[j] = V[j + 1] = V[j + 2] = 0;
      }
      dummy.position.set(P[j], P[j + 1], P[j + 2]);
      axis.set(A[j], A[j + 1], A[j + 2]);
      dummy.quaternion.setFromAxisAngle(axis, P[j + 1] > 0.03 ? (W[i] * t) / 1000 : 1.5708);
      dummy.scale.setScalar(fade);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (t >= LIFE) {
      mesh.visible = false;
      const d = done;
      done = null;
      d?.(true);
    }
    return true;
  }

  function stop() {
    mesh.visible = false;
    done?.(false);
    done = null;
  }

  function dispose() {
    stop();
    geo.dispose();
    mat.dispose();
    mesh.dispose();
  }

  return { mesh, burst, update, stop, dispose };
}

export function createStage(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const BG = 0x07080b;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BG);
  scene.fog = new THREE.Fog(BG, 40, 100);

  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 300);

  const spot = new THREE.SpotLight(0xffe0b5, 3.9, 0, 0.6, 0.65, 0);
  spot.position.set(0, 24, 6);
  spot.castShadow = true;
  spot.shadow.bias = -0.0004;
  spot.shadow.normalBias = 0.02;
  spot.shadow.radius = 3;
  spot.shadow.camera.near = 12;
  spot.shadow.camera.far = 40;
  scene.add(spot, spot.target);
  const hemi = new THREE.HemisphereLight(0xc4d2e6, 0x2a1b10, 0.75);
  scene.add(hemi);
  const rim = new THREE.DirectionalLight(0x9db9ff, 0.7);
  rim.position.set(0, 8, -30);
  scene.add(rim);

  const board = createBoard(renderer);
  scene.add(board.group, board.floor);
  const O = board.outer;
  spot.angle = Math.atan2(O * Math.SQRT2 + 4, spot.position.y);

  const kit = createPawnKit();
  const pawns = [0, 1, 2, 3].map((seat) =>
    [0, 1, 2, 3].map((token) => {
      const p = new Pawn(kit, seat, token);
      p.root.visible = false;
      board.group.add(p.root);
      return p;
    })
  );
  const allPawns = pawns.flat();
  const rings = [0, 1, 2, 3].map(() => {
    const r = kit.makeRing();
    board.group.add(r);
    return r;
  });
  const die = createDie(renderer);
  die.root.visible = false;
  board.group.add(die.root);
  const confetti = createConfetti();
  board.group.add(confetti.mesh);

  const tw = new Tweener();
  const st = {
    players: new Set(),
    pos: [0, 1, 2, 3].map(() => [YARD, YARD, YARD, YARD]),
    quarter: 0,
    active: null,
    die: { value: null, seat: null, x: 0, z: 0, yaw: 0 },
  };
  const flying = new Set();
  const movable = [];
  let onPick = null;
  const glow = { seat: null, k: 0, target: 0 };
  let cssW = 0;
  let cssH = 0;
  let dirty = true;
  let raf = 0;
  let last = performance.now();
  let disposed = false;
  let insets = { top: 0, right: 0, bottom: 0, left: 0 };
  let insetKey = '';
  let rect = { l: 0, t: 0, r: 0, b: 0 };
  const layoutCbs = new Set();
  const diceCbs = new Set();
  const tmp = new THREE.Vector3();
  const fitPts = [];
  for (const y of [LIP, PLINTH_Y]) for (const x of [-O, O]) for (const z of [-O, O]) fitPts.push(new THREE.Vector3(x, y, z));

  const alive = (gen) => gen === tw.generation && !disposed;
  const local = (pt) => ({ x: pt.x - HALF, z: pt.y - HALF });

  /** Sets each visible, grounded pawn's target (tx, tz, ts), spreading tokens that share a point. */
  function computeTargets() {
    const groups = new Map();
    for (const p of allPawns) {
      if (!p.root.visible || flying.has(p)) continue;
      const pos = st.pos[p.seat][p.token];
      const pt = pointOf(p.seat, pos, p.token);
      const key = Math.round(pt.x * 10) * 1000 + Math.round(pt.y * 10);
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { pt, home: pos >= HOME, list: [] }));
      g.list.push(p);
    }
    const a = st.quarter * (Math.PI / 2);
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    for (const { pt, home, list } of groups.values()) {
      const n = list.length;
      const scale = home ? HOME_SCALE : n <= 4 ? CLUSTER_SCALE[n] : CROWD_SCALE;
      list.forEach((p, i) => {
        let ox = 0;
        let oz = 0;
        if (n > 4) {
          const t = (i / n) * Math.PI * 2;
          ox = Math.cos(t) * 0.27;
          oz = Math.sin(t) * 0.27;
        } else [ox, oz] = CLUSTER[n][i];
        // Offsets are screen-aligned; undo the board's turn so a cluster always fans out sideways.
        p.tx = pt.x - HALF + ox * cos - oz * sin;
        p.tz = pt.y - HALF + ox * sin + oz * cos;
        p.ts = scale;
      });
    }
  }

  function arrange(ms) {
    computeTargets();
    const list = allPawns.filter((p) => p.root.visible && !flying.has(p));
    dirty = true;
    if (!ms) {
      for (const p of list) {
        p.root.position.set(p.tx, 0, p.tz);
        p.setScale(p.ts);
        p.body.scale.set(1, 1, 1);
      }
      return Promise.resolve(true);
    }
    for (const p of list) {
      p.fx = p.root.position.x;
      p.fy = p.root.position.y;
      p.fz = p.root.position.z;
      p.fs = p.root.scale.x;
      p.fsy = p.body.scale.y;
    }
    return tw.run(
      ms,
      (k) => {
        for (const p of list) {
          p.root.position.set(lerp(p.fx, p.tx, k), lerp(p.fy, 0, k), lerp(p.fz, p.tz, k));
          p.setScale(lerp(p.fs, p.ts, k));
          const sy = lerp(p.fsy, 1, k);
          const sx = 1 / Math.sqrt(sy);
          p.body.scale.set(sx, sy, sx);
        }
      },
      ease.outCubic
    );
  }

  function hop(p, ax, az, bx, bz, ms, h, s0, squashIn, spin) {
    return tw.run(
      ms,
      (k) => {
        const e = ease.inOutQuad(k);
        p.root.position.set(lerp(ax, bx, e), h * Math.sin(Math.PI * k), lerp(az, bz, e));
        p.setScale(lerp(s0, 1, e));
        let sy = 1 + 0.07 * Math.sin(Math.PI * k);
        if (squashIn && k < 0.2) sy -= 0.16 * (1 - k / 0.2);
        if (k > 0.85) sy -= (0.16 * (k - 0.85)) / 0.15;
        const sx = 1 / Math.sqrt(sy);
        p.body.scale.set(sx, sy, sx);
        p.body.rotation.y = spin * e;
      },
      ease.linear
    );
  }

  async function move(seat, token, from, to) {
    const p = pawns[seat]?.[token];
    if (!p || !p.root.visible) return false;
    const gen = tw.generation;
    st.pos[seat][token] = to;
    flying.add(p);
    arrange(SETTLE_MS);
    let ax = p.root.position.x;
    let az = p.root.position.z;
    const s0 = p.root.scale.x;
    if (from === YARD) {
      const b = local(pointOf(seat, 0, token));
      if (!(await hop(p, ax, az, b.x, b.z, ENTER_MS - SETTLE_MS, ENTER_H, s0, false, Math.PI * 2)) || !alive(gen)) return false;
    } else {
      const path = pathOf(from, to);
      for (let i = 0; i < path.length; i++) {
        const b = local(pointOf(seat, path[i], token));
        if (!(await hop(p, ax, az, b.x, b.z, STEP_MS, HOP_H, i ? 1 : s0, i > 0, 0)) || !alive(gen)) return false;
        ax = b.x;
        az = b.z;
      }
    }
    p.body.rotation.y = 0;
    flying.delete(p);
    return arrange(SETTLE_MS);
  }

  async function capture(seat, token, from) {
    const p = pawns[seat]?.[token];
    if (!p || !p.root.visible) return false;
    const gen = tw.generation;
    st.pos[seat][token] = YARD;
    flying.add(p);
    if (from != null) {
      const f = local(pointOf(seat, from, token));
      if (Math.hypot(p.root.position.x - f.x, p.root.position.z - f.z) > 0.6) p.root.position.set(f.x, 0, f.z);
    }
    arrange(SETTLE_MS);
    const ax = p.root.position.x;
    const az = p.root.position.z;
    const s0 = p.root.scale.x;
    const b = local(pointOf(seat, YARD, token));
    const c = PAWN_H / 2;
    const ok = await tw.run(
      CAPTURE_MS - SETTLE_MS,
      (k) => {
        const e = ease.inOutQuad(k);
        p.root.position.set(lerp(ax, b.x, e), CAPTURE_H * Math.sin(Math.PI * k), lerp(az, b.z, e));
        p.setScale(lerp(s0, 1, e));
        // Tumble end over end about the pawn's middle rather than its base.
        const a = Math.PI * 2 * e;
        p.body.rotation.set(a, Math.PI * 3 * e, 0);
        p.body.position.set(0, c - c * Math.cos(a), -c * Math.sin(a));
        p.body.scale.set(1, 1, 1);
      },
      ease.linear
    );
    if (!ok || !alive(gen)) return false;
    p.resetBody();
    flying.delete(p);
    return arrange(SETTLE_MS);
  }

  function restOf(seat) {
    const [cx, cy] = YARD_CORNER[seat];
    return { x: (cx - HALF) * 0.29, z: (cy - HALF) * 0.29 };
  }

  function placeDie() {
    const d = st.die;
    if (d.value == null) die.root.visible = false;
    else die.place(d.x, d.z, d.value, d.yaw);
  }

  async function roll(seat, value) {
    if (!(seat >= 0 && seat < 4) || !(value >= 1 && value <= 6)) return false;
    const [cx, cy] = YARD_CORNER[seat];
    const r = restOf(seat);
    const yaw = (Math.random() - 0.5) * 0.7;
    st.die = { value, seat, x: r.x, z: r.z, yaw };
    const ok = await die.roll(tw, (cx - HALF) * 1.08, (cy - HALF) * 1.08, r.x, r.z, value, ROLL_MS, yaw);
    if (ok) dirty = true;
    return ok;
  }

  function celebrate(seat) {
    if (!(seat >= 0 && seat < 4)) return Promise.resolve(false);
    const [x, y] = HOME_TRIANGLE[seat];
    const J = JEWELS[seat];
    return confetti.burst(x - HALF, y - HALF, [J.base, J.light, '#ffd36b', '#fff1d6', J.light, '#f2b33d']);
  }

  function resetPawns() {
    flying.clear();
    for (const p of allPawns) p.resetBody();
  }

  function sync(state = {}) {
    tw.cancelAll();
    const { players = [], tokens = {}, dice = null, diceSeat = null } = state || {};
    st.players = new Set(players);
    for (let s = 0; s < 4; s++) {
      const list = tokens[s];
      for (let t = 0; t < 4; t++) {
        st.pos[s][t] = Number.isInteger(list?.[t]) ? list[t] : YARD;
        pawns[s][t].root.visible = st.players.has(s);
      }
    }
    resetPawns();
    if (!players.length) st.die = { value: null, seat: null, x: 0, z: 0, yaw: 0 };
    else if (dice != null && diceSeat != null) {
      if (dice !== st.die.value || diceSeat !== st.die.seat) st.die = { value: dice, seat: diceSeat, ...restOf(diceSeat), yaw: 0 };
    } else st.die = { value: 6, seat: null, x: 0, z: 0, yaw: 0 };
    placeDie();
    arrange(0);
  }

  function placeRings() {
    rings.forEach((r, i) => (r.visible = i < movable.length));
  }

  function clearMovable() {
    for (const p of movable) {
      p.setGlow(0);
      p.body.position.y = 0;
    }
    movable.length = 0;
    onPick = null;
    placeRings();
    canvas.style.cursor = '';
    dirty = true;
  }

  function setMovable(seat, tokens, cb) {
    clearMovable();
    if (seat == null || !(seat >= 0 && seat < 4) || !tokens?.length) return;
    for (const t of tokens) {
      const p = pawns[seat][t];
      if (p && !movable.includes(p)) movable.push(p);
    }
    onPick = cb || (() => {});
    placeRings();
  }

  function pulse(now) {
    const k = 0.5 + 0.5 * Math.sin(now * 0.0065);
    kit.ringMat.opacity = 0.5 + 0.45 * k;
    for (let i = 0; i < movable.length; i++) {
      const p = movable[i];
      p.setGlow(0.18 + 0.4 * k);
      if (!flying.has(p)) p.body.position.y = 0.03 + 0.07 * k;
      const r = rings[i];
      if (!r) continue;
      r.position.x = p.root.position.x;
      r.position.z = p.root.position.z;
      r.scale.setScalar(p.root.scale.x * (0.92 + 0.14 * k));
    }
  }

  function setActive(seat) {
    const next = seat >= 0 && seat < 4 ? seat : null;
    if (next === st.active) return;
    st.active = next;
    if (next != null) {
      glow.seat = next;
      glow.k = 0;
    }
    glow.target = next != null ? GLOW : 0;
  }

  function fadeGlow(dt) {
    if (glow.k === glow.target) return false;
    const step = (dt / 320) * GLOW;
    glow.k = glow.k < glow.target ? Math.min(glow.target, glow.k + step) : Math.max(glow.target, glow.k - step);
    board.setGlow(glow.k > 0 ? glow.seat : null, glow.k);
    return true;
  }

  function setPerspective(seat) {
    st.quarter = seat >= 0 && seat < 4 ? (seat + 1) % 4 : 0;
    board.group.rotation.y = st.quarter * (Math.PI / 2);
    board.group.updateMatrixWorld();
    tw.cancelAll();
    resetPawns();
    placeDie();
    arrange(0);
  }

  function cornerOf(seat) {
    return CORNERS[(((seat - st.quarter) % 4) + 4) % 4];
  }

  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hitPt = new THREE.Vector3();

  function aim(e) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
  }

  /** Board-local point under the pointer, or null. */
  function groundPoint() {
    if (!ray.ray.intersectPlane(ground, hitPt)) return null;
    return board.group.worldToLocal(hitPt);
  }

  function pawnUnder() {
    if (!movable.length) return null;
    const hits = ray.intersectObjects(
      movable.map((p) => p.hit),
      false
    );
    if (hits.length) return hits[0].object.userData.pawn;
    const g = groundPoint();
    if (!g) return null;
    let best = null;
    let bestD = 0.75;
    for (const p of movable) {
      const d = Math.hypot(p.root.position.x - g.x, p.root.position.z - g.z);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  }

  function diceUnder() {
    if (die.root.visible && ray.intersectObject(die.mesh, false).length) return true;
    if (st.active == null) return false;
    const g = groundPoint();
    if (!g) return false;
    const [ox, oy] = YARD_ORIGIN[st.active];
    const bx = g.x + HALF;
    const by = g.z + HALF;
    return bx >= ox && bx <= ox + 6 && by >= oy && by <= oy + 6;
  }

  const press = { id: -1, x: 0, y: 0, t: 0 };
  function onDown(e) {
    press.id = e.pointerId;
    press.x = e.clientX;
    press.y = e.clientY;
    press.t = performance.now();
  }
  function onUp(e) {
    if (e.pointerId !== press.id) return;
    press.id = -1;
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 12 || performance.now() - press.t > 800) return;
    aim(e);
    const p = pawnUnder();
    if (p) {
      const cb = onPick;
      clearMovable();
      cb(p.token);
      return;
    }
    if (diceCbs.size && diceUnder()) for (const cb of diceCbs) cb();
  }
  function onHover(e) {
    if (e.pointerType !== 'mouse') return;
    aim(e);
    const hot = !!pawnUnder() || (diceCbs.size > 0 && diceUnder());
    canvas.style.cursor = hot ? 'pointer' : '';
  }
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointermove', onHover);

  function onDiceTap(cb) {
    diceCbs.add(cb);
    return () => diceCbs.delete(cb);
  }

  function onLayout(cb) {
    layoutCbs.add(cb);
    return () => layoutCbs.delete(cb);
  }

  function freeRect() {
    const F = { l: insets.left, t: insets.top, r: cssW - insets.right, b: cssH - insets.bottom };
    if (F.r - F.l < 80 || F.b - F.t < 80) return { l: 0, t: 0, r: cssW, b: cssH };
    return F;
  }

  function projectRect() {
    const r = emptyRect();
    for (const v of fitPts) {
      tmp.copy(v).project(camera);
      const x = ((tmp.x + 1) / 2) * cssW;
      const y = ((1 - tmp.y) / 2) * cssH;
      if (x < r.l) r.l = x;
      if (x > r.r) r.r = x;
      if (y < r.t) r.t = y;
      if (y > r.b) r.b = y;
    }
    return r;
  }

  function fitCamera() {
    const w = cssW;
    const h = cssH;
    const F = freeRect();
    // Portrait screens look a little more top-down so the far yards keep their size.
    const pitch = (h > w ? 66 : 62) * DEG;
    camera.fov = FOV;
    camera.aspect = w / h;
    const dx = (F.l + F.r - w) / 2;
    if (Math.abs(dx) >= 0.5) camera.setViewOffset(w, h, -dx, 0, w, h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();

    const place = (D, tz) => {
      camera.position.set(0, D * Math.sin(pitch), tz + D * Math.cos(pitch));
      camera.lookAt(0, 0, tz);
      camera.updateMatrixWorld();
    };
    const slack = (D, tz) => {
      place(D, tz);
      const r = projectRect();
      return { left: r.l - F.l, right: F.r - r.r, top: r.t - F.t, bottom: F.b - r.b };
    };
    const closest = (tz) => {
      let lo = 5;
      let hi = 400;
      for (let j = 0; j < 28; j++) {
        const mid = (lo + hi) / 2;
        const s = slack(mid, tz);
        if (Math.min(s.left, s.right, s.top, s.bottom) >= FIT_MARGIN) hi = mid;
        else lo = mid;
      }
      return hi;
    };
    let tz = 0;
    let D = closest(tz);
    for (let iter = 0; iter < 8; iter++) {
      const s = slack(D, tz);
      if (Math.abs(s.bottom - s.top) < 1) break;
      const worldPerPx = (2 * D * Math.tan((camera.fov * Math.PI) / 360)) / h;
      tz -= (((s.bottom - s.top) / 2) * worldPerPx) / Math.sin(pitch);
      D = closest(tz);
    }
    place(D, tz);
    rect = projectRect();
    scene.fog.near = D * 1.1;
    scene.fog.far = D * 2.6;
  }

  function refit() {
    fitCamera();
    dirty = true;
    for (const cb of layoutCbs) cb();
  }

  function setInsets(o = {}) {
    const px = (x) => Math.max(0, Math.round(Number(x) || 0));
    const next = { top: px(o.top), right: px(o.right), bottom: px(o.bottom), left: px(o.left) };
    const key = JSON.stringify(next);
    const resized = !!cssW && (canvas.clientWidth !== cssW || canvas.clientHeight !== cssH);
    if (key === insetKey && !resized) return false;
    insetKey = key;
    insets = next;
    if (resized) layout();
    else if (cssW) refit();
    return true;
  }

  function layout() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    cssW = w;
    cssH = h;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    const size = Math.min(w, h) < 700 ? 1024 : 2048;
    if (spot.shadow.mapSize.x !== size) {
      spot.shadow.mapSize.set(size, size);
      if (spot.shadow.map) {
        spot.shadow.map.dispose();
        spot.shadow.map = null;
      }
    }
    refit();
    // Resizing clears the canvas; draw now so a size flip (rotation) never paints a blank frame.
    renderer.render(scene, camera);
    dirty = false;
  }

  const ro = new ResizeObserver(() => {
    if (canvas.clientWidth !== cssW || canvas.clientHeight !== cssH) layout();
  });
  ro.observe(canvas);
  layout();

  // rAF stops in a hidden tab, which would leave every animation promise pending; finish them instead.
  const onVisibility = () => {
    if (!document.hidden) return;
    tw.cancelAll();
    confetti.stop();
    resetPawns();
    placeDie();
    arrange(0);
  };
  document.addEventListener('visibilitychange', onVisibility);

  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(250, now - last);
    last = now;
    const busy = tw.busy;
    if (busy) tw.update(dt);
    let live = busy || dirty;
    if (movable.length) {
      pulse(now);
      live = true;
    }
    if (confetti.update(dt)) live = true;
    if (fadeGlow(dt)) live = true;
    if (live && cssW) {
      renderer.render(scene, camera);
      dirty = false;
    }
  }
  raf = requestAnimationFrame(frame);

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    ro.disconnect();
    document.removeEventListener('visibilitychange', onVisibility);
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('pointermove', onHover);
    tw.cancelAll();
    layoutCbs.clear();
    diceCbs.clear();
    for (const p of allPawns) p.dispose();
    for (const r of rings) r.removeFromParent();
    kit.dispose();
    die.dispose();
    confetti.dispose();
    board.dispose();
    spot.shadow.map?.dispose();
    renderer.dispose();
  }

  const wrap =
    (fn) =>
    (...args) => {
      dirty = true;
      return fn(...args);
    };

  return {
    setPerspective: wrap(setPerspective),
    setInsets,
    sync: wrap(sync),
    roll: wrap(roll),
    move: wrap(move),
    capture: wrap(capture),
    setMovable: wrap(setMovable),
    setActive: wrap(setActive),
    celebrate: wrap(celebrate),
    cornerOf,
    boardRect: () => ({ ...rect }),
    onLayout,
    onDiceTap,
    dispose,
  };
}
