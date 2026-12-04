/**
 * Noctambule — procedural texture + sprite atlas.
 *
 * Every wall, floor, ceiling and sprite in the game is painted at runtime onto
 * an offscreen canvas and read back as raw RGBA bytes. Nothing here ships as a
 * binary asset, which keeps the whole heist inside the JS bundle.
 *
 * All builders are lazy: `buildAtlas()` must be called from the browser, never
 * at module scope, so the module stays importable in a non-DOM environment.
 */

/** Retro (software) renderer texture size. Must stay a power of two. */
export const TEX_SIZE = 64;
/**
 * Resolution the surfaces are actually painted at. The WebGL renderer samples
 * these directly; the software renderer gets a box-filtered 64 px copy.
 */
export const HI_TEX_SIZE = 256;

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/** Small, fast, deterministic PRNG so a given seed always paints the same wall. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rnd() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvasOf(w, h) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingEnabled = false;
  return { cv, g };
}

/** Read a canvas back into the flat {w,h,data} form the renderer samples. */
function readBack(cv) {
  const g = cv.getContext('2d', { willReadFrequently: true });
  const img = g.getImageData(0, 0, cv.width, cv.height);
  return { w: cv.width, h: cv.height, data: img.data };
}

const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
const smooth = (t) => t * t * (3 - 2 * t);

/**
 * Periodic fractal value noise over an S×S tile, normalised to 0-1. Every
 * octave's lattice wraps, so the field tiles with no seam — which is the
 * whole reason this exists instead of scattered canvas blotches.
 */
function fbm(S, rnd, base, octaves, gain = 0.5) {
  const out = new Float32Array(S * S);
  let amp = 1;
  for (let o = 0; o < octaves; o++) {
    const n = base << o;
    const lat = new Float32Array(n * n);
    for (let i = 0; i < lat.length; i++) lat[i] = rnd();
    // The lattice lookup per column is the same on every row: precompute it.
    const X0 = new Int32Array(S);
    const X1 = new Int32Array(S);
    const TX = new Float32Array(S);
    for (let x = 0; x < S; x++) {
      const fx = (x / S) * n;
      const ix = Math.floor(fx);
      TX[x] = smooth(fx - ix);
      X0[x] = ix % n;
      X1[x] = (ix + 1) % n;
    }
    for (let y = 0; y < S; y++) {
      const fy = (y / S) * n;
      const iy = Math.floor(fy);
      const ty = smooth(fy - iy);
      const r0 = (iy % n) * n;
      const r1 = ((iy + 1) % n) * n;
      for (let x = 0; x < S; x++) {
        const tx = TX[x];
        const x0 = X0[x];
        const x1 = X1[x];
        const a = lat[r0 + x0] + (lat[r0 + x1] - lat[r0 + x0]) * tx;
        const b = lat[r1 + x0] + (lat[r1 + x1] - lat[r1 + x0]) * tx;
        out[y * S + x] += (a + (b - a) * ty) * amp;
      }
    }
    amp *= gain;
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < out.length; i++) {
    if (out[i] < lo) lo = out[i];
    if (out[i] > hi) hi = out[i];
  }
  const k = 1 / Math.max(1e-6, hi - lo);
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - lo) * k;
  return out;
}

/** Per-pixel pass over the canvas. `fn(d, i, x, y)` edits RGBA in place. */
function shade(g, S, fn) {
  const img = g.getImageData(0, 0, S, S);
  const d = img.data;
  for (let y = 0, i = 0; y < S; y++) {
    for (let x = 0; x < S; x++, i += 4) fn(d, i, x, y);
  }
  g.putImageData(img, 0, 0);
}

/** Multiply the colour by a 0-1 field remapped to [lo, hi]. */
function modulate(g, S, field, lo, hi) {
  shade(g, S, (d, i) => {
    const m = lo + (hi - lo) * field[i >> 2];
    d[i] = clamp255(d[i] * m);
    d[i + 1] = clamp255(d[i + 1] * m);
    d[i + 2] = clamp255(d[i + 2] * m);
  });
}

/** Per-pixel monochrome grain. `amount` is the ± swing in 0-255 units. */
function grain(g, S, rnd, amount) {
  shade(g, S, (d, i) => {
    const n = (rnd() - 0.5) * 2 * amount;
    d[i] = clamp255(d[i] + n);
    d[i + 1] = clamp255(d[i + 1] + n);
    d[i + 2] = clamp255(d[i + 2] + n);
  });
}

/**
 * Draw something nine times, offset by ±S, so anything crossing an edge
 * re-enters on the opposite side and the tile stays seamless.
 */
function wrapped(g, S, draw) {
  for (let oy = -S; oy <= S; oy += S) {
    for (let ox = -S; ox <= S; ox += S) {
      g.save();
      g.translate(ox, oy);
      draw();
      g.restore();
    }
  }
}

/** Soft radial stains — grime, water damage, oil — that wrap at the edges. */
function stains(g, S, rnd, count, color, minR, maxR) {
  const spots = [];
  for (let i = 0; i < count; i++) {
    spots.push([rnd() * S, rnd() * S, minR + rnd() * (maxR - minR), 0.6 + rnd() * 0.7]);
  }
  wrapped(g, S, () => {
    for (const [x, y, r, sy] of spots) {
      g.save();
      g.translate(x, y);
      g.scale(1, sy);
      const grd = g.createRadialGradient(0, 0, 0, 0, 0, r);
      grd.addColorStop(0, color);
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd;
      g.fillRect(-r, -r, r * 2, r * 2);
      g.restore();
    }
  });
}

/** Hairline crack: a jittered random walk, optionally forking once. */
function crack(g, S, rnd, x, y, len, color, width) {
  const pts = [[x, y]];
  let a = rnd() * Math.PI * 2;
  for (let i = 0; i < len; i++) {
    a += (rnd() - 0.5) * 0.9;
    x += Math.cos(a) * (S / 64) * 2.2;
    y += Math.sin(a) * (S / 64) * 2.2;
    pts.push([x, y]);
  }
  wrapped(g, S, () => {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (const [px, py] of pts) g.lineTo(px, py);
    g.stroke();
  });
}

/** Rec.601 luminance of the canvas, 0-1. Used as the relief source. */
function lumOf(g, S) {
  const d = g.getImageData(0, 0, S, S).data;
  const out = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) {
    out[i] = (d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114) / 255;
  }
  return out;
}

/**
 * Every surface painter runs in two passes: structure (joints, plates,
 * bricks, bars — things with real relief), then a snapshot of that as the
 * height field, then the finish (stains, rust, dust, grain), which only
 * changes colour. Without the split, every coffee stain would become a dent
 * in the normal map.
 */
function surface(seed, paint) {
  const S = HI_TEX_SIZE;
  const { cv, g } = canvasOf(S, S);
  g.imageSmoothingEnabled = true;
  const rnd = mulberry32(seed);
  let height = null;
  const k = S / 64;
  paint({ g, S, k, rnd, snap: () => { height = lumOf(g, S); } });
  const tex = readBack(cv);
  return { tex, height: height || lumOf(g, S) };
}

/** Exact box-filtered downscale, for the software renderer's 64 px copy. */
function boxDown(tex, size) {
  const f = tex.w / size;
  const data = new Uint8ClampedArray(size * size * 4);
  const n = f * f;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let gg = 0;
      let b = 0;
      for (let sy = 0; sy < f; sy++) {
        let j = ((y * f + sy) * tex.w + x * f) * 4;
        for (let sx = 0; sx < f; sx++, j += 4) {
          r += tex.data[j];
          gg += tex.data[j + 1];
          b += tex.data[j + 2];
        }
      }
      const o = (y * size + x) * 4;
      data[o] = r / n;
      data[o + 1] = gg / n;
      data[o + 2] = b / n;
      data[o + 3] = 255;
    }
  }
  return { w: size, h: size, data };
}

/** Bevelled rectangle: lit top-left edge, shadowed bottom-right edge. */
function bevelRect(g, x, y, w, h, fill, lite, dark, e) {
  g.fillStyle = fill;
  g.fillRect(x, y, w, h);
  g.fillStyle = lite;
  g.fillRect(x, y, w, e);
  g.fillRect(x, y, e, h);
  g.fillStyle = dark;
  g.fillRect(x, y + h - e, w, e);
  g.fillRect(x + w - e, y, e, h);
}

/** Recessed groove: dark core with a highlight on the lower lip. */
function grooveH(g, x, y, w, t, core, lip) {
  g.fillStyle = core;
  g.fillRect(x, y, w, t);
  g.fillStyle = lip;
  g.fillRect(x, y + t, w, Math.max(1, t * 0.5));
}

function grooveV(g, x, y, h, t, core, lip) {
  g.fillStyle = core;
  g.fillRect(x, y, t, h);
  g.fillStyle = lip;
  g.fillRect(x + t, y, Math.max(1, t * 0.5), h);
}

/** Domed rivet / bolt head with a specular dot. */
function rivet(g, x, y, r) {
  const grd = g.createRadialGradient(x - r * 0.35, y - r * 0.35, 0, x, y, r);
  grd.addColorStop(0, '#aeb9c6');
  grd.addColorStop(0.45, '#5d6876');
  grd.addColorStop(1, '#151a21');
  g.fillStyle = grd;
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
}

/**
 * Polished-stone veining: a sine band warped by tileable turbulence. `cx` and
 * `cy` must be whole numbers of cycles across the tile so it wraps.
 */
function veinField(S, rnd, cx, cy, warp, sharp) {
  const turb = fbm(S, rnd, 3, 5, 0.55);
  // Without this mask every band of the sine shows up at once and the slab
  // reads as a contour map; real veins fade in, wander and die out.
  const mask = fbm(S, rnd, 2, 4, 0.5);
  const out = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const ph = ((x * cx + y * cy) / S + turb[i] * warp) * Math.PI * 2;
      const fade = smooth(Math.max(0, Math.min(1, (mask[i] - 0.35) * 2.6)));
      out[i] = Math.pow(1 - Math.abs(Math.sin(ph)), sharp) * fade;
    }
  }
  return out;
}

/** Tint toward a colour by a 0-1 field (veins, rust, salt bloom). */
function tintBy(g, S, field, rgb, amount, gamma = 1) {
  shade(g, S, (d, i) => {
    const t = Math.pow(field[i >> 2], gamma) * amount;
    d[i] += (rgb[0] - d[i]) * t;
    d[i + 1] += (rgb[1] - d[i + 1]) * t;
    d[i + 2] += (rgb[2] - d[i + 2]) * t;
  });
}

/* ------------------------------------------------------------------ */
/* wall textures                                                       */
/* ------------------------------------------------------------------ */

/** Board-formed concrete: form-panel seams, tie-rod holes, rain streaks. */
function texConcrete(seed) {
  return surface(seed, ({ g, S, k, rnd, snap }) => {
    g.fillStyle = '#41454b';
    g.fillRect(0, 0, S, S);
    modulate(g, S, fbm(S, rnd, 2, 6, 0.6), 0.78, 1.12);
    // faint board grain from the formwork, one band per plank
    const plank = S / 8;
    for (let y = 0; y < S; y += plank) {
      g.fillStyle = `rgba(${rnd() < 0.5 ? '255,255,255' : '0,0,0'},${0.025 + rnd() * 0.03})`;
      g.fillRect(0, y, S, plank);
    }
    // panel seams every quarter, with a lit lower lip
    for (let y = S / 4; y < S; y += S / 4) grooveH(g, 0, y - k * 0.5, S, k, 'rgba(14,16,19,0.85)', 'rgba(120,126,134,0.25)');
    grooveV(g, 0, 0, S, k * 0.75, 'rgba(14,16,19,0.8)', 'rgba(120,126,134,0.2)');
    // tie-rod holes, a dark cone with a pale ring of patching mortar
    for (let ty = S / 8; ty < S; ty += S / 4) {
      for (let tx = S / 4; tx < S; tx += S / 2) {
        g.fillStyle = 'rgba(150,152,150,0.25)';
        g.beginPath();
        g.arc(tx, ty, k * 2.4, 0, Math.PI * 2);
        g.fill();
        const grd = g.createRadialGradient(tx, ty, 0, tx, ty, k * 1.6);
        grd.addColorStop(0, '#08090b');
        grd.addColorStop(1, 'rgba(20,22,25,0.6)');
        g.fillStyle = grd;
        g.beginPath();
        g.arc(tx, ty, k * 1.6, 0, Math.PI * 2);
        g.fill();
      }
    }
    // pitting: small air voids
    for (let i = 0; i < 260; i++) {
      const x = rnd() * S;
      const y = rnd() * S;
      g.fillStyle = `rgba(10,11,13,${0.3 + rnd() * 0.4})`;
      g.fillRect(x, y, 1 + rnd() * k * 0.6, 1 + rnd() * k * 0.5);
    }
    snap();
    // run-off streaks below every seam and tie hole
    for (let i = 0; i < 26; i++) {
      const x = rnd() * S;
      const y0 = (Math.floor(rnd() * 4) * S) / 4;
      const len = S * (0.08 + rnd() * 0.22);
      const grd = g.createLinearGradient(0, y0, 0, y0 + len);
      grd.addColorStop(0, `rgba(16,17,19,${0.18 + rnd() * 0.22})`);
      grd.addColorStop(1, 'rgba(16,17,19,0)');
      g.fillStyle = grd;
      g.fillRect(x, y0, k * (0.4 + rnd() * 1.6), len);
    }
    stains(g, S, rnd, 16, 'rgba(18,20,23,0.32)', k * 4, k * 14);
    stains(g, S, rnd, 6, 'rgba(110,112,108,0.14)', k * 3, k * 10);
    grain(g, S, rnd, 10);
  });
}

