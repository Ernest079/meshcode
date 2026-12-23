// End-to-end: the built web app in headless Chrome (WebGL via SwiftShader).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import validator from 'gltf-validator';
import { buildFile, inspectGLB, launchChrome, serve } from '../src/browser.mjs';
import { fakeLLM } from './fake-llm.mjs';

/** @type {Awaited<ReturnType<typeof serve>>} */ let server;
/** @type {import('playwright-core').Browser} */ let browser;
/** @type {import('playwright-core').BrowserContext} */ let context;
/** @type {import('playwright-core').Page} */ let page;
/** @type {string[]} */ const pageErrors = [];

const stat = (/** @type {string} */ name) => page.locator(`[data-stat="${name}"]`);
const code = () => page.evaluate(() => globalThis.meshcodeEditor.state.doc.toString());
/** Wait until the viewer reports stats for the current code. */
const statsReady = (/** @type {string} */ triangles) =>
  page.waitForFunction((t) => document.querySelector('[data-stat="triangles"]')?.textContent === t, triangles, { timeout: 20000 });

before(async () => {
  execFileSync('pnpm', ['-s', 'build'], { stdio: 'ignore' });
  server = await serve({ '': path.resolve('dist') });
  browser = await launchChrome();
  context = await browser.newContext({ acceptDownloads: true });
  page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push(m.text()); });
  await page.goto(server.url);
});

after(async () => {
  await context?.close();
  await browser?.close();
  await server?.close();
});

test('default example renders and its exported GLB matches the CLI build', async () => {
  const cli = (await buildFile('examples/3d/torch.js')).stats;
  await statsReady(cli.triangles.toLocaleString('en'));
  assert.equal(await stat('meshes').textContent(), String(cli.meshes));
  assert.equal(await stat('drawCalls').textContent(), String(cli.meshes), 'one draw call per mesh (instancing included)');

  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
  assert.equal(download.suggestedFilename(), 'torch.glb');
  const glb = await readFile(/** @type {string} */ (await download.path()));
  assert.equal((await validator.validateBytes(new Uint8Array(glb))).issues.numErrors, 0);
  const web = await inspectGLB(glb);
  assert.equal(web.triangles, cli.triangles);
  assert.equal(web.instances, cli.instances);
  [...cli.min, ...cli.max].forEach((v, i) => assert.ok(Math.abs(v - [...web.min, ...web.max][i]) <= 1e-4, `bbox[${i}]`));
});

test('importing a GLB puts equivalent code in the editor', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'meshcode-'));
  const file = path.join(dir, 'crates.glb');
  await writeFile(file, (await buildFile('test/fixtures/instanced.js')).glb);
  await page.setInputFiles('#import', file);
  await statsReady('72');
  assert.match(await code(), /new THREE\.InstancedMesh\(g0, mat0, 6\)/);
  assert.match(await page.locator('#status').textContent() ?? '', /imported: box ×1, instancedMesh ×1/);
});

test('share link restores the exact code in a fresh page', async () => {
  const original = await code();
  await page.click('#share');
  await page.waitForFunction(() => location.hash.startsWith('#mode=3d&code='));
  const other = await context.newPage();
  await other.goto(page.url());
  await other.waitForFunction(() => document.querySelector('[data-stat="triangles"]')?.textContent === '72', null, { timeout: 20000 });
  assert.equal(await other.evaluate(() => globalThis.meshcodeEditor.state.doc.toString()), original);
  await other.close();
});

test('share inside an embedding page (itch.io) shows the link to copy', async () => {
  const host = await context.newPage();
  await host.setContent(`<iframe src="${server.url}" style="width:1200px;height:800px"></iframe>`);
  const app = host.frames()[1];
  await app.waitForFunction(() => document.querySelector('[data-stat="triangles"]')?.textContent !== '–', null, { timeout: 20000 });
  await app.click('#share');
  // No clipboard-write permission in a cross-origin frame without allow="clipboard-write" → the dialog fallback.
  await app.waitForFunction(() => /** @type {HTMLDialogElement} */ (document.querySelector('#share-dialog')).open);
  const link = await app.locator('#share-url').inputValue();
  assert.ok(link.startsWith(`${server.url.replace(/\/$/, '')}/#mode=3d&code=`), link);
  await host.close();
});

