// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "Repeat It" plugin (upstream by Ocraftyone): repeats cubes with an
// offset applied to each copy.
// No upstream code was copied (licences differ; BBB is MIT).
//
// BBB has a Duplicate button for a single selected cube; this plugin is
// the array version: N copies, stepped origin offset (and optional
// per-step rotation) per copy. Targets are named explicitly (cube names
// / bone names) because a headless caller has no editor selection; the
// editor integration repeats every cube of the selected bone when no
// names are given via params from the menu defaults.
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

const clone = (v) => JSON.parse(JSON.stringify(v));
const clean = (n) => Math.round(n * 10000) / 10000;
const addScaled = (vec, step, i) => vec.map((v, k) => clean(v + (step[k] || 0) * i));

function uniqueName(base, taken) {
  let name = base, n = 2;
  while (taken.has(name)) name = `${base}_${n++}`;
  return name;
}

function checkCount(count) {
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error('count must be an integer in 1..100');
}

// Axis-aligned span of the whole model (unrotated cube boxes; a warning
// heuristic against Blockbench's 30-unit Bedrock Block limit, BBB021 —
// rotated cubes can extend a little further, validation still decides).
function modelSpan(model) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let found = false;
  for (const bone of model.bones || []) {
    for (const cube of bone.cubes || []) {
      const inf = cube.inflate || 0;
      for (let i = 0; i < 3; i++) {
        const lo = (cube.origin?.[i] || 0) - inf;
        const hi = lo + (cube.size?.[i] || 0) + 2 * inf;
        if (lo < min[i]) min[i] = lo;
        if (hi > max[i]) max[i] = hi;
        found = true;
      }
    }
  }
  return found ? min.map((v, i) => clean(max[i] - v)) : [0, 0, 0];
}

export default {
  id: 'repeat_it',
  title: 'Repeat It',
  version: '1.0.0',
  group: 'Very useful for building',
  description: 'Repeats cubes (or a whole bone) with an offset applied to each copy.',
  upstream: { author: 'Ocraftyone', url: 'https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/repeat_it.js' },
  actions: [
    {
      id: 'repeatCubes',
      title: 'Repeat cubes with offset',
      kind: 'model',
      description: 'For each target cube (cube_names; empty = every cube), add `count` copies stepped by `offset` (and `rotation_step`) per copy. Copies keep UV/pivot-relative data, names get a _r{i} suffix.',
      params: { count: 2, offset: [0, 4, 0], rotation_step: [0, 0, 0], cube_names: [] },
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('repeatCubes needs an editor model ({bones:[...]})');
        const p = { count: 2, offset: [0, 4, 0], rotation_step: [0, 0, 0], cube_names: [], ...params };
        checkCount(p.count);
        const model = clone(input);
        const wanted = Array.isArray(p.cube_names) ? p.cube_names : [];
        const taken = new Set();
        for (const b of model.bones) for (const c of b.cubes || []) taken.add(c.name);
        let added = 0;
        const missing = [];
        for (const want of wanted) if (![...taken].some((n) => n === want)) missing.push(want);
        for (const bone of model.bones) {
          const sources = (bone.cubes || []).filter((c) => !wanted.length || wanted.includes(c.name));
          const copies = [];
          for (const src of sources) {
            for (let i = 1; i <= p.count; i++) {
              const copy = clone(src);
              copy.name = uniqueName(`${src.name}_r${i}`, taken);
              taken.add(copy.name);
              copy.origin = addScaled(src.origin || [0, 0, 0], p.offset, i);
              if (Array.isArray(src.pivot)) copy.pivot = addScaled(src.pivot, p.offset, i);
              copy.rotation = [0, 1, 2].map((k) => clean((src.rotation?.[k] || 0) + (p.rotation_step[k] || 0) * i));
              copies.push(copy);
              added++;
            }
          }
          bone.cubes = [...(bone.cubes || []), ...copies];
        }
        const span = modelSpan(model);
        const exceedsLimit = span.some((n) => n > 30);
        return {
          model,
          report: { copies: added, count: p.count, missingNames: missing, span, exceedsLimit },
          summary: `Repeated cubes: +${added} copie(s) (count ${p.count}, offset ${p.offset.join(', ')})${missing.length ? ` — names not found: ${missing.join(', ')}` : ''}${exceedsLimit ? ` — WARNING: model span ${span.join('x')} exceeds the 30-unit Bedrock Block limit (BBB021)` : ''}`,
        };
      },
    },
    {
      id: 'repeatBone',
      title: 'Repeat a bone with offset',
      kind: 'model',
      description: 'Duplicate a whole bone (bone_name; default first bone) `count` times, stepping the bone pivot and every cube by `offset` per copy. New bones keep the original parent.',
      params: { count: 2, offset: [16, 0, 0], bone_name: '' },
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones) || !input.bones.length) throw new Error('repeatBone needs a model with at least one bone');
        const p = { count: 2, offset: [16, 0, 0], bone_name: '', ...params };
        checkCount(p.count);
        const model = clone(input);
        const src = p.bone_name ? model.bones.find((b) => b.name === p.bone_name) : model.bones[0];
        if (!src) throw new Error(`bone "${p.bone_name}" not found`);
        const taken = new Set(model.bones.map((b) => b.name));
        const copies = [];
        for (let i = 1; i <= p.count; i++) {
          const copy = clone(src);
          copy.name = uniqueName(`${src.name}_r${i}`, taken);
          taken.add(copy.name);
          copy.pivot = addScaled(src.pivot || [0, 0, 0], p.offset, i);
          copy.cubes = (src.cubes || []).map((c) => {
            const cc = clone(c);
            cc.origin = addScaled(c.origin || [0, 0, 0], p.offset, i);
            if (Array.isArray(c.pivot)) cc.pivot = addScaled(c.pivot, p.offset, i);
            return cc;
          });
          copies.push(copy);
        }
        model.bones = [...model.bones, ...copies];
        const span = modelSpan(model);
        const exceedsLimit = span.some((n) => n > 30);
        return {
          model,
          report: { sourceBone: src.name, bonesAdded: copies.length, cubesPerBone: (src.cubes || []).length, span, exceedsLimit },
          summary: `Repeated bone "${src.name}" ${copies.length} time(s) with offset ${p.offset.join(', ')}${exceedsLimit ? ` — WARNING: model span ${span.join('x')} exceeds the 30-unit Bedrock Block limit (BBB021)` : ''}`,
        };
      },
    },
  ],
};
