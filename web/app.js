// BlockBenchBlock editor (Bedrock Block only) — clean-room UI.
// The model/math spec lives in core.js and is mirrored by the Rust binary.
import {
  FACES, PRESETS, presetNames, makeCube, makeBone, validateModel, exportGeometry,
  exportSnippets, importGeometry, collectFaces, computeBounds, modelSummary,
  projectPoint, resolveFaceUv, defaultFaceUvSize, renderPixels, FACE_TINTS, shadeForFace,
  buildAddon, makeProject, importProject, normalizeModel, cubePoint, effectiveOrigin, effectiveSize,
  blockBox, cubeBounds, RENDER_METHODS,
} from './core.js';

// ------------------------------------------------------------- token/API ---
const urlToken = new URLSearchParams(location.search).get('token');
if (urlToken) sessionStorage.setItem('bbb-token', urlToken);
const token = sessionStorage.getItem('bbb-token') || '';

async function api(path, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(path, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`server ${res.status} on ${path}`);
  return res.json();
}

// ------------------------------------------------------------------ state --
const state = {
  model: PRESETS.crate(),
  selection: null, // {type:'cube'|'bone', bone, cube?}
  yaw: 45, pitch: 35.264, zoom: 1,
  showGrid: true, wireframe: false, useTexture: true,
  textureImg: null, textureRgba: null,
  activeFace: 'north',
  packVersion: 1, // raised after every .mcaddon download so updates replace
};

const $ = (s) => document.querySelector(s);

const AUTOSAVE_KEY = 'bbb.autosave.v1';
try {
  const rawSave = localStorage.getItem(AUTOSAVE_KEY);
  if (rawSave) {
    const p = importProject(JSON.parse(rawSave));
    state.model = p.model;
    state.packVersion = p.packVersion || 1;
    state._autosaveRestored = true;
    state._autosaveTexture = p.textureDataUrl || null;
  }
} catch { /* no usable autosave; start from the default preset */ }
const canvas = $('#gl');
const ctx = canvas.getContext('2d');

function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('error', isError);
  t.hidden = false;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.hidden = true; }, 3200);
}

function download(filename, content, type = 'application/json') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}


// ------------------------------------------------------------------ history --
// Undo/redo via state snapshots (model JSON + texture PNG data URL).
// draw() is called after virtually every mutation (props, drags,
// structural ops, import), so diffing there catches model changes;
// texture edits bump textureEpoch at their choke points
// (refreshTextureImage / setTexture / clearTextureState). Bursts
// (typing, dragging, paint strokes) coalesce into one step via a
// 600ms debounce. Texture snapshots ride along as data URLs, so paint
// strokes, noise and hue-shift plugins are undoable too.
let undoStack = [];
let redoStack = [];
let textureEpoch = 0;
let committedTextureEpoch = 0;
let committedModelJson = JSON.stringify(state.model);
let pendingBefore = null;
let commitTimer = null;

function serializeModel() { return JSON.stringify(state.model); }

function currentTextureDataUrl() {
  if (!state.textureRgba) return null;
  try {
    const c = document.createElement('canvas');
    c.width = state.textureRgba.width; c.height = state.textureRgba.height;
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(state.textureRgba.data), c.width, c.height), 0, 0);
    return c.toDataURL('image/png');
  } catch { return null; } // tainted canvas: texture cannot be snapshotted
}

function serializeState() { return JSON.stringify({ m: state.model, t: currentTextureDataUrl() }); }

let committedSnapshot = serializeState();

function noteMaybeChanged() {
  if (serializeModel() === committedModelJson && textureEpoch === committedTextureEpoch) return;
  if (!pendingBefore) pendingBefore = committedSnapshot;
  updateUndoRedoButtons();
  clearTimeout(commitTimer);
  commitTimer = setTimeout(commitPending, 600);
}

function commitPending() {
  clearTimeout(commitTimer);
  if (!pendingBefore) return;
  const cur = serializeState();
  if (cur !== pendingBefore) {
    undoStack.push(pendingBefore);
    if (undoStack.length > 100) undoStack.shift();
    redoStack = [];
    committedSnapshot = cur;
    scheduleAutosave();
  }
  committedModelJson = serializeModel();
  committedTextureEpoch = textureEpoch;
  pendingBefore = null;
  updateUndoRedoButtons();
}

function restoreSnapshot(snap) {
  let parsed = null;
  try { parsed = JSON.parse(snap); } catch { parsed = null; }
  const model = parsed && parsed.m ? parsed.m : JSON.parse(snap);
  const tex = parsed && 't' in parsed ? parsed.t : undefined;
  state.model = model;
  state.model.namespace = state.model.namespace || 'bbb';
  state.model.block_props = state.model.block_props || {};
  state.selection = null;
  committedSnapshot = snap;
  committedModelJson = serializeModel();
  pendingBefore = null;
  clearTimeout(commitTimer);
  if (tex !== undefined) {
    if (tex) {
      // Async decode; when it lands, re-baseline so the load itself does
      // not become a spurious undo step. Edits made during the load keep
      // their pendingBefore (the snapshot being restored) and still
      // commit against it.
      loadTextureFromUrl(tex, 'history', false).then(() => {
        committedTextureEpoch = textureEpoch;
        committedSnapshot = serializeState();
        committedModelJson = serializeModel();
      }).catch(() => clearTextureState());
    } else {
      clearTextureState();
      committedTextureEpoch = textureEpoch;
    }
  }
  renderOutliner(); renderModelProps(); renderProps(); updateStatus(); validateSoon(); draw();
  updateUndoRedoButtons();
}

function undo() {
  commitPending();
  if (!undoStack.length) return;
  redoStack.push(serializeState());
  restoreSnapshot(undoStack.pop());
}

function redo() {
  if (!redoStack.length) return;
  undoStack.push(serializeState());
  restoreSnapshot(redoStack.pop());
}

function updateUndoRedoButtons() {
  const u = $('#btn-undo'), r = $('#btn-redo');
  if (u) u.disabled = !undoStack.length && !pendingBefore;
  if (r) r.disabled = !redoStack.length;
}

let autosaveTimer = null;
let autosaveDegraded = false;
function saveAutosaveNow() {
  const packVersion = state.packVersion || 1;
  // Include the painted texture: without it, a reload after autosave
  // silently lost every paint stroke (deep test).
  const textureDataUrl = currentTextureDataUrl();
  try {
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(makeProject(state.model, { packVersion, textureDataUrl })));
    autosaveDegraded = false;
    return;
  } catch { /* quota exceeded: retry without the (large) texture */ }
  try {
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(makeProject(state.model, { packVersion, textureDataUrl: null })));
    if (textureDataUrl && !autosaveDegraded) {
      autosaveDegraded = true;
      toast('Autosave storage is full — saved the model without its texture. Export a project file to keep the texture.', true);
    }
  } catch { /* storage unavailable/full even for the model alone */ }
}
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(saveAutosaveNow, 400);
}
window.addEventListener('beforeunload', () => { commitPending(); saveAutosaveNow(); });

// -------------------------------------------------------------- selection --
function selectedCube() {
  if (!state.selection || state.selection.type !== 'cube') return null;
  const bone = state.model.bones[state.selection.bone];
  return bone ? bone.cubes[state.selection.cube] || null : null;
}
function selectedBone() {
  if (!state.selection) return null;
  return state.model.bones[state.selection.bone] || null;
}
function select(sel) {
  state.selection = sel;
  renderOutliner();
  renderProps();
  updateStatus();
  draw();
}

// ------------------------------------------------------------------- draw --
function canvasSize() {
  const r = canvas.parentElement.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(50, Math.round(r.width * dpr));
  canvas.height = Math.max(50, Math.round(r.height * dpr));
  return { w: canvas.width, h: canvas.height, dpr };
}

function viewScale(w, h) {
  return (Math.min(w, h) / 34) * state.zoom;
}

const TARGET = [0, 8, 0]; // block centre in file coords
function project(p, w, h) {
  const s = viewScale(w, h);
  return projectPoint([p[0] - TARGET[0], p[1] - TARGET[1], p[2] - TARGET[2]], state.yaw, state.pitch, s, w / 2, h / 2);
}

function drawTexturedTri(img, pts, uvs) {
  // pts/uvs: 3 screen points + 3 texture-space points (texels)
  const [p0, p1, p2] = pts;
  const [q0, q1, q2] = uvs;
  const dq = { x1: q1[0] - q0[0], y1: q1[1] - q0[1], x2: q2[0] - q0[0], y2: q2[1] - q0[1] };
  const det = dq.x1 * dq.y2 - dq.y1 * dq.x2;
  if (Math.abs(det) < 1e-9) return;
  const dp = { x1: p1.x - p0.x, y1: p1.y - p0.y, x2: p2.x - p0.x, y2: p2.y - p0.y };
  // screen = M * uv + t ; M = dp * inv(dq)
  const a = (dp.x1 * dq.y2 - dp.x2 * dq.y1) / det;
  const b = (dp.x2 * dq.x1 - dp.x1 * dq.x2) / det;
  const c = (dp.y1 * dq.y2 - dp.y2 * dq.y1) / det;
  const d = (dp.y2 * dq.x1 - dp.y1 * dq.x2) / det;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y);
  ctx.closePath(); ctx.clip();
  ctx.setTransform(a, c, b, d, p0.x - a * q0[0] - b * q0[1], p0.y - c * q0[0] - d * q0[1]);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

function faceUvCorners(uvRect) {
  const { uv, uv_size } = uvRect;
  return [
    [uv[0], uv[1]],
    [uv[0] + uv_size[0], uv[1]],
    [uv[0] + uv_size[0], uv[1] + uv_size[1]],
    [uv[0], uv[1] + uv_size[1]],
  ];
}

