/**
 * Meridian Trust, built as real geometry.
 *
 * The grid stays the single source of truth — the AI paths on it, line of
 * sight is traced through it, collisions resolve against it — and this module
 * turns it into a building: walls with thickness and trim, ceilings at the
 * height each space deserves, lintels over doors, columns, counters with
 * glass, shelving, racks, fixtures that visibly emit the light the bake says
 * they do.
 *
 * Everything static is merged into one mesh per material, so the whole
 * building is a few dozen draw calls.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MAP_W, MAP_H } from '../level.js';
import { WALL } from '../textures.js';
import { CELL, DOOR_H, buildHeights, zoneIdAt, hash2 } from './space.js';
import { litByBake, LAYER } from './materials.js';

/* ------------------------------------------------------------------ */
/* a tiny quad builder                                                 */
/* ------------------------------------------------------------------ */

class Bucket {
  constructor() {
    this.pos = [];
    this.nrm = [];
    this.uv = [];
    this.idx = [];
  }

  /** Quad from four corners (counter-clockwise seen from the front). */
  quad(a, b, c, d, n, uvs) {
    const base = this.pos.length / 3;
    for (const p of [a, b, c, d]) this.pos.push(p[0], p[1], p[2]);
    for (let i = 0; i < 4; i++) this.nrm.push(n[0], n[1], n[2]);
    for (const t of uvs) this.uv.push(t[0], t[1]);
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  geometry() {
    if (!this.idx.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    return g;
  }
}

/**
 * How each wall material wraps vertically. Homogeneous surfaces tile square;
 * ones with vertical structure (office wainscot, rack faces, the vault door)
 * span a fixed storey so their skirting stays at the floor.
 */
const WALL_SPAN = {
  [WALL.OFFICE]: 2.9,
  [WALL.SERVER]: 2.5,
  [WALL.DOOR]: 2.9,
  [WALL.GLASS]: 2.9,
};

const DIRS = [
  // dx, dy, normal into the open cell (x, z)
  [1, 0, [-1, 0]],
  [-1, 0, [1, 0]],
  [0, 1, [0, -1]],
  [0, -1, [0, 1]],
];

/**
 * Corners of a vertical face on the boundary between cell (cx, cy) and its
 * neighbour in direction (dx, dy), seen from inside the cell. Returns the two
 * bottom corners left-to-right as a viewer facing the wall sees them.
 */
function faceEdge(cx, cy, dx, dy) {
  const x0 = cx * CELL;
  const z0 = cy * CELL;
  const x1 = x0 + CELL;
  const z1 = z0 + CELL;
  if (dx === 1) return [[x1, z0], [x1, z1]];
  if (dx === -1) return [[x0, z1], [x0, z0]];
  if (dy === 1) return [[x1, z1], [x0, z1]];
  return [[x0, z0], [x1, z0]];
}

/* ------------------------------------------------------------------ */

export function buildWorld(lv, sets, U) {
  const group = new THREE.Group();
  group.name = 'world';
  const heights = buildHeights(lv);
  const obstacleCells = new Set();
  for (const o of lv.obstacles || []) {
    for (let y = o.y0; y <= o.y1; y++) for (let x = o.x0; x <= o.x1; x++) obstacleCells.add(y * MAP_W + x);
  }
  const H = (x, y) => (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H ? 0 : heights[y * MAP_W + x]);

  /* ---- materials, one per surface layer ---- */
  const mats = sets.map((s, i) => {
    const m = new THREE.MeshStandardMaterial({
      map: s.map,
      normalMap: s.normalMap,
      roughnessMap: s.roughnessMap,
      roughness: 1,
      metalness: s.metalness,
      emissiveMap: s.emissiveMap,
      emissive: s.emissiveMap ? new THREE.Color(1, 1, 1) : new THREE.Color(0, 0, 0),
      emissiveIntensity: s.emissiveMap ? 3.2 : 0,
    });
    m.name = `surface-${i}`;
    return litByBake(m, U);
  });
  const buckets = sets.map(() => new Bucket());

  /* ---- walls: every open cell faces its solid neighbours ---- */
  for (let cy = 0; cy < MAP_H; cy++) {
    for (let cx = 0; cx < MAP_W; cx++) {
      const hc = H(cx, cy);
      if (!hc) continue;
      for (const [dx, dy, n] of DIRS) {
        const nx = cx + dx;
        const ny = cy + dy;
        const ni = ny * MAP_W + nx;
        const hn = H(nx, ny);
        let y0;
        let mat;
        if (!hn) {
          if (obstacleCells.has(ni)) continue; // dressed separately
          y0 = 0;
          mat = lv.walls[ni] || WALL.CONCRETE;
        } else if (hn < hc - 0.01) {
          // a step in the ceiling: lintel over a door, or a low corridor
          // opening into a tall room
          y0 = hn;
          const zid = zoneIdAt(lv, cx, cy);
          mat = wallMatForZone(lv, zid, cx, cy);
        } else continue;
        const [[ax, az], [bx, bz]] = faceEdge(cx, cy, dx, dy);
        const span = WALL_SPAN[mat];
        // u runs along the viewer's right: (-n) x up = (nz, -nx)
        const u0 = (ax * n[1] - az * n[0]) / CELL;
        const u1 = u0 + 1;
        const vAt = (y) => (span ? (span - y) / span : (hc - y) / CELL);
        buckets[LAYER.wall(mat)].quad(
          [ax, y0, az],
          [bx, y0, bz],
          [bx, hc, bz],
          [ax, hc, az],
          [n[0], 0, n[1]],
          [[u0, vAt(y0)], [u1, vAt(y0)], [u1, vAt(hc)], [u0, vAt(hc)]],
        );
      }
    }
  }

  /* ---- floors and ceilings, with per-cell symmetry flips ---- */
  for (let cy = 0; cy < MAP_H; cy++) {
    for (let cx = 0; cx < MAP_W; cx++) {
      const hc = H(cx, cy);
      if (!hc) continue;
      const i = cy * MAP_W + cx;
      const fl = LAYER.floor(lv.floors[i]);
      const ce = LAYER.ceil(lv.ceils[i]);
      const x0 = cx * CELL;
      const z0 = cy * CELL;
      const x1 = x0 + CELL;
      const z1 = z0 + CELL;
      buckets[fl].quad([x0, 0, z1], [x1, 0, z1], [x1, 0, z0], [x0, 0, z0], [0, 1, 0], flipUV(sets[fl].flip, cx, cy, false));
      buckets[ce].quad([x0, hc, z0], [x1, hc, z0], [x1, hc, z1], [x0, hc, z1], [0, -1, 0], flipUV(sets[ce].flip, cx, cy, true));
    }
  }

  buckets.forEach((b, i) => {
    const g = b.geometry();
    if (!g) return;
    const mesh = new THREE.Mesh(g, mats[i]);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    mesh.name = `shell-${i}`;
    group.add(mesh);
  });

  /* ---- dressing ---- */
  const dress = new Dresser(group, mats, U);
  dress.trim(lv, H, obstacleCells);
  dress.doorFrames(lv, H);
  dress.obstacles(lv, H);
  dress.fixtures(lv, H);
  dress.exitDoor(lv, H);
  dress.ducts(lv, H);
  dress.finish();

  return { group, heights, mats, flickerMats: dress.flickerMats, fixtureMats: dress.fixtureMats };
}

function wallMatForZone(lv, zid, cx, cy) {
  void zid;
  // Use whatever material dresses the nearest solid cell, so a lintel matches
  // the wall it sits in.
  for (let r = 1; r < 4; r++) {
    for (const [dx, dy] of [[r, 0], [-r, 0], [0, r], [0, -r]]) {
      const x = cx + dx;
      const y = cy + dy;
      if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) continue;
      const w = lv.walls[y * MAP_W + x];
      if (w && w !== WALL.GLASS) return w;
    }
  }
  return zid === 'lobby' || zid === 'teller' ? WALL.MARBLE : WALL.CONCRETE;
}

/** Floor/ceiling UVs for one cell, mirrored or turned as the tile allows. */
function flipUV(mode, cx, cy, ceiling) {
  let uv = [[0, 1], [1, 1], [1, 0], [0, 0]];
  if (ceiling) uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const r = hash2(cx, cy);
  const canU = mode === 1 || mode === 3;
  const canTurn = mode === 2 || mode === 3;
  if (canU && r < 0.5) uv = uv.map(([u, v]) => [1 - u, v]);
  if (mode === 3 && hash2(cy + 7, cx + 3) < 0.5) uv = uv.map(([u, v]) => [u, 1 - v]);
  if (canTurn && hash2(cx + 11, cy + 5) < 0.5) uv = uv.map(([u, v]) => [1 - u, 1 - v]);
  return uv.map(([u, v]) => [u + cx, v + cy]);
}

/* ------------------------------------------------------------------ */
/* dressing: everything that is not a plain wall                       */
/* ------------------------------------------------------------------ */

class Dresser {
  constructor(group, surfaceMats, U) {
    this.group = group;
    this.surf = surfaceMats;
    this.U = U;
    this.parts = new Map(); // material -> geometries
    this.flickerMats = [];
    this.fixtureMats = [];
    const lit = (o) => litByBake(new THREE.MeshStandardMaterial(o), U);
    this.m = {
      trim: lit({ color: 0x1b1d20, roughness: 0.55, metalness: 0.1 }),
      frame: lit({ color: 0x3a3e44, roughness: 0.38, metalness: 0.85 }),
      wood: lit({ color: 0x4a2f20, roughness: 0.5, metalness: 0 }),
      counterTop: lit({ color: 0xd8d2c6, roughness: 0.18, metalness: 0 }),
      steel: lit({ color: 0x8a9097, roughness: 0.3, metalness: 0.95 }),
      darkSteel: lit({ color: 0x2b2f35, roughness: 0.42, metalness: 0.9 }),
      cardboard: lit({ color: 0x7d6446, roughness: 0.92, metalness: 0 }),
      paper: lit({ color: 0xb9b2a2, roughness: 0.95, metalness: 0 }),
      duct: lit({ color: 0x6f747a, roughness: 0.45, metalness: 0.8 }),
      pipe: lit({ color: 0x5a3a2a, roughness: 0.6, metalness: 0.5 }),
      cable: lit({ color: 0x101112, roughness: 0.7, metalness: 0 }),
      paint: lit({ color: 0x8e1d17, roughness: 0.5, metalness: 0.2 }),
      yellow: lit({ color: 0xb08a12, roughness: 0.6, metalness: 0.1 }),
    };
    this.glass = new THREE.MeshPhysicalMaterial({
      color: 0x9fb6c4,
      roughness: 0.04,
      metalness: 0,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      side: THREE.DoubleSide,
      envMapIntensity: 1,
    });
    litByBake(this.glass, U);
    this.frosted = litByBake(new THREE.MeshStandardMaterial({
      color: 0xc9d4da,
      roughness: 0.6,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      side: THREE.DoubleSide,
    }), U);
  }

