// BBB core — shared specification for the Bedrock Block model.
//
// This module is the single source of truth for model math: cube/face
// geometry, box & per-face UV resolution, bone hierarchy transforms,
// validation rules, Bedrock `.geo.json` export/import and the software
// rasterizer. The Rust binary (src/*.rs, std-only) mirrors these functions
// exactly so headless renders/exports match the browser editor; the Node
// tests in tests/core.test.mjs pin the behaviour of this file.
//
// Coordinate system (Minecraft Bedrock geometry, as exported by Blockbench):
//   origin = lower corner of a cube, +Y up, 16 units = 1 block.
//   X/Z are centred on the block: a full block spans x/z in [-8, 8] and
//   y in [0, 16] (Blockbench's `centered_grid` + X-mirrored export).
//   faces: north=-Z, south=+Z, west=-X, east=+X, up=+Y, down=-Y.
//   Texture must read correctly when viewed from outside the face
//   (this follows the Microsoft geometry 1.12.0 schema descriptions).

export const FACES = ['north', 'south', 'east', 'west', 'up', 'down'];

// Base tints used when no texture is bound (also the multiplier hints used
// for shading when a texture is present is handled by lighting below).
export const FACE_TINTS = {
  north: [178, 184, 196],
  south: [196, 200, 210],
  east: [150, 156, 170],
  west: [163, 168, 182],
  up: [222, 226, 233],
  down: [110, 114, 126],
};

export function v3(x = 0, y = 0, z = 0) { return [x, y, z]; }
export function cloneVec(a) { return Array.from(a); }

const D2R = Math.PI / 180;
// Rotation order: X first, then Y, then Z (v' = Rz * Ry * Rx * v).
export function rotateVec(v, rot) {
  let [x, y, z] = v;
  const rx = (rot[0] || 0) * D2R, ry = (rot[1] || 0) * D2R, rz = (rot[2] || 0) * D2R;
  let c = Math.cos(rx), s = Math.sin(rx);
  [y, z] = [y * c - z * s, y * s + z * c];
  c = Math.cos(ry); s = Math.sin(ry);
  [x, z] = [x * c + z * s, -x * s + z * c];
  c = Math.cos(rz); s = Math.sin(rz);
  [x, y] = [x * c - y * s, x * s + y * c];
  return [x, y, z];
}

export function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
export function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }

// ---------------------------------------------------------------- model ---

let cubeSeq = 0;
export function makeCube(over = {}) {
  cubeSeq += 1;
  return {
    name: over.name || `cube${cubeSeq}`,
    origin: cloneVec(over.origin || [0, 0, 0]),
    size: cloneVec(over.size || [16, 16, 16]),
    pivot: over.pivot ? cloneVec(over.pivot) : null,
    rotation: cloneVec(over.rotation || [0, 0, 0]),
    inflate: over.inflate || 0,
    mirror: !!over.mirror,
    uv_mode: over.uv_mode || 'box',
    uv: cloneVec(over.uv || [0, 0]),
    faces: over.faces || null, // per-face: {north:{uv:[x,y],uv_size:[w,h]|null}, ...}
    visible: over.visible !== false,
  };
}

export function makeBone(over = {}) {
  return {
    name: over.name || 'bb_main',
    parent: over.parent || null,
    mirror: !!over.mirror,
    pivot: cloneVec(over.pivot || [0, 0, 0]),
    rotation: cloneVec(over.rotation || [0, 0, 0]),
    cubes: over.cubes || [],
    visible: over.visible !== false,
  };
}

export function defaultBlockProps(over = {}) {
  const props = {
    category: 'construction', // menu_category category; 'none' hides from inventory
    group: '', // menu_category group (lang key); '' = standalone
    hidden_in_commands: false,
    display_name: '', // '' = derive from the block name
    render_method: 'opaque',
    ambient_occlusion: true,
    face_dimming: false,
    destroy_time: null, // seconds_to_destroy; null = omit component
    explosion_resistance: null,
    light_emission: null, // int 0..15; null = omit
    light_dampening: null, // int 0..15; null = omit
    friction: null,
    map_color: '', // '#RRGGBB'; '' = omit
    flammable: false,
    flammable_catch: 50,
    flammable_destroy: 0,
    sound: 'stone', // blocks.json sound group
    placement_rotation: false,
    placement_rotation_offset: 0, // trait y_rotation_offset (0/90/180/270); 180 = front faces the player
    collision_boxes: [], // [] = auto single box from model bounds; entries are {origin,size}
    selection_box: null, // null = auto single box from model bounds; otherwise {origin,size}
    recipe: { enabled: false, ingredient: 'minecraft:stone', count: 1, shape: 'full', unlock: 'ingredient' },
    ...over,
    recipe: { enabled: false, ingredient: 'minecraft:stone', count: 1, shape: 'full', unlock: 'ingredient', ...(over.recipe || {}) },
  };
  // Boxes may arrive as {origin, size} (<= 1.26.60 style) or as
  // {min, max} (>= 1.26.70 collision_box style); normalise to
  // origin/size internally either way.
  const normBox = (b) => {
    if (Array.isArray(b?.min) && Array.isArray(b?.max)) {
      // min/max are corner-based (0..16, X unmirrored); convert back
      // to centre-based origin/size (inverse of toMinMaxBox):
      // originX = 8 - maxX, originZ = minZ - 8, size = max - min.
      const [minX, minY, minZ] = b.min;
      const [maxX, maxY, maxZ] = b.max;
      return {
        origin: [8 - maxX, minY, minZ - 8],
        size: [maxX - minX, maxY - minY, maxZ - minZ],
      };
    }
    return {
      origin: Array.isArray(b?.origin) ? [...b.origin] : [],
      size: Array.isArray(b?.size) ? [...b.size] : [],
    };
  };
  props.collision_boxes = Array.isArray(over.collision_boxes)
    ? over.collision_boxes.map(normBox)
    : [];
  props.selection_box = over.selection_box ? normBox(over.selection_box) : null;
  return props;
}

export function makeModel(over = {}) {
  return {
    format_version: over.format_version || '1.12.0',
    identifier: over.identifier || 'geometry.custom_block',
    namespace: over.namespace || 'bbb',
    block_props: defaultBlockProps(over.block_props || {}),
    texture_width: over.texture_width || 16,
    texture_height: over.texture_height || 16,
    visible_bounds_width: over.visible_bounds_width ?? 2,
    visible_bounds_height: over.visible_bounds_height ?? 2.5,
    visible_bounds_offset: cloneVec(over.visible_bounds_offset || [0, 0.75, 0]),
    bones: Array.isArray(over.bones) ? over.bones : [makeBone({ cubes: [makeCube()] })],
  };
}

// Helper: cube whose every face maps the whole texture (a 16x16-friendly
// per-face mapping with default uv_sizes).
function fullFaceCube(over) {
  const cube = makeCube({ ...over, uv_mode: 'per-face' });
  cube.faces = {};
  for (const f of FACES) cube.faces[f] = { uv: [0, 0], uv_size: null, rotation: 0, material_instance: null };
  // Blockbench exports up/down faces flipped (origin at the far corner,
  // negative uv_size); match that convention for preset cubes.
  const [w, , d] = cube.size;
  cube.faces.up = { uv: [w, d], uv_size: [-w, -d], rotation: 0, material_instance: null };
  cube.faces.down = { uv: [w, d], uv_size: [-w, -d], rotation: 0, material_instance: null };
  return cube;
}