function draw() {
  const { w, h } = canvasSize();
  const dark = document.documentElement.dataset.theme !== 'light';
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  if (dark) { grad.addColorStop(0, '#262b36'); grad.addColorStop(1, '#1b1f28'); }
  else { grad.addColorStop(0, '#f2f4f8'); grad.addColorStop(1, '#dde2ea'); }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  if (state.showGrid) drawGrid(w, h, dark);

  const faces = collectFaces(state.model).map((f) => {
    const pts = f.corners.map((p) => project(p, w, h));
    const depth = pts.reduce((s, p) => s + p.depth, 0) / pts.length;
    const uvCorners = faceUvCorners(f.uvRect);
    const texUvs = uvCorners.map(([u, v]) => [u, v]);
    return { ...f, pts, depth, texUvs, shade: shadeForFace(f.corners) };
  }).sort((a, b) => a.depth - b.depth);
  state._drawnFaces = faces;

  const useTex = state.useTexture && state.textureImg;
  for (const f of faces) {
    const tris = [[0, 1, 2], [0, 2, 3]];
    for (const t of tris) {
      const pts = t.map((i) => f.pts[i]);
      const uvs = t.map((i) => f.texUvs[i]);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(pts[1].x, pts[1].y); ctx.lineTo(pts[2].x, pts[2].y);
      ctx.closePath();
      if (useTex) {
        // tint via shade overlay after textured fill
        ctx.save(); ctx.closePath(); ctx.clip();
        drawTexturedTri(state.textureImg, pts, uvs);
        const sh = f.shade;
        if (sh < 0.99) {
          ctx.fillStyle = sh > 0.6 ? `rgba(255,255,255,${(1 - sh) * 0.35})` : `rgba(0,0,0,${(0.62 - sh) * 1.1})`;
          ctx.fill();
        }
        ctx.restore();
      } else {
        const tint = FACE_TINTS[f.face];
        const sh = f.shade;
        ctx.fillStyle = `rgb(${Math.round(tint[0] * sh)},${Math.round(tint[1] * sh)},${Math.round(tint[2] * sh)})`;
        ctx.fill();
      }
      if (state.wireframe) {
        ctx.strokeStyle = dark ? 'rgba(255,255,255,.35)' : 'rgba(20,20,30,.35)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    // subtle edge
    ctx.beginPath();
    f.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.strokeStyle = dark ? 'rgba(0,0,0,.28)' : 'rgba(0,0,0,.18)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // selection highlight
  const sel = selectedCube();
  if (sel) {
    for (const f of faces) {
      if (f.cube !== sel.name) continue;
      ctx.beginPath();
      f.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.strokeStyle = '#ffb224';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,178,36,.14)';
      ctx.fill();
    }
  }
  drawHandles(w, h);
  noteMaybeChanged();
}

function drawGrid(w, h, dark) {
  const line = (a, b, color, width = 1) => {
    const pa = project(a, w, h), pb = project(b, w, h);
    ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y);
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke();
  };
  const minor = dark ? 'rgba(255,255,255,.06)' : 'rgba(30,40,60,.08)';
  const major = dark ? 'rgba(255,255,255,.16)' : 'rgba(30,40,60,.22)';
  for (let i = -16; i <= 16; i += 4) {
    line([i, 0, -16], [i, 0, 16], i === 0 || i === 8 || i === -8 ? major : minor);
    line([-16, 0, i], [16, 0, i], i === 0 || i === 8 || i === -8 ? major : minor);
  }
  // block boundary footprint (file coords: x/z in [-8, 8])
  const bc = dark ? 'rgba(79,156,249,.8)' : 'rgba(47,127,224,.85)';
  line([-8, 0, -8], [8, 0, -8], bc, 1.6); line([8, 0, -8], [8, 0, 8], bc, 1.6);
  line([8, 0, 8], [-8, 0, 8], bc, 1.6); line([-8, 0, 8], [-8, 0, -8], bc, 1.6);
  // axes through origin
  line([0, 0, 0], [24, 0, 0], 'rgba(229,83,75,.75)');
  line([0, 0, 0], [0, 24, 0], 'rgba(63,182,139,.75)');
  line([0, 0, 0], [0, 0, 24], 'rgba(79,156,249,.75)');
}

// ------------------------------------------------------------ hit testing --
function pointInTri(px, py, a, b, c) {
  const d = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
  if (Math.abs(d) < 1e-9) return false;
  const l1 = ((b.y - c.y) * (px - c.x) + (c.x - b.x) * (py - c.y)) / d;
  const l2 = ((c.y - a.y) * (px - c.x) + (a.x - c.x) * (py - c.y)) / d;
  const l3 = 1 - l1 - l2;
  return l1 >= -0.01 && l2 >= -0.01 && l3 >= -0.01;
}

function pickCube(mx, my) {
  const faces = state._drawnFaces || [];
  const { dpr } = canvasSize();
  const px = mx * dpr, py = my * dpr;
  for (let i = faces.length - 1; i >= 0; i--) {
    const f = faces[i];
    if (pointInTri(px, py, f.pts[0], f.pts[1], f.pts[2]) || pointInTri(px, py, f.pts[0], f.pts[2], f.pts[3])) {
      const bi = state.model.bones.findIndex((b) => b.name === f.bone);
      if (bi < 0) continue;
      const ci = state.model.bones[bi].cubes.findIndex((c) => c.name === f.cube);
      if (ci >= 0) return { type: 'cube', bone: bi, cube: ci };
    }
  }
  return null;
}


// Resize handles: six face-centre handles on the selected cube, draggable
// along the cube's local axes (which may be rotated by cube/bone rotation).
// Dragging projects the pointer delta onto the handle axis's screen
// direction; snapping is 0.5 units (Shift: 0.25).
function cubeHandles(w, h) {
  const cube = selectedCube(), bone = selectedBone();
  if (!cube || !bone) return [];
  const eo = effectiveOrigin(cube), es = effectiveSize(cube);
  const m = state.model;
  const out = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const sign of [-1, 1]) {
      const local = [eo[0] + es[0] / 2, eo[1] + es[1] / 2, eo[2] + es[2] / 2];
      local[axis] = sign < 0 ? eo[axis] - 2 : eo[axis] + es[axis] + 2;
      const sp = project(cubePoint(m, bone, cube, local), w, h);
      const local2 = [...local];
      local2[axis] += sign * 4;
      const sp2 = project(cubePoint(m, bone, cube, local2), w, h);
      out.push({ axis, sign, x: sp.x, y: sp.y, ax: sp2.x - sp.x, ay: sp2.y - sp.y });
    }
  }
  return out;
}

