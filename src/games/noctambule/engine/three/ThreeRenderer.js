/**
 * Noctambule's real-time 3D renderer.
 *
 * Same contract as the older renderers — `tryCreate(canvas)`, `resize()`,
 * `render(scene)`, `destroy()` — so the simulation does not know or care
 * what is drawing it. The difference is that this one builds the building as
 * geometry, lights it physically, and draws every character as an animated,
 * shadow-casting 3D figure instead of a billboard.
 *
 * Frame anatomy:
 *   shadow map (torch only — the one light whose shadows the player authors)
 *   → scene: PBR + baked bounce + pooled fixture lights + character lights
 *   → GTAO → bloom → grade (fear, blindness, lens) → ACES → SMAA → grain
 */

import * as THREE from 'three';
import { MAP_W, sampleLight } from '../level.js';
import { CELL, EYE, ceilAt } from './space.js';
import { buildSurfaceSets, bakeLight, createLightUniforms } from './materials.js';
import { buildWorld } from './world.js';
import { Actors } from './actors.js';
import { Post } from './post.js';
import { Atmosphere } from './atmosphere.js';

/** quality value (220 | 300 | 400) → preset */
function presetFor(q) {
  if (q <= 220) return { name: 'low', pixelRatio: 0.7, shadow: 512, gtao: false, smaa: false, bloom: 0.5 };
  if (q <= 300) return { name: 'high', pixelRatio: 1, shadow: 1024, gtao: true, smaa: true, bloom: 1 };
  return { name: 'ultra', pixelRatio: Math.min(2, window.devicePixelRatio || 1), shadow: 2048, gtao: true, smaa: true, bloom: 1 };
}

/** How many fixture lights get a real-time light at once. Fixed so shaders never recompile. */
const FIXTURE_POOL = 4;

export class ThreeRenderer {
  static tryCreate(canvas) {
    try {
      const probe = canvas.getContext('webgl2', { antialias: false, powerPreference: 'high-performance' });
      if (!probe) return null;
      return new ThreeRenderer(canvas, probe);
    } catch (e) {
      console.warn('[noctambule] 3D renderer unavailable, falling back', e);
      return null;
    }
  }

