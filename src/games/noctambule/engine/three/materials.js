/**
 * Surfaces and light.
 *
 * Two jobs:
 *
 *  1. Turn the procedural surface painter (textures.js) into PBR texture sets
 *     — albedo, tangent-space normal, roughness, emissive — that three.js
 *     materials can sample with mipmaps and anisotropic filtering.
 *
 *  2. Bake the building's lighting into a high-resolution light texture from
 *     exactly the same fixture list, falloff and line-of-sight test the
 *     gameplay brightness map uses. The stealth model decides whether you are
 *     visible from `brightnessAt()`; if the picture disagreed with it, the
 *     core mechanic would read as a lie. So the visual bake is the gameplay
 *     bake, just four times sharper, and every lit material reads it as
 *     indirect irradiance.
 */

import * as THREE from 'three';
import { buildSurfaceArrays, LAYER } from '../textures.js';
import { MAP_W, MAP_H, hasLineOfSight } from '../level.js';
import { CELL } from './space.js';

const AMBIENT = [0.115, 0.128, 0.17];
/** Light texels per grid cell. 4 → one texel every 31 cm. */
const LM_RES = 4;

/* ------------------------------------------------------------------ */
/* surface textures                                                    */
/* ------------------------------------------------------------------ */

function dataTex(data, size, srgb, aniso) {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = aniso;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

/**
 * One texture set per surface layer. Height lives in albedo alpha for the old
 * parallax path; it is forced opaque here so nothing ever blends by accident.
 */
export function buildSurfaceSets(renderer) {
  const S = buildSurfaceArrays();
  const size = S.size;
  const stride = size * size * 4;
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const sets = [];
  for (let i = 0; i < S.layers; i++) {
    const alb = S.albedo.slice(i * stride, (i + 1) * stride);
    const nrm = S.normal.slice(i * stride, (i + 1) * stride);
    const emi = S.emissive.slice(i * stride, (i + 1) * stride);
    const rough = new Uint8Array(stride);
    let glow = 0;
    for (let k = 0; k < stride; k += 4) {
      alb[k + 3] = 255;
      rough[k] = 255;
      rough[k + 1] = nrm[k + 3];
      rough[k + 2] = 255;
      rough[k + 3] = 255;
      nrm[k + 3] = 255;
      glow += emi[k] + emi[k + 1] + emi[k + 2];
    }
    sets.push({
      map: dataTex(alb, size, true, aniso),
      normalMap: dataTex(nrm, size, false, aniso),
      roughnessMap: dataTex(rough, size, false, aniso),
      emissiveMap: glow > 0 ? dataTex(emi, size, true, aniso) : null,
      metalness: S.metal[i],
      flip: S.flip[i],
    });
  }
  return sets;
}

/* ------------------------------------------------------------------ */
/* light bake                                                          */
/* ------------------------------------------------------------------ */

/**
 * Bake steady and flickering light into two half-float textures. Solid cells
 * are then dilated from their open neighbours so bilinear filtering never
 * drags a dark halo out of a wall.
 */
export function bakeLight(lv) {
  const W = MAP_W * LM_RES;
  const H = MAP_H * LM_RES;
  const steady = new Float32Array(W * H * 4);
  const flick = new Float32Array(W * H * 4);
  const open = new Uint8Array(W * H);
  for (let ty = 0; ty < H; ty++) {
    for (let tx = 0; tx < W; tx++) {
      const gx = (tx + 0.5) / LM_RES;
      const gy = (ty + 0.5) / LM_RES;
      const i = ty * W + tx;
      open[i] = lv.walls[(gy | 0) * MAP_W + (gx | 0)] === 0 ? 1 : 0;
      steady[i * 4] = AMBIENT[0];
      steady[i * 4 + 1] = AMBIENT[1];
      steady[i * 4 + 2] = AMBIENT[2];
      steady[i * 4 + 3] = 1;
      flick[i * 4 + 3] = 1;
    }
  }
  for (const [lx, ly, lr, lg, lb, radius, flicker] of lv.lights) {
    const target = flicker ? flick : steady;
    const x0 = Math.max(0, Math.floor((lx - radius) * LM_RES));
    const x1 = Math.min(W - 1, Math.ceil((lx + radius) * LM_RES));
    const y0 = Math.max(0, Math.floor((ly - radius) * LM_RES));
    const y1 = Math.min(H - 1, Math.ceil((ly + radius) * LM_RES));
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const i = ty * W + tx;
        if (!open[i]) continue;
        const gx = (tx + 0.5) / LM_RES;
        const gy = (ty + 0.5) / LM_RES;
        const d = Math.hypot(gx - lx, gy - ly);
        if (d > radius) continue;
        if (!hasLineOfSight(lv, lx, ly, gx, gy)) continue;
        const f = (1 - d / radius) ** 1.7;
        target[i * 4] += lr * f;
        target[i * 4 + 1] += lg * f;
        target[i * 4 + 2] += lb * f;
      }
    }
  }
  dilate(steady, open, W, H);
  dilate(flick, open, W, H);
  // A one-texel blur turns the LOS staircase into a penumbra.
  const s = blur(steady, W, H);
  const f = blur(flick, W, H);
  const mk = (arr) => {
    const t = new THREE.DataTexture(toHalf(arr), W, H, THREE.RGBAFormat, THREE.HalfFloatType);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearFilter;
    t.wrapS = THREE.ClampToEdgeWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.needsUpdate = true;
    return t;
  };
  return { steady: mk(s), flicker: mk(f), w: W, h: H };
}

