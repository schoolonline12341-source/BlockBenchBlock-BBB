// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "Repeating Textures" plugin (upstream by 0x13F): enables repeating
// (tiling) textures.
// No upstream code was copied (licences differ; BBB is MIT).
//
// BBB/Bedrock adaptation: Bedrock geometry has no per-texture "repeat"
// flag BBB could export, and BBB validation expects UVs inside the
// texture for a block texture. So this plugin provides the two halves
// that make tiling work in BBB:
//  - tileTexture: physically repeat the pixels N x M (bigger texture,
//    model texture_width/height params let users scale UV space up);
//  - wrapModelUVs: wrap UV origins back into [0, texture) space with
//    modulo while keeping uv_size, flagging faces whose size exceeds
//    the texture (those still sample outside and are reported).
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

const clone = (v) => JSON.parse(JSON.stringify(v));

const FACES = ['north', 'south', 'east', 'west', 'up', 'down'];

function checkTexture(tex) {
  if (!tex || !(tex.width > 0) || !(tex.height > 0) || !tex.data || tex.data.length < tex.width * tex.height * 4) {
    throw new Error('expected a texture {width, height, data: RGBA bytes}');
  }
  return { width: tex.width, height: tex.height, data: tex.data };
}

const wrap = (v, size) => ((v % size) + size) % size;

// Sign-aware origin wrap: shift `uv` by whole texture sizes so the
// rect's low corner lands in [0, size). For flipped faces (negative
// uv_size, e.g. Blockbench's up/down convention where uv is the *far*
// corner) wrapping uv alone would move the rect to e.g. [0,-16] —
// outside the texture (BBB016) and visibly different. Anchoring on
// min(uv, uv+size) keeps the whole rect where it was, mod texture.
const wrapAxis = (uv, size, tex) => {
  const lo = Math.min(uv, uv + size);
  return uv + (wrap(lo, tex) - lo);
};

function defaultFaceUvSize(cubeSize, face) {
  const [w, h, d] = cubeSize;
  if (face === 'north' || face === 'south') return [w, h];
  if (face === 'east' || face === 'west') return [d, h];
  return [w, d];
}

export default {
  id: 'repeating_textures',
  title: 'Repeating Textures',
  version: '1.0.0',
  group: 'Nice for textures',
  description: 'Enables repeating (tiling) textures: tile the pixels and/or wrap model UV origins into texture space.',
  upstream: { author: '0x13F', url: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/repeating_textures' },
  actions: [
    {
      id: 'tileTexture',
      title: 'Tile texture NxM',
      kind: 'texture',
      description: 'Repeats the texture repeat_x by repeat_y times (output width*repeat_x, height*repeat_y, capped at 4096 per side). Pair with larger model texture_width/height + wrapModelUVs, or scaled-up UVs, to actually tile on the block.',
      params: { repeat_x: 2, repeat_y: 2 },
      run(input, params = {}) {
        const tex = checkTexture(input && input.texture);
        const p = { repeat_x: 2, repeat_y: 2, ...params };
        const rx = Math.floor(p.repeat_x), ry = Math.floor(p.repeat_y);
        if (!(rx >= 1) || !(ry >= 1)) throw new Error('repeat_x and repeat_y must be integers >= 1');
        const w = tex.width * rx, h = tex.height * ry;
        if (w > 4096 || h > 4096) throw new Error(`tiled size ${w}x${h} exceeds the 4096 cap`);
        const data = new Uint8Array(w * h * 4);
        for (let y = 0; y < h; y++) {
          const sy = y % tex.height;
          for (let x = 0; x < w; x++) {
            const sx = x % tex.width;
            const s = (sy * tex.width + sx) * 4, d = (y * w + x) * 4;
            data[d] = tex.data[s]; data[d + 1] = tex.data[s + 1]; data[d + 2] = tex.data[s + 2]; data[d + 3] = tex.data[s + 3];
          }
        }
        return {
          texture: { width: w, height: h, data },
          report: { repeat_x: rx, repeat_y: ry, from: `${tex.width}x${tex.height}`, to: `${w}x${h}` },
          summary: `Tiled texture ${tex.width}x${tex.height} -> ${w}x${h} (${rx}x${ry})`,
        };
      },
    },
    {
      id: 'wrapModelUVs',
      title: 'Wrap model UV origins',
      kind: 'model',
      description: 'Wraps every UV origin into the texture via modulo texels (uv_size unchanged), sign-aware for flipped faces (negative uv_size: the low corner is anchored, so up/down rects stay put instead of flipping outside the texture). Faces whose |uv_size| exceeds the texture, or whose rect still lies outside after wrapping, are listed in the report.',
      params: {},
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('wrapModelUVs needs an editor model ({bones:[...]})');
        const tw = input.texture_width || 16, th = input.texture_height || 16;
        const model = clone(input);
        let wrapped = 0;
        const oversize = [];
        const stillOutside = [];
        for (const bone of model.bones) {
          for (const cube of bone.cubes || []) {
            if (cube.uv_mode === 'per-face' && cube.faces) {
              for (const face of FACES) {
                const f = cube.faces[face];
                if (!f) continue;
                const before = [...(f.uv || [0, 0])];
                const sz = f.uv_size ? [...f.uv_size] : defaultFaceUvSize(cube.size || [0, 0, 0], face);
                f.uv = [wrapAxis(before[0], sz[0], tw), wrapAxis(before[1], sz[1], th)];
                if (f.uv[0] !== before[0] || f.uv[1] !== before[1]) wrapped++;
                if (Math.abs(sz[0]) > tw || Math.abs(sz[1]) > th) oversize.push(`${bone.name}/${cube.name}:${face}`);
                const loX = Math.min(f.uv[0], f.uv[0] + sz[0]), hiX = Math.max(f.uv[0], f.uv[0] + sz[0]);
                const loY = Math.min(f.uv[1], f.uv[1] + sz[1]), hiY = Math.max(f.uv[1], f.uv[1] + sz[1]);
                if (loX < 0 || loY < 0 || hiX > tw || hiY > th) stillOutside.push(`${bone.name}/${cube.name}:${face}`);
              }
            } else if (Array.isArray(cube.uv)) {
              const before = [...cube.uv];
              cube.uv = [wrap(before[0], tw), wrap(before[1], th)];
              if (cube.uv[0] !== before[0] || cube.uv[1] !== before[1]) wrapped++;
            }
          }
        }
        return {
          model,
          report: { texture_width: tw, texture_height: th, originsWrapped: wrapped, oversizeFaces: oversize, stillOutsideFaces: stillOutside },
          summary: `Wrapped ${wrapped} UV origin(s) into ${tw}x${th} texture space (sign-aware)${oversize.length ? ` (${oversize.length} oversize face(s) exceed the texture)` : ''}${stillOutside.length && !oversize.length ? ` (${stillOutside.length} face(s) still outside after wrapping)` : ''}`,
        };
      },
    },
  ],
};
