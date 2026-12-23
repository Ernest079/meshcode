// Adventurer — a rigid-part character: every limb is its own mesh hung from a joint pivot (an empty Group
// placed at the joint), chained shoulder → elbow → wrist and hip → knee → ankle, so rotating one joint
// carries everything below it. A lathe along a spline gives the tunic, and three clips share one `animate`:
// idle, an in-place walk cycle and a wave. Units: metres, Y up, stands on y = 0, front faces +Z.
// "Left" and "right" are the character's own: its left side is +X.

export const clips = {
  idle: { duration: 2.4 },
  walk: { duration: 1 },
  wave: { duration: 2 },
};

const HIP_Y = 0.95; // height of the hips pivot

/**
 * Joint angles from t. Absolute values only (no +=): meshcode samples any t in any order.
 * Rotations are about the joint's X axis (swing forward/back) unless noted; a negative X swing moves a limb forward.
 * @param {import('three').Object3D} root @param {number} t @param {string} clip
 */
export const animate = (root, t, clip) => {
  const j = (/** @type {string} */ name) => /** @type {import('three').Object3D} */ (root.getObjectByName(name));
  const TAU = 2 * Math.PI;
  const smooth = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ x) => {
    const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return u * u * (3 - 2 * u);
  };

  if (clip === 'walk') {
    const w = (TAU * t) / clips.walk.duration; // one cycle = a left step and a right step
    for (const [side, k] of /** @type {const} */ ([['L', 1], ['R', -1]])) {
      const s = Math.sin(w) * k, c = Math.cos(w) * k;
      const hip = -0.42 * s; // left leg forward while sin > 0
      const lift = (0.5 + 0.5 * c) ** 2; // knee bends while the leg swings through, straight while it carries the body
      const knee = 0.08 + 0.95 * lift;
      j(`hip_${side}`).rotation.set(hip, 0, 0);
      j(`knee_${side}`).rotation.set(knee, 0, 0);
      j(`ankle_${side}`).rotation.set(-0.55 * (hip + knee) + 0.15 * lift, 0, 0); // keeps the sole roughly level
      j(`shoulder_${side}`).rotation.set(0.38 * s, 0, k * 0.09); // arms swing against the legs
      j(`elbow_${side}`).rotation.set(-0.2 - 0.3 * Math.max(0, -s), 0, 0); // more bend on the forward swing
    }
    const bob = 0.035 * (1 - Math.cos(2 * w)); // lowest when the stride is widest
    j('hips').position.set(0, HIP_Y - bob, 0);
    j('hips').rotation.set(0, -0.08 * Math.sin(w), 0);
    j('spine').rotation.set(0.06, 0.16 * Math.sin(w), 0); // shoulders twist against the hips, leaning in a little
    j('neck').rotation.set(-0.04, -0.08 * Math.sin(w), 0);
    return;
  }

  // idle and wave start from the same breathing stance.
  const b = Math.sin((TAU * t) / clips.idle.duration);
  j('hips').position.set(0, HIP_Y - 0.004 * (1 + b), 0);
  j('hips').rotation.set(0, 0, 0.012 * b);
  j('spine').rotation.set(-0.015 * b, 0, -0.012 * b);
  j('neck').rotation.set(0.02 * b, 0.12 * Math.sin((TAU * t) / clips.idle.duration + 1), 0);
  for (const [side, k] of /** @type {const} */ ([['L', 1], ['R', -1]])) {
    j(`hip_${side}`).rotation.set(0, 0, 0);
    j(`knee_${side}`).rotation.set(0.04, 0, 0);
    j(`ankle_${side}`).rotation.set(-0.04, 0, 0);
    j(`shoulder_${side}`).rotation.set(0.04 * b, 0, k * (0.1 + 0.015 * b));
    j(`elbow_${side}`).rotation.set(-0.12, 0, 0);
  }

  if (clip === 'wave') {
    const up = smooth(0, 0.35, t) * (1 - smooth(1.6, 1.95, t)); // raise, wave, lower: back to the idle pose at the loop
    const sway = Math.sin(((t - 0.35) * TAU) / 0.5); // 3 waves
    j('shoulder_R').rotation.set(0.3 * up, 0, -0.1 - 2.45 * up); // the right arm swings out to the side and up
    j('elbow_R').rotation.set(-0.12, 0, (-0.5 + 0.45 * sway) * up); // the forearm wags in the shoulder's plane
    j('neck').rotation.set(-0.06 * up, -0.25 * up, 0.08 * up);
  }
};

