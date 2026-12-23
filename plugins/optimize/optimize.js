// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "Optimize" plugin (upstream by Krozi): hides/removes concealed faces.
// No upstream code was copied (licences differ; BBB is MIT).
//
// BBB adaptation: faces are removed from the model itself (per-face UV
// mode: the face entry is deleted, which is how BBB represents "not
// drawn"). A face is concealed when neighbouring cubes' opposite faces
// on the same plane fully cover its rectangle. Only axis-aligned cubes
// in unrotated bones are considered; everything else is reported as
// skipped, never guessed at.
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

const clone = (v) => JSON.parse(JSON.stringify(v));

const FACES = ['north', 'south', 'east', 'west', 'up', 'down'];
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up' };
// Per face: [normalAxis, planeCoordIsMax, axisA, axisB]
const FACE_AXES = {
  north: [2, false, 0, 1], south: [2, true, 0, 1],
  west: [0, false, 2, 1], east: [0, true, 2, 1],
  down: [1, false, 0, 2], up: [1, true, 0, 2],
};

function defaultFaceUvSize(size, face) {
  const [w, h, d] = size;
  if (face === 'north' || face === 'south') return [w, h];
  if (face === 'east' || face === 'west') return [d, h];
  return [w, d];
}

function boxUvRects(size, uv) {
  const [w, h, d] = size;
  const [x, y] = uv;
  return {
    up: { uv: [x + d, y], uv_size: [w, d] },
    down: { uv: [x + d + w, y], uv_size: [w, d] },
    west: { uv: [x, y + d], uv_size: [d, h] },
    north: { uv: [x + d, y + d], uv_size: [w, h] },
    east: { uv: [x + d + w, y + d], uv_size: [d, h] },
    south: { uv: [x + 2 * d + w, y + d], uv_size: [w, h] },
  };
}

// Convert a box-UV cube to per-face mode (all six faces materialised).
// Per-face cubes keep their existing entries exactly (a missing entry
// means "not drawn" and must stay missing).
function toPerFace(cube) {
  if (cube.uv_mode === 'per-face') return;
  const rects = boxUvRects(cube.size, cube.uv || [0, 0]);
  cube.faces = {};
  for (const f of FACES) {
    cube.faces[f] = { uv: [...rects[f].uv], uv_size: [...rects[f].uv_size], rotation: 0, material_instance: null };
  }
  cube.uv_mode = 'per-face';
}

function hasFace(cube, face) {
  if (cube.uv_mode === 'per-face') return !!(cube.faces && cube.faces[face]);
  return true;
}

function effBox(cube) {
  const i = cube.inflate || 0;
  return {
    origin: [cube.origin[0] - i, cube.origin[1] - i, cube.origin[2] - i],
    size: [cube.size[0] + 2 * i, cube.size[1] + 2 * i, cube.size[2] + 2 * i],
  };
}

const approx0 = (v) => Math.abs(v) < 1e-9;
const isAxisAligned = (bone, cube) =>
  approx0(bone.rotation?.[0] || 0) && approx0(bone.rotation?.[1] || 0) && approx0(bone.rotation?.[2] || 0) &&
  approx0(cube.rotation?.[0] || 0) && approx0(cube.rotation?.[1] || 0) && approx0(cube.rotation?.[2] || 0);

// Is rect [a0,a1]x[b0,b1] fully covered by the union of `covers` rects?
function rectCovered(a0, a1, b0, b1, covers) {
  const rel = covers.filter((r) => r.a1 > a0 && r.a0 < a1 && r.b1 > b0 && r.b0 < b1);
  if (!rel.length) return false;
  // Subdivide by every cover edge inside the target rect, then test cells.
  const as = [a0, a1], bs = [b0, b1];
  for (const r of rel) {
    if (r.a0 > a0 && r.a0 < a1) as.push(r.a0);
    if (r.a1 > a0 && r.a1 < a1) as.push(r.a1);
    if (r.b0 > b0 && r.b0 < b1) bs.push(r.b0);
    if (r.b1 > b0 && r.b1 < b1) bs.push(r.b1);
  }
  as.sort((x, y) => x - y); bs.sort((x, y) => x - y);
  for (let i = 0; i + 1 < as.length; i++) {
    for (let j = 0; j + 1 < bs.length; j++) {
      const ca = (as[i] + as[i + 1]) / 2, cb = (bs[j] + bs[j + 1]) / 2;
      if (!(ca >= a0 && ca <= a1 && cb >= b0 && cb <= b1)) continue;
      if (!rel.some((r) => ca > r.a0 - 1e-9 && ca < r.a1 + 1e-9 && cb > r.b0 - 1e-9 && cb < r.b1 + 1e-9)) return false;
    }
  }
  return true;
}