// Editor presets. Each returns a fresh model (safe to mutate).
export const PRESETS = {
  full() {
    return makeModel({
      identifier: 'geometry.full_block',
      bones: [makeBone({ cubes: [fullFaceCube({ name: 'cube', origin: [-8, 0, -8], size: [16, 16, 16] })] })],
    });
  },
  slab() {
    return makeModel({
      identifier: 'geometry.slab_block',
      bones: [makeBone({ cubes: [fullFaceCube({ name: 'slab', origin: [-8, 0, -8], size: [16, 8, 16] })] })],
    });
  },
  pillar() {
    return makeModel({
      identifier: 'geometry.pillar_block',
      texture_width: 16, texture_height: 16,
      bones: [makeBone({ cubes: [
        fullFaceCube({ name: 'shaft', origin: [-6, 2, -6], size: [12, 12, 12] }),
        fullFaceCube({ name: 'cap_top', origin: [-8, 14, -8], size: [16, 2, 16] }),
        fullFaceCube({ name: 'cap_bottom', origin: [-8, 0, -8], size: [16, 2, 16] }),
      ] })],
    });
  },
  stairs() {
    return makeModel({
      identifier: 'geometry.stairs_block',
      bones: [makeBone({ cubes: [
        fullFaceCube({ name: 'step_low', origin: [-8, 0, -8], size: [16, 6, 16] }),
        fullFaceCube({ name: 'step_mid', origin: [-8, 6, -4], size: [16, 6, 12] }),
        fullFaceCube({ name: 'step_high', origin: [-8, 12, 0], size: [16, 4, 8] }),
      ] })],
      // One collision box per step (arrays need format >= 1.26.0).
      block_props: { collision_boxes: [
        { origin: [-8, 0, -8], size: [16, 6, 16] },
        { origin: [-8, 6, -4], size: [16, 6, 12] },
        { origin: [-8, 12, 0], size: [16, 4, 8] },
      ] },
    });
  },
  crate() {
    // Showcase: box-UV body, corner posts, a per-face-UV lid and a rotated
    // handle cube rotating about an explicit pivot.
    return makeModel({
      identifier: 'geometry.crate_block',
      texture_width: 64, texture_height: 64,
      bones: [makeBone({ cubes: [
        makeCube({ name: 'body', origin: [-7, 1, -7], size: [14, 14, 14], uv: [0, 0] }),
        makeCube({ name: 'post_a', origin: [-8, 0, -8], size: [3, 16, 3], uv: [32, 0] }),
        makeCube({ name: 'post_b', origin: [5, 0, -8], size: [3, 16, 3], uv: [32, 0] }),
        makeCube({ name: 'post_c', origin: [-8, 0, 5], size: [3, 16, 3], uv: [32, 0] }),
        makeCube({ name: 'post_d', origin: [5, 0, 5], size: [3, 16, 3], uv: [32, 0] }),
        makeCube({
          name: 'lid', origin: [-8, 15, -8], size: [16, 1, 16], uv_mode: 'per-face',
          faces: {
            north: { uv: [0, 32], uv_size: [16, 1] }, south: { uv: [0, 33], uv_size: [16, 1] },
            east: { uv: [16, 32], uv_size: [16, 1] }, west: { uv: [16, 33], uv_size: [16, 1] },
            // Blockbench exports up/down with flipped (negative) uv_size.
            up: { uv: [48, 48], uv_size: [-16, -16] }, down: { uv: [64, 48], uv_size: [-16, -16] },
          },
        }),
        makeCube({
          name: 'handle', origin: [-2.5, 15, -1], size: [5, 1.5, 2],
          pivot: [0, 15.5, 0], rotation: [0, 0, 45], uv: [0, 48],
        }),
      ] })],
    });
  },
  cross() {
    // Two thin crossed plates (plant-like block). Thin cubes with per-face
    // picture on north/south/east/west.
    const plate = (name, origin, size) => makeCube({
      name, origin, size, uv_mode: 'per-face',
      faces: {
        north: { uv: [0, 0], uv_size: [16, 16] }, south: { uv: [0, 0], uv_size: [16, 16] },
        east: { uv: [0, 0], uv_size: [16, 16] }, west: { uv: [0, 0], uv_size: [16, 16] },
      },
    });
    return makeModel({
      identifier: 'geometry.cross_block',
      // Plant-like crossed plates need alpha-tested cutout, not opaque
      // (BBB_RECHECK item 5).
      block_props: { render_method: 'alpha_test' },
      bones: [makeBone({ cubes: [
        plate('plate_x', [-0.5, 0, -8], [1, 16, 16]),
        plate('plate_z', [-8, 0, -0.5], [16, 16, 1]),
      ] })],
    });
  },
};

export function presetNames() { return Object.keys(PRESETS); }

// ------------------------------------------------------------- UV maths ---

// Default uv_size (texels) for a face of a cube of the given size.
export function defaultFaceUvSize(size, face) {
  const [w, h, d] = size;
  if (face === 'north' || face === 'south') return [w, h];
  if (face === 'east' || face === 'west') return [d, h];
  return [w, d]; // up / down
}

// Classic Minecraft box-UV unfolding rects for a cube of `size` at box-UV
// offset `uv`. Layout rows: [up | down] on top, [west|north|east|south].
export function boxUvRects(size, uv) {
  const [w, h, d] = size;
  const [x, y] = uv;
  return {
    up:    { uv: [x + d, y], uv_size: [w, d] },
    down:  { uv: [x + d + w, y], uv_size: [w, d] },
    west:  { uv: [x, y + d], uv_size: [d, h] },
    north: { uv: [x + d, y + d], uv_size: [w, h] },
    east:  { uv: [x + d + w, y + d], uv_size: [d, h] },
    south: { uv: [x + 2 * d + w, y + d], uv_size: [w, h] },
  };
}

// Resolve the effective UV rect (texels) for one face of a cube.
// Returns null when per-face mode omits the face (face is not drawn).
export function resolveFaceUv(cube, face) {
  if (cube.uv_mode === 'per-face') {
    const f = cube.faces && cube.faces[face];
    if (!f) return null;
    const uv_size = f.uv_size ? cloneVec(f.uv_size) : defaultFaceUvSize(cube.size, face);
    return { uv: cloneVec(f.uv || [0, 0]), uv_size, rotation: f.rotation || 0, material_instance: f.material_instance || null };
  }
  const r = boxUvRects(cube.size, cube.uv || [0, 0])[face];
  return { uv: r.uv, uv_size: r.uv_size, rotation: 0, material_instance: null };
}

// Axis-aligned face corners (before any rotation/inflate application by the
// caller via effectiveOrigin/effectiveSize), ordered P00,P10,P11,P01 so that
// (u,v) = (0,0),(1,0),(1,1),(0,1) reads correctly from outside the face.
export function faceCorners(origin, size, face) {
  const [ox, oy, oz] = origin;
  const [w, h, d] = size;
  const x1 = ox + w, y1 = oy + h, z1 = oz + d;
  switch (face) {
    case 'north': return [[x1, y1, oz], [ox, y1, oz], [ox, oy, oz], [x1, oy, oz]];
    case 'south': return [[ox, y1, z1], [x1, y1, z1], [x1, oy, z1], [ox, oy, z1]];
    case 'east':  return [[x1, y1, z1], [x1, y1, oz], [x1, oy, oz], [x1, oy, z1]];
    case 'west':  return [[ox, y1, oz], [ox, y1, z1], [ox, oy, z1], [ox, oy, oz]];
    case 'up':    return [[ox, y1, z1], [x1, y1, z1], [x1, y1, oz], [ox, y1, oz]];
    case 'down':  return [[x1, oy, z1], [ox, oy, z1], [ox, oy, oz], [x1, oy, oz]];
    default: return [];
  }
}

export function effectiveOrigin(cube) {
  const i = cube.inflate || 0;
  return [cube.origin[0] - i, cube.origin[1] - i, cube.origin[2] - i];
}
export function effectiveSize(cube) {
  const i = cube.inflate || 0;
  return [cube.size[0] + 2 * i, cube.size[1] + 2 * i, cube.size[2] + 2 * i];
}

// ---------------------------------------------------------------- bones ---

export function boneMap(model) {
  const m = new Map();
  for (const b of model.bones) m.set(b.name, b);
  return m;
}

// World transform of a point through a bone + ancestor chain.
export function boneChain(model, boneName, point) {
  const byName = boneMap(model);
  const chain = [];
  let cur = byName.get(boneName);
  const guard = new Set();
  while (cur && !guard.has(cur.name)) {
    guard.add(cur.name);
    chain.unshift(cur);
    cur = cur.parent ? byName.get(cur.parent) : null;
  }
  let p = point;
  for (const b of chain) {
    const rot = b.rotation || [0, 0, 0];
    if (rot[0] || rot[1] || rot[2]) {
      p = add(b.pivot || [0, 0, 0], rotateVec(sub(p, b.pivot || [0, 0, 0]), rot));
    }
  }
  return p;
}

// Transform a cube-local point to model space (cube rotation, then bones).
export function cubePoint(model, bone, cube, p) {
  let q = p;
  const rot = cube.rotation || [0, 0, 0];
  if (rot[0] || rot[1] || rot[2]) {
    const pivot = cube.pivot || [
      cube.origin[0] + cube.size[0] / 2,
      cube.origin[1] + cube.size[1] / 2,
      cube.origin[2] + cube.size[2] / 2,
    ];
    q = add(pivot, rotateVec(sub(q, pivot), rot));
  }
  return boneChain(model, bone.name, q);
}

// All renderable faces with world-space corners + resolved UV rects.
export function collectFaces(model) {
  const out = [];
  for (const bone of model.bones) {
    if (bone.visible === false) continue;
    for (const cube of bone.cubes || []) {
      if (cube.visible === false) continue;
      const eo = effectiveOrigin(cube);
      const es = effectiveSize(cube);
      for (const face of FACES) {
        const uv = resolveFaceUv(cube, face);
        if (!uv) continue;
        const corners = faceCorners(eo, es, face).map((p) => cubePoint(model, bone, cube, p));
        out.push({ bone: bone.name, cube: cube.name, face, corners, uvRect: uv });
      }
    }
  }
  return out;
}

export function cubeBounds(model, bone, cube) {
  const eo = effectiveOrigin(cube);
  const es = effectiveSize(cube);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const face of FACES) {
    for (const p of faceCorners(eo, es, face)) {
      const q = cubePoint(model, bone, cube, p);
      for (let i = 0; i < 3; i++) {
        if (q[i] < min[i]) min[i] = q[i];
        if (q[i] > max[i]) max[i] = q[i];
      }
    }
  }
  return { min, max };
}

export function computeBounds(model) {
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  let found = false;
  for (const bone of model.bones) {
    for (const cube of bone.cubes || []) {
      const b = cubeBounds(model, bone, cube);
      found = true;
      for (let i = 0; i < 3; i++) {
        if (b.min[i] < min[i]) min[i] = b.min[i];
        if (b.max[i] > max[i]) max[i] = b.max[i];
      }
    }
  }
  return found ? { min, max } : null;
}