function dilate(arr, open, W, H) {
  for (let pass = 0; pass < 3; pass++) {
    const filled = open.slice();
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (open[i]) continue;
        let r = 0, g = 0, b = 0, n = 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const j = ny * W + nx;
          if (!open[j]) continue;
          r += arr[j * 4]; g += arr[j * 4 + 1]; b += arr[j * 4 + 2]; n++;
        }
        if (n) {
          arr[i * 4] = r / n; arr[i * 4 + 1] = g / n; arr[i * 4 + 2] = b / n;
          filled[i] = 1;
        }
      }
    }
    open.set(filled);
  }
}

function blur(src, W, H) {
  const out = new Float32Array(src.length);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = Math.min(W - 1, Math.max(0, x + dx));
          const ny = Math.min(H - 1, Math.max(0, y + dy));
          const j = (ny * W + nx) * 4;
          const w = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
          r += src[j] * w; g += src[j + 1] * w; b += src[j + 2] * w; n += w;
        }
      }
      const i = (y * W + x) * 4;
      out[i] = r / n; out[i + 1] = g / n; out[i + 2] = b / n; out[i + 3] = 1;
    }
  }
  return out;
}

function toHalf(f32) {
  const out = new Uint16Array(f32.length);
  for (let i = 0; i < f32.length; i++) out[i] = THREE.DataUtils.toHalfFloat(f32[i]);
  return out;
}

/* ------------------------------------------------------------------ */
/* the shared lighting patch                                           */
/* ------------------------------------------------------------------ */

/** Uniforms every lit material shares, updated once per frame. */
export function createLightUniforms(bake) {
  return {
    uLm: { value: bake.steady },
    uLmF: { value: bake.flicker },
    uFlick: { value: 1 },
    uLmScale: { value: 0.8 },
    uLmSpec: { value: 0.35 },
    uLmInv: { value: new THREE.Vector2(1 / (MAP_W * CELL), 1 / (MAP_H * CELL)) },
  };
}

/**
 * Inject the baked light as indirect diffuse (and a broad sheen as indirect
 * specular, so polished marble picks up the glow of a lit room) into a stock
 * MeshStandardMaterial / MeshPhysicalMaterial. Works with instancing.
 */
export function litByBake(material, U, opts = {}) {
  const ceilingDim = opts.ceilingDim ?? 0.45;
  material.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLmPos;\nvarying vec3 vLmN;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        {
          vec4 lmw = vec4(transformed, 1.0);
          vec3 lmn = objectNormal;
          #ifdef USE_INSTANCING
            lmw = instanceMatrix * lmw;
            lmn = mat3(instanceMatrix) * lmn;
          #endif
          vLmPos = (modelMatrix * lmw).xyz;
          vLmN = normalize(mat3(modelMatrix) * lmn);
        }`,
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vLmPos;
        varying vec3 vLmN;
        uniform sampler2D uLm;
        uniform sampler2D uLmF;
        uniform float uFlick;
        uniform float uLmScale;
        uniform float uLmSpec;
        uniform vec2 uLmInv;
        vec3 bakedLight() {
          vec3 n = normalize(vLmN);
          // Step off a wall into the room it faces before sampling.
          vec2 p = vLmPos.xz + n.xz * 0.32;
          vec2 uv = p * uLmInv;
          vec3 c = texture2D(uLm, uv).rgb + texture2D(uLmF, uv).rgb * uFlick;
          // Fixtures hang from the ceiling, so floors take the full pool,
          // ceilings little of it, and walls fade gently toward the top.
          float k = n.y > 0.55 ? 1.0 : n.y < -0.55 ? ${ceilingDim.toFixed(3)} : mix(1.0, 0.6, smoothstep(0.3, 4.5, vLmPos.y));
          // Soft shoulder: the lobby stays the brightest room without
          // blowing out, and the dark rooms keep their floor.
          c = c / (1.0 + 0.45 * c);
          return c * k;
        }`,
      )
      .replace(
        '#include <lights_fragment_maps>',
        `#include <lights_fragment_maps>
        {
          vec3 bl = bakedLight();
          irradiance += bl * PI * uLmScale;
          #if defined( RE_IndirectSpecular )
            radiance += bl * uLmSpec * uLmScale;
          #endif
        }`,
      );
  };
  material.customProgramCacheKey = () => `bake-${ceilingDim}`;
  return material;
}

/** Layer index helpers re-exported so world building reads naturally. */
export { LAYER };
