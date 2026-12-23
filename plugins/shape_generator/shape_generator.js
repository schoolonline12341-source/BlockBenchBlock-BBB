// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "Shape Generator" plugin (upstream by dragonmaster95): generates
// shapes.
// No upstream code was copied (licences differ; BBB is MIT).
//
// Shapes are built from ordinary BBB cubes (box UV at [0,0] unless the
// target model uses them for its own layout — generated cubes are
// appended to the first bone, or replace the model when replace=true).
// Cylinder/disc segments are real rotated cubes (Y rotation about their
// own centre pivot); sphere/pyramid use stacked boxes.
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

const clone = (v) => JSON.parse(JSON.stringify(v));
const clean = (n) => Math.round(n * 10000) / 10000;
const D2R = Math.PI / 180;

function makeCube(name, origin, size, extra = {}) {
  return {
    name, origin: origin.map(clean), size: size.map(clean),
    pivot: extra.pivot ? extra.pivot.map(clean) : null,
    rotation: extra.rotation || [0, 0, 0],
    inflate: 0, mirror: false, uv_mode: 'box', uv: [0, 0], faces: null, visible: true,
  };
}

function shapeCubes(p) {
  const [cx, cy, cz] = p.center;
  const cubes = [];
  const add = (origin, size, extra) => cubes.push(makeCube(`${p.name}_${cubes.length + 1}`, origin, size, extra));
  if (p.shape === 'cylinder' || p.shape === 'disc') {
    const h = p.shape === 'disc' ? p.thickness : p.height;
    const segLen = clean((2 * Math.PI * p.radius) / p.segments * 1.05);
    // A box footprint is unchanged by a 180° turn, so each segment's
    // Y rotation can be represented modulo 180°. Choose between the
    // radial orientation (thickness along local X, rotation -a) and
    // the swapped orientation (segLen along local X, rotation a+90°),
    // whichever lands within 45° of axis-aligned — Bedrock warns
    // (BBB013) beyond 45° per axis. The two options differ by 90°
    // (mod 180°), so one of them always qualifies.
    const norm180 = (d) => { let x = d; while (x > 90) x -= 180; while (x <= -90) x += 180; return x; };
    for (let i = 0; i < p.segments; i++) {
      const a = (i / p.segments) * Math.PI * 2;
      const aDeg = a / D2R;
      const px = cx + Math.cos(a) * p.radius, pz = cz + Math.sin(a) * p.radius;
      const thA = norm180(-aDeg), thB = norm180(aDeg + 90);
      const useB = Math.abs(thB) < Math.abs(thA);
      const size = useB ? [segLen, h, p.thickness] : [p.thickness, h, segLen];
      const origin = [px - size[0] / 2, cy - h / 2, pz - size[2] / 2];
      add(origin, size, { pivot: [px, cy, pz], rotation: [0, clean(useB ? thB : thA), 0] });
    }
  } else if (p.shape === 'sphere') {
    const step = p.step;
    for (let y = -p.radius; y < p.radius; y += step) {
      const yc = y + step / 2;
      for (let z = -p.radius; z < p.radius; z += step) {
        const zc = z + step / 2;
        const rem = p.radius * p.radius - yc * yc - zc * zc;
        if (rem <= 0) continue;
        const half = Math.sqrt(rem);
        add([cx - half, cy + y, cz + z], [half * 2, step, step]);
      }
    }
  } else if (p.shape === 'pyramid') {
    const layers = Math.max(1, Math.round(p.height / p.step));
    for (let i = 0; i < layers; i++) {
      const t = i / layers;
      const w = 2 * p.radius * (1 - t) + p.step;
      add([cx - w / 2, cy + i * p.step - p.height / 2, cz - w / 2], [w, p.step, w]);
    }
  } else if (p.shape === 'stairs') {
    const n = Math.max(1, p.segments | 0);
    for (let i = 0; i < n; i++) {
      add([cx - p.radius, cy - p.height / 2 + (p.height / n) * i, cz - p.radius + (2 * p.radius / n) * i],
          [2 * p.radius, p.height / n, 2 * p.radius / n]);
    }
  }
  return cubes;
}

const DEFAULTS = {
  shape: 'cylinder', radius: 6, height: 12, segments: 10, thickness: 3,
  step: 2, center: [0, 8, 0], name: 'shape', replace: false,
};

export default {
  id: 'shape_generator',
  title: 'Shape Generator',
  version: '1.0.0',
  group: 'Very useful for building',
  description: 'Generates shapes (cylinder, disc, sphere, pyramid, stairs) as BBB cubes.',
  upstream: { author: 'dragonmaster95', url: 'https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/shape_generator.js' },
  actions: [
    {
      id: 'generateShape',
      title: 'Generate shape',
      kind: 'model',
      description: 'Adds generated cubes to the first bone (or replaces the whole model with one bone when replace=true). center is in BBB coords (x/z centred, y up from 0). Cylinder/disc use rotated segment cubes; sphere quantises by `step`.',
      params: { ...DEFAULTS },
      run(input, params = {}) {
        const p = { ...DEFAULTS, ...params };
        if (!['cylinder', 'disc', 'sphere', 'pyramid', 'stairs'].includes(p.shape)) {
          throw new Error(`unknown shape "${p.shape}" (try: cylinder, disc, sphere, pyramid, stairs)`);
        }
        if (!(p.radius > 0) || !(p.height > 0) || !(p.step > 0)) throw new Error('radius, height and step must be > 0');
        if (p.radius > 14) throw new Error('radius must be <= 14 (a Bedrock block is 16 units across; larger radii only produce BBB021/BBB024 envelope warnings)');
        if (p.height > 30) throw new Error('height must be <= 30 (Blockbench Bedrock Block size limit, BBB021)');
        if (!(p.thickness > 0) || p.thickness > 16) throw new Error('thickness must be in (0, 16]');
        if (!Number.isInteger(p.segments) || p.segments < 3 || p.segments > 64) throw new Error('segments must be an integer in 3..64');
        if (!Array.isArray(p.center) || p.center.length !== 3) throw new Error('center must be [x,y,z]');
        const cubes = shapeCubes(p);
        if (!cubes.length) throw new Error('shape produced no cubes (check radius/height/step)');
        let model;
        if (p.replace || !input || !Array.isArray(input.bones) || !input.bones.length) {
          model = {
            format_version: '1.12.0', identifier: `geometry.${String(p.name).toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
            namespace: (input && input.namespace) || 'bbb',
            block_props: (input && input.block_props) || {},
            texture_width: (input && input.texture_width) || 16, texture_height: (input && input.texture_height) || 16,
            visible_bounds_width: 2, visible_bounds_height: 2.5, visible_bounds_offset: [0, 0.75, 0],
            bones: [{ name: 'bb_main', parent: null, mirror: false, pivot: [0, 0, 0], rotation: [0, 0, 0], cubes, visible: true }],
          };
        } else {
          model = clone(input);
          model.bones[0].cubes = [...(model.bones[0].cubes || []), ...cubes];
        }
        return {
          model,
          report: { shape: p.shape, cubesAdded: cubes.length, replace: !!p.replace, center: p.center },
          summary: `Generated ${p.shape}: ${cubes.length} cube(s)${p.replace ? ' (replaced model)' : ' added to first bone'}`,
        };
      },
    },
  ],
};