export function modelSummary(model) {
  let cubes = 0, faces = 0;
  for (const b of model.bones) {
    cubes += (b.cubes || []).length;
  }
  faces = collectFaces(model).length;
  return {
    identifier: model.identifier,
    bones: model.bones.length,
    cubes,
    faces,
    texture_width: model.texture_width,
    texture_height: model.texture_height,
    bounds: computeBounds(model),
  };
}

// ------------------------------------------------------------ validation ---

const IDENT_RE = /^geometry\.[a-z0-9_.\-]+$/;

function isFiniteVec(v, n) {
  return Array.isArray(v) && v.length >= n && v.slice(0, n).every((x) => typeof x === 'number' && Number.isFinite(x));
}

export function validateModel(model) {
  const issues = [];
  const err = (code, message, path) => issues.push({ level: 'error', code, message, path });
  const warn = (code, message, path) => issues.push({ level: 'warning', code, message, path });

  if (!model || typeof model !== 'object') {
    err('BBB000', 'model is not an object', '$');
    return issues;
  }
  if (!model.identifier || !IDENT_RE.test(model.identifier)) {
    err('BBB001', `identifier "${model.identifier || ''}" must look like "geometry.<name>" (lowercase letters, digits, _ . -)`, '$.identifier');
  }
  const blockNs = model.namespace ?? 'bbb';
  if (blockNs === 'minecraft' || !/^[a-z][a-z0-9_]*$/.test(blockNs)) {
    err('BBB026', `namespace "${blockNs}" is invalid for a custom block (use e.g. "bbb"; "minecraft" is reserved for vanilla blocks)`, '$.namespace');
  }
  const category = model.block_props?.category ?? 'construction';
  if (!['construction', 'nature', 'equipment', 'items', 'none'].includes(category)) {
    err('BBB027', `block menu category "${category}" is invalid (construction, nature, equipment, items or none)`, '$.block_props.category');
  }
  const rotOffset = model.block_props?.placement_rotation_offset ?? 0;
  if (![0, 90, 180, 270].includes(rotOffset)) {
    err('BBB035', `placement_rotation_offset "${rotOffset}" is invalid (0, 90, 180 or 270)`, '$.block_props.placement_rotation_offset');
  }
  {
    const rm = model.block_props?.render_method ?? 'opaque';
    if (!RENDER_METHODS.includes(rm)) {
      err('BBB029', `render_method "${rm}" is invalid (opaque, alpha_test, alpha_test_single_sided, blend, double_sided, blend_to_opaque, alpha_test_single_sided_to_opaque)`, '$.block_props.render_method');
    }
    for (const name of collectMaterialInstances(model)) {
      if (!/^[a-z][a-z0-9_]*$/.test(name)) {
        err('BBB028', `material instance name "${name}" is invalid (lowercase letters, digits, underscore; starting with a letter)`, '$.bones');
      }
    }
  }
  {
    const p = model.block_props || {};
    const badNum = (v, label, allowZero = true) => {
      if (v == null) return;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (!allowZero && v === 0)) {
        err('BBB030', `${label} "${v}" is invalid (must be a number >= 0)`, '$.block_props');
      }
    };
    badNum(p.destroy_time, 'destroy_time');
    badNum(p.explosion_resistance, 'explosion_resistance');
    badNum(p.friction, 'friction');
    for (const [v, label] of [[p.flammable_catch, 'flammable_catch'], [p.flammable_destroy, 'flammable_destroy']]) {
      if (v != null && (!Number.isInteger(v) || v < 0 || v > 100)) {
        err('BBB030', `${label} "${v}" is invalid (integer 0..100)`, '$.block_props');
      }
    }
    for (const [v, label] of [[p.light_emission, 'light_emission'], [p.light_dampening, 'light_dampening']]) {
      if (v != null && (!Number.isInteger(v) || v < 0 || v > 15)) {
        err('BBB031', `${label} "${v}" is invalid (integer 0..15)`, '$.block_props');
      }
    }
    if (p.map_color && !/^#[0-9a-fA-F]{6}$/.test(p.map_color)) {
      err('BBB032', `map_color "${p.map_color}" must look like "#RRGGBB"`, '$.block_props.map_color');
    }
  }
  {
    const r = model.block_props?.recipe;
    if (r?.enabled) {
      if (!/^[a-z][a-z0-9_]*:[a-z0-9_./-]+$/.test(r.ingredient || '')) {
        err('BBB033', `recipe ingredient "${r.ingredient || ''}" must be a namespaced item id like "minecraft:stone"`, '$.block_props.recipe.ingredient');
      }
      if (!Number.isInteger(r.count) || r.count < 1 || r.count > 64) {
        err('BBB033', `recipe count "${r.count}" is invalid (integer 1..64)`, '$.block_props.recipe.count');
      }
      if (!(r.shape in RECIPE_SHAPES)) {
        err('BBB033', `recipe shape "${r.shape}" is invalid (${Object.keys(RECIPE_SHAPES).join(', ')})`, '$.block_props.recipe.shape');
      }
      if (!['ingredient', 'always', 'none'].includes(r.unlock ?? 'ingredient')) {
        err('BBB033', `recipe unlock "${r.unlock}" is invalid (ingredient, always or none)`, '$.block_props.recipe.unlock');
      }
    }
  }
  {
    const p = model.block_props || {};
    const finiteVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
    const checkBox = (box, label, min, max, path) => {
      if (!box || !finiteVec3(box.origin) || !finiteVec3(box.size)) {
        err('BBB034', `${label} must have finite origin[3] and size[3] arrays`, path);
        return;
      }
      for (let i = 0; i < 3; i++) {
        if (box.origin[i] < min[i] || box.origin[i] > max[i]) {
          err('BBB034', `${label} origin[${i}]=${box.origin[i]} is outside [${min[i]}..${max[i]}]`, path);
          return;
        }
        if (box.size[i] < 0) {
          err('BBB034', `${label} size[${i}]=${box.size[i]} must not be negative`, path);
          return;
        }
        if (box.origin[i] + box.size[i] > max[i]) {
          err('BBB034', `${label} origin[${i}]+size[${i}]=${box.origin[i] + box.size[i]} exceeds ${max[i]}`, path);
          return;
        }
      }
    };
    if (p.selection_box != null) {
      checkBox(p.selection_box, 'selection_box', [-8, 0, -8], [8, 16, 8], '$.block_props.selection_box');
    }
    if (p.collision_boxes != null) {
      if (!Array.isArray(p.collision_boxes)) {
        err('BBB034', 'collision_boxes must be an array of {origin,size} boxes', '$.block_props.collision_boxes');
      } else {
        if (p.collision_boxes.length > 16) {
          err('BBB034', `collision_boxes has ${p.collision_boxes.length} boxes; export at most 16 collision boxes`, '$.block_props.collision_boxes');
        }
        p.collision_boxes.forEach((b, i) => {
          checkBox(b, `collision_boxes[${i}]`, [-8, 0, -8], [8, 24, 8], `$.block_props.collision_boxes[${i}]`);
        });
      }
    }
  }
  if (!['1.12.0', '1.14.0', '1.16.0', '1.26.0', '1.26.70'].includes(model.format_version)) {
    warn('BBB002', `format_version "${model.format_version}" is not a known Bedrock geometry version (1.12.0 recommended for blocks)`, '$.format_version');
  }
  const texW = model.texture_width, texH = model.texture_height;
  if (!(texW > 0) || !(texH > 0)) {
    err('BBB003', 'texture_width/texture_height must be positive', '$.texture_width');
  }
  if (!Array.isArray(model.bones) || model.bones.length === 0) {
    err('BBB004', 'geometry has no bones', '$.bones');
    return issues;
  }

  const names = new Set();
  let totalCubes = 0;
  model.bones.forEach((bone, bi) => {
    const bp = `$.bones[${bi}]`;
    if (!bone.name) err('BBB005', 'bone is missing a name', `${bp}.name`);
    else if (names.has(bone.name)) err('BBB006', `duplicate bone name "${bone.name}"`, `${bp}.name`);
    names.add(bone.name);
    if (bone.parent != null && bone.parent === bone.name) {
      err('BBB007', `bone "${bone.name}" is its own parent`, `${bp}.parent`);
    }
    if (!isFiniteVec(bone.pivot || [0, 0, 0], 3)) err('BBB008', `bone "${bone.name}" pivot must be [x,y,z] numbers`, `${bp}.pivot`);
    (bone.cubes || []).forEach((cube, ci) => {
      totalCubes += 1;
      const cp = `${bp}.cubes[${ci}]`;
      if (!isFiniteVec(cube.origin, 3) || !isFiniteVec(cube.size, 3)) {
        err('BBB010', `cube "${cube.name}" origin/size must be [x,y,z] numbers`, cp);
        return;
      }
      if (cube.size.some((s) => !(s > 0))) {
        err('BBB011', `cube "${cube.name}" size must be > 0 on every axis (got ${cube.size.join(', ')})`, `${cp}.size`);
      }
      const rot = cube.rotation || [0, 0, 0];
      if (!isFiniteVec(rot, 3)) err('BBB012', `cube "${cube.name}" rotation must be [x,y,z] degrees`, `${cp}.rotation`);
      else if (rot.some((r) => Math.abs(r) > 45)) {
        warn('BBB013', `cube "${cube.name}" rotation exceeds 45° on an axis; Bedrock may cull faces unexpectedly`, `${cp}.rotation`);
      }
      for (const face of FACES) {
        const r = resolveFaceUv(cube, face);
        if (!r) {
          // Omitted up/down faces are the standard open-ended plate
          // construction (e.g. the cross preset's thin plates) — silent.
          // Omitted side faces still warn BBB014: usually a mapping slip.
          if (cube.uv_mode === 'per-face' && face !== 'up' && face !== 'down') warn('BBB014', `cube "${cube.name}" omits face "${face}"; it will not be drawn`, `${cp}.uv.${face}`);
          continue;
        }
        if (r.rotation && ((r.rotation % 90) + 90) % 90 !== 0) {
          warn('BBB023', `cube "${cube.name}" face "${face}" uv_rotation ${r.rotation} is not a multiple of 90`, `${cp}.uv.${face}`);
        }
        if (r.uv_size[0] === 0 || r.uv_size[1] === 0) {
          err('BBB015', `cube "${cube.name}" face "${face}" uv_size must not be zero`, `${cp}.uv.${face}`);
        }
        if (texW > 0 && texH > 0) {
          const u1 = Math.min(r.uv[0], r.uv[0] + r.uv_size[0]);
          const u2 = Math.max(r.uv[0], r.uv[0] + r.uv_size[0]);
          const v1 = Math.min(r.uv[1], r.uv[1] + r.uv_size[1]);
          const v2 = Math.max(r.uv[1], r.uv[1] + r.uv_size[1]);
          if (u1 < 0 || v1 < 0 || u2 > texW || v2 > texH) {
            warn('BBB016', `cube "${cube.name}" face "${face}" UV [${r.uv}] size ${r.uv_size} exceeds texture ${texW}x${texH}`, `${cp}.uv.${face}`);
          }
        }
      }
    });
  });

  // Parent references / cycles.
  const byName = boneMap(model);
  for (const bone of model.bones) {
    if (bone.parent != null && !byName.has(bone.parent)) {
      err('BBB017', `bone "${bone.name}" parent "${bone.parent}" does not exist`, `$.bones.${bone.name}.parent`);
    }
  }
  for (const bone of model.bones) {
    const seen = new Set([bone.name]);
    let cur = bone.parent ? byName.get(bone.parent) : null;
    while (cur) {
      if (seen.has(cur.name)) { err('BBB018', `bone parent cycle involving "${bone.name}"`, '$.bones'); break; }
      seen.add(cur.name);
      cur = cur.parent ? byName.get(cur.parent) : null;
    }
    if ((bone.cubes || []).length === 0) {
      const hasChild = model.bones.some((b) => b.parent === bone.name);
      if (!hasChild) warn('BBB019', `bone "${bone.name}" has no cubes and no children`, `$.bones.${bone.name}`);
    }
  }

  if (totalCubes === 0) err('BBB020', 'geometry has no cubes', '$.bones');

  const bounds = computeBounds(model);
  if (bounds) {
    const { min, max } = bounds;
    // Blockbench's Bedrock Block size limiter: the model must fit a
    // 30x30x30 box whose centre may be off-centre by at most 7 units from
    // the block centre (0, 8, 0). That constrains the 30-box, NOT the
    // model's own centre: shifting the box by 7 reaches x/z in [-22, 22]
    // and y in [-14, 30], so any part of the model outside that envelope
    // can never fit, whatever its span (BBB024). Any model inside the
    // envelope with span <= 30 fits some legal placement of the box.
    const span = [0, 1, 2].map((i) => max[i] - min[i]);
    if (span.some((v) => v > 30)) {
      warn('BBB021', `model span ${span.map((v) => +v.toFixed(1)).join('x')} exceeds Blockbench's 30-unit Bedrock Block size limit`, '$.bones');
    }
    const limitMin = [-22, -14, -22], limitMax = [22, 30, 22];
    const axisNames = ['x', 'y', 'z'];
    const outside = [];
    for (let i = 0; i < 3; i++) {
      if (min[i] < limitMin[i]) outside.push(`${axisNames[i]} min ${+min[i].toFixed(1)} < ${limitMin[i]}`);
      if (max[i] > limitMax[i]) outside.push(`${axisNames[i]} max ${+max[i].toFixed(1)} > ${limitMax[i]}`);
    }
    if (outside.length) {
      warn('BBB024', `model extends outside the oversized-block envelope (x/z -22..22, y -14..30): ${outside.join('; ')}`, '$.bones');
    }
    // Microsoft oversized custom blocks rule 3: at least 1 unit on each
    // axis must lie inside the base 16x16x16 block (x/z -8..8, y 0..16),
    // and at least one single cube must achieve that (the whole-model
    // AABB would let two cubes on opposite sides of an empty centre pass).
    const baseMin = [-8, 0, -8], baseMax = [8, 16, 8];
    let anchored = false;
    for (const bone of model.bones) {
      for (const cube of bone.cubes || []) {
        const b = cubeBounds(model, bone, cube);
        const okAxis = [0, 1, 2].every((i) => Math.min(b.max[i], baseMax[i]) - Math.max(b.min[i], baseMin[i]) >= 1);
        if (okAxis) anchored = true;
      }
    }
    if (!anchored) {
      warn('BBB025', 'no cube has at least 1 unit inside the base 16x16x16 block on every axis; Microsoft requires at least 1 unit inside on every axis', '$.bones');
    }
    // Visible bounds, using Blockbench's calculateVisibleBox maths
    // (bounds shifted by +8, as in upstream).
    const smin = min.map((v) => v + 8), smax = max.map((v) => v + 8);
    const radius = Math.max(smax[0], smax[2], -smin[0], -smin[2]);
    const needW = Math.ceil((radius * 2) / 16);
    const needYMin = Math.floor(min[1] / 16), needYMax = Math.ceil(max[1] / 16);
    const uW = model.visible_bounds_width ?? 0, uH = model.visible_bounds_height ?? 0;
    const uOff = (model.visible_bounds_offset || [0, 0, 0])[1] || 0;
    if (uW < needW || uOff - uH / 2 > needYMin || uOff + uH / 2 < needYMax) {
      warn('BBB022', `visible_bounds ${uW}x${uH} (offset y ${uOff}) may clip the model (needs width ${needW}, y range ${needYMin}..${needYMax}); export auto-expands these`, '$.visible_bounds');
    }
  }
  return issues;
}