test('user code is sandboxed: it cannot reach the app page', async () => {
  assert.deepEqual(pageErrors, [], 'no errors before the attack');
  await page.evaluate(() => {
    const ed = globalThis.meshcodeEditor;
    ed.dispatch({ changes: { from: 0, to: ed.state.doc.length, insert:
      "export default (T) => { parent.document.title = 'pwned'; return new T.Group(); };" } });
  });
  await page.click('#run');
  await page.locator('#error').waitFor({ state: 'visible' });
  assert.match(await page.locator('#error').textContent() ?? '', /cross-origin|Blocked a frame/i);
  assert.equal(await page.title(), 'meshcode');
});

test('PWA: valid manifest and works offline after the first visit', async () => {
  const ctx = await browser.newContext();
  try {
    const p = await ctx.newPage();
    const loaded = () => p.waitForFunction(() => !['–', undefined].includes(document.querySelector('[data-stat="triangles"]')?.textContent), null, { timeout: 20000 });
    await p.goto(server.url);
    await loaded();
    await p.evaluate(() => navigator.serviceWorker.ready);
    await p.reload(); // now under service-worker control: every asset gets cached
    await loaded();
    const cdp = await ctx.newCDPSession(p);
    assert.deepEqual((await cdp.send('Page.getAppManifest')).errors, []);
    await ctx.setOffline(true);
    await p.reload();
    await loaded();
  } finally {
    await ctx.close();
  }
});

test('theme picker applies and remembers light/dark', async () => {
  const p = await context.newPage();
  await p.goto(server.url);
  const isDark = () => p.evaluate(() => document.documentElement.classList.contains('dark'));
  await p.selectOption('#theme', 'dark');
  assert.equal(await isDark(), true);
  await p.reload();
  assert.equal(await isDark(), true, 'remembered across reloads, applied before first paint');
  await p.selectOption('#theme', 'light');
  assert.equal(await isDark(), false);
  await p.selectOption('#theme', 'system');
  await p.close();
});

test('2D mode: example renders, exports PNG at sheet size, SVG source exports as-is', async () => {
  const p = await context.newPage();
  await p.goto(server.url);
  await p.selectOption('#examples', 'walk');
  await p.waitForFunction(() => document.querySelector('[data-stat="frames"]')?.textContent === '8 → sheet 512×64', null, { timeout: 20000 });
  assert.equal(await p.getAttribute('#mode-2d', 'aria-pressed'), 'true');
  await p.selectOption('#format', 'png');
  const [png] = await Promise.all([p.waitForEvent('download'), p.click('#export')]);
  assert.equal(png.suggestedFilename(), 'spritesheet.png');
  const bytes = await readFile(/** @type {string} */ (await png.path()));
  assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [512, 64]);
  await p.selectOption('#format', 'png@2');
  const [png2] = await Promise.all([p.waitForEvent('download'), p.click('#export')]);
  assert.equal(png2.suggestedFilename(), 'spritesheet@2x.png');
  const bytes2 = await readFile(/** @type {string} */ (await png2.path()));
  assert.deepEqual([bytes2.readUInt32BE(16), bytes2.readUInt32BE(20)], [1024, 128]);
  await p.selectOption('#format', 'svg'); // canvas module → vector SVG; this pixel art stays crisp
  const [vec] = await Promise.all([p.waitForEvent('download'), p.click('#export')]);
  assert.equal(vec.suggestedFilename(), 'spritesheet.svg');
  const vecText = await readFile(/** @type {string} */ (await vec.path()), 'utf8');
  assert.match(vecText, /^<svg[^>]* width="512" height="64"/);
  assert.match(vecText, /image-rendering: pixelated/);

  await p.selectOption('#examples', 'icons');
  await p.waitForFunction(() => document.querySelector('[data-stat="kind"]')?.textContent === 'svg', null, { timeout: 20000 });
  await p.selectOption('#format', 'svg');
  const [svg] = await Promise.all([p.waitForEvent('download'), p.click('#export')]);
  const source = await p.evaluate(() => globalThis.meshcodeEditor.state.doc.toString());
  assert.equal(await readFile(/** @type {string} */ (await svg.path()), 'utf8'), source);

  // Share link keeps the mode.
  await p.click('#share');
  await p.waitForFunction(() => location.hash.startsWith('#mode=2d&code='));
  await p.close();
});

