// @ts-check
// 2D side of the sandbox runtime: live preview of canvas / SVG / HTML sources, clips, sprite sheets and image export.
import { coverage, encodeImage, imageView, loadImageSource } from '../../src/core/2d/image.js';
import { svgSheet } from '../../src/core/2d/svg2d.js';
import { send } from './send.js';

const view2d = document.createElement('canvas');
view2d.style.display = 'none'; // inline display, not [hidden]: an inline display would override [hidden]
view2d.title = 'Click: animation ⇄ whole sheet';
document.body.append(view2d);
const liveCanvas = document.createElement('canvas'); // reused offscreen buffer for live vector/pixel frames
/** @type {import('../../src/core/2d/image.js').LoadedImageSource | null} */
let source2d = null;
/** @type {import('../../src/core/2d/image.js').RenderedImage | null} */
let baked2d = null;
/** @type {string | null} */
let clip2d = null;
/** @type {'auto' | 'smooth' | 'crisp'} */
let smoothMode = 'auto';
let visible = false, dark = true, sheetView = false, playing2d = true;
let raf2d = 0, runGen2d = 0, startTime2d = 0, elapsed2d = 0, rendering2d = false;
let viewW = 0, viewH = 0, viewDpr = 1;

function sizeView2d() {
  const W = innerWidth, H = innerHeight, dpr = Math.min(devicePixelRatio, 2);
  if (W === viewW && H === viewH && dpr === viewDpr) return;
  viewW = W;
  viewH = H;
  viewDpr = dpr;
  view2d.width = W * dpr;
  view2d.height = H * dpr;
}

/** @param {number} scale */
function resolveSmooth(scale) {
  if (smoothMode === 'smooth') return true;
  if (smoothMode === 'crisp') return false;
  return scale < 2;
}

/** @param {HTMLCanvasElement} img @param {number} logicalW @param {number} logicalH */
function blit2d(img, logicalW, logicalH) {
  sizeView2d();
  const W = viewW, H = viewH, dpr = viewDpr;
  const ctx = /** @type {CanvasRenderingContext2D} */ (view2d.getContext('2d'));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = dark ? '#111318' : '#f2f3f5';
  ctx.fillRect(0, 0, W, H);
  let scale = Math.min((W - 32) / logicalW, (H - 32) / logicalH);
  const useSmooth = resolveSmooth(scale);
  if (!useSmooth && scale >= 2) scale = Math.floor(scale); // whole-number zoom keeps pixel art crisp
  const dw = logicalW * scale, dh = logicalH * scale, x = (W - dw) / 2, y = (H - dh) / 2;
  for (let cy = 0; cy < dh; cy += 10) { // checkerboard shows transparency
    for (let cx = 0; cx < dw; cx += 10) {
      ctx.fillStyle = ((cx + cy) / 10) % 2 ? (dark ? '#2a2d35' : '#d9dbe0') : (dark ? '#1e2027' : '#ffffff');
      ctx.fillRect(x + cx, y + cy, Math.min(10, dw - cx), Math.min(10, dh - cy));
    }
  }
  ctx.imageSmoothingEnabled = useSmooth;
  if (useSmooth) ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, img.width, img.height, x, y, dw, dh);
}

function stop2d() {
  cancelAnimationFrame(raf2d);
  raf2d = 0;
}

async function ensureBaked() {
  if (!source2d) throw new Error('nothing to export yet');
  if (!baked2d || baked2d.clip !== clip2d) baked2d = await source2d.bakeSheet(clip2d);
  return baked2d;
}

/** @param {number | null} pngBytes */
function sendStats2d(pngBytes) {
  if (!source2d) return;
  const spec = source2d.getClip(clip2d);
  send({
    type: 'stats2d',
    kind: source2d.kind,
    width: source2d.width,
    height: source2d.height,
    frames: spec.frames,
    fps: spec.fps,
    duration: spec.duration,
    sheetWidth: spec.sheetWidth,
    sheetHeight: spec.sheetHeight,
    pngBytes,
    clips: source2d.clipNames,
    clip: spec.name,
    smoothMode,
    playing: playing2d,
    sheetView,
  });
}

function sendView2d() {
  send({ type: 'view2d', smoothMode, playing: playing2d, sheetView });
}