// ------------------------------------------------------- import / export ---

function numVec(v, fallback) {
  const n = fallback.length;
  if (Array.isArray(v)) {
    return Array.from({ length: n }, (_, i) => (typeof v[i] === 'number' && Number.isFinite(v[i]) ? v[i] : fallback[i] ?? 0));
  }
  return cloneVec(fallback);
}

export function importGeometry(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('geometry file must be a JSON object');
  const list = json['minecraft:geometry'];
  if (!Array.isArray(list) || list.length === 0) throw new Error('no "minecraft:geometry" array found');
  const warnings = [];
  if (list.length > 1) {
    warnings.push(`geometry file contains ${list.length} geometries; only the first was imported`);
  }
  const g = list[0];
  if (!g || typeof g !== 'object' || Array.isArray(g)) throw new Error('"minecraft:geometry[0]" must be an object');
  const desc = (g.description && typeof g.description === 'object' && !Array.isArray(g.description)) ? g.description : {};
  if (g.bones !== undefined && !Array.isArray(g.bones)) throw new Error('geometry "bones" must be an array');
  if (!Array.isArray(g.bones) || g.bones.length === 0) warnings.push('geometry has no bones');
  // Strict vec3 for file import: a present-but-malformed vector is a
  // file error, never a silent substitution. Cube "size" is required.
  const strictVec3 = (v, fallback, label) => {
    if (v === undefined) return [...fallback];
    if (!Array.isArray(v) || v.length !== 3 || v.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
      throw new Error(`${label} must be an array of three numbers`);
    }
    return [...v];
  };
  const bones = (g.bones || []).map((b, bi) => {
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error(`bones[${bi}] must be an object`);
    if (b.cubes !== undefined && !Array.isArray(b.cubes)) throw new Error(`bones[${bi}].cubes must be an array`);
    const boneMirror = b.mirror === true;
    const boneInflate = typeof b.inflate === 'number' ? b.inflate : 0;
    // Bone names: absent -> fallback; non-string -> fallback + warning
    // (mirrors the Rust importer, which substitutes the same way);
    // an empty string stays empty so BBB005 fires in both engines.
    let boneName = b.name;
    if (boneName === undefined) boneName = `bone${bi}`;
    else if (typeof boneName !== 'string') {
      warnings.push(`bones[${bi}] name must be a string; renamed to "bone${bi}"`);
      boneName = `bone${bi}`;
    }
    const bone = makeBone({
      name: boneName,
      parent: b.parent || null,
      mirror: boneMirror,
      pivot: strictVec3(b.pivot, [0, 0, 0], `bones[${bi}].pivot`),
      rotation: strictVec3(b.rotation, [0, 0, 0], `bones[${bi}].rotation`),
    });
    bone.cubes = (b.cubes || []).map((c, ci) => {
      if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error(`bones[${bi}].cubes[${ci}] must be an object`);
      if (c.size === undefined) throw new Error(`bones[${bi}].cubes[${ci}] is missing the required "size"`);
      const cube = makeCube({
        name: `cube${ci + 1}`,
        origin: strictVec3(c.origin, [0, 0, 0], `bones[${bi}].cubes[${ci}].origin`),
        size: strictVec3(c.size, [1, 1, 1], `bones[${bi}].cubes[${ci}].size`),
        pivot: c.pivot ? strictVec3(c.pivot, [0, 0, 0], `bones[${bi}].cubes[${ci}].pivot`) : null,
        rotation: strictVec3(c.rotation, [0, 0, 0], `bones[${bi}].cubes[${ci}].rotation`),
        inflate: typeof c.inflate === 'number' ? c.inflate : boneInflate,
        mirror: c.mirror !== undefined ? !!c.mirror : boneMirror,
      });
      if (c.uv && typeof c.uv === 'object' && !Array.isArray(c.uv)) {
        cube.uv_mode = 'per-face';
        cube.faces = {};
        // Strict per-face entries (mirrors Rust import_geometry): a
        // malformed uv/uv_size/uv_rotation/material_instance is a
        // file error, never a silent substitution or a value that
        // only one engine's validator catches.
        const strictVec2 = (v, fallback, label) => {
          if (v === undefined) return [...fallback];
          if (!Array.isArray(v) || v.length !== 2 || v.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
            throw new Error(`${label} must be an array of two numbers`);
          }
          return [...v];
        };
        for (const f of FACES) {
          const fv = c.uv[f];
          if (fv === undefined || fv === null) continue;
          const fl = `bones[${bi}].cubes[${ci}].uv.${f}`;
          if (typeof fv !== 'object' || Array.isArray(fv)) throw new Error(`${fl} must be an object`);
          if (fv.uv_rotation !== undefined && fv.uv_rotation !== null
            && (typeof fv.uv_rotation !== 'number' || !Number.isFinite(fv.uv_rotation))) {
            throw new Error(`${fl}.uv_rotation must be a number`);
          }
          if (fv.material_instance !== undefined && fv.material_instance !== null
            && typeof fv.material_instance !== 'string') {
            throw new Error(`${fl}.material_instance must be a string`);
          }
          cube.faces[f] = {
            uv: strictVec2(fv.uv, [0, 0], `${fl}.uv`),
            uv_size: (fv.uv_size === undefined || fv.uv_size === null)
              ? null
              : strictVec2(fv.uv_size, defaultFaceUvSize(cube.size, f), `${fl}.uv_size`),
            rotation: fv.uv_rotation || 0,
            material_instance: fv.material_instance || null,
          };
        }
      } else if (Array.isArray(c.uv)) {
        cube.uv = numVec(c.uv, [0, 0]).slice(0, 2);
      }
      return cube;
    });
    return bone;
  });
  const model = makeModel({
    format_version: json.format_version || '1.12.0',
    identifier: desc.identifier || 'geometry.custom_block',
    texture_width: desc.texture_width || 16,
    texture_height: desc.texture_height || 16,
    visible_bounds_width: desc.visible_bounds_width ?? 2,
    visible_bounds_height: desc.visible_bounds_height ?? 2.5,
    visible_bounds_offset: numVec(desc.visible_bounds_offset, [0, 0.75, 0]),
    bones,
  });
  if (warnings.length) model.importWarnings = warnings;
  return model;
}

