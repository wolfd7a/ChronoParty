/**
 * Noctambule — GLSL for the WebGL2 renderer.
 *
 * The scene pass is a single fullscreen fragment shader that raycasts the grid
 * directly. That is unusual, and it is the right call here: the world is a
 * uniform grid of unit-height boxes, so a DDA gives *exact* primary visibility
 * with no geometry, no z-fighting and no LOD — and, crucially, the same DDA is
 * reusable for reflection rays and shadow rays, which is where most of the
 * visual gain over the software renderer comes from.
 */

/* ------------------------------------------------------------------ */
/* shared GLSL                                                         */
/* ------------------------------------------------------------------ */

const COMMON = `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;

const float PI = 3.14159265359;

// Interleaved gradient noise — cheap, stable under motion, and good enough to
// break up both volumetric banding and tonemapped gradients.
float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`;

/* ------------------------------------------------------------------ */
/* scene pass                                                          */
/* ------------------------------------------------------------------ */

export const SCENE_FS = `#version 300 es
${COMMON}

in vec2 vUv;
layout(location = 0) out vec4 oColor;   // HDR radiance
layout(location = 1) out vec4 oDepth;   // linear perpendicular distance

uniform vec2  uRes;
uniform vec2  uCam;          // world xy
uniform float uCamZ;         // eye height, 0..1 within the storey
uniform vec2  uDir;
uniform vec2  uPlane;
uniform float uHorizon;      // horizon offset in pixels (pitch + bob + crouch)

uniform sampler2D uMap;      // r = wall material, g = floor type, b = ceil type
uniform sampler2D uLight;    // baked static lighting, one texel per cell
uniform sampler2D uFlicker;  // flickering fixtures, added on top
uniform float uFlickerAmt;
uniform vec2  uMapSize;

uniform sampler2DArray uAlbedo;
uniform sampler2DArray uNormal;   // rgb tangent normal, a roughness
uniform sampler2DArray uEmissive;
uniform float uMetal[14];
uniform float uPom[14];       // parallax depth per layer, in uv units
uniform int   uFlip[14];      // per-cell mirroring allowed: 0 none, 1 u, 2 half-turn, 3 any
uniform int   uPomSteps;      // 0 disables parallax occlusion mapping
uniform float uWet;           // puddle coverage on hard floors

uniform float uTime;
uniform float uTorchOn;
uniform float uTorchI;
uniform float uTorchCos;     // cosine of the outer cone half-angle
uniform float uTorchRange;

uniform int   uNumLights;
uniform vec4  uLightPos[6];  // xyz world, w radius
uniform vec4  uLightCol[6];  // rgb, w intensity

uniform int   uVolSteps;     // 0 disables volumetrics
uniform int   uReflect;      // 0 disables reflection rays
uniform float uFogDensity;
uniform vec3  uFogColor;
uniform float uHaze;         // airborne dust density

uniform int   uNumShadows;
uniform vec4  uShadow[4];    // xy ground position, z radius, w strength

struct Hit {
  bool  hit;
  float t;        // perpendicular distance
  vec3  p;        // world position (z is height within the storey)
  vec3  n;        // geometric normal
  vec2  uv;
  int   layer;
  int   kind;     // 0 wall, 1 floor, 2 ceiling
};

vec3 mapAt(vec2 cell) {
  return texture(uMap, (cell + 0.5) / uMapSize).rgb;
}

bool solid(vec2 cell) {
  if (cell.x < 0.0 || cell.y < 0.0 || cell.x >= uMapSize.x || cell.y >= uMapSize.y) return true;
  return mapAt(cell).r > 0.0015;
}

/**
 * Walk the grid until a wall is hit, then decide whether the floor or ceiling
 * plane is actually nearer. rd2 is the horizontal ray whose projection on the
 * view axis is unit length, so the returned t is a true perpendicular distance
 * and the whole thing stays consistent with the classic raycaster projection.
 */
Hit trace(vec2 ro, vec2 rd2, float roZ, float tV, float maxT) {
  Hit h;
  h.hit = false; h.t = maxT; h.kind = 0; h.layer = 0;
  h.p = vec3(ro, roZ); h.n = vec3(0.0, 0.0, 1.0); h.uv = vec2(0.0);

  // Where the horizontal ray would meet the floor (z=0) or ceiling (z=1).
  float tPlane = maxT;
  int planeKind = -1;
  if (tV > 1e-5) {
    tPlane = roZ / tV;
    planeKind = 1;
  } else if (tV < -1e-5) {
    tPlane = (1.0 - roZ) / (-tV);
    planeKind = 2;
  }

  vec2 cell = floor(ro);
  vec2 delta = abs(1.0 / max(abs(rd2), vec2(1e-6)));
  vec2 stp = sign(rd2);
  vec2 side = (stp * (cell - ro) + stp * 0.5 + 0.5) * delta;

  float t = 0.0;
  int axis = 0;
  bool wall = false;
  for (int i = 0; i < 192; i++) {
    if (side.x < side.y) { t = side.x; side.x += delta.x; cell.x += stp.x; axis = 0; }
    else                 { t = side.y; side.y += delta.y; cell.y += stp.y; axis = 1; }
    if (t > min(maxT, tPlane)) break;
    if (solid(cell)) { wall = true; break; }
  }

  if (wall && t <= tPlane) {
    h.hit = true;
    h.t = t;
    vec2 pxy = ro + rd2 * t;
    float z = roZ - tV * t;
    h.p = vec3(pxy, z);
    h.kind = 0;
    float mat = floor(mapAt(cell).r * 255.0 + 0.5);
    h.layer = int(mat) - 1;
    if (axis == 0) {
      h.n = vec3(-stp.x, 0.0, 0.0);
      // Mirror u on the far face so tiling never seams at a corner.
      h.uv = vec2(stp.x > 0.0 ? 1.0 - fract(pxy.y) : fract(pxy.y), 1.0 - z);
    } else {
      h.n = vec3(0.0, -stp.y, 0.0);
      h.uv = vec2(stp.y > 0.0 ? fract(pxy.x) : 1.0 - fract(pxy.x), 1.0 - z);
    }
    return h;
  }

  if (planeKind > 0 && tPlane < maxT) {
    vec2 pxy = ro + rd2 * tPlane;
    h.hit = true;
    h.t = tPlane;
    h.p = vec3(pxy, planeKind == 1 ? 0.0 : 1.0);
    h.n = vec3(0.0, 0.0, planeKind == 1 ? 1.0 : -1.0);
    h.uv = fract(pxy);
    h.kind = planeKind;
    vec3 m = mapAt(floor(pxy));
    h.layer = planeKind == 1
      ? 8 + int(floor(m.g * 255.0 + 0.5))
      : 12 + int(floor(m.b * 255.0 + 0.5));
  }
  return h;
}

vec3 bakedLight(vec2 p) {
  vec2 uv = p / uMapSize;
  return texture(uLight, uv).rgb + texture(uFlicker, uv).rgb * uFlickerAmt;
}

/**
 * The baked lightmap has no direction, so normal maps would be invisible under
 * it. Its spatial gradient is a decent stand-in for "which way is the light",
 * and it makes brick and grating read as geometry rather than wallpaper.
 */
vec3 bakedDirection(vec2 p) {
  float e = 0.75;
  float lx = luma(bakedLight(p + vec2(e, 0.0))) - luma(bakedLight(p - vec2(e, 0.0)));
  float ly = luma(bakedLight(p + vec2(0.0, e))) - luma(bakedLight(p - vec2(0.0, e)));
  return normalize(vec3(lx, ly, 0.55));
}

/**
 * Ambient occlusion straight from the grid. No screen-space pass, no temporal
 * filter, no noise: the world is boxes, so the occluders are known exactly and
 * a handful of neighbour lookups buys creases and contact darkening for almost
 * nothing.
 */
float gridAO(vec3 p, int kind, vec2 uv) {
  if (kind == 0) {
    // Walls darken where they meet floor and ceiling, and at inside corners.
    float vEdge = min(uv.y, 1.0 - uv.y);
    float hEdge = min(uv.x, 1.0 - uv.x);
    return mix(0.5, 1.0, smoothstep(0.0, 0.3, vEdge))
         * mix(0.76, 1.0, smoothstep(0.0, 0.2, hEdge));
  }
  vec2 cell = floor(p.xy);
  vec2 f = p.xy - cell;
  float occ = 0.0;
  if (solid(cell + vec2( 1.0, 0.0))) occ = max(occ, smoothstep(0.5, 1.0, f.x));
  if (solid(cell + vec2(-1.0, 0.0))) occ = max(occ, smoothstep(0.5, 1.0, 1.0 - f.x));
  if (solid(cell + vec2(0.0,  1.0))) occ = max(occ, smoothstep(0.5, 1.0, f.y));
  if (solid(cell + vec2(0.0, -1.0))) occ = max(occ, smoothstep(0.5, 1.0, 1.0 - f.y));
  return mix(1.0, 0.4, occ);
}

/**
 * Soft blobs on the floor beneath characters. Cheap, but it is the difference
 * between a sprite standing in the room and a sticker floating in front of it.
 */
float groundShadow(vec3 p, int kind) {
  if (kind != 1) return 1.0;
  float s = 1.0;
  for (int i = 0; i < 4; i++) {
    if (i >= uNumShadows) break;
    float d = length(p.xy - uShadow[i].xy);
    s *= 1.0 - uShadow[i].w * (1.0 - smoothstep(0.0, uShadow[i].z, d));
  }
  return clamp(s, 0.0, 1.0);
}

/** Drifting density so the haze has structure instead of being flat fog. */
float dustAt(vec3 p, float t) {
  return 0.55
    + 0.45 * sin(p.x * 2.7 + t * 0.31)
           * sin(p.y * 3.1 - t * 0.23)
           * sin(p.z * 5.3 + t * 0.17);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
             mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}

/**
 * Standing water on hard floors: two octaves of value noise, thresholded. The
 * edge band is "damp" — darker but still rough — so a puddle has a shoreline
 * instead of a cut-out edge. Returns (puddle, damp).
 */
vec2 wetness(vec2 p) {
  float n = vnoise(p * 0.42) * 0.62 + vnoise(p * 1.45 + 17.3) * 0.38;
  return vec2(smoothstep(0.62, 0.67, n), smoothstep(0.52, 0.62, n)) * uWet;
}

/**
 * Parallax occlusion mapping against the height field packed in albedo alpha.
 * Vt is the surface-to-eye vector in the layer's uv frame (z along the
 * normal). Steep-parallax march, then a linear refine between the last two
 * samples. Only ever run close up, where it is visible and the step count
 * is affordable.
 */
vec2 parallaxUV(vec2 uv, int layer, vec3 Vt, float depth) {
  // Few steps head-on, where the offset is small; the full count only at
  // grazing angles, where the layers would otherwise visibly slice.
  int steps = int(mix(float(uPomSteps), 4.0, clamp(Vt.z, 0.0, 1.0)));
  float n = float(steps);
  vec2 dUV = -Vt.xy / max(Vt.z, 0.3) * depth / n;
  float layerD = 1.0 / n;
  float curD = 0.0;
  vec2 cur = uv;
  float d = 1.0 - textureLod(uAlbedo, vec3(cur, float(layer)), 1.0).a;
  for (int i = 0; i < 16; i++) {
    if (i >= steps || curD >= d) break;
    cur += dUV;
    curD += layerD;
    d = 1.0 - textureLod(uAlbedo, vec3(cur, float(layer)), 1.0).a;
  }
  vec2 prev = cur - dUV;
  float after = d - curD;
  float before = (1.0 - textureLod(uAlbedo, vec3(prev, float(layer)), 1.0).a) - curD + layerD;
  float w = after / min(after - before, -1e-4);
  return mix(cur, prev, clamp(w, 0.0, 1.0));
}

/** Trowbridge-Reitz specular, single term, no multiscatter compensation. */
float ggx(vec3 N, vec3 V, vec3 L, float rough) {
  vec3 H = normalize(V + L);
  float a = max(rough * rough, 0.002);
  float a2 = a * a;
  float ndh = max(dot(N, H), 0.0);
  float ndv = max(dot(N, V), 1e-4);
  float ndl = max(dot(N, L), 0.0);
  float d = ndh * ndh * (a2 - 1.0) + 1.0;
  float D = a2 / (PI * d * d);
  float k = a * 0.5;
  float G = (ndl / (ndl * (1.0 - k) + k)) * (ndv / (ndv * (1.0 - k) + k));
  return D * G / (4.0 * ndv * max(ndl, 1e-4)) * ndl;
}

vec3 fresnel(vec3 f0, float ndv) {
  return f0 + (1.0 - f0) * pow(1.0 - ndv, 5.0);
}

/** Is p visible from lp? One DDA, walls only. */
float shadow(vec3 p, vec3 lp) {
  vec2 d = lp.xy - p.xy;
  float dist = length(d);
  if (dist < 0.05) return 1.0;
  vec2 rd = d / dist;
  vec2 cell = floor(p.xy);
  vec2 delta = abs(1.0 / max(abs(rd), vec2(1e-6)));
  vec2 stp = sign(rd);
  vec2 side = (stp * (cell - p.xy) + stp * 0.5 + 0.5) * delta;
  for (int i = 0; i < 64; i++) {
    float t = min(side.x, side.y);
    if (t >= dist) break;
    if (side.x < side.y) { side.x += delta.x; cell.x += stp.x; }
    else                 { side.y += delta.y; cell.y += stp.y; }
    if (solid(cell)) return 0.0;
  }
  return 1.0;
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  float camX = 2.0 * (frag.x / uRes.x) - 1.0;
  vec2  rd2  = uDir + uPlane * camX;
  // gl_FragCoord counts up from the bottom; the projection is defined top-down.
  float yTop = uRes.y - frag.y;
  float tV   = (yTop - (uRes.y * 0.5 + uHorizon)) / uRes.y;

  float maxT = 60.0;
  Hit h = trace(uCam, rd2, uCamZ, tV, maxT);

  // Texture gradients from the continuous world position, taken here while
  // control flow is still uniform. uv itself is fract()ed per cell, so the
  // hardware's own derivatives spike at every cell border and drop the
  // smallest mip there — a one-pixel seam on every tile edge. Large steps
  // (a silhouette between two surfaces) are clamped rather than trusted.
  vec3 dPx = dFdx(h.p);
  vec3 dPy = dFdy(h.p);

  vec3 V = normalize(vec3(-rd2, tV));   // surface -> eye
  vec3 col = vec3(0.0);

  if (h.hit) {
    // Tangent frame per face orientation.
    vec3 N = h.n;
    vec3 T, B;
    if (h.kind == 0) {
      T = abs(N.x) > 0.5 ? vec3(0.0, N.x, 0.0) : vec3(-N.y, 0.0, 0.0);
      B = vec3(0.0, 0.0, -1.0);
    } else {
      // Floors and ceilings both map uv = world xy.
      T = vec3(1.0, 0.0, 0.0);
      B = vec3(0.0, 1.0, 0.0);
    }

    // Break the tiling. Each floor and ceiling cell picks its own mirroring
    // on both axes (the tangent frame follows, so bumps still light from the
    // right side), and every cell gets a small brightness shift. A 4-way
    // flip is enough that the eye stops finding the repeat in a long room.
    vec2 cellId = floor(h.p.xy - h.n.xy * 0.5);
    float cellH = hash12(cellId * 1.37 + float(h.kind) * 17.1 + h.n.xy * 5.3);
    vec2 uv = h.uv;
    int flipMode = h.kind == 0 ? 0 : uFlip[h.layer];
    if (flipMode > 0) {
      float fu = cellH < 0.5 ? -1.0 : 1.0;
      float fv = fract(cellH * 7.31) < 0.5 ? -1.0 : 1.0;
      vec2 fl = flipMode == 1 ? vec2(fu, 1.0) : flipMode == 2 ? vec2(fu) : vec2(fu, fv);
      uv = mix(uv, 1.0 - uv, step(fl, vec2(0.0)));
      T *= fl.x;
      B *= fl.y;
    }

    // uv gradients: project the world-space screen derivatives onto the
    // (possibly mirrored) tangent frame, so the anisotropic footprint points
    // the way the texture actually runs in this cell.
    vec2 gx = vec2(dot(dPx, T), dot(dPx, B));
    vec2 gy = vec2(dot(dPy, T), dot(dPy, B));
    gx *= min(1.0, 1.0 / max(length(gx), 1e-6));
    gy *= min(1.0, 1.0 / max(length(gy), 1e-6));

    // Puddles first: standing water is flat, so it switches parallax off.
    // Not on carpet (it soaks) or grating (it drains).
    vec2 wet = (h.kind == 1 && h.layer != 11 && h.layer != 10) ? wetness(h.p.xy) : vec2(0.0);

    float pomDepth = uPom[h.layer] * (1.0 - wet.x);
    if (uPomSteps > 0 && pomDepth > 0.0 && h.t < 5.5) {
      // T and B are the world directions of +u and +v, flips included.
      vec3 Vt = vec3(dot(V, T), dot(V, B), dot(V, h.n));
      // Fade out with distance so there is no visible pop at the cut-off.
      uv = parallaxUV(uv, h.layer, Vt, pomDepth * smoothstep(5.5, 3.0, h.t));
    }

    vec3 tc = vec3(uv, float(h.layer));
    vec3 alb = textureGrad(uAlbedo, tc, gx, gy).rgb;
    vec4 nr  = textureGrad(uNormal, tc, gx, gy);
    vec3 emi = textureGrad(uEmissive, tc, gx, gy).rgb;

    // Grime at room scale, in world space so it runs across cell borders and
    // up walls continuously: two octaves, darker and rougher where dirty.
    vec2 gp = h.p.xy + h.p.z * vec2(0.83, 0.41);
    float grime = vnoise(gp * 0.55 + 3.7) * 0.65 + vnoise(gp * 2.3 - 9.1) * 0.35;
    alb *= mix(0.74, 1.06, smoothstep(0.15, 0.85, grime)) * (0.93 + cellH * 0.14);
    float rough = clamp(nr.a + (0.5 - grime) * 0.12, 0.03, 1.0);
    float metal = uMetal[h.layer];

    vec3 tn = nr.rgb * 2.0 - 1.0;
    N = normalize(T * tn.x + B * tn.y + N * tn.z);

    if (wet.y > 0.0) {
      // Damp ground darkens; standing water goes mirror-flat with a faint
      // shiver from the air moving over it.
      alb *= mix(1.0, 0.62, wet.y);
      alb *= mix(1.0, 0.7, wet.x);
      rough = mix(rough, rough * 0.6, wet.y);
      rough = mix(rough, 0.035, wet.x);
      vec2 rip = vec2(
        vnoise(h.p.xy * 9.0 + vec2(uTime * 0.35, 0.0)) - 0.5,
        vnoise(h.p.yx * 9.0 + vec2(0.0, uTime * 0.3)) - 0.5);
      N = normalize(mix(N, normalize(vec3(rip * 0.05, 1.0)), wet.x));
      metal = mix(metal, 0.0, wet.x);
    }

    vec3 f0 = mix(vec3(0.04), alb, metal);
    vec3 diffAlb = alb * (1.0 - metal);

    // --- baked static lighting, given a direction so normals show ---
    float ao = gridAO(h.p, h.kind, h.uv) * groundShadow(h.p, h.kind);

    vec3 lm = bakedLight(h.p.xy);
    vec3 Lb = bakedDirection(h.p.xy);
    float wrap = max(dot(N, Lb) * 0.5 + 0.5, 0.0);   // soft, it stands in for bounce
    col += diffAlb * lm * mix(0.6, 1.05, wrap) * ao;
    col += lm * ggx(N, V, Lb, max(rough, 0.25)) * f0 * 1.1 * ao;

    // --- torch: a real spotlight sitting at the eye ---
    if (uTorchOn > 0.5) {
      vec3 Lp = vec3(uCam, uCamZ);
      vec3 Ld = Lp - h.p;
      float dist = length(Ld);
      Ld /= max(dist, 1e-4);
      vec3 axis = normalize(vec3(uDir, 0.0));
      float cosA = dot(-Ld, axis);
      // Wide, soft falloff from the beam centre — a hard smoothstep across a
      // narrow band reads as a torch-shaped sticker rather than a light.
      float cone = pow(smoothstep(uTorchCos, 1.0, cosA), 1.6);
      float atten = max(0.0, 1.0 - dist / uTorchRange);
      atten *= atten / (1.0 + dist * dist * 0.05);
      // Beam has not spread at point blank, so a wall you lean on stays readable.
      atten *= min(1.0, dist * 0.85);
      float k = uTorchI * cone * atten * 2.2;
      vec3 radiance = vec3(1.0, 0.96, 0.88) * k;
      col += diffAlb * radiance * max(dot(N, Ld), 0.0) * mix(0.55, 1.0, ao);
      col += radiance * ggx(N, V, Ld, rough) * fresnel(f0, max(dot(N, V), 0.0));
    }

    // --- dynamic lights: the predator's eyes, drone strobes ---
    for (int i = 0; i < 6; i++) {
      if (i >= uNumLights) break;
      vec3 Lp = uLightPos[i].xyz;
      float radius = uLightPos[i].w;
      vec3 Ld = Lp - h.p;
      float dist = length(Ld);
      if (dist > radius) continue;
      Ld /= max(dist, 1e-4);
      float atten = pow(max(0.0, 1.0 - dist / radius), 2.0) * shadow(h.p, Lp);
      vec3 radiance = uLightCol[i].rgb * uLightCol[i].w * atten;
      col += diffAlb * radiance * max(dot(N, Ld), 0.0);
      col += radiance * ggx(N, V, Ld, rough) * fresnel(f0, max(dot(N, V), 0.0));
    }

    // --- reflections: the same DDA, run once more along the mirror ray ---
    if (uReflect > 0 && rough < 0.42) {
      vec3 R = reflect(-V, N);
      if (abs(R.z) < 0.999) {
        vec2 rr = R.xy;
        float rlen = length(rr);
        if (rlen > 1e-3) {
          // Renormalise so the secondary t stays a perpendicular distance.
          vec2 rdir = rr / rlen;
          float rtV = -R.z / rlen;
          vec3 org = h.p + N * 0.002;
          Hit rh = trace(org.xy, rdir, org.z, rtV, 26.0);
          vec3 refl = uFogColor;
          if (rh.hit) {
            // Divergent control flow: no derivatives here, so pick a mip by
            // distance. Reflections are soft anyway.
            float rl = 2.5 + log2(1.0 + rh.t);
            vec3 ra = textureLod(uAlbedo, vec3(rh.uv, float(rh.layer)), rl).rgb;
            vec3 re = textureLod(uEmissive, vec3(rh.uv, float(rh.layer)), rl).rgb;
            refl = ra * bakedLight(rh.p.xy) * 1.3 + re * 3.0;
            refl = mix(refl, uFogColor, 1.0 - exp(-rh.t * uFogDensity * 1.4));
          }
          float ndv = max(dot(N, V), 0.0);
          vec3 F = fresnel(f0, ndv);
          // Rough surfaces get a weaker, flatter reflection instead of a blur.
          col += refl * F * smoothstep(0.42, 0.05, rough) * (1.0 + wet.x * 0.6);
        }
      }
    }

    col += emi * 4.0;
    col = mix(col, uFogColor, 1.0 - exp(-h.t * uFogDensity));
  } else {
    col = uFogColor;
  }

  // --- volumetrics ---
  // One march does two jobs. The airborne dust is lit by sampling the same
  // baked lightmap the surfaces use, which means a doorway with a lit corridor
  // behind it throws a real shaft for free — the occlusion is already baked in.
  // The torch adds on top; because that light sits at the eye, nothing along
  // this segment can occlude it, so it needs no shadow march at all.
  if (uVolSteps > 0) {
    float far = min(h.t, 30.0);
    float steps = float(uVolSteps);
    float jitter = ign(frag + uTime * 61.0);
    vec3 axis = normalize(vec3(uDir, 0.0));
    vec3 rd3 = vec3(rd2, -tV);
    vec3 eye = vec3(uCam, uCamZ);
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 40; i++) {
      if (i >= uVolSteps) break;
      float s = (float(i) + jitter) / steps;
      float t = s * far;
      vec3 p = eye + rd3 * t;
      float dust = dustAt(p, uTime);

      // Room light scattering in the air. Brighter low down where the haze
      // settles, so ceilings do not wash out.
      acc += bakedLight(p.xy) * uHaze * dust * (1.0 - 0.35 * clamp(p.z, 0.0, 1.0));

      if (uTorchOn > 0.5) {
        vec3 Ld = eye - p;
        float dist = max(length(Ld), 1e-4);
        float cosA = dot(-normalize(Ld), axis);
        float cone = pow(smoothstep(uTorchCos, 1.0, cosA), 1.8);
        float beam = cone * max(0.0, 1.0 - dist / uTorchRange) / (1.0 + dist * dist * 0.16);
        acc += vec3(1.0, 0.95, 0.86) * beam * uTorchI * 0.055 * dust;
      }
    }
    col += acc * (far / steps);
  }

  oColor = vec4(max(col, vec3(0.0)), 1.0);
  oDepth = vec4(h.hit ? h.t : maxT, 0.0, 0.0, 1.0);
}`;