function drawHandles(w, h) {
  if (!selectedCube()) return;
  for (const hd of cubeHandles(w, h)) {
    ctx.beginPath();
    ctx.arc(hd.x, hd.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#ffb224';
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.55)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

// --------------------------------------------------------------- pointer ---
let drag = null;
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  canvas.classList.add('dragging');
  const r = canvas.getBoundingClientRect();
  // resize-handle hit test first (only for the selected cube)
  {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const px = (e.clientX - r.left) * dpr, py = (e.clientY - r.top) * dpr;
    const handle = cubeHandles(canvas.width, canvas.height)
      .find((hd) => (hd.x - px) ** 2 + (hd.y - py) ** 2 <= (10 * dpr) ** 2);
    const cube = selectedCube();
    if (handle && cube) {
      drag = {
        mode: 'resize', handle, moved: true,
        startX: e.clientX, startY: e.clientY,
        startOrigin: [...cube.origin], startSize: [...cube.size],
      };
      return;
    }
  }
  const hit = pickCube(e.clientX - r.left, e.clientY - r.top);
  drag = {
    mode: hit ? 'move' : 'orbit',
    x: e.clientX, y: e.clientY, moved: false,
  };
  if (hit) {
    select(hit);
    drag.vertical = e.altKey;
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
  if (drag.mode === 'orbit') {
    state.yaw += dx * 0.45;
    state.pitch = Math.max(-82, Math.min(82, state.pitch + dy * 0.45));
    drag.x = e.clientX; drag.y = e.clientY;
    draw();
    return;
  }
  if (drag.mode === 'resize') {
    const cube = selectedCube();
    if (!cube) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const hd = drag.handle;
    const dxI = (e.clientX - drag.startX) * dpr, dyI = (e.clientY - drag.startY) * dpr;
    const denom = hd.ax * hd.ax + hd.ay * hd.ay || 1;
    const snap = e.shiftKey ? 0.25 : 0.5;
    const delta = Math.round(((dxI * hd.ax + dyI * hd.ay) / denom) * 4 / snap) * snap;
    const u = hd.sign > 0 ? delta : -delta; // world units along +axis
    const s0 = drag.startSize[hd.axis], o0 = drag.startOrigin[hd.axis];
    if (hd.sign > 0) {
      cube.size[hd.axis] = Math.max(0.25, s0 + u);
    } else {
      let no = o0 + u, ns = s0 - u;
      if (ns < 0.25) { ns = 0.25; no = o0 + s0 - 0.25; }
      cube.origin[hd.axis] = no;
      cube.size[hd.axis] = ns;
    }
    drag.x = e.clientX; drag.y = e.clientY;
    renderProps(false);
    updateStatus();
    validateSoon();
    draw();
    return;
  }
  // move selected cube
  const cube = selectedCube();
  if (!cube) return;
  const { w, h, dpr } = canvasSize();
  const axisVec = (a) => {
    const p0 = project(TARGET, w, h), p1 = project([TARGET[0] + a[0], TARGET[1] + a[1], TARGET[2] + a[2]], w, h);
    return [(p1.x - p0.x) / dpr, (p1.y - p0.y) / dpr];
  };
  if (e.altKey || drag.vertical) {
    const vy = axisVec([0, 1, 0]);
    const denom = vy[0] * vy[0] + vy[1] * vy[1] || 1;
    const a = (dx * vy[0] + dy * vy[1]) / denom;
    cube.origin[1] += a;
  } else {
    const vx = axisVec([1, 0, 0]), vz = axisVec([0, 0, 1]);
    const det = vx[0] * vz[1] - vz[0] * vx[1];
    if (Math.abs(det) > 1e-6) {
      const a = (dx * vz[1] - dy * vz[0]) / det;
      const b = (vx[0] * dy - vx[1] * dx) / det;
      cube.origin[0] += a;
      cube.origin[2] += b;
    }
  }
  drag.x = e.clientX; drag.y = e.clientY;
  renderProps(false); // keep inputs in sync, without stealing focus rebuild
  updateStatus();
  validateSoon();
  draw();
});
canvas.addEventListener('pointerup', (e) => {
  canvas.classList.remove('dragging');
  if (drag && !drag.moved && drag.mode === 'orbit') {
    select(null);
  }
  drag = null;
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  state.zoom = Math.max(0.25, Math.min(5, state.zoom * (e.deltaY < 0 ? 1.09 : 0.92)));
  draw();
}, { passive: false });

// -------------------------------------------------------------- outliner ---
function renderOutliner() {
  const tree = $('#outliner-tree');
  tree.innerHTML = '';
  state.model.bones.forEach((bone, bi) => {
    const wrap = document.createElement('div');
    wrap.className = 'tree-item';
    const row = document.createElement('div');
    row.className = 'tree-row' + (state.selection && state.selection.bone === bi && state.selection.type === 'bone' ? ' selected' : '');
    row.innerHTML = `<span class="icon">⬢</span><span class="label">${escapeHtml(bone.name)}</span>`;
    const eye = document.createElement('button');
    eye.className = 'eye' + (bone.visible === false ? ' off' : '');
    eye.textContent = bone.visible === false ? '◌' : '👁';
    eye.title = 'Toggle bone visibility';
    eye.onclick = (e) => { e.stopPropagation(); bone.visible = bone.visible === false ? true : false; renderOutliner(); draw(); };
    row.appendChild(eye);
    row.onclick = () => select({ type: 'bone', bone: bi });
    wrap.appendChild(row);

    const kids = document.createElement('div');
    kids.className = 'tree-children';
    bone.cubes.forEach((cube, ci) => {
      const crow = document.createElement('div');
      crow.className = 'tree-row' + (state.selection && state.selection.type === 'cube' && state.selection.bone === bi && state.selection.cube === ci ? ' selected' : '');
      crow.innerHTML = `<span class="icon">▣</span><span class="label">${escapeHtml(cube.name)}</span><span class="label cube-size">${cube.size.map((v) => fmt(v)).join('×')}</span>`;
      const ceye = document.createElement('button');
      ceye.className = 'eye' + (cube.visible === false ? ' off' : '');
      ceye.textContent = cube.visible === false ? '◌' : '👁';
      ceye.onclick = (e) => { e.stopPropagation(); cube.visible = cube.visible === false ? true : false; renderOutliner(); draw(); };
      crow.appendChild(ceye);
      crow.onclick = () => select({ type: 'cube', bone: bi, cube: ci });
      kids.appendChild(crow);
    });
    wrap.appendChild(kids);
    tree.appendChild(wrap);
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmt(n) { return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100); }

// ------------------------------------------------------------------ props --
function numInput(value, onChange, step = '0.5') {
  const input = document.createElement('input');
  input.type = 'number'; input.step = step; input.value = value;
  input.addEventListener('input', () => {
    const v = parseFloat(input.value);
    if (Number.isFinite(v)) onChange(v);
  });
  input.addEventListener('change', () => { renderProps(false); });
  return input;
}

function vecRow(label, vec, onChange, axes = ['X', 'Y', 'Z']) {
  const row = document.createElement('div');
  row.className = 'prop-row';
  const lab = document.createElement('label');
  lab.textContent = label;
  const wrap = document.createElement('div');
  wrap.className = vec.length === 3 ? 'vec3' : 'vec2';
  vec.forEach((v, i) => {
    const span = document.createElement('span');
    const ax = document.createElement('span');
    ax.className = i === 0 ? 'axis ax-x' : i === 1 ? 'axis ay' : 'axis az';
    ax.textContent = axes[i];
    const input = numInput(v, (val) => { vec[i] = val; onChange(); });
    span.appendChild(ax); span.appendChild(input);
    wrap.appendChild(span);
  });
  row.appendChild(lab); row.appendChild(wrap);
  return row;
}

function textRow(label, value, onChange) {
  const row = document.createElement('div');
  row.className = 'prop-row';
  const lab = document.createElement('label'); lab.textContent = label;
  const input = document.createElement('input');
  input.type = 'text'; input.value = value;
  input.addEventListener('input', () => onChange(input.value));
  row.appendChild(lab); row.appendChild(input);
  return row;
}

let activeInputs = [];
function renderProps() {
  const props = $('#props');
  props.innerHTML = '';
  activeInputs = [];
  const cube = selectedCube();
  $('#inspector-title').textContent = cube ? 'Cube' : selectedBone() ? 'Bone' : 'Elements';
  $('#btn-duplicate').disabled = !state.selection;
  $('#btn-delete').disabled = !state.selection;

  if (!state.selection) {
    props.innerHTML = '<p class="empty-note">Select a cube or bone in the outliner or viewport.</p>';
    updateStatus();
    return;
  }

  const changed = () => { updateStatus(); validateSoon(); draw(); };

  if (cube) {
    const bone = selectedBone();
    props.appendChild(textRow('Name', cube.name, (v) => { cube.name = v; renderOutliner(); }));
    props.appendChild(vecRow('From', cube.origin, changed));
    props.appendChild(vecRow('Size', cube.size, () => { renderOutliner(); changed(); }));
    const toRow = document.createElement('div');
    toRow.className = 'prop-row';
    toRow.innerHTML = `<label>To</label><div class="vec3">${cube.origin.map((o, i) => `<span><span class="axis ${i === 0 ? 'ax-x' : i === 1 ? 'ay' : 'az'}">${'XYZ'[i]}</span><input type="number" value="${fmt(o + cube.size[i])}" disabled></span>`).join('')}</div>`;
    props.appendChild(toRow);
    props.appendChild(vecRow('Rotation°', cube.rotation, changed));
    const pivLabel = document.createElement('div');
    pivLabel.className = 'checkbox-row';
    pivLabel.innerHTML = `<label class="grow">Custom pivot</label>`;
    const pivCheck = document.createElement('input');
    pivCheck.type = 'checkbox'; pivCheck.checked = !!cube.pivot;
    pivCheck.onchange = () => {
      cube.pivot = pivCheck.checked ? [cube.origin[0] + cube.size[0] / 2, cube.origin[1] + cube.size[1] / 2, cube.origin[2] + cube.size[2] / 2] : null;
      renderProps(); changed();
    };
    pivLabel.appendChild(pivCheck);
    props.appendChild(pivLabel);
    if (cube.pivot) props.appendChild(vecRow('Pivot', cube.pivot, changed));

    const inflateRow = document.createElement('div');
    inflateRow.className = 'prop-row';
    inflateRow.innerHTML = '<label>Inflate</label>';
    inflateRow.appendChild(numInput(cube.inflate || 0, (v) => { cube.inflate = v; changed(); }));
    props.appendChild(inflateRow);

    const mirrorRow = document.createElement('div');
    mirrorRow.className = 'checkbox-row';
    mirrorRow.innerHTML = '<span class="grow">Mirror (east/west flip)</span>';
    const mCheck = document.createElement('input');
    mCheck.type = 'checkbox'; mCheck.checked = !!cube.mirror;
    mCheck.onchange = () => { cube.mirror = mCheck.checked; changed(); };
    mirrorRow.appendChild(mCheck);
    props.appendChild(mirrorRow);

    // UV editor
    const uvTitle = document.createElement('div');
    uvTitle.className = 'section-title'; uvTitle.textContent = 'UV mapping';
    props.appendChild(uvTitle);
    const modeRow = document.createElement('div');
    modeRow.className = 'prop-row';
    modeRow.innerHTML = '<label>Mode</label>';
    const modeSel = document.createElement('select');
    modeSel.innerHTML = `<option value="box" ${cube.uv_mode !== 'per-face' ? 'selected' : ''}>Box UV (unfolded)</option><option value="per-face" ${cube.uv_mode === 'per-face' ? 'selected' : ''}>Per-face UV</option>`;
    modeSel.onchange = () => {
      cube.uv_mode = modeSel.value;
      if (cube.uv_mode === 'per-face' && !cube.faces) {
        cube.faces = {};
        for (const f of FACES) cube.faces[f] = { uv: [0, 0], uv_size: null, rotation: 0, material_instance: null };
      }
      renderProps(); changed();
    };
    modeRow.appendChild(modeSel);
    props.appendChild(modeRow);

    if (cube.uv_mode === 'per-face') {
      const chips = document.createElement('div');
      chips.className = 'face-chips';
      for (const f of FACES) {
        const b = document.createElement('button');
        b.textContent = f[0].toUpperCase() + f.slice(1, 3);
        b.title = f;
        if (state.activeFace === f) b.classList.add('active');
        if (!cube.faces || !cube.faces[f]) b.classList.add('missing');
        b.onclick = () => { state.activeFace = f; renderProps(); };
        chips.appendChild(b);
      }
      props.appendChild(chips);
      const face = state.activeFace;
      if (!cube.faces || !cube.faces[face]) {
        const addBtn = document.createElement('button');
        addBtn.textContent = `Add ${face} face`;
        addBtn.onclick = () => {
          if (!cube.faces) cube.faces = {};
          cube.faces[face] = { uv: [0, 0], uv_size: null };
          renderProps(); changed();
        };
        props.appendChild(addBtn);
      } else {
        const fdata = cube.faces[face];
        props.appendChild(vecRow(`${face} UV`, fdata.uv, changed, ['U', 'V']));
        const defSize = defaultFaceUvSize(cube.size, face);
        const sizeRow = document.createElement('div');
        sizeRow.className = 'prop-row';
        sizeRow.innerHTML = `<label>uv_size (blank = ${defSize.join('×')})</label>`;
        const sizeWrap = document.createElement('div');
        sizeWrap.className = 'vec2';
        [0, 1].forEach((i) => {
          const span = document.createElement('span');
          const ax = document.createElement('span');
          ax.className = 'axis ' + (i === 0 ? 'ax-x' : 'ay');
          ax.textContent = i === 0 ? 'W' : 'H';
          const input = document.createElement('input');
          input.type = 'number'; input.step = '0.5';
          input.placeholder = String(defSize[i]);
          input.value = fdata.uv_size ? fdata.uv_size[i] : '';
          input.addEventListener('input', () => {
            const v = parseFloat(input.value);
            if (!fdata.uv_size) fdata.uv_size = [...defSize];
            fdata.uv_size[i] = Number.isFinite(v) ? v : defSize[i];
            if (input.value === '') fdata.uv_size = null;
            changed();
          });
          span.appendChild(ax); span.appendChild(input);
          sizeWrap.appendChild(span);
        });
        sizeRow.appendChild(sizeWrap);
        props.appendChild(sizeRow);
        const rotRow = document.createElement('div');
        rotRow.className = 'prop-row';
        rotRow.innerHTML = '<label>uv_rotation°</label>';
        const rotSel = document.createElement('select');
        rotSel.innerHTML = [0, 90, 180, 270].map((r) => `<option value="${r}" ${(fdata.rotation || 0) === r ? 'selected' : ''}>${r}°</option>`).join('');
        rotSel.onchange = () => { fdata.rotation = parseInt(rotSel.value, 10); changed(); };
        rotRow.appendChild(rotSel);
        props.appendChild(rotRow);
        props.appendChild(textRow('Material instance', fdata.material_instance || '', (v) => {
          fdata.material_instance = v || null;
          changed();
        }));
      }
    } else {
      props.appendChild(vecRow('Box UV', cube.uv || [0, 0], changed, ['U', 'V']));
    }
    void bone;
  } else {
    const bone = selectedBone();
    props.appendChild(textRow('Name', bone.name, (v) => { bone.name = v; renderOutliner(); }));
    const parentRow = document.createElement('div');
    parentRow.className = 'prop-row';
    parentRow.innerHTML = '<label>Parent</label>';
    const psel = document.createElement('select');
    psel.innerHTML = '<option value="">— none —</option>' + state.model.bones
      .filter((b) => b.name !== bone.name)
      .map((b) => `<option value="${escapeHtml(b.name)}" ${bone.parent === b.name ? 'selected' : ''}>${escapeHtml(b.name)}</option>`).join('');
    psel.onchange = () => { bone.parent = psel.value || null; changed(); };
    parentRow.appendChild(psel);
    props.appendChild(parentRow);
    props.appendChild(vecRow('Pivot', bone.pivot, changed));
    props.appendChild(vecRow('Rotation°', bone.rotation, changed));
    const mirrorRow = document.createElement('div');
    mirrorRow.className = 'checkbox-row';
    mirrorRow.innerHTML = '<span class="grow">Mirror UV (bone)</span>';
    const bCheck = document.createElement('input');
    bCheck.type = 'checkbox'; bCheck.checked = !!bone.mirror;
    bCheck.onchange = () => { bone.mirror = bCheck.checked; changed(); };
    mirrorRow.appendChild(bCheck);
    props.appendChild(mirrorRow);
  }
  updateStatus();
}

function renderModelProps() {
  const wrap = $('#model-props');
  wrap.innerHTML = '';
  const m = state.model;
  wrap.appendChild(textRow('Identifier', m.identifier, (v) => { m.identifier = v; updateStatus(); validateSoon(); }));
  wrap.appendChild(textRow('Block namespace', m.namespace || 'bbb', (v) => { m.namespace = v; validateSoon(); }));
  const fvRow = document.createElement('div');
  fvRow.className = 'prop-row';
  fvRow.innerHTML = '<label>Format</label>';
  const fsel = document.createElement('select');
  fsel.innerHTML = ['1.12.0', '1.14.0', '1.16.0', '1.26.0', '1.26.70'].map((v) => `<option ${m.format_version === v ? 'selected' : ''}>${v}</option>`).join('');
  fsel.onchange = () => { m.format_version = fsel.value; validateSoon(); };
  fvRow.appendChild(fsel);
  wrap.appendChild(fvRow);

  const texRow = document.createElement('div');
  texRow.className = 'prop-row';
  texRow.innerHTML = '<label>Texture size</label>';
  const texWrap = document.createElement('div');
  texWrap.className = 'vec2';
  [['W', 'texture_width'], ['H', 'texture_height']].forEach(([a, key], i) => {
    const span = document.createElement('span');
    span.innerHTML = `<span class="axis ${i === 0 ? 'ax-x' : 'ay'}">${a}</span>`;
    span.appendChild(numInput(m[key], (v) => { m[key] = Math.max(1, Math.round(v)); changed(); }, '1'));
    texWrap.appendChild(span);
  });
  texRow.appendChild(texWrap);
  wrap.appendChild(texRow);
  const changed = () => { updateStatus(); validateSoon(); draw(); };

  wrap.appendChild(vecRow('Vis. bounds off.', m.visible_bounds_offset, changed));
  const vbRow = document.createElement('div');
  vbRow.className = 'prop-row';
  vbRow.innerHTML = '<label>Vis. bounds</label>';
  const vbWrap = document.createElement('div');
  vbWrap.className = 'vec2';
  [['W', 'visible_bounds_width'], ['H', 'visible_bounds_height']].forEach(([a, key], i) => {
    const span = document.createElement('span');
    span.innerHTML = `<span class="axis ${i === 0 ? 'ax-x' : 'ay'}">${a}</span>`;
    span.appendChild(numInput(m[key], (v) => { m[key] = v; changed(); }));
    vbWrap.appendChild(span);
  });
  vbRow.appendChild(vbWrap);
  wrap.appendChild(vbRow);
  updateTextureMeta();
  renderBlockProps();
}

function selectRow(label, options, value, onChange) {
  const row = document.createElement('div');
  row.className = 'prop-row';
  row.innerHTML = '<label></label>';
  row.querySelector('label').textContent = label;
  const sel = document.createElement('select');
  sel.innerHTML = options.map((o) => `<option value="${o}" ${o === value ? 'selected' : ''}>${o}</option>`).join('');
  sel.onchange = () => onChange(sel.value);
  row.appendChild(sel);
  return row;
}

function checkRow(label, value, onChange) {
  const row = document.createElement('div');
  row.className = 'prop-row';
  const lab = document.createElement('label'); lab.textContent = label;
  const input = document.createElement('input'); input.type = 'checkbox'; input.checked = !!value;
  input.addEventListener('change', () => onChange(input.checked));
  row.appendChild(lab); row.appendChild(input);
  return row;
}

function numRow(label, value, onChange) {
  const row = document.createElement('div');
  row.className = 'prop-row';
  const lab = document.createElement('label'); lab.textContent = label;
  row.appendChild(lab);
  row.appendChild(numInput(value, onChange, '1'));
  return row;
}

/// Number row where blank means "unset" (null) — for optional components.
function optNumRow(label, value, onChange) {
  const row = document.createElement('div');
  row.className = 'prop-row';
  const lab = document.createElement('label'); lab.textContent = `${label} (blank = default)`;
  const input = document.createElement('input');
  input.type = 'number'; input.step = '0.1';
  input.value = value == null ? '' : value;
  input.placeholder = 'default';
  input.addEventListener('input', () => {
    if (input.value === '') { onChange(null); return; }
    const v = parseFloat(input.value);
    if (Number.isFinite(v)) onChange(v);
  });
  row.appendChild(lab); row.appendChild(input);
  return row;
}

function renderBlockProps() {
  const wrap = $('#block-props');
  if (!wrap) return;
  wrap.innerHTML = '';
  const m = state.model;
  const p = (m.block_props = m.block_props || {});
  const changed = () => { validateSoon(); };
  wrap.appendChild(selectRow('Inventory category', ['construction', 'nature', 'equipment', 'items', 'none'], p.category || 'construction', (v) => { p.category = v; changed(); }));
  wrap.appendChild(textRow('Inventory group', p.group || '', (v) => { p.group = v; }));
  wrap.appendChild(checkRow('Hidden in commands', p.hidden_in_commands, (v) => { p.hidden_in_commands = v; changed(); }));
  wrap.appendChild(selectRow('Render method', ['opaque', 'alpha_test', 'alpha_test_single_sided', 'blend', 'double_sided', 'blend_to_opaque', 'alpha_test_single_sided_to_opaque'], p.render_method || 'opaque', (v) => { p.render_method = v; changed(); }));
  wrap.appendChild(checkRow('Ambient occlusion', p.ambient_occlusion !== false, (v) => { p.ambient_occlusion = v; changed(); }));
  wrap.appendChild(checkRow('Face dimming', p.face_dimming, (v) => { p.face_dimming = v; changed(); }));
  wrap.appendChild(textRow('Display name', p.display_name || '', (v) => { p.display_name = v; }));
  wrap.appendChild(optNumRow('Destroy time (s)', p.destroy_time, (v) => { p.destroy_time = v; changed(); }));
  wrap.appendChild(optNumRow('Explosion resistance', p.explosion_resistance, (v) => { p.explosion_resistance = v; changed(); }));
  wrap.appendChild(optNumRow('Friction', p.friction, (v) => { p.friction = v; changed(); }));
  wrap.appendChild(optNumRow('Light emission', p.light_emission, (v) => { p.light_emission = v; changed(); }));
  wrap.appendChild(optNumRow('Light dampening', p.light_dampening, (v) => { p.light_dampening = v; changed(); }));
  wrap.appendChild(textRow('Map colour', p.map_color || '', (v) => { p.map_color = v; validateSoon(); }));
  wrap.appendChild(textRow('Sound group', p.sound || 'stone', (v) => { p.sound = v; }));
  wrap.appendChild(checkRow('Flammable', p.flammable, (v) => { p.flammable = v; changed(); }));
  wrap.appendChild(numRow('Flammable catch', p.flammable_catch ?? 50, (v) => { p.flammable_catch = v; validateSoon(); }));
  wrap.appendChild(numRow('Flammable destroy', p.flammable_destroy ?? 0, (v) => { p.flammable_destroy = v; validateSoon(); }));
  const boxChanged = () => { validateSoon(); draw(); };
  const cloneBox = (b) => ({ origin: [...b.origin], size: [...b.size] });
  const normVec = (v) => [0, 1, 2].map((i) => (Number.isFinite(v?.[i]) ? v[i] : 0));
  const autoBox = blockBox(m);
  p.collision_boxes = (Array.isArray(p.collision_boxes) ? p.collision_boxes : []).map((b) => ({
    origin: normVec(b?.origin), size: normVec(b?.size),
  }));
  p.selection_box = p.selection_box
    ? { origin: normVec(p.selection_box.origin), size: normVec(p.selection_box.size) }
    : null;
  const boxActionRow = (build) => {
    const row = document.createElement('div');
    row.className = 'prop-row box-action-row';
    build(row);
    return row;
  };
  const boxButton = (label, onclick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.onclick = onclick;
    return b;
  };
  wrap.appendChild(checkRow('Custom collision boxes', p.collision_boxes.length > 0, (v) => {
    p.collision_boxes = v ? [{ origin: [...autoBox.origin], size: [...autoBox.size] }] : [];
    renderBlockProps(); boxChanged();
  }));
  p.collision_boxes.forEach((box, i) => {
    wrap.appendChild(vecRow(`Collision box ${i + 1} origin`, box.origin, boxChanged));
    wrap.appendChild(vecRow(`Collision box ${i + 1} size`, box.size, boxChanged));
    wrap.appendChild(boxActionRow((row) => {
      row.appendChild(boxButton(`Remove collision box ${i + 1}`, () => {
        p.collision_boxes.splice(i, 1);
        renderBlockProps(); boxChanged();
      }));
    }));
  });
  if (p.collision_boxes.length) {
    wrap.appendChild(boxActionRow((row) => {
      const add = boxButton(`Add collision box (${p.collision_boxes.length}/16)`, () => {
        p.collision_boxes.push(cloneBox(p.collision_boxes[p.collision_boxes.length - 1] || autoBox));
        renderBlockProps(); boxChanged();
      });
      add.disabled = p.collision_boxes.length >= 16;
      row.appendChild(add);
      row.appendChild(boxButton('Use cubes as collision boxes', () => {
        const boxes = [];
        for (const bone of m.bones || []) {
          for (const cube of bone.cubes || []) {
            if (cube.visible === false) continue;
            const b = cubeBounds(m, bone, cube);
            const lo = [-8, 0, -8], hi = [8, 24, 8];
            const origin = b.min.map((v, j) => Math.max(lo[j], Math.min(hi[j], v)));
            const hiClamped = b.max.map((v, j) => Math.max(origin[j], Math.min(hi[j], v)));
            const size = hiClamped.map((v, j) => v - origin[j]);
            if (size.every((v) => v > 0)) boxes.push({ origin, size });
          }
        }
        if (boxes.length) {
          p.collision_boxes = boxes.slice(0, 16);
          renderBlockProps();
        }
        boxChanged();
      }));
    }));
  }
  wrap.appendChild(checkRow('Custom selection box', !!p.selection_box, (v) => {
    p.selection_box = v ? { origin: [...autoBox.origin], size: [...autoBox.size] } : null;
    renderBlockProps(); boxChanged();
  }));
  if (p.selection_box) {
    wrap.appendChild(vecRow('Selection box origin', p.selection_box.origin, boxChanged));
    wrap.appendChild(vecRow('Selection box size', p.selection_box.size, boxChanged));
  }
  const recipe = (p.recipe = p.recipe || { enabled: false, ingredient: 'minecraft:stone', count: 1, shape: 'full', unlock: 'ingredient' });
  wrap.appendChild(checkRow('Rotate when placed', p.placement_rotation, (v) => { p.placement_rotation = v; changed(); }));
  wrap.appendChild(selectRow('Placement yaw offset', ['0', '90', '180', '270'], String(p.placement_rotation_offset || 0), (v) => { p.placement_rotation_offset = Number(v); changed(); }));
  wrap.appendChild(checkRow('Crafting recipe', recipe.enabled, (v) => { recipe.enabled = v; changed(); }));
  wrap.appendChild(textRow('Recipe ingredient', recipe.ingredient || '', (v) => { recipe.ingredient = v; validateSoon(); }));
  wrap.appendChild(numRow('Recipe count', recipe.count ?? 1, (v) => { recipe.count = v; validateSoon(); }));
  wrap.appendChild(selectRow('Recipe shape', ['full', 'slab', 'pillar', 'ring'], recipe.shape || 'full', (v) => { recipe.shape = v; changed(); }));
  wrap.appendChild(selectRow('Recipe unlock', ['ingredient', 'always', 'none'], recipe.unlock || 'ingredient', (v) => { recipe.unlock = v; changed(); }));
}

// -------------------------------------------------------------- validation -
let validateTimer = null;
function validateSoon() {
  clearTimeout(validateTimer);
  validateTimer = setTimeout(runValidation, 140);
}
function runValidation() {
  let issues;
  try { issues = validateModel(state.model); } catch (e) { issues = [{ level: 'error', code: 'ERR', message: String(e), path: '$' }]; }
  const ul = $('#issues');
  ul.innerHTML = '';
  const el = $('#status-issues');
  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level === 'warning');
  if (!issues.length) {
    ul.innerHTML = '<li class="clean">✓ Model is valid for Bedrock blocks.</li>';
    el.textContent = '✓ valid';
    el.className = 'clean';
  } else {
    for (const i of issues) {
      const li = document.createElement('li');
      li.className = i.level;
      li.innerHTML = `<span class="code">${i.code}</span> ${escapeHtml(i.message)}`;
      li.title = i.path;
      ul.appendChild(li);
    }
    el.textContent = errors.length ? `✗ ${errors.length} error(s)` : `⚠ ${warnings.length} warning(s)`;
    el.className = errors.length ? 'has-error' : 'has-warn';
  }
}

function updateStatus() {
  const s = modelSummary(state.model);
  const b = s.bounds;
  $('#status-model').textContent =
    `${s.identifier} · ${s.bones} bone(s) · ${s.cubes} cube(s) · ${s.faces} faces` +
    (b ? ` · bounds [${b.min.map(fmt).join(', ')}]..[${b.max.map(fmt).join(', ')}]` : '');
  const cube = selectedCube();
  const bone = selectedBone();
  $('#status-sel').textContent = cube
    ? `Selected cube “${cube.name}” in bone “${bone ? bone.name : '?'}”`
    : bone ? `Selected bone “${bone.name}”` : 'Nothing selected';
}

// ----------------------------------------------------------------- texture -
// state.textureImg may be an <img> (naturalWidth) or a canvas produced by
// refreshTextureImage (width/height only) — always fall back, or labels
// and exports read "undefinedxundefined" after a texture plugin ran.
function displayImageSize(el) {
  return [el.naturalWidth || el.width || 0, el.naturalHeight || el.height || 0];
}

function extractRgba(img) {
  const c = document.createElement('canvas');
  [c.width, c.height] = displayImageSize(img);
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  try {
    const d = g.getImageData(0, 0, c.width, c.height);
    return { width: c.width, height: c.height, data: new Uint8Array(d.data) };
  } catch { return null; }
}

function setTexture(img, sourceLabel) {
  state.textureImg = img;
  state.textureRgba = extractRgba(img);
  textureEpoch++;
  const preview = $('#texture-img');
  preview.src = img.src;
  preview.hidden = false;
  $('#texture-none').hidden = true;
  updateTextureMeta(sourceLabel);
  if (state.textureRgba) preview.style.cursor = 'crosshair';
  draw();
}

// Drop the bound texture entirely (image, painted pixels, preview). Used
// when starting a NEW model: the previous model's texture must not carry
// over and silently rebind to the new preset's UVs (BBB_RECHECK item 2).
function clearTextureState() {
  state.textureImg = null;
  state.textureRgba = null;
  textureEpoch++;
  paintingCanvas = null;
  const preview = $('#texture-img');
  if (preview) {
    preview.hidden = true;
    preview.style.cursor = '';
  }
  const none = $('#texture-none');
  if (none) none.hidden = false;
  updateTextureMeta();
}

function updateTextureMeta(sourceLabel) {
  const m = state.model;
  const [imgW, imgH] = state.textureImg ? displayImageSize(state.textureImg) : [0, 0];
  const tex = state.textureImg
    ? `${imgW}×${imgH}px image${sourceLabel ? ` (${sourceLabel})` : ''}`
    : 'no image bound';
  $('#texture-meta').textContent = `Model UV space: ${m.texture_width}×${m.texture_height} texels · image: ${tex}`;
}

async function loadTextureFromUrl(url, label, setDims = true) {
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    // Image onerror fires with an Event (no .message) — wrap it so callers
    // never toast "Could not load texture: undefined" for non-images.
    img.onerror = () => reject(new Error('image could not be decoded (not a readable image?)'));
    img.src = url;
  });
  if (setDims) {
    state.model.texture_width = img.naturalWidth;
    state.model.texture_height = img.naturalHeight;
    renderModelProps();
  }
  setTexture(img, label);
}

