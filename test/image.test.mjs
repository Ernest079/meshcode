// 2D: code → PNG / JPG / WebP. Every 2D example must render at its declared size and not be empty.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildImageFile, buildSvgFile, withPage } from '../src/browser.mjs';
import { detectKind } from '../src/core/2d/image.js';
import { ease, rig } from '../src/core/2d/rig2d.js';

/** Width/height from a PNG's IHDR chunk. @param {Buffer} png */
const pngSize = (png) => {
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG', 'PNG signature');
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
};
const tmpFile = async (/** @type {string} */ name, /** @type {string} */ body) => {
  const file = path.join(await mkdtemp(path.join(tmpdir(), 'meshcode-')), name);
  await writeFile(file, body);
  return file;
};

test('detectKind: canvas module, SVG (with prolog/comments), HTML', () => {
  assert.equal(detectKind('export default (ctx) => {}'), 'canvas');
  assert.equal(detectKind('<?xml version="1.0"?>\n<!-- icon -->\n<svg viewBox="0 0 1 1"></svg>'), 'svg');
  assert.equal(detectKind('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x"><svg></svg>'), 'svg');
  assert.equal(detectKind('<!-- size: 10x10 --><style></style><div></div>'), 'html');
  assert.equal(detectKind('<!doctype html><p>hi</p>'), 'html');
});

for (const file of readdirSync('examples/2d')) {
  test(`examples/2d/${file} renders to PNG at its declared size`, async () => {
    const { bytes, meta } = await buildImageFile(`examples/2d/${file}`, 'image/png');
    assert.deepEqual(pngSize(bytes), [meta.sheetWidth, meta.sheetHeight]);
    assert.equal(meta.sheetWidth, meta.width * meta.columns);
    assert.equal(meta.sheetHeight, meta.height * Math.ceil(meta.frames / meta.columns));
    assert.ok(meta.coverage > 0.05, `mostly empty image (${meta.coverage})`);
  });
}

test('sprite sheets: frames laid out by columns', async () => {
  const file = await tmpFile('sheet.js', `export const size = [10, 8]; export const frames = 5; export const columns = 2;
    export default (ctx, { frame }) => { ctx.fillStyle = '#f00'; ctx.fillRect(0, 0, 2 + frame, 8); };`);
  const { bytes, meta } = await buildImageFile(file, 'image/png');
  assert.deepEqual(pngSize(bytes), [20, 24]); // 2 columns × 3 rows
  assert.equal(meta.frames, 5);
});

test('export scale: frames drawn at N× in the same logical coordinates; bad scales rejected', async () => {
  const file = await tmpFile('scaled.js', `export const size = [10, 8]; export const frames = 3; export const columns = 2;
    export default (ctx, { width, height }) => { ctx.fillStyle = '#f00'; ctx.fillRect(0, 0, width / 2, height); };`);
  const one = await buildImageFile(file, 'image/png');
  const two = await buildImageFile(file, 'image/png', undefined, undefined, 2);
  assert.deepEqual(pngSize(two.bytes), [40, 32]); // (10 × 2 columns) × 2, (8 × 2 rows) × 2
  assert.equal(two.meta.scale, 2);
  assert.equal(two.meta.coverage, one.meta.coverage); // same drawing, more pixels
  await assert.rejects(buildImageFile(file, 'image/png', undefined, undefined, 1.5), /whole number from 1 to 8/);
});

test('tex: seeded, stays on what is drawn, same look at 2×', async () => {
  const file = await tmpFile('paper.js', `export const size = [64, 32];
    export default (ctx, { width, height, tex }) => {
      ctx.fillStyle = '#e2be82';
      ctx.fillRect(0, 0, width / 2, height); // left half only
      tex.grain(ctx, 0, 0, width, height, { seed: 3, amount: 0.3 });
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, width / 2, height); ctx.clip();
      tex.mottle(ctx, 0, 0, width, height, { seed: 4, count: 6, color: 'rgba(120, 70, 20, 0.4)' });
      tex.fibers(ctx, 0, 0, width, height, { seed: 5, count: 30 });
      ctx.restore();
      const r = tex.rng(9);
      if (r() !== tex.rng(9)()) throw new Error('rng is not seeded');
    };`);
  const a = await buildImageFile(file, 'image/png');
  const b = await buildImageFile(file, 'image/png');
  assert.ok(a.bytes.equals(b.bytes), 'same seed → same pixels');
  assert.equal(a.meta.coverage, 0.5); // grain (source-atop) and clipped mottle/fibres never touch the empty half
  assert.equal((await buildImageFile(file, 'image/png', undefined, undefined, 2)).meta.coverage, 0.5);
});