function cleanNum(n) {
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n * 10000) / 10000;
  return Object.is(r, -0) ? 0 : r;
}
const cleanVec = (v) => v.map(cleanNum);

// Blockbench's calculateVisibleBox: expands (never shrinks) the user's
// visible bounds so the exported box covers the whole model. Bounds are
// shifted by +8 exactly as upstream does.
export function autoVisibleBounds(model) {
  const userW = model.visible_bounds_width ?? 0;
  const userH = model.visible_bounds_height ?? 0;
  const userOff = (model.visible_bounds_offset || [0, 0, 0])[1] || 0;
  const bounds = computeBounds(model);
  if (!bounds) return { width: userW, height: userH, offsetY: userOff };
  const { min, max } = bounds;
  const smin = min.map((v) => v + 8), smax = max.map((v) => v + 8);
  const radius = Math.max(smax[0], smax[2], -smin[0], -smin[2]);
  const width = Math.max(Math.ceil((radius * 2) / 16), userW);
  let yMin = Math.min(Math.floor(smin[1] / 16), userOff - userH / 2);
  let yMax = Math.max(Math.ceil(smax[1] / 16), userOff + userH / 2);
  if (!Number.isFinite(yMin)) yMin = 0;
  if (!Number.isFinite(yMax)) yMax = 0;
  return { width, height: yMax - yMin, offsetY: (yMax + yMin) / 2 };
}

export function exportGeometry(model, formatVersion) {
  const vb = autoVisibleBounds(model);
  const bones = model.bones.map((b) => {
    const bone = { name: b.name };
    if (b.parent) bone.parent = b.parent;
    if (b.mirror) bone.mirror = true;
    bone.pivot = cleanVec(b.pivot || [0, 0, 0]);
    const rot = cleanVec(b.rotation || [0, 0, 0]);
    if (rot.some((v) => v !== 0)) bone.rotation = rot;
    bone.cubes = (b.cubes || []).map((c) => {
      const cube = {
        origin: cleanVec(c.origin),
        size: cleanVec(c.size),
      };
      const crot = cleanVec(c.rotation || [0, 0, 0]);
      if (crot.some((v) => v !== 0)) {
        cube.pivot = cleanVec(c.pivot || [
          c.origin[0] + c.size[0] / 2, c.origin[1] + c.size[1] / 2, c.origin[2] + c.size[2] / 2,
        ]);
        cube.rotation = crot;
      }
      if (c.inflate) cube.inflate = cleanNum(c.inflate);
      if (!!c.mirror !== !!b.mirror) cube.mirror = !!c.mirror;
      if (c.uv_mode === 'per-face' && c.faces) {
        const uv = {};
        for (const f of FACES) {
          if (c.faces[f]) {
            uv[f] = { uv: cleanVec(c.faces[f].uv || [0, 0]) };
            if (c.faces[f].uv_size) uv[f].uv_size = cleanVec(c.faces[f].uv_size);
            if (c.faces[f].rotation) uv[f].uv_rotation = cleanNum(c.faces[f].rotation);
            if (c.faces[f].material_instance) uv[f].material_instance = c.faces[f].material_instance;
          }
        }
        cube.uv = uv;
      } else {
        cube.uv = cleanVec((c.uv || [0, 0]).slice(0, 2));
      }
      return cube;
    });
    return bone;
  });
  return {
    format_version: formatVersion || model.format_version || '1.12.0',
    'minecraft:geometry': [{
      description: {
        identifier: model.identifier,
        texture_width: model.texture_width,
        texture_height: model.texture_height,
        visible_bounds_width: vb.width,
        visible_bounds_height: vb.height,
        visible_bounds_offset: [0, vb.offsetY, cleanVec(model.visible_bounds_offset || [0, 0, 0])[2]],
      },
      bones,
    }],
  };
}

// RP-side snippets: legacy blocks.json entry + modern (1.21.50+) block
// definition referencing the geometry identifier.
// Collision/selection box derived from the model bounds, clamped to the
// block volume [-8,0,-8]..[8,16,8] (Blockbench generates these from its
// BoundingBox elements; BBB derives a single box from the geometry).
export function blockBox(model) {
  const lo = [-8, 0, -8], hi = [8, 16, 8];
  const b = computeBounds(model);
  let origin = [...lo], size = [16, 16, 16];
  if (b) {
    const mn = b.min.map((v, i) => Math.max(v, lo[i]));
    const mx = b.max.map((v, i) => Math.min(v, hi[i]));
    origin = mn.map(cleanNum);
    size = mn.map((v, i) => cleanNum(Math.max(0, mx[i] - v)));
  }
  return { origin, size };
}

/// Render methods allowed by minecraft:material_instances (MS reference).
/// All instances of a block must share one render method (MS sushi tutorial).
export const RENDER_METHODS = ['opaque', 'alpha_test', 'alpha_test_single_sided', 'blend', 'double_sided', 'blend_to_opaque', 'alpha_test_single_sided_to_opaque'];

/// Distinct per-face material_instance names used by the model's faces,
/// in first-seen order (bones -> cubes -> faces).
export function collectMaterialInstances(model) {
  const seen = new Set();
  const out = [];
  for (const bone of model.bones || []) {
    for (const cube of bone.cubes || []) {
      if (!cube.faces) continue;
      for (const f of FACES) {
        const name = cube.faces[f]?.material_instance;
        if (name && !seen.has(name)) { seen.add(name); out.push(name); }
      }
    }
  }
  return out;
}

/// Crafting pattern rows per shape preset ('A' = the recipe ingredient).
export const RECIPE_SHAPES = {
  full: ['AAA', 'AAA', 'AAA'],
  slab: ['   ', '   ', 'AAA'],
  pillar: [' A ', ' A ', ' A '],
  ring: ['AAA', 'A A', 'AAA'],
};