/** Draw one live frame (or the whole sheet) at the current elapsed2d time. @param {number} gen */
async function draw2d(gen = runGen2d) {
  if (!source2d || gen !== runGen2d || rendering2d) return;
  rendering2d = true;
  try {
    if (sheetView) {
      const sheet = await ensureBaked();
      if (gen !== runGen2d) return;
      blit2d(sheet.canvas, sheet.canvas.width, sheet.canvas.height);
      return;
    }
    if (source2d.kind !== 'canvas') {
      const img = await ensureBaked();
      if (gen !== runGen2d) return;
      blit2d(img.canvas, img.width, img.height);
      return;
    }
    const spec = source2d.getClip(clip2d);
    const { width, height } = source2d;
    sizeView2d();
    const scale = Math.min((viewW - 32) / width, (viewH - 32) / height);
    const oversample = smoothMode === 'smooth'
      ? Math.min(4, Math.max(1, scale * viewDpr), 4096 / Math.max(width, height))
      : 1;
    const tw = Math.max(1, Math.round(width * oversample));
    const th = Math.max(1, Math.round(height * oversample));
    if (liveCanvas.width !== tw || liveCanvas.height !== th) {
      liveCanvas.width = tw;
      liveCanvas.height = th;
    }
    const lctx = /** @type {CanvasRenderingContext2D} */ (liveCanvas.getContext('2d'));
    if (typeof lctx.reset === 'function') lctx.reset();
    else { liveCanvas.width = tw; }
    if (tw !== width || th !== height) lctx.setTransform(tw / width, 0, 0, th / height, 0, 0);
    const t = spec.duration > 0
      ? (spec.loop ? elapsed2d % spec.duration : Math.min(elapsed2d, spec.duration))
      : 0;
    await source2d.renderFrame(lctx, { clip: clip2d, t });
    if (gen !== runGen2d) return;
    blit2d(liveCanvas, width, height);
  } catch (err) {
    stop2d();
    const e = /** @type {Error} */ (err);
    send({ type: 'error', message: `${e.name}: ${e.message}` });
  } finally {
    rendering2d = false;
  }
}

async function start2d() {
  stop2d();
  if (!source2d || !visible) return;
  const gen = runGen2d;
  const spec = source2d.getClip(clip2d);
  await draw2d(gen);
  if (gen !== runGen2d || sheetView || source2d.kind !== 'canvas' || (spec.frames < 2 && spec.duration <= 0) || !playing2d) return;
  startTime2d = performance.now() - elapsed2d * 1000;
  const tick = (/** @type {number} */ now) => {
    if (gen !== runGen2d || !visible || sheetView || !playing2d) return;
    elapsed2d = (now - startTime2d) / 1000;
    void draw2d(gen);
    if (!spec.loop && spec.duration > 0 && elapsed2d >= spec.duration) {
      elapsed2d = spec.duration;
      playing2d = false;
      sendView2d();
      return;
    }
    raf2d = requestAnimationFrame(tick);
  };
  raf2d = requestAnimationFrame(tick);
}

view2d.addEventListener('click', () => {
  if (!source2d) return;
  const spec = source2d.getClip(clip2d);
  if (spec.frames < 2) return;
  sheetView = !sheetView;
  sendView2d();
  void start2d();
});

addEventListener('resize', () => { if (visible) void draw2d(); });

// ------------------------------------------------------------------ what the message router calls

/** Show or hide the preview; animation stops while hidden. @param {boolean} on */
export function setVisible2d(on) {
  visible = on;
  view2d.style.display = on ? 'block' : 'none';
  if (!on) stop2d();
}

/** Replies carry the run's id (the AI loop waits for them) and whether the result is empty.
 * @param {string} code @param {number} [id] */
export async function run2d(code, id) {
  stop2d();
  const gen = ++runGen2d;
  try {
    const src = await loadImageSource(code);
    if (gen !== runGen2d) return;
    source2d = src;
    baked2d = null;
    clip2d = clip2d && src.clipNames.includes(clip2d) ? clip2d : src.defaultClip;
    smoothMode = src.smooth === true ? 'smooth' : src.smooth === false ? 'crisp' : 'auto';
    elapsed2d = 0;
    playing2d = true;
    const spec = src.getClip(clip2d);
    if (spec.frames < 2) sheetView = false;

    const smallSheet = spec.sheetWidth * spec.sheetHeight <= 1024 * 1024;
    let empty = false;
    /** @type {number | null} */ let pngBytes = null;
    if (src.kind !== 'canvas' || smallSheet || sheetView) {
      baked2d = await src.bakeSheet(clip2d);
      if (gen !== runGen2d) return;
      empty = coverage(baked2d.canvas) === 0;
      pngBytes = (await encodeImage(baked2d.canvas, 'image/png')).byteLength;
    } else {
      liveCanvas.width = src.width;
      liveCanvas.height = src.height;
      const lctx = /** @type {CanvasRenderingContext2D} */ (liveCanvas.getContext('2d'));
      await src.renderFrame(lctx, { clip: clip2d, frame: 0 });
      empty = coverage(liveCanvas) === 0;
      if (empty && spec.frames > 1) {
        if (typeof lctx.reset === 'function') lctx.reset();
        else liveCanvas.width = src.width;
        await src.renderFrame(lctx, { clip: clip2d, frame: Math.floor(spec.frames / 2) });
        empty = coverage(liveCanvas) === 0;
      }
    }
    if (gen !== runGen2d) return;
    sendStats2d(pngBytes);
    await start2d();
    send({ type: 'ok', id, empty });
  } catch (err) {
    const e = /** @type {Error} */ (err);
    send({ type: 'error', id, message: `${e.name}: ${e.message}` });
  }
}