// Best-effort bundled texture so the showcase crate looks right (used at
// startup and when Crate is picked from New after a preset switch cleared
// the previous texture).
function bindBundledTexture() {
  loadTextureFromUrl('examples/textures/crate.png', 'bundled crate', false)
    .catch(() => loadTextureFromUrl('examples/textures/stone.png', 'bundled stone', false).catch(() => {}));
}

async function loadTextureFile(file) {
  const url = URL.createObjectURL(file);
  try { await loadTextureFromUrl(url, file.name); }
  catch (e) { toast(`Could not load texture: ${(e && e.message) || 'unknown error'}`, true); }
}


// ---------------------------------------------------------------- painting --
// Paint directly on the texture preview: each click paints one texel block
// (image px / UV space) into state.textureRgba, which add-on export and the
// PNG render already use. Tools: pencil, eyedropper (Alt-click also picks),
// fill (flood). The painted canvas behind the preview is regenerated from
// textureRgba so the <img> preview and the 3D view stay in sync.
let paintTool = 'pencil';
let paintColor = '#ff0000';
let paintingCanvas = null;

function hexToRgba(hex) {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex || '');
  if (!m) return [255, 0, 0, 255];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}
function rgbaToHex(r, g, b) {
  const h = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

function setPaintColor(hex) {
  paintColor = hex;
  const input = $('#paint-color');
  if (input && input.value !== hex) input.value = hex;
}

function setPaintTool(tool) {
  paintTool = tool;
  document.querySelectorAll('.paint-tool').forEach((b) => {
    const on = b.dataset.tool === tool;
    b.classList.toggle('active', on);
  });
  const preview = $('#texture-img');
  if (preview) preview.style.cursor = state.textureRgba ? (tool === 'fill' ? 'cell' : 'crosshair') : '';
}

function refreshTextureImage() {
  // Regenerate the viewport image from textureRgba (which was edited).
  if (!state.textureRgba) return;
  textureEpoch++;
  const c = document.createElement('canvas');
  c.width = state.textureRgba.width;
  c.height = state.textureRgba.height;
  const g = c.getContext('2d');
  const imgData = new ImageData(new Uint8ClampedArray(state.textureRgba.data), c.width, c.height);
  g.putImageData(imgData, 0, 0);
  paintingCanvas = c;
  state.textureImg = c;
  // same-origin canvas: src is a fresh data URL; tainted canvas would throw, catch it
  try {
    const preview = $('#texture-img');
    preview.src = c.toDataURL('image/png');
    preview.hidden = false;
  } catch { /* cross-origin taint: keep previous preview src */ }
  draw();
}

function texelAtEvent(e) {
  const img = $('#texture-img');
  if (!img || !state.textureRgba) return null;
  const r = img.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const u = (e.clientX - r.left) / r.width;
  const v = (e.clientY - r.top) / r.height;
  if (u < 0 || u >= 1 || v < 0 || v >= 1) return null;
  const tw = state.model.texture_width || state.textureRgba.width;
  const th = state.model.texture_height || state.textureRgba.height;
  return {
    tx: Math.floor(u * tw), ty: Math.floor(v * th), tw, th,
    iw: state.textureRgba.width, ih: state.textureRgba.height,
  };
}

function paintTexel(tx, ty) {
  const rgba = state.textureRgba;
  if (!rgba) return;
  const tw = state.model.texture_width || rgba.width;
  const th = state.model.texture_height || rgba.height;
  const x0 = Math.floor((tx / tw) * rgba.width), x1 = Math.max(x0 + 1, Math.floor(((tx + 1) / tw) * rgba.width));
  const y0 = Math.floor((ty / th) * rgba.height), y1 = Math.max(y0 + 1, Math.floor(((ty + 1) / th) * rgba.height));
  const [r, g, b, a] = hexToRgba(paintColor);
  for (let y = y0; y < y1 && y < rgba.height; y++) {
    for (let x = x0; x < x1 && x < rgba.width; x++) {
      const i = (y * rgba.width + x) * 4;
      rgba.data[i] = r; rgba.data[i + 1] = g; rgba.data[i + 2] = b; rgba.data[i + 3] = a;
    }
  }
}

function floodFill(tx, ty) {
  const rgba = state.textureRgba;
  if (!rgba) return;
  const tw = state.model.texture_width || rgba.width;
  const th = state.model.texture_height || rgba.height;
  // operate in image space: seed pixel of the texel block
  const sx = Math.min(rgba.width - 1, Math.floor((tx / tw) * rgba.width));
  const sy = Math.min(rgba.height - 1, Math.floor((ty / th) * rgba.height));
  const si = (sy * rgba.width + sx) * 4;
  const sr = rgba.data[si], sg = rgba.data[si + 1], sb = rgba.data[si + 2], sa = rgba.data[si + 3];
  const [r, g, b, a] = hexToRgba(paintColor);
  if (sr === r && sg === g && sb === b && sa === a) return;
  const stack = [[sx, sy]];
  const seen = new Uint8Array(rgba.width * rgba.height);
  while (stack.length) {
    const [x, y] = stack.pop();
    if (x < 0 || y < 0 || x >= rgba.width || y >= rgba.height) continue;
    const idx = y * rgba.width + x;
    if (seen[idx]) continue;
    seen[idx] = 1;
    const i = idx * 4;
    if (rgba.data[i] !== sr || rgba.data[i + 1] !== sg || rgba.data[i + 2] !== sb || rgba.data[i + 3] !== sa) continue;
    rgba.data[i] = r; rgba.data[i + 1] = g; rgba.data[i + 2] = b; rgba.data[i + 3] = a;
    stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }
}

function pickColorAt(tx, ty) {
  const rgba = state.textureRgba;
  if (!rgba) return;
  const tw = state.model.texture_width || rgba.width;
  const th = state.model.texture_height || rgba.height;
  const x = Math.min(rgba.width - 1, Math.floor((tx / tw) * rgba.width));
  const y = Math.min(rgba.height - 1, Math.floor((ty / th) * rgba.height));
  const i = (y * rgba.width + x) * 4;
  setPaintColor(rgbaToHex(rgba.data[i], rgba.data[i + 1], rgba.data[i + 2]));
}

function bindPainting() {
  const img = $('#texture-img');
  if (!img) return;
  let active = false;
  img.addEventListener('pointerdown', (e) => {
    const t = texelAtEvent(e);
    if (!t) return;
    e.preventDefault();
    img.setPointerCapture && e.pointerId !== undefined && img.setPointerCapture(e.pointerId);
    if (e.altKey || paintTool === 'eyedropper') {
      pickColorAt(t.tx, t.ty);
      return;
    }
    active = true;
    if (paintTool === 'fill') {
      floodFill(t.tx, t.ty);
    } else {
      paintTexel(t.tx, t.ty);
    }
    refreshTextureImage();
  });
  img.addEventListener('pointermove', (e) => {
    if (!active || paintTool === 'fill') return;
    const t = texelAtEvent(e);
    if (!t) return;
    paintTexel(t.tx, t.ty);
    refreshTextureImage();
  });
  const stop = () => { active = false; };
  img.addEventListener('pointerup', stop);
  img.addEventListener('pointercancel', stop);
  document.querySelectorAll('.paint-tool').forEach((b) => {
    b.onclick = () => setPaintTool(b.dataset.tool);
  });
  const colorInput = $('#paint-color');
  if (colorInput) colorInput.addEventListener('input', () => setPaintColor(colorInput.value));
  setPaintTool(paintTool);
}

// ------------------------------------------------------------------ toolbar --
function bindToggle(id, initial, onChange) {
  const btn = $(id);
  let val = initial;
  btn.classList.toggle('active', val);
  btn.onclick = () => { val = !val; btn.classList.toggle('active', val); onChange(val); draw(); };
  return () => val;
}
bindToggle('#tool-grid', true, (v) => { state.showGrid = v; });
bindToggle('#tool-wire', false, (v) => { state.wireframe = v; });
bindToggle('#tool-texture', true, (v) => { state.useTexture = v; });
$('#tool-orbit').onclick = () => toast('Orbit: drag empty viewport space. Drag a cube to move it (Alt = vertical).');
$('#tool-move').onclick = () => toast('Move: drag any cube face. Hold Alt while dragging for vertical movement.');
$('#tool-reset-view').onclick = () => { state.yaw = 45; state.pitch = 35.264; state.zoom = 1; draw(); };

// -------------------------------------------------------------- add/remove --
function addCube() {
  const bi = state.selection && state.selection.type ? state.selection.bone : 0;
  const bone = state.model.bones[bi] || state.model.bones[0];
  if (!bone) { toast('Add a bone first.', true); return; }
  const cube = makeCube({ origin: [4, 4, 4], size: [8, 8, 8], uv_mode: bone.cubes[0] ? bone.cubes[0].uv_mode : 'box' });
  if (cube.uv_mode === 'per-face') {
    cube.faces = {};
    for (const f of FACES) cube.faces[f] = { uv: [0, 0], uv_size: null, rotation: 0, material_instance: null };
  }
  bone.cubes.push(cube);
  select({ type: 'cube', bone: state.model.bones.indexOf(bone), cube: bone.cubes.length - 1 });
  validateSoon();
}
function addBone() {
  let name = 'bone';
  let n = 1;
  const names = new Set(state.model.bones.map((b) => b.name));
  while (names.has(`${name}${n}`)) n += 1;
  const bone = makeBone({ name: `${name}${n}`, cubes: [makeCube({ origin: [6, 6, 6], size: [4, 4, 4] })] });
  state.model.bones.push(bone);
  select({ type: 'bone', bone: state.model.bones.length - 1 });
  validateSoon();
}
function deleteSelection() {
  if (!state.selection) return;
  if (state.selection.type === 'cube') {
    const bone = state.model.bones[state.selection.bone];
    if (bone) bone.cubes.splice(state.selection.cube, 1);
  } else {
    state.model.bones.splice(state.selection.bone, 1);
  }
  select(null);
  validateSoon();
}
function duplicateSelection() {
  if (!state.selection) return;
  if (state.selection.type === 'cube') {
    const bone = state.model.bones[state.selection.bone];
    const src = bone.cubes[state.selection.cube];
    const copy = JSON.parse(JSON.stringify(src));
    copy.name = `${src.name}_copy`;
    copy.origin = copy.origin.map((v) => v + 1);
    if (copy.pivot) copy.pivot = copy.pivot.map((v) => v + 1);
    bone.cubes.splice(state.selection.cube + 1, 0, copy);
    select({ type: 'cube', bone: state.selection.bone, cube: state.selection.cube + 1 });
  } else {
    const src = state.model.bones[state.selection.bone];
    const copy = JSON.parse(JSON.stringify(src));
    let n = 2;
    const names = new Set(state.model.bones.map((b) => b.name));
    while (names.has(`${src.name}_${n}`)) n += 1;
    copy.name = `${src.name}_${n}`;
    for (const c of copy.cubes) c.origin = c.origin.map((v) => v + 1);
    state.model.bones.splice(state.selection.bone + 1, 0, copy);
    select({ type: 'bone', bone: state.selection.bone + 1 });
  }
  validateSoon();
}

$('#btn-add-cube').onclick = addCube;
$('#btn-add-bone').onclick = addBone;
$('#btn-delete').onclick = deleteSelection;
$('#btn-duplicate').onclick = duplicateSelection;

// ------------------------------------------------------------------- menus --
function closeMenus() {
  document.querySelectorAll('.dropdown').forEach((d) => { d.hidden = true; });
}
function toggleMenu(id) {
  const el = $(id);
  const was = el.hidden;
  closeMenus();
  el.hidden = !was;
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('.menu-group')) closeMenus();
});

