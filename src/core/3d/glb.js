// @ts-check
// Browser core: code → Object3D → GLB, GLB → Object3D, and scene stats.
// Runs unchanged in the web app and, through headless Chrome, in the CLI.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

/** @typedef {(three: typeof THREE) => THREE.Object3D | Promise<THREE.Object3D>} ModelFactory */

/**
 * Run a model factory (`export default (THREE) => Object3D`).
 * @param {ModelFactory} factory
 * @param {typeof THREE} [three] the namespace handed to the model (the web viewer passes one that records origins)
 * @returns {Promise<THREE.Object3D>}
 */
export async function runModel(factory, three = THREE) {
  if (typeof factory !== 'function') throw new TypeError('model module must `export default (THREE) => Object3D`');
  const root = await factory(three);
  if (!(root instanceof THREE.Object3D)) throw new TypeError('model factory must return a THREE.Object3D');
  root.updateMatrixWorld(true);
  return root;
}

/**
 * Sample `animate(root, t)` into one AnimationClip: position/quaternion/scale of every node that moves
 * (bones included, so a SkinnedMesh deforms). `animate` must set absolute values from t (no increments).
 * The rest pose left on the nodes is t = 0.
 * @param {THREE.Object3D} root @param {(root: THREE.Object3D, t: number) => void} animate
 * @param {number} duration seconds @param {number} fps samples per second
 * @param {string} [name] clip name
 * @param {boolean} [all] also keep the properties that never move, as two-key constant tracks
 */
export function bakeAnimation(root, animate, duration, fps, name = root.name || 'animation', all = false) {
  if (typeof animate !== 'function') throw new TypeError('`animate` must be a function: export const animate = (root, t) => { … }');
  if (!(duration > 0 && duration <= 600)) throw new RangeError(`\`duration\` must be between 0 and 600 seconds, got ${duration}`);
  if (!Number.isInteger(fps) || fps < 1 || fps > 120) throw new RangeError(`\`fps\` must be a whole number from 1 to 120, got ${fps}`);
  /** @type {THREE.Object3D[]} */ const nodes = [];
  root.traverse((o) => nodes.push(o));
  const PROPS = /** @type {const} */ (['position', 'quaternion', 'scale']);
  const count = Math.round(duration * fps) + 1;
  const times = new Float32Array(count);
  const values = nodes.map(() => ({ position: /** @type {number[]} */ ([]), quaternion: /** @type {number[]} */ ([]), scale: /** @type {number[]} */ ([]) }));
  for (let i = 0; i < count; i++) {
    times[i] = (i / (count - 1)) * duration;
    animate(root, times[i]);
    nodes.forEach((o, k) => { for (const p of PROPS) values[k][p].push(...o[p].toArray()); });
  }
  animate(root, 0);
  root.updateMatrixWorld(true);
  /** @type {THREE.KeyframeTrack[]} */ const tracks = [];
  nodes.forEach((o, k) => {
    for (const p of PROPS) {
      const v = values[k][p], size = p === 'quaternion' ? 4 : 3;
      const moves = v.some((x, j) => Math.abs(x - v[j % size]) > 1e-6);
      if (!moves && !all) continue; // never moves: no track
      const first = v.slice(0, size);
      // By uuid: names need not be unique (PropertyBinding and GLTFExporter both resolve uuids).
      tracks.push(new (p === 'quaternion' ? THREE.QuaternionKeyframeTrack : THREE.VectorKeyframeTrack)(`${o.uuid}.${p}`,
        moves ? times : [0, duration], moves ? v : [...first, ...first]));
    }
  });
  return new THREE.AnimationClip(name, duration, tracks);
}

/** @typedef {{ duration: number, fps?: number }} ClipSpec3D */

/**
 * Run a model module: its default factory, plus the optional animation exports baked into `root.animations`:
 * - one clip:      `duration` (+ `fps`) and `animate(root, t)`;
 * - several clips: `clips = { idle: { duration, fps? }, walk: … }` and `animate(root, t, clip)`.
 * Each clip starts from the pose the factory built, so one clip never leaks into another.
 * The rest pose left on the nodes is the first clip at t = 0.
 * @param {{ default: ModelFactory, animate?: (root: THREE.Object3D, t: number, clip?: string) => void, duration?: number, fps?: number, clips?: Record<string, ClipSpec3D> }} mod
 * @param {typeof THREE} [three]
 */
