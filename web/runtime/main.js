// @ts-check
// Sandbox runtime. Runs inside <iframe sandbox="allow-scripts"> (opaque origin): user code executes here,
// never in the app's origin. Bundled into one file (vite.runtime.config.js) and handed over by postMessage,
// because an opaque-origin frame cannot fetch the app's modules (CORS).
// This file only routes the editor's messages: the 3D side lives in view3d.js, the 2D side in view2d.js.
import { send } from './send.js';
// view3d first: its canvas goes into <body> before the 2D preview's, as before the split.
import { capture3d, export3d, highlightRange, import3d, run3d, setClip3d, setTheme3d, setVisible3d, verify3d, viewer3d } from './view3d.js';
import { capture2d, control2d, export2d, run2d, setTheme2d, setVisible2d, state2d } from './view2d.js';

const FORMATS_3D = ['glb', 'godot', 'unity'];
let mode = '3d';

/** Show the 3D viewport or the 2D preview. @param {string} next */
function setMode(next) {
  if (next === mode) return;
  mode = next;
  setVisible3d(mode === '3d');
  setVisible2d(mode === '2d');
}

addEventListener('message', async (event) => {
  if (event.source !== parent) return;
  const msg = event.data;
  try {
    if (msg.type === 'run') {
      setMode(msg.mode);
      await (msg.mode === '2d' ? run2d(msg.code, msg.id) : run3d(msg.code, msg.id));
    } else if (msg.type === 'highlight') {
      highlightRange(msg.from, msg.to);
    } else if (msg.type === 'theme') {
      setTheme3d(msg.dark);
      setTheme2d(msg.dark);
    } else if (msg.type === 'setClip3d') {
      setClip3d(String(msg.clip));
    } else if (['setClip', 'setSmooth', 'setPlaying', 'setSheetView'].includes(msg.type)) {
      await control2d(msg);
    } else if (msg.type === 'export') {
      await (FORMATS_3D.includes(msg.format) ? export3d(msg.format) : export2d(String(msg.format)));
    } else if (msg.type === 'import') {
      await import3d(msg.buffer, msg.name);
    } else if (msg.type === 'capture') { // AI visual critique: snapshots of what is on screen
      send({ type: 'captured', id: msg.id, images: mode === '2d' ? await capture2d() : capture3d() });
    } else if (msg.type === 'verify') { // AI refine: compare a candidate with the imported GLB, off screen
      send({ type: 'verified', id: msg.id, ...(await verify3d(msg.code)) });
    }
  } catch (err) {
    const e = /** @type {Error} */ (err);
    send({ type: 'error', id: msg.id, message: msg.id ? `${e.name}: ${e.message}` : e.message });
  }
});

// Handle for devtools and the end-to-end test.
Object.assign(globalThis, { meshcodeViewer: { ...viewer3d, view2d: state2d } });

send({ type: 'ready' });
