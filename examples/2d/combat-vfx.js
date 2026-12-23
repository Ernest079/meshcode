// Combat VFX sprite sheets — four one-shot effects as clips of one module: an explosion (a gradient
// fireball that cools into smoke, a shockwave ring and embers), a sword slash (a crescent swept along
// an arc), a hit spark (a star burst with outBack overshoot) and a smoke puff. Everything is drawn
// from `u` (0 → 1 over the clip), so any frame can be drawn on its own, and fades are alpha, not blend
// modes, so the SVG export matches the PNG.
export const size = [128, 128];
export const smooth = true;
export const clips = {
  explosion: { duration: 0.75, fps: 24 },
  slash:     { duration: 0.35, fps: 24 },
  hit:       { duration: 0.3,  fps: 24 },
  smoke:     { duration: 0.9,  fps: 20 },
};

/** Seeded random numbers: same frame, same sparks. @param {number} seed */
const rng = (seed) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

/** A soft round glow: an opaque centre fading to transparent. @param {CanvasRenderingContext2D} ctx */
function glow(ctx, x, y, r, rgb, alpha) {
  if (r <= 0 || alpha <= 0) return;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(${rgb}, ${alpha})`);
  g.addColorStop(0.45, `rgba(${rgb}, ${alpha * 0.55})`);
  g.addColorStop(1, `rgba(${rgb}, 0)`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/** @param {CanvasRenderingContext2D} ctx @param {number} u @param {typeof import('../../src/core/2d/rig2d.js').ease} ease */
function slash(ctx, u, ease) {
  // The blade's tip sweeps 190° clockwise; the crescent behind it is widest mid-swing and thins as it fades.
  const head = -2.6 + 3.3 * ease.outCubic(Math.min(1, u * 1.4));
  const span = 2.2 * Math.sin(Math.PI * Math.min(1, 0.06 + u * 1.1));
  const fade = 1 - ease.inQuad(Math.max(0, (u - 0.55) / 0.45));
  if (span <= 0.01 || fade <= 0) return;
  const R = 50;
  ctx.save();
  ctx.translate(64, 70);
  ctx.rotate(-0.35);
  ctx.scale(1, 0.62); // an ellipse reads as a swing seen at an angle
  /** A crescent along the arc: sharp at both ends, thickest about two thirds of the way to the tip. */
  const crescent = (/** @type {number} */ r, /** @type {number} */ thick) => {
    const N = 24;
    ctx.beginPath();
    for (let k = 0; k <= N; k++) {
      const a = head - span + (span * k) / N;
      ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    for (let k = N; k >= 0; k--) {
      const a = head - span + (span * k) / N, w = thick * Math.sin(Math.PI * (k / N) ** 1.6);
      ctx.lineTo(Math.cos(a) * (r - w), Math.sin(a) * (r - w));
    }
    ctx.closePath();
  };
  const thick = 18 * fade;
  const g = ctx.createRadialGradient(0, 0, R - thick - 10, 0, 0, R + 6);
  g.addColorStop(0, 'rgba(110, 190, 255, 0)');
  g.addColorStop(0.55, `rgba(140, 210, 255, ${0.55 * fade})`);
  g.addColorStop(1, `rgba(235, 248, 255, ${0.9 * fade})`);
  ctx.fillStyle = g;
  crescent(R + 6, thick + 14); // soft afterimage
  ctx.fill();
  ctx.fillStyle = `rgba(255, 255, 255, ${fade})`;
  crescent(R, thick * 0.5); // hot white edge
  ctx.fill();
  ctx.restore();
}

/** @param {CanvasRenderingContext2D} ctx @param {number} u @param {typeof import('../../src/core/2d/rig2d.js').ease} ease */
function hit(ctx, u, ease) {
  const fade = 1 - ease.inCubic(u);
  glow(ctx, 64, 64, 46 * ease.outCubic(Math.min(1, u * 3)), '255, 230, 150', 0.9 * fade);
  // Star: 8 spikes, long and short alternating, popping out with overshoot.
  const s = ease.outBack(Math.min(1, u * 2.5), 2.2) * (1 - 0.6 * u);
  ctx.save();
  ctx.translate(64, 64);
  ctx.rotate(0.2 + u * 0.6);
  ctx.fillStyle = `rgba(255, 250, 225, ${fade})`;
  ctx.beginPath();
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2, r = (i % 2 ? 7 : i % 4 ? 26 : 38) * s;
    ctx[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  // Sparks flung outward, each a short streak along its direction.
  const r = rng(7);
  ctx.lineCap = 'round';
  for (let i = 0; i < 10; i++) {
    const a = r() * Math.PI * 2, dist = (14 + 40 * ease.outQuad(u)) * (0.7 + r() * 0.5), len = 7 * (1 - u);
    ctx.strokeStyle = `rgba(255, ${190 + Math.round(r() * 60)}, 90, ${fade})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(64 + Math.cos(a) * dist, 64 + Math.sin(a) * dist);
    ctx.lineTo(64 + Math.cos(a) * (dist + len), 64 + Math.sin(a) * (dist + len));
    ctx.stroke();
  }
}