/* ------------------------------------------------------------------ */
/* sprites                                                             */
/* ------------------------------------------------------------------ */

/**
 * Billboards are projected with the raycaster's own maths rather than a
 * conventional matrix, so a sprite's footprint lines up exactly with the wall
 * behind it. Depth is resolved by sampling the scene's linear-distance target,
 * which sidesteps having to match depth encodings between the two passes.
 */
export const SPRITE_VS = `#version 300 es
${COMMON}

layout(location = 0) in vec2 aCorner;      // unit quad, -0.5..0.5
layout(location = 1) in vec4 iPosSize;     // xy world, z base height, w cell height
layout(location = 2) in vec4 iParams;      // layer, glow, lightMul, tint

uniform vec2  uCam;
uniform float uCamZ;
uniform vec2  uDir;
uniform vec2  uPlane;
uniform float uHorizon;
uniform vec2  uRes;
uniform float uAspect;                     // sprite cell width / height

out vec2  vUv;
out float vLayer;
out float vGlow;
out float vLightMul;
out vec2  vWorld;
out float vDepth;
out float vZ;

void main() {
  vec2 rel = iPosSize.xy - uCam;
  float invDet = 1.0 / (uPlane.x * uDir.y - uDir.x * uPlane.y);
  float tX = invDet * (uDir.y * rel.x - uDir.x * rel.y);
  float tY = invDet * (-uPlane.y * rel.x + uPlane.x * rel.y);

  float cellH = iPosSize.w;
  float cellW = cellH * uAspect;
  // tX is a sideways offset already divided by the camera-plane length, so a
  // world-space width has to be divided by the same factor to match.
  float fov = length(uPlane);
  float sx = tX + aCorner.x * cellW / fov;
  float z  = iPosSize.z + (aCorner.y + 0.5) * cellH;

  float horizonN = 1.0 - 2.0 * (uRes.y * 0.5 + uHorizon) / uRes.y;

  gl_Position = vec4(
    sx,
    horizonN * tY - 2.0 * (uCamZ - z),
    0.0,
    tY
  );

  vUv = vec2(aCorner.x + 0.5, 1.0 - (aCorner.y + 0.5));
  vLayer = iParams.x;
  vGlow = iParams.y;
  vLightMul = iParams.z;
  vWorld = iPosSize.xy;
  vDepth = tY;
  vZ = z;
}`;

