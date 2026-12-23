// Fireball — a game VFX built the way engines build particles: soft sprites carrying painted fire, smoke,
// glow and spark textures (drawn on canvases below), about two hundred of them, each moving on its own.
// Clips: "fly" (loops: a churning fireball that sheds flame, smoke and embers) and "impact" (flash, a burst
// of fire that cools into smoke, a shockwave along the ground, sparks that skid on the floor, rising embers
// and glowing cinders).
// Working within glTF, which animates transforms only (no opacity, colour or camera-facing sprites):
// - each sprite is six crossed quads, so a soft texture reads as a volume from any side;
// - a particle fades by shrinking, and changes colour by cross-scaling two layers (its fire shrinks while
//   its smoke grows);
// - the fly trail is a conveyor: each particle's age wraps around, and it is zero size near the wrap.
// Units: metres, Y up; the fireball flies towards +Z, 1 m above the ground.

export const clips = {
  fly: { duration: 1 },
  impact: { duration: 1.6 },
};

const H = 1; // flight height
const FLAMES = 8, TRAIL = 24, SHED = 14, BURST = 14, SMOKE = 10, SPARKS = 36, EMBERS = 24, CINDERS = 8;
const HIDDEN = 0.001; // glTF can't hide a node over time, so it shrinks instead (0 breaks some engines)
const G = 9.8;
const TAU = 2 * Math.PI;

/** Particle i's k-th random number in [0, 1): seeded, so every frame (and every export) agrees. */
const hash = (/** @type {number} */ i, /** @type {number} */ k) => ((Math.sin(i * 127.1 + k * 311.7) * 43758.5453) % 1 + 1) % 1;
const clamp = (/** @type {number} */ x) => Math.min(1, Math.max(0, x));
const out = (/** @type {number} */ x) => 1 - (1 - clamp(x)) ** 3; // ease out
const smooth = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ x) => { const u = clamp((x - a) / (b - a)); return u * u * (3 - 2 * u); };
/** Quaternion [x, y, z, w] turning +Z towards d (a streak points along its flight). @param {number[]} d */
const aim = ([x, y, z]) => {
  const l = Math.hypot(x, y, z) || 1, w = 1 + z / l;
  if (w < 1e-6) return [1, 0, 0, 0];
  const n = Math.hypot(y / l, x / l, w);
  return [-y / l / n, x / l / n, 0, w / n];
};

// Fly conveyor. Age runs 0 → 1 once per loop; a particle is visible only for ages 0.04 to 0.96, more than
// one 30 fps sample on each side of the wrap, so its jump from the tail back to the fireball never shows.
const lifeOf = (/** @type {number} */ age) => clamp((age - 0.04) / 0.92);
/** @param {number} i @param {number} u */
const trailAt = (i, u) => {
  const age = (u + i / TRAIL) % 1, a = hash(i, 1) * TAU, r = 0.05 + 0.15 * hash(i, 2);
  return { x: lifeOf(age), pos: [Math.cos(a) * r * age, Math.sin(a) * r * age + 0.12 * age * age, -0.1 - 1.7 * age] };
};
/** @param {number} i @param {number} u */
const shedAt = (i, u) => {
  const age = (u + (i + 0.5) / SHED) % 1, a = hash(i, 3) * TAU, d = 0.06 + 0.35 * age * (0.4 + 0.6 * hash(i, 4));
  return { x: lifeOf(age), pos: [Math.cos(a) * d, Math.sin(a) * d - 0.25 * age * age, -0.12 - 1.9 * age] };
};
/** Fire grows fast and burns out by 60% of the life; smoke takes over and dissipates at the end. */
const fireSize = (/** @type {number} */ x) => (x < 0.6 ? 0.55 * Math.sin((Math.PI * x) / 0.6) ** 0.6 * (1 - 0.5 * x) : 0);
const smokeSize = (/** @type {number} */ x) => (x > 0.15 ? Math.sin((Math.PI * (x - 0.15)) / 0.85) ** 0.8 * (0.25 + 0.5 * x) : 0);

