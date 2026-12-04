/**
 * Air. The torch beam as a visible volume, dust that hangs in it, and the
 * simulation's debris and sparks.
 *
 * The beam is a cone attached to the camera, shaded additively by how far a
 * view ray travels inside it: brighter along the axis, fading with distance,
 * broken up by slowly drifting noise. It is depth-tested against the scene, so
 * a wall cuts it off exactly where the light stops.
 */

import * as THREE from 'three';
import { CELL, ceilAt } from './space.js';

const BEAM_LEN = 9;

const beamMat = () => new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  side: THREE.DoubleSide,
  uniforms: { uTime: { value: 0 }, uOn: { value: 0 } },
  vertexShader: /* glsl */ `
    varying vec3 vLocal;
    varying vec3 vView;
    varying vec3 vN;
    void main() {
      vLocal = position;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vView = -mv.xyz;
      vN = normalMatrix * normal;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */ `
    uniform float uTime, uOn;
    varying vec3 vLocal;
    varying vec3 vView;
    varying vec3 vN;
    float h(vec3 p) { return fract(sin(dot(p, vec3(17.1, 31.7, 11.3))) * 43758.5); }
    float noise(vec3 p) {
      vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(mix(h(i), h(i + vec3(1,0,0)), f.x), mix(h(i + vec3(0,1,0)), h(i + vec3(1,1,0)), f.x), f.y),
                 mix(mix(h(i + vec3(0,0,1)), h(i + vec3(1,0,1)), f.x), mix(h(i + vec3(0,1,1)), h(i + vec3(1,1,1)), f.x), f.y), f.z);
    }
    void main() {
      // along: 0 at the lens, 1 at the far end (cone apex at origin, -y axis)
      float along = clamp(-vLocal.y / ${BEAM_LEN.toFixed(1)}, 0.0, 1.0);
      float rim = abs(dot(normalize(vN), normalize(vView)));
      float body = pow(rim, 2.2);
      float fall = (1.0 - along) * (1.0 - along) * smoothstep(0.0, 0.06, along);
      float n = noise(vLocal * 1.7 + vec3(0.0, uTime * 0.25, uTime * 0.1)) * 0.6 + 0.55;
      float a = body * fall * n * uOn * 0.085;
      gl_FragColor = vec4(vec3(1.0, 0.93, 0.82) * a, 1.0);
    }`,
});

const moteMat = () => new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  uniforms: {
    uTime: { value: 0 },
    uTorchPos: { value: new THREE.Vector3() },
    uTorchDir: { value: new THREE.Vector3(0, 0, -1) },
    uOn: { value: 0 },
    uPx: { value: 1 },
  },
  vertexShader: /* glsl */ `
    uniform float uTime, uPx;
    uniform vec3 uTorchPos, uTorchDir;
    uniform float uOn;
    attribute float aSeed;
    varying float vLit;
    void main() {
      vec3 p = position;
      p += vec3(sin(uTime * 0.21 + aSeed * 40.0), sin(uTime * 0.13 + aSeed * 17.0) * 0.6, cos(uTime * 0.17 + aSeed * 23.0)) * 0.25;
      vec3 d = p - uTorchPos;
      float dist = length(d);
      float cone = smoothstep(0.86, 0.95, dot(d / max(dist, 1e-3), uTorchDir));
      vLit = cone * uOn * (1.0 - smoothstep(1.0, 8.0, dist)) + 0.012;
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_PointSize = uPx * (0.006 + aSeed * 0.01) / -mv.z;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */ `
    varying float vLit;
    void main() {
      vec2 c = gl_PointCoord - 0.5;
      float a = smoothstep(0.5, 0.0, length(c));
      gl_FragColor = vec4(vec3(1.0, 0.95, 0.85) * a * vLit * 0.6, 1.0);
    }`,
});

const MOTES = 900;
const MOTE_BOX = 9;

