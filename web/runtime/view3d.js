// @ts-check
// 3D side of the sandbox runtime: three.js viewport, pick ↔ code, GLB / engine export, GLB import and AI checks.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { decompile } from '../../src/core/3d/decompile.js';
import { toGodot, toUnity } from '../../src/core/3d/engines.js';
import { materialDiff, silhouetteIoU } from '../../src/core/3d/fidelity.js';
import { exportGLB, loadGLB, runSource, sceneStats } from '../../src/core/3d/glb.js';
import { renderViews } from '../../src/core/3d/views.js';
import { send } from './send.js';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.domElement.style.display = 'block';
document.body.append(renderer.domElement);

const scene = new THREE.Scene();
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
const selection = new THREE.Group(); // outlines of picked / highlighted objects
scene.add(selection);
const grid = new THREE.GridHelper(10, 20, 0x888888, 0x888888);
for (const m of [grid.material].flat()) Object.assign(m, { transparent: true, opacity: 0.35 }); // soft in both themes
scene.add(grid);

// ------------------------------------------------------------------ origins: which code created each object
// User code gets a THREE whose drawable classes record, at construction, where in that code they were
// created (stack frames → offsets, innermost first). Kept in a WeakMap: nothing leaks into exports.
Error.stackTraceLimit = 50;
const SELF = import.meta.url; // this runtime's own blob URL: its frames (three.js included) are skipped
/** @type {WeakMap<THREE.Object3D, number[]>} */
const origins = new WeakMap();
let lineStarts = [0]; // of the code being run
/** @param {any} Base */
const traced = (Base) => class extends Base {
  static [Symbol.hasInstance](/** @type {unknown} */ o) { return o instanceof Base; } // `x instanceof THREE.Mesh` keeps working
  constructor(/** @type {any[]} */ ...args) {
    super(...args);
    /** @type {number[]} */ const at = [];
    for (const line of (new Error().stack ?? '').split('\n')) {
      const m = /(blob:\S+?):(\d+):(\d+)\)?$/.exec(line);
      if (m && m[1] !== SELF) at.push((lineStarts[Number(m[2]) - 1] ?? 0) + Number(m[3]) - 1);
    }
    if (at.length) origins.set(this, at);
  }
};
const TRACED = /** @type {typeof THREE} */ ({
  ...THREE,
  ...Object.fromEntries(['Mesh', 'InstancedMesh', 'SkinnedMesh', 'Points', 'Line', 'LineSegments', 'LineLoop', 'Sprite']
    .map((k) => [k, traced(/** @type {any} */ (THREE)[k])])),
});

/** @type {THREE.Object3D | null} */
let current = null;
/** @type {THREE.AnimationMixer | null} */
let mixer = null; // plays current.animations (baked from the model's `animate` export)
const clock = new THREE.Clock();
/** @type {THREE.Object3D | null} */
let imported = null; // last imported GLB: the reference for AI refine checks
let pendingStats = false;
/** @type {string | null} */
let clip3d = null; // the animation clip being played

/** Play clip3d from its start, stop the others. */
function playClip() {
  if (!mixer || !current) return;
  mixer.stopAllAction();
  const clip = current.animations.find((a) => a.name === clip3d);
  if (clip) mixer.clipAction(clip).play();
}

function resize() {
  const { innerWidth: w, innerHeight: h } = window;
  renderer.setSize(w, h);
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

/** Frame the model: camera on a diagonal, grid at the model's base. @param {THREE.Object3D} root */
function frame(root) {
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-3);
  const dist = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2));
  camera.near = dist / 100;
  camera.far = dist * 100;
  camera.position.copy(center).add(new THREE.Vector3(1, 0.8, 1.2).normalize().multiplyScalar(dist));
  camera.updateProjectionMatrix();
  controls.target.copy(center);
  grid.position.set(center.x, box.min.y, center.z);
  grid.scale.setScalar(Math.max(radius / 2, 0.01));
  raycaster.params.Line.threshold = raycaster.params.Points.threshold = radius * 0.01;
}

