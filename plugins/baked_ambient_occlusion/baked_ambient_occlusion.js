// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "Mr Salmon's Baked Ambient Occlusion" plugin (upstream by Kai
// Salmon): adds instant baked shading to textures.
// No upstream code was copied (licences differ; BBB is MIT).
//
// BBB adaptation: BBB textures are shared atlases and its renderer
// already applies face shading at draw time, so "baked AO" here means
// baking a static shading pass *into the texture pixels* for export/
// third-party use: each cube face's UV rect is multiplied by a
// direction factor (up brightest … down darkest) plus corner/edge
// darkening inside the rect (fake vertex AO). Overlapping rects in a
// shared atlas are multiplied per application and counted in the
// report — run it on a dedicated texture for a single clean pass.
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

const cloneModelPV = (v) => JSON.parse(JSON.stringify(v));

const FACES = ['north', 'south', 'east', 'west', 'up', 'down'];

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

function resolveFaceUv(cube, face) {
  if (cube.uv_mode === 'per-face') {
    const f = cube.faces && cube.faces[face];
    if (!f) return null;
    return { uv: f.uv || [0, 0], uv_size: f.uv_size ? [...f.uv_size] : defaultFaceUvSize(cube.size, face) };
  }
  return boxUvRects(cube.size, cube.uv || [0, 0])[face];
}

function checkTexture(tex) {
  if (!tex || !(tex.width > 0) || !(tex.height > 0) || !tex.data || tex.data.length < tex.width * tex.height * 4) {
    throw new Error('expected a texture {width, height, data: RGBA bytes}');
  }
  return { width: tex.width, height: tex.height, data: Uint8Array.from(tex.data) };
}

export default {
  id: 'baked_ambient_occlusion',
  title: "Mr Salmon's Baked Ambient Occlusion",
  version: '1.0.0',
  group: 'Nice for textures',
  description: 'Adds instant baked shading to textures: per-face direction shading plus corner darkening inside each face UV rect.',
  upstream: { author: 'Kai Salmon', url: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/baked_ambient_occlusion' },
  actions: [
    {
      id: 'bakeAO',
      title: 'Bake AO shading into texture',
      kind: 'model+texture',
      description: 'Input {model, texture}. Multiplies texels in each face rect (clipped to the texture) by face factor (up/side/down params) and an edge falloff: texels near rect corners/edges darken by up to edge_darkening.',
      params: { up: 1.0, side: 0.92, down: 0.72, edge_darkening: 0.25 },
      run(input, params = {}) {
        if (!input || !Array.isArray(input.model?.bones)) throw new Error('bakeAO needs input {model, texture}');
        const tex = checkTexture(input.texture);
        const p = { up: 1.0, side: 0.92, down: 0.72, edge_darkening: 0.25, ...params };
        const faceFactor = { up: p.up, down: p.down, north: p.side, south: p.side, east: p.side, west: p.side };
        let facesShaded = 0, applications = 0;
        for (const bone of input.model.bones) {
          if (bone.visible === false) continue;
          for (const cube of bone.cubes || []) {
            if (cube.visible === false) continue;
            for (const face of FACES) {
              const rect = resolveFaceUv(cube, face);
              if (!rect) continue;
              const x0 = Math.min(rect.uv[0], rect.uv[0] + rect.uv_size[0]);
              const x1 = Math.max(rect.uv[0], rect.uv[0] + rect.uv_size[0]);
              const y0 = Math.min(rect.uv[1], rect.uv[1] + rect.uv_size[1]);
              const y1 = Math.max(rect.uv[1], rect.uv[1] + rect.uv_size[1]);
              const ix0 = Math.max(0, Math.floor(x0)), ix1 = Math.min(tex.width, Math.ceil(x1));
              const iy0 = Math.max(0, Math.floor(y0)), iy1 = Math.min(tex.height, Math.ceil(y1));
              if (ix1 <= ix0 || iy1 <= iy0) continue;
              facesShaded++;
              const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
              for (let y = iy0; y < iy1; y++) {
                for (let x = ix0; x < ix1; x++) {
                  // Distance to nearest rect edge, normalised 0 (edge) .. 0.5 (centre).
                  const fx = Math.min((x - x0) / w, (x1 - 1 - x) / w);
                  const fy = Math.min((y - y0) / h, (y1 - 1 - y) / h);
                  const edge = Math.min(0.5, Math.max(0, Math.min(fx, fy)));
                  const edgeFactor = 1 - p.edge_darkening * (1 - edge * 2);
                  const f = faceFactor[face] * edgeFactor;
                  const idx = (y * tex.width + x) * 4;
                  if (tex.data[idx + 3] === 0) continue;
                  tex.data[idx] = Math.round(tex.data[idx] * f);
                  tex.data[idx + 1] = Math.round(tex.data[idx + 1] * f);
                  tex.data[idx + 2] = Math.round(tex.data[idx + 2] * f);
                  applications++;
                }
              }
            }
          }
        }
        return {
          model: cloneModelPV(input.model),
          texture: tex,
          report: { facesShaded, texelApplications: applications, up: p.up, side: p.side, down: p.down, edge_darkening: p.edge_darkening },
          summary: `Baked AO shading into ${facesShaded} face rect(s) (${applications} texel application(s))`,
        };
      },
    },
  ],
};
