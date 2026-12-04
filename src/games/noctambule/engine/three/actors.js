/**
 * Everything that moves, as real 3D.
 *
 * No skinned assets: each character is a hierarchy of joints carrying simple
 * solids, animated procedurally from the simulation — gait phase from the
 * distance actually travelled, lean from acceleration, head tracking from
 * what the AI is attending to. The Warden's greatcoat is a deforming surface
 * whose hem is cut into strips; it trails, flares on the drop and settles
 * when the thing goes still.
 */

import * as THREE from 'three';
import { PRED, PRED_FRAME } from '../ai.js';
import { WREN } from '../companion.js';
import { CELL, EYE, ceilAt } from './space.js';
import { litByBake } from './materials.js';

const TAU = Math.PI * 2;
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
const angLerp = (a, b, k, dt) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * (1 - Math.exp(-k * dt));

/* ------------------------------------------------------------------ */
/* rig                                                                 */
/* ------------------------------------------------------------------ */

/** A tapered segment hanging down from its joint, with a child joint at its end. */
function segment(parent, len, r0, r1, mat, opts = {}) {
  const joint = new THREE.Group();
  parent.add(joint);
  const g = new THREE.CylinderGeometry(r1, r0, len, opts.radial || 12, 1);
  g.translate(0, -len / 2, 0);
  const m = new THREE.Mesh(g, mat);
  m.castShadow = true;
  joint.add(m);
  // rounded caps
  const cap = new THREE.Mesh(new THREE.SphereGeometry(r0 * 1.02, 12, 8), mat);
  cap.castShadow = true;
  joint.add(cap);
  const end = new THREE.Group();
  end.position.y = -len;
  joint.add(end);
  return { joint, end, mesh: m };
}

/** Upward-pointing segment (spine, neck). */
function riser(parent, len, r0, r1, mat, sx = 1, sz = 1) {
  const joint = new THREE.Group();
  parent.add(joint);
  const g = new THREE.CylinderGeometry(r1, r0, len, 14, 1);
  g.scale(sx, 1, sz);
  g.translate(0, len / 2, 0);
  const m = new THREE.Mesh(g, mat);
  m.castShadow = true;
  joint.add(m);
  const end = new THREE.Group();
  end.position.y = len;
  joint.add(end);
  return { joint, end, mesh: m };
}

function buildHumanoid(spec, mats) {
  const root = new THREE.Group();
  const hips = new THREE.Group();
  hips.position.y = spec.hipH;
  root.add(hips);
  const pelvis = new THREE.Mesh(new THREE.SphereGeometry(spec.hipW * 0.62, 14, 10), mats.legs);
  pelvis.scale.set(1, 0.6, 0.75);
  pelvis.castShadow = true;
  hips.add(pelvis);

  const spine = riser(hips, spec.spine, spec.waist, spec.chestR, mats.torso, 1.25, 0.8);
  const chest = riser(spine.end, spec.chest, spec.chestR, spec.chestR * 0.92, mats.torso, 1.3, 0.85);
  const neck = riser(chest.end, spec.neck, spec.neckR, spec.neckR * 0.9, mats.skin);
  const head = new THREE.Group();
  neck.end.add(head);

  const legs = [-1, 1].map((side) => {
    const thigh = segment(hips, spec.thigh, spec.thighR, spec.thighR * 0.72, mats.legs);
    thigh.joint.position.set(side * spec.hipW * 0.5, 0, 0);
    const shin = segment(thigh.end, spec.shin, spec.thighR * 0.7, spec.thighR * 0.45, mats.legs);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(spec.thighR * 1.6, spec.thighR * 0.9, spec.foot), mats.feet);
    foot.position.set(0, -spec.thighR * 0.3, spec.foot * 0.32);
    foot.castShadow = true;
    shin.end.add(foot);
    return { thigh, shin, foot, side };
  });

  const arms = [-1, 1].map((side) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * spec.shoulderW * 0.5, -spec.neckR * 0.6, 0);
    chest.end.add(shoulder);
    const upper = segment(shoulder, spec.upperArm, spec.armR, spec.armR * 0.8, mats.arms);
    const fore = segment(upper.end, spec.foreArm, spec.armR * 0.8, spec.armR * 0.55, mats.arms);
    const hand = new THREE.Group();
    fore.end.add(hand);
    const palm = new THREE.Mesh(new THREE.BoxGeometry(spec.armR * 1.3, spec.hand * 0.45, spec.armR * 0.6), mats.hands);
    palm.position.y = -spec.hand * 0.2;
    palm.castShadow = true;
    hand.add(palm);
    for (let f = 0; f < spec.fingers; f++) {
      const fx = (f / Math.max(1, spec.fingers - 1) - 0.5) * spec.armR * 1.1;
      const finger = segment(hand, spec.hand * 0.6, spec.armR * 0.16, spec.armR * 0.09, mats.hands, { radial: 6 });
      finger.joint.position.set(fx, -spec.hand * 0.4, 0);
      finger.joint.rotation.x = -0.15;
    }
    return { shoulder, upper, fore, hand, side };
  });

  return { root, hips, spine, chest, neck, head, legs, arms, spec };
}