function buildNewMenu() {
  const menu = $('#menu-new');
  menu.innerHTML = '';
  const labels = {
    full: 'Full block (16³)', slab: 'Slab', pillar: 'Pillar', stairs: 'Stairs', crate: 'Crate (showcase)', cross: 'Cross plates (plant)',
  };
  for (const name of presetNames()) {
    const b = document.createElement('button');
    b.textContent = labels[name] || name;
    b.onclick = () => {
      try { localStorage.removeItem(AUTOSAVE_KEY); } catch {}
      state.model = PRESETS[name]();
      clearTextureState();
      // The crate preset ships with a bundled texture (bound at startup);
      // restore it so New > Crate looks like first load again.
      if (name === 'crate') bindBundledTexture();
      state.selection = null;
      closeMenus();
      renderOutliner(); renderModelProps(); renderProps(); updateStatus(); validateSoon(); draw();
      toast(`New model: ${state.model.identifier}`);
    };
    menu.appendChild(b);
  }
}
$('#btn-new').onclick = (e) => { e.stopPropagation(); toggleMenu('#menu-new'); };
$('#btn-export').onclick = (e) => { e.stopPropagation(); toggleMenu('#menu-export'); };

// ------------------------------------------------------------------ plugins --
// BBB-native plugins live in plugins/<id>/<id>.js (manifest:
// plugins/manifest.json, served at /plugins/manifest.json by both
// servers). The menu is built from the manifest; each plugin module is
// imported lazily on first use and cached. Clicking a menu item IS the
// local user's consent to run that action with its default params;
// programmatic use via window.BBBPlugins.run additionally requires an
// explicit {consent:true} — see the AI consent rule in plugins/README.md.
const pluginModuleCache = new Map();
let pluginManifestCache = null;