  add(mat, geo) {
    if (!this.parts.has(mat)) this.parts.set(mat, []);
    this.parts.get(mat).push(geo);
  }

  box(mat, x, y, z, w, h, d, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (ry) g.rotateY(ry);
    g.translate(x, y + h / 2, z);
    this.add(mat, g);
  }

  /** Skirting along every wall, and a shadow gap at the ceiling line. */
  trim(lv, H, obstacleCells) {
    for (let cy = 0; cy < MAP_H; cy++) {
      for (let cx = 0; cx < MAP_W; cx++) {
        const hc = H(cx, cy);
        if (!hc) continue;
        for (const [dx, dy, n] of DIRS) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (H(nx, ny)) continue;
          if (obstacleCells.has(ny * MAP_W + nx)) continue;
          const [[ax, az], [bx, bz]] = faceEdge(cx, cy, dx, dy);
          const mx = (ax + bx) / 2 + n[0] * 0.012;
          const mz = (az + bz) / 2 + n[1] * 0.012;
          const ry = dx !== 0 ? Math.PI / 2 : 0;
          this.box(this.m.trim, mx, 0, mz, CELL, 0.11, 0.025, ry);
          if (hc > 2.6 && hc < 5) this.box(this.m.trim, mx, hc - 0.06, mz, CELL, 0.06, 0.03, ry);
        }
      }
    }
  }