/** Walk cycle + pose blending shared by both figures. */
function poseGait(rig, phase, stride, crouch, opts = {}) {
  const s = Math.sin(phase);
  const c = Math.cos(phase);
  const amp = 0.55 * stride;
  for (const L of rig.legs) {
    const ph = L.side < 0 ? 0 : Math.PI;
    const sl = Math.sin(phase + ph);
    const cl = Math.cos(phase + ph);
    L.thigh.joint.rotation.x = -sl * amp - crouch * 1.15;
    L.shin.joint.rotation.x = Math.max(0, cl) * 1.1 * stride + crouch * 2.1;
    L.foot.rotation.x = -crouch * 0.9 + Math.max(0, -cl) * 0.3 * stride;
  }
  const armSwing = opts.armSwing ?? 0.45;
  for (const A of rig.arms) {
    const ph = A.side < 0 ? Math.PI : 0;
    A.upper.joint.rotation.x = -Math.sin(phase + ph) * armSwing * stride + (opts.armFwd || 0);
    A.upper.joint.rotation.z = A.side * (0.08 + (opts.armOut || 0));
    A.fore.joint.rotation.x = -(0.15 + Math.max(0, Math.sin(phase + ph)) * 0.35 * stride) - (opts.elbow || 0);
  }
  rig.hips.position.y = rig.spec.hipH * (1 - crouch * 0.42) - Math.abs(c) * 0.035 * stride + Math.abs(s) * 0.0;
  rig.hips.rotation.y = s * 0.08 * stride;
}

/* ------------------------------------------------------------------ */
/* the Warden                                                          */
/* ------------------------------------------------------------------ */

const WARDEN = {
  hipH: 1.5,
  hipW: 0.3,
  thigh: 0.74,
  shin: 0.72,
  thighR: 0.065,
  foot: 0.3,
  spine: 0.34,
  chest: 0.36,
  waist: 0.12,
  chestR: 0.15,
  neck: 0.2,
  neckR: 0.045,
  shoulderW: 0.5,
  upperArm: 0.78,
  foreArm: 0.8,
  armR: 0.062,
  hand: 0.3,
  fingers: 4,
};