async function fetchPluginManifest() {
  if (pluginManifestCache) return pluginManifestCache;
  const res = await fetch('plugins/manifest.json');
  if (!res.ok) throw new Error(`server ${res.status} on plugins/manifest.json`);
  pluginManifestCache = await res.json();
  return pluginManifestCache;
}

async function loadPluginModule(id) {
  if (!pluginModuleCache.has(id)) {
    const mod = await import(`../plugins/${id}/${id}.js`);
    pluginModuleCache.set(id, mod.default);
  }
  return pluginModuleCache.get(id);
}

function applyPluginResult(result) {
  if (result.model) state.model = result.model;
  if (result.texture) {
    const t = result.texture;
    state.textureRgba = { width: t.width, height: t.height, data: Uint8Array.from(t.data) };
    refreshTextureImage();
  }
  state.selection = null;
  renderOutliner(); renderModelProps(); renderProps(); updateStatus(); validateSoon(); draw();
}

// Known-choice params get a <select> instead of free text.
const PARAM_CHOICES = {
  render_method: RENDER_METHODS,
  preset: ['full', 'slab', 'pillar', 'stairs', 'crate', 'cross'],
  shape: ['cylinder', 'disc', 'sphere', 'pyramid', 'stairs'],
  plane: ['x', 'y', 'z'],
  mode: ['copy', 'replace'],
  channels: ['rgb', 'rgba', 'r', 'g', 'b', 'a'],
};