  /** Steel jambs and a header on every door cell. */
  doorFrames(lv, H) {
    for (const [dx, dy] of lv.doors || []) {
      const wallsX = !H(dx - 1, dy) && !H(dx + 1, dy);
      const x0 = dx * CELL;
      const z0 = dy * CELL;
      const t = 0.09;
      if (wallsX) {
        // passage runs along z; jambs on the x faces
        this.box(this.m.frame, x0 + t / 2, 0, z0 + CELL / 2, t, DOOR_H, CELL);
        this.box(this.m.frame, x0 + CELL - t / 2, 0, z0 + CELL / 2, t, DOOR_H, CELL);
        for (const zz of [z0 + 0.03, z0 + CELL - 0.03]) this.box(this.m.frame, x0 + CELL / 2, DOOR_H - 0.12, zz, CELL, 0.12, 0.06);
      } else {
        this.box(this.m.frame, x0 + CELL / 2, 0, z0 + t / 2, CELL, DOOR_H, t);
        this.box(this.m.frame, x0 + CELL / 2, 0, z0 + CELL - t / 2, CELL, DOOR_H, t);
        for (const xx of [x0 + 0.03, x0 + CELL - 0.03]) this.box(this.m.frame, xx, DOOR_H - 0.12, z0 + CELL / 2, 0.06, 0.12, CELL);
      }
    }
  }

