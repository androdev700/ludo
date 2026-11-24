import * as THREE from 'three';
import { GRID, TRACK, HOME_COLUMNS, START_SQUARES, STAR_SQUARES, YARD_ORIGIN, LAST_TRACK, SEAT_OFFSET, TRACK_LEN } from '/shared/board.js';

export const HALF = GRID / 2;
export const FRAME = 1.15;
export const LIP = 0.2;
export const PLINTH_Y = -0.75;

/** Jewel-tone versions of protocol COLOR_HEX, per seat (red, green, yellow, blue). */
export const JEWELS = [
  { base: '#c42839', dark: '#6e0f1c', light: '#ff6b78' },
  { base: '#138a52', dark: '#07452a', light: '#45d690' },
  { base: '#e3a01a', dark: '#94600a', light: '#ffd35e' },
  { base: '#1f5fcc', dark: '#0e2f6e', light: '#62a0ff' },
];

const IVORY = '#f1e8d4';
const INK = 'rgba(52, 38, 26, 0.5)';
const TEX = 2048;

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function star(g, cx, cy, R, r) {
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rad = i % 2 ? r : R;
    g.lineTo(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad);
  }
  g.closePath();
}

function noise(g, w, h, amt) {
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * amt;
    d[i] += n;
    d[i + 1] += n;
    d[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
}

function drawBoard() {
  const c = makeCanvas(TEX, TEX);
  const g = c.getContext('2d');
  const u = TEX / GRID;
  g.fillStyle = IVORY;
  g.fillRect(0, 0, TEX, TEX);

  const cell = ([col, row], fill) => {
    g.fillStyle = fill;
    g.fillRect(col * u, row * u, u, u);
  };
  for (let s = 0; s < 4; s++) {
    const J = JEWELS[s];
    for (const p of HOME_COLUMNS[s]) cell(p, J.base);
    cell(TRACK[START_SQUARES[s]], J.base);
  }

  g.strokeStyle = INK;
  g.lineWidth = 3;
  for (const [col, row] of [...TRACK, ...HOME_COLUMNS.flat()]) g.strokeRect(col * u, row * u, u, u);

  for (const i of STAR_SQUARES) {
    const [col, row] = TRACK[i];
    star(g, (col + 0.5) * u, (row + 0.52) * u, u * 0.36, u * 0.15);
    g.fillStyle = 'rgba(52, 38, 26, 0.12)';
    g.fill();
    g.lineWidth = 4;
    g.strokeStyle = 'rgba(52, 38, 26, 0.62)';
    g.stroke();
  }
  for (const i of START_SQUARES) {
    const [col, row] = TRACK[i];
    star(g, (col + 0.5) * u, (row + 0.52) * u, u * 0.36, u * 0.15);
    g.lineWidth = 4;
    g.strokeStyle = 'rgba(255, 246, 228, 0.9)';
    g.stroke();
  }

  // An arrow on the last track square points each colour into its home column.
  for (let s = 0; s < 4; s++) {
    const [col, row] = TRACK[(LAST_TRACK + SEAT_OFFSET * s) % TRACK_LEN];
    const [nc, nr] = HOME_COLUMNS[s][0];
    g.save();
    g.translate((col + 0.5) * u, (row + 0.5) * u);
    g.rotate(Math.atan2(nr - row, nc - col));
    g.beginPath();
    g.moveTo(u * 0.32, 0);
    g.lineTo(-u * 0.06, -u * 0.26);
    g.lineTo(-u * 0.06, -u * 0.1);
    g.lineTo(-u * 0.3, -u * 0.1);
    g.lineTo(-u * 0.3, u * 0.1);
    g.lineTo(-u * 0.06, u * 0.1);
    g.lineTo(-u * 0.06, u * 0.26);
    g.closePath();
    g.fillStyle = JEWELS[s].base;
    g.fill();
    g.restore();
  }

  for (let s = 0; s < 4; s++) {
    const J = JEWELS[s];
    const [ox, oy] = YARD_ORIGIN[s];
    const x = ox * u;
    const y = oy * u;
    const W = 6 * u;
    const grad = g.createRadialGradient(x + W / 2, y + W / 2, W * 0.1, x + W / 2, y + W / 2, W * 0.75);
    grad.addColorStop(0, J.base);
    grad.addColorStop(1, J.dark);
    g.fillStyle = grad;
    g.fillRect(x, y, W, W);
    g.lineWidth = 6;
    g.strokeStyle = 'rgba(0, 0, 0, 0.25)';
    g.strokeRect(x + 3, y + 3, W - 6, W - 6);

    g.save();
    g.shadowColor = 'rgba(0, 0, 0, 0.45)';
    g.shadowBlur = u * 0.25;
    g.shadowOffsetY = u * 0.05;
    roundRect(g, x + u, y + u, 4 * u, 4 * u, u * 0.5);
    g.fillStyle = IVORY;
    g.fill();
    g.restore();
    roundRect(g, x + u * 1.12, y + u * 1.12, 3.76 * u, 3.76 * u, u * 0.4);
    g.lineWidth = 3;
    g.strokeStyle = J.base;
    g.globalAlpha = 0.5;
    g.stroke();
    g.globalAlpha = 1;

    for (const [sx, sy] of [
      [2, 2],
      [4, 2],
      [2, 4],
      [4, 4],
    ]) {
      const cx = x + sx * u;
      const cy = y + sy * u;
      const R = u * 0.6;
      const cup = g.createRadialGradient(cx, cy - R * 0.25, R * 0.1, cx, cy, R);
      cup.addColorStop(0, J.dark);
      cup.addColorStop(0.75, J.base);
      cup.addColorStop(1, J.light);
      g.fillStyle = cup;
      g.beginPath();
      g.arc(cx, cy, R, 0, Math.PI * 2);
      g.fill();
      g.lineWidth = 5;
      g.strokeStyle = J.dark;
      g.stroke();
    }
  }

  const tri = [
    [6, 6, 6, 9],
    [6, 6, 9, 6],
    [9, 6, 9, 9],
    [6, 9, 9, 9],
  ];
  tri.forEach(([ax, ay, bx, by], s) => {
    const J = JEWELS[s];
    const mx = ((ax + bx) / 2) * u;
    const my = ((ay + by) / 2) * u;
    const grad = g.createLinearGradient(mx, my, HALF * u, HALF * u);
    grad.addColorStop(0, J.base);
    grad.addColorStop(1, J.dark);
    g.beginPath();
    g.moveTo(ax * u, ay * u);
    g.lineTo(bx * u, by * u);
    g.lineTo(HALF * u, HALF * u);
    g.closePath();
    g.fillStyle = grad;
    g.fill();
    g.lineWidth = 4;
    g.strokeStyle = 'rgba(255, 244, 222, 0.75)';
    g.stroke();
  });

  g.lineWidth = 8;
  g.strokeStyle = 'rgba(40, 28, 18, 0.7)';
  g.strokeRect(4, 4, TEX - 8, TEX - 8);
  for (const [ox, oy] of YARD_ORIGIN) {
    g.lineWidth = 4;
    g.strokeRect(ox * u, oy * u, 6 * u, 6 * u);
  }
  g.strokeRect(6 * u, 6 * u, 3 * u, 3 * u);

  noise(g, TEX, TEX, 10);
  return c;
}

function linenTexture() {
  const S = 256;
  const c = makeCanvas(S, S);
  const g = c.getContext('2d');
  g.fillStyle = '#808080';
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < S; i += 2) {
    g.fillStyle = `rgba(255,255,255,${0.05 + Math.random() * 0.08})`;
    g.fillRect(0, i, S, 1);
    g.fillStyle = `rgba(0,0,0,${0.05 + Math.random() * 0.08})`;
    g.fillRect(i, 0, 1, S);
  }
  noise(g, S, S, 30);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function floorTexture() {
  const S = 512;
  const c = makeCanvas(S, S);
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grad.addColorStop(0, '#3a2b20');
  grad.addColorStop(0.3, '#1d1610');
  grad.addColorStop(1, '#050506');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  noise(g, S, S, 6);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function glowTexture() {
  const S = 256;
  const c = makeCanvas(S, S);
  const g = c.getContext('2d');
  g.strokeStyle = '#fff';
  g.shadowColor = '#fff';
  for (const [w, blur, a] of [
    [14, 30, 0.45],
    [5, 10, 0.8],
  ]) {
    g.globalAlpha = a;
    g.lineWidth = w;
    g.shadowBlur = blur;
    roundRect(g, 22, 22, S - 44, S - 44, 26);
    g.stroke();
  }
  return new THREE.CanvasTexture(c);
}

function roundSquare(half, r, hole) {
  const s = new THREE.Shape();
  const path = hole ? new THREE.Path() : s;
  const h = half;
  path.moveTo(-h + r, -h);
  path.lineTo(h - r, -h);
  path.quadraticCurveTo(h, -h, h, -h + r);
  path.lineTo(h, h - r);
  path.quadraticCurveTo(h, h, h - r, h);
  path.lineTo(-h + r, h);
  path.quadraticCurveTo(-h, h, -h, h - r);
  path.lineTo(-h, -h + r);
  path.quadraticCurveTo(-h, -h, -h + r, -h);
  return path;
}

function ring(outer, outerR, inner, innerR) {
  const s = roundSquare(outer, outerR);
  s.holes.push(roundSquare(inner, innerR, true));
  return s;
}

/**
 * The board, its wooden frame and plinth live in `group` (board-local: cell (c, r) centre at
 * (c + 0.5 - 7.5, 0, r + 0.5 - 7.5)); the floor is separate so it never turns with the board.
 */
export function createBoard(renderer) {
  const group = new THREE.Group();
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const flat = (geo) => geo.rotateX(-Math.PI / 2);

  const map = new THREE.CanvasTexture(drawBoard());
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = maxAniso;
  const linen = linenTexture();
  linen.repeat.set(10, 10);
  const surfaceMat = new THREE.MeshPhysicalMaterial({
    map,
    roughness: 0.62,
    bumpMap: linen,
    bumpScale: 0.35,
    clearcoat: 0.3,
    clearcoatRoughness: 0.4,
  });
  const railMat = new THREE.MeshPhysicalMaterial({
    color: 0x1d130c,
    roughness: 0.5,
    clearcoat: 0.55,
    clearcoatRoughness: 0.3,
    sheen: 0.4,
    sheenColor: new THREE.Color(0x6a4630),
  });
  const brassMat = new THREE.MeshPhysicalMaterial({ color: 0xb8904e, metalness: 0.85, roughness: 0.32, clearcoat: 0.4 });
  const apronMat = new THREE.MeshStandardMaterial({ color: 0x120c08, roughness: 0.6 });
  const floorMat = new THREE.MeshStandardMaterial({ map: floorTexture(), roughness: 0.95 });
  const glowMat = new THREE.MeshBasicMaterial({
    map: glowTexture(),
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const surface = new THREE.Mesh(flat(new THREE.PlaneGeometry(GRID, GRID)), surfaceMat);
  surface.receiveShadow = true;

  const O = HALF + FRAME;
  const bevel = 0.12;
  const frameGeo = flat(
    new THREE.ExtrudeGeometry(ring(O - bevel, 0.75, HALF - 0.02 + bevel, 0.04), {
      depth: 0.14,
      bevelEnabled: true,
      bevelThickness: 0.08,
      bevelSize: bevel,
      bevelSegments: 6,
      curveSegments: 16,
    })
  );
  const frame = new THREE.Mesh(frameGeo, railMat);
  frame.position.y = -0.02;
  frame.castShadow = true;
  frame.receiveShadow = true;

  const inlayGeo = flat(
    new THREE.ExtrudeGeometry(ring(HALF + FRAME * 0.5, 0.36, HALF + FRAME * 0.46, 0.32), { depth: 0.01, bevelEnabled: false, curveSegments: 12 })
  );
  const inlay = new THREE.Mesh(inlayGeo, brassMat);
  inlay.position.y = LIP - 0.006;

  const plinthGeo = flat(new THREE.ExtrudeGeometry(roundSquare(O - 0.08, 0.7), { depth: -PLINTH_Y - 0.1, bevelEnabled: false, curveSegments: 16 }));
  const plinth = new THREE.Mesh(plinthGeo, apronMat);
  plinth.position.y = PLINTH_Y;
  plinth.castShadow = true;
  plinth.receiveShadow = true;

  const glow = new THREE.Mesh(flat(new THREE.PlaneGeometry(6.5, 6.5)), glowMat);
  glow.position.y = 0.012;
  glow.visible = false;

  group.add(surface, frame, inlay, plinth, glow);

  const floor = new THREE.Mesh(flat(new THREE.PlaneGeometry(140, 140)), floorMat);
  floor.position.y = PLINTH_Y;
  floor.receiveShadow = true;

  const glowColor = new THREE.Color();
  /** Lights up `seat`'s yard at strength k (0..1); seat null hides it. */
  function setGlow(seat, k) {
    glow.visible = seat != null && k > 0.001;
    if (seat == null) return;
    const [ox, oy] = YARD_ORIGIN[seat];
    glow.position.x = ox + 3 - HALF;
    glow.position.z = oy + 3 - HALF;
    glowMat.color.copy(glowColor.set(JEWELS[seat].light));
    glowMat.opacity = k;
  }

  function dispose() {
    for (const m of [surface, frame, inlay, plinth, glow, floor]) m.geometry.dispose();
    for (const mat of [surfaceMat, railMat, brassMat, apronMat, floorMat, glowMat]) {
      if (mat.map) mat.map.dispose();
      mat.dispose();
    }
    linen.dispose();
  }

  return { group, floor, setGlow, dispose, outer: O };
}