export default {
  id: 'optimize',
  title: 'Optimize',
  version: '1.0.0',
  group: 'Must have',
  description: 'Hides concealed faces for better performance: removes faces fully covered by neighbouring cubes.',
  upstream: { author: 'Krozi', url: 'https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/optimize.js' },
  actions: [
    {
      id: 'hideConcealedFaces',
      title: 'Remove concealed faces',
      kind: 'model',
      description: 'Deletes every face whose rectangle is fully covered by opposite faces of neighbouring axis-aligned cubes on the same plane. Rotated cubes/bones are skipped and reported.',
      params: {},
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('hideConcealedFaces needs an editor model ({bones:[...]})');
        const model = clone(input);
        // Collect axis-aligned cube boxes first (decisions use the
        // original coverage, so removals don't cascade within one run).
        const entries = []; // {bone, boneIdx, cube, cubeIdx, box}
        let skippedRotated = 0;
        model.bones.forEach((bone, bi) => {
          (bone.cubes || []).forEach((cube, ci) => {
            if (!isAxisAligned(bone, cube)) { skippedRotated++; return; }
            entries.push({ bone, boneIdx: bi, cube, cubeIdx: ci, box: effBox(cube) });
          });
        });
        const removals = []; // {boneIdx, cubeIdx, face}
        for (const e of entries) {
          for (const face of FACES) {
            if (!hasFace(e.cube, face)) continue;
            const [axis, isMax, axA, axB] = FACE_AXES[face];
            const plane = isMax ? e.box.origin[axis] + e.box.size[axis] : e.box.origin[axis];
            const a0 = e.box.origin[axA], a1 = a0 + e.box.size[axA];
            const b0 = e.box.origin[axB], b1 = b0 + e.box.size[axB];
            if (a1 - a0 <= 0 || b1 - b0 <= 0) continue;
            const opp = OPPOSITE[face];
            const covers = [];
            for (const o of entries) {
              if (o === e) continue;
              if (!hasFace(o.cube, opp)) continue;
              const [oAxis, oIsMax] = FACE_AXES[opp];
              const oPlane = oIsMax ? o.box.origin[oAxis] + o.box.size[oAxis] : o.box.origin[oAxis];
              if (Math.abs(oPlane - plane) > 1e-9) continue;
              covers.push({
                a0: o.box.origin[axA], a1: o.box.origin[axA] + o.box.size[axA],
                b0: o.box.origin[axB], b1: o.box.origin[axB] + o.box.size[axB],
              });
            }
            if (covers.length && rectCovered(a0, a1, b0, b1, covers)) {
              removals.push({ boneIdx: e.boneIdx, cubeIdx: e.cubeIdx, face, bone: e.bone.name, cube: e.cube.name });
            }
          }
        }
        for (const r of removals) {
          const cube = model.bones[r.boneIdx].cubes[r.cubeIdx];
          toPerFace(cube);
          delete cube.faces[r.face];
        }
        return {
          model,
          report: {
            removed: removals.length,
            removedFaces: removals.map((r) => `${r.bone}/${r.cube}:${r.face}`),
            skippedRotatedCubes: skippedRotated,
          },
          summary: `Removed ${removals.length} concealed face(s)${skippedRotated ? ` (${skippedRotated} rotated cube(s) skipped)` : ''}`,
        };
      },
    },
    {
      id: 'removeHiddenCubes',
      title: 'Remove hidden cubes',
      kind: 'model',
      description: 'Deletes cubes flagged invisible (visible === false) from every bone.',
      params: {},
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('removeHiddenCubes needs an editor model ({bones:[...]})');
        const model = clone(input);
        let removed = 0;
        for (const bone of model.bones) {
          const before = (bone.cubes || []).length;
          bone.cubes = (bone.cubes || []).filter((c) => c.visible !== false);
          removed += before - bone.cubes.length;
        }
        return { model, report: { removed }, summary: `Removed ${removed} hidden cube(s)` };
      },
    },
  ],
};