/** Honed marble cladding: warped veins, two slabs, fine grout joints. */
function texMarble(seed) {
  return surface(seed, ({ g, S, k, rnd, snap }) => {
    // joints: perimeter + mid-height, thin and dark
    const joints = () => {
      g.fillStyle = 'rgba(46,50,60,0.85)';
      g.fillRect(0, 0, S, k * 0.6);
      g.fillRect(0, 0, k * 0.6, S);
      g.fillRect(0, S / 2 - k * 0.3, S, k * 0.6);
      g.fillStyle = 'rgba(255,255,255,0.18)';
      g.fillRect(0, k * 0.6, S, 1);
      g.fillRect(0, S / 2 + k * 0.3, S, 1);
    };
    // Polished stone is flat: only the joints have relief, so they are
    // snapshotted on a blank slab before the veining goes on.
    g.fillStyle = '#b8bcc6';
    g.fillRect(0, 0, S, S);
    joints();
    snap();
    const base = g.createLinearGradient(0, 0, 0, S);
    base.addColorStop(0, '#cfd2da');
    base.addColorStop(1, '#a3a8b4');
    g.fillStyle = base;
    g.fillRect(0, 0, S, S);
    modulate(g, S, fbm(S, rnd, 2, 5, 0.5), 0.9, 1.05);
    tintBy(g, S, veinField(S, rnd, 1, 2, 0.8, 5), [104, 110, 126], 0.45);
    tintBy(g, S, veinField(S, rnd, 2, -1, 0.6, 26), [70, 76, 92], 0.7);
    tintBy(g, S, fbm(S, rnd, 4, 4, 0.5), [228, 230, 236], 0.25, 3);
    joints();
    stains(g, S, rnd, 5, 'rgba(120,112,96,0.08)', k * 6, k * 16);
    grain(g, S, rnd, 4);
  });
}

/** Vault plating: brushed steel, recessed plate, weld seams, domed rivets. */
function texVaultSteel(seed) {
  return surface(seed, ({ g, S, k, rnd, snap }) => {
    g.fillStyle = '#2d3540';
    g.fillRect(0, 0, S, S);
    // vertical brushing: per-column streaks
    for (let x = 0; x < S; x++) {
      g.fillStyle = `rgba(255,255,255,${rnd() * 0.06})`;
      g.fillRect(x, 0, 1, S);
    }
    modulate(g, S, fbm(S, rnd, 2, 4, 0.5), 0.88, 1.08);
    // outer frame and an inset plate, each bevelled
    const m = k * 4;
    g.fillStyle = 'rgba(8,10,14,0.92)';
    g.fillRect(m, m, S - 2 * m, S - 2 * m);
    g.fillStyle = 'rgba(170,184,200,0.22)';
    g.fillRect(m + k, S - m - k * 0.5, S - 2 * m - k, k * 0.5);
    g.fillRect(S - m - k * 0.5, m + k, k * 0.5, S - 2 * m - k);
    g.fillStyle = '#323b47';
    g.fillRect(m + k, m + k, S - 2 * m - 2 * k, S - 2 * m - 2 * k);
    for (let x = m + k; x < S - m - k; x++) {
      g.fillStyle = `rgba(255,255,255,${rnd() * 0.05})`;
      g.fillRect(x, m + k, 1, S - 2 * m - 2 * k);
    }
    // a horizontal weld bead across the plate
    for (let x = m + k; x < S - m - k; x += k * 0.75) {
      const grd = g.createRadialGradient(x, S / 2 - k * 0.3, 0, x, S / 2, k * 0.9);
      grd.addColorStop(0, '#7c8794');
      grd.addColorStop(1, '#232a33');
      g.fillStyle = grd;
      g.beginPath();
      g.ellipse(x, S / 2, k * 0.8, k * 0.65, 0, 0, Math.PI * 2);
      g.fill();
    }
    const r1 = m + k * 2.6;
    const r2 = S - r1;
    for (const [rx, ry] of [
      [r1, r1], [S / 2, r1], [r2, r1], [r1, r2], [S / 2, r2], [r2, r2],
      [r1, S / 2 - k * 4], [r2, S / 2 - k * 4], [r1, S / 2 + k * 4], [r2, S / 2 + k * 4],
    ]) rivet(g, rx, ry, k * 1.5);
    snap();
    // scuffs and handling marks: short bright scratches
    for (let i = 0; i < 70; i++) {
      const x = rnd() * S;
      const y = rnd() * S;
      const a = (rnd() - 0.5) * 0.8;
      const len = k * (1 + rnd() * 5);
      g.strokeStyle = `rgba(190,205,220,${0.05 + rnd() * 0.12})`;
      g.lineWidth = 0.7;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
      g.stroke();
    }
    // oil weeping from the rivets
    for (let i = 0; i < 10; i++) {
      const x = [r1, S / 2, r2][Math.floor(rnd() * 3)] + (rnd() - 0.5) * k;
      const y = rnd() < 0.5 ? r1 : S / 2 + k * 4;
      const grd = g.createLinearGradient(0, y, 0, y + k * 10);
      grd.addColorStop(0, 'rgba(10,9,8,0.35)');
      grd.addColorStop(1, 'rgba(10,9,8,0)');
      g.fillStyle = grd;
      g.fillRect(x - k * 0.4, y, k * 0.8, k * 10);
    }
    stains(g, S, rnd, 8, 'rgba(70,56,40,0.12)', k * 3, k * 9);
    grain(g, S, rnd, 6);
  });
}

/**
 * Back-office wall: striped wallpaper above a moulded chair rail, panelled
 * wainscot below, skirting at the floor. Every feature repeats horizontally
 * on a divisor of the tile so adjacent cells join up.
 */
function texOffice(seed) {
  return surface(seed, ({ g, S, k, rnd, snap }) => {
    const rail = S * 0.58;
    g.fillStyle = '#6f6a5a';
    g.fillRect(0, 0, S, rail);
    // paper stripes, 8 per tile
    for (let x = 0; x < S; x += S / 8) {
      g.fillStyle = 'rgba(255,248,220,0.05)';
      g.fillRect(x, 0, S / 16, rail);
      g.fillStyle = 'rgba(40,34,24,0.12)';
      g.fillRect(x + S / 16 - 1, 0, 1, rail);
    }
    // chair rail: a rounded moulding
    const rg = g.createLinearGradient(0, rail, 0, rail + k * 3);
    rg.addColorStop(0, '#8a7f66');
    rg.addColorStop(0.35, '#6a604c');
    rg.addColorStop(1, '#2e2920');
    g.fillStyle = rg;
    g.fillRect(0, rail, S, k * 3);
    // wainscot: two raised panels per tile
    const top = rail + k * 3;
    const skirt = S - k * 7;
    g.fillStyle = '#4c4436';
    g.fillRect(0, top, S, skirt - top);
    const pw = S / 2;
    for (let px = 0; px < S; px += pw) {
      bevelRect(g, px + k * 3, top + k * 3, pw - k * 6, skirt - top - k * 6,
        '#564d3d', 'rgba(150,136,104,0.45)', 'rgba(14,12,9,0.7)', k * 0.75);
    }
    // skirting
    g.fillStyle = '#2c2720';
    g.fillRect(0, skirt, S, S - skirt);
    g.fillStyle = 'rgba(160,146,116,0.35)';
    g.fillRect(0, skirt, S, k * 0.5);
    snap();
    modulate(g, S, fbm(S, rnd, 2, 5, 0.55), 0.82, 1.08);
    // scuffs low on the wall from chairs and trolleys
    for (let i = 0; i < 40; i++) {
      const x = rnd() * S;
      const y = skirt - k * (2 + rnd() * 18);
      g.fillStyle = `rgba(20,16,12,${0.08 + rnd() * 0.15})`;
      g.fillRect(x, y, k * (2 + rnd() * 8), k * (0.3 + rnd() * 0.6));
    }
    // nicotine bloom under the ceiling
    const yel = g.createLinearGradient(0, 0, 0, S * 0.25);
    yel.addColorStop(0, 'rgba(90,70,30,0.22)');
    yel.addColorStop(1, 'rgba(90,70,30,0)');
    g.fillStyle = yel;
    g.fillRect(0, 0, S, S * 0.25);
    stains(g, S, rnd, 8, 'rgba(36,30,22,0.25)', k * 4, k * 12);
    grain(g, S, rnd, 7);
  });
}

/**
 * Server rack: cage rails either side, then a column of mixed 1U/2U/4U kit —
 * vented blanks, drive sleds, switches. LEDs are placed on a 4 px grid so they
 * survive the box filter down to 64 px for Retro.
 */
function texServerRack(seed) {
  return surface(seed, ({ g, S, k, rnd, snap }) => {
    g.fillStyle = '#0d1014';
    g.fillRect(0, 0, S, S);
    const u = k * 2; // one rack unit, 8 px at 256
    const x0 = k * 5;
    const x1 = S - k * 5;
    // rails with square cage-nut holes
    for (const rx of [k, S - k * 4]) {
      bevelRect(g, rx, 0, k * 3, S, '#2a313b', 'rgba(170,185,200,0.25)', 'rgba(0,0,0,0.6)', k * 0.5);
      for (let y = u * 0.5; y < S; y += u) {
        g.fillStyle = '#050608';
        g.fillRect(rx + k, y - k * 0.4, k, k * 0.8);
      }
    }
    const led = (x, y, col) => {
      const lx = Math.round(x / 4) * 4;
      const ly = Math.round(y / 4) * 4;
      g.fillStyle = col;
      g.fillRect(lx, ly, 4, 4);
    };
    const pick = () => {
      const r = rnd();
      return r < 0.66 ? '#39e07a' : r < 0.84 ? '#39a8e0' : '#e0a13a';
    };
    let y = k;
    while (y < S - u) {
      const r = rnd();
      const units = r < 0.45 ? 1 : r < 0.8 ? 2 : 4;
      const h = Math.min(units * u, S - k - y);
      if (h < u) break;
      bevelRect(g, x0, y, x1 - x0, h - 1, '#1b2027', 'rgba(150,165,180,0.28)', 'rgba(0,0,0,0.7)', k * 0.4);
      // ears with thumbscrews
      rivet(g, x0 + k * 1.5, y + h / 2, k * 0.7);
      rivet(g, x1 - k * 1.5, y + h / 2, k * 0.7);
      if (units === 2 && rnd() < 0.7) {
        // drive sleds
        const n = 8;
        const sw = (x1 - x0 - k * 8) / n;
        for (let i = 0; i < n; i++) {
          const sx = x0 + k * 4 + i * sw;
          bevelRect(g, sx + 1, y + k * 0.8, sw - 2, h - k * 1.8, '#11151a', 'rgba(140,150,165,0.25)', 'rgba(0,0,0,0.8)', 1);
          for (let vy = y + k * 1.6; vy < y + h - k * 2; vy += k * 0.8) {
            g.fillStyle = 'rgba(0,0,0,0.7)';
            g.fillRect(sx + k * 0.8, vy, sw - k * 2.4, k * 0.35);
          }
          if (rnd() < 0.85) led(sx + sw - k * 1.6, y + h - k * 2, rnd() < 0.8 ? '#39e07a' : '#e0a13a');
        }
      } else {
        // perforated vent field
        for (let vy = y + k; vy < y + h - k; vy += k) {
          for (let vx = x0 + k * 4 + ((vy / k) % 2) * k * 0.5; vx < x1 - k * 12; vx += k) {
            g.fillStyle = 'rgba(0,0,0,0.75)';
            g.beginPath();
            g.arc(vx, vy + k * 0.3, k * 0.32, 0, Math.PI * 2);
            g.fill();
          }
        }
        // handle
        g.fillStyle = '#3a434e';
        g.fillRect(x1 - k * 10, y + h * 0.25, k * 0.7, h * 0.5);
        // status cluster
        led(x1 - k * 7, y + h / 2 - 2, pick());
        if (rnd() < 0.6) led(x1 - k * 5, y + h / 2 - 2, pick());
        if (units >= 2 && rnd() < 0.5) led(x1 - k * 7, y + h / 2 + 2, pick());
      }
      y += h;
    }
    snap();
    stains(g, S, rnd, 6, 'rgba(40,46,54,0.18)', k * 4, k * 12);
    grain(g, S, rnd, 4);
  });
}

/**
 * Old London-stock brick: 3:1 bricks in running bond with chamfered faces,
 * recessed and gritty mortar, then soot and a salt bloom low down.
 */