  constructor(canvas, context) {
    this.canvas = canvas;
    const r = new THREE.WebGLRenderer({ canvas, context, antialias: false, powerPreference: 'high-performance', stencil: false });
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NoToneMapping; // done in the post chain
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    // Shadows are refreshed by hand, only while the torch is on.
    r.shadowMap.autoUpdate = false;
    this.gl = r;
    this.preset = presetFor(300);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x020304);
    this.scene.fog = new THREE.FogExp2(0x05070a, 0.018);
    this.camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.05, 140);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);

    this.level = null;
    this.size = { w: 1280, h: 720 };
    this.prevYaw = null;
    this.prevPitch = 0;
    this.exposure = 1;
  }

  /** Lazily build everything level-dependent on the first frame. */
  ensureLevel(lv) {
    if (this.level === lv) return;
    if (this.worldGroup) this.scene.remove(this.worldGroup);
    this.level = lv;
    this.sets = this.sets || buildSurfaceSets(this.gl);
    this.bake = bakeLight(lv);
    this.U = createLightUniforms(this.bake);
    const world = buildWorld(lv, this.sets, this.U);
    this.world = world;
    this.worldGroup = world.group;
    this.scene.add(world.group);

    /* ---- the torch: a real spotlight with shadows, held in the right hand ---- */
    const torch = new THREE.SpotLight(0xfff1dc, 0, 28, 0.5, 0.42, 1.0);
    torch.castShadow = true;
    torch.shadow.mapSize.set(this.preset.shadow, this.preset.shadow);
    torch.shadow.bias = -0.0006;
    torch.shadow.normalBias = 0.02;
    torch.shadow.camera.near = 0.15;
    torch.shadow.camera.far = 26;
    torch.shadow.radius = 3;
    this.camera.add(torch);
    torch.position.set(0.16, -0.2, 0.05);
    this.camera.add(torch.target);
    torch.target.position.set(0.02, -0.08, -5);
    this.torch = torch;

    /* ---- fixture light pool ---- */
    this.pool = [];
    for (let i = 0; i < FIXTURE_POOL; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 10, 2);
      this.scene.add(l);
      this.pool.push(l);
    }
    this.heights = world.heights;

    this.actors = new Actors(this.scene, lv, this.U, world.heights, this.pendingDrones);
    this.atmo = new Atmosphere(this.scene, this.camera, world.heights);
    // Compile every material now, including ones that start off-screen, so
    // the first sight of the Warden is not also the first shader compile.
    this.gl.compile(this.scene, this.camera);
    this.post = new Post(this.gl, this.scene, this.camera, this.preset);
    this.post.setSize(this.size.w, this.size.h, this.gl.getPixelRatio());
  }

  resize(w, h, quality) {
    this.preset = presetFor(quality || 300);
    this.size = { w, h };
    this.gl.setPixelRatio(this.preset.pixelRatio);
    this.gl.setSize(w, h, false);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.torch) {
      this.torch.shadow.mapSize.set(this.preset.shadow, this.preset.shadow);
      this.torch.shadow.map?.dispose();
      this.torch.shadow.map = null;
    }
    if (this.post) {
      this.post.applyPreset(this.preset);
      this.post.setSize(w, h, this.gl.getPixelRatio());
    }
  }

  render(scene) {
    const game = scene.game;
    this.pendingDrones = game.drones.length;
    this.ensureLevel(scene.level);
    const p = game.player;
    const t = scene.time;
    const dt = this.lastT === undefined ? 1 / 60 : Math.min(0.1, Math.max(0, t - this.lastT));
    this.lastT = t;

    /* ---- camera ---- */
    const yaw = Math.atan2(scene.cam.dirY, scene.cam.dirX);
    const cam = this.camera;
    cam.position.set(p.x * CELL, scene.camZ * EYE + scene.bobY, p.y * CELL);
    cam.rotation.y = -yaw - Math.PI / 2;
    cam.rotation.x = scene.pitch;
    cam.rotation.z = scene.roll || 0;
    const hfov = 2 * Math.atan(scene.fovScale);
    const vfov = 2 * Math.atan(Math.tan(hfov / 2) / cam.aspect);
    const vdeg = THREE.MathUtils.radToDeg(Math.max(vfov, 0.9));
    if (Math.abs(cam.fov - vdeg) > 0.01) {
      cam.fov = vdeg;
      cam.updateProjectionMatrix();
    }

    /* ---- baked light + flicker ---- */
    this.U.uFlick.value = scene.flicker;
    for (const m of this.world.flickerMats) m.emissiveIntensity = 7 * Math.max(0.05, scene.flicker);

    /* ---- torch ---- */
    const fl = scene.flashlight;
    // A flat falloff (decay 1) keeps the near field from blowing out
    // while still reaching down a corridor.
    // castShadow stays constant: flipping it would recompile every material.
    this.torch.intensity = fl.on ? 11 * fl.intensity : 0;
    this.gl.shadowMap.needsUpdate = fl.on;

    /* ---- nearest fixtures get real-time lights for specular and shape ---- */
    const lights = this.level.lights;
    const near = [];
    for (let i = 0; i < lights.length; i++) {
      const L = lights[i];
      const d = Math.hypot(L[0] - p.x, L[1] - p.y);
      if (d < L[5] * 1.1) near.push([d, i]);
    }
    near.sort((a, b) => a[0] - b[0]);
    for (let k = 0; k < this.pool.length; k++) {
      const l = this.pool[k];
      const pick = near[k];
      if (!pick) {
        l.intensity = 0;
        continue;
      }
      const L = lights[pick[1]];
      const h = ceilAt(this.heights, L[0], L[1]);
      l.position.set(L[0] * CELL, Math.max(2.2, h - 0.6), L[1] * CELL);
      l.color.setRGB(L[2], L[3], L[4]);
      l.distance = L[5] * CELL * 0.9;
      // Fade in/out by distance so pool reassignment never pops.
      const fade = 1 - THREE.MathUtils.smoothstep(pick[0], L[5] * 0.6, L[5] * 1.1);
      l.intensity = 3.5 * fade * (L[6] ? scene.flicker : 1);
    }

    /* ---- characters, props, particles ---- */
    this.actors.update(game, scene, dt);
    this.atmo.update(game, scene, dt, this.torch, this.gl.domElement.height);

    /* ---- motion for the blur: angular velocity of the view ---- */
    let dYaw = 0;
    let dPitch = 0;
    if (this.prevYaw !== null && dt > 0) {
      dYaw = Math.atan2(Math.sin(yaw - this.prevYaw), Math.cos(yaw - this.prevYaw));
      dPitch = scene.pitch - this.prevPitch;
    }
    this.prevYaw = yaw;
    this.prevPitch = scene.pitch;

    /* ---- eye adaptation, driven by the same light the stealth model reads ---- */
    sampleLight(this.level, p.x, p.y, scene.flicker, this.lmTmp || (this.lmTmp = [0, 0, 0]));
    const lum = 0.2126 * this.lmTmp[0] + 0.7152 * this.lmTmp[1] + 0.0722 * this.lmTmp[2];
    const target = THREE.MathUtils.clamp(0.62 / (lum + 0.28), 0.55, 1.45);
    // Opening up in the dark is slow, stopping down in the light is fast — as eyes do.
    const rate = target < this.exposure ? 2.5 : 0.7;
    this.exposure += (target - this.exposure) * (1 - Math.exp(-rate * dt));
    this.gl.toneMappingExposure = this.exposure;

    this.post.render({
      dt,
      time: t,
      dread: scene.dread,
      fear: scene.fear,
      blind: scene.blind,
      hidden: scene.hiddenView,
      beam: fl.on ? Math.min(1.3, fl.intensity) : 0,
      motion: dt > 0 ? [dYaw / dt, dPitch / dt] : [0, 0],
      health: scene.vignetteBoost || 0,
    });
  }

  destroy() {
    this.post?.dispose();
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of ms) m.dispose();
      }
    });
    this.gl.dispose();
  }
}

export { MAP_W };