  /** Furniture. Every piece still occupies its full blocking cell. */
  obstacles(lv, H) {
    const rnd = mulberry(91);
    for (const o of lv.obstacles || []) {
      const cx = ((o.x0 + o.x1 + 1) / 2) * CELL;
      const cz = ((o.y0 + o.y1 + 1) / 2) * CELL;
      const w = (o.x1 - o.x0 + 1) * CELL;
      const d = (o.y1 - o.y0 + 1) * CELL;
      const zid = zoneIdAt(lv, o.x0, o.y0);
      const roomH = Math.max(H(o.x0, o.y0 - 1), H(o.x0, o.y1 + 1), H(o.x0 - 1, o.y0), H(o.x1 + 1, o.y0), 3);
      const alongX = w >= d;
      if (o.mat === WALL.MARBLE) this.column(cx, cz, roomH);
      else if (o.mat === WALL.GLASS) this.counter(cx, cz, w, d, roomH, alongX, zid === 'offices');
      else if (o.mat === WALL.SERVER) this.racks(cx, cz, w, d, roomH, alongX, rnd);
      else if (o.mat === WALL.STEEL) this.depositBlock(cx, cz, w, d, roomH);
      else if (zid === 'security') this.cubicle(cx, cz, w, d, alongX, rnd);
      else this.shelving(cx, cz, w, d, alongX, rnd);
    }
  }