function buildRecipe(identifier, props, opts = {}) {
  const r = props.recipe || {};
  const ingredient = opts.recipeIngredient || r.ingredient || 'minecraft:stone';
  const count = Math.max(1, Math.min(64, Math.floor(r.count ?? 1) || 1));
  const pattern = RECIPE_SHAPES[r.shape] || RECIPE_SHAPES.full;
  // Recipe-book unlock (MS recipe docs, format 1.20.10+): unlock the recipe
  // when the player obtains the ingredient, always, or never (omit the
  // unlock field). Default 'ingredient' ties the unlock to the first key
  // item, so a new block is discoverable exactly when its material is.
  const unlockMode = opts.recipeUnlock || r.unlock || 'ingredient';
  const shaped = {
    description: { identifier },
    tags: ['crafting_table'],
    pattern: [...pattern],
    key: { A: { item: ingredient } },
    result: { item: identifier, count },
  };
  if (unlockMode === 'ingredient') {
    shaped.unlock = [{ item: ingredient }];
  } else if (unlockMode === 'always') {
    shaped.unlock = [{ context: 'AlwaysUnlocked' }];
  }
  return {
    format_version: '1.20.10',
    'minecraft:recipe_shaped': shaped,
  };
}

export function recipeSnippet(model, opts = {}) {
  return buildRecipe(exportSnippets(model, opts).identifier, model.block_props || {}, opts);
}

// Semver helpers for format_version comparisons (block definition
// versions: 1.21.50 baseline, 1.26.0 collision arrays, 1.26.70 min/max).
export function parseSemver(v) {
  if (typeof v !== 'string') return null;
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
export function cmpSemver(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

export function exportSnippets(model, opts = {}) {
  const short = (model.identifier || 'geometry.custom_block').replace(/^geometry\./, '');
  const namespace = opts.namespace || model.namespace || 'bbb';
  if (namespace === 'minecraft') {
    throw new Error('custom block namespace must not be "minecraft" (reserved for vanilla blocks); choose your own, e.g. "bbb"');
  }
  if (!/^[a-z][a-z0-9_]*$/.test(namespace)) {
    throw new Error(`invalid block namespace "${namespace}" (lowercase letters, digits, underscore; starting with a letter)`);
  }
  const identifier = `${namespace}:${short}`;
  const textureName = opts.texture || short;
  const props = model.block_props || {};
  // Sound group lives in RP blocks.json (the minecraft:sound component
  // needs format_version >= 1.26.20; blocks.json is its documented equal).
  const sound = opts.sound || props.sound || 'stone';
  const description = { identifier };
  {
    const category = props.category ?? 'construction';
    if (category && category !== 'none') {
      const menu = { category };
      if (props.group) menu.group = props.group;
      if (props.hidden_in_commands) menu.is_hidden_in_commands = true;
      description.menu_category = menu;
    }
  }
  const box = blockBox(model);
  const cloneBox = (b) => ({
    origin: Array.isArray(b?.origin) ? [...b.origin] : [],
    size: Array.isArray(b?.size) ? [...b.size] : [],
  });
  const collisionBoxes = Array.isArray(props.collision_boxes) && props.collision_boxes.length
    ? props.collision_boxes.map(cloneBox)
    : [cloneBox(box)];
  const selectionBox = props.selection_box ? cloneBox(props.selection_box) : cloneBox(box);
  // Version facts (MS Learn collision_box docs + 1.21.130 changelog):
  // collision_box arrays and Y up to 24 needed format 1.21.130 *with*
  // the Upcoming Creator Features experiment; from 1.26.0 they are
  // released without the experiment (origin/size still accepted).
  // From 1.26.60 single box objects are rejected — the value must
  // always be an array. From 1.26.70 {min, max} is the documented
  // representation (emitted when the model targets >= 1.26.70).
  // Selection box stays {origin, size} at every version.
  const needsModernCollision = collisionBoxes.length > 1
    || collisionBoxes.some((b) => (b.origin[1] || 0) + (b.size[1] || 0) > 16);
  const modelFv = parseSemver(model.format_version);
  const useMinMaxCollision = modelFv !== null && cmpSemver(modelFv, [1, 26, 70]) >= 0;
  const useArrayCollision = modelFv !== null && cmpSemver(modelFv, [1, 26, 60]) >= 0;
  let blockFormatVersion = '1.21.50';
  if (useMinMaxCollision) blockFormatVersion = model.format_version;
  else if (needsModernCollision) {
    blockFormatVersion = (modelFv !== null && cmpSemver(modelFv, [1, 26, 0]) >= 0)
      ? model.format_version
      : '1.26.0';
  }
  // origin/size (centre-based, X mirrored) -> min/max (corner-based
  // 0..16, X unmirrored), per the 26.60.28 manual conversion: shift
  // X/Z by +8, take componentwise min/max of the two corners, then
  // mirror X as 16 - x.
  const toMinMaxBox = (b) => {
    const adj = [b.origin[0] + 8, b.origin[1], b.origin[2] + 8];
    const corner2 = adj.map((v, i) => v + (b.size[i] || 0));
    const tMin = adj.map((v, i) => Math.min(v, corner2[i]));
    const tMax = adj.map((v, i) => Math.max(v, corner2[i]));
    return {
      min: [cleanNum(16 - tMax[0]), cleanNum(tMin[1]), cleanNum(tMin[2])],
      max: [cleanNum(16 - tMin[0]), cleanNum(tMax[1]), cleanNum(tMax[2])],
    };
  };
  const emitCollisionBox = (b) => (useMinMaxCollision ? toMinMaxBox(b) : cloneBox(b));
  const collisionValue = (collisionBoxes.length === 1 && !useArrayCollision)
    ? emitCollisionBox(collisionBoxes[0])
    : collisionBoxes.map(emitCollisionBox);
  const materialEntry = (tex) => {
    const entry = {
      texture: tex,
      render_method: props.render_method || 'opaque',
      // Numeric form (1/0): MS requires a float for ambient_occlusion
      // from format 1.26.20 on; it is also accepted at 1.21.50.
      ambient_occlusion: props.ambient_occlusion === false ? 0 : 1,
    };
    if (props.face_dimming) entry.face_dimming = true;
    return entry;
  };
  const materialInstances = { '*': materialEntry(textureName) };
  for (const name of collectMaterialInstances(model)) {
    if (name === '*') continue;
    const texKey = opts.textureMap?.[name] || name;
    materialInstances[name] = materialEntry(texKey);
  }
  const components = {
    'minecraft:geometry': { identifier: model.identifier },
    'minecraft:material_instances': materialInstances,
    'minecraft:collision_box': collisionValue,
    'minecraft:selection_box': selectionBox,
  };
  if (props.destroy_time != null) {
    components['minecraft:destructible_by_mining'] = { seconds_to_destroy: props.destroy_time };
  }
  if (props.explosion_resistance != null) {
    components['minecraft:destructible_by_explosion'] = { explosion_resistance: props.explosion_resistance };
  }
  if (props.friction != null) components['minecraft:friction'] = props.friction;
  if (props.map_color) components['minecraft:map_color'] = props.map_color;
  if (props.light_emission != null) components['minecraft:light_emission'] = props.light_emission;
  if (props.light_dampening != null) components['minecraft:light_dampening'] = props.light_dampening;
  if (props.flammable) {
    components['minecraft:flammable'] = {
      catch_chance_modifier: props.flammable_catch ?? 50,
      destroy_chance_modifier: props.flammable_destroy ?? 0,
    };
  }
  const blockObj = { description, components };
  if (props.placement_rotation) {
    // MS "Using Block Traits": placement_direction trait records the
    // cardinal direction when placed; permutations rotate the block with
    // minecraft:transformation (north 0, south 180, west 90, east 270).
    const placementDirection = { enabled_states: ['minecraft:cardinal_direction'] };
    // y_rotation_offset rotates the recorded placement direction; 180 makes
    // the model's front (north face, rotation 0) face the player who placed
    // it (Bedrock Wiki "Block Orientation": trait example uses 180). 0 is
    // the default and is omitted.
    const rotOffset = Number(props.placement_rotation_offset) || 0;
    if (rotOffset && [90, 180, 270].includes(rotOffset)) {
      placementDirection.y_rotation_offset = rotOffset;
    }
    description.traits = {
      'minecraft:placement_direction': placementDirection,
    };
    blockObj.permutations = [
      ['north', 0], ['south', 180], ['west', 90], ['east', 270],
    ].map(([dir, ry]) => ({
      condition: `query.block_state('minecraft:cardinal_direction') == '${dir}'`,
      components: { 'minecraft:transformation': { rotation: [0, ry, 0] } },
    }));
  }
  const voxel_shape = {
    // Mirrors the block definition's collision representation
    // (origin/size, or min/max at format >= 1.26.70).
    'minecraft:collision_box': collisionValue,
    'minecraft:selection_box': cloneBox(selectionBox),
  };
  return {
    namespace,
    identifier,
    blocks_json_entry: {
      [identifier]: { textures: textureName, sound },
    },
    block_definition: {
      'format_version': blockFormatVersion,
      'minecraft:block': blockObj,
    },
    lang_entry: `tile.${identifier}.name=${(opts.displayName || props.display_name || short)}`,
    voxel_shape,
    recipe: props.recipe?.enabled ? buildRecipe(identifier, props, opts) : null,
  };
}

// ------------------------------------------------------------- project files --
// A BBB project file bundles everything the editor needs to reopen a block:
// the editor model (geometry + namespace + block properties), the texture
// as a PNG data URL (or null), and the add-on pack version counter.
export function normalizeModel(model) {
  if (!model || typeof model !== 'object') throw new Error('model is not an object');
  model.namespace = model.namespace || 'bbb';
  model.block_props = defaultBlockProps(model.block_props || {});
  if (!Array.isArray(model.bones)) model.bones = [];
  for (const bone of model.bones) if (!Array.isArray(bone.cubes)) bone.cubes = [];
  return model;
}

export function makeProject(model, opts = {}) {
  return {
    app: 'bbb-project',
    version: 1,
    model: normalizeModel(JSON.parse(JSON.stringify(model))),
    pack_version: opts.packVersion ?? 1,
    texture: opts.textureDataUrl || null,
  };
}

export function importProject(json) {
  if (!json || json.app !== 'bbb-project' || !json.model) {
    throw new Error('not a BlockBenchBlock project file');
  }
  return {
    model: normalizeModel(json.model),
    textureDataUrl: typeof json.texture === 'string' ? json.texture : null,
    packVersion: json.pack_version ?? 1,
  };
}

// ------------------------------------------------------------- add-on packing --
// Complete .mcaddon assembly: a stored-ZIP writer (zero dependencies, like
// the Rust side), a stored-Deflate PNG encoder for placeholder textures,
// deterministic pack UUIDs (stable across re-exports), and the BP/RP file
// layout (manifest.json at every pack root; BP depends on the RP header).

let CRC_TABLE = null;
export function crc32(bytes) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes) {
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length; i++) { a = (a + bytes[i]) % 65521; b = (b + a) % 65521; }
  return ((b << 16) | a) >>> 0;
}

