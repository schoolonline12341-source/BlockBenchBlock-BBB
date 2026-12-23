// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "True Mirror" plugin (upstream by Kegoscho): mirrors only the change
// you made and keeps asymmetric details.
// No upstream code was copied (licences differ; BBB is MIT).
//
// BBB adaptation (honest divergence): Blockbench's True Mirror is a
// *live* sync tool inside Blockbench's mirror gizmo. BBB has no live
// mirror tool, so this plugin provides the same end operation as a
// one-shot action: mirror exactly the named cubes across a plane
// (`replace`) or add their mirrored counterparts (`copy`), leaving
// every other cube untouched — asymmetric details elsewhere in the
// model are preserved either way. Euler rotation mirroring is the
// standard reflection approximation (two components negated), exact
// for the common single-axis cases.
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

const clone = (v) => JSON.parse(JSON.stringify(v));
const clean = (n) => Math.round(n * 10000) / 10000;

const PLANES = {
  x: { axis: 0, negateRot: [1, 2] },
  y: { axis: 1, negateRot: [0, 2] },
  z: { axis: 2, negateRot: [0, 1] },
};

// Geometry identity for duplicate detection (name excluded: a mirrored
// twin that lands exactly on an existing cube is a duplicate whatever
// it would be called).
const cubeKey = (c) => JSON.stringify([
  c.origin, c.size, c.pivot || null, c.rotation || [0, 0, 0],
  c.uv_mode || 'box', c.uv || null, c.faces || null, c.visible !== false,
]);

function mirrorCube(cube, plane, at) {
  const { axis, negateRot } = PLANES[plane];
  const c = clone(cube);
  c.origin = [...cube.origin];
  c.origin[axis] = clean(2 * at - (cube.origin[axis] + cube.size[axis]));
  if (Array.isArray(cube.pivot)) {
    c.pivot = [...cube.pivot];
    c.pivot[axis] = clean(2 * at - cube.pivot[axis]);
  }
  c.rotation = [0, 1, 2].map((k) => clean(negateRot.includes(k) ? -(cube.rotation?.[k] || 0) : (cube.rotation?.[k] || 0)));
  return c;
}

export default {
  id: 'true_mirror',
  title: 'True Mirror',
  version: '1.0.0',
  group: 'Very useful for building',
  description: 'Mirrors only the specified cubes across a plane (copy or replace) and keeps all asymmetric details untouched.',
  upstream: { author: 'Kegoscho', url: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/true_mirror' },
  actions: [
    {
      id: 'mirrorCubes',
      title: 'Mirror cubes across plane',
      kind: 'model',
      description: 'plane x/y/z at position `at`; mode "copy" adds mirrored copies (_mirror suffix), mode "replace" mirrors in place. cube_names empty = every cube. UVs are kept (the texture reads mirrored, as a real reflection requires). A mirrored cube that would exactly duplicate an existing cube is skipped (skippedDuplicates in the report) instead of stacked on top of it.',
      params: { plane: 'x', at: 0, mode: 'copy', cube_names: [] },
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('mirrorCubes needs an editor model ({bones:[...]})');
        const p = { plane: 'x', at: 0, mode: 'copy', cube_names: [], ...params };
        if (!PLANES[p.plane]) throw new Error('plane must be "x", "y" or "z"');
        if (!['copy', 'replace'].includes(p.mode)) throw new Error('mode must be "copy" or "replace"');
        if (!Number.isFinite(p.at)) throw new Error('at must be a finite number');
        const model = clone(input);
        const wanted = Array.isArray(p.cube_names) ? p.cube_names : [];
        const taken = new Set();
        for (const b of model.bones) for (const c of b.cubes || []) taken.add(c.name);
        let mirrored = 0;
        let skippedDuplicates = 0;
        const missing = [];
        for (const bone of model.bones) {
          const additions = [];
          const existingKeys = new Map(); // geometry key -> index
          (bone.cubes || []).forEach((c, idx) => { if (!existingKeys.has(cubeKey(c))) existingKeys.set(cubeKey(c), idx); });
          const additionKeys = new Set();
          bone.cubes = (bone.cubes || []).map((cube, idx) => {
            if (wanted.length && !wanted.includes(cube.name)) return cube;
            const m = mirrorCube(cube, p.plane, p.at);
            const key = cubeKey(m);
            const dupOfOther = existingKeys.has(key) && existingKeys.get(key) !== idx;
            const dupOfSelf = existingKeys.get(key) === idx; // symmetric cube: mirror == itself
            if (dupOfOther || dupOfSelf || additionKeys.has(key)) {
              skippedDuplicates++;
              return cube;
            }
            mirrored++;
            if (p.mode === 'replace') return m;
            let name = `${cube.name}_mirror`, n = 2;
            while (taken.has(name)) name = `${cube.name}_mirror${n++}`;
            taken.add(name);
            m.name = name;
            additions.push(m);
            additionKeys.add(key);
            return cube;
          });
          bone.cubes = [...bone.cubes, ...additions];
        }
        for (const w of wanted) if (!taken.has(w)) missing.push(w);
        return {
          model,
          report: { plane: p.plane, at: p.at, mode: p.mode, mirrored, skippedDuplicates, missingNames: missing },
          summary: `Mirrored ${mirrored} cube(s) across ${p.plane}=${p.at} (${p.mode})${skippedDuplicates ? `, skipped ${skippedDuplicates} exact duplicate(s)` : ''}${missing.length ? ` — names not found: ${missing.join(', ')}` : ''}`,
        };
      },
    },
  ],
};