/** Share of pixels (0..1) where the SVG export, drawn back onto a canvas, visibly differs from the canvas render. @param {string} code @param {string} svg */
const svgDiff = (code, svg) => withPage({}, (page) => page.evaluate(async ({ code, svg }) => {
  const { renderImage } = await import('/meshcode/core/2d/image.js');
  const ref = (await renderImage(code)).canvas;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const out = Object.assign(document.createElement('canvas'), { width: ref.width, height: ref.height });
  const octx = /** @type {CanvasRenderingContext2D} */ (out.getContext('2d'));
  octx.drawImage(img, 0, 0);
  const a = /** @type {CanvasRenderingContext2D} */ (ref.getContext('2d')).getImageData(0, 0, ref.width, ref.height).data;
  const b = octx.getImageData(0, 0, ref.width, ref.height).data;
  let off = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]), Math.abs(a[i + 3] - b[i + 3])) > 48) off++;
  }
  return off / (a.length / 4);
}, { code, svg }));

test('SVG export: canvas quirks svgcanvas gets wrong come out like the canvas render', async () => {
  // Each line is a case that used to break: canvas-sized translucent fillRect, clip right after fill,
  // stroke under a gradient fillStyle, arc under rotate + non-uniform scale, refilling one path,
  // a glow around a small dot, roundRect under translate, and tex textures.
  const file = await tmpFile('quirks.js', `export const size = [128, 96];
    export default (ctx, { width, height, tex }) => {
      const bg = ctx.createLinearGradient(0, 0, 0, height); bg.addColorStop(0, '#334'); bg.addColorStop(1, '#112');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.1)'; ctx.fillRect(0, 0, width, height);
      ctx.save(); ctx.beginPath(); ctx.roundRect(8, 8, 80, 80, 12); ctx.fillStyle = '#8a4ac0'; ctx.fill(); ctx.clip();
      tex.mottle(ctx, 8, 8, 80, 80, { seed: 2, count: 5, color: 'rgba(120, 255, 180, 0.5)', radius: [8, 20] });
      tex.fibers(ctx, 8, 8, 80, 80, { seed: 3, count: 40, color: 'rgba(255, 255, 255, 0.4)' });
      ctx.restore();
      ctx.fillStyle = bg; ctx.strokeStyle = '#c8b6ff'; ctx.lineWidth = 3; ctx.beginPath(); ctx.roundRect(8, 8, 80, 80, 12); ctx.stroke();
      ctx.save(); ctx.translate(48, 48); ctx.rotate(0.6); ctx.scale(1, 0.5);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 20); g.addColorStop(0, '#ffca63'); g.addColorStop(1, 'rgba(255, 202, 99, 0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, 20, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      ctx.beginPath(); ctx.arc(24, 72, 10, 0, Math.PI * 2); ctx.fillStyle = '#f00'; ctx.fill(); ctx.fillStyle = 'rgba(0, 0, 255, 0.5)'; ctx.fill();
      ctx.save(); ctx.shadowColor = '#7ee8b2'; ctx.shadowBlur = 8; ctx.fillStyle = '#7ee8b2';
      ctx.beginPath(); ctx.arc(76, 20, 3, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      ctx.save(); ctx.translate(96, 8); ctx.strokeStyle = '#ff6b6b'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.roundRect(0, 0, 24, 60, 6); ctx.stroke(); ctx.restore();
    };`);
  const { svg, meta } = await buildSvgFile(file);
  assert.match(svg, /^<svg[^>]* width="128" height="96"/);
  assert.ok(meta.paths > 50 && meta.gradients > 5 && meta.shadows === 1, JSON.stringify(meta));
  const diff = await svgDiff(await readFile(file, 'utf8'), svg);
  assert.ok(diff < 0.005, `${(diff * 100).toFixed(2)}% of pixels differ from the canvas render`);
});