test('2D rigging: smooth flag, multi-clip selector, Crisp/Smooth toggle, and clip PNG export', async () => {
  const p = await context.newPage();
  const RIG = `export const size = [128, 128];
export const smooth = true;
export const clips = {
  idle: { duration: 0.5, fps: 12, loop: true },
  celebrate: { frames: 4, fps: 12, loop: false },
};
export default (ctx, { width, height, clip, u, ease, rig }) => {
  const s = 1 + (clip === 'celebrate' ? 0.25 * ease.outBack(u) : 0.08 * Math.sin(u * Math.PI * 2));
  rig.node(ctx, { x: width / 2, y: height / 2, squash: s }, () => {
    ctx.fillStyle = clip === 'celebrate' ? '#f59e0b' : '#7c3aed';
    ctx.beginPath();
    ctx.ellipse(0, 0, 32, 32, 0, 0, Math.PI * 2);
    ctx.fill();
  });
};
`;
  try {
    await p.goto(server.url);
    await p.click('#mode-2d');
    await p.evaluate((src) => {
      const ed = globalThis.meshcodeEditor;
      ed.dispatch({ changes: { from: 0, to: ed.state.doc.length, insert: src } });
    }, RIG);
    await p.click('#run');
    await p.waitForFunction(() => document.querySelector('[data-stat="frames"]')?.textContent === '6 → sheet 768×128', null, { timeout: 20000 });
    assert.equal(await p.locator('#smooth-2d').textContent(), 'Smooth');
    assert.equal(await p.locator('#clip-2d').isVisible(), true);
    assert.equal(await p.locator('#clip-2d').inputValue(), 'idle');

    // Toggle Smooth -> Crisp and back.
    await p.click('#smooth-2d');
    await p.waitForFunction(() => document.querySelector('#smooth-2d')?.textContent === 'Crisp');
    await p.click('#smooth-2d');
    await p.waitForFunction(() => document.querySelector('#smooth-2d')?.textContent === 'Smooth');

    // Switch clip -> stats update and export uses the active clip's dimensions and filename.
    await p.selectOption('#clip-2d', 'celebrate');
    await p.waitForFunction(() => document.querySelector('[data-stat="frames"]')?.textContent === '4 → sheet 512×128', null, { timeout: 20000 });
    await p.selectOption('#format', 'png');
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#export')]);
    assert.equal(dl.suggestedFilename(), 'celebrate-spritesheet.png');
    const bytes = await readFile(/** @type {string} */ (await dl.path()));
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [512, 128]);
  } finally {
    await p.close();
  }
});

test('3D export to Godot and Unity downloads engine source', async () => {
  const p = await context.newPage();
  await p.goto(server.url);
  await p.selectOption('#examples', 'spaceship');
  await p.waitForFunction(() => document.querySelector('[data-stat="meshes"]')?.textContent === '21', null, { timeout: 20000 });
  for (const [format, file, marker] of [['godot', 'spaceship.gd', 'extends Node3D'], ['unity', 'SpaceshipModel.cs', 'public class SpaceshipModel : MonoBehaviour']]) {
    await p.selectOption('#format', format);
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#export')]);
    assert.equal(dl.suggestedFilename(), file);
    assert.ok((await readFile(/** @type {string} */ (await dl.path()), 'utf8')).includes(marker));
  }
  await p.close();
});