/** Coat surface: rings from shoulder to hem; the lower 45% splits into strips. */
function buildCoat(mat) {
  const N = 40; // around
  const R = 26; // down
  const top = 2.2;
  const hem = 0.32;
  const split = 0.55; // fraction down where the strips begin
  const openHalf = 0.42; // radians either side of +z left open
  const strips = 18;
  const pos = [];
  const uv = [];
  const rest = [];
  const free = [];
  const idx = [];
  const rnd = (i) => (Math.sin(i * 91.7 + 3.1) * 43758.5) % 1;
  const stripLen = [];
  for (let s = 0; s < strips; s++) stripLen.push(0.55 + Math.abs(rnd(s)) * 0.45);

  const ringR = (t) => {
    // t 0 at shoulders → 1 at hem
    const neck = 0.12;
    const shoulder = 0.29;
    const waist = 0.21;
    const hemR = 0.52;
    if (t < 0.06) return THREE.MathUtils.lerp(neck, shoulder, Math.sin((t / 0.06) * Math.PI / 2));
    if (t < 0.32) return THREE.MathUtils.lerp(shoulder, waist, (t - 0.06) / 0.26);
    return THREE.MathUtils.lerp(waist, hemR, ((t - 0.32) / 0.68) ** 1.3);
  };

  for (let j = 0; j <= R; j++) {
    const t = j / R;
    const y = THREE.MathUtils.lerp(top, hem, t);
    const r = ringR(t);
    for (let i = 0; i <= N; i++) {
      const a = openHalf + (i / N) * (TAU - 2 * openHalf);
      // ellipse: deeper front-to-back at the chest, rounder at the hem
      const zr = r * THREE.MathUtils.lerp(0.72, 1, t);
      const x = Math.sin(a) * r;
      const z = Math.cos(a) * zr - (t < 0.2 ? 0.02 : 0);
      pos.push(x, y, z);
      rest.push(x, y, z);
      uv.push(i / N, t);
      free.push(Math.max(0, (t - 0.25) / 0.75) ** 1.6);
    }
  }
  for (let j = 0; j < R; j++) {
    const t = (j + 0.5) / R;
    for (let i = 0; i < N; i++) {
      if (t > split) {
        const sIdx = Math.floor((i / N) * strips);
        const within = ((i / N) * strips) % 1;
        // a gap between strips
        if (within > 0.82) continue;
        const depth = (t - split) / (1 - split);
        if (depth > stripLen[sIdx]) continue;
      }
      const a = j * (N + 1) + i;
      const b = a + 1;
      const c = a + (N + 1);
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, mat);
  mesh.castShadow = true;
  mesh.frustumCulled = false;
  return { mesh, rest: new Float32Array(rest), free: new Float32Array(free), N, R };
}

class Warden {
  constructor(scene, U) {
    const lit = (o, phys) => litByBake(phys ? new THREE.MeshPhysicalMaterial(o) : new THREE.MeshStandardMaterial(o), U);
    this.mats = {
      coat: lit({ color: 0x15161b, roughness: 0.9, sheen: 1, sheenColor: new THREE.Color(0x3a3c48), sheenRoughness: 0.6, side: THREE.DoubleSide }, true),
      torso: lit({ color: 0x0c0c0f, roughness: 0.7, metalness: 0.1 }),
      legs: lit({ color: 0x0b0b0d, roughness: 0.65 }),
      arms: null,
      hands: lit({ color: 0x5e5a57, roughness: 0.48 }),
      feet: lit({ color: 0x070708, roughness: 0.5, metalness: 0.2 }),
      skin: lit({ color: 0x2a2826, roughness: 0.6 }),
      mask: lit({ color: 0x9c968c, roughness: 0.3, clearcoat: 0.6, clearcoatRoughness: 0.2 }, true),
      slit: new THREE.MeshStandardMaterial({ color: 0x000000, roughness: 0.3 }),
      lens: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: new THREE.Color(0.75, 0.62, 1.0), emissiveIntensity: 22 }),
    };
    this.mats.arms = this.mats.coat; // sleeves
    const rig = buildHumanoid(WARDEN, this.mats);
    this.rig = rig;
    this.root = rig.root;

    // head: deep hood, a porcelain mask recessed inside it, the slit of
    // three lenses down the middle of the mask
    const hood = new THREE.Mesh(new THREE.SphereGeometry(0.22, 28, 18, Math.PI * 0.3, Math.PI * 1.4, 0, Math.PI * 0.8), this.mats.coat);
    // SphereGeometry's phi=0 points down -x; turn the gap to face +z.
    hood.rotation.y = Math.PI / 2;
    hood.scale.set(1.0, 1.3, 1.2);
    hood.position.set(0, 0.13, 0.0);
    hood.castShadow = true;
    rig.head.add(hood);
    // a peak over the brow so the mask sits in shadow
    const peak = new THREE.Mesh(new THREE.SphereGeometry(0.2, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.35), this.mats.coat);
    peak.scale.set(0.95, 0.9, 1.15);
    peak.position.set(0, 0.2, 0.06);
    peak.rotation.x = 0.35;
    rig.head.add(peak);
    const mask = new THREE.Mesh(new THREE.SphereGeometry(0.1, 28, 20), this.mats.mask);
    mask.scale.set(0.92, 1.42, 0.78);
    mask.position.set(0, 0.11, 0.05);
    mask.castShadow = true;
    rig.head.add(mask);
    const slit = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.2, 0.03), this.mats.slit);
    slit.position.set(0, 0.12, 0.118);
    rig.head.add(slit);
    this.lenses = [];
    for (let k = 0; k < 3; k++) {
      const l = new THREE.Mesh(new THREE.SphereGeometry(0.011, 10, 8), this.mats.lens);
      l.position.set(0, 0.18 - k * 0.055, 0.134);
      rig.head.add(l);
      this.lenses.push(l);
    }

    // greatcoat, hung from the root so it can trail independently
    this.coat = buildCoat(this.mats.coat);
    rig.root.add(this.coat.mesh);
    // collar
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.27, 0.32, 24, 1, true, Math.PI * 0.3, Math.PI * 1.4), this.mats.coat);
    collar.position.set(0, 2.32, -0.02);
    collar.castShadow = true;
    rig.root.add(collar);

    // Lights never change visibility (that would recompile every lit
    // material, right on the jump scare); they live in the scene and follow
    // an anchor on the head, and only their intensity changes.
    this.light = new THREE.PointLight(0xad94ff, 0, 7, 2);
    this.lightAnchor = new THREE.Object3D();
    this.lightAnchor.position.set(0, 0.1, 1.1);
    rig.head.add(this.lightAnchor);
    scene.add(this.light);

    this.blob = contactShadow(0.7);
    scene.add(this.blob);
    scene.add(this.root);

    this.phase = 0;
    this.prev = null;
    this.vel = new THREE.Vector2();
    this.yaw = 0;
    this.lean = 0;
    this.crouch = 0;
    this.twitch = 0;
    this.twitchT = 2;
    this.headYaw = 0;
    this.headRoll = 0;
    this.armsUp = 0;
    this.reach = 0;
  }

  update(pr, player, heights, dt, t) {
    const hidden = pr.state === PRED.PERCH || (pr.state === PRED.DESCEND && pr.dropPhase === 'warn');
    this.root.visible = !hidden;
    this.blob.visible = !hidden;
    this.light.intensity = 0;
    this.lightOn = false;
    if (hidden) {
      this.prev = null;
      return;
    }
    const x = pr.x * CELL;
    const z = pr.y * CELL;
    const ceil = ceilAt(heights, pr.x, pr.y);
    const y = (pr.z || 0) * Math.max(0, ceil - 2.4);
    if (this.prev) {
      const vx = (x - this.prev.x) / Math.max(dt, 1e-3);
      const vz = (z - this.prev.z) / Math.max(dt, 1e-3);
      const k = Math.min(1, 7 / Math.max(1e-3, Math.hypot(vx, vz)));
      this.vel.set(damp(this.vel.x, vx * k, 10, dt), damp(this.vel.y, vz * k, 10, dt));
    }
    this.prev = { x, z };
    const speed = this.vel.length();
    this.root.position.set(x, y, z);
    this.yaw = angLerp(this.yaw, Math.PI / 2 - pr.angle, 9, dt);
    this.root.rotation.y = this.yaw;

    // gait: one stride ≈ 1.9 m for those legs
    this.phase += (speed * dt * Math.PI) / 1.9;
    const stride = Math.min(1.25, speed / 3.2);
    const hunting = pr.state === PRED.HUNT;
    const landing = pr.frame === PRED_FRAME.LAND;
    const falling = pr.frame === PRED_FRAME.FALL;
    const lunging = pr.frame === PRED_FRAME.LUNGE || pr.state === PRED.TAKEDOWN;
    this.crouch = damp(this.crouch, landing ? 0.85 : pr.state === PRED.STALK ? 0.18 : 0, landing ? 30 : 5, dt);
    this.lean = damp(this.lean, (hunting ? 0.42 : 0.2) + stride * 0.18 + this.crouch * 0.5, 6, dt);
    this.armsUp = damp(this.armsUp, falling ? 1 : 0, 12, dt);
    this.reach = damp(this.reach, lunging ? 1 : 0, 10, dt);

    poseGait(this.rig, this.phase, stride, this.crouch, {
      armSwing: 0.25,
      armFwd: -this.armsUp * 2.6 - this.reach * 1.35 + this.crouch * 0.4,
      armOut: this.armsUp * 0.35 + this.crouch * 0.25,
      elbow: this.reach * 0.2,
    });
    this.rig.spine.joint.rotation.x = this.lean * 0.6;
    this.rig.chest.joint.rotation.x = this.lean * 0.5;
    // One hand to the floor on landing.
    if (this.crouch > 0.3) {
      const A = this.rig.arms[1];
      A.upper.joint.rotation.x = damp(A.upper.joint.rotation.x, -0.2, 12, dt);
      A.fore.joint.rotation.x = -0.1;
    }

    // Head: tracks you when it has you, and twitches.
    const dx = player.x * CELL - x;
    const dz = player.y * CELL - z;
    const toPlayer = Math.atan2(dx, dz) - this.yaw;
    const wrapped = Math.atan2(Math.sin(toPlayer), Math.cos(toPlayer));
    const attending = pr.state === PRED.HUNT || pr.state === PRED.STALK || pr.state === PRED.INVESTIGATE || pr.state === PRED.DESCEND;
    this.headYaw = angLerp(this.headYaw, attending ? THREE.MathUtils.clamp(wrapped, -1.2, 1.2) : Math.sin(t * 0.4) * 0.3, 7, dt);
    this.twitchT -= dt;
    if (this.twitchT <= 0) {
      this.twitch = (Math.random() - 0.5) * 1.1;
      this.twitchT = 1.2 + Math.random() * 3.5;
    }
    this.twitch = damp(this.twitch, 0, 3, dt);
    this.headRoll = damp(this.headRoll, this.twitch + (pr.state === PRED.STALK ? 0.35 : 0), 25, dt);
    this.rig.neck.joint.rotation.x = -this.lean * 0.55 + 0.15;
    this.rig.head.rotation.set(-0.1 + this.crouch * -0.4, this.headYaw, this.headRoll);

    // coat: trails against velocity (in local space), flares when falling
    this.deformCoat(dt, t, speed, falling);

    // the lens: flares on impact
    const flare = pr.state === PRED.DESCEND && pr.dropPhase === 'recover' ? 3 : 1;
    this.light.intensity = 1.8 * flare;
    this.lightOn = true;
    this.mats.lens.emissiveIntensity = 18 * flare + Math.sin(t * 30) * 1.5;

    this.blob.position.set(x, 0.01, z);
    const lift = Math.min(1, y / 3);
    this.blob.scale.setScalar(1 + lift * 1.5);
    this.blob.material.opacity = 0.75 * (1 - lift * 0.8);
  }

  deformCoat(dt, t, speed, falling) {
    const c = this.coat;
    const pos = c.mesh.geometry.attributes.position;
    // velocity in coat-local space
    const cy = Math.cos(-this.yaw);
    const sy = Math.sin(-this.yaw);
    const lvx = this.vel.x * cy - this.vel.y * sy;
    const lvz = this.vel.x * sy + this.vel.y * cy;
    this.coatVx = damp(this.coatVx || 0, lvx, 4, dt);
    this.coatVz = damp(this.coatVz || 0, lvz, 4, dt);
    const lift = falling ? 1 : 0;
    this.coatLift = damp(this.coatLift || 0, lift, falling ? 10 : 3, dt);
    const lean = this.lean;
    const crouch = this.crouch;
    for (let i = 0; i < pos.count; i++) {
      const rx = c.rest[i * 3];
      let ry = c.rest[i * 3 + 1];
      const rz = c.rest[i * 3 + 2];
      const f = c.free[i];
      const col = i % (c.N + 1);
      const flutter = Math.sin(t * 5.3 + col * 0.9 + ry * 3) * 0.04 + Math.sin(t * 8.1 + col * 1.7) * 0.02;
      // lean: the top follows the hunched chest
      const above = Math.max(0, ry - 1.5);
      let x = rx;
      let z = rz + Math.sin(lean * 0.8) * above * 0.9;
      ry -= (1 - Math.cos(lean * 0.8)) * above * 0.6;
      // crouching drops the whole coat and pools it
      ry -= crouch * 0.55 * (ry / 2.2);
      x -= this.coatVx * 0.09 * f;
      z -= this.coatVz * 0.09 * f;
      x += flutter * f * (0.6 + speed * 0.3) * Math.sign(rx || 1);
      z += flutter * f * (0.6 + speed * 0.3);
      // the drop: hem flies up and out
      const up = this.coatLift * f;
      x += rx * up * 1.2;
      z += rz * up * 1.2;
      ry += up * 0.9;
      pos.setXYZ(i, x, Math.max(0.02, ry), z);
    }
    pos.needsUpdate = true;
    c.mesh.geometry.computeVertexNormals();
  }
}

