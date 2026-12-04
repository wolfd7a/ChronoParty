/**
 * Units. The simulation thinks in grid cells and "storeys" (floor to ceiling
 * = 1); the 3D world is in metres. Everything that converts between the two
 * lives here so there is exactly one place to retune the building's scale.
 */

import { MAP_W, MAP_H } from '../level.js';

/** One grid cell, in metres. Corridors are three cells — 3.75 m wide. */
export const CELL = 1.25;
/** Metres per storey unit of eye height (p.height 0.5 -> 1.65 m). */
export const EYE = 3.3;
/** Lintel height over every door cell. */
export const DOOR_H = 2.45;

/**
 * Ceiling height per zone. The raycaster could only do one storey; real
 * volume is most of what makes a space read as a place — the lobby and the
 * stairwell are tall on purpose, the sub-level is oppressive on purpose.
 */
const CEIL_BY_ZONE = {
  dock: 5.4,
  lobby: 6.4,
  offices: 3.0,
  vault: 3.3,
  teller: 4.8,
  server: 3.4,
  security: 3.0,
  archive: 3.7,
  stairwell: 8.5,
  shaft: 4.6,
  midCorr: 3.2,
  eastCorr: 3.2,
  northCorr: 3.2,
  southCorr: 3.2,
  southService: 2.75,
};

export const toWorldX = (gx) => gx * CELL;
export const toWorldZ = (gy) => gy * CELL;

/** Per-cell ceiling height in metres, 0 for solid cells. */
export function buildHeights(lv) {
  const h = new Float32Array(MAP_W * MAP_H);
  const doorSet = new Set((lv.doors || []).map(([x, y]) => y * MAP_W + x));
  for (let i = 0; i < h.length; i++) {
    if (lv.walls[i] !== 0) continue;
    if (doorSet.has(i)) {
      h[i] = DOOR_H;
      continue;
    }
    const z = lv.zone[i];
    const id = z === 255 ? null : lv.rects[z]?.id;
    h[i] = CEIL_BY_ZONE[id] || 3.2;
  }
  return h;
}

export function zoneIdAt(lv, gx, gy) {
  const z = lv.zone[(gy | 0) * MAP_W + (gx | 0)];
  return z === 255 ? null : lv.rects[z]?.id;
}

export function ceilAt(heights, gx, gy) {
  if (gx < 0 || gy < 0 || gx >= MAP_W || gy >= MAP_H) return 3.2;
  return heights[(gy | 0) * MAP_W + (gx | 0)] || 3.2;
}

export function hash2(x, y) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