test('AI panel: generate (with a repair), reject, edit with a diff, accept; the key stays in the tab', async () => {
  const fake = await fakeLLM();
  const p = await context.newPage();
  try {
    const fence = (/** @type {string} */ c) => `Sure:\n\`\`\`js\n${c}\`\`\``;
    const BOX = 'export default (THREE) => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());\n';
    const TALL = BOX.replace('BoxGeometry()', 'BoxGeometry(1, 3, 1)');
    const editorCode = () => p.evaluate(() => globalThis.meshcodeEditor.state.doc.toString());
    await p.goto(server.url);
    await p.selectOption('#examples', 'torch'); // earlier tests left other drafts in this context
    await p.waitForFunction(() => document.querySelector('[data-stat="meshes"]')?.textContent !== '–', null, { timeout: 20000 });
    const torch = await editorCode();

    await p.click('#ai-toggle');
    await p.click('#ai-settings-open');
    await p.fill('#ai-base-url', `${fake.url}/v1`);
    await p.fill('#ai-key', 'sk-local-test');
    await p.dispatchEvent('#ai-key', 'change');
    await p.click('#ai-load-models');
    await p.waitForFunction(() => document.querySelector('#ai-settings-status')?.textContent?.startsWith('1 model:'));
    assert.equal(await p.inputValue('#ai-model'), 'fake-coder', 'first listed model picked');
    await p.click('#ai-settings button[value="done"]');
    assert.deepEqual(await p.evaluate(() => [localStorage.getItem('meshcode:ai-key'), sessionStorage.getItem('meshcode:ai-key')]), [null, 'sk-local-test']);

    fake.replies.push(fence("export default () => { throw new Error('first try'); };\n"), fence(BOX));
    await p.fill('#ai-prompt', 'a box');
    await p.press('#ai-prompt', 'Enter');
    await p.locator('#ai-review').waitFor({ state: 'visible', timeout: 20000 });
    await p.waitForFunction(() => /done in 2 replies/.test(document.querySelector('#status')?.textContent ?? ''), null, { timeout: 20000 });
    assert.equal(await editorCode(), BOX);
    await p.waitForFunction(() => document.querySelector('[data-stat="triangles"]')?.textContent === '12', null, { timeout: 20000 });
    const chat = fake.requests.filter((r) => r.path.endsWith('/chat/completions'));
    assert.equal(chat[0].headers.authorization, 'Bearer sk-local-test');
    assert.match(chat[1].body.messages.at(-1).content, /Error: first try/);

    await p.click('#ai-reject');
    assert.equal(await editorCode(), torch, 'reject restores the code from before');
    assert.equal(await p.locator('#ai-review').isHidden(), true);

    fake.replies.push(fence(TALL));
    await p.fill('#ai-prompt', 'make it tall');
    await p.click('#ai-edit');
    await p.locator('#ai-review').waitFor({ state: 'visible', timeout: 20000 });
    assert.match(fake.requests.at(-1)?.body.messages[1].content, /Current code:[\s\S]*wall torch/i, 'edit sends the current code');
    assert.ok(await p.locator('.cm-deletedChunk').count() > 0, 'edits show a diff against the previous code');
    await p.click('#ai-accept');
    assert.equal(await editorCode(), TALL);
    assert.equal(await p.locator('.cm-deletedChunk').count(), 0, 'diff closed after accept');
  } finally {
    await p.close();
    await fake.close();
  }
});