function texBrick(seed) {
  return surface(seed, ({ g, S, k, rnd, snap }) => {
    const rows = 12;
    const bh = S / rows;
    const bw = S / 4;
    const mortar = k * 0.9;
    g.fillStyle = '#2b2622';
    g.fillRect(0, 0, S, S);
    // gritty mortar
    for (let i = 0; i < 1800; i++) {
      g.fillStyle = `rgba(${rnd() < 0.5 ? '80,72,64' : '14,12,10'},${0.3 + rnd() * 0.4})`;
      g.fillRect(rnd() * S, rnd() * S, 1.5, 1.5);
    }
    const face = fbm(S, rnd, 8, 3, 0.5);
    const bricks = [];
    for (let row = 0; row < rows; row++) {
      const y = row * bh;
      const off = row % 2 ? -bw / 2 : 0;
      for (let x = off; x < S; x += bw) {
        const hue = rnd();
        const shade = 0.7 + rnd() * 0.45;
        const base = hue < 0.15 ? [70, 58, 52] : hue < 0.3 ? [104, 64, 44] : [92, 56, 44];
        bricks.push([x, y, base.map((c) => Math.round(c * shade))]);
      }
    }
    wrapped(g, S, () => {
      for (const [x, y, c] of bricks) {
        bevelRect(g, x + mortar / 2, y + mortar / 2, bw - mortar, bh - mortar,
          `rgb(${c[0]},${c[1]},${c[2]})`, 'rgba(255,220,190,0.16)', 'rgba(10,6,4,0.45)', k * 0.6);
      }
    });
    // pitted brick faces: modulate only where the face is, by luminance
    shade(g, S, (d, i) => {
      if (d[i] > 48) {
        const m = 0.86 + face[i >> 2] * 0.26;
        d[i] = clamp255(d[i] * m);
        d[i + 1] = clamp255(d[i + 1] * m);
        d[i + 2] = clamp255(d[i + 2] * m);
      }
    });
    // chipped corners
    for (let i = 0; i < 30; i++) {
      const [x, y] = bricks[Math.floor(rnd() * bricks.length)];
      const cx = x + (rnd() < 0.5 ? mortar : bw - mortar - k * 2);
      const cy = y + (rnd() < 0.5 ? mortar : bh - mortar - k * 1.5);
      wrapped(g, S, () => {
        g.fillStyle = 'rgba(30,24,20,0.85)';
        g.beginPath();
        g.ellipse(cx + k, cy + k * 0.7, k * (0.7 + rnd()), k * 0.6, rnd(), 0, Math.PI * 2);
        g.fill();
      });
    }
    snap();
    modulate(g, S, fbm(S, rnd, 2, 5, 0.6), 0.7, 1.08);
    // efflorescence: salt creeping up from the floor
    const salt = fbm(S, rnd, 4, 4, 0.55);
    shade(g, S, (d, i, x, y) => {
      const t = Math.max(0, salt[i >> 2] - 0.45) * 1.6 * smooth(Math.max(0, (y / S - 0.55) / 0.45));
      d[i] += (176 - d[i]) * t * 0.55;
      d[i + 1] += (170 - d[i + 1]) * t * 0.55;
      d[i + 2] += (160 - d[i + 2]) * t * 0.55;
    });
    stains(g, S, rnd, 10, 'rgba(12,10,9,0.35)', k * 5, k * 14);
    grain(g, S, rnd, 8);
  });
}

/** Partition glazing: anodised frame, transom bar, dust film and reflections. */
function texGlass(seed) {
  return surface(seed, ({ g, S, k, rnd, snap }) => {
    const grd = g.createLinearGradient(0, 0, S, S);
    grd.addColorStop(0, '#142130');
    grd.addColorStop(0.5, '#233649');
    grd.addColorStop(1, '#0e1822');
    g.fillStyle = grd;
    g.fillRect(0, 0, S, S);
    // a dim hint of the room behind
    modulate(g, S, fbm(S, rnd, 2, 3, 0.5), 0.8, 1.1);
    // frame + transom
    const f = k * 3;
    const frame = (x, y, w, h) => bevelRect(g, x, y, w, h, '#5a6470', 'rgba(220,230,240,0.35)', 'rgba(10,14,18,0.7)', k * 0.6);
    frame(0, 0, S, f);
    frame(0, S - f * 1.6, S, f * 1.6);
    frame(0, 0, f, S);
    frame(S - f, 0, f, S);
    frame(0, S * 0.3, S, f * 0.8);
    // gasket
    g.fillStyle = '#0a0c0f';
    g.fillRect(f, f, S - 2 * f, k * 0.5);
    g.fillRect(f, S * 0.3 + f * 0.8, S - 2 * f, k * 0.5);
    snap();
    // reflections: two broad diagonal sheens and a thin one
    g.save();
    g.beginPath();
    g.rect(f, f, S - 2 * f, S - f * 2.6);
    g.clip();
    for (const [o, w, a] of [[0.15, k * 9, 0.13], [0.45, k * 3, 0.1], [0.75, k * 1, 0.18]]) {
      g.strokeStyle = `rgba(185,215,240,${a})`;
      g.lineWidth = w;
      g.beginPath();
      g.moveTo(S * o - S * 0.2, S * 1.1);
      g.lineTo(S * o + S * 0.7, -S * 0.1);
      g.stroke();
    }
    g.restore();
    // dust and finger smudges at hand height
    tintBy(g, S, fbm(S, rnd, 4, 4, 0.6), [120, 130, 138], 0.12, 2);
    stains(g, S, rnd, 8, 'rgba(160,175,190,0.06)', k * 2, k * 5);
    grain(g, S, rnd, 3);
  });
}

/**
 * Security door: brushed slab in a frame, recessed panels, wired-glass vision
 * panel, push plate, kick plate with hazard banding, butt hinges.
 */
function texSecurityDoor(seed) {
  return surface(seed, ({ g, S, k, rnd, snap }) => {
    g.fillStyle = '#3b4450';
    g.fillRect(0, 0, S, S);
    for (let x = 0; x < S; x++) {
      g.fillStyle = `rgba(255,255,255,${rnd() * 0.05})`;
      g.fillRect(x, 0, 1, S);
    }
    // frame
    const f = k * 3;
    bevelRect(g, 0, 0, S, S, 'rgba(0,0,0,0)', 'rgba(190,200,215,0.25)', 'rgba(5,7,10,0.7)', k * 0.6);
    g.fillStyle = 'rgba(8,10,13,0.8)';
    g.fillRect(f, f, S - 2 * f, k * 0.6);
    g.fillRect(f, f, k * 0.6, S - 2 * f);
    // lower recessed panel
    bevelRect(g, k * 9, S * 0.5, S - k * 18, S * 0.3, '#353e49', 'rgba(5,7,10,0.6)', 'rgba(190,200,215,0.22)', k * 0.7);
    // vision panel: wired glass in a steel bead
    const vx = S * 0.3;
    const vy = S * 0.12;
    const vw = S * 0.4;
    const vh = S * 0.28;
    bevelRect(g, vx - k * 1.2, vy - k * 1.2, vw + k * 2.4, vh + k * 2.4, '#6f7a87', 'rgba(230,235,240,0.35)', 'rgba(5,7,10,0.6)', k * 0.6);
    const gl = g.createLinearGradient(vx, vy, vx + vw, vy + vh);
    gl.addColorStop(0, '#0c141c');
    gl.addColorStop(1, '#16222e');
    g.fillStyle = gl;
    g.fillRect(vx, vy, vw, vh);
    g.save();
    g.beginPath();
    g.rect(vx, vy, vw, vh);
    g.clip();
    g.strokeStyle = 'rgba(150,170,190,0.3)';
    g.lineWidth = 0.8;
    for (let i = -vh; i < vw + vh; i += k * 2.2) {
      g.beginPath();
      g.moveTo(vx + i, vy);
      g.lineTo(vx + i + vh, vy + vh);
      g.moveTo(vx + i, vy + vh);
      g.lineTo(vx + i + vh, vy);
      g.stroke();
    }
    g.strokeStyle = 'rgba(190,215,240,0.12)';
    g.lineWidth = k * 3;
    g.beginPath();
    g.moveTo(vx, vy + vh * 0.9);
    g.lineTo(vx + vw * 0.6, vy);
    g.stroke();
    g.restore();
    // push plate + lever
    bevelRect(g, S * 0.74, S * 0.42, k * 4, k * 12, '#8b96a2', 'rgba(255,255,255,0.35)', 'rgba(0,0,0,0.5)', k * 0.5);
    g.fillStyle = '#a7b1bc';
    g.fillRect(S * 0.66, S * 0.47, k * 7, k * 1.5);
    // hinges
    for (const hy of [S * 0.15, S * 0.5, S * 0.82]) {
      bevelRect(g, f - k, hy, k * 2.5, k * 7, '#59636f', 'rgba(220,230,240,0.3)', 'rgba(0,0,0,0.6)', k * 0.4);
    }
    // kick plate with hazard banding
    const ky = S - k * 13;
    g.save();
    g.beginPath();
    g.rect(f, ky, S - 2 * f, k * 10);
    g.clip();
    g.fillStyle = '#16181c';
    g.fillRect(f, ky, S - 2 * f, k * 10);
    for (let i = -S; i < S * 2; i += k * 8) {
      g.fillStyle = '#c9a227';
      g.beginPath();
      g.moveTo(i, ky + k * 10);
      g.lineTo(i + k * 4, ky);
      g.lineTo(i + k * 8, ky);
      g.lineTo(i + k * 4, ky + k * 10);
      g.closePath();
      g.fill();
    }
    g.restore();
    bevelRect(g, f, ky, S - 2 * f, k * 10, 'rgba(0,0,0,0)', 'rgba(255,255,255,0.18)', 'rgba(0,0,0,0.5)', k * 0.5);
    for (let x = f + k * 3; x < S - f; x += S / 8) rivet(g, x, ky + k * 5, k * 0.7);
    snap();
    // wear: paint worn through on the hazard edge and round the handle
    stains(g, S, rnd, 10, 'rgba(20,18,16,0.22)', k * 3, k * 9);
    for (let i = 0; i < 40; i++) {
      const x = S * 0.6 + rnd() * S * 0.3;
      const y = S * 0.38 + rnd() * S * 0.22;
      g.strokeStyle = `rgba(200,210,220,${0.06 + rnd() * 0.12})`;
      g.lineWidth = 0.7;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + (rnd() - 0.5) * k * 6, y + (rnd() - 0.5) * k * 2);
      g.stroke();
    }
    grain(g, S, rnd, 6);
  });
}

/* ------------------------------------------------------------------ */
/* floor + ceiling textures — these tile in both directions            */
/* ------------------------------------------------------------------ */

/** Lobby floor: 2×2 polished slabs in two stones, each with its own veining. */
function texFloorMarble(seed) {
  return surface(seed, ({ g, S, k, rnd, snap }) => {
    const half = S / 2;
    const gw = k * 0.8;
    const grout = () => {
      g.fillStyle = '#26292f';
      for (const p of [0, half]) {
        g.fillRect(p - gw / 2, 0, gw, S);
        g.fillRect(0, p - gw / 2, S, gw);
      }
      g.fillRect(S - gw / 2, 0, gw / 2, S);
      g.fillRect(0, S - gw / 2, S, gw / 2);
    };
    // Relief is the grout alone; the veins are under the polish.
    g.fillStyle = '#9aa0ac';
    g.fillRect(0, 0, S, S);
    grout();
    snap();
    const light = veinField(S, rnd, 2, 2, 0.7, 14);
    const dark = veinField(S, rnd, -2, 2, 0.8, 9);
    const cloud = fbm(S, rnd, 4, 5, 0.55);
    shade(g, S, (d, i, x, y) => {
      const j = i >> 2;
      const isLight = (Math.floor(x / half) + Math.floor(y / half)) % 2 === 1;
      const c = cloud[j];
      if (isLight) {
        const v = light[j];
        d[i] = 196 + c * 22 - v * 92;
        d[i + 1] = 198 + c * 22 - v * 88;
        d[i + 2] = 206 + c * 20 - v * 78;
      } else {
        const v = dark[j];
        d[i] = 62 + c * 28 + v * 90;
        d[i + 1] = 68 + c * 28 + v * 88;
        d[i + 2] = 82 + c * 28 + v * 82;
      }
      d[i + 3] = 255;
    });
    grout();
    // traffic dulling — scuffs live on the polish, not in the relief
    stains(g, S, rnd, 12, 'rgba(50,46,40,0.08)', k * 6, k * 18);
    grain(g, S, rnd, 3);
  });
}

/** Warehouse slab: power-trowelled, saw-cut joints, aggregate, cracks, oil. */
function texFloorConcrete(seed) {
  return surface(seed, ({ g, S, k, rnd, snap }) => {
    g.fillStyle = '#383c42';
    g.fillRect(0, 0, S, S);
    modulate(g, S, fbm(S, rnd, 2, 6, 0.6), 0.74, 1.14);
    // exposed aggregate
    const specks = [];
    for (let i = 0; i < 700; i++) specks.push([rnd() * S, rnd() * S, 0.5 + rnd() * k * 0.45, rnd()]);
    wrapped(g, S, () => {
      for (const [x, y, r, c] of specks) {
        g.fillStyle = c < 0.5 ? `rgba(120,122,124,${0.2 + c * 0.4})` : `rgba(14,15,17,${0.2 + (c - 0.5) * 0.6})`;
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
      }
    });
    // saw-cut control joint around the tile, centred on the border so it
    // survives the per-cell mirroring on every edge
    const cut = k * 0.8;
    g.fillStyle = 'rgba(8,9,11,0.9)';
    g.fillRect(0, 0, S, cut / 2);
    g.fillRect(0, S - cut / 2, S, cut / 2);
    g.fillRect(0, 0, cut / 2, S);
    g.fillRect(S - cut / 2, 0, cut / 2, S);
    for (let i = 0; i < 3; i++) crack(g, S, rnd, rnd() * S, rnd() * S, 14 + rnd() * 18, 'rgba(8,9,11,0.75)', 0.9);
    snap();
    // tyre marks and oil
    stains(g, S, rnd, 7, 'rgba(10,10,9,0.45)', k * 3, k * 9);
    stains(g, S, rnd, 14, 'rgba(22,24,27,0.3)', k * 6, k * 18);
    grain(g, S, rnd, 9);
  });
}