// ------------------------------------------------------------------ pick ↔ code

const raycaster = new THREE.Raycaster();
/** @type {THREE.Object3D[]} */
let highlighted = [];

/** Outline objects (one instance of an InstancedMesh if `instance` is given). @param {THREE.Object3D[]} objects @param {number} [instance] */
function highlight(objects, instance) {
  for (const h of /** @type {THREE.Box3Helper[]} */ (selection.children)) {
    h.geometry.dispose();
    /** @type {THREE.Material} */ (h.material).dispose();
  }
  selection.clear();
  highlighted = objects;
  for (const o of objects) {
    const box = new THREE.Box3();
    const inst = /** @type {THREE.InstancedMesh} */ (o);
    if (instance !== undefined && inst.isInstancedMesh) {
      if (!inst.geometry.boundingBox) inst.geometry.computeBoundingBox();
      box.copy(/** @type {THREE.Box3} */ (inst.geometry.boundingBox)).applyMatrix4(inst.getMatrixAt(instance, new THREE.Matrix4())).applyMatrix4(inst.matrixWorld);
    } else {
      box.setFromObject(o);
    }
    const helper = new THREE.Box3Helper(box, 0xfacc15);
    /** @type {THREE.LineBasicMaterial} */ (helper.material).depthTest = false; // visible through other parts
    helper.renderOrder = 1;
    selection.add(helper);
  }
}

/** The frame that best tells this object apart: the one fewest other objects share, innermost on ties
 * (the `part('wing')` call, or the call inside a loop, rather than the `new THREE.Mesh` in the helper).
 * @param {THREE.Object3D} obj */
function bestOrigin(obj) {
  /** @type {Map<number, number>} */ const counts = new Map();
  current?.traverse((o) => { for (const at of origins.get(o) ?? []) counts.set(at, (counts.get(at) ?? 0) + 1); });
  const frames = /** @type {number[]} */ (origins.get(obj));
  return frames.reduce((best, at) => (/** @type {number} */ (counts.get(at)) < /** @type {number} */ (counts.get(best)) ? at : best));
}

// A click (not an orbit drag) picks the nearest object created by the user's code.
/** @type {number[] | null} */ let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downAt || !current || e.button !== 0 || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
  const r = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const hit = raycaster.intersectObject(current, true).find((h) => origins.has(h.object));
  if (!hit) {
    highlight([]);
    return send({ type: 'picked', at: null });
  }
  highlight([hit.object], hit.instanceId);
  send({ type: 'picked', at: bestOrigin(hit.object), name: hit.object.name, instance: hit.instanceId ?? null });
});

/** @param {THREE.Object3D} root */
function show(root) {
  if (current) {
    scene.remove(current);
    current.traverse((o) => {
      const mesh = /** @type {THREE.Mesh} */ (o);
      mesh.geometry?.dispose();
      for (const m of [mesh.material].flat()) m?.dispose();
    });
  }
  mixer?.stopAllAction();
  mixer = root.animations.length ? new THREE.AnimationMixer(root) : null;
  // One clip at a time (several would blend): the one picked before, if this model still has it.
  if (!root.animations.some((a) => a.name === clip3d)) clip3d = root.animations[0]?.name ?? null;
  current = root;
  playClip();
  highlight([]);
  scene.add(root);
  frame(root);
  pendingStats = true;
}

function loop() {
  mixer?.update(clock.getDelta());
  controls.update();
  renderer.render(scene, camera);
  if (pendingStats && current) {
    // renderer.info resets every frame, so read it right after the first frame of the new model.
    pendingStats = false;
    const stats = sceneStats(current);
    exportGLB(current)
      .then((glb) => send({ type: 'stats', stats, drawCalls: renderer.info.render.calls - 1, glbBytes: glb.byteLength,
        clips: current?.animations.map((a) => a.name) ?? [], clip: clip3d }))
      .catch((err) => send({ type: 'error', message: `export: ${err.message}` }));
  }
}
renderer.setAnimationLoop(loop);

