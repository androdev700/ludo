import * as THREE from 'three';
import { JEWELS } from './board.js';

export const PAWN_R = 0.36;
export const PAWN_H = 0.88;
const HIT_R = 0.5;

function profile() {
  const pts = [
    [0, 0],
    [0.33, 0],
    [0.355, 0.012],
    [0.365, 0.04],
    [0.355, 0.075],
    [0.32, 0.105],
    [0.27, 0.13],
    [0.215, 0.165],
    [0.172, 0.22],
    [0.146, 0.29],
    [0.132, 0.37],
    [0.13, 0.44],
    [0.17, 0.46],
    [0.212, 0.485],
    [0.218, 0.505],
    [0.2, 0.528],
    [0.13, 0.545],
    [0.1, 0.565],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const cy = 0.7;
  const R = 0.172;
  const a0 = Math.asin((0.565 - cy) / R);
  for (let i = 1; i <= 12; i++) {
    const a = a0 + ((Math.PI / 2 - a0) * i) / 12;
    pts.push(new THREE.Vector2(i === 12 ? 0 : R * Math.cos(a), cy + R * Math.sin(a)));
  }
  return pts;
}

function ringTexture() {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.08)');
  grad.addColorStop(0.72, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.8, 'rgba(255,255,255,0.6)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  return new THREE.CanvasTexture(c);
}

/**
 * Pawn = root Group (board-local position + cluster scale) > body Mesh (hop, squash, spin, bob) and an invisible,
 * generous hit cylinder for picking.
 */
export class Pawn {
  constructor(kit, seat, token) {
    this.seat = seat;
    this.token = token;
    this.root = new THREE.Group();
    this.mat = kit.mats[seat].clone();
    this.body = new THREE.Mesh(kit.geo, this.mat);
    this.body.castShadow = true;
    this.body.receiveShadow = true;
    this.hit = new THREE.Mesh(kit.hitGeo, kit.hitMat);
    this.hit.position.y = PAWN_H / 2;
    this.hit.userData.pawn = this;
    this.root.add(this.body, this.hit);
    this.glow = 0;
    // Arrangement target and tween start, written by the stage.
    this.tx = this.tz = this.fx = this.fy = this.fz = 0;
    this.ts = this.fs = this.fsy = 1;
  }

  setScale(s) {
    this.root.scale.setScalar(s);
    this.hit.scale.setScalar(1 / s);
  }

  resetBody() {
    this.body.position.set(0, 0, 0);
    this.body.rotation.set(0, 0, 0);
    this.body.scale.set(1, 1, 1);
  }

  setGlow(k) {
    this.glow = k;
    this.mat.emissiveIntensity = k;
  }

  dispose() {
    this.root.removeFromParent();
    this.mat.dispose();
  }
}

export function createPawnKit() {
  const geo = new THREE.LatheGeometry(profile(), 40);
  const hitGeo = new THREE.CylinderGeometry(HIT_R, HIT_R, PAWN_H + 0.2, 12);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });
  const mats = JEWELS.map(
    (J) =>
      new THREE.MeshPhysicalMaterial({
        color: J.base,
        roughness: 0.32,
        clearcoat: 1,
        clearcoatRoughness: 0.08,
        sheen: 0.3,
        sheenColor: new THREE.Color(J.light),
        emissive: J.light,
        emissiveIntensity: 0,
      })
  );
  const ringMat = new THREE.MeshBasicMaterial({
    map: ringTexture(),
    color: 0xffe2a0,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const ringGeo = new THREE.PlaneGeometry(1.25, 1.25).rotateX(-Math.PI / 2);
  const makeRing = () => {
    const m = new THREE.Mesh(ringGeo, ringMat);
    m.position.y = 0.015;
    m.visible = false;
    m.renderOrder = 1;
    return m;
  };
  const dispose = () => {
    geo.dispose();
    hitGeo.dispose();
    hitMat.dispose();
    ringGeo.dispose();
    ringMat.map.dispose();
    ringMat.dispose();
    for (const m of mats) m.dispose();
  };
  return { geo, hitGeo, hitMat, mats, ringMat, makeRing, dispose };
}
