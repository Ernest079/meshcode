// @ts-check
// Canvas module → SVG. The module draws on svgcanvas, a 2D context that writes SVG elements instead of
// pixels, so paths, arcs, gradients, strokes, clips and transforms stay vector (tex.fibers and tex.mottle
// too). What canvas paints per pixel cannot: drawImage of a canvas (tex.grain, pixel buffers) is
// embedded as a PNG. svgcanvas ignores globalCompositeOperation, so clip a texture to its shape.
import { Context } from 'svgcanvas';
import { loadImageSource } from './image.js';

const NS = 'http://www.w3.org/2000/svg';

/**
 * svgcanvas, corrected where it differs from a real canvas, plus what it leaves out
 * (shadows as SVG drop-shadow filters, crisp pixel art).
 */
class SvgContext extends Context {
  /** @param {number} width @param {number} height */
  constructor(width, height) {
    super(width, height);
    this.shadows = 0;
    this.clips = 0;
  }

  /** Canvas clips only what is drawn next and keeps a path already filled; svgcanvas moved that path into the clip. @param {CanvasFillRule} [rule] */
  clip(rule) {
    const el = this.__currentElement;
    const parent = this.__closestGroupOrSvg();
    if (el.nodeName === 'path' && el.getAttribute('fill') === 'none' && el.getAttribute('stroke') === 'none') el.remove(); // never painted
    const id = `clip${this.clips++}`;
    const clipPath = this.__createElement('clipPath', { id });
    clipPath.append(this.__createElement('path', { d: this.__currentDefaultPath, 'clip-rule': rule === 'evenodd' ? 'evenodd' : 'nonzero' }));
    this.__defs.append(clipPath);
    const group = this.__createElement('g', { 'clip-path': `url(#${id})` });
    parent.append(group);
    this.__currentElement = group; // until restore(), which pops back to the group that was current at save()
  }

  /** Canvas can fill (or stroke) one path again with another style; SVG needs another element on top. @param {'fill' | 'stroke'} type */
  __repaint(type) {
    const el = this.__currentElement;
    if (el.nodeName !== 'path' || (el.getAttribute(type) ?? 'none') === 'none') return;
    const copy = this.__createElement('path', {}, true);
    el.after(copy);
    this.__currentElement = copy;
  }

  /** @param {...any} args */
  fill(...args) {
    this.__repaint('fill');
    super.fill(...args);
  }

  /** @param {...any} args */
  stroke(...args) {
    this.__repaint('stroke');
    super.stroke(...args);
  }

  /**
   * As a path, like every other shape, so gradients line up (svgcanvas used a transformed <rect>) and a
   * canvas-sized translucent fill no longer wipes the drawing. Like on a canvas, the current path is kept.
   * @param {number} x @param {number} y @param {number} w @param {number} h
   */
  fillRect(x, y, w, h) {
    const kept = [this.__currentDefaultPath, this.__currentElement, this.__currentPosition];
    this.beginPath();
    this.rect(x, y, w, h);
    this.fill();
    [this.__currentDefaultPath, this.__currentElement, this.__currentPosition] = kept;
  }

  /** svgcanvas drops the rotation of the transform for arcs; its ellipse keeps it. @param {number} x @param {number} y @param {number} r @param {number} a0 @param {number} a1 @param {boolean} [ccw] */
  arc(x, y, r, a0, a1, ccw) {
    this.ellipse(x, y, r, r, 0, a0, a1, ccw);
  }

  /** svgcanvas left the pen at the transformed end point, which bent the next arcTo (roundRect under translate). @param {number} x @param {number} y @param {number} rx @param {number} ry @param {number} rot @param {number} a0 @param {number} a1 @param {boolean} [ccw] */
  ellipse(x, y, rx, ry, rot, a0, a1, ccw) {
    super.ellipse(x, y, rx, ry, rot, a0, a1, ccw);
    if (a0 === a1) return;
    const [ex, ey] = [rx * Math.cos(a1), ry * Math.sin(a1)];
    this.__currentPosition = { x: x + ex * Math.cos(rot) - ey * Math.sin(rot), y: y + ex * Math.sin(rot) + ey * Math.cos(rot) };
  }

  /** Gradients are given in the current transform's coordinates, like on a canvas. @param {any} gradient */
  __transformGradient(gradient) {
    const { a, b, c, d, e, f, isIdentity } = this.getTransform();
    if (!isIdentity) gradient.__root.setAttribute('gradientTransform', `matrix(${a} ${b} ${c} ${d} ${e} ${f})`);
    return gradient;
  }

