// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "Bedrock Block Transformation Preview" (upstream by JannisX11).
// No upstream code was copied (licences differ; BBB is MIT).
//
// BBB has no separate native "transformation component" to preview inside
// the block definition, so this BBB adaptation works directly on the
// model: `previewTransform` computes the resulting bounds without
// changing anything, and `applyTransform` bakes move/rotate/scale into
// every cube (origin, pivot, size, rotation) and bone pivots. The editor
// viewport then shows the result live, and the change is undoable.
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

const clone = (v) => JSON.parse(JSON.stringify(v));
const D2R = Math.PI / 180;
const clean = (n) => Math.round(n * 10000) / 10000;

function rotateVec(v, rot) {
  let [x, y, z] = v;
  const rx = (rot[0] || 0) * D2R, ry = (rot[1] || 0) * D2R, rz = (rot[2] || 0) * D2R;
  let c = Math.cos(rx), s = Math.sin(rx);
  [y, z] = [y * c - z * s, y * s + z * c];
  c = Math.cos(ry); s = Math.sin(ry);
  [x, z] = [x * c + z * s, -x * s + z * c];
  c = Math.cos(rz); s = Math.sin(rz);
  [x, y] = [x * c - y * s, x * s + y * c];
  return [x, y, z];
}

function transformPoint(p, t) {
  const piv = t.pivot;
  let v = [p[0] - piv[0], p[1] - piv[1], p[2] - piv[2]];
  v = [v[0] * t.scale[0], v[1] * t.scale[1], v[2] * t.scale[2]];
  v = rotateVec(v, t.rotate);
  return [clean(v[0] + piv[0] + t.move[0]), clean(v[1] + piv[1] + t.move[1]), clean(v[2] + piv[2] + t.move[2])];
}

// Axis-aligned bounds of the cube corner points — exact for the point
// transform below (cube sizes are scaled per-axis; rotation is carried
// on the cube's own rotation, so AABB preview of corners is the same
// approximation BBB itself uses for imported rotated cubes' corners).
function modelBounds(model, t = null) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let found = false;
  for (const bone of model.bones || []) {
    for (const cube of bone.cubes || []) {
      const inf = cube.inflate || 0;
      const o = [cube.origin[0] - inf, cube.origin[1] - inf, cube.origin[2] - inf];
      const s = [cube.size[0] + 2 * inf, cube.size[1] + 2 * inf, cube.size[2] + 2 * inf];
      for (const cx of [o[0], o[0] + s[0]]) for (const cy of [o[1], o[1] + s[1]]) for (const cz of [o[2], o[2] + s[2]]) {
        const p = t ? transformPoint([cx, cy, cz], t) : [cx, cy, cz];
        found = true;
        for (let i = 0; i < 3; i++) { if (p[i] < min[i]) min[i] = p[i]; if (p[i] > max[i]) max[i] = p[i]; }
      }
    }
  }
  return found ? { min, max } : null;
}

function normalizeParams(params) {
  const t = {
    move: params.move || [0, 0, 0],
    rotate: params.rotate || [0, 0, 0],
    scale: params.scale || [1, 1, 1],
    pivot: params.pivot || [0, 8, 0],
  };
  for (const k of ['move', 'rotate', 'scale', 'pivot']) {
    if (!Array.isArray(t[k]) || t[k].length !== 3 || !t[k].every((n) => Number.isFinite(n))) {
      throw new Error(`transform ${k} must be an array of 3 finite numbers`);
    }
  }
  if (t.scale.some((n) => n === 0)) throw new Error('transform scale components must be non-zero');
  return t;
}

const DEFAULTS = { move: [0, 0, 0], rotate: [0, 0, 0], scale: [1, 1, 1], pivot: [0, 8, 0] };

export default {
  id: 'bedrock_block_transforms',
  title: 'Bedrock Block Transformation Preview',
  version: '1.0.0',
  group: 'Must have',
  description: 'Edit and preview a block transformation (move, rotate, scale about a pivot); apply bakes it into the cubes.',
  upstream: { author: 'JannisX11', url: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/bedrock_block_transforms' },
  actions: [
    {
      id: 'previewTransform',
      title: 'Preview transform (no changes)',
      kind: 'model',
      description: 'Returns the current bounds and the bounds the model (cube corners) would have after move/rotate/scale about the pivot. The model itself is returned unchanged.',
      params: { ...DEFAULTS },
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('previewTransform needs an editor model ({bones:[...]})');
        const t = normalizeParams({ ...DEFAULTS, ...params });
        const before = modelBounds(input);
        const after = modelBounds(input, t);
        return {
          model: clone(input),
          report: { transform: t, boundsBefore: before, boundsAfter: after, changed: false },
          summary: after ? `Preview: bounds ${JSON.stringify(before)} -> ${JSON.stringify(after)} (nothing changed)` : 'Preview: empty model',
        };
      },
    },
    {
      id: 'applyTransform',
      title: 'Apply transform (bake into model)',
      kind: 'model',
      description: 'Move/rotate/scale every cube (and bone pivots) about the pivot. Point positions are transformed exactly; per-axis scale multiplies cube size; rotation is added to each cube rotation. Undoable in the editor.',
      params: { ...DEFAULTS },
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('applyTransform needs an editor model ({bones:[...]})');
        const t = normalizeParams({ ...DEFAULTS, ...params });
        const model = clone(input);
        let cubes = 0;
        for (const bone of model.bones) {
          if (Array.isArray(bone.pivot)) bone.pivot = transformPoint(bone.pivot, t);
          for (const cube of bone.cubes || []) {
            cube.origin = transformPoint(cube.origin, t);
            if (Array.isArray(cube.size)) cube.size = cube.size.map((n, i) => clean(n * Math.abs(t.scale[i])));
            if (Array.isArray(cube.pivot)) cube.pivot = transformPoint(cube.pivot, t);
            cube.rotation = [0, 1, 2].map((i) => clean((cube.rotation?.[i] || 0) + t.rotate[i]));
            cubes++;
          }
        }
        return {
          model,
          report: { transform: t, cubes, boundsAfter: modelBounds(model) },
          summary: `Transform applied to ${cubes} cube(s): move ${t.move} rotate ${t.rotate} scale ${t.scale} about ${t.pivot}`,
        };
      },
    },
  ],
};