/** Spark i at time t: thrown out, slowed by drag, pulled down, then skidding along the floor. @param {number} i @param {number} t */
const sparkAt = (i, t) => {
  const yaw = hash(i, 5) * TAU, pitch = -0.35 + 1.5 * hash(i, 6), speed = 3 + 4 * hash(i, 7), drag = 2.2;
  const v = [Math.cos(pitch) * Math.cos(yaw) * speed, Math.sin(pitch) * speed, Math.cos(pitch) * Math.sin(yaw) * speed];
  const e = (1 - Math.exp(-drag * t)) / drag, decay = Math.exp(-drag * t);
  const y = v[1] * e - (G / 2) * t * t, floor = -H + 0.01;
  return { pos: [v[0] * e, Math.max(floor, y), v[2] * e], vel: [v[0] * decay, y > floor ? v[1] * decay - G * t : 0, v[2] * decay], life: 0.45 + 0.6 * hash(i, 8) };
};

/** @param {import('three').Object3D} root @param {number} t @param {string} clip */
export const animate = (root, t, clip) => {
  const o = (/** @type {string} */ name) => /** @type {import('three').Object3D} */ (root.getObjectByName(name));
  const size = (/** @type {string} */ name, /** @type {number} */ s) => o(name).scale.setScalar(Math.max(HIDDEN, s));
  const fly = clip === 'fly', u = fly ? t / clips.fly.duration : 0; // impact starts from fly's first frame

  // Fireball: a white-hot core in a glow, flames streaming back and churning (integer cycles per loop).
  size('projectile', fly ? 1 : 1 - out(t / 0.06)); // swallowed by the flash
  o('projectile').rotation.set(0, 0, TAU * u);
  size('core', 1 + 0.12 * Math.sin(TAU * 4 * u));
  size('core_glow', 0.6 * (1 + 0.1 * Math.sin(TAU * 6 * u + 1)));
  size('halo', 1.2 * (1 + 0.08 * Math.sin(TAU * 2 * u)));
  for (let i = 0; i < FLAMES; i++) {
    const a = (i / FLAMES) * TAU, wobble = 1 + 0.12 * Math.sin(TAU * 4 * u + i * 2.3);
    o(`flame_${i}`).position.set(0.05 * Math.cos(a), 0.05 * Math.sin(a), -0.22 - 0.04 * (i % 3));
    o(`flame_${i}`).rotation.set(0, 0, i * 0.8 + TAU * u * (i % 2 ? 2 : -1));
    o(`flame_${i}`).scale.set(0.36 * wobble, 0.36 * wobble, 0.75 * (1 + 0.3 * Math.sin(TAU * 3 * u + i * 1.7)));
  }

  // Trail: on impact its fire goes out at once and its smoke drifts up and clears.
  const fire = fly ? 1 : 1 - out(t / 0.15), clear = fly ? 1 : 1 - smooth(0.15, 1, t);
  for (let i = 0; i < TRAIL; i++) {
    const { x, pos } = trailAt(i, u);
    o(`trail_${i}`).position.set(pos[0], pos[1] + (fly ? 0 : 0.25 * t), pos[2]);
    o(`trail_${i}`).rotation.set(hash(i, 30) * TAU + 1.5 * x, hash(i, 31) * TAU + 2 * x, 0);
    size(`trail_fire_${i}`, fireSize(x) * fire);
    size(`trail_smoke_${i}`, smokeSize(x) * clear);
  }
  for (let i = 0; i < SHED; i++) {
    const { x, pos } = shedAt(i, u);
    o(`shed_${i}`).position.set(pos[0], pos[1], pos[2]);
    size(`shed_${i}`, 0.08 * smooth(0, 0.1, x) * (1 - x) ** 1.5 * (fly ? 1 : 1 - out(t / 0.2)));
  }

  size('impact', fly ? 0 : 1);
  if (fly) return;

  // Flash: a white-hot ball and an orange halo that swell within a few frames, then die out.
  size('flash', 1.7 * out(t / 0.04) * (1 - smooth(0.03, 0.3, t)));
  size('flash_halo', 3.4 * out(t / 0.07) * (1 - smooth(0.05, 0.55, t)));
  // On the ground: the blast's glow, and a shockwave band racing out and flattening.
  size('ground_glow', 2.6 * out(t / 0.05) * (1 - smooth(0.04, 1, t)));
  const wave = out(t / 0.5), r = wave < 0.999 ? 0.2 + 2.6 * wave : HIDDEN;
  o('shockwave').scale.set(r, Math.max(HIDDEN, 0.35 * smooth(0, 0.04, t) * (1 - wave) ** 1.3), r);

  // Burst: balls of fire thrown out and rising; each cools into the smoke that grows inside it.
  for (let i = 0; i < BURST; i++) {
    const yaw = hash(i, 15) * TAU, pitch = -0.6 + 1.9 * hash(i, 16), d = 0.55 * out(t / 0.45) * (0.5 + 0.5 * hash(i, 17));
    o(`burst_${i}`).position.set(Math.cos(pitch) * Math.cos(yaw) * d, Math.sin(pitch) * d + 0.25 * t, Math.cos(pitch) * Math.sin(yaw) * d);
    o(`burst_${i}`).rotation.set(hash(i, 18) * TAU + 1.2 * t, hash(i, 19) * TAU + 0.8 * t, 0);
    const cools = 0.25 + 0.2 * hash(i, 20);
    size(`burst_fire_${i}`, (0.4 + 0.35 * hash(i, 21)) * out(t / 0.08) * (1 - smooth(cools, cools + 0.35, t)));
    // The smoke takes over as the fire dies, already half grown (a small dense puff would read as a dark dot).
    const turns = smooth(cools + 0.12, cools + 0.24, t), billows = 0.45 + 0.55 * smooth(cools + 0.2, cools + 0.6, t);
    size(`burst_smoke_${i}`, (0.5 + 0.4 * hash(i, 22)) * turns * billows * (1 - smooth(1.1 + 0.2 * hash(i, 23), 1.6, t)));
    o(`burst_smoke_${i}`).position.set(0, 0.3 * smooth(0.3, 1.6, t), 0);
  }
  // Smoke column: puffs that billow up from the blast, swirl, swell and thin out by the end.
  for (let i = 0; i < SMOKE; i++) {
    const start = 0.2 + 0.05 * i, k = clamp((t - start) / (clips.impact.duration - start)), swirl = i * 2.4 + 2 * k;
    o(`smoke_${i}`).position.set(0.1 * Math.sin(swirl), 0.1 + out(k), 0.1 * Math.cos(swirl));
    o(`smoke_${i}`).rotation.set(hash(i, 32) * TAU, i + 1.5 * k, hash(i, 33) * TAU); // tilted at random: no two puffs line up
    size(`smoke_${i}`, k > 0 ? (0.8 + 0.4 * hash(i, 24)) * (0.35 + 0.65 * k) * (1 - smooth(0.65, 1, k)) : 0);
  }
  // Sparks: streaks that stretch with their speed and always point along their flight.
  for (let i = 0; i < SPARKS; i++) {
    const { pos, vel, life } = sparkAt(i, t);
    const f = smooth(0, 0.03, t) * (1 - smooth(0.55 * life, life, t)), len = 0.05 + 0.06 * Math.hypot(vel[0], vel[1], vel[2]);
    o(`spark_${i}`).position.set(pos[0], pos[1], pos[2]);
    o(`spark_${i}`).quaternion.set(...aim(vel));
    o(`spark_${i}`).scale.set(Math.max(HIDDEN, 0.03 * f), Math.max(HIDDEN, 0.03 * f), Math.max(HIDDEN, len * f));
  }
  // Embers: specks that float up out of the blast, flickering, and wink out one by one.
  for (let i = 0; i < EMBERS; i++) {
    const t0 = 0.05 + 0.3 * hash(i, 9), life = 0.8 + 0.75 * hash(i, 10), s = Math.max(0, t - t0);
    const a = hash(i, 11) * TAU, r0 = 0.1 + 0.3 * hash(i, 12);
    o(`ember_${i}`).position.set(Math.cos(a) * r0 + 0.08 * Math.sin(3 * s + i), -0.2 + 0.5 * hash(i, 13) + 0.5 * s, Math.sin(a) * r0 + 0.08 * Math.cos(2.5 * s + i));
    size(`ember_${i}`, 0.035 * (0.7 + 0.6 * hash(i, 14)) * (0.75 + 0.25 * Math.sin(25 * t + i)) * smooth(t0, t0 + 0.05, t) * (1 - smooth(life - 0.35, life, t)));
  }
  // Cinders: hot chunks that tumble out and come to rest on the floor.
  for (let i = 0; i < CINDERS; i++) {
    const yaw = hash(i, 25) * TAU, pitch = 0.3 + 0.9 * hash(i, 26), speed = 1.6 + 1.4 * hash(i, 27);
    const vy = Math.sin(pitch) * speed, h = Math.cos(pitch) * speed, drop = H - 0.02;
    const tt = Math.min(t, (vy + Math.sqrt(vy * vy + 2 * G * drop)) / G); // until it lands
    o(`cinder_${i}`).position.set(Math.cos(yaw) * h * tt, vy * tt - (G / 2) * tt * tt, Math.sin(yaw) * h * tt);
    o(`cinder_${i}`).rotation.set((4 + 8 * hash(i, 28)) * tt, (3 + 6 * hash(i, 29)) * tt, 0);
  }
};