// Small parameter form built from the action's declared params (one
// field per param, prefilled with its default). Blank fields are
// omitted from the collected params so plugin defaults apply. Resolves
// to the params object, or null when cancelled.
// `prefill` overrides the displayed defaults field-by-field (used for
// wizard applySettings, which must show the *current model's* values —
// showing plugin defaults instead would silently overwrite choices the
// user never touched, e.g. a cross block's alpha_test -> opaque).
function openPluginParamDialog(plugin, action, prefill = {}) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'plugin-dialog-backdrop';
    const box = document.createElement('div');
    box.className = 'plugin-dialog';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    const title = document.createElement('h3');
    title.textContent = `${plugin.title}: ${action.title}`;
    box.appendChild(title);
    if (action.description) {
      const desc = document.createElement('p');
      desc.className = 'plugin-dialog-desc';
      desc.textContent = action.description;
      box.appendChild(desc);
    }
    const fields = new Map(); // name -> {input, kind}
    for (const [name, def] of Object.entries(action.params || {})) {
      const fieldDef = prefill[name] !== undefined ? prefill[name] : def;
      const label = document.createElement('label');
      label.className = 'plugin-field';
      const caption = document.createElement('span');
      let hint = '';
      let input = null;
      let kind = 'text';
      if (Array.isArray(PARAM_CHOICES[name]) && typeof fieldDef === 'string') {
        input = document.createElement('select');
        for (const opt of PARAM_CHOICES[name]) {
          const o = document.createElement('option');
          o.value = opt; o.textContent = opt;
          input.appendChild(o);
        }
        input.value = fieldDef;
        kind = 'choice';
      } else if (typeof fieldDef === 'boolean') {
        label.classList.add('plugin-field-check');
        input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = fieldDef;
        kind = 'check';
      } else if (typeof fieldDef === 'number') {
        input = document.createElement('input');
        input.type = 'number'; input.step = 'any'; input.value = String(fieldDef);
        kind = 'number';
      } else if (Array.isArray(fieldDef)) {
        input = document.createElement('input');
        input.type = 'text'; input.value = fieldDef.join(', ');
        hint = 'numbers, comma-separated';
        kind = 'vec';
      } else if (fieldDef && typeof fieldDef === 'object') {
        input = document.createElement('input');
        input.type = 'text'; input.value = JSON.stringify(fieldDef);
        hint = 'JSON object';
        kind = 'json';
      } else {
        input = document.createElement('input');
        input.type = 'text';
        input.value = fieldDef == null ? '' : String(fieldDef);
        hint = fieldDef === null ? 'blank = omit' : (fieldDef === undefined ? 'blank = keep current' : '');
        kind = 'any';
      }
      caption.textContent = hint ? `${name} — ${hint}` : name;
      label.appendChild(caption);
      label.appendChild(input);
      box.appendChild(label);
      fields.set(name, { input, kind });
    }
    const actions = document.createElement('div');
    actions.className = 'plugin-dialog-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.textContent = 'Cancel';
    const runBtn = document.createElement('button');
    runBtn.textContent = 'Run plugin';
    runBtn.classList.add('primary');
    actions.appendChild(cancelBtn);
    actions.appendChild(runBtn);
    box.appendChild(actions);
    backdrop.appendChild(box);

    const close = (value) => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey);
      resolve(value);
    };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', onKey);
    cancelBtn.onclick = () => close(null);
    backdrop.onmousedown = (e) => { if (e.target === backdrop) close(null); };
    runBtn.onclick = () => {
      const params = {};
      for (const [name, { input, kind }] of fields) {
        if (kind === 'check') { params[name] = input.checked; continue; }
        if (kind === 'choice') { params[name] = input.value; continue; }
        const raw = String(input.value).trim();
        if (raw === '') continue; // blank = omit (plugin default applies)
        if (kind === 'number') {
          const n = parseFloat(raw);
          if (!Number.isFinite(n)) { toast(`Plugin parameter "${name}" must be a number`, true); return; }
          params[name] = n;
        } else if (kind === 'vec') {
          const nums = raw.split(/[\s,]+/).filter(Boolean).map(Number);
          if (!nums.length || nums.some((n) => !Number.isFinite(n))) { toast(`Plugin parameter "${name}" must be comma-separated numbers`, true); return; }
          params[name] = nums;
        } else if (kind === 'json') {
          try { params[name] = JSON.parse(raw); }
          catch { toast(`Plugin parameter "${name}" must be valid JSON`, true); return; }
        } else if (action.params[name] === null && raw !== '' && Number.isFinite(Number(raw))) {
          params[name] = Number(raw);
        } else {
          params[name] = raw;
        }
      }
      close(params);
    };
    document.body.appendChild(backdrop);
    const first = box.querySelector('input, select');
    if (first) first.focus();
  });
}

function pluginInputFor(action) {
  if (action.kind === 'create') return {};
  if (action.kind === 'model') return state.model;
  if (action.kind === 'texture') {
    if (!state.textureRgba) throw new Error('no texture bound — upload or bind a texture first');
    return { texture: { width: state.textureRgba.width, height: state.textureRgba.height, data: Uint8Array.from(state.textureRgba.data) } };
  }
  if (action.kind === 'model+texture') {
    if (!state.textureRgba) throw new Error('no texture bound — upload or bind a texture first');
    return { model: state.model, texture: { width: state.textureRgba.width, height: state.textureRgba.height, data: Uint8Array.from(state.textureRgba.data) } };
  }
  throw new Error(`unknown action kind ${action.kind}`);
}

// Prefill for wizard "Apply wizard settings": the current model's own
// values, so pressing Run without changes is a no-op instead of
// overwriting e.g. a cross block's alpha_test with the plugin default
// opaque (plugins-check item 1).
function wizardSettingsPrefill(model) {
  const p = {};
  const bp = model.block_props || {};
  for (const k of ['display_name', 'category', 'group', 'hidden_in_commands', 'render_method',
    'destroy_time', 'explosion_resistance', 'light_emission', 'light_dampening', 'friction',
    'map_color', 'flammable', 'flammable_catch', 'flammable_destroy', 'sound',
    'placement_rotation', 'placement_rotation_offset']) {
    if (bp[k] !== undefined) p[k] = bp[k];
  }
  if (bp.recipe) {
    if (bp.recipe.enabled !== undefined) p.recipe_enabled = bp.recipe.enabled;
    if (bp.recipe.ingredient !== undefined) p.recipe_ingredient = bp.recipe.ingredient;
    if (bp.recipe.count !== undefined) p.recipe_count = bp.recipe.count;
  }
  p.name = (model.identifier || '').replace(/^geometry\./, '');
  if (model.namespace) p.namespace = model.namespace;
  return p;
}

// Texture Stitcher in the editor: pick several image files, stitch
// them, and bind the resulting atlas as the current texture.
async function pickStitcherFiles() {
  const input = $('#file-stitch');
  if (!input) throw new Error('stitch file input missing from the page');
  input.value = '';
  return new Promise((resolve) => {
    input.onchange = () => resolve([...(input.files || [])]);
    input.oncancel = () => resolve([]);
    input.click();
  });
}

async function loadImageRgba(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error(`"${file.name}" could not be decoded as an image`));
      img.src = url;
    });
    const rgba = extractRgba(img);
    if (!rgba) throw new Error(`"${file.name}" could not be read as pixels`);
    return { name: file.name, ...rgba };
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

async function executePluginAction(pluginId, actionMeta) {
  closeMenus();
  try {
    const plugin = await loadPluginModule(pluginId);
    const action = plugin.actions.find((a) => a.id === actionMeta.id);
    if (!action) throw new Error(`plugin ${pluginId} has no action ${actionMeta.id}`);
    if (action.kind === 'multi-texture') {
      const files = await pickStitcherFiles();
      if (!files.length) return null;
      const textures = [];
      for (const f of files) textures.push(await loadImageRgba(f));
      const result = action.run({ textures }, {});
      applyPluginResult(result);
      toast(`${result.summary} — bound as the current texture (placements: ${Object.keys(result.placements || {}).join(', ')}). UVs and texture size were NOT remapped: existing faces will sample different areas of the atlas until you remap their UV rects to the placements.`);
      return result;
    }
    const prefill = (pluginId === 'minecraft_block_wizard' && action.id === 'applySettings')
      ? wizardSettingsPrefill(state.model)
      : {};
    const params = await openPluginParamDialog(plugin, action, prefill);
    if (params === null) return null; // cancelled
    const result = action.run(pluginInputFor(action), params);
    applyPluginResult(result);
    toast(result.summary || `Plugin ${pluginId}/${actionMeta.id} ran`);
    return result;
  } catch (e) {
    toast(`Plugin failed: ${(e && e.message) || e}`, true);
    throw e;
  }
}

async function buildPluginsMenu() {
  const menu = $('#menu-plugins');
  if (!menu) return;
  menu.innerHTML = '';
  let man;
  try { man = await fetchPluginManifest(); }
  catch {
    const b = document.createElement('button');
    b.textContent = 'Plugins unavailable — serve with `bbb serve` or the preview shim';
    b.disabled = true;
    menu.appendChild(b);
    return;
  }
  for (const plugin of man.plugins) {
    const label = document.createElement('div');
    label.className = 'menu-label';
    label.textContent = plugin.title;
    menu.appendChild(label);
    for (const action of plugin.actions) {
      const b = document.createElement('button');
      b.textContent = action.title;
      b.title = action.description || '';
      b.onclick = () => { executePluginAction(plugin.id, action).catch(() => {}); };
      menu.appendChild(b);
    }
  }
}

// Public host API (browser console / in-page agents). AI CONSENT RULE:
// an AI must never run a plugin unless the local user/requester asked
// for it or gave consent — hence the explicit {consent:true} argument,
// mirroring `node plugins/run.mjs run ... --consent`. Listing is free.
window.BBBPlugins = {
  list: () => fetchPluginManifest(),
  async run(pluginId, actionId, input, params = {}, opts = {}) {
    if (!opts.consent) {
      throw new Error(`BBBPlugins.run("${pluginId}", "${actionId}") refused: pass {consent:true} only after the local user/requester asked for the plugin or consented (AI consent rule, plugins/README.md)`);
    }
    const plugin = await loadPluginModule(pluginId);
    const action = plugin.actions.find((a) => a.id === actionId);
    if (!action) throw new Error(`plugin ${pluginId} has no action ${actionId}`);
    return action.run(input, params);
  },
};