/** @param {boolean} on */
export function setTheme2d(on) {
  dark = on;
  if (visible) void draw2d();
}

/** Preview bar: setClip, setSmooth, setPlaying, setSheetView. @param {{ type: string, clip?: string | null, mode?: string, playing?: boolean, sheet?: boolean }} msg */
export async function control2d(msg) {
  if (msg.type === 'setSmooth') {
    smoothMode = msg.mode === 'smooth' || msg.mode === 'crisp' ? msg.mode : 'auto';
    sendView2d();
    if (visible) void draw2d();
    return;
  }
  if (!source2d) return;
  if (msg.type === 'setClip') {
    clip2d = msg.clip ?? source2d.defaultClip;
    baked2d = null;
    elapsed2d = 0;
    playing2d = true;
    const spec = source2d.getClip(clip2d);
    if (spec.frames < 2) sheetView = false;
    /** @type {number | null} */ let pngBytes = null;
    if (spec.sheetWidth * spec.sheetHeight <= 1024 * 1024 || sheetView) {
      baked2d = await source2d.bakeSheet(clip2d);
      pngBytes = (await encodeImage(baked2d.canvas, 'image/png')).byteLength;
    }
    sendStats2d(pngBytes);
  } else if (msg.type === 'setPlaying') {
    const spec = source2d.getClip(clip2d);
    playing2d = !!msg.playing;
    if (playing2d && !spec.loop && spec.duration > 0 && elapsed2d >= spec.duration) elapsed2d = 0;
    sendView2d();
  } else if (msg.type === 'setSheetView') {
    sheetView = !!msg.sheet;
    sendView2d();
  }
  await start2d();
}

/** svg (canvas module → vector), or png / jpg / webp with an optional '@N' scale ('png@2'). @param {string} fmt */
export async function export2d(fmt) {
  if (fmt === 'svg') { // SVG sources are downloaded as-is by the editor
    if (!source2d) throw new Error('nothing to export yet');
    const spec = source2d.getClip(clip2d);
    const buffer = new TextEncoder().encode(await svgSheet(source2d, clip2d)).buffer;
    const base = spec.name && source2d.clipNames.length > 1
      ? `${spec.name}-${spec.frames > 1 ? 'spritesheet' : 'image'}`
      : (spec.frames > 1 ? 'spritesheet' : 'image');
    send({ type: 'file', buffer, filename: `${base}.svg`, mime: 'image/svg+xml' }, [buffer]);
    return;
  }
  const [format, times = '1'] = fmt.split('@');
  const mime = /** @type {const} */ ({ png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' })[/** @type {'png'} */ (format)];
  if (!mime) throw new Error(`unknown format ${fmt}`);
  const scale = Number(times);
  // The preview keeps its 1× bake; a scaled export is baked on its own.
  const sheet = scale > 1 && source2d?.kind === 'canvas' ? await source2d.bakeSheet(clip2d, scale) : await ensureBaked();
  const buffer = await encodeImage(sheet.canvas, mime);
  if (mime === 'image/png' && sheet.scale === 1) sendStats2d(buffer.byteLength);
  const base = sheet.clip && sheet.clips.length > 1
    ? `${sheet.clip}-${sheet.frames > 1 ? 'spritesheet' : 'image'}`
    : (sheet.frames > 1 ? 'spritesheet' : 'image');
  send({ type: 'file', buffer, filename: `${base}${sheet.scale > 1 ? `@${sheet.scale}x` : ''}.${format}`, mime }, [buffer]);
}

/** AI visual critique: the baked image, sized for a vision model. */
export async function capture2d() {
  return imageView((await ensureBaked()).canvas);
}

/** Preview state for devtools and the end-to-end test. */
export const state2d = () => ({ clip: clip2d, smoothMode, playing: playing2d, sheetView });