/** Plant-room bar grating: bearing bars, lower cross rods, black void below. */
function texFloorGrate(seed) {
  return surface(seed, ({ g, S, k, rnd, snap }) => {
    const pitch = S / 8;
    // the void: not quite black, a pipe glimpsed below
    g.fillStyle = '#07080a';
    g.fillRect(0, 0, S, S);
    const pipe = g.createLinearGradient(0, S * 0.3, 0, S * 0.5);
    pipe.addColorStop(0, 'rgba(40,44,50,0)');
    pipe.addColorStop(0.5, 'rgba(40,44,50,0.55)');
    pipe.addColorStop(1, 'rgba(40,44,50,0)');
    g.fillStyle = pipe;
    g.fillRect(0, S * 0.3, S, S * 0.2);
    // cross rods (lower, darker, round)
    for (let y = 0; y <= S; y += pitch) {
      const rg = g.createLinearGradient(0, y - k * 1.1, 0, y + k * 1.1);
      rg.addColorStop(0, '#20252c');
      rg.addColorStop(0.45, '#4a535f');
      rg.addColorStop(1, '#181c21');
      g.fillStyle = rg;
      g.fillRect(0, y - k * 1.1, S, k * 2.2);
    }
    // bearing bars (top surface, flat and worn bright)
    for (let x = 0; x < S; x += pitch) {
      const bw = k * 2.6;
      const bg = g.createLinearGradient(x - bw / 2, 0, x + bw / 2, 0);
      bg.addColorStop(0, '#2a3038');
      bg.addColorStop(0.25, '#6a7480');
      bg.addColorStop(0.75, '#58626e');
      bg.addColorStop(1, '#1e2329');
      g.fillStyle = bg;
      g.fillRect(x - bw / 2, 0, bw, S);
      if (x === 0) {
        g.fillStyle = bg;
        g.save();
        g.translate(S, 0);
        g.fillRect(-bw / 2, 0, bw, S);
        g.restore();
      }
    }
    // serrations on the bar tops
    for (let x = 0; x <= S; x += pitch) {
      for (let y = 0; y < S; y += k * 1.5) {
        g.fillStyle = 'rgba(0,0,0,0.35)';
        g.fillRect(x - k * 0.9, y, k * 1.8, k * 0.4);
      }
    }
    snap();
    // rust in the joints, polish on the walking line
    const rust = fbm(S, rnd, 4, 4, 0.55);
    shade(g, S, (d, i) => {
      const t = Math.max(0, rust[i >> 2] - 0.5) * 1.4;
      if (d[i] > 20) {
        d[i] += (96 - d[i]) * t;
        d[i + 1] += (58 - d[i + 1]) * t;
        d[i + 2] += (34 - d[i + 2]) * t;
      }
    });
    stains(g, S, rnd, 8, 'rgba(6,6,6,0.4)', k * 4, k * 12);
    grain(g, S, rnd, 7);
  });
}

/** Commercial carpet tiles laid quarter-turned, with a worn traffic lane. */
function texFloorCarpet(seed) {
  return surface(seed, ({ g, S, k, rnd, snap }) => {
    const half = S / 2;
    const fibre = fbm(S, rnd, 32, 2, 0.6);
    shade(g, S, (d, i, x, y) => {
      const j = i >> 2;
      // pile direction alternates per tile, which reads as a sheen checker
      const across = (Math.floor(x / half) + Math.floor(y / half)) % 2 === 0;
      const rib = across ? Math.sin((y / S) * Math.PI * 2 * 64) : Math.sin((x / S) * Math.PI * 2 * 64);
      const v = 0.78 + fibre[j] * 0.3 + rib * 0.07 + (rnd() - 0.5) * 0.16 + (across ? 0.04 : -0.02);
      d[i] = 52 * v;
      d[i + 1] = 49 * v;
      d[i + 2] = 46 * v;
      // a cool fleck in the yarn
      if (rnd() < 0.05) {
        d[i] *= 0.8;
        d[i + 1] *= 0.92;
        d[i + 2] *= 1.25;
      }
      d[i + 3] = 255;
    });
    // tile seams
    g.fillStyle = 'rgba(10,9,8,0.55)';
    for (const p of [0, half]) {
      g.fillRect(p, 0, 1, S);
      g.fillRect(0, p, S, 1);
    }
    snap();
    // traffic lane: crushed pile is lighter and flatter
    const lane = fbm(S, rnd, 2, 4, 0.5);
    tintBy(g, S, lane, [92, 86, 78], 0.22, 2);
    stains(g, S, rnd, 6, 'rgba(14,12,10,0.25)', k * 4, k * 10);
  });
}

/** Suspended ceiling: fissured mineral tiles on an exposed T-bar grid. */
function texCeilPanel(seed) {
  return surface(seed, ({ g, S, k, rnd, snap }) => {
    const half = S / 2;
    g.fillStyle = '#44474c';
    g.fillRect(0, 0, S, S);
    modulate(g, S, fbm(S, rnd, 4, 4, 0.5), 0.9, 1.06);
    // fissures: short worm-like pits
    const worms = [];
    for (let i = 0; i < 420; i++) {
      worms.push([rnd() * S, rnd() * S, rnd() * Math.PI, k * (0.6 + rnd() * 1.8)]);
    }
    wrapped(g, S, () => {
      g.lineCap = 'round';
      for (const [x, y, a, l] of worms) {
        g.strokeStyle = 'rgba(16,17,20,0.6)';
        g.lineWidth = 0.9;
        g.beginPath();
        g.moveTo(x, y);
        g.quadraticCurveTo(x + Math.cos(a + 1) * l * 0.5, y + Math.sin(a + 1) * l * 0.5, x + Math.cos(a) * l, y + Math.sin(a) * l);
        g.stroke();
      }
    });
    // tile bevel against the grid
    for (let ty = 0; ty < 2; ty++) {
      for (let tx = 0; tx < 2; tx++) {
        bevelRect(g, tx * half + k * 1.5, ty * half + k * 1.5, half - k * 3, half - k * 3,
          'rgba(0,0,0,0)', 'rgba(0,0,0,0.35)', 'rgba(140,144,150,0.18)', k * 0.8);
      }
    }
    // T-bar grid, wrapping
    const tb = k * 1.5;
    const bar = (x, y, w, h) => bevelRect(g, x, y, w, h, '#6b6f75', 'rgba(220,224,230,0.4)', 'rgba(10,11,13,0.6)', k * 0.35);
    for (const p of [0, half, S]) {
      bar(p - tb, 0, tb * 2, S);
      bar(0, p - tb, S, tb * 2);
    }
    snap();
    // water damage rings, kept soft so the repeat does not jump out
    stains(g, S, rnd, 5, 'rgba(70,58,36,0.16)', k * 6, k * 14);
    stains(g, S, rnd, 10, 'rgba(14,15,17,0.2)', k * 3, k * 10);
    grain(g, S, rnd, 6);
  });
}

/** Back-of-house soffit: board-marked slab with conduit and a cable tray. */
function texCeilConcrete(seed) {
  return surface(seed, ({ g, S, k, rnd, snap }) => {
    g.fillStyle = '#2d3035';
    g.fillRect(0, 0, S, S);
    modulate(g, S, fbm(S, rnd, 2, 5, 0.6), 0.78, 1.12);
    // shutter-board imprint: planks across x with grain lines
    for (let y = 0; y < S; y += S / 8) {
      g.fillStyle = `rgba(${rnd() < 0.5 ? '255,255,255' : '0,0,0'},${0.03 + rnd() * 0.04})`;
      g.fillRect(0, y, S, S / 8);
      g.fillStyle = 'rgba(10,11,13,0.5)';
      g.fillRect(0, y, S, 1);
      for (let i = 0; i < 4; i++) {
        g.fillStyle = 'rgba(10,11,13,0.12)';
        g.fillRect(0, y + rnd() * (S / 8), S, 1);
      }
    }
    // conduit pair: cylinders with a specular stripe
    const pipe = (y, r, base) => {
      const pg = g.createLinearGradient(0, y - r, 0, y + r);
      pg.addColorStop(0, '#0d0f12');
      pg.addColorStop(0.3, base);
      pg.addColorStop(0.42, '#9aa3ad');
      pg.addColorStop(0.55, base);
      pg.addColorStop(1, '#0b0d10');
      g.fillStyle = pg;
      g.fillRect(0, y - r, S, r * 2);
      // contact shadow on the slab
      g.fillStyle = 'rgba(0,0,0,0.35)';
      g.fillRect(0, y + r, S, k * 0.8);
    };
    pipe(S * 0.28, k * 2.6, '#4b535d');
    pipe(S * 0.38, k * 1.6, '#3f464f');
    // saddle clamps, twice per tile so neighbours line up
    for (const cx of [S * 0.25, S * 0.75]) {
      for (const [y, r] of [[S * 0.28, k * 2.6], [S * 0.38, k * 1.6]]) {
        bevelRect(g, cx - k, y - r - k * 0.6, k * 2, r * 2 + k * 1.2, '#59626d', 'rgba(220,230,240,0.3)', 'rgba(0,0,0,0.5)', k * 0.4);
      }
    }
    // cable tray: perforated channel
    const ty = S * 0.7;
    bevelRect(g, 0, ty, S, k * 9, '#353b43', 'rgba(200,210,220,0.22)', 'rgba(0,0,0,0.55)', k * 0.6);
    for (let x = k * 2; x < S; x += k * 4) {
      g.fillStyle = '#121418';
      g.fillRect(x, ty + k * 3, k * 2, k * 3);
    }
    snap();
    stains(g, S, rnd, 12, 'rgba(10,11,13,0.35)', k * 4, k * 14);
    grain(g, S, rnd, 8);
  });
}

/* ------------------------------------------------------------------ */
/* sprites                                                             */
/* ------------------------------------------------------------------ */

/**
 * The Warden. An original design built to read at a glance in the dark and
 * to be unlike anything friendly:
 *
 *  - far too tall and far too thin, with arms that hang past the knee;
 *  - a long greatcoat whose hem has rotted into ragged strips — never a cape;
 *  - a high stiff collar and a deep hood around a smooth, featureless mask;
 *  - one vertical slit of three stacked lenses instead of eyes.
 *
 * The silhouette carries it: at corridor distance the player should see a
 * hunched column with a vertical line of light, and nothing to feel safe about.
 * `pose` drives coat flare, stride, crouch and reach, so one painter covers
 * every frame.
 */