export const SPRITE_FS = `#version 300 es
${COMMON}

in vec2  vUv;
in float vLayer;
in float vGlow;
in float vLightMul;
in vec2  vWorld;
in float vDepth;
in float vZ;

out vec4 oColor;

uniform int   uNumLights;
uniform vec4  uLightPos[6];
uniform vec4  uLightCol[6];

uniform sampler2DArray uSprites;
uniform sampler2D uSceneDepth;
uniform sampler2D uLight;
uniform sampler2D uFlicker;
uniform float uFlickerAmt;
uniform vec2  uMapSize;
uniform vec2  uRes;
uniform vec2  uCam;
uniform float uCamZ;
uniform vec2  uDir;
uniform float uTorchOn;
uniform float uTorchI;
uniform float uTorchCos;
uniform float uTorchRange;
uniform float uFogDensity;
uniform vec3  uFogColor;

void main() {
  vec4 tex = texture(uSprites, vec3(vUv, vLayer));
  if (tex.a < 0.02) discard;

  float sceneT = texture(uSceneDepth, gl_FragCoord.xy / uRes).r;
  if (vDepth > sceneT + 0.02) discard;

  vec2 uvL = vWorld / uMapSize;
  vec3 lm = texture(uLight, uvL).rgb + texture(uFlicker, uvL).rgb * uFlickerAmt;
  vec3 lit = lm * vLightMul * 1.15;

  if (uTorchOn > 0.5) {
    vec3 d = vec3(uCam, uCamZ) - vec3(vWorld, 0.5);
    float dist = max(length(d), 1e-4);
    float cosA = dot(-normalize(d), normalize(vec3(uDir, 0.0)));
    float cone = pow(smoothstep(uTorchCos, 1.0, cosA), 1.6);
    float atten = max(0.0, 1.0 - dist / uTorchRange);
    lit += vec3(1.0, 0.96, 0.88) * uTorchI * cone * atten * atten * 1.4;
  }

  // A billboard has no normal, but its silhouette implies one: the alpha
  // gradient points outward at the edges. That is enough to wrap a coloured
  // light around a figure and give it a rim — the drone strobe catching the
  // edge of the Warden's coat — which is most of what makes a sprite sit in
  // the room rather than on top of it.
  vec2 ts = 1.0 / vec2(textureSize(uSprites, 0).xy);
  float aL = texture(uSprites, vec3(vUv - vec2(ts.x * 2.0, 0.0), vLayer)).a;
  float aR = texture(uSprites, vec3(vUv + vec2(ts.x * 2.0, 0.0), vLayer)).a;
  float aU = texture(uSprites, vec3(vUv - vec2(0.0, ts.y * 2.0), vLayer)).a;
  float aD = texture(uSprites, vec3(vUv + vec2(0.0, ts.y * 2.0), vLayer)).a;
  vec2 g2 = vec2(aL - aR, aD - aU);
  float edge = clamp(length(g2) * 1.6, 0.0, 1.0);
  vec3 toEye = normalize(vec3(uCam - vWorld, 0.0));
  vec3 right = vec3(-toEye.y, toEye.x, 0.0);
  vec3 Ns = normalize(toEye * (1.0 - edge * 0.85) + (right * g2.x + vec3(0.0, 0.0, g2.y)) * 1.4);
  vec3 P = vec3(vWorld, vZ);
  for (int i = 0; i < 6; i++) {
    if (i >= uNumLights) break;
    vec3 Ld = uLightPos[i].xyz - P;
    float dist = length(Ld);
    float radius = uLightPos[i].w;
    if (dist > radius || dist < 0.35) continue;
    // A light carried by this very sprite (Wren's goggles, the Warden's lens)
    // sits in front of the billboard; letting it light its own owner just
    // washes the lower body in its colour.
    if (length(uLightPos[i].xy - vWorld) < 0.05) continue;
    Ld /= dist;
    float atten = pow(1.0 - dist / radius, 2.0);
    float wrap = max(dot(Ns, Ld) * 0.6 + 0.4, 0.0);
    float rim = edge * max(dot(-toEye, Ld) * 0.5 + 0.5, 0.0);
    lit += uLightCol[i].rgb * uLightCol[i].w * atten * (wrap * 0.8 + rim * 1.6);
  }

  // Bright texels are self-lit: this is what keeps the predator's eyes and the
  // exit sign readable in a pitch-black room, and it feeds the bloom pass.
  float l = luma(tex.rgb);
  float emis = max(0.0, l - 0.6) * 3.2 * (1.0 + vGlow);

  vec3 col = tex.rgb * lit + tex.rgb * emis;
  col = mix(col, uFogColor, 1.0 - exp(-vDepth * uFogDensity));
  oColor = vec4(col, tex.a);
}`;

