// code → GLB → load must preserve meshes, instances, triangles and bounding box.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import validator from 'gltf-validator';
import { buildFile, inspectGLB, withPage } from '../src/browser.mjs';
import { meshoptGLB } from '../src/optimize.mjs';

// Every example and fixture model must survive code → GLB → load.
const MODELS = [
  ...readdirSync('examples/3d').filter((f) => f.endsWith('.js')).map((f) => `examples/3d/${f}`),
  'test/fixtures/primitives.js',
  'test/fixtures/instanced.js',
];

/** Khronos reference validator: the GLB must have zero spec errors. @param {Uint8Array} glb */
async function assertValid(glb) {
  const report = await validator.validateBytes(new Uint8Array(glb));
  const errors = report.issues.messages.filter((m) => m.severity === 0);
  assert.equal(report.issues.numErrors, 0, JSON.stringify(errors, null, 1));
}

/** @param {import('../src/browser.mjs').Stats} a @param {import('../src/browser.mjs').Stats} b @param {number} tol */
function assertSameModel(a, b, tol) {
  assert.equal(b.meshes, a.meshes, 'meshes');
  assert.equal(b.instances, a.instances, 'instances');
  assert.equal(b.triangles, a.triangles, 'triangles');
  [...a.min, ...a.max].forEach((v, i) => {
    const w = [...b.min, ...b.max][i];
    assert.ok(Math.abs(v - w) <= tol, `bbox[${i}] ${v} vs ${w} (tol ${tol})`);
  });
}

for (const model of MODELS) {
  test(`${model}: code → GLB → load roundtrip (raw and meshopt)`, async () => {
    const { glb, stats } = await buildFile(model);
    assert.ok(stats.triangles > 0, 'model has geometry');
    await assertValid(glb);
    assertSameModel(stats, await inspectGLB(glb), 1e-4);

    // meshopt quantizes positions: allow 0.1% of the bbox diagonal.
    const diag = Math.hypot(...stats.max.map((v, i) => v - stats.min[i]));
    const packed = await meshoptGLB(glb);
    await assertValid(packed);
    assertSameModel(stats, await inspectGLB(packed), 1e-3 * diag);
  });
}

test('animate export: baked into one GLB animation, only the parts that move, rest pose at t = 0', async () => {
  const { glb } = await buildFile('examples/3d/chest.js');
  const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).readBinary(new Uint8Array(glb));
  const [anim, ...more] = doc.getRoot().listAnimations();
  assert.equal(more.length, 0);
  const channels = anim.listChannels().map((c) => `${c.getTargetNode()?.getName()}.${c.getTargetPath()}`);
  assert.deepEqual(channels, ['lid_hinge.rotation'], 'static nodes and constant position/scale give no tracks');
  const sampler = anim.listSamplers()[0];
  const times = /** @type {Float32Array} */ (sampler.getInput()?.getArray());
  assert.equal(times.length, 3 * 30 + 1, 'duration 3 s at the default 30 fps');
  assert.ok(Math.abs(times[times.length - 1] - 3) < 1e-6);
  // The hinge node's own rotation is frame 0 (fully open: -1.1 rad around X).
  const hinge = /** @type {import('@gltf-transform/core').Node} */ (doc.getRoot().listNodes().find((n) => n.getName() === 'lid_hinge'));
  assert.ok(Math.abs(2 * Math.asin(hinge.getRotation()[0]) + 1.1) < 1e-5);
});