function drawPredator(g, w, h, pose, rnd) {
  const cx = w / 2;
  const flare = pose.coat; // 0 = hanging, 1+ = blown open
  const stride = pose.stride || 0;
  const crouch = pose.crouch || 0;
  const reach = pose.arms || 0;
  const lean = pose.lean || 0;

  g.clearRect(0, 0, w, h);
  g.save();
  g.imageSmoothingEnabled = true;

  const drop = crouch * h * 0.17;
  const shoulderY = h * 0.2 + drop;
  const hemY = h * 0.86 + drop * 0.25;

  // --- legs: thin, and mostly lost behind the coat strips -------------
  g.fillStyle = '#060608';
  const legTop = h * 0.6 + drop * 0.6;
  const legLen = h * 0.995 - legTop;
  for (const s of [-1, 1]) {
    const off = s * w * 0.055 + s * stride * w * 0.05;
    g.beginPath();
    g.moveTo(cx + off - w * 0.03, legTop);
    g.lineTo(cx + off + w * 0.03, legTop);
    g.lineTo(cx + off + w * 0.022 + s * crouch * w * 0.06, legTop + legLen);
    g.lineTo(cx + off - w * 0.05 + s * crouch * w * 0.06, legTop + legLen);
    g.closePath();
    g.fill();
  }

  g.translate(lean * w * 0.06, 0);

  // --- greatcoat ------------------------------------------------------
  // A-line from narrow, hunched shoulders. The hem is cut into strips of
  // uneven length that fan apart as the coat flares.
  const shW = w * 0.17;
  const hemHalf = w * (0.2 + flare * 0.2);
  const strips = 7;
  const coat = g.createLinearGradient(cx - hemHalf, 0, cx + hemHalf, 0);
  coat.addColorStop(0, '#09080a');
  coat.addColorStop(0.55, '#100e10');
  coat.addColorStop(1, '#070608');
  g.fillStyle = coat;
  g.beginPath();
  g.moveTo(cx - shW, shoulderY);
  g.quadraticCurveTo(cx - shW * 1.1, h * 0.45 + drop, cx - hemHalf, hemY - h * 0.08);
  for (let i = 0; i <= strips; i++) {
    const u = i / strips;
    const x = cx - hemHalf + u * hemHalf * 2;
    if (i < strips) {
      const len = h * (0.05 + rnd() * 0.09) * (1 + flare * 0.35);
      const tipX = x + (hemHalf * 2) / strips * 0.5 + (u - 0.5) * flare * w * 0.12;
      g.lineTo(x, hemY - h * 0.02);
      g.lineTo(tipX, hemY + len - flare * h * 0.06);
    }
  }
  g.lineTo(cx + hemHalf, hemY - h * 0.08);
  g.quadraticCurveTo(cx + shW * 1.1, h * 0.45 + drop, cx + shW, shoulderY);
  g.closePath();
  g.fill();

  // Seam and fold lines, just enough to read as cloth up close.
  g.strokeStyle = 'rgba(52,46,50,0.55)';
  g.lineWidth = 1;
  for (const f of [-0.42, -0.12, 0.2, 0.47]) {
    g.beginPath();
    g.moveTo(cx + f * shW, shoulderY + h * 0.08);
    g.quadraticCurveTo(cx + f * shW * 1.6, h * 0.6 + drop, cx + f * hemHalf * 1.1, hemY);
    g.stroke();
  }
  // Belt of straps across the waist.
  g.fillStyle = 'rgba(30,26,28,0.95)';
  g.fillRect(cx - shW * 1.02, h * 0.5 + drop * 0.8, shW * 2.04, h * 0.018);
  g.fillStyle = 'rgba(92,84,80,0.6)';
  g.fillRect(cx - w * 0.015, h * 0.5 + drop * 0.8, w * 0.03, h * 0.018);

  // --- arms: too long, ending in long fingers --------------------------
  const armLen = h * (0.5 - crouch * 0.08);
  for (const s of [-1, 1]) {
    const sx = cx + s * shW * 0.95;
    const sy = shoulderY + h * 0.02;
    // Angle from straight down: hanging at rest, flung outward when reaching.
    const ang = s * (0.07 + reach * 1.05 + Math.max(0, stride * s) * 0.05);
    const ex = sx + Math.sin(ang) * armLen;
    const ey = sy + Math.cos(ang) * armLen;
    g.strokeStyle = '#08070a';
    g.lineCap = 'round';
    g.lineWidth = w * 0.06;
    g.beginPath();
    g.moveTo(sx, sy);
    g.quadraticCurveTo(sx + Math.sin(ang) * armLen * 0.5 + s * w * 0.03, sy + Math.cos(ang) * armLen * 0.5, ex, ey);
    g.stroke();
    // fingers
    g.lineWidth = 1.3;
    g.strokeStyle = '#0c0b0e';
    for (let k = -1; k <= 1; k++) {
      const fa = ang + k * 0.16;
      g.beginPath();
      g.moveTo(ex, ey);
      g.lineTo(ex + Math.sin(fa) * h * 0.06, ey + Math.cos(fa) * h * 0.06);
      g.stroke();
    }
  }

  // --- collar + hood ---------------------------------------------------
  // A stiff collar stands up either side of the hood. It is lower than the
  // crown of the head and flat-topped: nothing about it reads as ears.
  const headY = h * 0.115 + drop;
  g.fillStyle = '#0b0a0c';
  g.beginPath();
  g.moveTo(cx - shW * 1.05, shoulderY + h * 0.01);
  g.lineTo(cx - w * 0.15, headY + h * 0.035);
  g.lineTo(cx - w * 0.07, headY + h * 0.055);
  g.lineTo(cx + w * 0.07, headY + h * 0.055);
  g.lineTo(cx + w * 0.15, headY + h * 0.035);
  g.lineTo(cx + shW * 1.05, shoulderY + h * 0.01);
  g.closePath();
  g.fill();

  // hood: a tall rounded point, tipped slightly forward
  g.fillStyle = '#0d0b0e';
  g.beginPath();
  g.moveTo(cx - w * 0.1, headY + h * 0.07);
  g.quadraticCurveTo(cx - w * 0.115, headY - h * 0.05, cx + w * 0.015, headY - h * 0.075);
  g.quadraticCurveTo(cx + w * 0.11, headY - h * 0.04, cx + w * 0.1, headY + h * 0.07);
  g.closePath();
  g.fill();

  // mask: a pale, smooth oval set deep in the hood
  const maskY = headY + h * 0.012;
  const mg = g.createLinearGradient(cx - w * 0.06, 0, cx + w * 0.06, 0);
  mg.addColorStop(0, 'rgba(70,66,70,0.9)');
  mg.addColorStop(0.5, 'rgba(122,116,118,0.95)');
  mg.addColorStop(1, 'rgba(58,54,60,0.9)');
  g.fillStyle = mg;
  g.beginPath();
  g.ellipse(cx, maskY, w * 0.052, h * 0.042, 0, 0, Math.PI * 2);
  g.fill();
  // hood shadow over the top of the mask
  g.fillStyle = 'rgba(8,7,10,0.75)';
  g.beginPath();
  g.ellipse(cx, maskY - h * 0.03, w * 0.07, h * 0.022, 0, 0, Math.PI * 2);
  g.fill();

  // --- the lens: three stacked lights in a vertical slit ---------------
  // The only bright thing on the model; it is what the player learns to fear.
  g.fillStyle = '#050407';
  g.fillRect(cx - w * 0.009, maskY - h * 0.03, w * 0.018, h * 0.062);
  // A tall, narrow halo around the slit, then three hard points. Kept small:
  // a round bloom swallows the head and the shape stops reading.
  g.save();
  g.translate(cx, maskY);
  g.scale(0.28, 1);
  const halo = g.createRadialGradient(0, 0, 0, 0, 0, h * 0.05);
  halo.addColorStop(0, 'rgba(214,198,255,0.55)');
  halo.addColorStop(1, 'rgba(150,120,255,0)');
  g.fillStyle = halo;
  g.fillRect(-h * 0.05, -h * 0.05, h * 0.1, h * 0.1);
  g.restore();
  for (let k = 0; k < 3; k++) {
    const ly = maskY - h * 0.019 + k * h * 0.019;
    g.fillStyle = k === 1 ? '#fbf7ff' : '#d9ccff';
    g.beginPath();
    g.arc(cx, ly, w * (k === 1 ? 0.011 : 0.0075), 0, Math.PI * 2);
    g.fill();
  }

  // --- rim light down one side, so it separates from a black corridor --
  g.strokeStyle = 'rgba(170,156,215,0.3)';
  g.lineWidth = 1.2;
  g.beginPath();
  g.moveTo(cx + w * 0.01, headY - h * 0.074);
  g.quadraticCurveTo(cx + w * 0.11, headY - h * 0.04, cx + w * 0.1, headY + h * 0.06);
  g.lineTo(cx + shW, shoulderY);
  g.quadraticCurveTo(cx + shW * 1.1, h * 0.45 + drop, cx + hemHalf, hemY - h * 0.08);
  g.stroke();

  g.restore();

  // faint motes so it never sits perfectly still
  for (let i = 0; i < 14; i++) {
    g.fillStyle = `rgba(170,160,205,${0.03 + rnd() * 0.05})`;
    g.fillRect(rnd() * w, h * 0.15 + rnd() * h * 0.75, 1, 1);
  }
}

/** Frame order is fixed; see PRED_FRAME in ai.js. */
const PREDATOR_POSES = [
  { coat: 0.1, stride: 0 },                                  // 0 idle / watching
  { coat: 0.3, stride: 1, lean: 0.4 },                       // 1 stride A
  { coat: 0.25, stride: -1, lean: 0.4 },                     // 2 stride B
  { coat: 0.8, stride: -0.6, arms: 0.55, lean: 0.8 },        // 3 lunge, reaching
  { coat: 1.5, stride: 0, crouch: 0.4, arms: 1 },            // 4 falling, coat blown open
  { coat: 0.5, stride: 0.4, crouch: 1, arms: 0.35 },         // 5 landed, crouched
];

function spritePredator() {
  // Painted at the sprite array's own height so it is never resampled.
  const w = 120;
  const h = 192;
  return PREDATOR_POSES.map((pose, i) => {
    const { cv, g } = canvasOf(w, h);
    drawPredator(g, w, h, pose, mulberry32(900 + i));
    return readBack(cv);
  });
}

/**
 * Wren. Built to be the opposite read to the Warden at any distance: human
 * proportions, a little stocky, warm olive rather than cold blue, and lit by
 * two round green goggle lenses that read as a friendly pair of eyes.
 *
 *  - hood up over a padded field vest, neck gaiter pulled to the nose;
 *  - a coil of climbing cord slung across the chest — the diagonal is the
 *    tell at range;
 *  - a pry bar standing up out of the pack behind the left shoulder, so the
 *    silhouette is lopsided in a way nobody else's is;
 *  - knee pads and a green beacon clipped to the right strap.
 *
 * Painted at 112x200 and scaled into the sprite cell. `pose` covers stride,
 * crouch and the downed frame; the downed frame is drawn on its own wide
 * canvas (see spriteCompanion) so the game's 0.3 world-height billboard shows
 * a body lying on the floor instead of a squashed one.
 */
