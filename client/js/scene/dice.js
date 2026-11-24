import * as THREE from 'three';
import { ease } from './tween.js';

export const DIE = 0.72;
const RADIUS = 0.11;
const CELL = 256;
// BoxGeometry face order: +x, -x, +y, -y, +z, -z. Opposite faces sum to 7.
const FACE_VALUES = [3, 4, 1, 6, 2, 5];
const FACE_NORMALS = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];
const PIPS = {
  1: [[0.5, 0.5]],
  2: [
    [0.27, 0.27],
    [0.73, 0.73],
  ],
  3: [
    [0.27, 0.27],
    [0.5, 0.5],
    [0.73, 0.73],
  ],
  4: [
    [0.27, 0.27],
    [0.73, 0.27],
    [0.27, 0.73],
    [0.73, 0.73],
  ],
  5: [
    [0.27, 0.27],
    [0.73, 0.27],
    [0.5, 0.5],
    [0.27, 0.73],
    [0.73, 0.73],
  ],
  6: [
    [0.27, 0.25],
    [0.73, 0.25],
    [0.27, 0.5],
    [0.73, 0.5],
    [0.27, 0.75],
    [0.73, 0.75],
  ],
};
const UP = new THREE.Vector3(0, 1, 0);

function atlases() {
  const color = document.createElement('canvas');
  const bump = document.createElement('canvas');
  for (const c of [color, bump]) {
    c.width = CELL * 3;
    c.height = CELL * 2;
  }
  const g = color.getContext('2d');
  const b = bump.getContext('2d');
  b.fillStyle = '#fff';
  b.fillRect(0, 0, bump.width, bump.height);
  FACE_VALUES.forEach((value, f) => {
    const x0 = (f % 3) * CELL;
    const y0 = Math.floor(f / 3) * CELL;
    const face = g.createRadialGradient(x0 + CELL / 2, y0 + CELL / 2, CELL * 0.2, x0 + CELL / 2, y0 + CELL / 2, CELL * 0.75);
    face.addColorStop(0, '#fbf7ee');
    face.addColorStop(1, '#e2d8c3');
    g.fillStyle = face;
    g.fillRect(x0, y0, CELL, CELL);
    const r = CELL * (value === 1 ? 0.12 : 0.085);
    for (const [px, py] of PIPS[value]) {
      const cx = x0 + px * CELL;
      const cy = y0 + py * CELL;
      const pit = g.createRadialGradient(cx, cy - r * 0.35, r * 0.1, cx, cy, r);
      const red = value === 1;
      pit.addColorStop(0, red ? '#5e0c14' : '#08080a');
      pit.addColorStop(0.8, red ? '#a8172a' : '#26262b');
      pit.addColorStop(1, red ? '#d2485a' : '#6a6660');
      g.fillStyle = pit;
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.fill();
      const hole = b.createRadialGradient(cx, cy, 0, cx, cy, r * 1.1);
      hole.addColorStop(0, '#000');
      hole.addColorStop(0.75, '#222');
      hole.addColorStop(1, '#fff');
      b.fillStyle = hole;
      b.beginPath();
      b.arc(cx, cy, r * 1.1, 0, Math.PI * 2);
      b.fill();
    }
  });
  return { color, bump };
}

/** Rounded cube; its +x..-z faces map to the 3x2 atlas cells in BoxGeometry face order. */
function dieGeometry(size, radius) {
  const SEG = 12;
  const INNER = 2;
  const geo = new THREE.BoxGeometry(2, 2, 2, SEG, SEG, SEG);
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  const uv = geo.attributes.uv;
  const h = size / 2 - radius;
  const band = SEG / 2 - INNER;
  // Grid lines spread evenly in angle over the rounded edge instead of evenly in length.
  const remap = (a) => {
    const g = Math.round(Math.abs(a) * (SEG / 2));
    const d = g <= INNER ? (h * g) / INNER : h + radius * Math.tan((((g - INNER) / band) * Math.PI) / 4);
    return Math.sign(a) * d;
  };
  const v = new THREE.Vector3();
  const c = new THREE.Vector3();
  const n = new THREE.Vector3();
  const seen = new Set();
  for (const grp of geo.groups) {
    const f = grp.materialIndex;
    const axis = Math.floor(f / 2);
    const ua = (axis + 1) % 3;
    const va = (axis + 2) % 3;
    const col = f % 3;
    const row = Math.floor(f / 3);
    for (let i = grp.start; i < grp.start + grp.count; i++) {
      const vi = geo.index.getX(i);
      if (seen.has(vi)) continue;
      seen.add(vi);
      v.fromBufferAttribute(pos, vi);
      v.set(remap(v.x), remap(v.y), remap(v.z));
      c.set(THREE.MathUtils.clamp(v.x, -h, h), THREE.MathUtils.clamp(v.y, -h, h), THREE.MathUtils.clamp(v.z, -h, h));
      n.subVectors(v, c).normalize();
      const p = c.clone().addScaledVector(n, radius);
      const fu = (p.getComponent(ua) / size + 0.5) * 0.98 + 0.01;
      const fv = (p.getComponent(va) / size + 0.5) * 0.98 + 0.01;
      uv.setXY(vi, (col + fu) / 3, 1 - (row + 1 - fv) / 2);
      pos.setXYZ(vi, p.x, p.y, p.z);
      nor.setXYZ(vi, n.x, n.y, n.z);
    }
  }
  geo.clearGroups();
  return geo;
}