function deflateStored(data) {
  const blocks = Math.max(1, Math.ceil(data.length / 65535));
  const out = new Uint8Array(2 + data.length + blocks * 5 + 4);
  const dv = new DataView(out.buffer);
  out[0] = 0x78; out[1] = 0x01; // zlib header, stored blocks
  let p = 2;
  for (let i = 0; i < blocks; i++) {
    const chunk = data.subarray(i * 65535, (i + 1) * 65535);
    const last = i === blocks - 1;
    out[p] = last ? 1 : 0;
    dv.setUint16(p + 1, chunk.length, true);
    dv.setUint16(p + 3, (~chunk.length) & 0xffff, true);
    out.set(chunk, p + 5);
    p += 5 + chunk.length;
  }
  dv.setUint32(p, adler32(data), false);
  return out;
}

function pngChunk(tag, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = tag.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

/// Minimal PNG encoder (8-bit RGBA, stored Deflate) — browser-safe, no deps.
export function encodePngStored(width, height, rgba) {
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false); dv.setUint32(4, height, false);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit, colour type RGBA
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateStored(raw)),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((a, c) => a + c.length, 0));
  let p = 0;
  for (const part of parts) { out.set(part, p); p += part.length; }
  return out;
}

/// 16x16 grey checker placeholder used when no texture PNG is supplied.
export function placeholderPng() {
  const data = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const v = (Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0 ? 200 : 120;
    const i = (y * 16 + x) * 4;
    data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
  }
  return encodePngStored(16, 16, data);
}