function drawCompanion(g, w, h, pose) {
  const cx = w / 2;
  const stride = pose.stride || 0;
  const crouch = pose.crouch || 0;
  g.clearRect(0, 0, w, h);
  g.imageSmoothingEnabled = true;

  // Mid-dark: the torch is not scaled by lightMul, so anything lighter
  // blows out to pastel at arm's length.
  const OLIVE = '#1c2118';
  const OLIVE_LT = '#333b2b';
  const DARK = '#171b1f';
  const PANT = '#1d2126';
  const drop = crouch * h * 0.14;

  // Lit from above-left: every volume gets a gradient across its width.
  const vol = (x0, x1, c0, c1, c2) => {
    const grd = g.createLinearGradient(x0, 0, x1, 0);
    grd.addColorStop(0, c0);
    grd.addColorStop(0.4, c1);
    grd.addColorStop(1, c2);
    return grd;
  };
  const limb = (x0, y0, x1, y1, wd, fill) => {
    g.strokeStyle = fill;
    g.lineWidth = wd;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
  };

  // ---- pry bar behind the left shoulder (drawn first: it is behind) ----
  limb(cx - w * 0.2, h * 0.42 + drop, cx - w * 0.3, h * 0.08 + drop, w * 0.045, '#5f666e');
  limb(cx - w * 0.3, h * 0.08 + drop, cx - w * 0.36, h * 0.06 + drop, w * 0.045, '#5f666e');
  limb(cx - w * 0.29, h * 0.1 + drop, cx - w * 0.3, h * 0.2 + drop, w * 0.015, 'rgba(220,226,232,0.5)');

  // ---- pack ----
  g.fillStyle = vol(cx - w * 0.36, cx + w * 0.36, '#1f231c', '#2b3126', '#161914');
  g.beginPath();
  g.roundRect(cx - w * 0.3, h * 0.27 + drop, w * 0.6, h * 0.28, w * 0.08);
  g.fill();

  // ---- legs ----
  const hip = h * 0.58 + drop;
  const foot = h * 0.97;
  const legW = w * 0.15;
  const knee = (hip + foot) / 2 - crouch * h * 0.02;
  for (const side of [-1, 1]) {
    const sw = side * stride * w * 0.15;
    const hx = cx + side * w * 0.1;
    const fx = hx + sw;
    const kx = crouch ? hx + side * w * 0.12 : hx + sw * 0.5;
    g.fillStyle = 'none';
    limb(hx, hip, kx, knee, legW, PANT);
    limb(kx, knee, fx, foot - h * 0.04, legW * 0.92, PANT);
    // knee pad
    g.fillStyle = '#2c3137';
    g.beginPath();
    g.ellipse(kx, knee, legW * 0.52, legW * 0.46, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = 'rgba(200,210,215,0.25)';
    g.beginPath();
    g.ellipse(kx - legW * 0.15, knee - legW * 0.15, legW * 0.2, legW * 0.14, 0, 0, Math.PI * 2);
    g.fill();
    // boot
    g.fillStyle = '#121417';
    g.beginPath();
    g.roundRect(fx - legW * 0.6 + side * w * 0.01, foot - h * 0.06, legW * 1.25, h * 0.06, legW * 0.25);
    g.fill();
    g.fillStyle = '#2a2e33';
    g.fillRect(fx - legW * 0.6 + side * w * 0.01, foot - h * 0.012, legW * 1.25, h * 0.012);
  }

  // ---- torso: padded vest over a dark layer ----
  const sh = h * 0.29 + drop; // shoulder line
  const waist = h * 0.6 + drop;
  g.fillStyle = vol(cx - w * 0.26, cx + w * 0.26, OLIVE_LT, OLIVE, '#1a1f16');
  g.beginPath();
  g.moveTo(cx - w * 0.25, sh + h * 0.02);
  g.quadraticCurveTo(cx, sh - h * 0.02, cx + w * 0.25, sh + h * 0.02);
  g.lineTo(cx + w * 0.22, waist);
  g.lineTo(cx - w * 0.22, waist);
  g.closePath();
  g.fill();
  // quilting
  g.strokeStyle = 'rgba(10,12,8,0.45)';
  g.lineWidth = 1.2;
  for (let y = sh + h * 0.07; y < waist - h * 0.02; y += h * 0.045) {
    g.beginPath();
    g.moveTo(cx - w * 0.22, y);
    g.lineTo(cx + w * 0.22, y);
    g.stroke();
  }
  // centre zip
  g.fillStyle = 'rgba(8,10,8,0.6)';
  g.fillRect(cx - 1, sh + h * 0.03, 2, waist - sh - h * 0.03);
  // belt + pouches
  g.fillStyle = '#15181b';
  g.fillRect(cx - w * 0.23, waist - h * 0.035, w * 0.46, h * 0.035);
  g.fillStyle = '#2f3529';
  g.fillRect(cx + w * 0.06, waist - h * 0.07, w * 0.11, h * 0.06);
  g.fillRect(cx - w * 0.17, waist - h * 0.065, w * 0.09, h * 0.055);

  // ---- rope coil across the chest: the long-range tell ----
  g.lineCap = 'round';
  const coil = (dash) => {
    g.beginPath();
    g.moveTo(cx + w * 0.22, sh + h * 0.01);
    g.quadraticCurveTo(cx - w * 0.02, sh + h * 0.14, cx - w * 0.2, waist - h * 0.06);
    g.setLineDash(dash);
    g.stroke();
    g.setLineDash([]);
  };
  g.strokeStyle = 'rgba(0,0,0,0.45)';
  g.lineWidth = w * 0.085;
  coil([]);
  g.strokeStyle = '#4b4c3f';
  g.lineWidth = w * 0.07;
  coil([]);
  // the twist of the strands
  g.strokeStyle = '#6f705c';
  g.lineWidth = w * 0.05;
  coil([w * 0.025, w * 0.035]);

  // ---- arms ----
  const armW = w * 0.12;
  for (const side of [-1, 1]) {
    const swing = -side * stride * w * 0.1;
    const sx = cx + side * w * 0.26;
    const ex = sx + side * w * 0.03 + swing * 0.5;
    const ey = sh + h * 0.15;
    const hx = crouch ? cx + side * w * 0.2 : sx + side * w * 0.01 + swing;
    const hy = crouch ? waist + h * 0.02 : waist + h * 0.03;
    limb(sx, sh + h * 0.03, ex, ey, armW, side < 0 ? '#272f22' : '#1c2118');
    limb(ex, ey, hx, hy, armW * 0.9, side < 0 ? '#272f22' : '#1c2118');
    // glove
    g.fillStyle = '#111316';
    g.beginPath();
    g.arc(hx, hy + armW * 0.2, armW * 0.5, 0, Math.PI * 2);
    g.fill();
  }

  // ---- green beacon on the right strap ----
  const bx = cx + w * 0.15;
  const by = sh + h * 0.06;
  const bg = g.createRadialGradient(bx, by, 0, bx, by, w * 0.08);
  bg.addColorStop(0, 'rgba(120,250,170,0.75)');
  bg.addColorStop(1, 'rgba(120,250,170,0)');
  g.fillStyle = bg;
  g.fillRect(bx - w * 0.08, by - w * 0.08, w * 0.16, w * 0.16);
  g.fillStyle = '#c8ffe0';
  g.fillRect(bx - 2, by - 2, 4, 4);

  // ---- head: hood, gaiter, goggles ----
  const hy = h * 0.17 + drop;
  const hr = w * 0.15;
  g.fillStyle = vol(cx - hr, cx + hr, OLIVE_LT, OLIVE, '#181c15');
  g.beginPath();
  g.ellipse(cx, hy, hr * 1.08, hr * 1.18, 0, 0, Math.PI * 2);
  g.fill();
  // face opening
  g.fillStyle = '#0f1214';
  g.beginPath();
  g.ellipse(cx, hy + hr * 0.18, hr * 0.74, hr * 0.78, 0, 0, Math.PI * 2);
  g.fill();
  // gaiter up to the nose
  g.fillStyle = vol(cx - hr * 0.7, cx + hr * 0.7, '#2a2f33', DARK, '#0c0e10');
  g.beginPath();
  g.ellipse(cx, hy + hr * 0.62, hr * 0.78, hr * 0.5, 0, 0, Math.PI * 2);
  g.fill();
  // goggle strap
  g.fillStyle = '#101214';
  g.fillRect(cx - hr * 1.02, hy - hr * 0.08, hr * 2.04, hr * 0.24);
  // twin lenses — the character's light. Tight halo, bright core.
  for (const side of [-1, 1]) {
    const lx = cx + side * hr * 0.36;
    const ly = hy + hr * 0.04;
    const lr = hr * 0.27;
    const glow = g.createRadialGradient(lx, ly, 0, lx, ly, lr * 2.2);
    glow.addColorStop(0, 'rgba(130,255,185,0.8)');
    glow.addColorStop(0.45, 'rgba(90,225,160,0.25)');
    glow.addColorStop(1, 'rgba(90,225,160,0)');
    g.fillStyle = glow;
    g.fillRect(lx - lr * 2.2, ly - lr * 2.2, lr * 4.4, lr * 4.4);
    g.fillStyle = '#2b3236';
    g.beginPath();
    g.arc(lx, ly, lr * 1.15, 0, Math.PI * 2);
    g.fill();
    const lens = g.createRadialGradient(lx - lr * 0.3, ly - lr * 0.3, 0, lx, ly, lr);
    lens.addColorStop(0, '#e6fff0');
    lens.addColorStop(0.35, '#8ef7bf');
    lens.addColorStop(1, '#2fae6c');
    g.fillStyle = lens;
    g.beginPath();
    g.arc(lx, ly, lr, 0, Math.PI * 2);
    g.fill();
  }
  // hood rim highlight
  g.strokeStyle = 'rgba(160,175,140,0.35)';
  g.lineWidth = 1.5;
  g.beginPath();
  g.ellipse(cx, hy, hr * 1.06, hr * 1.16, 0, Math.PI * 1.05, Math.PI * 1.6);
  g.stroke();
}

/**
 * Downed: on her side across the floor, one knee drawn up, pack still on,
 * one lens still glowing. Drawn on a wide canvas so it lies flat.
 */
function drawCompanionDown(g, w, h) {
  g.clearRect(0, 0, w, h);
  g.imageSmoothingEnabled = true;
  const y = h * 0.72;
  // shadow pool
  const sh = g.createRadialGradient(w / 2, h * 0.92, 0, w / 2, h * 0.92, w * 0.45);
  sh.addColorStop(0, 'rgba(0,0,0,0.5)');
  sh.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = sh;
  g.fillRect(0, h * 0.7, w, h * 0.3);
  // legs, one drawn up
  g.strokeStyle = '#1d2126';
  g.lineCap = 'round';
  g.lineWidth = h * 0.16;
  g.beginPath();
  g.moveTo(w * 0.42, y);
  g.lineTo(w * 0.16, y + h * 0.08);
  g.stroke();
  g.beginPath();
  g.moveTo(w * 0.42, y - h * 0.04);
  g.lineTo(w * 0.3, y - h * 0.22);
  g.lineTo(w * 0.17, y - h * 0.08);
  g.stroke();
  g.fillStyle = '#121417';
  g.fillRect(w * 0.08, y + h * 0.02, w * 0.07, h * 0.14);
  // pack
  g.fillStyle = '#1f231c';
  g.beginPath();
  g.roundRect(w * 0.42, y - h * 0.36, w * 0.28, h * 0.22, h * 0.06);
  g.fill();
  // torso
  const tg = g.createLinearGradient(0, y - h * 0.22, 0, y + h * 0.14);
  tg.addColorStop(0, '#333b2b');
  tg.addColorStop(1, '#1c2118');
  g.fillStyle = tg;
  g.beginPath();
  g.roundRect(w * 0.38, y - h * 0.18, w * 0.38, h * 0.32, h * 0.1);
  g.fill();
  // rope coil
  g.strokeStyle = '#5f604f';
  g.lineWidth = h * 0.04;
  g.beginPath();
  g.moveTo(w * 0.42, y - h * 0.12);
  g.quadraticCurveTo(w * 0.56, y + h * 0.12, w * 0.72, y - h * 0.1);
  g.stroke();
  // outflung arm
  g.strokeStyle = '#272f22';
  g.lineWidth = h * 0.11;
  g.beginPath();
  g.moveTo(w * 0.72, y - h * 0.06);
  g.lineTo(w * 0.9, y + h * 0.1);
  g.stroke();
  // head
  const hx = w * 0.82;
  const hy = y - h * 0.1;
  g.fillStyle = '#1c2118';
  g.beginPath();
  g.ellipse(hx, hy, h * 0.15, h * 0.16, 0.3, 0, Math.PI * 2);
  g.fill();
  const lx = hx + h * 0.04;
  const ly = hy + h * 0.02;
  const glow = g.createRadialGradient(lx, ly, 0, lx, ly, h * 0.16);
  glow.addColorStop(0, 'rgba(130,255,185,0.7)');
  glow.addColorStop(1, 'rgba(90,225,160,0)');
  g.fillStyle = glow;
  g.fillRect(lx - h * 0.16, ly - h * 0.16, h * 0.32, h * 0.32);
  g.fillStyle = '#9ef8c8';
  g.beginPath();
  g.arc(lx, ly, h * 0.045, 0, Math.PI * 2);
  g.fill();
}

const COMPANION_POSES = [
  { stride: 0 },
  { stride: 1 },
  { stride: -1 },
  { crouch: 1 },
  { down: 1 },
];

function spriteCompanion() {
  return COMPANION_POSES.map((pose) => {
    if (pose.down) {
      const { cv, g } = canvasOf(176, 100);
      drawCompanionDown(g, 176, 100);
      return readBack(cv);
    }
    const { cv, g } = canvasOf(112, 200);
    drawCompanion(g, 112, 200, pose);
    return readBack(cv);
  });
}

/** Soft round puff, tinted per kind. Used for dust, sparks and debris. */
function spritePuff(inner, outer) {
  const s = 48;
  const { cv, g } = canvasOf(s, s);
  g.clearRect(0, 0, s, s);
  const grd = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  grd.addColorStop(0, inner);
  grd.addColorStop(0.45, outer);
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, s, s);
  return readBack(cv);
}

function spriteCash() {
  const w = 48;
  const h = 48;
  const { cv, g } = canvasOf(w, h);
  g.clearRect(0, 0, w, h);
  // banded cash bundle
  for (let i = 0; i < 3; i++) {
    const y = 14 + i * 8;
    g.fillStyle = '#6f8b5e';
    g.fillRect(8, y, 32, 8);
    g.fillStyle = '#89a874';
    g.fillRect(8, y, 32, 2);
    g.fillStyle = '#3f5136';
    g.fillRect(8, y + 7, 32, 1);
    g.fillStyle = '#c0563a';
    g.fillRect(20, y, 8, 8);
  }
  g.strokeStyle = 'rgba(220,235,200,0.35)';
  g.lineWidth = 1;
  g.strokeRect(8.5, 14.5, 31, 23);
  return readBack(cv);
}

function spriteDataDrive() {
  const w = 48;
  const h = 48;
  const { cv, g } = canvasOf(w, h);
  g.clearRect(0, 0, w, h);
  g.fillStyle = '#1c2129';
  g.fillRect(12, 16, 24, 20);
  g.fillStyle = '#2c333d';
  g.fillRect(12, 16, 24, 3);
  g.fillStyle = '#0d1014';
  g.fillRect(15, 22, 18, 8);
  // activity LED + halo, so it reads in a dark server room
  const glow = g.createRadialGradient(30, 33, 0, 30, 33, 12);
  glow.addColorStop(0, 'rgba(90,240,170,0.9)');
  glow.addColorStop(1, 'rgba(90,240,170,0)');
  g.fillStyle = glow;
  g.fillRect(18, 21, 24, 24);
  g.fillStyle = '#7dffcb';
  g.fillRect(29, 32, 3, 3);
  g.fillStyle = '#6a7482';
  g.fillRect(12, 34, 24, 2);
  return readBack(cv);
}

/**
 * Security drone: a flat lozenge chassis between two ducted fans, with a
 * gimballed sensor ball slung underneath and a single red iris. Seen
 * front-on, the ducts make it read as a pair of rings at range — nothing
 * like the Warden's vertical slit or Wren's twin green lenses. Two frames
 * alternate the rotor blur so the fans visibly spin.
 */