test('pick ↔ code: clicking a mesh selects its block; the cursor block is outlined; edits since the run are mapped', async () => {
  const p = await context.newPage();
  const MODEL = `const part = (T, name, x) => {
  const m = new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial());
  m.name = name;
  m.position.x = x;
  return m;
};
export default (T) => {
  const g = new T.Group();
  g.add(part(T, 'left', -1.5));
  g.add(part(T, 'right', 1.5));
  const solo = new T.Mesh(new T.SphereGeometry(0.4), new T.MeshStandardMaterial());
  solo.name = 'solo';
  solo.position.set(0, 0, 1.2);
  g.add(solo);
  return g;
};
`;
  try {
    await p.goto(server.url);
    await p.evaluate((code) => {
      const ed = globalThis.meshcodeEditor;
      ed.dispatch({ changes: { from: 0, to: ed.state.doc.length, insert: code } });
    }, MODEL);
    await p.click('#run');
    await p.waitForFunction(() => document.querySelector('[data-stat="meshes"]')?.textContent === '3', null, { timeout: 20000 });
    const viewer = /** @type {import('playwright-core').Frame} */ (p.frames().find((f) => f !== p.mainFrame()));
    const box = /** @type {{ x: number, y: number }} */ (await p.locator('#viewer').boundingBox());
    /** Click the screen position of a named object's centre, as a user would. @param {string} name */
    const clickOn = async (name) => {
      const [x, y] = await viewer.evaluate((n) => {
        const v = globalThis.meshcodeViewer, o = v.current().getObjectByName(n);
        const c = o.getWorldPosition(o.position.clone()).project(v.camera);
        return [((c.x + 1) / 2) * innerWidth, ((1 - c.y) / 2) * innerHeight];
      }, name);
      await p.evaluate(() => { document.querySelector('#status').textContent = ''; });
      await p.mouse.click(box.x + x, box.y + y);
      await p.waitForFunction((n) => document.querySelector('#status')?.textContent?.startsWith(`${n} → line`), name); // the reply is async
    };
    const selected = () => p.evaluate(() => { const s = globalThis.meshcodeEditor.state; return s.sliceDoc(s.selection.main.from, s.selection.main.to); });
    const outlined = () => viewer.evaluate(() => globalThis.meshcodeViewer.highlighted());

    await clickOn('right');
    assert.equal(await selected(), "g.add(part(T, 'right', 1.5));", 'the call that makes this part, not the shared helper line');
    assert.deepEqual(await outlined(), ['right']);
    assert.match(await p.locator('#status').textContent() ?? '', /right → line 10/);

    await clickOn('solo');
    assert.equal(await selected(), "const solo = new T.Mesh(new T.SphereGeometry(0.4), new T.MeshStandardMaterial());\n  solo.name = 'solo';\n  solo.position.set(0, 0, 1.2);");

    // Cursor → viewer: a configuring line outlines its object; the helper's line outlines every part it made.
    const cursorAt = (/** @type {string} */ text) => p.evaluate((t) => {
      const ed = globalThis.meshcodeEditor;
      ed.dispatch({ selection: { anchor: ed.state.doc.toString().indexOf(t) }, userEvent: 'select' });
    }, text);
    await cursorAt("solo.position.set");
    await viewer.waitForFunction(() => globalThis.meshcodeViewer.highlighted().join() === 'solo');
    await cursorAt('new T.BoxGeometry');
    await viewer.waitForFunction(() => globalThis.meshcodeViewer.highlighted().join() === 'left,right');

    // Edits since the last good run (this one does not compile) are mapped: picking still lands right.
    await p.evaluate(() => globalThis.meshcodeEditor.dispatch({ changes: { from: 0, insert: '@@ not code\n\n' } }));
    await p.locator('#error').waitFor({ state: 'visible', timeout: 20000 });
    await clickOn('left');
    assert.equal(await selected(), "g.add(part(T, 'left', -1.5));");
  } finally {
    await p.close();
  }
});

test('the code panel docks on any side, resizes, and the layout survives a reload', async () => {
  const p = await context.newPage();
  try {
    await p.goto(server.url);
    const box = (/** @type {string} */ sel) => /** @type {Promise<{ x: number, y: number, width: number, height: number }>} */ (p.locator(sel).boundingBox());
    const W = (await box('#workspace')).width;

    // Drag the code title onto the bottom of the workspace: code goes below the preview.
    const ws = await box('#workspace');
    await p.locator('[data-panel="code"]').dragTo(p.locator('#workspace'), { targetPosition: { x: ws.width / 2, y: ws.height - 10 } });
    assert.equal(await p.locator('#workspace').getAttribute('data-code'), 'bottom');
    assert.ok((await box('#code-panel')).y > (await box('#viewer')).y, 'code below the preview');

    // Dragging the preview to the left sends the code right.
    await p.locator('[data-panel="preview"]').dragTo(p.locator('#workspace'), { targetPosition: { x: 10, y: ws.height / 2 } });
    assert.equal(await p.locator('#layout').inputValue(), 'right');
    assert.ok((await box('#code-panel')).x > (await box('#viewer')).x, 'code right of the preview');

    // Keyboard resize: the divider follows the arrow, so ArrowLeft grows a right-hand code panel.
    const before = (await box('#code-panel')).width;
    await p.locator('#splitter').press('ArrowLeft');
    assert.ok((await box('#code-panel')).width > before + W * 0.04);

    await p.selectOption('#layout', 'top');
    await p.reload();
    assert.equal(await p.locator('#workspace').getAttribute('data-code'), 'top');
    assert.equal(await p.locator('#splitter').getAttribute('aria-valuenow'), '55');
  } finally {
    await p.evaluate(() => { localStorage.removeItem('meshcode:layout'); localStorage.removeItem('meshcode:split'); });
    await p.close();
  }
});