/* ------------------------------------------------------------------ */
/* Wren                                                                */
/* ------------------------------------------------------------------ */

const WREN_SPEC = {
  hipH: 0.93,
  hipW: 0.24,
  thigh: 0.45,
  shin: 0.44,
  thighR: 0.07,
  foot: 0.26,
  spine: 0.26,
  chest: 0.3,
  waist: 0.12,
  chestR: 0.14,
  neck: 0.08,
  neckR: 0.05,
  shoulderW: 0.4,
  upperArm: 0.3,
  foreArm: 0.27,
  armR: 0.05,
  hand: 0.15,
  fingers: 0,
};

class Partner {
  constructor(scene, U) {
    const lit = (o) => litByBake(new THREE.MeshStandardMaterial(o), U);
    this.mats = {
      torso: lit({ color: 0x343b2e, roughness: 0.85 }),
      legs: lit({ color: 0x1f2226, roughness: 0.8 }),
      arms: lit({ color: 0x343b2e, roughness: 0.85 }),
      hands: lit({ color: 0x141516, roughness: 0.6 }),
      feet: lit({ color: 0x0b0b0b, roughness: 0.5 }),
      skin: lit({ color: 0x1b1c1e, roughness: 0.7 }),
      gear: lit({ color: 0x1c1f22, roughness: 0.55, metalness: 0.4 }),
      visor: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: new THREE.Color(0.25, 1, 0.6), emissiveIntensity: 9 }),
    };
    const rig = buildHumanoid(WREN_SPEC, this.mats);
    this.rig = rig;
    this.root = rig.root;
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.115, 20, 14), this.mats.gear);
    helmet.scale.set(1, 1.1, 1.08);
    helmet.position.y = 0.11;
    helmet.castShadow = true;
    rig.head.add(helmet);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.028, 0.03), this.mats.visor);
    visor.position.set(0, 0.11, 0.105);
    rig.head.add(visor);
    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.42, 0.16), this.mats.gear);
    pack.position.set(0, 0.12, -0.17);
    pack.castShadow = true;
    rig.chest.joint.add(pack);
    const hoodDown = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.05, 8, 16), this.mats.torso);
    hoodDown.rotation.x = Math.PI / 2;
    hoodDown.position.y = 0.28;
    rig.chest.joint.add(hoodDown);
    this.light = new THREE.PointLight(0x55ffa0, 0, 4.5, 2);
    this.lightAnchor = new THREE.Object3D();
    this.lightAnchor.position.set(0, 0.11, 0.6);
    rig.head.add(this.lightAnchor);
    scene.add(this.light);
    this.blob = contactShadow(0.45);
    scene.add(this.blob);
    scene.add(this.root);
    this.phase = 0;
    this.prev = null;
    this.speed = 0;
    this.crouch = 0;
    this.down = 0;
    this.yaw = 0;
  }

  update(w, dt, t) {
    const gone = w.state === WREN.GONE;
    this.root.visible = !gone;
    this.blob.visible = !gone;
    if (gone) {
      this.light.intensity = 0;
      return;
    }
    const x = w.x * CELL;
    const z = w.y * CELL;
    if (this.prev) this.speed = damp(this.speed, Math.min(6, Math.hypot(x - this.prev.x, z - this.prev.z) / Math.max(dt, 1e-3)), 10, dt);
    this.prev = { x, z };
    const downed = w.state === WREN.DOWNED;
    this.down = damp(this.down, downed ? 1 : 0, 4, dt);
    this.crouch = damp(this.crouch, w.state === WREN.HIDE || w.frame === 3 ? 0.75 : 0, 8, dt);
    this.yaw = angLerp(this.yaw, Math.PI / 2 - w.angle, 10, dt);
    this.root.position.set(x, 0, z);
    this.root.rotation.set(-this.down * Math.PI * 0.48, this.yaw, 0, 'YXZ');
    this.root.position.y = this.down * 0.12;
    this.phase += (this.speed * dt * Math.PI) / 1.1;
    const stride = Math.min(1.2, this.speed / 2.4) * (1 - this.down);
    poseGait(this.rig, this.phase, stride, this.crouch * (1 - this.down), { armSwing: 0.6, armFwd: this.crouch * 0.6 });
    this.rig.spine.joint.rotation.x = 0.08 + stride * 0.12 + this.crouch * 0.4;
    this.rig.head.rotation.set(-this.crouch * 0.3, Math.sin(t * 0.7) * 0.25 * (1 - this.down), 0);
    // breathing while down
    this.rig.chest.joint.scale.setScalar(1 + Math.sin(t * 2.2) * 0.02 * this.down);
    const pulse = downed ? 0.35 + 0.65 * Math.max(0, Math.sin(t * 3)) : 1;
    this.mats.visor.emissiveIntensity = 9 * pulse;
    this.light.intensity = (w.state === WREN.HIDE ? 0.25 : downed ? 0.35 : 1.4) * pulse;
    this.blob.position.set(x, 0.01, z);
  }
}