/// Stored-method ZIP archive with a fixed 1980-01-01 timestamp, so builds
/// are byte-for-byte reproducible. Entries: [[name, Uint8Array], ...].
export function zipStore(entries) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  const dosDate = 0x21; // 1980-01-01
  for (const [name, data] of entries) {
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const local = new Uint8Array(30);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true); dv.setUint16(8, 0, true);
    dv.setUint16(10, 0, true); dv.setUint16(12, dosDate, true);
    dv.setUint32(14, crc, true); dv.setUint32(18, data.length, true); dv.setUint32(22, data.length, true);
    dv.setUint16(26, nameBytes.length, true); dv.setUint16(28, 0, true);
    parts.push(local, nameBytes, data);
    const cen = new Uint8Array(46);
    const cd = new DataView(cen.buffer);
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true); cd.setUint16(12, 0, true); cd.setUint16(14, dosDate, true);
    cd.setUint32(16, crc, true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint32(42, offset, true);
    central.push(cen, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((a, c) => a + c.length, 0);
  const end = new Uint8Array(22);
  const ed = new DataView(end.buffer);
  ed.setUint32(0, 0x06054b50, true);
  ed.setUint16(8, entries.length, true); ed.setUint16(10, entries.length, true);
  ed.setUint32(12, centralSize, true); ed.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let p = 0;
  for (const part of [...parts, ...central, end]) { out.set(part, p); p += part.length; }
  return out;
}

/// Deterministic UUIDv4-shaped string from a seed (stable across exports,
/// unlike random UUIDs — re-importing an update then replaces the pack).
/// FNV-1a 64 over the seed, expanded with xorshift64* (mirrored in Rust).
export function deterministicUuid(seed) {
  const MASK = 0xffffffffffffffffn;
  let h = 14695981039346656037n;
  for (let i = 0; i < seed.length; i++) {
    h ^= BigInt(seed.charCodeAt(i) & 255);
    h = (h * 1099511628211n) & MASK;
  }
  let state = h;
  const next = () => {
    state ^= state >> 12n;
    state ^= (state << 25n) & MASK;
    state ^= state >> 27n;
    return (state * 2685821657736338717n) & MASK;
  };
  const bytes = new Uint8Array(16);
  const a = next(), b = next();
  for (let i = 0; i < 8; i++) bytes[i] = Number((a >> BigInt(56 - 8 * i)) & 255n);
  for (let i = 0; i < 8; i++) bytes[8 + i] = Number((b >> BigInt(56 - 8 * i)) & 255n);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function normalizePackVersion(v) {
  if (Array.isArray(v) && v.length === 3) return v.map((n) => Math.max(0, Math.floor(Number(n) || 0)));
  const n = Math.floor(Number(v));
  return [0, 0, Number.isFinite(n) && n > 0 ? n : 1];
}

function packManifest({ name, description, headerUuid, moduleUuid, moduleType, version, dependency, minEngineVersion = [1, 21, 50] }) {
  const manifest = {
    format_version: 2,
    header: {
      name, description, uuid: headerUuid,
      version: [...version], min_engine_version: [...minEngineVersion],
    },
    modules: [{ type: moduleType, uuid: moduleUuid, version: [...version] }],
  };
  if (dependency) manifest.dependencies = [{ uuid: dependency.uuid, version: [...dependency.version] }];
  return manifest;
}

/// Build the two inner packs for a block add-on.
/// opts: {namespace, texture, sound, displayName, texturePng (Uint8Array),
///        packVersion ([x,y,z] or int), packName}
/// Returns {identifier, short, namespace, version,
///          bpName, rpName, bp: [[path, bytes]...], rp: [[path, bytes]...]}
export function buildAddonPacks(model, opts = {}) {
  // A supplied texture must really be a PNG (mirrors the Rust check):
  // the CLI previously packed any file's bytes verbatim as the texture.
  if (opts.texturePng) {
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const ok = opts.texturePng.length >= 8 && sig.every((b, i) => opts.texturePng[i] === b);
    if (!ok) throw new Error('invalid texture PNG: bad PNG signature');
  }
  const snippets = exportSnippets(model, {
    namespace: opts.namespace, texture: opts.texture, sound: opts.sound, displayName: opts.displayName,
    textureMap: opts.textureMap,
  });
  const short = (model.identifier || 'geometry.custom_block').replace(/^geometry\./, '');
  const textureName = opts.texture || short;
  const version = normalizePackVersion(opts.packVersion);
  const bfFv = parseSemver(snippets.block_definition.format_version);
  const minEngineVersion = (bfFv && cmpSemver(bfFv, [1, 26, 0]) >= 0) ? bfFv : [1, 21, 50];
  const display = opts.displayName || model.block_props?.display_name || short;
  const uuid = (kind) => deterministicUuid(`${snippets.identifier}:${kind}`);
  const bpHeader = uuid('bp:header'), bpModule = uuid('bp:module');
  const rpHeader = uuid('rp:header'), rpModule = uuid('rp:module');
  const enc = new TextEncoder();
  const jsonBytes = (v) => enc.encode(JSON.stringify(v, null, 2) + '\n');

  const bpManifest = packManifest({
    name: `${display} (Behavior Pack)`,
    description: `${display} block behavior pack (generated by BlockBenchBlock)`,
    headerUuid: bpHeader, moduleUuid: bpModule, moduleType: 'data', version, minEngineVersion,
    dependency: { uuid: rpHeader, version },
  });
  const rpManifest = packManifest({
    name: `${display} (Resource Pack)`,
    description: `${display} block resource pack (generated by BlockBenchBlock)`,
    headerUuid: rpHeader, moduleUuid: rpModule, moduleType: 'resources', version, minEngineVersion,
    dependency: null,
  });

  const bp = [
    ['manifest.json', jsonBytes(bpManifest)],
    [`blocks/${short}.json`, jsonBytes(snippets.block_definition)],
  ];
  if (snippets.recipe) bp.push([`recipes/${short}.json`, jsonBytes(snippets.recipe)]);

  const textureData = {
    [textureName]: { textures: `textures/blocks/${textureName}` },
  };
  {
    const mi = snippets.block_definition['minecraft:block'].components['minecraft:material_instances'] || {};
    for (const entry of Object.values(mi)) {
      const key = entry?.texture;
      if (key && !(key in textureData)) textureData[key] = { textures: `textures/blocks/${textureName}` };
    }
  }
  const terrainTexture = {
    resource_pack_name: opts.packName || 'BlockBenchBlock',
    texture_name: 'atlas.terrain',
    padding: 8,
    num_mip_levels: 4,
    texture_data: textureData,
  };
  const rp = [
    ['manifest.json', jsonBytes(rpManifest)],
    ['blocks.json', jsonBytes({ format_version: '1.19.30', ...snippets.blocks_json_entry })],
    [`models/blocks/${short}.geo.json`, jsonBytes(exportGeometry(model))],
    [`textures/blocks/${textureName}.png`, opts.texturePng || placeholderPng()],
    ['textures/terrain_texture.json', jsonBytes(terrainTexture)],
    ['texts/en_US.lang', enc.encode(snippets.lang_entry + '\n')],
  ];

  return {
    identifier: snippets.identifier, short, namespace: snippets.namespace, version,
    bpName: `${short}_bp.mcpack`, rpName: `${short}_rp.mcpack`, bp, rp,
  };
}

/// Assemble the full .mcaddon (ZIP of the BP and RP .mcpack files).
export function buildAddon(model, opts = {}) {
  const packs = buildAddonPacks(model, opts);
  return zipStore([
    [packs.bpName, zipStore(packs.bp)],
    [packs.rpName, zipStore(packs.rp)],
  ]);
}

// ------------------------------------------------------------- rendering ---

// Orbit projection shared by canvas UI, Node tests and the Rust rasterizer.
// yaw/pitch in degrees. Returns screen-space point + depth (larger = closer).
export function projectPoint(p, yawDeg, pitchDeg, scale, cx, cy) {
  const yaw = yawDeg * D2R, pitch = pitchDeg * D2R;
  const cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
  const x1 = p[0] * cyaw + p[2] * syaw;
  const z1 = -p[0] * syaw + p[2] * cyaw;
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const y2 = p[1] * cp - z1 * sp;
  const z2 = p[1] * sp + z1 * cp;
  return { x: cx + x1 * scale, y: cy - y2 * scale, depth: z2 };
}

function faceNormal(corners) {
  const a = sub(corners[1], corners[0]);
  const b = sub(corners[3], corners[0]);
  let n = [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const len = Math.hypot(n[0], n[1], n[2]) || 1;
  return [n[0] / len, n[1] / len, n[2] / len];
}

const LIGHT_DIR = [-0.45, 0.85, 0.55]; // normalized-ish sun direction

export function shadeForFace(corners) {
  const n = faceNormal(corners);
  const len = Math.hypot(...LIGHT_DIR);
  const d = (n[0] * LIGHT_DIR[0] + n[1] * LIGHT_DIR[1] + n[2] * LIGHT_DIR[2]) / len;
  return Math.min(1, Math.max(0.42, 0.55 + 0.5 * d));
}

function sampleTexel(texture, u, v) {
  // u,v in texel space; nearest-neighbour with clamp.
  const x = Math.min(texture.width - 1, Math.max(0, Math.floor(u)));
  const y = Math.min(texture.height - 1, Math.max(0, Math.floor(v)));
  const i = (y * texture.width + x) * 4;
  return [texture.data[i], texture.data[i + 1], texture.data[i + 2], texture.data[i + 3]];
}

// Pure-software orthographic rasterizer (RGBA buffer out). Mirrors
// src/render.rs in the Rust binary so `bbb render` matches this output.
export function renderPixels(model, texture, opts = {}) {
  const size = opts.size || 256;
  const yaw = opts.yaw ?? 45;
  const pitch = opts.pitch ?? 35.264;
  const bg = opts.background || [0, 0, 0, 0];
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = bg[0]; data[i * 4 + 1] = bg[1]; data[i * 4 + 2] = bg[2]; data[i * 4 + 3] = bg[3];
  }
  const bounds = computeBounds(model);
  if (!bounds) return { width: size, height: size, data };
  const center = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
  // Fit-to-frame: project the bounds corners and scale so the whole
  // projected box fits (some orientations project taller than wide).
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const cxp of [bounds.min[0], bounds.max[0]])
    for (const cyp of [bounds.min[1], bounds.max[1]])
      for (const czp of [bounds.min[2], bounds.max[2]]) {
        const q = projectPoint([cxp - center[0], cyp - center[1], czp - center[2]], yaw, pitch, 1, 0, 0);
        minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
        minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
      }
  const fitW = (maxX - minX) > 0 ? (size * 0.92) / (maxX - minX) : 1;
  const fitH = (maxY - minY) > 0 ? (size * 0.92) / (maxY - minY) : 1;
  const scale = Math.min(fitW, fitH);
  const cx = size / 2 - ((minX + maxX) / 2) * scale;
  const cy = size / 2 - ((minY + maxY) / 2) * scale;

  const faces = collectFaces(model).map((f) => {
    const pts = f.corners.map((p) => projectPoint(sub(p, center), yaw, pitch, scale, cx, cy));
    const depth = pts.reduce((s, p) => s + p.depth, 0) / pts.length;
    return { ...f, pts, depth, shade: shadeForFace(f.corners) };
  }).sort((a, b) => a.depth - b.depth); // far first

  const edge = (ax, ay, bx, by, px, py) => (px - ax) * (by - ay) - (py - ay) * (bx - ax);
  const fillTri = (triPts, triUv, face) => {
    const [p0, p1, p2] = triPts;
    const minX = Math.max(0, Math.floor(Math.min(p0.x, p1.x, p2.x)));
    const maxX = Math.min(size - 1, Math.ceil(Math.max(p0.x, p1.x, p2.x)));
    const minY = Math.max(0, Math.floor(Math.min(p0.y, p1.y, p2.y)));
    const maxY = Math.min(size - 1, Math.ceil(Math.max(p0.y, p1.y, p2.y)));
    const area = edge(p0.x, p0.y, p1.x, p1.y, p2.x, p2.y);
    if (area === 0) return;
    const tint = FACE_TINTS[face.face];
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const cxp = px + 0.5, cyp = py + 0.5;
        const w0 = edge(p1.x, p1.y, p2.x, p2.y, cxp, cyp) / area;
        const w1 = edge(p2.x, p2.y, p0.x, p0.y, cxp, cyp) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < -0.001 || w1 < -0.001 || w2 < -0.001) continue;
        let u = w0 * triUv[0][0] + w1 * triUv[1][0] + w2 * triUv[2][0];
        let v = w0 * triUv[0][1] + w1 * triUv[1][1] + w2 * triUv[2][1];
        let r, g, b, a;
        if (texture) {
          if (face.uvRect.rotation && face.uvRect.uv_size[0] !== 0 && face.uvRect.uv_size[1] !== 0) {
            const [ou, ov] = face.uvRect.uv;
            const [sw, sh] = face.uvRect.uv_size;
            let fu = (u - ou) / sw, fv = (v - ov) / sh;
            const rot = ((Math.round(face.uvRect.rotation) % 360) + 360) % 360;
            if (rot === 90) [fu, fv] = [1 - fv, fu];
            else if (rot === 180) [fu, fv] = [1 - fu, 1 - fv];
            else if (rot === 270) [fu, fv] = [fv, 1 - fu];
            u = ou + fu * sw;
            v = ov + fv * sh;
          }
          [r, g, b, a] = sampleTexel(texture, u, v);
          r = Math.round(r * face.shade); g = Math.round(g * face.shade); b = Math.round(b * face.shade);
        } else {
          r = Math.round(tint[0] * face.shade); g = Math.round(tint[1] * face.shade); b = Math.round(tint[2] * face.shade); a = 255;
        }
        if (a < 8) continue;
        const i = (py * size + px) * 4;
        if (a >= 250 || data[i + 3] === 0) {
          data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
        } else {
          const af = a / 255, bf = 1 - af;
          data[i] = r * af + data[i] * bf;
          data[i + 1] = g * af + data[i + 1] * bf;
          data[i + 2] = b * af + data[i + 2] * bf;
          data[i + 3] = a + data[i + 3] * bf;
        }
      }
    }
  };

  for (const f of faces) {
    // UV corners in texel space following P00,P10,P11,P01
    const { uv, uv_size } = f.uvRect;
    const quads = [
      [uv[0], uv[1]],
      [uv[0] + uv_size[0], uv[1]],
      [uv[0] + uv_size[0], uv[1] + uv_size[1]],
      [uv[0], uv[1] + uv_size[1]],
    ];
    fillTri([f.pts[0], f.pts[1], f.pts[2]], [quads[0], quads[1], quads[2]], f);
    fillTri([f.pts[0], f.pts[2], f.pts[3]], [quads[0], quads[2], quads[3]], f);
  }
  return { width: size, height: size, data };
}