export class Atmosphere {
  constructor(scene, camera, heights) {
    this.scene = scene;
    this.heights = heights;
    this.camera = camera;

    // Beam: open cone, apex at the lens, pointing down local -y, which we
    // rotate onto the camera's -z.
    const cone = new THREE.CylinderGeometry(0.02, Math.tan(0.42) * BEAM_LEN, BEAM_LEN, 48, 1, true);
    cone.translate(0, -BEAM_LEN / 2, 0);
    this.beam = new THREE.Mesh(cone, beamMat());
    this.beam.position.set(0.16, -0.2, 0.05);
    this.beam.frustumCulled = false;
    this.beam.renderOrder = 5;
    // +90° about x maps the cone's -y axis onto the camera's -z.
    this.beam.rotation.set(Math.PI / 2, 0, 0);
    // The mesh beam is kept only as a fallback; the grade pass draws the
    // haze in screen space, which has no hard edge where a wall cuts it.
    this.beam.visible = false;
    camera.add(this.beam);

    // Motes live in a box around the camera and wrap, so there are always
    // some in front of you without simulating the whole building's air.
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(MOTES * 3);
    const seed = new Float32Array(MOTES);
    for (let i = 0; i < MOTES; i++) {
      pos[i * 3] = (Math.random() - 0.5) * MOTE_BOX;
      pos[i * 3 + 1] = Math.random() * 3;
      pos[i * 3 + 2] = (Math.random() - 0.5) * MOTE_BOX;
      seed[i] = Math.random();
    }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.moteBase = pos.slice();
    this.motes = new THREE.Points(g, moteMat());
    this.motes.frustumCulled = false;
    this.motes.renderOrder = 4;
    scene.add(this.motes);

    // Debris and sparks from the simulation (the ceiling drop, mostly).
    this.maxP = 512;
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.maxP * 3), 3));
    pg.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(this.maxP), 1));
    pg.setAttribute('aCol', new THREE.BufferAttribute(new Float32Array(this.maxP * 4), 4));
    this.debris = new THREE.Points(pg, new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uPx: { value: 1 } },
      vertexShader: /* glsl */ `
        uniform float uPx;
        attribute float aSize;
        attribute vec4 aCol;
        varying vec4 vCol;
        void main() {
          vCol = aCol;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = uPx * aSize / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec4 vCol;
        void main() {
          float a = smoothstep(0.5, 0.1, length(gl_PointCoord - 0.5));
          gl_FragColor = vec4(vCol.rgb, vCol.a * a);
        }`,
    }));
    this.debris.frustumCulled = false;
    this.debris.renderOrder = 6;
    scene.add(this.debris);
    this.tmp = new THREE.Vector3();
  }

  update(game, scene, dt, torch, bufferH) {
    this.bufferH = bufferH;
    const t = scene.time;
    const on = scene.flashlight.on ? Math.min(1.3, scene.flashlight.intensity) : 0;
    this.beam.material.uniforms.uTime.value = t;
    this.beam.material.uniforms.uOn.value = on;

    // keep motes centred on the camera by wrapping their base positions
    const cam = this.camera.position;
    const pos = this.motes.geometry.attributes.position;
    const half = MOTE_BOX / 2;
    for (let i = 0; i < MOTES; i++) {
      const bx = this.moteBase[i * 3];
      const bz = this.moteBase[i * 3 + 2];
      pos.array[i * 3] = cam.x + ((((bx - cam.x) % MOTE_BOX) + MOTE_BOX * 1.5) % MOTE_BOX) - half;
      pos.array[i * 3 + 1] = this.moteBase[i * 3 + 1];
      pos.array[i * 3 + 2] = cam.z + ((((bz - cam.z) % MOTE_BOX) + MOTE_BOX * 1.5) % MOTE_BOX) - half;
    }
    pos.needsUpdate = true;
    const mu = this.motes.material.uniforms;
    mu.uTime.value = t;
    mu.uOn.value = on;
    torch.getWorldPosition(mu.uTorchPos.value);
    this.camera.getWorldDirection(mu.uTorchDir.value);
    // world size → pixels: buffer height / (2 tan(fov/2))
    const proj = (this.bufferH || 720) / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    mu.uPx.value = proj;

    // simulation particles
    const items = game.particles.items;
    const P = this.debris.geometry.attributes.position;
    const S = this.debris.geometry.attributes.aSize;
    const C = this.debris.geometry.attributes.aCol;
    let n = 0;
    for (const q of items) {
      if (n >= this.maxP) break;
      const life = q.life / q.maxLife;
      const fade = life < 0.35 ? life / 0.35 : 1;
      const size = q.size * (1 + (1 - life) * q.grow) * fade;
      if (size < 0.004) continue;
      P.array[n * 3] = q.x * CELL;
      // particle z is in storeys: 1 is the ceiling of the room it is in
      P.array[n * 3 + 1] = q.z * ceilAt(this.heights, q.x, q.y);
      P.array[n * 3 + 2] = q.y * CELL;
      S.array[n] = size * 3.3;
      if (q.kind === 'spark') {
        C.array.set([4, 2.6, 1.1, 0.95], n * 4);
      } else {
        C.array.set([0.13, 0.125, 0.12, 0.5 * fade], n * 4);
      }
      n++;
    }
    this.debris.geometry.setDrawRange(0, n);
    P.needsUpdate = true;
    S.needsUpdate = true;
    C.needsUpdate = true;
    this.debris.material.uniforms.uPx.value = proj;
  }
}