/* ------------------------------------------------------------------ */
/* small things                                                        */
/* ------------------------------------------------------------------ */

/**
 * Sensor cones: additive, brightest at the lens and gone by the far end, so
 * they read as a direction of attention rather than as a solid.
 */
function coneMat(color, strength) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: { uColor: { value: new THREE.Color(color) }, uStrength: { value: strength }, uLen: { value: 1 } },
    vertexShader: /* glsl */ `
      varying float vAlong;
      varying vec3 vN;
      varying vec3 vV;
      uniform float uLen;
      void main() {
        vAlong = clamp(-position.y / uLen, 0.0, 1.0);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalMatrix * normal;
        vV = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uStrength;
      varying float vAlong;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        float facing = pow(abs(dot(normalize(vN), normalize(vV))), 1.5);
        float fall = pow(1.0 - vAlong, 2.2) * smoothstep(0.0, 0.05, vAlong);
        gl_FragColor = vec4(uColor * facing * fall * uStrength, 1.0);
      }`,
  });
}

let blobTex = null;
function contactShadow(radius) {
  if (!blobTex) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    const g = cv.getContext('2d');
    const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(0,0,0,0.85)');
    grd.addColorStop(0.5, 'rgba(0,0,0,0.4)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 64, 64);
    blobTex = new THREE.CanvasTexture(cv);
  }
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(radius * 2, radius * 2).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: 0.75 }),
  );
  m.renderOrder = 1;
  return m;
}