  /** @param {number} x0 @param {number} y0 @param {number} x1 @param {number} y1 */
  createLinearGradient(x0, y0, x1, y1) {
    return this.__transformGradient(super.createLinearGradient(x0, y0, x1, y1));
  }

  /** @param {number} x0 @param {number} y0 @param {number} r0 @param {number} x1 @param {number} y1 @param {number} r1 */
  createRadialGradient(x0, y0, r0, x1, y1, r1) {
    return this.__transformGradient(super.createRadialGradient(x0, y0, r0, x1, y1, r1));
  }

  /** Called whenever a shape is filled or stroked: apply only that paint, plus a filter if a canvas shadow is active. @param {'fill' | 'stroke'} type */
  __applyStyleToCurrentElement(type) {
    // svgcanvas writes a gradient/pattern fillStyle even when stroking (and vice versa): a stroke-only
    // shape came out filled. Hide the other paint while it styles this one.
    const other = type === 'fill' ? 'strokeStyle' : 'fillStyle';
    const keep = this[other];
    if (typeof keep !== 'string') this[other] = '#000';
    try {
      super.__applyStyleToCurrentElement(type);
    } finally {
      this[other] = keep;
    }
    if (!(this.shadowBlur > 0 || this.shadowOffsetX || this.shadowOffsetY) || /,\s*0\s*\)$/.test(this.shadowColor)) return;
    const id = `shadow${this.shadows++}`;
    const filter = this.__document.createElementNS(NS, 'filter');
    // Region in drawing units, not the shape's box: a glow around a small dot would be cut square.
    const region = { x: -this.width, y: -this.height, width: this.width * 3, height: this.height * 3 };
    for (const [k, v] of Object.entries({ id, filterUnits: 'userSpaceOnUse', ...region, 'color-interpolation-filters': 'sRGB' })) filter.setAttribute(k, String(v));
    const drop = this.__document.createElementNS(NS, 'feDropShadow');
    // Canvas blur is 2σ; canvas offsets ignore the transform, SVG ones follow it (same under uniform scale 1).
    const attrs = { dx: this.shadowOffsetX, dy: this.shadowOffsetY, stdDeviation: this.shadowBlur / 2, 'flood-color': this.shadowColor };
    for (const [k, v] of Object.entries(attrs)) drop.setAttribute(k, String(v));
    filter.append(drop);
    this.__defs.append(filter);
    this.__currentElement.setAttribute('filter', `url(#${id})`);
  }

  /** @param {...any} args */
  drawImage(...args) {
    const parent = this.__closestGroupOrSvg();
    const before = parent.lastChild;
    super.drawImage(...args);
    const img = parent.lastChild;
    if (img === before || img?.nodeName !== 'image') return;
    if (this.globalAlpha < 1) img.setAttribute('opacity', String(this.globalAlpha));
    if (this.imageSmoothingEnabled === false) img.setAttribute('style', 'image-rendering: pixelated');
  }
}

/**
 * Render a loaded canvas module (one frame, or the whole sheet laid out like bakeSheet) as SVG markup.
 * @param {import('./image.js').LoadedImageSource} src @param {string | null} [clipName]
 * @returns {Promise<string>}
 */
export async function svgSheet(src, clipName) {
  if (src.kind !== 'canvas') throw new TypeError('SVG export needs a canvas module (SVG sources already are SVG; HTML is not supported)');
  const spec = src.getClip(clipName);
  const { frames, columns, sheetWidth, sheetHeight } = spec;
  const ctx = new SvgContext(sheetWidth, sheetHeight);
  for (let frame = 0; frame < frames; frame++) {
    ctx.save();
    ctx.translate((frame % columns) * src.width, Math.floor(frame / columns) * src.height);
    if (frames > 1) { // keep each frame (and its shadows) inside its cell, like separate canvases do
      ctx.beginPath();
      ctx.rect(0, 0, src.width, src.height);
      ctx.clip();
    }
    await src.renderFrame(/** @type {any} */ (ctx), { clip: spec.name, frame });
    ctx.restore();
  }
  return ctx.getSerializedSvg(true);
}

/**
 * Canvas module source → SVG markup.
 * @param {string} code @param {{ clip?: string | null }} [opts]
 */
export async function renderSvg(code, opts = {}) {
  return svgSheet(await loadImageSource(code), opts.clip);
}
