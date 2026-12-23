// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "Quick Box-UV Layout" plugin (upstream by Manuel-3): changes a
// per-face UV cube to a box UV layout.
// No upstream code was copied (licences differ; BBB is MIT).
//
// `toBoxUv` is exact-match first: it derives the candidate box offset
// from the north face and verifies every present face rect equals the
// box-UV rect for that offset (rotation 0). Only verified cubes are
// converted, unless force=true — then the candidate (or params.uv) is
// applied and custom per-face rects are discarded (reported).
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

const clone = (v) => JSON.parse(JSON.stringify(v));

const FACES = ['north', 'south', 'east', 'west', 'up', 'down'];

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

function defaultFaceUvSize(size, face) {
  const [w, h, d] = size;
  if (face === 'north' || face === 'south') return [w, h];
  if (face === 'east' || face === 'west') return [d, h];
  return [w, d];
}

const eq2 = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;

function matchesBox(cube, cand) {
  const rects = boxUvRects(cube.size, cand);
  for (const f of FACES) {
    const entry = cube.faces && cube.faces[f];
    if (!entry) return false; // missing face: box UV would draw it -> not an exact match
    if ((entry.rotation || 0) !== 0) return false;
    const size = entry.uv_size ? entry.uv_size : defaultFaceUvSize(cube.size, f);
    if (!eq2(entry.uv || [0, 0], rects[f].uv) || !eq2(size, rects[f].uv_size)) return false;
  }
  return true;
}

export default {
  id: 'quick_box_uv_layout',
  title: 'Quick Box-UV Layout',
  version: '1.0.0',
  group: 'Very useful for building',
  description: 'Changes per-face UV cubes to a box UV layout (exact-match verified, or forced), and back.',
  upstream: { author: 'Manuel-3', url: 'https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/quick_box_uv_layout.js' },
  actions: [
    {
      id: 'toBoxUv',
      title: 'Per-face -> box UV',
      kind: 'model',
      description: 'Converts per-face cubes whose rects exactly match a box layout at the derived offset. force=true converts anyway at params uv (or the derived candidate), discarding per-face rects. Box cubes are skipped.',
      params: { force: false, uv: null },
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('toBoxUv needs an editor model ({bones:[...]})');
        const p = { force: false, uv: null, ...params };
        const model = clone(input);
        let converted = 0;
        const skipped = [];
        for (const bone of model.bones) {
          for (const cube of bone.cubes || []) {
            if (cube.uv_mode !== 'per-face') continue;
            const north = cube.faces?.north;
            const cand = Array.isArray(p.uv) ? [...p.uv]
              : north ? [north.uv[0] - cube.size[2], north.uv[1] - cube.size[2]] : [0, 0];
            const exact = matchesBox(cube, cand);
            if (!exact && !p.force) { skipped.push(`${bone.name}/${cube.name}`); continue; }
            cube.uv_mode = 'box';
            cube.uv = cand;
            cube.faces = null;
            converted++;
          }
        }
        return {
          model,
          report: { converted, skippedUnmatched: skipped, forced: !!p.force },
          summary: `Box UV: converted ${converted} cube(s)${skipped.length ? `, skipped ${skipped.length} non-matching` : ''}`,
        };
      },
    },
    {
      id: 'toPerFaceUv',
      title: 'Box UV -> per-face',
      kind: 'model',
      description: 'Materialises box-UV cubes as per-face mode using the exact box rects (the inverse edit; useful before per-face tweaks or the Plaster plugin).',
      params: {},
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('toPerFaceUv needs an editor model ({bones:[...]})');
        const model = clone(input);
        let converted = 0;
        for (const bone of model.bones) {
          for (const cube of bone.cubes || []) {
            if (cube.uv_mode === 'per-face') continue;
            const rects = boxUvRects(cube.size, cube.uv || [0, 0]);
            cube.faces = {};
            for (const f of FACES) cube.faces[f] = { uv: [...rects[f].uv], uv_size: [...rects[f].uv_size], rotation: 0, material_instance: null };
            cube.uv_mode = 'per-face';
            converted++;
          }
        }
        return { model, report: { converted }, summary: `Per-face UV: materialised ${converted} cube(s)` };
      },
    },
  ],
};
