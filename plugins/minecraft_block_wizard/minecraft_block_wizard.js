// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "Minecraft Block Wizard" (upstream by JannisX11 & Mojang Studios).
// No upstream code was copied (licences differ per plugin; BBB is MIT) —
// this is original code written against BBB's own editor-model format
// (web/core.js: bones[].cubes[], block_props).
//
// Guided creation: answer the questions in `params`, get a complete,
// valid BBB model (shape preset + block properties) in one call.
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

const clone = (v) => JSON.parse(JSON.stringify(v));
const clean = (n) => Math.round(n * 10000) / 10000;
const snake = (s) => String(s || 'my_block').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'my_block';

const FACES = ['north', 'south', 'east', 'west', 'up', 'down'];

function makeCube(over = {}) {
  return {
    name: over.name || 'cube',
    origin: [...(over.origin || [0, 0, 0])],
    size: [...(over.size || [16, 16, 16])],
    pivot: over.pivot ? [...over.pivot] : null,
    rotation: [...(over.rotation || [0, 0, 0])],
    inflate: over.inflate || 0,
    mirror: !!over.mirror,
    uv_mode: over.uv_mode || 'box',
    uv: [...(over.uv || [0, 0])],
    faces: over.faces || null,
    visible: over.visible !== false,
  };
}

// Per-face cube mapping the whole texture (mirrors core.js fullFaceCube:
// up/down flipped like Blockbench exports).
function fullFaceCube(over) {
  const cube = makeCube({ ...over, uv_mode: 'per-face' });
  cube.faces = {};
  for (const f of FACES) cube.faces[f] = { uv: [0, 0], uv_size: null, rotation: 0, material_instance: null };
  const [w, , d] = cube.size;
  cube.faces.up = { uv: [w, d], uv_size: [-w, -d], rotation: 0, material_instance: null };
  cube.faces.down = { uv: [w, d], uv_size: [-w, -d], rotation: 0, material_instance: null };
  return cube;
}

function shapeCubes(preset) {
  switch (preset) {
    case 'slab':
      return [fullFaceCube({ name: 'slab', origin: [-8, 0, -8], size: [16, 8, 16] })];
    case 'pillar':
      return [
        fullFaceCube({ name: 'shaft', origin: [-6, 2, -6], size: [12, 12, 12] }),
        fullFaceCube({ name: 'cap_top', origin: [-8, 14, -8], size: [16, 2, 16] }),
        fullFaceCube({ name: 'cap_bottom', origin: [-8, 0, -8], size: [16, 2, 16] }),
      ];
    case 'stairs':
      return [
        fullFaceCube({ name: 'step_low', origin: [-8, 0, -8], size: [16, 6, 16] }),
        fullFaceCube({ name: 'step_mid', origin: [-8, 6, -4], size: [16, 6, 12] }),
        fullFaceCube({ name: 'step_high', origin: [-8, 12, 0], size: [16, 4, 8] }),
      ];
    case 'crate':
      return [
        makeCube({ name: 'body', origin: [-7, 1, -7], size: [14, 14, 14], uv: [0, 0] }),
        makeCube({ name: 'post_a', origin: [-8, 0, -8], size: [3, 16, 3], uv: [32, 0] }),
        makeCube({ name: 'post_b', origin: [5, 0, -8], size: [3, 16, 3], uv: [32, 0] }),
        makeCube({ name: 'post_c', origin: [-8, 0, 5], size: [3, 16, 3], uv: [32, 0] }),
        makeCube({ name: 'post_d', origin: [5, 0, 5], size: [3, 16, 3], uv: [32, 0] }),
      ];
    case 'cross':
      return [
        makeCube({
          name: 'plate_x', origin: [-0.5, 0, -8], size: [1, 16, 16], uv_mode: 'per-face',
          faces: {
            north: { uv: [0, 0], uv_size: [16, 16] }, south: { uv: [0, 0], uv_size: [16, 16] },
            east: { uv: [0, 0], uv_size: [16, 16] }, west: { uv: [0, 0], uv_size: [16, 16] },
          },
        }),
        makeCube({
          name: 'plate_z', origin: [-8, 0, -0.5], size: [16, 16, 1], uv_mode: 'per-face',
          faces: {
            north: { uv: [0, 0], uv_size: [16, 16] }, south: { uv: [0, 0], uv_size: [16, 16] },
            east: { uv: [0, 0], uv_size: [16, 16] }, west: { uv: [0, 0], uv_size: [16, 16] },
          },
        }),
      ];
    case 'full':
    default:
      return [fullFaceCube({ name: 'cube', origin: [-8, 0, -8], size: [16, 16, 16] })];
  }
}

const TEXTURE_SIZE = { full: 16, slab: 16, pillar: 16, stairs: 16, cross: 16, crate: 64 };

// Block-property fields the wizard can set (same names as BBB block_props).
const PROP_FIELDS = [
  'display_name', 'category', 'group', 'hidden_in_commands', 'render_method',
  'destroy_time', 'explosion_resistance', 'light_emission', 'light_dampening',
  'friction', 'map_color', 'flammable', 'flammable_catch', 'flammable_destroy',
  'sound', 'placement_rotation', 'placement_rotation_offset',
];

const RENDER_METHODS = ['opaque', 'alpha_test', 'alpha_test_single_sided', 'blend', 'double_sided', 'blend_to_opaque', 'alpha_test_single_sided_to_opaque'];

