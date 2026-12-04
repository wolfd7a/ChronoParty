/**
 * The post chain. Everything up to the grade runs in linear HDR.
 *
 *   RenderPass → GTAO → UnrealBloom → Grade → Output (ACES + sRGB) → SMAA → Film
 *
 * Grade is where the horror lives: rotational motion blur, chromatic
 * aberration that widens with dread, a cold desaturation when it is close,
 * the white-out when a drone strobe catches you, the locker-slat mask.
 * Film adds grain and dither after tone mapping, where it belongs.
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uDread: { value: 0 },
    uFear: { value: 0 },
    uBlind: { value: 0 },
    uHidden: { value: 0 },
    uMotion: { value: new THREE.Vector2() },
    uBeam: { value: 0 },
    uBeamC: { value: new THREE.Vector2(0.53, 0.45) },
    uAspect: { value: 16 / 9 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime, uDread, uFear, uBlind, uHidden, uAspect, uBeam;
    uniform vec2 uBeamC;
    uniform vec2 uMotion;
    varying vec2 vUv;

    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

    vec3 sampleCA(vec2 uv, float amt) {
      vec2 d = (uv - 0.5) * amt;
      return vec3(
        texture2D(tDiffuse, uv - d).r,
        texture2D(tDiffuse, uv).g,
        texture2D(tDiffuse, uv + d).b);
    }

    void main() {
      vec2 uv = vUv;
      vec2 c = uv - 0.5;
      float r2 = dot(c * vec2(uAspect, 1.0), c * vec2(uAspect, 1.0));

      // Fear warps the frame a hair, like vision tunnelling.
      uv = 0.5 + c * (1.0 - uFear * 0.025 * r2);

      float ca = 0.0012 + uDread * 0.01 + uFear * 0.008;
      vec3 col = vec3(0.0);
      // Camera motion blur: a turn moves every pixel by the same amount, so
      // one vector per frame is the whole velocity buffer.
      vec2 mv = uMotion;
      float ml = length(mv);
      if (ml > 0.0005) {
        float w = 0.0;
        for (int i = 0; i < 8; i++) {
          float t = (float(i) / 7.0 - 0.5);
          col += sampleCA(uv + mv * t, ca);
          w += 1.0;
        }
        col /= w;
      } else {
        col = sampleCA(uv, ca);
      }

      // Torch haze. The light sits at the eye, so nothing along the view ray
      // can occlude it: in-scatter is a soft radial function of how far the
      // ray is from the beam axis, modulated by slow drifting density.
      if (uBeam > 0.0) {
        vec2 bd = (vUv - uBeamC) * vec2(uAspect, 1.0);
        float br = length(bd);
        float core = exp(-br * br * 9.0);
        float wide = exp(-br * br * 2.2);
        float dens = 0.75 + 0.25 * sin(bd.x * 7.0 + uTime * 0.35) * sin(bd.y * 5.0 - uTime * 0.27);
        col += vec3(1.0, 0.93, 0.82) * (core * 0.05 + wide * 0.025) * dens * uBeam;
      }

      // Cold, drained colour as the thing gets close.
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(col, vec3(l) * vec3(0.82, 0.9, 1.08), clamp(uDread * 0.55 + uFear * 0.3, 0.0, 0.85));

      // Vignette, heavier with dread.
      float vig = smoothstep(0.95 - uDread * 0.25, 0.18, r2 * 1.1);
      col *= mix(0.35, 1.0, vig);
      // Pulse of the heartbeat in the edges.
      float beat = pow(max(0.0, sin(uTime * (5.0 + uDread * 6.0))), 8.0) * uDread;
      col *= 1.0 - beat * 0.35 * (1.0 - vig);

      // Locker view: slats.
      if (uHidden > 0.0) {
        float s = fract(vUv.y * 9.0);
        float slat = smoothstep(0.0, 0.08, s) * smoothstep(0.62, 0.5, s);
        float edge = smoothstep(0.0, 0.18, vUv.x) * smoothstep(1.0, 0.82, vUv.x);
        col *= mix(1.0, slat * edge * 0.9 + 0.02, uHidden);
      }

      // Strobe white-out.
      col = mix(col, vec3(4.0, 3.8, 3.6), clamp(uBlind, 0.0, 1.0) * 0.85);
      gl_FragColor = vec4(col, 1.0);
    }`,
};

const FilmShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uGrain: { value: 0.045 },
  },
  vertexShader: GradeShader.vertexShader,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime, uGrain;
    varying vec2 vUv;
    float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec2 px = gl_FragCoord.xy;
      float n = hash(vec3(px, floor(uTime * 24.0))) - 0.5;
      // Grain sits mostly in the mids, like film.
      float l = dot(c.rgb, vec3(0.299, 0.587, 0.114));
      c.rgb += n * uGrain * (0.35 + 0.65 * (1.0 - abs(l - 0.45) * 1.6));
      // Dither before quantisation kills banding in the dark gradients.
      c.rgb += (hash(vec3(px, 7.0)) - 0.5) / 255.0;
      gl_FragColor = c;
    }`,
};

export class Post {
  constructor(renderer, scene, camera, preset) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    const rt = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType });
    this.composer = new EffectComposer(renderer, rt);
    this.composer.addPass(new RenderPass(scene, camera));

    this.gtao = new GTAOPass(scene, camera, 16, 16);
    this.gtao.output = GTAOPass.OUTPUT.Default;
    this.gtao.blendIntensity = 1.0;
    this.gtao.updateGtaoMaterial({ radius: 0.55, distanceExponent: 1.4, thickness: 1.2, scale: 1.0, samples: 12 });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
    this.composer.addPass(this.gtao);

    this.bloom = new UnrealBloomPass(new THREE.Vector2(16, 16), 0.4, 0.45, 1.0);
    this.composer.addPass(this.bloom);

    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.grade);

    this.output = new OutputPass();
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.composer.addPass(this.output);

    this.smaa = new SMAAPass();
    this.composer.addPass(this.smaa);

    this.film = new ShaderPass(FilmShader);
    this.composer.addPass(this.film);

    this.applyPreset(preset);
  }

  applyPreset(p) {
    this.gtao.enabled = p.gtao;
    this.smaa.enabled = p.smaa;
    this.bloom.strength = 0.4 * p.bloom;
  }

  setSize(w, h, pr) {
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    this.grade.uniforms.uAspect.value = w / h;
  }

  render(f) {
    const g = this.grade.uniforms;
    g.uTime.value = f.time;
    g.uDread.value = f.dread;
    g.uFear.value = f.fear;
    g.uBlind.value = f.blind;
    g.uHidden.value = f.hidden ? 1 : 0;
    g.uBeam.value = f.beam || 0;
    // rad/s → screen fraction over a fixed 1/60 s shutter, clamped
    const k = 1 / 60 / (this.camera.fov * Math.PI / 180) * 0.5;
    g.uMotion.value.set(
      THREE.MathUtils.clamp(-f.motion[0] * k / this.camera.aspect, -0.04, 0.04),
      THREE.MathUtils.clamp(f.motion[1] * k, -0.04, 0.04),
    );
    this.film.uniforms.uTime.value = f.time;
    this.composer.render(f.dt);
  }

  dispose() {
    this.composer.dispose?.();
  }
}
