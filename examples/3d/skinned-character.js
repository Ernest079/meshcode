// Skinned character — one SkinnedMesh on a 17-bone skeleton, built from code. Each body part is a lathe
// (a radius profile spun around a bone axis), so arms and legs are single smooth tubes; skin weights blend
// two bones across each joint, so knees and elbows bend smoothly instead of breaking. A palette texture
// (one swatch per colour, each part's UVs on its swatch) keeps the whole body in one material and
// one draw call. Clips: idle and an in-place walk; their t = 0 is the bind pose.
// Units: metres, Y up, stands on y = 0, front faces +Z. "Left" is the character's own left (+X).

export const clips = {
  idle: { duration: 2.4 },
  walk: { duration: 1 },
};

const HIP_Y = 0.95;
const ARM_OUT = 0.13; // A-pose: how far (radians) the arms hang away from the body in the bind pose

/**
 * Bone rotations from t. Absolute values only; the bind pose is every angle at 0 (arms at ±ARM_OUT).
 * @param {import('three').Object3D} root @param {number} t @param {string} clip
 */
export const animate = (root, t, clip) => {
  const b = (/** @type {string} */ name) => /** @type {import('three').Object3D} */ (root.getObjectByName(name));
  const TAU = 2 * Math.PI;
  if (clip === 'walk') {
    const w = (TAU * t) / clips.walk.duration;
    for (const [side, k] of /** @type {const} */ ([['L', 1], ['R', -1]])) {
      const s = Math.sin(w) * k, c = Math.cos(w) * k;
      const hip = -0.42 * s; // negative X swings forward
      const lift = (0.5 + 0.5 * c) ** 2; // knee bends while the leg swings through
      const knee = 0.06 + 0.95 * lift;
      b(`thigh_${side}`).rotation.set(hip, 0, 0);
      b(`shin_${side}`).rotation.set(knee, 0, 0);
      b(`foot_${side}`).rotation.set(-0.55 * (hip + knee) + 0.15 * lift, 0, 0);
      b(`arm_${side}`).rotation.set(0.38 * s, 0, k * (ARM_OUT - 0.04));
      b(`forearm_${side}`).rotation.set(-0.2 - 0.3 * Math.max(0, -s), 0, 0);
      b(`hand_${side}`).rotation.set(0, 0, 0);
    }
    b('hips').position.set(0, HIP_Y - 0.035 * (1 - Math.cos(2 * w)), 0);
    b('hips').rotation.set(0, -0.08 * Math.sin(w), 0);
    b('spine').rotation.set(0.04, 0.08 * Math.sin(w), 0);
    b('chest').rotation.set(0.02, 0.08 * Math.sin(w), 0);
    b('neck').rotation.set(-0.04, -0.08 * Math.sin(w), 0);
    b('head').rotation.set(0, 0, 0);
    return;
  }
  // idle: breathing and a slow look around; every term is 0 at t = 0, so the clip starts in the bind pose.
  const s = Math.sin((TAU * t) / clips.idle.duration);
  b('hips').position.set(0, HIP_Y - 0.006 * s * s, 0);
  b('hips').rotation.set(0, 0, 0.012 * s);
  b('spine').rotation.set(-0.02 * s, 0, -0.01 * s);
  b('chest').rotation.set(-0.025 * s, 0, -0.008 * s);
  b('neck').rotation.set(0.03 * s, 0.1 * s, 0);
  b('head').rotation.set(0, 0.12 * s, 0.03 * s);
  for (const [side, k] of /** @type {const} */ ([['L', 1], ['R', -1]])) {
    b(`thigh_${side}`).rotation.set(0, 0, 0);
    b(`shin_${side}`).rotation.set(0, 0, 0);
    b(`foot_${side}`).rotation.set(0, 0, 0);
    b(`arm_${side}`).rotation.set(0.05 * s, 0, k * (ARM_OUT + 0.02 * s));
    b(`forearm_${side}`).rotation.set(-0.06 * s * s, 0, 0);
    b(`hand_${side}`).rotation.set(0, 0, k * 0.1 * s);
  }
};