function applyProps(model, params, report) {
  if (params.render_method !== undefined && !RENDER_METHODS.includes(params.render_method)) {
    throw new Error(`invalid render_method "${params.render_method}" (try: ${RENDER_METHODS.join(', ')})`);
  }
  const p = model.block_props || (model.block_props = {});
  for (const f of PROP_FIELDS) {
    if (params[f] !== undefined) { p[f] = params[f]; report.propsSet.push(f); }
  }
  if (params.recipe_enabled !== undefined || params.recipe_ingredient !== undefined || params.recipe_count !== undefined) {
    p.recipe = { ...(p.recipe || {}), enabled: !!params.recipe_enabled, ingredient: params.recipe_ingredient || (p.recipe && p.recipe.ingredient) || 'minecraft:stone', count: params.recipe_count ?? 1 };
    report.propsSet.push('recipe');
  }
  if (params.name !== undefined) {
    model.identifier = `geometry.${snake(params.name)}`;
    report.propsSet.push('identifier');
  }
  if (params.namespace !== undefined) {
    if (!/^[a-z][a-z0-9_]*$/.test(params.namespace) || params.namespace === 'minecraft') {
      throw new Error(`invalid namespace "${params.namespace}" (must match ^[a-z][a-z0-9_]*$ and not be "minecraft" — BBB026)`);
    }
    model.namespace = params.namespace;
    report.propsSet.push('namespace');
  }
  // The cross/plant shape needs alpha-tested cutout unless told otherwise
  // (createBlock resolves the default before merging, so an explicit
  // render_method from the caller always wins).
  if (params.preset === 'cross' && params.render_method === undefined) {
    p.render_method = 'alpha_test';
    report.propsSet.push('render_method (auto alpha_test for cross)');
  }
}

const DEFAULTS = {
  name: 'my_block', namespace: 'bbb', preset: 'full',
  display_name: '', category: 'construction', group: '', hidden_in_commands: false,
  render_method: 'opaque', destroy_time: null, explosion_resistance: null,
  light_emission: null, light_dampening: null, friction: null, map_color: '',
  flammable: false, sound: 'stone', placement_rotation: false,
  placement_rotation_offset: 0, recipe_enabled: false,
  recipe_ingredient: 'minecraft:stone', recipe_count: 1,
};

export default {
  id: 'minecraft_block_wizard',
  title: 'Minecraft Block Wizard',
  version: '1.0.0',
  group: 'Must have',
  description: 'Guided creation of custom Bedrock blocks: pick a shape + block properties, get a complete valid BBB model.',
  upstream: { author: 'JannisX11 & Mojang Studios', url: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/minecraft_block_wizard' },
  actions: [
    {
      id: 'createBlock',
      title: 'Create guided block (new model)',
      kind: 'create',
      description: 'Build a new model from wizard answers: shape preset plus namespace/display name/category/render method/destruction/light/friction/map/sound/recipe settings.',
      params: { ...DEFAULTS },
      run(input, params = {}) {
        const p = { ...DEFAULTS, ...params };
        if (!['full', 'slab', 'pillar', 'stairs', 'crate', 'cross'].includes(p.preset)) {
          throw new Error(`unknown preset "${p.preset}" (try: full, slab, pillar, stairs, crate, cross)`);
        }
        const tex = TEXTURE_SIZE[p.preset] || 16;
        const model = {
          format_version: '1.12.0',
          identifier: `geometry.${snake(p.name)}`,
          namespace: 'bbb',
          block_props: {
            category: 'construction', group: '', hidden_in_commands: false, display_name: '',
            render_method: 'opaque', ambient_occlusion: true, face_dimming: false,
            destroy_time: null, explosion_resistance: null, light_emission: null,
            light_dampening: null, friction: null, map_color: '', flammable: false,
            flammable_catch: 50, flammable_destroy: 0, sound: 'stone',
            placement_rotation: false, placement_rotation_offset: 0,
            collision_boxes: [], selection_box: null,
            recipe: { enabled: false, ingredient: 'minecraft:stone', count: 1, shape: 'full', unlock: 'ingredient' },
          },
          texture_width: tex, texture_height: tex,
          visible_bounds_width: 2, visible_bounds_height: 2.5, visible_bounds_offset: [0, 0.75, 0],
          bones: [{ name: 'bb_main', parent: null, mirror: false, pivot: [0, 0, 0], rotation: [0, 0, 0], cubes: shapeCubes(p.preset), visible: true }],
        };
        const report = { propsSet: [] };
        // Let a cross preset default to alpha_test only when the caller
        // did not explicitly pass render_method (defaults merge would
        // otherwise always supply 'opaque').
        const effective = params.render_method === undefined && p.preset === 'cross'
          ? { ...p, render_method: undefined }
          : p;
        applyProps(model, effective, report);
        return {
          model,
          report: { identifier: model.identifier, namespace: model.namespace, preset: p.preset, cubes: model.bones[0].cubes.length, propsSet: report.propsSet },
          summary: `Wizard created ${model.identifier} (${p.preset}, ${model.bones[0].cubes.length} cube(s))`,
        };
      },
    },
    {
      id: 'applySettings',
      title: 'Apply wizard settings to current model',
      kind: 'model',
      description: 'Keep the existing geometry; set identifier/namespace/block properties from wizard answers.',
      params: { ...DEFAULTS, name: undefined, namespace: undefined, preset: undefined },
      run(input, params = {}) {
        if (!input || !Array.isArray(input.bones)) throw new Error('applySettings needs an editor model ({bones:[...]})');
        const model = clone(input);
        const report = { propsSet: [] };
        applyProps(model, params, report);
        return { model, report, summary: `Wizard settings applied (${report.propsSet.length} field(s) set)` };
      },
    },
  ],
};