class DroneModel {
  constructor(scene, U) {
    const lit = (o) => litByBake(new THREE.MeshStandardMaterial(o), U);
    const body = lit({ color: 0x23272c, roughness: 0.35, metalness: 0.8 });
    const shell = lit({ color: 0xc8ccd0, roughness: 0.3, metalness: 0.2 });
    this.eyeMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: new THREE.Color(1, 0.2, 0.16), emissiveIntensity: 10 });
    this.root = new THREE.Group();
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.17, 20, 12), shell);
    core.scale.set(1, 0.45, 1.25);
    core.castShadow = true;
    this.root.add(core);
    const belly = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.13, 0.08, 16), body);
    belly.position.y = -0.06;
    this.root.add(belly);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.035, 12, 8), this.eyeMat);
    eye.position.set(0, -0.06, 0.15);
    this.root.add(eye);
    this.rotors = [];
    const discMat = new THREE.MeshBasicMaterial({ color: 0x9aa3ad, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide });
    for (const [ax, az] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.025, 0.035), body);
      arm.position.set(ax * 0.15, 0.01, az * 0.15);
      arm.rotation.y = Math.atan2(az, ax) * -1;
      arm.castShadow = true;
      this.root.add(arm);
      const hub = new THREE.Group();
      hub.position.set(ax * 0.27, 0.04, az * 0.27);
      this.root.add(hub);
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.004, 0.025), body);
      hub.add(blade);
      const disc = new THREE.Mesh(new THREE.CircleGeometry(0.14, 24).rotateX(-Math.PI / 2), discMat);
      hub.add(disc);
      this.rotors.push(hub);
    }
    this.light = new THREE.PointLight(0xff3a30, 0, 5.5, 2);
    this.light.position.set(0, -0.15, 0.2);
    this.root.add(this.light);
    // scanning cone, so you can read where it is looking
    const cone = new THREE.ConeGeometry(Math.tan(0.6) * 4, 4, 32, 1, true);
    cone.translate(0, -2, 0);
    this.cone = new THREE.Mesh(cone, coneMat(0xff3020, 0.12));
    this.cone.material.uniforms.uLen.value = 4;
    // cone geometry points down -y; tip it forward along +z and a little down
    this.cone.rotation.x = -Math.PI / 2 + 0.25;
    this.root.add(this.cone);
    this.blob = contactShadow(0.5);
    scene.add(this.blob);
    scene.add(this.root);
    this.yaw = 0;
  }

  update(d, dt, t) {
    const x = d.x * CELL;
    const z = d.y * CELL;
    const y = (0.44 + Math.sin(d.bob) * 0.03) * EYE;
    this.root.position.set(x, y, z);
    this.yaw = angLerp(this.yaw, Math.PI / 2 - d.angle, 6, dt);
    this.root.rotation.set(Math.sin(d.bob * 0.7) * 0.05, this.yaw, Math.cos(d.bob * 0.9) * 0.05, 'YXZ');
    for (const r of this.rotors) r.rotation.y += dt * 80;
    const alert = d.alertTimer > 0;
    const strobe = alert ? (Math.sin(t * 22) > 0 ? 1 : 0.15) : 0.6 + 0.4 * Math.sin(t * 3 + d.id);
    this.eyeMat.emissiveIntensity = 10 * strobe;
    this.light.intensity = (alert ? 5 : 1.6) * strobe;
    this.cone.material.uniforms.uStrength.value = alert ? 0.3 : 0.1;
    this.blob.position.set(x, 0.01, z);
    this.blob.material.opacity = 0.35;
  }
}

class CameraModel {
  constructor(scene, U, c, heights) {
    const lit = (o) => litByBake(new THREE.MeshStandardMaterial(o), U);
    const housing = lit({ color: 0xd9dcdf, roughness: 0.35, metalness: 0.1 });
    const dark = lit({ color: 0x1a1c1f, roughness: 0.4, metalness: 0.6 });
    this.led = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: new THREE.Color(1, 0.15, 0.1), emissiveIntensity: 8 });
    const h = ceilAt(heights, c.x, c.y);
    const mountY = Math.min(h, 3.1);
    this.root = new THREE.Group();
    this.root.position.set(c.x * CELL, mountY, c.y * CELL);
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, h - mountY + 0.25, 8), dark);
    rod.position.y = (h - mountY - 0.25) / 2;
    this.root.add(rod);
    this.pivot = new THREE.Group();
    this.pivot.position.y = -0.25;
    this.root.add(this.pivot);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.12, 0.34), housing);
    body.position.z = 0.1;
    body.rotation.x = 0.35;
    body.castShadow = true;
    this.pivot.add(body);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.045, 0.04, 16), dark);
    lens.rotation.x = Math.PI / 2 + 0.35;
    lens.position.set(0, -0.06, 0.27);
    this.pivot.add(lens);
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.012, 8, 6), this.led);
    led.position.set(0.045, 0.0, 0.25);
    this.pivot.add(led);
    // sweep cone on the floor-ward axis
    const len = Math.min(c.range * CELL, 12);
    const cone = new THREE.ConeGeometry(Math.tan(0.42) * len, len, 32, 1, true);
    cone.translate(0, -len / 2, 0);
    this.cone = new THREE.Mesh(cone, coneMat(0xffffff, 0.08));
    this.cone.material.uniforms.uLen.value = len;
    // apex at the lens, opening forward (+z) and tipped toward the floor
    this.cone.rotation.x = -Math.PI / 2 + 0.32;
    this.cone.position.set(0, -0.06, 0.27);
    this.pivot.add(this.cone);
    scene.add(this.root);
    this.ref = c;
  }

  update(t) {
    const c = this.ref;
    const aim = c.aim ?? c.angle;
    this.pivot.rotation.y = Math.PI / 2 - aim;
    const det = c.detect || 0;
    if (c.disabled) {
      this.led.emissiveIntensity = 0;
      this.cone.visible = false;
      return;
    }
    this.cone.visible = true;
    this.led.emissiveIntensity = 3 + det * 12 + (Math.sin(t * 4) > 0.6 ? 6 : 0);
    this.cone.material.uniforms.uColor.value.setRGB(1, 1 - det * 0.85, 1 - det * 0.9);
    this.cone.material.uniforms.uStrength.value = 0.03 + det * 0.12;
  }
}