// ------------------------------------------------------------------ what the message router calls

/** Show or hide the viewport; the render loop only runs while it is visible. @param {boolean} on */
export function setVisible3d(on) {
  renderer.domElement.style.display = on ? 'block' : 'none';
  renderer.setAnimationLoop(on ? loop : null);
  highlight([]);
}

/** Replies carry the run's id (the AI loop waits for them) and whether the result is empty.
 * @param {string} code @param {number} [id] */
export async function run3d(code, id) {
  try {
    lineStarts = [0, ...[...code.matchAll(/\n/g)].map((m) => /** @type {number} */ (m.index) + 1)];
    const root = await runSource(code, TRACED);
    show(root);
    send({ type: 'ok', id, empty: sceneStats(root).triangles === 0 });
  } catch (err) {
    const e = /** @type {Error} */ (err);
    send({ type: 'error', id, message: `${e.name}: ${e.message}` });
  }
}

/** Cursor in the editor: outline what that block of code creates. @param {number} from @param {number} to */
export function highlightRange(from, to) {
  /** @type {THREE.Object3D[]} */ const found = [];
  current?.traverse((o) => { if (origins.get(o)?.some((at) => at >= from && at <= to)) found.push(o); });
  highlight(found);
}

/** Preview bar: play another animation clip. @param {string} name */
export function setClip3d(name) {
  clip3d = name;
  playClip();
}

/** @param {boolean} dark */
export function setTheme3d(dark) {
  scene.background = new THREE.Color(dark ? 0x111318 : 0xf2f3f5);
}

/** @param {'glb' | 'godot' | 'unity'} format */
export async function export3d(format) {
  if (!current) throw new Error('nothing to export yet');
  const root = current;
  // Stopping the mixer puts every node back in its rest pose: exports never freeze a mid-animation frame.
  mixer?.stopAllAction();
  root.updateMatrixWorld(true);
  try {
    if (format === 'glb') {
      const glb = await exportGLB(root);
      send({ type: 'file', buffer: glb, filename: `${root.name || 'model'}.glb`, mime: 'model/gltf-binary' }, [glb]);
      return;
    }
    const out = (format === 'godot' ? toGodot : toUnity)(root);
    const buffer = new TextEncoder().encode(out.code).buffer;
    send({ type: 'file', buffer, filename: out.filename, mime: 'text/plain', warnings: out.warnings }, [buffer]);
  } finally {
    playClip();
  }
}

/** Import GLB: decompile it to code and keep it as the reference for AI refine. @param {ArrayBuffer} buffer @param {string} name */
export async function import3d(buffer, name) {
  imported = await loadGLB(buffer);
  const r = await decompile(imported, { inlineTextures: true, source: name });
  send({ type: 'decompiled', code: r.code, summary: r.summary, warnings: r.warnings });
}

/** AI visual critique: the current model from four angles. */
export function capture3d() {
  if (!current) throw new Error('nothing rendered yet');
  mixer?.stopAllAction(); // rest pose, like the export
  current.updateMatrixWorld(true);
  try {
    return renderViews(current);
  } finally {
    playClip();
  }
}

/** AI refine: compare a candidate with the imported GLB, off screen. @param {string} code */
export async function verify3d(code) {
  if (!imported) throw new Error('import a GLB first');
  const root = await runSource(code);
  return { mean: silhouetteIoU(imported, root).mean, materials: materialDiff(imported, root) };
}

/** Handles for devtools and the end-to-end test. */
export const viewer3d = {
  camera,
  current: () => current,
  clip: () => clip3d,
  highlighted: () => highlighted.map((o) => o.name),
};