test('animate export: the preview plays it and the exported GLB carries it', async () => {
  const p = await context.newPage();
  try {
    await p.goto(server.url);
    await p.selectOption('#examples', 'chest'); // runs as soon as the viewer is ready
    const viewer = /** @type {import('playwright-core').Frame} */ (p.frames().find((f) => f !== p.mainFrame()));
    const hingeX = () => viewer.evaluate(() => globalThis.meshcodeViewer.current()?.getObjectByName('lid_hinge')?.rotation.x ?? null);
    await viewer.waitForFunction(() => globalThis.meshcodeViewer.current()?.getObjectByName('lid_hinge'), null, { timeout: 20000 });
    const a = await hingeX();
    await p.waitForTimeout(300);
    assert.notEqual(await hingeX(), a, 'the lid moves in the preview');

    const [download] = await Promise.all([p.waitForEvent('download'), p.click('#export')]);
    const report = await validator.validateBytes(new Uint8Array(await readFile(/** @type {string} */ (await download.path()))));
    assert.equal(report.issues.numErrors, 0);
    assert.equal(report.info.animationCount, 1);

    // Bad animation exports surface in the error box, like any other model error.
    await p.evaluate(() => globalThis.meshcodeEditor.dispatch({ changes: { from: 0, insert: 'export const fps = 0.5;\n' } }));
    await p.locator('#error').filter({ hasText: '`fps` must be a whole number from 1 to 120, got 0.5' }).waitFor({ timeout: 20000 });
  } finally {
    await p.close();
  }
});

test('3D clips: the preview bar lists them, switching plays the other clip, and export keeps every clip in the rest pose', async () => {
  const p = await context.newPage();
  try {
    await p.goto(server.url);
    const select = p.locator('#clip-3d');
    assert.equal(await select.isHidden(), true, 'hidden while the model has fewer than two clips');
    await p.selectOption('#examples', 'adventurer');
    await select.waitFor({ state: 'visible', timeout: 20000 });
    assert.deepEqual(await select.locator('option').allTextContents(), ['idle', 'walk', 'wave']);
    const viewer = /** @type {import('playwright-core').Frame} */ (p.frames().find((f) => f !== p.mainFrame()));
    await select.selectOption('wave');
    await viewer.waitForFunction(() => globalThis.meshcodeViewer.clip() === 'wave', null, { timeout: 5000 });
    // Waving lifts the right arm well above its rest angle.
    await viewer.waitForFunction(() => Math.abs(globalThis.meshcodeViewer.current().getObjectByName('shoulder_R').rotation.z) > 1, null, { timeout: 5000 });

    const [download] = await Promise.all([p.waitForEvent('download'), p.click('#export')]);
    const glb = new Uint8Array(await readFile(/** @type {string} */ (await download.path())));
    const report = await validator.validateBytes(glb);
    assert.equal(report.issues.numErrors, 0);
    assert.equal(report.info.animationCount, 3);
    assert.equal(await viewer.evaluate(() => globalThis.meshcodeViewer.clip()), 'wave', 'exporting does not reset the clip');
    // The exported nodes hold the rest pose (idle at t = 0), not the frame that was on screen.
    const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + new DataView(glb.buffer).getUint32(12, true))));
    const shoulder = json.nodes.find((/** @type {{ name: string }} */ n) => n.name === 'shoulder_R');
    assert.ok(Math.abs(shoulder.rotation?.[2] ?? 0) < 0.1, `rest pose, got ${JSON.stringify(shoulder.rotation)}`);
  } finally {
    await p.close();
  }
});
