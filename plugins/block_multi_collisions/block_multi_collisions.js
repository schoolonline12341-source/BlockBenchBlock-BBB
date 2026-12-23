// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "Block Multi-Collision Editor" (upstream by minato4743).
// No upstream code was copied (licences differ; BBB is MIT).
//
// BBB support note: BBB already stores editable collision boxes in
// block_props.collision_boxes (validated by BBB034: origin x/z in
// [-8,8], y in [0,24]; size >= 0; origin+size within those maxima;
// at most 16 boxes). This plugin generates/maintains those boxes from
// the model's cubes.
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

const clone = (v) => JSON.parse(JSON.stringify(v));
const clean = (n) => Math.round(n * 10000) / 10000;

// BBB034 collision-box limits.
const LO = [-8, 0, -8], HI = [8, 24, 8];

function clampBox(origin, size) {
  const o = origin.map((v, i) => clean(Math.max(LO[i], Math.min(HI[i], v))));
  const s = size.map((v, i) => clean(Math.max(0, Math.min(HI[i] - o[i], v))));
  return { origin: o, size: s };
}

function cubeBox(cube) {
  const inf = cube.inflate || 0;
  return clampBox(
    [cube.origin[0] - inf, cube.origin[1] - inf, cube.origin[2] - inf],
    [cube.size[0] + 2 * inf, cube.size[1] + 2 * inf, cube.size[2] + 2 * inf],
  );
}

const eqBox = (a, b) => a.origin.every((v, i) => v === b.origin[i]) && a.size.every((v, i) => v === b.size[i]);

// Try to merge two boxes that share a face fully (same ranges on the
// other two axes, adjacent on this axis). Returns merged box or null.
function tryMerge(a, b) {
  for (let axis = 0; axis < 3; axis++) {
    const o1 = axis, o2 = (axis + 1) % 3, o3 = (axis + 2) % 3;
    if (a.origin[o2] !== b.origin[o2] || a.origin[o3] !== b.origin[o3]) continue;
    if (a.size[o2] !== b.size[o2] || a.size[o3] !== b.size[o3]) continue;
    const aEnd = a.origin[axis] + a.size[axis];
    if (b.origin[axis] === aEnd) {
      const origin = [...a.origin], size = [...a.size];
      size[axis] = clean(a.size[axis] + b.size[axis]);
      return { origin, size };
    }
    if (a.origin[axis] === b.origin[axis] + b.size[axis]) {
      const origin = [...b.origin], size = [...b.size];
      size[axis] = clean(a.size[axis] + b.size[axis]);
      return { origin, size };
    }
  }
  return null;
}

function mergeAll(boxes) {
  let out = boxes.map((b) => clone(b));
  let merged = 0;
  let progress = true;
  while (progress) {
    progress = false;
    outer:
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const m = tryMerge(out[i], out[j]);
        if (m) { out[i] = m; out.splice(j, 1); merged++; progress = true; break outer; }
      }
    }
  }
  return { boxes: out, merged };
}

export default {
  id: 'block_multi_collisions',
  title: 'Block Multi-Collision Editor',
  version: '1.0.0',
  group: 'Must have',
  description: 'Make and generate several collision boxes for one Bedrock block from its cubes (BBB collision_boxes, BBB034 limits).',
  upstream: { author: 'minato4743', url: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/block_multi_collisions' },
  actions: [
    {
      id: 'fromCubes',
      title: 'Generate collision boxes from cubes',
      kind: 'model',
      description: 'One collision box per cube (inflate applied, clamped to BBB034 limits, zero-size dropped, capped at 16). Rotated cubes contribute their unrotated box — collision boxes are axis-aligned in Bedrock. Replaces block_props.collision_boxes.',
      params: { include_hidden: false, max_boxes: 16 },
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('fromCubes needs an editor model ({bones:[...]})');
        const p = { include_hidden: false, max_boxes: 16, ...params };
        const model = clone(input);
        model.block_props = model.block_props || {};
        const boxes = [];
        let dropped = 0, hidden = 0;
        for (const bone of model.bones) {
          for (const cube of bone.cubes || []) {
            if (cube.visible === false && !p.include_hidden) { hidden++; continue; }
            const b = cubeBox(cube);
            if (b.size.some((n) => n <= 0)) { dropped++; continue; }
            boxes.push(b);
          }
        }
        const kept = boxes.slice(0, Math.max(0, p.max_boxes | 0));
        model.block_props.collision_boxes = kept;
        return {
          model,
          report: { boxes: kept.length, droppedZeroSize: dropped, skippedHidden: hidden, truncated: boxes.length - kept.length },
          summary: `Generated ${kept.length} collision box(es) from cubes${boxes.length > kept.length ? ` (${boxes.length - kept.length} truncated at max_boxes)` : ''}`,
        };
      },
    },
    {
      id: 'mergeAdjacent',
      title: 'Merge adjacent collision boxes',
      kind: 'model',
      description: 'On the current block_props.collision_boxes: removes exact duplicates and repeatedly merges box pairs that share a full face.',
      params: {},
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('mergeAdjacent needs an editor model ({bones:[...]})');
        const model = clone(input);
        model.block_props = model.block_props || {};
        const cur = Array.isArray(model.block_props.collision_boxes) ? model.block_props.collision_boxes : [];
        const deduped = [];
        for (const b of cur) if (!deduped.some((d) => eqBox(d, b))) deduped.push(clone(b));
        const { boxes, merged } = mergeAll(deduped);
        model.block_props.collision_boxes = boxes;
        return {
          model,
          report: { before: cur.length, after: boxes.length, duplicatesRemoved: cur.length - deduped.length, merges: merged },
          summary: `Collision boxes ${cur.length} -> ${boxes.length} (${merged} merge(s), ${cur.length - deduped.length} duplicate(s) removed)`,
        };
      },
    },
    {
      id: 'clearBoxes',
      title: 'Clear collision boxes (auto)',
      kind: 'model',
      description: 'Empties block_props.collision_boxes so BBB derives the single auto box from the model bounds on export.',
      params: {},
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('clearBoxes needs an editor model ({bones:[...]})');
        const model = clone(input);
        model.block_props = model.block_props || {};
        const before = Array.isArray(model.block_props.collision_boxes) ? model.block_props.collision_boxes.length : 0;
        model.block_props.collision_boxes = [];
        return { model, report: { cleared: before }, summary: `Cleared ${before} collision box(es); export will auto-derive one box` };
      },
    },
  ],
};