/** @param {CanvasRenderingContext2D} ctx @param {number} u @param {typeof import('../../src/core/2d/rig2d.js').ease} ease @param {any} tex */
function explosion(ctx, u, ease, tex) {
  // Embers, drawn first so they burst out from behind the fireball: thrown on arcs, falling back, cooling.
  const d = rng(11);
  for (let i = 0; i < 9; i++) {
    const a = -Math.PI * (0.1 + d() * 0.8), v = 70 + d() * 40, t = u * 0.75;
    const x = 64 + Math.cos(a) * v * t, y = 66 + Math.sin(a) * v * t + 120 * t * t;
    const s = (1.6 + d() * 1.8) * (1 - u * 0.6);
    ctx.fillStyle = `rgba(255, ${Math.round(200 - 120 * u)}, 60, ${1 - ease.inQuad(u)})`;
    ctx.beginPath();
    ctx.arc(x, y, s, 0, Math.PI * 2);
    ctx.fill();
  }
  // Shockwave ring: fast, thin, gone by mid-clip.
  if (u < 0.55) {
    const k = ease.outCubic(u / 0.55);
    ctx.strokeStyle = `rgba(255, 220, 160, ${0.8 * (1 - k)})`;
    ctx.lineWidth = 6 * (1 - k) + 1;
    ctx.beginPath();
    ctx.ellipse(64, 70, 12 + 50 * k, (12 + 50 * k) * 0.55, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  // Fireball: grows quickly, then its colours cool from white-yellow to red to smoke while it rises.
  const grow = ease.outCubic(Math.min(1, u * 2.2)), cool = ease.inOutQuad(Math.min(1, Math.max(0, (u - 0.25) / 0.6)));
  const R = 10 + 34 * grow, y = 66 - 14 * u, alpha = 1 - ease.inQuad(Math.max(0, (u - 0.6) / 0.4));
  const lerp = (/** @type {number[]} */ a, /** @type {number[]} */ b) => a.map((v, i) => Math.round(v + (b[i] - v) * cool)).join(', ');
  const r = rng(3);
  for (let i = 0; i < 6; i++) { // lumpy edge: six overlapping lobes around the core
    const a = (i / 6) * Math.PI * 2 + r() * 0.5, d = R * 0.45 * grow;
    glow(ctx, 64 + Math.cos(a) * d, y + Math.sin(a) * d * 0.8, R * (0.65 + r() * 0.2), lerp([255, 140, 40], [70, 62, 64]), alpha * 0.9);
  }
  glow(ctx, 64, y, R, lerp([255, 200, 80], [90, 80, 80]), alpha);
  glow(ctx, 64, y, R * 0.55 * (1 - cool), '255, 250, 220', alpha);
  // Soot texture on the cooled cloud, clipped to it.
  if (cool > 0.2) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(64, y, R * 0.9, 0, Math.PI * 2);
    ctx.clip();
    tex.mottle(ctx, 64 - R, y - R, R * 2, R * 2, { seed: 5, count: 7, color: `rgba(40, 36, 40, ${0.35 * cool * alpha})`, radius: [R * 0.2, R * 0.45] });
    ctx.restore();
  }
}

/** @param {CanvasRenderingContext2D} ctx @param {number} u @param {typeof import('../../src/core/2d/rig2d.js').ease} ease */
function smoke(ctx, u, ease) {
  const r = rng(21);
  for (let i = 0; i < 7; i++) {
    const delay = i * 0.06, k = Math.min(1, Math.max(0, (u - delay) / (1 - delay)));
    if (k <= 0) continue;
    const x = 64 + (r() - 0.5) * 36 + (r() - 0.5) * 20 * k, y = 92 - 52 * ease.outQuad(k) - r() * 8;
    const rad = (10 + r() * 6) * (0.6 + 1.2 * ease.outCubic(k));
    const shade = 150 + Math.round(r() * 40);
    glow(ctx, x, y, rad, `${shade}, ${shade - 4}, ${shade}`, 0.75 * (1 - ease.inQuad(k)));
  }
}

export default (ctx, { u, clip, ease, tex }) => {
  if (clip === 'slash') slash(ctx, u, ease);
  else if (clip === 'hit') hit(ctx, u, ease);
  else if (clip === 'explosion') explosion(ctx, u, ease, tex);
  else smoke(ctx, u, ease);
};