/** @param {typeof import('three')} THREE */
export default (THREE) => {
  // ---------------------------------------------------------------- materials
  const mat = (/** @type {string} */ name, /** @type {number} */ color, roughness = 0.8) =>
    new THREE.MeshStandardMaterial({ name, color, roughness });
  const skin = mat('skin', 0xe0ac85, 0.65);
  const hair = mat('hair', 0x5a3a22, 0.9);
  const tunic = mat('tunic', 0x3f7d4e);
  const trim = mat('tunic_trim', 0x2d5a39);
  const pants = mat('pants', 0x6b5440);
  const leather = mat('leather', 0x4a2f1d, 0.6);
  const scarf = mat('scarf', 0xb8433a);
  const ink = mat('eyes', 0x1d1a1a, 0.3);
  const gold = new THREE.MeshStandardMaterial({ name: 'gold', color: 0xd9a441, metalness: 1, roughness: 0.3 });

  // ---------------------------------------------------------------- helpers
  /** A mesh, named, at a position (and optional rotation and scale), added to a parent. */
  const part = (/** @type {string} */ name, /** @type {THREE.BufferGeometry} */ geo, /** @type {THREE.Material} */ m,
    /** @type {THREE.Object3D} */ parent, [x, y, z] = [0, 0, 0], [rx, ry, rz] = [0, 0, 0], [sx, sy, sz] = [1, 1, 1]) => {
    const mesh = new THREE.Mesh(geo, m);
    mesh.name = name;
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, rz);
    mesh.scale.set(sx, sy, sz);
    parent.add(mesh);
    return mesh;
  };
  /** An empty pivot at a joint: rotate it to bend everything hung below. */
  const joint = (/** @type {string} */ name, /** @type {THREE.Object3D} */ parent, [x, y, z] = [0, 0, 0]) => {
    const g = new THREE.Group();
    g.name = name;
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  };
  /** A limb segment hanging down from its joint: a capsule as long as the bone, overlapping both joints. */
  const limb = (/** @type {number} */ radius, /** @type {number} */ length) => new THREE.CapsuleGeometry(radius, length, 4, 12);

  const adventurer = new THREE.Group();
  adventurer.name = 'adventurer';

  // ---------------------------------------------------------------- hips and legs
  const hips = joint('hips', adventurer, [0, HIP_Y, 0]);
  part('pelvis', new THREE.CapsuleGeometry(0.11, 0.1, 4, 16), pants, hips, [0, -0.04, 0], [0, 0, Math.PI / 2], [1, 1, 0.75]);

  const THIGH = 0.42, SHIN = 0.42;
  for (const [side, x] of /** @type {const} */ ([['L', 0.1], ['R', -0.1]])) {
    const hip = joint(`hip_${side}`, hips, [x, -0.03, 0]);
    part(`thigh_${side}`, limb(0.07, THIGH), pants, hip, [0, -THIGH / 2, 0]);
    const knee = joint(`knee_${side}`, hip, [0, -THIGH, 0]);
    part(`shin_${side}`, limb(0.055, SHIN), pants, knee, [0, -SHIN / 2, 0]);
    // Boot: a tapered shaft over the lower shin, a cuff, then the foot pivoting at the ankle.
    part(`boot_${side}`, new THREE.CylinderGeometry(0.068, 0.062, 0.24, 16), leather, knee, [0, -SHIN + 0.1, 0]);
    part(`boot_cuff_${side}`, new THREE.TorusGeometry(0.068, 0.014, 6, 18), leather, knee, [0, -SHIN + 0.22, 0], [Math.PI / 2, 0, 0]);
    const ankle = joint(`ankle_${side}`, knee, [0, -SHIN, 0]);
    part(`foot_${side}`, new THREE.CapsuleGeometry(0.052, 0.13, 4, 12), leather, ankle, [0, -0.045, 0.05], [Math.PI / 2, 0, 0], [1.1, 1, 0.75]);
    part(`sole_${side}`, new THREE.BoxGeometry(0.11, 0.022, 0.25), leather, ankle, [0, -0.069, 0.05]);
  }

  // ---------------------------------------------------------------- torso
  const spine = joint('spine', hips, [0, 0.05, 0]);
  // Tunic: a lathe of a smooth profile (radius, height above the spine pivot), flattened front to back.
  const profile = new THREE.SplineCurve([
    new THREE.Vector2(0.175, -0.2), // hem
    new THREE.Vector2(0.16, -0.08),
    new THREE.Vector2(0.15, 0.04), // waist
    new THREE.Vector2(0.165, 0.2),
    new THREE.Vector2(0.172, 0.32), // chest
    new THREE.Vector2(0.15, 0.41),
    new THREE.Vector2(0.075, 0.46), // neckline
  ]).getPoints(24);
  part('tunic', new THREE.LatheGeometry(profile, 28), tunic, spine, [0, 0, 0], [0, 0, 0], [1, 1, 0.72]);
  part('tunic_hem', new THREE.TorusGeometry(0.173, 0.012, 6, 32), trim, spine, [0, -0.195, 0], [Math.PI / 2, 0, 0], [1, 0.72, 1]);
  // Belt with a gold buckle, and a pouch on the right hip.
  part('belt', new THREE.TorusGeometry(0.152, 0.022, 6, 32), leather, spine, [0, 0.03, 0], [Math.PI / 2, 0, 0], [1, 0.72, 1.2]);
  part('buckle', new THREE.BoxGeometry(0.06, 0.05, 0.015), gold, spine, [0, 0.03, 0.115]);
  part('pouch', new THREE.BoxGeometry(0.07, 0.08, 0.04), leather, spine, [-0.13, -0.04, 0.06], [0, -0.5, 0]);

  // ---------------------------------------------------------------- arms
  const UPPER = 0.28, FORE = 0.25;
  for (const [side, x] of /** @type {const} */ ([['L', 1], ['R', -1]])) {
    const shoulder = joint(`shoulder_${side}`, spine, [x * 0.215, 0.39, 0]);
    shoulder.rotation.z = x * 0.1; // arms rest slightly away from the body
    part(`shoulder_pad_${side}`, new THREE.SphereGeometry(0.056, 16, 12), tunic, shoulder, [0, -0.01, 0]);
    part(`upper_arm_${side}`, limb(0.048, UPPER), tunic, shoulder, [0, -UPPER / 2, 0]);
    part(`sleeve_${side}`, new THREE.TorusGeometry(0.05, 0.012, 6, 16), trim, shoulder, [0, -UPPER + 0.03, 0], [Math.PI / 2, 0, 0]);
    const elbow = joint(`elbow_${side}`, shoulder, [0, -UPPER, 0]);
    part(`forearm_${side}`, limb(0.04, FORE), skin, elbow, [0, -FORE / 2, 0]);
    part(`bracer_${side}`, new THREE.CylinderGeometry(0.046, 0.044, 0.12, 14), leather, elbow, [0, -FORE + 0.07, 0]);
    const wrist = joint(`wrist_${side}`, elbow, [0, -FORE, 0]);
    part(`hand_${side}`, new THREE.SphereGeometry(0.05, 16, 12), skin, wrist, [0, -0.045, 0.005], [0, 0, 0], [0.8, 1.15, 0.55]);
    part(`thumb_${side}`, new THREE.CapsuleGeometry(0.014, 0.03, 3, 8), skin, wrist, [x * -0.006, -0.03, 0.035], [0.5, 0, 0]);
  }

  // ---------------------------------------------------------------- neck and head
  const neck = joint('neck', spine, [0, 0.45, 0]);
  part('neck_skin', new THREE.CylinderGeometry(0.045, 0.05, 0.08, 14), skin, neck, [0, 0.03, 0]);
  part('scarf', new THREE.TorusGeometry(0.065, 0.025, 8, 24), scarf, neck, [0, 0.0, 0.005], [Math.PI / 2 - 0.15, 0, 0]);
  part('scarf_tail', new THREE.BoxGeometry(0.05, 0.13, 0.02), scarf, neck, [0.04, -0.06, 0.085], [0.15, 0, 0.25]);

  const head = joint('head', neck, [0, 0.16, 0]);
  part('skull', new THREE.SphereGeometry(0.11, 28, 20), skin, head, [0, 0, 0], [0, 0, 0], [0.92, 1.06, 1]);
  part('jaw', new THREE.SphereGeometry(0.085, 20, 14), skin, head, [0, -0.055, 0.02], [0, 0, 0], [0.95, 0.8, 1]);
  // Hair: a cap (the upper part of a sphere) and a fringe, slightly larger than the skull.
  part('hair_cap', new THREE.SphereGeometry(0.118, 28, 14, 0, Math.PI * 2, 0, Math.PI * 0.5), hair, head, [0, 0.008, -0.006], [-0.25, 0, 0], [0.95, 1.08, 1.04]);
  part('hair_back', new THREE.SphereGeometry(0.112, 24, 14), hair, head, [0, -0.01, -0.028], [0, 0, 0], [0.94, 0.98, 0.9]);
  part('fringe', new THREE.CapsuleGeometry(0.03, 0.1, 4, 10), hair, head, [0.02, 0.07, 0.085], [0, 0, Math.PI / 2 + 0.25], [1, 1, 0.7]);
  for (const x of [-1, 1]) {
    part(x > 0 ? 'eye_L' : 'eye_R', new THREE.SphereGeometry(0.013, 12, 10), ink, head, [x * 0.037, 0.008, 0.098], [0, 0, 0], [1, 1.3, 0.6]);
    part(x > 0 ? 'brow_L' : 'brow_R', new THREE.BoxGeometry(0.035, 0.008, 0.01), hair, head, [x * 0.038, 0.04, 0.1], [0, 0, x * -0.12]);
    part(x > 0 ? 'ear_L' : 'ear_R', new THREE.SphereGeometry(0.025, 12, 10), skin, head, [x * 0.1, -0.005, -0.005], [0, 0, 0], [0.5, 1, 0.75]);
  }
  part('nose', new THREE.SphereGeometry(0.016, 12, 10), skin, head, [0, -0.012, 0.11], [0, 0, 0], [1, 1.1, 1]);
  part('mouth', new THREE.BoxGeometry(0.03, 0.005, 0.008), ink, head, [0, -0.05, 0.097]);

  return adventurer;
};