/** @param {typeof import('three')} THREE */
export default (THREE) => {
  // ---------------------------------------------------------------- skeleton (the bind pose)
  /** @type {Record<string, THREE.Bone>} */ const bones = {};
  const bone = (/** @type {string} */ name, /** @type {THREE.Object3D | null} */ parent, [x, y, z] = [0, 0, 0], rz = 0) => {
    const bn = new THREE.Bone();
    bn.name = name;
    bn.position.set(x, y, z);
    bn.rotation.z = rz;
    parent?.add(bn);
    bones[name] = bn;
    return bn;
  };
  const hips = bone('hips', null, [0, HIP_Y, 0]);
  const spine = bone('spine', hips, [0, 0.12, 0]);
  const chest = bone('chest', spine, [0, 0.16, 0]);
  const neck = bone('neck', chest, [0, 0.2, 0]);
  bone('head', neck, [0, 0.09, 0]);
  const ARM = 0.27, FORE = 0.25, THIGH = 0.42, SHIN = 0.42;
  for (const [side, x] of /** @type {const} */ ([['L', 1], ['R', -1]])) {
    const arm = bone(`arm_${side}`, chest, [x * 0.2, 0.15, 0], x * ARM_OUT);
    const fore = bone(`forearm_${side}`, arm, [0, -ARM, 0]);
    bone(`hand_${side}`, fore, [0, -FORE, 0]);
    const thigh = bone(`thigh_${side}`, hips, [x * 0.095, -0.05, 0]);
    const shin = bone(`shin_${side}`, thigh, [0, -THIGH, 0]);
    bone(`foot_${side}`, shin, [0, -SHIN, 0]);
  }
  const character = new THREE.Group();
  character.name = 'skinned_character';
  character.add(hips);
  character.updateMatrixWorld(true); // every bone's bind-pose world matrix, used to place the parts below

  // ---------------------------------------------------------------- palette: one material for the whole body
  const SWATCHES = { skin: '#e8b48f', shirt: '#3d6fb6', collar: '#2c528a', pants: '#3b3f4a', boots: '#5b3a22', belt: '#7a5433', hair: '#3a281c', eyes: '#17181c' };
  const names = Object.keys(SWATCHES);
  const canvas = Object.assign(document.createElement('canvas'), { width: names.length * 32, height: 8 });
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  names.forEach((n, i) => {
    ctx.fillStyle = SWATCHES[/** @type {keyof typeof SWATCHES} */ (n)];
    ctx.fillRect(i * 32, 0, 32, 8);
  });
  const palette = new THREE.CanvasTexture(canvas);
  palette.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.MeshStandardMaterial({ name: 'body', map: palette, roughness: 0.75 });

  // ---------------------------------------------------------------- parts → one geometry
  const boneList = Object.values(bones);
  const index = (/** @type {string} */ name) => boneList.indexOf(bones[name]);
  /** @type {{ pos: number[], nor: number[], uv: number[], skinIndex: number[], skinWeight: number[], idx: number[] }} */
  const all = { pos: [], nor: [], uv: [], skinIndex: [], skinWeight: [], idx: [] };

  /**
   * Add a part built in a bone's local space. `weights(p)` gives up to 4 [bone, weight] pairs for a local point.
   * @param {THREE.BufferGeometry} geo @param {string} at bone the part hangs from
   * @param {keyof typeof SWATCHES} swatch @param {(p: THREE.Vector3) => [string, number][]} weights
   */
  const add = (geo, at, swatch, weights) => {
    const pos = geo.attributes.position, base = all.pos.length / 3;
    const p = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      const w = weights(p.fromBufferAttribute(pos, i)).filter(([, v]) => v > 1e-4).slice(0, 4);
      const sum = w.reduce((a, [, v]) => a + v, 0);
      for (let k = 0; k < 4; k++) {
        all.skinIndex.push(w[k] ? index(w[k][0]) : 0);
        all.skinWeight.push(w[k] ? w[k][1] / sum : 0);
      }
      all.uv.push((names.indexOf(swatch) + 0.5) / names.length, 0.5);
    }
    geo.applyMatrix4(bones[at].matrixWorld); // bone space → character space (the bind pose)
    all.pos.push(...geo.attributes.position.array);
    all.nor.push(...geo.attributes.normal.array);
    all.idx.push(...Array.from(/** @type {THREE.BufferAttribute} */ (geo.index).array, (v) => v + base)); // plain numbers: a Uint16Array would wrap past 65535
  };
  /** A smooth radius profile [radius, y] spun around the bone's Y axis (sorted bottom to top: normals face out). */
  const lathe = (/** @type {[number, number][]} */ profile, segments = 20) => new THREE.LatheGeometry(
    new THREE.SplineCurve([...profile].sort((a, b) => a[1] - b[1]).map(([r, y]) => new THREE.Vector2(r, y))).getPoints(profile.length * 4), segments);
  /**
   * Weights along a bone chain: each next bone takes over past its joint's distance along the chain, blended over ±blend.
   * Chains hang down -Y (arms, legs) or, with `up`, climb +Y (the spine).
   */
  const chain = (/** @type {[string, number][]} */ joints, blend = 0.05, up = false) => (/** @type {THREE.Vector3} */ p) => {
    const d = up ? p.y : -p.y;
    const s = joints.map(([, depth]) => {
      const u = Math.min(1, Math.max(0, (d - depth + blend) / (2 * blend)));
      return u * u * (3 - 2 * u);
    });
    return joints.map(([name], i) => /** @type {[string, number]} */ ([name, (i ? s[i] : 1) - (s[i + 1] ?? 0)]));
  };
  const only = (/** @type {string} */ name) => () => /** @type {[string, number][]} */ ([[name, 1]]);

  // Torso: from below the hips to the neck, weighted up the spine.
  const torsoChain = chain([['hips', 0], ['spine', 0.12], ['chest', 0.28], ['neck', 0.48]], 0.07, true);
  add(lathe([[0, -0.02], [0.128, -0.01], [0.132, 0.06], [0.135, 0.14], [0.148, 0.28], [0.152, 0.38], [0.135, 0.46], [0.06, 0.5], [0, 0.51]], 24)
    .scale(1, 1, 0.75), 'hips', 'shirt', torsoChain);
  // Seat of the trousers, under the belt: it stays with the hips while the thighs swing.
  add(lathe([[0, -0.17], [0.11, -0.16], [0.14, -0.08], [0.138, 0], [0, 0.01]], 24).scale(1, 1, 0.75), 'hips', 'pants', only('hips'));
  add(lathe([[0.143, -0.035], [0.149, -0.02], [0.149, 0.02], [0.143, 0.035]], 24).scale(1, 1, 0.76), 'hips', 'belt', only('hips'));
  add(lathe([[0.06, 0.44], [0.072, 0.47], [0.07, 0.5], [0.055, 0.51]], 20).scale(1, 1, 0.9), 'hips', 'collar', torsoChain);
  add(lathe([[0, -0.02], [0.05, 0], [0.048, 0.08], [0.042, 0.12], [0, 0.13]], 16), 'neck', 'skin', chain([['neck', 0], ['head', 0.09]], 0.03, true));

  // Head: skull, hair, eyes, ears and nose, all on the head bone.
  add(new THREE.SphereGeometry(0.11, 24, 18).scale(0.92, 1.05, 1).translate(0, 0.075, 0.01), 'head', 'skin', only('head'));
  add(new THREE.SphereGeometry(0.117, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(0.95, 1.05, 1.03).rotateX(-0.22).translate(0, 0.085, -0.005), 'head', 'hair', only('head'));
  add(new THREE.SphereGeometry(0.11, 20, 14).scale(0.94, 0.98, 0.85).translate(0, 0.07, -0.03), 'head', 'hair', only('head')); // back of the head
  for (const x of [-1, 1]) {
    add(new THREE.SphereGeometry(0.014, 10, 8).scale(1, 1.3, 0.6).translate(x * 0.037, 0.08, 0.108), 'head', 'eyes', only('head'));
    add(new THREE.SphereGeometry(0.024, 10, 8).scale(0.5, 1, 0.75).translate(x * 0.1, 0.07, 0.005), 'head', 'skin', only('head'));
  }
  add(new THREE.SphereGeometry(0.017, 10, 8).translate(0, 0.06, 0.118), 'head', 'skin', only('head'));

  for (const side of ['L', 'R']) {
    // Arm: a shirt sleeve over the upper arm, then one skin tube from just above the elbow to the fingertips.
    const armChain = chain([[`arm_${side}`, 0], [`forearm_${side}`, ARM], [`hand_${side}`, ARM + FORE]], 0.045);
    add(lathe([[0, 0.06], [0.05, 0.04], [0.058, -0.02], [0.054, -0.12], [0.05, -0.2], [0.048, -0.24], [0, -0.245]]), `arm_${side}`, 'shirt', armChain);
    add(lathe([[0, -0.17], [0.043, -0.19], [0.042, -0.27], [0.04, -0.36], [0.033, -0.5], [0.03, -0.52], [0.038, -0.56], [0.036, -0.6], [0.02, -0.635], [0, -0.64]]),
      `arm_${side}`, 'skin', armChain);
    // Leg: trousers from the hip to the boot, then the boot shaft and a foot pointing forward.
    const legChain = chain([[`thigh_${side}`, 0], [`shin_${side}`, THIGH], [`foot_${side}`, THIGH + SHIN]], 0.06);
    add(lathe([[0, 0.08], [0.07, 0.05], [0.082, -0.05], [0.07, -0.25], [0.058, -0.4], [0.056, -0.5], [0.052, -0.62], [0, -0.63]]), `thigh_${side}`, 'pants', legChain);
    add(lathe([[0, -0.54], [0.062, -0.555], [0.064, -0.6], [0.058, -0.75], [0.055, -0.82], [0.05, -0.85], [0, -0.86]]), `thigh_${side}`, 'boots', legChain);
    add(new THREE.CapsuleGeometry(0.05, 0.12, 4, 12).rotateX(Math.PI / 2).scale(1.05, 0.7, 1).translate(0, -0.025, 0.05), `foot_${side}`, 'boots', only(`foot_${side}`));
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(all.pos, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(all.nor, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(all.uv, 2));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(all.skinIndex, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(all.skinWeight, 4));
  geometry.setIndex(all.idx);

  const body = new THREE.SkinnedMesh(geometry, material);
  body.name = 'body';
  character.add(body);
  body.bind(new THREE.Skeleton(boneList)); // inverse bind matrices from the bones' current (bind) pose
  return character;
};