test('clips export: one GLB animation per clip, each baked from the built pose, rest pose = first clip at t = 0', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'meshcode-'));
  const file = path.join(dir, 'clips.js');
  // "slide" moves the box and never puts it back: "spin" must still start from the built pose.
  await writeFile(file, `export const clips = { spin: { duration: 1 }, slide: { duration: 2, fps: 10 } };
    export const animate = (root, t, clip) => {
      const box = root.getObjectByName('box');
      if (clip === 'spin') box.rotation.y = t + 0.5;
      else box.position.x = t;
    };
    export default (THREE) => {
      const g = new THREE.Group();
      const box = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
      box.name = 'box';
      g.add(box);
      return g;
    };`);
  const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).readBinary(new Uint8Array((await buildFile(file)).glb));
  const anims = doc.getRoot().listAnimations();
  assert.deepEqual(anims.map((a) => a.getName()), ['spin', 'slide']);
  // What any clip moves is keyed in every clip (engines like Godot do not reset the pose between clips);
  // the box's scale never changes anywhere, so it has no track.
  const channel = (/** @type {number} */ i, /** @type {string} */ p) => {
    const c = anims[i].listChannels().find((c) => c.getTargetPath() === p);
    return c && { times: Array.from(/** @type {Float32Array} */ (c.getSampler()?.getInput()?.getArray())), values: Array.from(/** @type {Float32Array} */ (c.getSampler()?.getOutput()?.getArray())) };
  };
  assert.deepEqual(anims.map((a) => a.listChannels().map((c) => c.getTargetPath()).sort()), [['rotation', 'translation'], ['rotation', 'translation']]);
  assert.equal(channel(0, 'rotation')?.times.length, 31, 'default 30 fps');
  assert.equal(channel(1, 'translation')?.times.length, 21, 'per-clip fps');
  assert.deepEqual(channel(0, 'translation'), { times: [0, 1], values: [0, 0, 0, 0, 0, 0] }, 'spin holds the built position');
  assert.deepEqual(channel(1, 'rotation'), { times: [0, 2], values: [0, 0, 0, 1, 0, 0, 0, 1] }, 'slide holds the built rotation, not spin\'s');
  const box = /** @type {import('@gltf-transform/core').Node} */ (doc.getRoot().listNodes().find((n) => n.getName() === 'box'));
  assert.ok(Math.abs(2 * Math.asin(box.getRotation()[1]) - 0.5) < 1e-5, 'rest pose = spin at t = 0');
  assert.deepEqual(box.getTranslation(), [0, 0, 0], 'slide did not leak into the rest pose');
});

test('bad clips exports fail with clear errors', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'meshcode-'));
  const cases = [
    ['export const clips = {};', /`clips` must name at least one clip/],
    ['export const clips = { a: { duration: 1 } };', /`clips` needs `animate`/],
    ['export const clips = { a: { duration: 0 } }; export const animate = () => {};', /`clips\.a\.duration` must be between 0 and 600 seconds, got 0/],
  ];
  for (const [i, [head, error]] of cases.entries()) {
    const file = path.join(dir, `bad-clips-${i}.js`);
    await writeFile(file, `${head}\nexport default (THREE) => new THREE.Group();`);
    await assert.rejects(buildFile(file), error);
  }
});

test('skinned mesh: GLB carries the skin, its 17 joints and uint16 joint indices', async () => {
  const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).readBinary(new Uint8Array((await buildFile('examples/3d/skinned-character.js')).glb));
  const [skin, ...more] = doc.getRoot().listSkins();
  assert.equal(more.length, 0);
  assert.equal(skin.listJoints().length, 17);
  const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
  assert.ok(prim.getAttribute('JOINTS_0')?.getArray() instanceof Uint16Array);
  assert.deepEqual(doc.getRoot().listAnimations().map((a) => a.getName()), ['idle', 'walk']);
});

test('animate export with a bad duration fails with a clear error', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'meshcode-'));
  const file = path.join(dir, 'bad-anim.js');
  await writeFile(file, 'export const animate = () => {};\nexport default (THREE) => new THREE.Group();');
  await assert.rejects(buildFile(file), /`duration` must be between 0 and 600 seconds, got undefined/);
});

test('a model that does not return an Object3D fails with a clear error', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'meshcode-'));
  const file = path.join(dir, 'bad.js');
  await writeFile(file, 'export default () => 42;');
  await assert.rejects(buildFile(file), /must return a THREE\.Object3D/);
});

test('page cannot read files outside the served roots', async () => {
  const codes = await withPage({}, (page) => page.evaluate(async () =>
    Promise.all(['/meshcode/core/3d/glb.js', '/meshcode/%2e%2e%2fpackage.json', '/nope/x.js', '/constructor/x']
      .map((u) => fetch(u).then((r) => r.status)))));
  assert.deepEqual(codes, [200, 404, 404, 404]);
});