for (const file of readdirSync('examples/2d').filter((f) => f.endsWith('.js'))) {
  test(`examples/2d/${file} exports to an SVG that looks like its PNG`, async () => {
    const { svg } = await buildSvgFile(`examples/2d/${file}`);
    const diff = await svgDiff(await readFile(`examples/2d/${file}`, 'utf8'), svg);
    assert.ok(diff < 0.01, `${(diff * 100).toFixed(2)}% of pixels differ from the canvas render`);
  });
}

test('JPEG and WebP outputs carry the right signatures', async () => {
  const jpg = (await buildImageFile('examples/2d/item-icons.svg', 'image/jpeg')).bytes;
  assert.deepEqual([...jpg.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  const webp = (await buildImageFile('examples/2d/item-icons.svg', 'image/webp')).bytes;
  assert.equal(webp.subarray(0, 4).toString('latin1'), 'RIFF');
  assert.equal(webp.subarray(8, 12).toString('latin1'), 'WEBP');
});

test('forgiving HTML (void tags, named entities) still renders', async () => {
  const file = await tmpFile('loose.html', '<!-- size: 120x40 --><style>p{margin:0;background:#4f46e5;color:#fff}</style><p>one<br>two&nbsp;&copy;<img></p>');
  const { bytes, meta } = await buildImageFile(file, 'image/png');
  assert.deepEqual(pngSize(bytes), [120, 40]);
  assert.ok(meta.coverage > 0.2);
});

test('clear errors: invalid SVG and absurd sizes', async () => {
  await assert.rejects(buildImageFile(await tmpFile('bad.svg', '<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>'), 'image/png'), /invalid SVG/);
  await assert.rejects(buildImageFile(await tmpFile('huge.js', 'export const size = [50000, 10]; export default () => {};'), 'image/png'), /between 1 and 8192/);
});

test('rig2d: stateless easing, analytical spring, phase/pingpong/remap, and volume-preserving node', () => {
  assert.equal(ease.linear(0.4), 0.4);
  assert.equal(ease.inOutCubic(0.5), 0.5);
  assert.ok(ease.outBack(0.6) > 1, 'outBack overshoots past 1');
  assert.equal(ease.outElastic(0), 0);
  assert.equal(ease.outElastic(1), 1);
  assert.ok(Math.abs(ease.outBounce(1) - 1) < 1e-6);

  // Analytical spring: 0 at t <= 0, overshoots when underdamped, converges to 1, 100% deterministic.
  assert.equal(ease.spring(0), 0);
  assert.equal(ease.spring(-0.5), 0);
  const under = ease.spring(0.25, { stiffness: 180, damping: 10 });
  assert.ok(under > 1, `underdamped spring overshoots (${under})`);
  assert.equal(ease.spring(0.25, { stiffness: 180, damping: 10 }), under, 'stateless & deterministic');
  assert.ok(Math.abs(ease.spring(5) - 1) < 1e-4, 'converges to 1');
  assert.ok(Math.abs(ease.spring(5, { stiffness: 100, damping: 20 }) - 1) < 1e-4, 'critically damped converges');
  assert.ok(Math.abs(ease.spring(5, { stiffness: 100, damping: 40 }) - 1) < 1e-4, 'overdamped converges');

  assert.ok(Math.abs(rig.phase(0.1, 0.25) - 0.85) < 1e-9);
  assert.ok(Math.abs(rig.pingpong(0.5) - 1) < 1e-9);
  assert.ok(Math.abs(rig.pingpong(0.75) - 0.5) < 1e-9);
  assert.equal(rig.lerp(10, 20, 0.25), 12.5);
  assert.equal(rig.clamp(5, 0, 2), 2);
  assert.ok(Math.abs(rig.remap(0.35, 0.2, 0.5, 0, 1) - 0.5) < 1e-9);

  // rig.node: saves/restores even on throw, applies volume-preserving squash (sx = 1/squash, sy = squash).
  /** @type {any[]} */ const calls = [];
  const fakeCtx = /** @type {any} */ ({
    globalAlpha: 1,
    save: () => calls.push(['save']),
    restore: () => calls.push(['restore']),
    translate: (/** @type {number} */ x, /** @type {number} */ y) => calls.push(['translate', x, y]),
    rotate: (/** @type {number} */ r) => calls.push(['rotate', r]),
    scale: (/** @type {number} */ sx, /** @type {number} */ sy) => calls.push(['scale', sx, sy]),
  });
  rig.node(fakeCtx, { x: 10, y: 20, rot: 0.5, squash: 1.25 }, () => calls.push(['draw']));
  const scaleCall = calls.find((c) => c[0] === 'scale');
  assert.ok(scaleCall && Math.abs(scaleCall[1] * scaleCall[2] - 1) < 1e-9, 'squash preserves volume');
  assert.equal(calls[0][0], 'save');
  assert.equal(calls.at(-1)[0], 'restore');

  calls.length = 0;
  assert.throws(() => rig.node(fakeCtx, { x: 1 }, () => { throw new Error('boom'); }), /boom/);
  assert.equal(calls.at(-1)[0], 'restore', 'restores ctx even if drawFn throws');
});

test('2D rigging runtime: duration+fps, auto-grid columns for 512×512×24, clips, and injected ease/rig', async () => {
  // Auto-grid: 24 frames at 512×512 would be 12288px in one row (> 8192); auto-columns wraps cleanly into a valid grid.
  const autoGrid = await tmpFile('autogrid.js', `export const size = [512, 512];
    export const duration = 1; export const fps = 24; export const smooth = true;
    export default (ctx, { width, height, t, u, ease, rig }) => {
      rig.node(ctx, { x: width / 2, y: height / 2, squash: 1 + 0.1 * Math.sin(u * Math.PI * 2) }, () => {
        ctx.fillStyle = '#7c3aed';
        ctx.beginPath();
        ctx.ellipse(0, 0, 80 * ease.outBack(Math.min(1, t + 0.2)), 80, 0, 0, Math.PI * 2);
        ctx.fill();
      });
    };`);
  const gridOut = await buildImageFile(autoGrid, 'image/png');
  assert.equal(gridOut.meta.frames, 24);
  assert.ok(gridOut.meta.columns < 24 && gridOut.meta.sheetWidth <= 8192 && gridOut.meta.sheetHeight <= 8192);
  assert.deepEqual(pngSize(gridOut.bytes), [gridOut.meta.sheetWidth, gridOut.meta.sheetHeight]);
  assert.ok(gridOut.meta.coverage > 0.05);

  // Multi-clip module: different frame counts and distinct pixels per clip, plus clear error on unknown clip.
  const multi = await tmpFile('clips.js', `export const size = [64, 64]; export const smooth = true;
    export const clips = {
      idle: { duration: 0.5, fps: 8, loop: true },
      celebrate: { frames: 6, fps: 12, loop: false },
    };
    export default (ctx, { width, height, clip, u, rig }) => {
      ctx.fillStyle = clip === 'celebrate' ? '#f59e0b' : '#4f46e5';
      rig.node(ctx, { x: width / 2, y: height / 2, rot: u * Math.PI }, () => ctx.fillRect(-16, -16, 32, 32));
    };`);
  const idle = await buildImageFile(multi, 'image/png');
  assert.equal(idle.meta.clip, 'idle');
  assert.deepEqual(idle.meta.clips, ['idle', 'celebrate']);
  assert.equal(idle.meta.frames, 4);
  assert.deepEqual(pngSize(idle.bytes), [256, 64]);

  const celeb = await buildImageFile(multi, 'image/png', 0.92, 'celebrate');
  assert.equal(celeb.meta.clip, 'celebrate');
  assert.equal(celeb.meta.frames, 6);
  assert.deepEqual(pngSize(celeb.bytes), [384, 64]);

  await assert.rejects(buildImageFile(multi, 'image/png', 0.92, 'missing'), /unknown clip "missing"/);
});