/** @param {typeof import('three')} THREE */
export default (THREE) => {
  // ---------------------------------------------------------------- painted textures
  const paint = (/** @type {number} */ px, /** @type {(ctx: CanvasRenderingContext2D) => void} */ draw) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: px, height: px });
    draw(/** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d')));
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    return map;
  };
  /** A soft round blob; every texture is built from these and fades to nothing before the canvas edge. */
  const blob = (/** @type {CanvasRenderingContext2D} */ ctx, /** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ r, /** @type {string} */ rgb, /** @type {[number, number][]} */ stops) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    for (const [at, alpha] of stops) g.addColorStop(at, `rgba(${rgb}, ${alpha})`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  };
  /** A seeded point between `near` and `far` pixels from the centre of a 128 px canvas. @returns {[number, number]} */
  const around = (/** @type {number} */ k, /** @type {number} */ seed, /** @type {number} */ near, /** @type {number} */ far) => {
    const a = hash(k, seed) * TAU, d = near + (far - near) * hash(k, seed + 1);
    return [64 + Math.cos(a) * d, 64 + Math.sin(a) * d];
  };
  const glowMap = paint(64, (ctx) => blob(ctx, 32, 32, 32, '255, 255, 255', [[0, 1], [0.2, 0.85], [0.5, 0.3], [1, 0]]));
  const fireMap = paint(128, (ctx) => { // red billows, orange body, yellow heart, white-hot centre
    for (let k = 0; k < 16; k++) blob(ctx, ...around(k, 40, 8, 26), 20 + 14 * hash(k, 42), '235, 70, 20', [[0, 0.5], [0.5, 0.25], [1, 0]]);
    for (let k = 0; k < 10; k++) blob(ctx, ...around(k, 43, 4, 18), 16 + 10 * hash(k, 45), '255, 150, 40', [[0, 0.75], [0.5, 0.35], [1, 0]]);
    for (let k = 0; k < 6; k++) blob(ctx, ...around(k, 46, 2, 10), 12 + 8 * hash(k, 48), '255, 215, 110', [[0, 0.9], [1, 0]]);
    blob(ctx, 64, 64, 16, '255, 240, 190', [[0, 0.8], [0.5, 0.45], [1, 0]]);
  });
  const smokeMap = paint(128, (ctx) => { // light and dark billows, tinted by each material's colour
    for (let k = 0; k < 18; k++) {
      const v = Math.round(170 + 85 * hash(k, 52));
      blob(ctx, ...around(k, 50, 6, 28), 16 + 16 * hash(k, 53), `${v}, ${v}, ${v}`, [[0, 0.45], [0.6, 0.2], [1, 0]]);
    }
  });
  const streakMap = paint(64, (ctx) => { // a tapering tail (u = 0) to a hot head (u = 1)
    for (let k = 0; k < 12; k++) blob(ctx, 6 + 4 * k, 32, 2 + 1.1 * k, '255, 255, 255', [[0, 0.2 + 0.06 * k], [1, 0]]);
    blob(ctx, 50, 32, 12, '255, 255, 255', [[0, 1], [1, 0]]);
  });
  const bandMap = paint(64, (ctx) => { // shockwave: dense at the ground (bottom of the canvas = v 0), dusty streaks up
    const g = ctx.createLinearGradient(0, 64, 0, 0);
    g.addColorStop(0, 'rgba(255, 255, 255, 0.9)');
    g.addColorStop(0.25, 'rgba(255, 255, 255, 0.55)');
    g.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    for (let k = 0; k < 24; k++) {
      ctx.fillStyle = `rgba(255, 255, 255, ${0.15 + 0.2 * hash(k, 55)})`;
      const h = 20 + 36 * hash(k, 56);
      ctx.fillRect(64 * hash(k, 54), 64 - h, 1.5, h);
    }
  });

  // ---------------------------------------------------------------- sprite shapes
  /** Unit quads through the origin, one per pair of axes [u, v]; crossed, they read as a volume from any side. */
  const quads = (/** @type {number[][][]} */ pairs) => {
    /** @type {number[]} */ const pos = [], uv = [], idx = [];
    for (const [a, b] of pairs) {
      const n = pos.length / 3;
      for (const [s, t] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        pos.push(...a.map((ak, k) => (s - 0.5) * ak + (t - 0.5) * b[k]));
        uv.push(s, t);
      }
      idx.push(n, n + 1, n + 2, n, n + 2, n + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  };
  const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1];
  // Six quads facing the six axes of an icosahedron: from any side several face the camera, so the one
  // seen edge-on (which reads as a line) is a faint fraction of the whole puff.
  const phi = (1 + Math.sqrt(5)) / 2;
  const facing = (/** @type {number[]} */ n) => {
    const l = Math.hypot(...n), [a, b, c] = n.map((x) => x / l), side = Math.abs(b) < 0.9 ? Y : X;
    const u = [side[1] * c - side[2] * b, side[2] * a - side[0] * c, side[0] * b - side[1] * a], m = Math.hypot(...u);
    const v = [b * u[2] - c * u[1], c * u[0] - a * u[2], a * u[1] - b * u[0]];
    return [u.map((x) => x / m), v.map((x) => x / m)];
  };
  const puff = quads([[0, 1, phi], [0, 1, -phi], [1, phi, 0], [1, -phi, 0], [phi, 0, 1], [-phi, 0, 1]].map(facing));
  const streak = quads([[Z, X], [Z, Y]]); // texture u runs along +Z, the way the spark flies
  const decal = quads([[X, Z]]); // flat on the ground

  // ---------------------------------------------------------------- materials (unlit, soft-edged, seen from both sides)
  const sprite = (/** @type {string} */ name, /** @type {THREE.Texture} */ map, color = 0xffffff, opacity = 1) =>
    new THREE.MeshBasicMaterial({ name, map, color, opacity, transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const fire = sprite('fire', fireMap, 0xffffff, 0.5);
  const ember = sprite('ember', glowMap, 0xffb240);

  // ---------------------------------------------------------------- parts
  const part = (/** @type {string} */ name, /** @type {THREE.BufferGeometry} */ geo, /** @type {THREE.Material} */ mat, /** @type {THREE.Object3D} */ parent) => {
    const m = new THREE.Mesh(geo, mat);
    m.name = name;
    parent.add(m);
    return m;
  };
  const group = (/** @type {string} */ name, /** @type {THREE.Object3D} */ parent) => {
    const g = new THREE.Group();
    g.name = name;
    parent.add(g);
    return g;
  };

  const vfx = new THREE.Group();
  vfx.name = 'fireball';
  const origin = group('origin', vfx); // everything is placed and animated around this point
  origin.position.y = H;

  const projectile = group('projectile', origin);
  part('core', new THREE.SphereGeometry(0.045, 16, 12), new THREE.MeshBasicMaterial({ name: 'white_hot', color: 0xfffbf0 }), projectile);
  // Puff opacities are per quad: the six quads add up to about twice as much where they overlap.
  part('core_glow', puff, sprite('core_glow', glowMap, 0xfff1c8, 0.5), projectile).rotation.set(0.6, 0.8, 0);
  part('halo', puff, sprite('halo', glowMap, 0xff6a14, 0.22), projectile).rotation.set(0.6, 0.8, 0);
  for (let i = 0; i < FLAMES; i++) part(`flame_${i}`, puff, fire, projectile);

  const trail = group('trail', origin);
  const trailSmoke = sprite('trail_smoke', smokeMap, 0x7a726a, 0.14);
  for (let i = 0; i < TRAIL; i++) {
    const p = group(`trail_${i}`, trail);
    part(`trail_fire_${i}`, puff, fire, p);
    part(`trail_smoke_${i}`, puff, trailSmoke, p);
  }
  for (let i = 0; i < SHED; i++) part(`shed_${i}`, puff, ember, trail);

  const impact = group('impact', origin);
  part('flash', puff, sprite('flash', glowMap, 0xfffbea, 0.5), impact).rotation.set(0.6, 0.8, 0);
  part('flash_halo', puff, sprite('flash_halo', glowMap, 0xff8a2a, 0.26), impact).rotation.set(0.6, 0.8, 0);
  part('ground_glow', decal, sprite('ground_glow', glowMap, 0xff5a10, 0.7), impact).position.y = -H + 0.01;
  const band = new THREE.LatheGeometry([new THREE.Vector2(1, 0), new THREE.Vector2(1, 1)], 48); // open ring, radius and height 1
  part('shockwave', band, sprite('shockwave', bandMap, 0xffc890, 0.7), impact).position.y = -H + 0.005;
  const burstSmoke = sprite('burst_smoke', smokeMap, 0x6a625b, 0.19);
  for (let i = 0; i < BURST; i++) {
    const b = group(`burst_${i}`, impact);
    part(`burst_fire_${i}`, puff, fire, b);
    part(`burst_smoke_${i}`, puff, burstSmoke, b);
  }
  const smoke = sprite('smoke', smokeMap, 0x7a726a, 0.18);
  for (let i = 0; i < SMOKE; i++) part(`smoke_${i}`, puff, smoke, impact);
  const spark = sprite('spark', streakMap, 0xffd890);
  for (let i = 0; i < SPARKS; i++) part(`spark_${i}`, streak, spark, impact);
  for (let i = 0; i < EMBERS; i++) part(`ember_${i}`, puff, ember, impact);
  const rock = new THREE.IcosahedronGeometry(0.022, 0);
  const cinder = new THREE.MeshStandardMaterial({ name: 'cinder', color: 0x2b211c, roughness: 0.9, emissive: 0xff7a20, emissiveIntensity: 0.9 });
  for (let i = 0; i < CINDERS; i++) part(`cinder_${i}`, rock, cinder, impact).scale.set(1 + 0.5 * hash(i, 60), 0.7 + 0.4 * hash(i, 61), 1 + 0.3 * hash(i, 62));

  return vfx;
};