/* ------------------------------------------------------------------ */
/* post                                                                */
/* ------------------------------------------------------------------ */

export const BRIGHT_FS = `#version 300 es
${COMMON}
in vec2 vUv;
out vec4 oColor;
uniform sampler2D uTex;
uniform float uThreshold;
uniform float uKnee;
void main() {
  vec3 c = texture(uTex, vUv).rgb;
  float l = luma(c);
  // Soft knee so surfaces near the threshold ease into the bloom.
  float soft = clamp(l - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-4);
  float w = max(soft, l - uThreshold) / max(l, 1e-4);
  oColor = vec4(c * w, 1.0);
}`;

export const BLUR_FS = `#version 300 es
${COMMON}
in vec2 vUv;
out vec4 oColor;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform vec2 uDirection;
void main() {
  // 9-tap Gaussian folded into 5 bilinear fetches.
  vec2 o1 = uDirection * uTexel * 1.3846153846;
  vec2 o2 = uDirection * uTexel * 3.2307692308;
  vec3 c = texture(uTex, vUv).rgb * 0.2270270270;
  c += texture(uTex, vUv + o1).rgb * 0.3162162162;
  c += texture(uTex, vUv - o1).rgb * 0.3162162162;
  c += texture(uTex, vUv + o2).rgb * 0.0702702703;
  c += texture(uTex, vUv - o2).rgb * 0.0702702703;
  oColor = vec4(c, 1.0);
}`;

