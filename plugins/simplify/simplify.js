// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "Simplify Models" plugin (upstream by ThePinkHacker): rounds awkward
// cube sizes, such as 0.99 to 1.
// No upstream code was copied (licences differ; BBB is MIT).
//
// BBB adaptation: snaps cube origin/size/pivot (and optionally bone
// pivots, UVs, rotations) to a configurable grid. Sizes are kept
// positive (>= min_size per axis); UV sizes that would snap to 0 keep
// a minimal ±grid step with their sign. Every changed component is
// counted in the report.
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

const clone = (v) => JSON.parse(JSON.stringify(v));
const clean = (n) => Math.round(n * 10000) / 10000;

export default {
  id: 'simplify',
  title: 'Simplify Models',
  version: '1.0.0',
  group: 'Very useful for building',
  description: 'Rounds awkward cube sizes/positions (0.99 -> 1) by snapping the model to a grid.',
  upstream: { author: 'ThePinkHacker', url: 'https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/simplify.js' },
  actions: [
    {
      id: 'simplifyModel',
      title: 'Snap model to grid',
      kind: 'model',
      description: 'Snaps origin/size/pivot to `grid` (sizes clamped >= min_size), bone pivots too, cube/face UVs to `uv_grid`, and rotations to `rotation_grid` degrees when > 0.',
      params: { grid: 0.5, uv_grid: 1, rotation_grid: 0, min_size: 0.25 },
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('simplifyModel needs an editor model ({bones:[...]})');
        const p = { grid: 0.5, uv_grid: 1, rotation_grid: 0, min_size: 0.25, ...params };
        if (!(p.grid > 0) || !(p.uv_grid > 0)) throw new Error('grid and uv_grid must be > 0');
        const model = clone(input);
        let changed = 0;
        const snap = (v, g) => clean(Math.round(v / g) * g);
        const snapVec = (vec, g, floor = null) => {
          if (!Array.isArray(vec)) return vec;
          return vec.map((v) => {
            let out = snap(v, g);
            if (floor !== null) out = Math.max(floor, out);
            if (out !== v) changed++;
            return out;
          });
        };
        for (const bone of model.bones) {
          bone.pivot = snapVec(bone.pivot || [0, 0, 0], p.grid);
          for (const cube of bone.cubes || []) {
            cube.origin = snapVec(cube.origin, p.grid);
            cube.size = snapVec(cube.size, p.grid, p.min_size);
            if (Array.isArray(cube.pivot)) cube.pivot = snapVec(cube.pivot, p.grid);
            if (p.rotation_grid > 0) cube.rotation = snapVec(cube.rotation || [0, 0, 0], p.rotation_grid);
            if (cube.uv_mode === 'per-face' && cube.faces) {
              for (const f of Object.values(cube.faces)) {
                f.uv = snapVec(f.uv || [0, 0], p.uv_grid);
                if (Array.isArray(f.uv_size)) {
                  f.uv_size = f.uv_size.map((v) => {
                    let out = snap(v, p.uv_grid);
                    if (out === 0 && v !== 0) out = v > 0 ? p.uv_grid : -p.uv_grid;
                    if (out !== v) changed++;
                    return out;
                  });
                }
              }
            } else if (Array.isArray(cube.uv)) {
              cube.uv = snapVec(cube.uv, p.uv_grid);
            }
          }
        }
        return {
          model,
          report: { grid: p.grid, uv_grid: p.uv_grid, componentsChanged: changed },
          summary: `Simplified model to ${p.grid} grid: ${changed} component(s) rounded`,
        };
      },
    },
  ],
};