export async function runModule(mod, three = THREE) {
  const root = await runModel(mod.default, three);
  if (mod.clips !== undefined) {
    const names = mod.clips && typeof mod.clips === 'object' ? Object.keys(mod.clips) : [];
    if (!names.length) throw new TypeError('`clips` must name at least one clip: export const clips = { idle: { duration: 2 }, walk: { duration: 1 } }');
    if (typeof mod.animate !== 'function') throw new TypeError('`clips` needs `animate`: export const animate = (root, t, clip) => { … }');
    const animate = mod.animate;
    /** @type {[THREE.Object3D, number[]][]} */ const built = [];
    root.traverse((o) => built.push([o, [...o.position.toArray(), ...o.quaternion.toArray(), ...o.scale.toArray()]]));
    const restore = () => {
      for (const [o, v] of built) {
        o.position.fromArray(v, 0);
        o.quaternion.fromArray(v, 3);
        o.scale.fromArray(v, 7);
      }
    };
    const baked = names.map((name) => {
      const spec = mod.clips[name] ?? /** @type {ClipSpec3D} */ ({});
      if (!(spec.duration > 0 && spec.duration <= 600)) throw new RangeError(`\`clips.${name}.duration\` must be between 0 and 600 seconds, got ${spec.duration}`);
      restore();
      return bakeAnimation(root, (r, t) => animate(r, t, name), spec.duration, spec.fps ?? mod.fps ?? 30, name, true);
    });
    // A property is keyed in every clip as soon as one clip moves it (or holds it elsewhere): engines that
    // do not reset the pose between clips (Godot) never leave a part where the previous clip put it.
    // Only what every clip holds at one same value is dropped.
    /** @type {Map<string, Set<string>>} */ const held = new Map();
    for (const clip of baked) for (const tr of clip.tracks) {
      const size = tr.getValueSize(), v = tr.values;
      const still = v.every((x, j) => Math.abs(x - v[j % size]) <= 1e-6);
      held.set(tr.name, (held.get(tr.name) ?? new Set()).add(still ? Array.from(v.slice(0, size), (x) => x.toFixed(6)).join() : 'moves'));
    }
    for (const clip of baked) {
      clip.tracks = clip.tracks.filter((tr) => { const h = /** @type {Set<string>} */ (held.get(tr.name)); return h.size > 1 || h.has('moves'); });
      root.animations.push(clip);
    }
    restore();
    animate(root, 0, names[0]);
    root.updateMatrixWorld(true);
  } else if (mod.animate !== undefined) {
    root.animations.push(bakeAnimation(root, mod.animate, /** @type {number} */ (mod.duration), mod.fps ?? 30));
  }
  return root;
}

/**
 * Run model source text (a module with `export default (THREE) => Object3D`), imported from a blob URL.
 * @param {string} code @param {typeof THREE} [three]
 */
export async function runSource(code, three = THREE) {
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  try {
    return await runModule(await import(/* @vite-ignore */ url), three);
  } catch (err) {
    const e = /** @type {Error} */ (err);
    if (/resolve module specifier/i.test(e.message)) e.message += ' — imports are not available here: use the THREE argument';
    throw e;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Export an Object3D as binary glTF.
 * @param {THREE.Object3D} root
 * @returns {Promise<ArrayBuffer>}
 */
export async function exportGLB(root) {
  const out = await new GLTFExporter().parseAsync(root, { binary: true, animations: root.animations });
  if (!(out instanceof ArrayBuffer)) throw new Error('GLTFExporter did not return binary output');
  return out;
}

/**
 * Original encoded bytes of images embedded in a loaded GLB, keyed by THREE.Source,
 * so decompile can write the exact JPEG/PNG back instead of re-encoding decoded pixels.
 * @type {WeakMap<THREE.Source, { bytes: Uint8Array, mimeType: string }>}
 */
export const imageSources = new WeakMap();

/**
 * Parse a GLB (plain or EXT_meshopt_compression) into an Object3D.
 * @param {ArrayBuffer} buffer
 * @returns {Promise<THREE.Object3D>}
 */
export async function loadGLB(buffer) {
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(buffer, '');
  const { parser } = gltf;
  for (const [obj, ref] of parser.associations) {
    if (!(obj instanceof THREE.Texture) || ref.textures === undefined || imageSources.has(obj.source)) continue;
    const def = parser.json.textures[ref.textures];
    // ponytail: webp/avif/basisu extension sources skipped (decompile re-encodes them as PNG); map them if needed.
    if (def.extensions || def.source === undefined) continue;
    const img = parser.json.images[def.source];
    if (img.bufferView === undefined || !img.mimeType) continue;
    imageSources.set(obj.source, { bytes: new Uint8Array(await parser.getDependency('bufferView', img.bufferView)), mimeType: img.mimeType });
  }
  gltf.scene.animations = gltf.animations; // kept so decompile can warn they are not converted
  gltf.scene.updateMatrixWorld(true);
  return gltf.scene;
}

/**
 * Mesh count, triangle count (instances included) and world bounding box.
 * @param {THREE.Object3D} root
 */
export function sceneStats(root) {
  let meshes = 0, instances = 0, triangles = 0;
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const g = o.geometry;
    const tris = (g.index ? g.index.count : g.attributes.position.count) / 3;
    const n = o instanceof THREE.InstancedMesh ? o.count : 1;
    meshes += 1;
    instances += n;
    triangles += tris * n;
  });
  // Non-precise mode on purpose: it is the path that accounts for InstancedMesh instances.
  const box = new THREE.Box3().setFromObject(root);
  return { meshes, instances, triangles, min: box.min.toArray(), max: box.max.toArray() };
}

/**
 * Load a model from a URL: `.glb` is parsed, anything else is imported as a model module.
 * @param {string} url
 * @returns {Promise<THREE.Object3D>}
 */
export async function loadModelURL(url) {
  if (/\.glb(\?|$)/i.test(url)) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return loadGLB(await res.arrayBuffer());
  }
  return runModule(await import(url));
}