function drawDrone(g, w, h, frame) {
  g.clearRect(0, 0, w, h);
  g.imageSmoothingEnabled = true;
  const cx = w / 2;
  const cy = h * 0.42;

  // antenna whip
  g.strokeStyle = '#4b525b';
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(cx + w * 0.08, cy - h * 0.12);
  g.lineTo(cx + w * 0.14, cy - h * 0.38);
  g.stroke();
  g.fillStyle = '#ff6a5a';
  g.fillRect(cx + w * 0.14 - 1.5, cy - h * 0.4, 3, 3);

  // ducted fans
  for (const side of [-1, 1]) {
    const dx = cx + side * w * 0.33;
    const rx = w * 0.15;
    const ry = h * 0.16;
    // strut
    g.fillStyle = '#20252c';
    g.fillRect(Math.min(cx, dx), cy - h * 0.035, Math.abs(dx - cx), h * 0.07);
    // duct ring: outer lip
    const ring = g.createLinearGradient(0, cy - ry, 0, cy + ry);
    ring.addColorStop(0, '#59616c');
    ring.addColorStop(0.5, '#2a3038');
    ring.addColorStop(1, '#14181d');
    g.fillStyle = ring;
    g.beginPath();
    g.ellipse(dx, cy, rx, ry, 0, 0, Math.PI * 2);
    g.fill();
    // inner throat
    g.fillStyle = '#0b0d10';
    g.beginPath();
    g.ellipse(dx, cy + ry * 0.08, rx * 0.8, ry * 0.68, 0, 0, Math.PI * 2);
    g.fill();
    // rotor blur: two blade positions per frame
    g.save();
    g.beginPath();
    g.ellipse(dx, cy + ry * 0.08, rx * 0.8, ry * 0.68, 0, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = 'rgba(170,185,200,0.14)';
    g.fillRect(dx - rx, cy - ry, rx * 2, ry * 2);
    const a0 = (frame ? Math.PI / 4 : 0) + (side > 0 ? Math.PI / 8 : 0);
    for (let b = 0; b < 3; b++) {
      const a = a0 + (b * Math.PI * 2) / 3;
      g.strokeStyle = 'rgba(190,205,220,0.38)';
      g.lineWidth = ry * 0.28;
      g.beginPath();
      g.moveTo(dx, cy + ry * 0.08);
      g.lineTo(dx + Math.cos(a) * rx * 0.8, cy + ry * 0.08 + Math.sin(a) * ry * 0.68);
      g.stroke();
    }
    g.fillStyle = '#3a414a';
    g.beginPath();
    g.arc(dx, cy + ry * 0.08, ry * 0.18, 0, Math.PI * 2);
    g.fill();
    g.restore();
    // lip highlight
    g.strokeStyle = 'rgba(210,220,232,0.4)';
    g.lineWidth = 1.2;
    g.beginPath();
    g.ellipse(dx, cy, rx * 0.98, ry * 0.96, 0, Math.PI * 1.1, Math.PI * 1.9);
    g.stroke();
    // nav light on each duct: red port, white starboard
    g.fillStyle = side < 0 ? '#ff4a3a' : '#e8eef4';
    g.fillRect(dx + side * rx * 0.92 - 1.5, cy - 1.5, 3, 3);
  }

  // chassis lozenge
  const body = g.createLinearGradient(0, cy - h * 0.14, 0, cy + h * 0.12);
  body.addColorStop(0, '#5a626d');
  body.addColorStop(0.35, '#353c45');
  body.addColorStop(1, '#151920');
  g.fillStyle = body;
  g.beginPath();
  g.moveTo(cx - w * 0.17, cy);
  g.quadraticCurveTo(cx - w * 0.15, cy - h * 0.14, cx, cy - h * 0.15);
  g.quadraticCurveTo(cx + w * 0.15, cy - h * 0.14, cx + w * 0.17, cy);
  g.quadraticCurveTo(cx + w * 0.15, cy + h * 0.12, cx, cy + h * 0.12);
  g.quadraticCurveTo(cx - w * 0.15, cy + h * 0.12, cx - w * 0.17, cy);
  g.fill();
  // panel line + vents
  g.strokeStyle = 'rgba(0,0,0,0.5)';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(cx - w * 0.15, cy - h * 0.02);
  g.lineTo(cx + w * 0.15, cy - h * 0.02);
  g.stroke();
  for (let i = -2; i <= 2; i++) {
    g.fillStyle = 'rgba(0,0,0,0.55)';
    g.fillRect(cx + i * w * 0.035 - 1, cy - h * 0.11, 2, h * 0.06);
  }

  // gimbal yoke + sensor ball
  const sy = cy + h * 0.22;
  const sr = h * 0.13;
  g.fillStyle = '#1b1f25';
  g.fillRect(cx - sr * 1.1, cy + h * 0.08, sr * 0.35, sr * 1.6);
  g.fillRect(cx + sr * 0.75, cy + h * 0.08, sr * 0.35, sr * 1.6);
  const ball = g.createRadialGradient(cx - sr * 0.35, sy - sr * 0.35, 0, cx, sy, sr);
  ball.addColorStop(0, '#6d7581');
  ball.addColorStop(0.5, '#2c323a');
  ball.addColorStop(1, '#0c0e11');
  g.fillStyle = ball;
  g.beginPath();
  g.arc(cx, sy, sr, 0, Math.PI * 2);
  g.fill();
  // red iris: tight halo, hot core
  const glow = g.createRadialGradient(cx, sy, 0, cx, sy, sr * 1.5);
  glow.addColorStop(0, 'rgba(255,80,70,0.95)');
  glow.addColorStop(0.35, 'rgba(255,60,50,0.35)');
  glow.addColorStop(1, 'rgba(255,60,50,0)');
  g.fillStyle = glow;
  g.fillRect(cx - sr * 1.5, sy - sr * 1.5, sr * 3, sr * 3);
  g.fillStyle = '#0a0506';
  g.beginPath();
  g.arc(cx, sy, sr * 0.5, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#ff5848';
  g.beginPath();
  g.arc(cx, sy, sr * 0.32, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#ffd2c8';
  g.beginPath();
  g.arc(cx - sr * 0.08, sy - sr * 0.08, sr * 0.11, 0, Math.PI * 2);
  g.fill();
}

function spriteDrone() {
  return [0, 1].map((frame) => {
    const { cv, g } = canvasOf(120, 80);
    drawDrone(g, 120, 80, frame);
    return readBack(cv);
  });
}

function spriteCamera() {
  const w = 48;
  const h = 48;
  const { cv, g } = canvasOf(w, h);
  g.clearRect(0, 0, w, h);
  g.fillStyle = '#31363d';
  g.fillRect(14, 14, 22, 12);
  g.fillStyle = '#22262b';
  g.fillRect(12, 16, 4, 8);
  g.fillStyle = '#14171b';
  g.beginPath();
  g.arc(36, 20, 5, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#4a525c';
  g.fillRect(22, 8, 4, 7);
  g.fillStyle = '#ff4d4d';
  g.fillRect(17, 17, 2, 2);
  return readBack(cv);
}

function spriteExtraction() {
  const w = 64;
  const h = 96;
  const { cv, g } = canvasOf(w, h);
  g.clearRect(0, 0, w, h);
  // glowing exit frame
  const glow = g.createRadialGradient(32, 48, 4, 32, 48, 44);
  glow.addColorStop(0, 'rgba(80,255,160,0.55)');
  glow.addColorStop(1, 'rgba(80,255,160,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, w, h);
  g.strokeStyle = '#5cffa8';
  g.lineWidth = 3;
  g.strokeRect(14, 14, 36, 70);
  g.fillStyle = 'rgba(20,60,40,0.65)';
  g.fillRect(16, 16, 32, 66);
  // running-man arrow
  g.fillStyle = '#9dffd0';
  g.beginPath();
  g.moveTo(24, 42);
  g.lineTo(36, 42);
  g.lineTo(36, 36);
  g.lineTo(46, 48);
  g.lineTo(36, 60);
  g.lineTo(36, 54);
  g.lineTo(24, 54);
  g.closePath();
  g.fill();
  return readBack(cv);
}

/** Irregular soft blotches on a sprite (no wrapping) — dents, rust, grime. */
function blotches(g, w, h, rnd, count, color, maxR) {
  for (let i = 0; i < count; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const r = 2 + rnd() * maxR;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, color);
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
}

/**
 * A steel staff locker: tall, dented, with vent slats you can see out of.
 * The open frame shows the door swung back on its hinge and a dark interior.
 */
function spriteLocker(open) {
  const w = 72;
  const h = 150;
  const { cv, g } = canvasOf(w, h);
  const rnd = mulberry32(open ? 512 : 511);
  g.clearRect(0, 0, w, h);
  g.imageSmoothingEnabled = true;
  const x0 = w * 0.1;
  const bw = w * 0.8;
  // carcass
  const body = g.createLinearGradient(x0, 0, x0 + bw, 0);
  body.addColorStop(0, '#2a3036');
  body.addColorStop(0.5, '#3a434b');
  body.addColorStop(1, '#232a30');
  g.fillStyle = body;
  g.fillRect(x0, h * 0.02, bw, h * 0.98);
  g.fillStyle = 'rgba(0,0,0,0.45)';
  g.fillRect(x0, h * 0.02, bw, 3);
  if (open) {
    // dark interior, a coat hook, and the door seen edge-on to one side
    g.fillStyle = '#07090b';
    g.fillRect(x0 + 4, h * 0.05, bw - 8, h * 0.92);
    g.fillStyle = '#4a535c';
    g.fillRect(w * 0.48, h * 0.12, 4, 6);
    g.fillStyle = '#39424a';
    g.beginPath();
    g.moveTo(x0, h * 0.04);
    g.lineTo(x0 - w * 0.09, h * 0.09);
    g.lineTo(x0 - w * 0.09, h * 0.95);
    g.lineTo(x0, h);
    g.closePath();
    g.fill();
  } else {
    // door panel, inset
    g.strokeStyle = 'rgba(10,12,14,0.7)';
    g.lineWidth = 1.5;
    g.strokeRect(x0 + 4, h * 0.05, bw - 8, h * 0.92);
    // vent slats near the top — the view you get from inside
    for (let i = 0; i < 6; i++) {
      const y = h * 0.12 + i * 6;
      g.fillStyle = '#0b0d10';
      g.fillRect(x0 + bw * 0.22, y, bw * 0.56, 2.5);
      g.fillStyle = 'rgba(150,165,180,0.35)';
      g.fillRect(x0 + bw * 0.22, y + 2.5, bw * 0.56, 1);
    }
    // handle + latch
    g.fillStyle = '#9aa4ad';
    g.fillRect(x0 + bw * 0.78, h * 0.48, 3, h * 0.08);
    g.fillStyle = '#c4ccd2';
    g.fillRect(x0 + bw * 0.78, h * 0.48, 3, 2);
    // a stencilled number
    g.fillStyle = 'rgba(200,190,150,0.35)';
    g.font = 'bold 10px monospace';
    g.fillText(String(10 + Math.floor(rnd() * 80)), x0 + bw * 0.38, h * 0.62);
  }
  // dents and rust
  blotches(g, w, h, rnd, 8, 'rgba(90,60,40,0.22)', 7);
  blotches(g, w, h, rnd, 6, 'rgba(0,0,0,0.3)', 6);
  // feet
  g.fillStyle = '#111417';
  g.fillRect(x0 + 2, h - 3, 5, 3);
  g.fillRect(x0 + bw - 7, h - 3, 5, 3);
  return readBack(cv);
}

function spriteBody() {
  const w = 64;
  const h = 40;
  const { cv, g } = canvasOf(w, h);
  g.clearRect(0, 0, w, h);
  g.fillStyle = '#1a1d22';
  g.beginPath();
  g.ellipse(32, 28, 24, 9, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#2a2f36';
  g.beginPath();
  g.ellipse(16, 24, 7, 6, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = 'rgba(120,20,20,0.5)';
  g.beginPath();
  g.ellipse(38, 33, 16, 5, 0, 0, Math.PI * 2);
  g.fill();
  return readBack(cv);
}

/* ------------------------------------------------------------------ */
/* atlas                                                               */
/* ------------------------------------------------------------------ */

/** Wall material ids. 0 means "walkable", so every wall id starts at 1. */
export const WALL = {
  CONCRETE: 1,
  MARBLE: 2,
  STEEL: 3,
  OFFICE: 4,
  SERVER: 5,
  BRICK: 6,
  GLASS: 7,
  DOOR: 8,
};

export const FLOOR = { CONCRETE: 0, MARBLE: 1, GRATE: 2, CARPET: 3 };
export const CEIL = { PANEL: 0, CONCRETE: 1 };

/**
 * Surface response, per material. Read by the WebGL renderer only — the
 * software renderer is unlit-diffuse and ignores all of it.
 *
 * `bump` scales the Sobel-derived normal map, `rough`/`roughVar` set base
 * microfacet roughness and how much the albedo's own luminance modulates it
 * (mortar rougher than brick face), `metal` drives the Fresnel colour, and
 * `emit` extracts self-lit texels — the server LEDs are the main customer.
 */
/**
 * How a floor or ceiling tile may be mirrored per cell to hide the repeat.
 * It has to be a symmetry of the tile, or neighbours stop joining up: a 2×2
 * checker survives a half-turn but not a single-axis mirror, and conduits
 * that run along u cannot be mirrored across v. Walls are never flipped.
 */
const FLIP = { NONE: 0, U: 1, TURN: 2, ANY: 3 };

const SURFACE = {
  concrete: { bump: 1.5, rough: 0.93, roughVar: 0.1, metal: 0.0, emit: 0, pom: 0.018 },
  marble: { bump: 0.45, rough: 0.2, roughVar: 0.14, metal: 0.03, emit: 0, pom: 0.0 },
  steel: { bump: 0.9, rough: 0.34, roughVar: 0.16, metal: 0.85, emit: 0, pom: 0.012 },
  office: { bump: 1.1, rough: 0.95, roughVar: 0.06, metal: 0.0, emit: 0, pom: 0.01 },
  server: { bump: 1.7, rough: 0.52, roughVar: 0.2, metal: 0.35, emit: 4.2, pom: 0.03 },
  brick: { bump: 2.4, rough: 0.96, roughVar: 0.08, metal: 0.0, emit: 0, pom: 0.04 },
  glass: { bump: 0.25, rough: 0.06, roughVar: 0.04, metal: 0.2, emit: 0.25, pom: 0.0 },
  door: { bump: 1.3, rough: 0.42, roughVar: 0.18, metal: 0.7, emit: 0, pom: 0.016 },
  floorConcrete: { bump: 1.3, rough: 0.9, roughVar: 0.12, metal: 0.0, emit: 0, pom: 0.012, flip: FLIP.ANY },
  floorMarble: { bump: 0.4, rough: 0.15, roughVar: 0.12, metal: 0.04, emit: 0, pom: 0.0, flip: FLIP.TURN },
  floorGrate: { bump: 2.0, rough: 0.45, roughVar: 0.2, metal: 0.8, emit: 0, pom: 0.035, flip: FLIP.ANY },
  floorCarpet: { bump: 1.6, rough: 0.99, roughVar: 0.04, metal: 0.0, emit: 0, pom: 0.008, flip: FLIP.TURN },
  ceilPanel: { bump: 1.0, rough: 0.9, roughVar: 0.08, metal: 0.0, emit: 0, pom: 0.02, flip: FLIP.ANY },
  ceilConcrete: { bump: 1.4, rough: 0.93, roughVar: 0.08, metal: 0.0, emit: 0, pom: 0.012, flip: FLIP.U },
};

/** Layer order in the surface array texture: walls 1-8, floors, ceilings. */
const SURFACE_ORDER = [
  'concrete', 'marble', 'steel', 'office', 'server', 'brick', 'glass', 'door',
  'floorConcrete', 'floorMarble', 'floorGrate', 'floorCarpet',
  'ceilPanel', 'ceilConcrete',
];

export const LAYER = {
  /** Wall material id 1-8 maps to layers 0-7. */
  wall: (mat) => mat - 1,
  floor: (t) => 8 + t,
  ceil: (t) => 12 + t,
  count: SURFACE_ORDER.length,
};

/**
 * Relief scale. The painters work at 4× the old resolution, so a gentle slope
 * covers 4× as many texels and Sobel sees a quarter of the gradient; sharp
 * edges, on the other hand, stay one texel wide. 2.5 splits the difference
 * and keeps both reading the way they did at 64 px.
 */
const BUMP_SCALE = 2.5;
/** How much of the finished albedo's fine detail is folded into the relief. */
const DETAIL = 0.18;

/** 3×3 box blur on a wrapping scalar field, done as two 1-D passes. */
function blurWrap(src, w, h) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      const l = x === 0 ? w - 1 : x - 1;
      const rr = x === w - 1 ? 0 : x + 1;
      tmp[r + x] = (src[r + l] + src[r + x] + src[r + rr]) / 3;
    }
  }
  for (let y = 0; y < h; y++) {
    const u = (y === 0 ? h - 1 : y - 1) * w;
    const c = y * w;
    const d = (y === h - 1 ? 0 : y + 1) * w;
    for (let x = 0; x < w; x++) out[c + x] = (tmp[u + x] + tmp[c + x] + tmp[d + x]) / 3;
  }
  return out;
}

/**
 * Sobel the structural height field (plus a little of the finished albedo for
 * micro-detail) into a tangent-space normal map, with roughness in alpha.
 * Wrapping the sampler keeps tiled surfaces seamless at the edges.
 */
function deriveNormalRough(src, props) {
  const { tex, height } = src;
  const { w, h, data } = tex;
  const lum = new Float32Array(w * h);
  const H = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    lum[i] = (data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114) / 255;
    H[i] = height[i] + lum[i] * DETAIL;
  }
  const hs = blurWrap(H, w, h);
  const out = new Uint8ClampedArray(w * h * 4);
  const bump = props.bump * BUMP_SCALE;
  for (let y = 0; y < h; y++) {
    const up = (y === 0 ? h - 1 : y - 1) * w;
    const mid = y * w;
    const dn = (y === h - 1 ? 0 : y + 1) * w;
    for (let x = 0; x < w; x++) {
      const xl = x === 0 ? w - 1 : x - 1;
      const xr = x === w - 1 ? 0 : x + 1;
      const tl = hs[up + xl]; const t = hs[up + x]; const tr = hs[up + xr];
      const l = hs[mid + xl]; const r = hs[mid + xr];
      const bl = hs[dn + xl]; const b = hs[dn + x]; const br = hs[dn + xr];
      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      let nx = -dx * bump;
      let ny = -dy * bump;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      nx *= inv;
      ny *= inv;
      const i = (y * w + x) * 4;
      out[i] = (nx * 0.5 + 0.5) * 255;
      out[i + 1] = (ny * 0.5 + 0.5) * 255;
      out[i + 2] = (inv * 0.5 + 0.5) * 255;
      out[i + 3] = Math.max(0.02, Math.min(1, props.rough + (lum[y * w + x] - 0.5) * props.roughVar)) * 255;
    }
  }
  return out;
}

/**
 * Pull out the texels that should glow. Emissive detail in these textures is
 * always small, bright and saturated — indicator LEDs, not lit surfaces — so a
 * luminance-and-saturation test isolates it cleanly.
 */
function deriveEmissive(src, props) {
  const { w, h, data } = src.tex;
  const out = new Uint8ClampedArray(w * h * 4);
  if (props.emit <= 0) return out;
  for (let i = 0; i < w * h; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const sat = mx === 0 ? 0 : (mx - mn) / mx;
    const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
    const glows = lum > 0.28 && sat > 0.3;
    const k = glows ? Math.min(1, props.emit * 0.25) : 0;
    out[i * 4] = r * k;
    out[i * 4 + 1] = g * k;
    out[i * 4 + 2] = b * k;
    out[i * 4 + 3] = 255;
  }
  return out;
}

/**
 * Copy of an albedo layer with a height field in alpha, for parallax occlusion
 * mapping. Height is the structural snapshot the normal map was built from —
 * so the parallax and the shading agree, and stains never become dents —
 * blurred twice and stretched to the full 0-1 range between the 4th and 96th
 * percentile, since most of these surfaces live in a narrow, dark band.
 */
function withHeight(src) {
  const { tex, height } = src;
  const { w, h, data } = tex;
  const out = new Uint8Array(data);
  const blur = blurWrap(blurWrap(height, w, h), w, h);
  // Percentiles from a histogram: a full sort per layer costs more than
  // everything else here put together.
  let mn = Infinity;
  let mx = -Infinity;
  for (let i = 0; i < blur.length; i++) {
    if (blur[i] < mn) mn = blur[i];
    if (blur[i] > mx) mx = blur[i];
  }
  const BINS = 1024;
  const hist = new Uint32Array(BINS);
  const scale = (BINS - 1) / Math.max(1e-6, mx - mn);
  for (let i = 0; i < blur.length; i++) hist[((blur[i] - mn) * scale) | 0]++;
  const pct = (q) => {
    let acc = 0;
    const target = blur.length * q;
    for (let b = 0; b < BINS; b++) {
      acc += hist[b];
      if (acc >= target) return mn + b / scale;
    }
    return mx;
  };
  const lo = pct(0.04);
  const hi = Math.max(lo + 1e-3, pct(0.96));
  for (let i = 0; i < w * h; i++) {
    out[i * 4 + 3] = Math.max(0, Math.min(255, ((blur[i] - lo) / (hi - lo)) * 255));
  }
  return out;
}

/** Flatten a list of same-sized RGBA maps into one array-texture upload. */
function packLayers(maps, size) {
  const stride = size * size * 4;
  const out = new Uint8Array(stride * maps.length);
  maps.forEach((m, i) => out.set(m, stride * i));
  return out;
}

let hiCached = null;

/** Paint every surface once at full resolution, keyed by SURFACE_ORDER name. */
function buildSurfacesHi() {
  if (hiCached) return hiCached;
  hiCached = {
    concrete: texConcrete(11),
    marble: texMarble(22),
    steel: texVaultSteel(33),
    office: texOffice(44),
    server: texServerRack(55),
    brick: texBrick(66),
    glass: texGlass(77),
    door: texSecurityDoor(88),
    floorConcrete: texFloorConcrete(101),
    floorMarble: texFloorMarble(102),
    floorGrate: texFloorGrate(103),
    floorCarpet: texFloorCarpet(104),
    ceilPanel: texCeilPanel(201),
    ceilConcrete: texCeilConcrete(202),
  };
  return hiCached;
}

let glCached = null;

/**
 * Build the array textures the GPU renderer samples: albedo (+height),
 * normal+roughness, and emissive, one layer per material, plus the per-layer
 * metalness the shader needs as a uniform.
 */
export function buildSurfaceArrays() {
  if (glCached) return glCached;
  const source = buildSurfacesHi();
  const albedo = [];
  const normal = [];
  const emissive = [];
  const metal = [];
  const rough = [];
  const pom = [];
  const flip = [];
  for (const key of SURFACE_ORDER) {
    const src = source[key];
    const props = SURFACE[key];
    albedo.push(withHeight(src));
    normal.push(deriveNormalRough(src, props));
    emissive.push(deriveEmissive(src, props));
    metal.push(props.metal);
    rough.push(props.rough);
    pom.push(props.pom || 0);
    flip.push(props.flip || FLIP.NONE);
  }
  glCached = {
    size: HI_TEX_SIZE,
    layers: SURFACE_ORDER.length,
    albedo: packLayers(albedo, HI_TEX_SIZE),
    normal: packLayers(normal, HI_TEX_SIZE),
    emissive: packLayers(emissive, HI_TEX_SIZE),
    metal: new Float32Array(metal),
    rough: new Float32Array(rough),
    pom: new Float32Array(pom),
    flip: new Int32Array(flip),
  };
  return glCached;
}

/* ---- sprite array texture --------------------------------------- */

const SPRITE_W = 128;
const SPRITE_H = 192;

function texToCanvas(tex) {
  const { cv, g } = canvasOf(tex.w, tex.h);
  g.putImageData(new ImageData(new Uint8ClampedArray(tex.data), tex.w, tex.h), 0, 0);
  return cv;
}

let spriteCached = null;

/**
 * Every sprite scaled to fit one common 128x192 cell so they can live in a
 * single array texture and render in one instanced draw. `contentH` records
 * what fraction of the cell the artwork actually occupies, which is how the
 * renderer recovers the true world size from a padded layer.
 */
export function buildSpriteArray() {
  if (spriteCached) return spriteCached;
  const a = buildAtlas();
  const entries = [
    ...a.predator.map((t, i) => [`predator${i}`, t]),
    ...a.companion.map((t, i) => [`companion${i}`, t]),
    ['dust', a.dust],
    ['spark', a.spark],
    ['cash', a.cash],
    ['data', a.data],
    ...a.drone.map((t, i) => [`drone${i}`, t]),
    ['camera', a.camera],
    ['exit', a.exit],
    ['body', a.body],
    ['locker', a.locker],
    ['lockerOpen', a.lockerOpen],
  ];
  const stride = SPRITE_W * SPRITE_H * 4;
  const out = new Uint8Array(stride * entries.length);
  const index = {};
  entries.forEach(([name, tex], i) => {
    const { cv, g } = canvasOf(SPRITE_W, SPRITE_H);
    g.clearRect(0, 0, SPRITE_W, SPRITE_H);
    const fit = Math.min(SPRITE_W / tex.w, SPRITE_H / tex.h);
    const dw = tex.w * fit;
    const dh = tex.h * fit;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(texToCanvas(tex), (SPRITE_W - dw) / 2, (SPRITE_H - dh) / 2, dw, dh);
    out.set(readBack(cv).data, stride * i);
    index[name] = { layer: i, contentH: dh / SPRITE_H, aspect: tex.w / tex.h };
  });
  spriteCached = { w: SPRITE_W, h: SPRITE_H, layers: entries.length, data: out, index };
  return spriteCached;
}

let cached = null;

/**
 * Paint (or return the already-painted) atlas. Safe to call repeatedly; the
 * work happens exactly once per page load.
 */
export function buildAtlas() {
  if (cached) return cached;
  // Retro samples 64 px copies of the same paint the WebGL renderer uses.
  const hi = buildSurfacesHi();
  cached = {
    // index 0 unused so WALL ids map straight into the array
    walls: [
      null,
      ...['concrete', 'marble', 'steel', 'office', 'server', 'brick', 'glass', 'door']
        .map((k) => boxDown(hi[k].tex, TEX_SIZE)),
    ],
    floors: ['floorConcrete', 'floorMarble', 'floorGrate', 'floorCarpet']
      .map((k) => boxDown(hi[k].tex, TEX_SIZE)),
    ceils: ['ceilPanel', 'ceilConcrete'].map((k) => boxDown(hi[k].tex, TEX_SIZE)),
    predator: spritePredator(),
    companion: spriteCompanion(),
    // Kept under the sprite shader's self-lit threshold so debris reads as
    // debris rather than as glowing bokeh.
    dust: spritePuff('rgba(126,122,114,0.8)', 'rgba(96,93,88,0.3)'),
    spark: spritePuff('rgba(255,238,190,1)', 'rgba(255,170,60,0.5)'),
    cash: spriteCash(),
    data: spriteDataDrive(),
    drone: spriteDrone(),
    camera: spriteCamera(),
    exit: spriteExtraction(),
    body: spriteBody(),
    locker: spriteLocker(false),
    lockerOpen: spriteLocker(true),
  };
  return cached;
}
