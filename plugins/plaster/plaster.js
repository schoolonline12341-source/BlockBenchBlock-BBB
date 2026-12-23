// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "Plaster" plugin (upstream by JannisX11): fixes thin lines at texture
// edges by slightly shrinking UVs.
// No upstream code was copied (licences differ; BBB is MIT).
//
// BBB adaptation: shrinking a box-UV cube is impossible in place (its
// rects are derived from cube size), so box cubes are first converted
// to per-face UV with the exact box rects, then every face rect is
// inset by `inset` texels on each side (centre preserved, flipped
// up/down rects with negative uv_size handled). Faces too small to
// inset are skipped and reported.
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

const clone = (v) => JSON.parse(JSON.stringify(v));
const clean = (n) => Math.round(n * 10000) / 10000;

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

function toPerFace(cube) {
  if (cube.uv_mode === 'per-face') return false;
  const rects = boxUvRects(cube.size, cube.uv || [0, 0]);
  cube.faces = {};
  for (const f of FACES) cube.faces[f] = { uv: [...rects[f].uv], uv_size: [...rects[f].uv_size], rotation: 0, material_instance: null };
  cube.uv_mode = 'per-face';
  return true;
}

// Inset one rect by `inset` on every side, preserving centre and the
// sign convention of uv_size (negative = flipped). Returns null when
// the rect is too small to inset.
function insetRect(uv, uvSize, inset) {
  const outUv = [], outSize = [];
  for (let i = 0; i < 2; i++) {
    const lo = Math.min(uv[i], uv[i] + uvSize[i]);
    const hi = Math.max(uv[i], uv[i] + uvSize[i]);
    if (hi - lo <= inset * 2) return null;
    const nlo = lo + inset, nhi = hi - inset;
    if (uvSize[i] >= 0) { outUv[i] = clean(nlo); outSize[i] = clean(nhi - nlo); }
    else { outUv[i] = clean(nhi); outSize[i] = clean(-(nhi - nlo)); }
  }
  return { uv: outUv, uv_size: outSize };
}

export default {
  id: 'plaster',
  title: 'Plaster',
  version: '1.0.0',
  group: 'Must have',
  description: 'Fixes thin lines at texture edges by slightly shrinking UVs (insets every face rect).',
  upstream: { author: 'JannisX11', url: 'https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/plaster.js' },
  actions: [
    {
      id: 'plasterUVs',
      title: 'Shrink UVs by inset',
      kind: 'model',
      description: 'Converts box-UV cubes to per-face (exact box rects) when convert_box is true, then insets each face rect by `inset` texels per side. Centre and negative-size (flipped) conventions preserved.',
      params: { inset: 0.06, convert_box: true },
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('plasterUVs needs an editor model ({bones:[...]})');
        const p = { inset: 0.06, convert_box: true, ...params };
        if (!(p.inset >= 0)) throw new Error('inset must be >= 0');
        const model = clone(input);
        let converted = 0, insetFaces = 0;
        const skipped = [];
        for (const bone of model.bones) {
          for (const cube of bone.cubes || []) {
            if (cube.uv_mode !== 'per-face') {
              if (!p.convert_box) continue;
              if (toPerFace(cube)) converted++;
            }
            const faces = cube.faces || {};
            for (const face of FACES) {
              const f = faces[face];
              if (!f) continue;
              const size = f.uv_size ? [...f.uv_size] : defaultFaceUvSize(cube.size, face);
              const r = insetRect(f.uv || [0, 0], size, p.inset);
              if (!r) { skipped.push(`${bone.name}/${cube.name}:${face}`); continue; }
              f.uv = r.uv;
              f.uv_size = r.uv_size;
              insetFaces++;
            }
          }
        }
        return {
          model,
          report: { inset_texels: p.inset, facesInset: insetFaces, cubesConvertedToPerFace: converted, skippedTooSmall: skipped },
          summary: `Plastered ${insetFaces} face(s) (inset ${p.inset} texel(s))${converted ? `, converted ${converted} box cube(s) to per-face` : ''}${skipped.length ? `, skipped ${skipped.length} too-small face(s)` : ''}`,
        };
      },
    },
  ],
};