const btnPlugins = $('#btn-plugins');
if (btnPlugins) btnPlugins.onclick = (e) => {
  e.stopPropagation();
  const menu = $('#menu-plugins');
  if (menu && !menu.children.length) buildPluginsMenu();
  toggleMenu('#menu-plugins');
};

function shortName() {
  return (state.model.identifier || 'geometry.custom_block').replace(/^geometry\./, '');
}

async function doExport(kind) {
  closeMenus();
  const model = state.model;
  const issues = validateModel(model);
  const errors = issues.filter((i) => i.level === 'error');
  if (errors.length) {
    toast(`Model has ${errors.length} error(s) — fix them before exporting.`, true);
    runValidation();
    return;
  }
  try {
    if (kind === 'geometry') {
      download(`${shortName()}.geo.json`, JSON.stringify(exportGeometry(model), null, 2) + '\n');
      toast('Exported geometry JSON');
    } else if (kind === 'blocks') {
      download(`${shortName()}.blocks.json`, JSON.stringify(exportSnippets(model).blocks_json_entry, null, 2) + '\n');
      toast('Exported blocks.json entry — merge into your RP blocks.json');
    } else if (kind === 'blockdef') {
      download(`${shortName()}.block.json`, JSON.stringify(exportSnippets(model).block_definition, null, 2) + '\n');
      toast('Exported modern block definition (1.21.50+)');
    } else if (kind === 'voxel') {
      download(`${shortName()}.voxel.json`, JSON.stringify(exportSnippets(model).voxel_shape, null, 2) + '\n');
      toast('Exported collision/selection boxes (voxel shape)');
    } else if (kind === 'lang') {
      download('en_US.lang', exportSnippets(model).lang_entry + '\n', 'text/plain');
      toast('Exported .lang entry');
    } else if (kind === 'addon') {
      let pngBytes = null;
      if (state.textureImg) {
        const c = document.createElement('canvas');
        [c.width, c.height] = displayImageSize(state.textureImg);
        c.getContext('2d').drawImage(state.textureImg, 0, 0);
        const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
        if (blob) pngBytes = new Uint8Array(await blob.arrayBuffer());
      }
      const bytes = buildAddon(model, { texturePng: pngBytes || undefined, packVersion: state.packVersion || 1 });
      state.packVersion = (state.packVersion || 1) + 1;
      download(`${shortName()}.mcaddon`, new Blob([bytes], { type: 'application/octet-stream' }));
      toast(`Exported ${shortName()}.mcaddon — double-click to import both packs`);
    } else if (kind === 'project') {
      const opts = { packVersion: state.packVersion || 1, textureDataUrl: currentTextureDataUrl() };
      download(`${shortName()}.bbb.json`, JSON.stringify(makeProject(model, opts), null, 2) + '\n');
      toast('Exported project file (model + texture + block properties)');
    } else if (kind === 'recipe') {
      const recipe = exportSnippets(model).recipe;
      if (!recipe) { toast('Enable the recipe in the Block panel first.', true); return; }
      download(`${shortName()}.recipe.json`, JSON.stringify(recipe, null, 2) + '\n');
      toast('Exported shaped crafting recipe');
    } else if (kind === 'copy') {
      await navigator.clipboard.writeText(JSON.stringify(exportGeometry(model), null, 2));
      toast('Geometry JSON copied to clipboard');
    } else if (kind === 'png') {
      await exportPng();
    }
  } catch (e) {
    toast(`Export failed: ${e.message}`, true);
  }
}

function bytesToB64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function exportPng() {
  const payload = { model: state.model, size: 512, yaw: state.yaw, pitch: state.pitch };
  if (state.textureRgba && state.useTexture) {
    payload.texture = { width: state.textureRgba.width, height: state.textureRgba.height, data_b64: bytesToB64(state.textureRgba.data) };
  }
  try {
    const res = await api('/api/render', payload);
    const bytes = Uint8Array.from(atob(res.png_b64), (c) => c.charCodeAt(0));
    download(`${shortName()}_preview.png`, new Blob([bytes], { type: 'image/png' }));
    toast('Rendered preview PNG via server');
  } catch {
    const img = renderPixels(state.model, state.textureRgba, { size: 512, yaw: state.yaw, pitch: state.pitch, background: [32, 36, 46, 255] });
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    download(`${shortName()}_preview.png`, blob);
    toast('Rendered preview PNG locally (server render unavailable)');
  }
}

document.querySelectorAll('#menu-export button').forEach((b) => {
  b.onclick = () => doExport(b.dataset.export);
});
$('#btn-undo').onclick = () => undo();
$('#btn-redo').onclick = () => redo();
$('#btn-validate').onclick = async () => {
  runValidation();
  try {
    const res = await api('/api/validate', { model: state.model });
    const bad = res.issues.filter((i) => i.level === 'error').length;
    toast(bad ? `Server validation: ${bad} error(s)` : 'Server validation: no errors', !!bad);
  } catch { toast('Client validation shown below (server unreachable)'); }
};

// ------------------------------------------------------------------ import --
$('#btn-import').onclick = () => $('#file-import').click();
$('#btn-project').onclick = () => $('#file-project').click();
$('#file-project').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (f) {
    try { await openProjectObject(JSON.parse(await f.text())); }
    catch (err) { toast(`Open failed: ${err.message}`, true); }
  }
  e.target.value = '';
});
$('#file-import').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (f) await importFile(f);
  e.target.value = '';
});
async function openProjectObject(json) {
  const p = importProject(json);
  state.model = p.model;
  state.packVersion = p.packVersion || 1;
  state.selection = null;
  if (p.textureDataUrl) {
    try { await loadTextureFromUrl(p.textureDataUrl, 'project texture'); }
    catch { toast('Project opened, but its stored texture failed to load', true); }
  } else {
    state.textureImg = null; state.textureRgba = null; textureEpoch++;
    const pv = $('#texture-img'); if (pv) pv.hidden = true;
    const tn = $('#texture-none'); if (tn) tn.hidden = false;
  }
  renderOutliner(); renderModelProps(); renderProps(); updateStatus(); validateSoon(); draw();
  toast(`Opened project ${state.model.identifier}`);
}

async function importFile(file) {
  try {
    const json = JSON.parse(await file.text());
    if (json && json.app === 'bbb-project') { await openProjectObject(json); return; }
    state.model = importGeometry(json);
    state.selection = null;
    renderOutliner(); renderModelProps(); renderProps(); updateStatus(); validateSoon(); draw();
    toast(`Imported ${state.model.identifier}`);
    for (const w of state.model.importWarnings || []) toast(`Import warning: ${w}`, true);
  } catch (err) {
    toast(`Import failed: ${err.message}`, true);
  }
}

// ----------------------------------------------------------------- texture --
$('#btn-texture-upload').onclick = () => $('#file-texture').click();
$('#file-texture').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (f) await loadTextureFile(f);
  e.target.value = '';
});
$('#btn-texture-default').onclick = async () => {
  try { await loadTextureFromUrl('examples/textures/stone.png', 'bundled stone'); toast('Bound bundled stone texture'); }
  catch { toast('Bundled texture not found on this server', true); }
};
$('#btn-texture-clear').onclick = () => {
  state.textureImg = null; state.textureRgba = null; textureEpoch++;
  $('#texture-img').hidden = true;
  $('#texture-none').hidden = false;
  updateTextureMeta();
  draw();
};

// drag & drop onto viewport
const viewport = $('#viewport');
['dragenter', 'dragover'].forEach((ev) => viewport.addEventListener(ev, (e) => {
  e.preventDefault();
  $('#drop-hint').hidden = false;
}));
['dragleave', 'drop'].forEach((ev) => viewport.addEventListener(ev, (e) => {
  e.preventDefault();
  $('#drop-hint').hidden = true;
}));
viewport.addEventListener('drop', async (e) => {
  const files = [...(e.dataTransfer.files || [])];
  for (const f of files) {
    if (f.type.startsWith('image/')) await loadTextureFile(f);
    else if (f.name.endsWith('.json')) await importFile(f);
  }
});

// ------------------------------------------------------------------- misc --
$('#btn-theme').onclick = () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === 'light' ? 'dark' : 'light';
  draw();
};

window.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSelection(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); doExport('geometry'); }
  else if (e.key === 'Delete' || e.key === 'Backspace') { deleteSelection(); }
  else if (e.key.startsWith('Arrow') || e.key === 'PageUp' || e.key === 'PageDown') {
    const cube = selectedCube();
    if (!cube) return;
    e.preventDefault();
    const step = e.shiftKey ? 0.5 : 1;
    if (e.key === 'ArrowLeft') cube.origin[0] -= step;
    if (e.key === 'ArrowRight') cube.origin[0] += step;
    if (e.key === 'ArrowUp') cube.origin[2] -= step;
    if (e.key === 'ArrowDown') cube.origin[2] += step;
    if (e.key === 'PageUp') cube.origin[1] += step;
    if (e.key === 'PageDown') cube.origin[1] -= step;
    renderProps(false); updateStatus(); validateSoon(); draw();
  }
});

window.addEventListener('resize', draw);

async function initServerStatus() {
  const el = $('#server-status');
  const foot = $('#bottom-server');
  const footApi = $('#footer-api');
  try {
    const h = await api('/api/health');
    el.textContent = `● server (${h.service})`;
    el.className = 'server-status ok';
    foot.textContent = `server: ${location.origin} · ${h.service} v${h.version}`;
    // Footer must show the port this page was actually served from, not
    // the 127.0.0.1:8080 default (BBB_RECHECK item 7).
    if (footApi) footApi.textContent = location.host || location.origin;
  } catch {
    el.textContent = '● server offline (local editing)';
    el.className = 'server-status bad';
    foot.textContent = 'server: offline — UI still works locally';
    if (footApi) footApi.textContent = 'offline';
  }
}

// -------------------------------------------------------------------- init --
buildNewMenu();
renderOutliner();
renderModelProps();
renderProps();
updateStatus();
bindPainting();
runValidation();
initServerStatus();
draw();
updateUndoRedoButtons();
if (state._autosaveRestored) toast('Restored your autosaved project — choose a New preset to start fresh.');
if (state._autosaveTexture) {
  // Restore the autosaved (possibly painted) texture instead of
  // clobbering it with the bundled showcase texture. If it fails
  // to decode, stay texture-less rather than substituting an
  // unrelated bundled image.
  loadTextureFromUrl(state._autosaveTexture, 'autosaved texture', false)
    .catch(() => {});
} else if (!state._autosaveRestored) {
  // First run only: a restored autosave with no texture means the
  // user cleared it (or started a slab) — keep "no texture" on
  // reload instead of binding the crate showcase texture to it.
  bindBundledTexture();
}