  column(x, z, h) {
    const g = new THREE.CylinderGeometry(0.4, 0.42, h - 0.7, 40, 1);
    // fluting: push alternate vertices in a hair
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const a = Math.atan2(p.getZ(i), p.getX(i));
      const r = Math.hypot(p.getX(i), p.getZ(i));
      if (r < 0.3) continue;
      const f = 1 - 0.035 * Math.max(0, Math.cos(a * 20));
      p.setX(i, p.getX(i) * f);
      p.setZ(i, p.getZ(i) * f);
    }
    g.computeVertexNormals();
    g.translate(x, (h - 0.7) / 2 + 0.35, z);
    this.add(this.surf[LAYER.wall(WALL.MARBLE)], g);
    this.box(this.m.counterTop, x, 0, z, 1.08, 0.35, 1.08);
    this.box(this.m.counterTop, x, h - 0.35, z, 1.08, 0.35, 1.08);
    this.box(this.m.trim, x, h - 0.42, z, 0.98, 0.07, 0.98);
  }

  counter(x, z, w, d, h, alongX, isOffice) {
    const L = alongX ? w : d;
    const ry = alongX ? 0 : Math.PI / 2;
    if (isOffice) {
      // a glass meeting-room partition with an aluminium frame
      this.box(this.m.frame, x, 0, z, alongX ? L : 0.08, 0.08, alongX ? 0.08 : L);
      this.box(this.m.frame, x, h - 0.08, z, alongX ? L : 0.08, 0.08, alongX ? 0.08 : L);
      const g = new THREE.PlaneGeometry(L, h - 0.16);
      g.rotateY(ry);
      g.translate(x, h / 2, z);
      this.add(this.frosted, g);
      for (let s = -L / 2; s <= L / 2 + 1e-3; s += L / Math.max(1, Math.round(L / 1.25))) {
        this.box(this.m.frame, alongX ? x + s : x, 0, alongX ? z : z + s, 0.06, h, 0.06);
      }
      return;
    }
    // teller counter: wood base, stone top, glass screen to the ceiling
    this.box(this.m.wood, x, 0, z, alongX ? L : 0.75, 1.08, alongX ? 0.75 : L);
    this.box(this.m.counterTop, x, 1.08, z, alongX ? L + 0.04 : 0.86, 0.05, alongX ? 0.86 : L + 0.04);
    const g = new THREE.PlaneGeometry(L, h - 1.13);
    g.rotateY(ry);
    g.translate(x, 1.13 + (h - 1.13) / 2, z);
    this.add(this.glass, g);
    for (let s = -L / 2; s <= L / 2 + 1e-3; s += CELL) {
      this.box(this.m.frame, alongX ? x + s : x, 1.13, alongX ? z : z + s, 0.04, h - 1.13, 0.04);
    }
    // speak-through grilles and a brass rail
    this.box(this.m.steel, x, 1.4, z, alongX ? L : 0.03, 0.03, alongX ? 0.03 : L);
  }

  racks(x, z, w, d, h, alongX, rnd) {
    const rackH = 2.35;
    this.add(this.surf[LAYER.wall(WALL.SERVER)], boxGeo(x, 0, z, w - 0.02, rackH, d - 0.02, CELL, 2.5));
    this.box(this.m.darkSteel, x, rackH, z, w, 0.04, d);
    // cable tray above the aisle, hung on rods
    const L = alongX ? w : d;
    this.box(this.m.frame, x, h - 0.55, z, alongX ? L : 0.45, 0.06, alongX ? 0.45 : L);
    this.box(this.m.cable, x, h - 0.49, z, alongX ? L : 0.36, 0.08, alongX ? 0.36 : L);
    for (let s = -L / 2 + 0.3; s < L / 2; s += 1.4) {
      this.box(this.m.frame, alongX ? x + s : x, h - 0.55, alongX ? z : z + s, 0.02, 0.55, 0.02);
    }
    // looms of cable dropping from the tray into the rack tops
    for (let s = -L / 2 + 0.4; s < L / 2; s += 0.9 + rnd() * 0.6) {
      const cx = alongX ? x + s : x + (rnd() - 0.5) * 0.3;
      const cz = alongX ? z + (rnd() - 0.5) * 0.3 : z + s;
      this.box(this.m.cable, cx, rackH, cz, 0.06, h - 0.55 - rackH, 0.06);
    }
  }

  depositBlock(x, z, w, d, h) {
    this.add(this.surf[LAYER.wall(WALL.STEEL)], boxGeo(x, 0, z, w - 0.02, h - 0.3, d - 0.02, CELL, CELL));
    this.box(this.m.darkSteel, x, h - 0.3, z, w, 0.3, d);
  }

  cubicle(x, z, w, d, alongX, rnd) {
    // desk run with a tall acoustic partition; monitors glow faintly
    const L = alongX ? w : d;
    this.box(this.m.wood, x, 0.72, z, alongX ? L : 1.0, 0.04, alongX ? 1.0 : L);
    this.box(this.m.darkSteel, x, 0, z, alongX ? L : 0.9, 0.72, alongX ? 0.9 : L);
    this.box(this.m.trim, x, 0, z, alongX ? L : 0.07, 1.95, alongX ? 0.07 : L);
    for (let s = -L / 2 + 0.6; s < L / 2; s += 1.25) {
      const mx = alongX ? x + s : x - 0.25;
      const mz = alongX ? z - 0.25 : z + s;
      this.box(this.m.cable, mx, 0.76, mz, alongX ? 0.55 : 0.04, 0.34, alongX ? 0.04 : 0.55);
      const screen = new THREE.PlaneGeometry(0.5, 0.29);
      screen.rotateY(alongX ? Math.PI : Math.PI / 2);
      screen.translate(alongX ? mx : mx - 0.025, 0.93, alongX ? mz - 0.025 : mz);
      this.add(this.screenMat(rnd), screen);
    }
  }

  screenMat(rnd) {
    if (!this.screens) {
      this.screens = [0x5a8cff, 0x6fb0ff, 0x88ffcc].map((c) => new THREE.MeshStandardMaterial({
        color: 0x000000,
        emissive: new THREE.Color(c),
        emissiveIntensity: 1.6,
        roughness: 0.2,
      }));
    }
    return this.screens[Math.floor(rnd() * this.screens.length)];
  }

  shelving(x, z, w, d, alongX, rnd) {
    const L = alongX ? w : d;
    const D = 0.9;
    const shelfH = 2.55;
    // uprights
    for (let s = -L / 2; s <= L / 2 + 1e-3; s += L / Math.max(1, Math.round(L / 1.25))) {
      for (const side of [-1, 1]) {
        const ux = alongX ? x + s : x + side * (D / 2 - 0.03);
        const uz = alongX ? z + side * (D / 2 - 0.03) : z + s;
        this.box(this.m.darkSteel, ux, 0, uz, 0.05, shelfH, 0.05);
      }
    }
    // shelves and archive boxes
    const levels = [0.08, 0.6, 1.12, 1.64, 2.16];
    for (const ly of levels) {
      this.box(this.m.steel, x, ly, z, alongX ? L : D, 0.03, alongX ? D : L);
      let s = -L / 2 + 0.05;
      while (s < L / 2 - 0.35) {
        const bw = 0.32 + rnd() * 0.12;
        if (rnd() > 0.12) {
          const bh = 0.28 + rnd() * 0.12;
          const jitter = (rnd() - 0.5) * 0.08;
          for (const side of [-1, 1]) {
            const bx = alongX ? x + s + bw / 2 : x + side * 0.22 + jitter;
            const bz = alongX ? z + side * 0.22 + jitter : z + s + bw / 2;
            this.box(rnd() > 0.85 ? this.m.paper : this.m.cardboard, bx, ly + 0.03, bz, alongX ? bw - 0.02 : 0.4, bh, alongX ? 0.4 : bw - 0.02, (rnd() - 0.5) * 0.06);
          }
        }
        s += bw;
      }
    }
    // closed back so the unit blocks sight the way the grid says it does
    this.box(this.m.darkSteel, x, 0, z, alongX ? L : 0.02, shelfH, alongX ? 0.02 : L);
  }

  /**
   * A visible fixture for every baked light. Corridor strips, lobby pendants,
   * a caged emergency lamp in the vault. Flickering ones get their own
   * material so the emissive can stutter in step with the bake.
   */
  fixtures(lv, H) {
    for (const L of lv.lights) {
      const [lx, ly, r, g, b, radius, flicker] = L;
      const gx = Math.floor(lx);
      const gy = Math.floor(ly);
      const h = H(gx, gy) || 3.2;
      const zid = zoneIdAt(lv, gx, gy);
      const col = new THREE.Color(r, g, b);
      const mat = new THREE.MeshStandardMaterial({
        color: 0x111111,
        emissive: col,
        emissiveIntensity: 7,
        roughness: 0.4,
      });
      if (flicker) this.flickerMats.push(mat);
      this.fixtureMats.push(mat);
      const x = lx * CELL;
      const z = ly * CELL;
      const corridor = /Corr|shaft|Service/.test(zid || '') || radius <= 9;
      if (zid === 'lobby' || zid === 'stairwell') {
        // pendant: rod, shade, glowing diffuser
        const drop = Math.min(2.2, h - 3.2);
        this.box(this.m.cable, x, h - drop, z, 0.015, drop, 0.015);
        const shade = new THREE.CylinderGeometry(0.22, 0.55, 0.32, 32, 1, true);
        shade.translate(x, h - drop - 0.16, z);
        this.add(this.m.darkSteel, shade);
        const disc = new THREE.CircleGeometry(0.5, 32);
        disc.rotateX(Math.PI / 2);
        disc.translate(x, h - drop - 0.3, z);
        this.add(mat, disc);
      } else if (zid === 'vault') {
        // caged emergency lamp
        const bulb = new THREE.SphereGeometry(0.12, 16, 12);
        bulb.translate(x, h - 0.2, z);
        this.add(mat, bulb);
        const cage = new THREE.CylinderGeometry(0.16, 0.16, 0.3, 8, 3, true);
        cage.translate(x, h - 0.17, z);
        this.add(this.m.frame, cage);
      } else if (corridor) {
        // recessed strip, oriented along the corridor
        const rect = lv.rects[lv.zone[gy * MAP_W + gx]];
        const alongX = rect ? rect.x1 - rect.x0 >= rect.y1 - rect.y0 : true;
        const strip = new THREE.BoxGeometry(alongX ? 1.5 : 0.16, 0.04, alongX ? 0.16 : 1.5);
        strip.translate(x, h - 0.02, z);
        this.add(mat, strip);
        this.box(this.m.frame, x, h - 0.05, z, alongX ? 1.58 : 0.24, 0.03, alongX ? 0.24 : 1.58);
      } else {
        // 600×600 troffer pair
        for (const o of [-0.38, 0.38]) {
          const p = new THREE.BoxGeometry(0.62, 0.03, 0.62);
          p.translate(x + o, h - 0.015, z);
          this.add(mat, p);
          this.box(this.m.frame, x + o, h - 0.045, z, 0.68, 0.03, 0.68);
        }
      }
    }
  }

  /** The way out: a fire door with a push bar and a sign that hums green. */
  exitDoor(lv, H) {
    const ex = lv.extraction;
    // nearest wall face to the extraction point, searching along +x first
    let gx = Math.floor(ex.x);
    const gy = Math.floor(ex.y);
    while (H(gx + 1, gy)) gx++;
    const fx = (gx + 1) * CELL - 0.04;
    const fz = (gy + 0.5) * CELL;
    this.box(this.m.paint, fx - 0.02, 0, fz, 0.06, 2.2, 1.05);
    this.box(this.m.frame, fx - 0.01, 0, fz - 0.56, 0.08, 2.3, 0.08);
    this.box(this.m.frame, fx - 0.01, 0, fz + 0.56, 0.08, 2.3, 0.08);
    this.box(this.m.frame, fx - 0.01, 2.22, fz, 0.08, 0.08, 1.2);
    this.box(this.m.steel, fx - 0.1, 1.0, fz, 0.06, 0.07, 0.9);
    const sign = new THREE.MeshStandardMaterial({ color: 0x062010, emissive: new THREE.Color(0.2, 1, 0.45), emissiveIntensity: 9 });
    this.fixtureMats.push(sign);
    this.box(sign, fx - 0.06, 2.45, fz, 0.06, 0.22, 0.5);
    // hazard band on the floor in front of the door
    const band = new THREE.PlaneGeometry(1.6, 2.4);
    band.rotateX(-Math.PI / 2);
    band.translate(fx - 1.0, 0.004, fz);
    this.add(this.m.yellow, band);
  }

  /** Overhead services: ductwork in the corridors, pipes in the shaft. */
  ducts(lv, H) {
    for (const r of lv.rects) {
      const isShaft = r.id === 'shaft' || r.id === 'southService';
      const isCorr = /Corr$/.test(r.id);
      if (!isShaft && !isCorr) continue;
      const vertical = r.x1 - r.x0 < r.y1 - r.y0;
      const h = H(Math.floor((r.x0 + r.x1) / 2), Math.floor((r.y0 + r.y1) / 2)) || 3.2;
      const len = ((vertical ? r.y1 - r.y0 : r.x1 - r.x0) + 1) * CELL;
      const cx = ((r.x0 + r.x1 + 1) / 2) * CELL;
      const cz = ((r.y0 + r.y1 + 1) / 2) * CELL;
      const off = ((vertical ? r.x1 - r.x0 : r.y1 - r.y0) + 1) * CELL * 0.5 - 0.35;
      if (isCorr) {
        const g = new THREE.BoxGeometry(vertical ? 0.5 : len, 0.32, vertical ? len : 0.5);
        g.translate(vertical ? cx + off - 0.05 : cx, h - 0.24, vertical ? cz : cz + off - 0.05);
        this.add(this.m.duct, g);
      } else {
        for (const [k, rad, mat] of [[0, 0.11, this.m.pipe], [1, 0.07, this.m.duct], [2, 0.05, this.m.pipe]]) {
          const g = new THREE.CylinderGeometry(rad, rad, len, 14);
          if (vertical) g.rotateX(Math.PI / 2);
          else g.rotateZ(Math.PI / 2);
          const o = off - k * 0.28;
          g.translate(vertical ? cx + o : cx, h - 0.3 - k * 0.12, vertical ? cz : cz + o);
          this.add(mat, g);
        }
      }
    }
  }

  finish() {
    for (const [mat, geos] of this.parts) {
      const clean = geos.map((g) => (g.index ? g.toNonIndexed() : g)).map((g) => {
        // mergeGeometries needs identical attribute sets
        for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
        if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
        return g;
      });
      const merged = mergeGeometries(clean, false);
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = !mat.transparent && !this.fixtureMats.includes(mat);
      mesh.receiveShadow = true;
      if (mat.transparent) mesh.renderOrder = 2;
      this.group.add(mesh);
    }
  }
}

/** Box with world-scaled UVs so a textured block tiles like a wall. */
function boxGeo(x, y, z, w, h, d, tileU, tileV) {
  const g = new THREE.BoxGeometry(w, h, d);
  const p = g.attributes.position;
  const n = g.attributes.normal;
  const uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const nx = Math.abs(n.getX(i));
    const ny = Math.abs(n.getY(i));
    const px = p.getX(i) + x;
    const py = p.getY(i) + h / 2;
    const pz = p.getZ(i) + z;
    if (ny > 0.5) uv.setXY(i, px / CELL, pz / CELL);
    else if (nx > 0.5) uv.setXY(i, pz / tileU, (h - py) / tileV);
    else uv.setXY(i, px / tileU, (h - py) / tileV);
  }
  g.translate(x, y + h / 2, z);
  return g;
}

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