export const COMPOSITE_FS = `#version 300 es
${COMMON}
in vec2 vUv;
out vec4 oColor;

uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uBloomAmt;
uniform float uExposure;
uniform float uTime;
uniform float uGrain;
uniform float uDread;
uniform float uBlind;
uniform float uAberration;
uniform vec2  uRes;
uniform vec2  uBlurVec;      // camera motion this frame, in uv units
uniform float uStreak;       // anamorphic streak strength

// ACES filmic, Narkowicz's fit — cheap and holds highlight colour together.
vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec2 uv = vUv;
  vec2 c = uv - 0.5;
  float r2 = dot(c, c);

  // Lateral chromatic aberration, stronger toward the edges and with dread.
  float ab = uAberration * (0.0016 + uDread * 0.004) * r2;
  vec3 scene = vec3(0.0);
  // Camera motion blur. Rotation dominates in a first-person game and it
  // moves every pixel by the same amount, so one screen-space vector per
  // frame is the whole velocity buffer. Jittered so 8 taps do not band.
  float blurLen = length(uBlurVec * uRes) ;
  int taps = blurLen > 1.5 ? 8 : 1;
  float j = ign(gl_FragCoord.xy) - 0.5;
  for (int i = 0; i < 8; i++) {
    if (i >= taps) break;
    float k = taps == 1 ? 0.0 : (float(i) + j) / float(taps - 1) - 0.5;
    vec2 o = uBlurVec * k;
    scene.r += texture(uScene, uv + o + c * ab).r;
    scene.g += texture(uScene, uv + o).g;
    scene.b += texture(uScene, uv + o - c * ab).b;
  }
  scene /= float(taps);

  vec3 bloom = texture(uBloom, uv).rgb;
  // Anamorphic streak: a long, thin horizontal smear of the already-blurred
  // bloom, cooled toward blue. It is what makes an exit sign or a server LED
  // read as a light source seen through a lens rather than as a bright pixel.
  vec3 streak = vec3(0.0);
  for (int i = 1; i <= 6; i++) {
    float o = float(i) * 0.018;
    float w = exp(-float(i) * 0.45);
    streak += (texture(uBloom, uv + vec2(o, 0.0)).rgb + texture(uBloom, uv - vec2(o, 0.0)).rgb) * w;
  }
  vec3 col = scene + bloom * uBloomAmt + streak * uStreak * vec3(0.55, 0.7, 1.15);

  col *= uExposure;
  col = aces(col);

  // Grade: cold shadows, and a blood push as it closes in.
  col = mix(col, col * vec3(1.0, 1.03, 1.16), 0.35 * (1.0 - luma(col)));
  col *= mix(vec3(1.0), vec3(1.22, 0.86, 0.82), uDread * 0.75);

  float vig = 1.0 - 0.92 * pow(r2 * 1.9, 1.25);
  col *= clamp(vig, 0.0, 1.0);

  float n = ign(gl_FragCoord.xy + uTime * 137.0) - 0.5;
  col += n * (uGrain + uDread * 0.06);

  col += uBlind;

  // Ordered dither before the 8-bit write, so gradients do not band.
  col += (ign(gl_FragCoord.xy * 1.7) - 0.5) / 255.0;
  oColor = vec4(col, 1.0);
}`;
