// @ts-check
// Stateless texture helpers injected into 2D canvas modules ({ tex }): paper, leather, velvet…
// Same seed → same texture. Everything is drawn with drawImage/fill/stroke (never putImageData), so it
// follows the current clip and transform and stays the same at any export scale (--scale 2) and in SVG export
// (fibers and mottle stay vector; grain is embedded as an image there).

/** Seeded PRNG (mulberry32): returns () => number in [0, 1). @param {number} [seed] */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @type {CanvasRenderingContext2D | undefined} */
let probe;

/** The same colour with alpha 0, so gradients fade without a grey fringe. @param {string} color */
function transparent(color) {
  // A real canvas normalises any CSS colour to '#rrggbb' or 'rgba(r, g, b, a)' (the SVG context would not).
  probe ??= /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d'));
  probe.fillStyle = color;
  const c = String(probe.fillStyle);
  if (c[0] !== '#') return c.replace(/,\s*[\d.]+\)$/, ', 0)');
  const n = parseInt(c.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, 0)`;
}

/**
 * Fine light/dark noise over what is already drawn in the rect (default 'source-atop': transparent areas stay
 * transparent). cell > 1 gives softer, blotchier noise.
 * @param {CanvasRenderingContext2D} ctx @param {number} x @param {number} y @param {number} w @param {number} h
 * @param {{ seed?: number, amount?: number, cell?: number, mode?: GlobalCompositeOperation }} [opts]
 */
export function grain(ctx, x, y, w, h, { seed = 1, amount = 0.08, cell = 1, mode = 'source-atop' } = {}) {
  const gw = Math.max(1, Math.ceil(w / cell)), gh = Math.max(1, Math.ceil(h / cell));
  const noise = Object.assign(document.createElement('canvas'), { width: gw, height: gh });
  const nctx = /** @type {CanvasRenderingContext2D} */ (noise.getContext('2d'));
  const img = nctx.createImageData(gw, gh);
  const rand = rng(seed);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = rand() * 2 - 1; // < 0 darkens, > 0 lightens
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v > 0 ? 255 : 0;
    img.data[i + 3] = Math.abs(v) * amount * 255;
  }
  nctx.putImageData(img, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = mode;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(noise, x, y, w, h);
  ctx.restore();
}

/**
 * Short curved strokes scattered over the rect: paper fibres, leather creases, hair scratches.
 * @param {CanvasRenderingContext2D} ctx @param {number} x @param {number} y @param {number} w @param {number} h
 * @param {{ seed?: number, count?: number, color?: string, length?: number, width?: number, angle?: number, spread?: number }} [opts]
 *   angle/spread in radians: fibres point along angle ± spread (default: any direction).
 */
export function fibers(ctx, x, y, w, h, { seed = 1, count = 80, color = 'rgba(90, 60, 30, 0.22)', length = 14, width = 0.8, angle = 0, spread = Math.PI } = {}) {
  const rand = rng(seed);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  for (let i = 0; i < count; i++) {
    const px = x + rand() * w, py = y + rand() * h;
    const a = angle + (rand() * 2 - 1) * spread;
    const len = length * (0.5 + rand());
    const bend = (rand() - 0.5) * len * 0.5;
    const dx = Math.cos(a) * len, dy = Math.sin(a) * len;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.quadraticCurveTo(px + dx / 2 - dy / len * bend, py + dy / 2 + dx / len * bend, px + dx, py + dy);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Soft blotches that fade to nothing: stains, foxing, worn patches, uneven dye.
 * @param {CanvasRenderingContext2D} ctx @param {number} x @param {number} y @param {number} w @param {number} h
 * @param {{ seed?: number, count?: number, color?: string, radius?: [number, number] }} [opts] radius: [min, max]
 */
export function mottle(ctx, x, y, w, h, { seed = 1, count = 12, color = 'rgba(140, 90, 40, 0.12)', radius = [10, 40] } = {}) {
  const rand = rng(seed);
  const clear = transparent(color);
  ctx.save();
  for (let i = 0; i < count; i++) {
    const r = radius[0] + rand() * (radius[1] - radius[0]);
    ctx.save();
    ctx.translate(x + rand() * w, y + rand() * h);
    ctx.rotate(rand() * Math.PI);
    ctx.scale(1, 0.55 + rand() * 0.45);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
    g.addColorStop(0, color);
    g.addColorStop(1, clear);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

export const tex = Object.freeze({ rng, grain, fibers, mottle });