class LockerModel {
  constructor(scene, U, l) {
    const lit = (o) => litByBake(new THREE.MeshStandardMaterial(o), U);
    if (!LockerModel.mats) {
      LockerModel.mats = {
        paint: lit({ color: 0x46514f, roughness: 0.55, metalness: 0.6 }),
        inside: lit({ color: 0x0c0d0e, roughness: 0.8 }),
        handle: lit({ color: 0x9aa0a6, roughness: 0.25, metalness: 1 }),
      };
    }
    const M = LockerModel.mats;
    const W = 0.62;
    const D = 0.52;
    const H = 1.95;
    this.root = new THREE.Group();
    const back = new THREE.Mesh(new THREE.BoxGeometry(W, H, 0.03), M.paint);
    back.position.set(0, H / 2, -D / 2);
    const left = new THREE.Mesh(new THREE.BoxGeometry(0.03, H, D), M.paint);
    left.position.set(-W / 2, H / 2, 0);
    const right = left.clone();
    right.position.x = W / 2;
    const top = new THREE.Mesh(new THREE.BoxGeometry(W, 0.03, D), M.paint);
    top.position.set(0, H, 0);
    const bottom = top.clone();
    bottom.position.y = 0.05;
    const inner = new THREE.Mesh(new THREE.BoxGeometry(W - 0.07, H - 0.1, D - 0.06), M.inside);
    inner.position.set(0, H / 2, -0.01);
    for (const m of [back, left, right, top, bottom]) {
      m.castShadow = true;
      m.receiveShadow = true;
      this.root.add(m);
    }
    this.root.add(inner);
    this.hinge = new THREE.Group();
    this.hinge.position.set(-W / 2, 0, D / 2);
    this.root.add(this.hinge);
    const door = new THREE.Mesh(new THREE.BoxGeometry(W - 0.01, H - 0.04, 0.025), M.paint);
    door.position.set(W / 2, H / 2, 0);
    door.castShadow = true;
    this.hinge.add(door);
    for (let s = 0; s < 6; s++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(W * 0.6, 0.012, 0.02), M.inside);
      slat.position.set(W / 2, H * 0.78 + s * 0.035, 0.012);
      this.hinge.add(slat);
    }
    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.14, 0.03), M.handle);
    handle.position.set(W - 0.07, H * 0.52, 0.025);
    this.hinge.add(handle);
    this.root.position.set((l.x - Math.cos(l.face) * 0.28) * CELL, 0, (l.y - Math.sin(l.face) * 0.28) * CELL);
    this.root.rotation.y = Math.PI / 2 - l.face;
    scene.add(this.root);
    this.ref = l;
    this.door = door;
  }

  update(hiddenIn, focus) {
    this.root.visible = this.ref !== hiddenIn;
    this.hinge.rotation.y = -this.ref.open * 1.7;
    const f = focus && focus.ref === this.ref;
    this.door.material = f ? LockerModel.focusMat(this.door.material) : LockerModel.mats.paint;
  }

  static focusMat() {
    if (!LockerModel.fm) {
      LockerModel.fm = LockerModel.mats.paint.clone();
      LockerModel.fm.onBeforeCompile = LockerModel.mats.paint.onBeforeCompile;
      LockerModel.fm.customProgramCacheKey = LockerModel.mats.paint.customProgramCacheKey;
      LockerModel.fm.emissive = new THREE.Color(0.06, 0.08, 0.09);
    }
    return LockerModel.fm;
  }
}