export function createDie(renderer) {
  const { color, bump } = atlases();
  const map = new THREE.CanvasTexture(color);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  const bumpMap = new THREE.CanvasTexture(bump);
  const mat = new THREE.MeshPhysicalMaterial({
    map,
    bumpMap,
    bumpScale: 2.5,
    roughness: 0.35,
    clearcoat: 0.7,
    clearcoatRoughness: 0.18,
  });
  const geo = dieGeometry(DIE, RADIUS);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const root = new THREE.Group();
  root.add(mesh);

  const qFinal = new THREE.Quaternion();
  const qYaw = new THREE.Quaternion();
  const qSpin = new THREE.Quaternion();
  const axis = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const m4 = new THREE.Matrix4();
  const inner = DIE / 2 - RADIUS;

  /** Height of the die's centre above the surface when resting on its lowest point in its current orientation. */
  function floorY() {
    const e = m4.makeRotationFromQuaternion(mesh.quaternion).elements;
    return inner * (Math.abs(e[1]) + Math.abs(e[5]) + Math.abs(e[9])) + RADIUS;
  }

  function orient(value, yaw, out) {
    const f = FACE_VALUES.indexOf(value);
    normal.fromArray(FACE_NORMALS[f]);
    out.setFromUnitVectors(normal, UP);
    qYaw.setFromAxisAngle(UP, yaw);
    return out.premultiply(qYaw);
  }

  /** Snap to rest at board-local (x, z) with `value` up. */
  function place(x, z, value, yaw = 0) {
    orient(value, yaw, mesh.quaternion);
    mesh.position.set(x, floorY(), z);
    root.visible = true;
  }

  /**
   * Thrown from (x0, z0) high up to rest at (x1, z1): falls, bounces three times and tumbles about a random axis
   * that unwinds exactly into the orientation showing `value`.
   */
  function roll(tw, x0, z0, x1, z1, value, ms, yaw = 0) {
    root.visible = true;
    orient(value, yaw, qFinal);
    axis.set(Math.random() - 0.5, Math.random() * 0.4, Math.random() - 0.5).normalize();
    const turns = (2.2 + Math.random() * 0.8) * Math.PI * 2;
    const H0 = 2.6;
    const hops = [
      [0.36, 0.6, 0.55],
      [0.6, 0.77, 0.22],
      [0.77, 0.88, 0.07],
    ];
    return tw.run(
      ms,
      (k) => {
        const kh = Math.min(1, k / 0.9);
        const e = 1 - (1 - kh) ** 2.2;
        const spin = turns * (1 - ease.outCubic(Math.min(1, k / 0.86)));
        qSpin.setFromAxisAngle(axis, spin);
        mesh.quaternion.multiplyQuaternions(qSpin, qFinal);
        let y = 0;
        if (k < hops[0][0]) {
          const t = k / hops[0][0];
          y = H0 * (1 - t * t);
        } else {
          for (const [a, b, hgt] of hops) {
            if (k >= a && k < b) {
              const t = (k - a) / (b - a);
              y = 4 * hgt * t * (1 - t);
            }
          }
        }
        mesh.position.set(x0 + (x1 - x0) * e, floorY() + y, z0 + (z1 - z0) * e);
      },
      ease.linear
    );
  }

  function dispose() {
    root.removeFromParent();
    geo.dispose();
    map.dispose();
    bumpMap.dispose();
    mat.dispose();
  }

  return { root, mesh, place, roll, dispose };
}