class LootModel {
  constructor(scene, U, l) {
    const lit = (o) => litByBake(new THREE.MeshStandardMaterial(o), U);
    if (!LootModel.mats) {
      LootModel.mats = {
        crate: lit({ color: 0x24282c, roughness: 0.5, metalness: 0.5 }),
        bills: lit({ color: 0x6f7d5a, roughness: 0.85 }),
        band: lit({ color: 0xe4ded0, roughness: 0.8 }),
        gold: lit({ color: 0xffc35a, roughness: 0.22, metalness: 1 }),
        drive: lit({ color: 0x1a1d21, roughness: 0.3, metalness: 0.7 }),
        folder: lit({ color: 0x7a1d1a, roughness: 0.7 }),
      };
    }
    const M = LootModel.mats;
    this.root = new THREE.Group();
    const crate = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.44, 0.44), M.crate);
    crate.position.y = 0.22;
    crate.castShadow = true;
    crate.receiveShadow = true;
    this.root.add(crate);
    const topY = 0.44;
    this.items = new THREE.Group();
    this.items.position.y = topY;
    this.root.add(this.items);
    const label = l.label || '';
    if (l.kind === 'data') {
      const led = new THREE.MeshStandardMaterial({ color: 0, emissive: new THREE.Color(0.3, 0.7, 1), emissiveIntensity: 8 });
      this.led = led;
      if (/archive|minutes|ledger/i.test(label)) {
        for (let k = 0; k < 3; k++) {
          const f = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.03, 0.32), k === 1 ? M.band : M.folder);
          f.position.set((k - 1) * 0.02, 0.015 + k * 0.03, 0);
          f.rotation.y = (k - 1) * 0.12;
          this.items.add(f);
        }
      }
      const drive = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.05, 0.18), M.drive);
      drive.position.set(0.16, 0.025, 0.04);
      drive.castShadow = true;
      this.items.add(drive);
      const dl = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.006, 0.006), led);
      dl.position.set(0.16, 0.035, 0.132);
      this.items.add(dl);
    } else if (/bullion/i.test(label)) {
      const bar = new THREE.CylinderGeometry(0.06, 0.08, 0.26, 4, 1);
      bar.rotateY(Math.PI / 4);
      bar.rotateZ(Math.PI / 2);
      bar.scale(1, 0.55, 1);
      for (let k = 0; k < 3; k++) {
        const b = new THREE.Mesh(bar, M.gold);
        b.position.set(-0.1 + (k % 2) * 0.2, 0.035 + Math.floor(k / 2) * 0.06, (k % 2) * 0.04);
        b.castShadow = true;
        this.items.add(b);
      }
    } else {
      for (let k = 0; k < 6; k++) {
        const s = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.06, 0.08), M.bills);
        s.position.set(-0.12 + (k % 3) * 0.12, 0.03 + Math.floor(k / 3) * 0.06, ((k * 7) % 3) * 0.02 - 0.02);
        s.rotation.y = ((k * 13) % 5) * 0.04 - 0.08;
        s.castShadow = true;
        this.items.add(s);
        const b = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.062, 0.082), M.band);
        b.position.copy(s.position);
        b.rotation.copy(s.rotation);
        this.items.add(b);
      }
    }
    if (l.prize) {
      // the contract piece: a halo the client paid for
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.36, 0.008, 8, 48).rotateX(Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.5, 0.5) }),
      );
      ring.position.y = topY + 0.02;
      this.root.add(ring);
      this.ring = ring;
      this.glow = new THREE.PointLight(0xffb84a, 1.2, 3, 2);
      this.glow.position.set(l.x * CELL, topY + 0.4, l.y * CELL);
      scene.add(this.glow);
    }
    this.root.position.set(l.x * CELL, 0, l.y * CELL);
    this.root.rotation.y = ((l.id * 1.7) % 1) * 0.6 - 0.3;
    scene.add(this.root);
    this.ref = l;
    this.focusRing = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.46, 48).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.6, 1.7), transparent: true, opacity: 0.0, depthWrite: false }),
    );
    this.focusRing.position.y = 0.012;
    this.root.add(this.focusRing);
  }

  update(t, focus) {
    this.root.visible = !this.ref.taken;
    if (this.glow && this.ref.taken) this.glow.intensity = 0;
    if (!this.root.visible) return;
    if (this.ring) {
      this.ring.rotation.y = t * 0.6;
      this.ring.position.y = 0.46 + Math.sin(t * 2) * 0.03;
      this.glow.intensity = 1.0 + Math.sin(t * 2) * 0.3;
    }
    if (this.led) this.led.emissiveIntensity = Math.sin(t * 6 + this.ref.id) > 0 ? 8 : 1;
    const f = focus && focus.ref === this.ref ? 1 : 0;
    this.focusRing.material.opacity = damp(this.focusRing.material.opacity, f * 0.55, 10, 1 / 60);
  }
}

/* ------------------------------------------------------------------ */

export class Actors {
  constructor(scene, lv, U, heights, droneCount = 4) {
    this.scene = scene;
    this.heights = heights;
    this.warden = new Warden(scene, U);
    this.wren = new Partner(scene, U);
    this.U = U;
    // Built up front: every drone carries a light, and adding lights later
    // would recompile every lit material mid-run.
    this.drones = Array.from({ length: droneCount }, () => new DroneModel(scene, U));
    this.cameras = lv.cameras.map((c) => new CameraModel(scene, U, c, heights));
    this.lockers = lv.lockers.map((l) => new LockerModel(scene, U, l));
    this.loot = lv.loot.map((l) => new LootModel(scene, U, l));
  }

  update(game, scene, dt) {
    const t = scene.time;
    this.warden.update(game.predator, game.player, this.heights, dt, t);
    this.wren.update(game.companion, dt, t);
    while (this.drones.length < game.drones.length) this.drones.push(new DroneModel(this.scene, this.U));
    game.drones.forEach((d, i) => this.drones[i].update(d, dt, t));
    for (let i = game.drones.length; i < this.drones.length; i++) {
      this.drones[i].root.visible = false;
      this.drones[i].light.intensity = 0;
    }
    for (const c of this.cameras) c.update(t);
    for (const l of this.lockers) l.update(game.hiddenIn, game.focus);
    for (const l of this.loot) l.update(t, game.focus);
    // carried lights follow their anchors once the rigs are posed
    for (const who of [this.warden, this.wren]) {
      if (!who.root.visible) continue;
      who.root.updateMatrixWorld(true);
      who.lightAnchor.getWorldPosition(who.light.position);
    }
  }
}
