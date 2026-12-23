// Behaviour tests for web/core.js — the spec the Rust binary mirrors.
// Run: node tests/core.test.mjs   (exits non-zero on failure)
import assert from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PRESETS, validateModel, exportGeometry, importGeometry, computeBounds,
  boxUvRects, resolveFaceUv, renderPixels, FACES, makeModel, makeBone, makeCube,
  autoVisibleBounds, blockBox, exportSnippets,
  crc32, zipStore, deterministicUuid, buildAddonPacks, buildAddon, collectMaterialInstances, recipeSnippet,
  makeProject, importProject, normalizeModel, parseSemver, cmpSemver, defaultBlockProps,
} from '../web/core.js';

// Minimal stored-ZIP reader for tests (local headers only).
function unzipStored(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = [];
  let p = 0;
  while (p < bytes.length) {
    const sig = dv.getUint32(p, true);
    if (sig !== 0x04034b50) break; // central directory / EOCD reached
    assert.equal(dv.getUint16(p + 8, true), 0, 'stored method');
    const size = dv.getUint32(p + 18, true);
    const nlen = dv.getUint16(p + 26, true), elen = dv.getUint16(p + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 30, p + 30 + nlen));
    const data = bytes.subarray(p + 30 + nlen + elen, p + 30 + nlen + elen + size);
    assert.equal(crc32(data), dv.getUint32(p + 14, true), `crc of ${name}`);
    out.push([name, data]);
    p += 30 + nlen + elen + size;
  }
  return out;
}
const dec = (b) => new TextDecoder().decode(b);

let passed = 0;
function ok(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (e) { console.error(`FAIL - ${name}: ${e.message}`); process.exitCode = 1; }
}

ok('all presets validate without errors', () => {
  for (const [name, factory] of Object.entries(PRESETS)) {
    const errs = validateModel(factory()).filter((i) => i.level === 'error');
    assert.deepEqual(errs, [], `${name}: ${JSON.stringify(errs)}`);
  }
});

ok('full preset bounds are the centred unit block (Bedrock file coords)', () => {
  const b = computeBounds(PRESETS.full());
  assert.deepEqual(b.min, [-8, 0, -8]);
  assert.deepEqual(b.max, [8, 16, 8]);
});

ok('slab bounds are half height', () => {
  const b = computeBounds(PRESETS.slab());
  assert.deepEqual(b.max, [8, 8, 8]);
});

ok('box UV unfolding matches Minecraft layout', () => {
  const r = boxUvRects([16, 8, 16], [0, 0]);
  assert.deepEqual(r.up, { uv: [16, 0], uv_size: [16, 16] });
  assert.deepEqual(r.north, { uv: [16, 16], uv_size: [16, 8] });
  assert.deepEqual(r.south, { uv: [48, 16], uv_size: [16, 8] });
  assert.deepEqual(r.west, { uv: [0, 16], uv_size: [16, 8] });
});

ok('export -> import round-trips the crate preset', () => {
  const model = PRESETS.crate();
  const back = importGeometry(exportGeometry(model));
  assert.equal(back.identifier, model.identifier);
  assert.equal(back.texture_width, 64);
  const cubes = back.bones[0].cubes;
  assert.equal(cubes.length, model.bones[0].cubes.length);
  const lid = cubes.find((c) => c.origin[1] === 15);
  assert.equal(lid.uv_mode, 'per-face');
  // Blockbench-style flipped up face (negative uv_size)
  assert.deepEqual(lid.faces.up.uv, [48, 48]);
  assert.deepEqual(lid.faces.up.uv_size, [-16, -16]);
  const handle = cubes.find((c) => c.rotation[2] === 45);
  assert.ok(handle, 'rotated handle cube survives round-trip');
});

ok('cross preset: alpha_test render method, no BBB014 for omitted top/bottom', () => {
  const m = PRESETS.cross();
  const comps = exportSnippets(m).block_definition['minecraft:block'].components;
  assert.equal(comps['minecraft:material_instances']['*'].render_method, 'alpha_test');
  const issues = validateModel(m);
  assert.deepEqual(issues.filter((i) => i.code === 'BBB014'), [], JSON.stringify(issues));
  assert.deepEqual(issues.filter((i) => i.level === 'warning'), [], JSON.stringify(issues));
  // ...but an omitted SIDE face in per-face mode still warns BBB014.
  const side = PRESETS.cross();
  delete side.bones[0].cubes[0].faces.north;
  assert.ok(validateModel(side).some((i) => i.code === 'BBB014'));
});

ok('export uses format 1.12.0 and minecraft:geometry wrapper', () => {
  const geo = exportGeometry(PRESETS.full());
  assert.equal(geo.format_version, '1.12.0');
  assert.equal(geo['minecraft:geometry'][0].description.identifier, 'geometry.full_block');
  assert.equal(geo['minecraft:geometry'][0].bones[0].cubes[0].origin.length, 3);
});

ok('validation catches bad identifier, empty geometry and bad sizes', () => {
  const bad = makeModel({ identifier: 'nope', bones: [makeBone({ name: 'b', cubes: [makeCube({ size: [0, 4, 4] })] })] });
  const codes = validateModel(bad).map((i) => i.code);
  assert.ok(codes.includes('BBB001'), codes.join(','));
  assert.ok(codes.includes('BBB011'), codes.join(','));
  const empty = validateModel(makeModel({ bones: [] }));
  assert.ok(empty.some((i) => i.code === 'BBB004'));
});

ok('validation warns when UV exceeds the texture', () => {
  const m = makeModel({ texture_width: 16, texture_height: 16,
    bones: [makeBone({ cubes: [makeCube({ uv_mode: 'box', uv: [8, 8], size: [16, 16, 16] })] })] });
  assert.ok(validateModel(m).some((i) => i.code === 'BBB016'));
});

ok('per-face mode: omitted face resolves to null (not drawn)', () => {
  const cube = makeCube({ uv_mode: 'per-face', faces: { north: { uv: [0, 0], uv_size: null } } });
  assert.ok(resolveFaceUv(cube, 'north'));
  assert.equal(resolveFaceUv(cube, 'south'), null);
});

ok('inflated cube bounds grow on every side', () => {
  const m = makeModel({ bones: [makeBone({ cubes: [makeCube({ origin: [2, 2, 2], size: [12, 12, 12], inflate: 1 })] })] });
  const b = computeBounds(m);
  assert.deepEqual(b.min, [1, 1, 1]);
  assert.deepEqual(b.max, [15, 15, 15]);
});

ok('software render produces opaque pixels for a full cube', () => {
  const img = renderPixels(PRESETS.full(), null, { size: 64 });
  let opaque = 0;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] > 0) opaque += 1;
  assert.ok(opaque > 500, `opaque=${opaque}`);
  assert.equal(FACES.length, 6);
});

ok('software render samples the texture', () => {
  const texData = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < 16 * 16; i++) { texData[i * 4] = 200; texData[i * 4 + 1] = 30; texData[i * 4 + 2] = 30; texData[i * 4 + 3] = 255; }
  const img = renderPixels(PRESETS.full(), { width: 16, height: 16, data: texData }, { size: 64 });
  const c = (32 * 64 + 32) * 4;
  assert.ok(img.data[c] > 60 && img.data[c + 1] < 60, `center=${img.data[c]},${img.data[c + 1]}`);
});

ok('visible bounds auto-expand like Blockbench (sushi numbers)', () => {
  const m = PRESETS.full();
  m.visible_bounds_width = 1; m.visible_bounds_height = 1; m.visible_bounds_offset = [0, 0, 0];
  const vb = autoVisibleBounds(m);
  assert.equal(vb.width, 2);
  assert.equal(vb.height, 2.5);
  assert.equal(vb.offsetY, 0.75);
  const geo = exportGeometry(m);
  assert.equal(geo['minecraft:geometry'][0].description.visible_bounds_width, 2);
});

ok('validator enforces the 30-unit size limit (BBB021)', () => {
  const m = makeModel({ bones: [makeBone({ cubes: [makeCube({ origin: [-20, 0, -8], size: [40, 16, 16] })] })] });
  assert.ok(validateModel(m).some((i) => i.code === 'BBB021'));
});

ok('bone inflate is inherited on import; bone mirror round-trips', () => {
  const file = {
    format_version: '1.12.0',
    'minecraft:geometry': [{
      description: { identifier: 'geometry.legacy', texture_width: 16, texture_height: 16 },
      bones: [{ name: 'bb_main', pivot: [0, 0, 0], mirror: true, inflate: 0.5,
        cubes: [{ origin: [-8, 0, -8], size: [16, 16, 16], uv: [0, 0] }] }],
    }],
  };
  const m = importGeometry(file);
  assert.equal(m.bones[0].mirror, true);
  assert.equal(m.bones[0].cubes[0].inflate, 0.5);
  assert.equal(m.bones[0].cubes[0].mirror, true); // inherited effective mirror
  const geo = exportGeometry(m);
  assert.equal(geo['minecraft:geometry'][0].bones[0].mirror, true);
  // cube mirror equals bone mirror -> omitted, like Blockbench compileCube
  assert.equal(geo['minecraft:geometry'][0].bones[0].cubes[0].mirror, undefined);
});

ok('uv_rotation and material_instance round-trip', () => {
  const file = {
    format_version: '1.12.0',
    'minecraft:geometry': [{
      description: { identifier: 'geometry.rot', texture_width: 16, texture_height: 16 },
      bones: [{ name: 'bb_main', pivot: [0, 0, 0], cubes: [
        { origin: [-8, 0, -8], size: [16, 16, 16],
          uv: { north: { uv: [0, 0], uv_size: [16, 16], uv_rotation: 90, material_instance: 'glass' }, up: { uv: [16, 16], uv_size: [16, 16] } } },
      ] }],
    }],
  };
  const m = importGeometry(file);
  const face = m.bones[0].cubes[0].faces.north;
  assert.equal(face.rotation, 90);
  assert.equal(face.material_instance, 'glass');
  const geo = exportGeometry(m);
  assert.equal(geo['minecraft:geometry'][0].bones[0].cubes[0].uv.north.uv_rotation, 90);
  assert.equal(geo['minecraft:geometry'][0].bones[0].cubes[0].uv.north.material_instance, 'glass');
  assert.ok(validateModel(m).some((i) => i.code === 'BBB014')); // omitted faces warn
  const bad = JSON.parse(JSON.stringify(file));
  bad['minecraft:geometry'][0].bones[0].cubes[0].uv.north.uv_rotation = 45;
  assert.ok(validateModel(importGeometry(bad)).some((i) => i.code === 'BBB023'));
});

ok('block box derives collision/selection from bounds, clamped to the block', () => {
  const box = blockBox(PRESETS.slab());
  assert.deepEqual(box, { origin: [-8, 0, -8], size: [16, 8, 16] });
  const vox = exportSnippets(PRESETS.slab()).voxel_shape;
  assert.deepEqual(vox['minecraft:collision_box'].size, [16, 8, 16]);
  assert.deepEqual(vox['minecraft:selection_box'].origin, [-8, 0, -8]);
});

ok('uv_rotation changes the rendered texture orientation', () => {
  // half-red / half-blue texture; rotating the north face 180 swaps the halves
  const texData = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const i = (y * 16 + x) * 4;
    texData[i] = x < 8 ? 220 : 30; texData[i + 1] = 30; texData[i + 2] = x < 8 ? 30 : 220; texData[i + 3] = 255;
  }
  const tex = { width: 16, height: 16, data: texData };
  const mk = (rot) => {
    const m = PRESETS.full();
    const cube = m.bones[0].cubes[0];
    cube.faces.south = { uv: [0, 0], uv_size: [16, 16], rotation: rot, material_instance: null };
    return m;
  };
  const a = renderPixels(mk(0), tex, { size: 128, yaw: 0, pitch: 0 });
  const b = renderPixels(mk(180), tex, { size: 128, yaw: 0, pitch: 0 });
  const at = (img, x, y) => { const i = (y * 128 + x) * 4; return [img.data[i], img.data[i + 2]]; };
  const [ar, ab] = at(a, 60, 64), [br, bb] = at(b, 60, 64);
  assert.ok(ar > ab && br < bb, `rot0=${ar},${ab} rot180=${br},${bb}`);
});

ok('flat carpet on the block floor does not warn BBB024 (regression)', () => {
  // Centre y=0.5 is 7.5 below the block centre (0,8,0) -- irrelevant: the
  // 7-unit allowance constrains the 30-box, not the model's own centre.
  const m = makeModel({ bones: [makeBone({ cubes: [makeCube({ origin: [-8, 0, -8], size: [16, 1, 16] })] })] });
  const codes = validateModel(m).map((i) => i.code);
  assert.ok(!codes.includes('BBB024'), codes.join(','));
  assert.ok(!codes.includes('BBB021'), codes.join(','));
  assert.ok(!codes.includes('BBB025'), codes.join(','));
});

ok('BBB024 fires only outside the x/z -22..22, y -14..30 envelope', () => {
  const codesOf = (origin, size) => validateModel(makeModel({ bones: [makeBone({ cubes: [makeCube({ origin, size })] })] })).map((i) => i.code);
  // span 30 (BBB021 ok) and overlaps the base block, but x max 23 > 22
  let codes = codesOf([-7, 0, -8], [30, 16, 16]);
  assert.ok(codes.includes('BBB024'), codes.join(','));
  assert.ok(!codes.includes('BBB021'), codes.join(','));
  assert.ok(!codes.includes('BBB025'), codes.join(','));
  // exactly at the envelope limits is allowed: x -22..8, y 14..30
  codes = codesOf([-22, 14, -8], [30, 16, 16]);
  assert.ok(!codes.includes('BBB024'), codes.join(','));
});

ok('BBB025: at least 1 unit inside the base block on every axis', () => {
  const codesOf = (origin, size) => validateModel(makeModel({ bones: [makeBone({ cubes: [makeCube({ origin, size })] })] })).map((i) => i.code);
  // floating above the block: inside envelope/span limits, no base overlap
  let codes = codesOf([-8, 20, -8], [16, 1, 16]);
  assert.ok(codes.includes('BBB025'), codes.join(','));
  assert.ok(!codes.includes('BBB024'), codes.join(','));
  assert.ok(!codes.includes('BBB021'), codes.join(','));
  // 0.5 units of y-overlap is not enough; exactly 1 unit is enough
  assert.ok(codesOf([-8, 15.5, -8], [16, 1, 16]).includes('BBB025'));
  assert.ok(!codesOf([-8, 15, -8], [16, 1, 16]).includes('BBB025'));
  // tiny cube at x=20..21 fits a shifted 30-box (no BBB024/BBB021) but none
  // of it lies inside the base block -> BBB025 only
  codes = codesOf([20, 0, 0], [1, 1, 1]);
  assert.ok(codes.includes('BBB025'), codes.join(','));
  assert.ok(!codes.includes('BBB024'), codes.join(','));
  assert.ok(!codes.includes('BBB021'), codes.join(','));
  // two cubes on opposite sides of an empty centre: the whole-model AABB
  // overlaps the base block, but no single cube does -> BBB025 (span and
  // envelope are fine here: span 28, x -14..14)
  const split = makeModel({ bones: [makeBone({ cubes: [
    makeCube({ origin: [-14, 0, -8], size: [5, 16, 16] }),
    makeCube({ origin: [9, 0, -8], size: [5, 16, 16] }),
  ] })] });
  const splitCodes = validateModel(split).map((i) => i.code);
  assert.ok(splitCodes.includes('BBB025'), splitCodes.join(','));
  assert.ok(!splitCodes.includes('BBB021'), splitCodes.join(','));
  // adding one anchored cube satisfies the rule
  split.bones[0].cubes.push(makeCube({ origin: [-1, 0, -1], size: [2, 2, 2] }));
  assert.ok(!validateModel(split).some((i) => i.code === 'BBB025'));
});

ok('export uses the model namespace (default bbb), never minecraft:', () => {
  const s = exportSnippets(PRESETS.slab());
  assert.equal(s.namespace, 'bbb');
  assert.equal(s.identifier, 'bbb:slab_block');
  assert.equal(s.block_definition['minecraft:block'].description.identifier, 'bbb:slab_block');
  assert.deepEqual(Object.keys(s.blocks_json_entry), ['bbb:slab_block']);
  assert.match(s.lang_entry, /^tile\.bbb:slab_block\.name=/);
  assert.equal(exportSnippets(PRESETS.slab(), { namespace: 'demo' }).identifier, 'demo:slab_block');
  assert.throws(() => exportSnippets(PRESETS.slab(), { namespace: 'minecraft' }), /minecraft/);
  const bad = PRESETS.slab();
  bad.namespace = 'minecraft';
  assert.ok(validateModel(bad).some((i) => i.code === 'BBB026' && i.level === 'error'));
});

ok('menu_category: default construction; none hides; group/hidden emitted', () => {
  const desc = (s) => s.block_definition['minecraft:block'].description;
  assert.deepEqual(desc(exportSnippets(PRESETS.slab())).menu_category, { category: 'construction' });
  const equip = PRESETS.slab();
  equip.block_props.category = 'equipment';
  equip.block_props.group = 'bbb:item_group.custom';
  equip.block_props.hidden_in_commands = true;
  assert.deepEqual(desc(exportSnippets(equip)).menu_category, { category: 'equipment', group: 'bbb:item_group.custom', is_hidden_in_commands: true });
  const hidden = PRESETS.slab();
  hidden.block_props.category = 'none';
  assert.equal(desc(exportSnippets(hidden)).menu_category, undefined);
  const bad = PRESETS.slab();
  bad.block_props.category = 'bogus';
  assert.ok(validateModel(bad).some((i) => i.code === 'BBB027' && i.level === 'error'));
});

ok('crc32 known vector + deterministicUuid stable and formatted', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const u = deterministicUuid('bbb:slab_block:bp:header');
  assert.equal(u, 'cf7fb7f7-f66c-4727-9284-92df372205cb');
  assert.equal(deterministicUuid('bbb:slab_block:bp:header'), u);
  assert.match(u, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(deterministicUuid('bbb:slab_block:rp:header'), u);
});

ok('buildAddon packs a complete BP+RP .mcaddon', () => {
  const packs = buildAddonPacks(PRESETS.slab());
  assert.deepEqual(packs.bp.map((e) => e[0]), ['manifest.json', 'blocks/slab_block.json']);
  assert.deepEqual(packs.rp.map((e) => e[0]), [
    'manifest.json', 'blocks.json', 'models/blocks/slab_block.geo.json',
    'textures/blocks/slab_block.png', 'textures/terrain_texture.json', 'texts/en_US.lang',
  ]);
  const bpMan = JSON.parse(dec(packs.bp[0][1]));
  const rpMan = JSON.parse(dec(packs.rp[0][1]));
  assert.equal(bpMan.format_version, 2);
  assert.equal(bpMan.modules[0].type, 'data');
  assert.equal(rpMan.modules[0].type, 'resources');
  assert.deepEqual(bpMan.header.version, [0, 0, 1]);
  assert.equal(bpMan.dependencies[0].uuid, rpMan.header.uuid);
  assert.deepEqual(bpMan.dependencies[0].version, rpMan.header.version);
  const uuids = [bpMan.header.uuid, bpMan.modules[0].uuid, rpMan.header.uuid, rpMan.modules[0].uuid];
  assert.equal(new Set(uuids).size, 4, uuids.join(','));
  const terrain = JSON.parse(dec(packs.rp.find((e) => e[0] === 'textures/terrain_texture.json')[1]));
  assert.equal(terrain.texture_name, 'atlas.terrain');
  assert.equal(terrain.texture_data.slab_block.textures, 'textures/blocks/slab_block');
  const blocks = JSON.parse(dec(packs.rp.find((e) => e[0] === 'blocks.json')[1]));
  assert.equal(blocks['bbb:slab_block'].sound, 'stone');
  const png = packs.rp.find((e) => e[0] === 'textures/blocks/slab_block.png')[1];
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(new DataView(png.buffer, png.byteOffset).getUint32(16, false), 16);
  // full .mcaddon = zip of the two .mcpack files
  const outer = unzipStored(buildAddon(PRESETS.slab()));
  assert.deepEqual(outer.map((e) => e[0]), ['slab_block_bp.mcpack', 'slab_block_rp.mcpack']);
  const innerBp = unzipStored(outer[0][1]);
  assert.deepEqual(innerBp.map((e) => e[0]), packs.bp.map((e) => e[0]));
  assert.throws(() => buildAddon(PRESETS.slab(), { namespace: 'minecraft' }), /minecraft/);
});

ok('named material instances: per-face textures, shared render method, validators', () => {
  const m = PRESETS.full();
  const cube = m.bones[0].cubes[0];
  cube.faces.north.material_instance = 'glass_side';
  cube.faces.up.material_instance = 'top_mat';
  m.block_props.render_method = 'alpha_test';
  m.block_props.face_dimming = true;
  assert.deepEqual(collectMaterialInstances(m), ['glass_side', 'top_mat']);
  const s = exportSnippets(m, { textureMap: { glass_side: 'glass_tex' } });
  const mi = s.block_definition['minecraft:block'].components['minecraft:material_instances'];
  assert.deepEqual(Object.keys(mi), ['*', 'glass_side', 'top_mat']);
  assert.equal(mi['*'].texture, 'full_block');
  assert.equal(mi.glass_side.texture, 'glass_tex');
  assert.equal(mi.top_mat.texture, 'top_mat');
  for (const e of Object.values(mi)) {
    assert.equal(e.render_method, 'alpha_test');
    assert.equal(e.ambient_occlusion, 1);
    assert.equal(e.face_dimming, true);
  }
  // terrain atlas registers the extra texture key against the same PNG
  const packs = buildAddonPacks(m, { textureMap: { glass_side: 'glass_tex' } });
  const terrain = JSON.parse(dec(packs.rp.find((e) => e[0] === 'textures/terrain_texture.json')[1]));
  assert.equal(terrain.texture_data.glass_tex.textures, 'textures/blocks/full_block');
  const badName = PRESETS.full();
  badName.bones[0].cubes[0].faces.north.material_instance = 'Bad Name';
  assert.ok(validateModel(badName).some((i) => i.code === 'BBB028'));
  const badRm = PRESETS.full();
  badRm.block_props.render_method = 'sparkly';
  assert.ok(validateModel(badRm).some((i) => i.code === 'BBB029'));
});

ok('block behaviour components: mining/explosion/friction/map/flammable/sound', () => {
  const m = PRESETS.slab();
  Object.assign(m.block_props, {
    destroy_time: 2.5, explosion_resistance: 6, friction: 0.4,
    map_color: '#00ff00', flammable: true, flammable_catch: 30, flammable_destroy: 10,
    sound: 'wood', display_name: 'My Slab',
  });
  const s = exportSnippets(m);
  const c = s.block_definition['minecraft:block'].components;
  assert.deepEqual(c['minecraft:destructible_by_mining'], { seconds_to_destroy: 2.5 });
  assert.deepEqual(c['minecraft:destructible_by_explosion'], { explosion_resistance: 6 });
  assert.equal(c['minecraft:friction'], 0.4);
  assert.equal(c['minecraft:map_color'], '#00ff00');
  assert.deepEqual(c['minecraft:flammable'], { catch_chance_modifier: 30, destroy_chance_modifier: 10 });
  assert.equal(s.blocks_json_entry['bbb:slab_block'].sound, 'wood');
  assert.match(s.lang_entry, /tile\.bbb:slab_block\.name=My Slab$/);
  const d = exportSnippets(PRESETS.slab()).block_definition['minecraft:block'].components;
  assert.equal(d['minecraft:destructible_by_mining'], undefined);
  assert.equal(d['minecraft:map_color'], undefined);
  const bad = PRESETS.slab();
  bad.block_props.destroy_time = -1;
  bad.block_props.map_color = '#12';
  const codes = validateModel(bad).map((i) => i.code);
  assert.ok(codes.includes('BBB030'), codes.join(','));
  assert.ok(codes.includes('BBB032'), codes.join(','));
});

ok('light components + BBB031 range', () => {
  const m = PRESETS.full();
  m.block_props.light_emission = 10;
  m.block_props.light_dampening = 15;
  const c = exportSnippets(m).block_definition['minecraft:block'].components;
  assert.equal(c['minecraft:light_emission'], 10);
  assert.equal(c['minecraft:light_dampening'], 15);
  for (const bad of [16, -1, 2.5]) {
    const b = PRESETS.full();
    b.block_props.light_emission = bad;
    assert.ok(validateModel(b).some((i) => i.code === 'BBB031'), String(bad));
  }
});

ok('shaped recipe snippet + packed recipe file + BBB033', () => {
  const m = PRESETS.slab();
  assert.equal(exportSnippets(m).recipe, null);
  Object.assign(m.block_props.recipe, { enabled: true, ingredient: 'minecraft:oak_planks', count: 2, shape: 'pillar' });
  const r = recipeSnippet(m);
  assert.equal(r.format_version, '1.20.10');
  const shaped = r['minecraft:recipe_shaped'];
  assert.equal(shaped.description.identifier, 'bbb:slab_block');
  assert.deepEqual(shaped.pattern, [' A ', ' A ', ' A ']);
  assert.deepEqual(shaped.key, { A: { item: 'minecraft:oak_planks' } });
  assert.deepEqual(shaped.result, { item: 'bbb:slab_block', count: 2 });
  assert.deepEqual(shaped.tags, ['crafting_table']);
  assert.deepEqual(shaped.unlock, [{ item: 'minecraft:oak_planks' }]); // default: ingredient unlock
  const packs = buildAddonPacks(m);
  assert.ok(packs.bp.some(([n]) => n === 'recipes/slab_block.json'), packs.bp.map((e) => e[0]).join(','));
  const always = PRESETS.slab();
  Object.assign(always.block_props.recipe, { enabled: true, ingredient: 'minecraft:oak_planks', unlock: 'always' });
  assert.deepEqual(recipeSnippet(always)['minecraft:recipe_shaped'].unlock, [{ context: 'AlwaysUnlocked' }]);
  const never = PRESETS.slab();
  Object.assign(never.block_props.recipe, { enabled: true, ingredient: 'minecraft:oak_planks', unlock: 'none' });
  assert.equal(recipeSnippet(never)['minecraft:recipe_shaped'].unlock, undefined);
  const bad = PRESETS.slab();
  Object.assign(bad.block_props.recipe, { enabled: true, ingredient: 'stone', count: 0, shape: 'blob', unlock: 'sometimes' });
  assert.equal(validateModel(bad).filter((i) => i.code === 'BBB033').length, 4);
});

ok('placement rotation: trait + cardinal permutations', () => {
  const off = exportSnippets(PRESETS.slab()).block_definition['minecraft:block'];
  assert.equal(off.description.traits, undefined);
  assert.equal(off.permutations, undefined);
  const m = PRESETS.slab();
  m.block_props.placement_rotation = true;
  const b = exportSnippets(m).block_definition['minecraft:block'];
  assert.deepEqual(b.description.traits, {
    'minecraft:placement_direction': { enabled_states: ['minecraft:cardinal_direction'] },
  });
  assert.equal(b.permutations.length, 4);
  const byDir = Object.fromEntries(b.permutations.map((p) => [p.condition.match(/== '(\w+)'/)[1], p.components['minecraft:transformation'].rotation]));
  assert.deepEqual(byDir, { north: [0, 0, 0], south: [0, 180, 0], west: [0, 90, 0], east: [0, 270, 0] });
  // y_rotation_offset: 180 = front face toward the player (wiki example);
  // the default 0 is omitted from the trait.
  const off180 = PRESETS.slab();
  off180.block_props.placement_rotation = true;
  off180.block_props.placement_rotation_offset = 180;
  const trait180 = exportSnippets(off180).block_definition['minecraft:block'].description.traits['minecraft:placement_direction'];
  assert.equal(trait180.y_rotation_offset, 180);
  assert.equal(b.description.traits['minecraft:placement_direction'].y_rotation_offset, undefined);
  const bad = PRESETS.slab();
  bad.block_props.placement_rotation_offset = 45;
  assert.ok(validateModel(bad).some((i) => i.code === 'BBB035'));
});

ok('project round-trip preserves namespace/block props/texture/pack version', () => {
  const m = PRESETS.slab();
  m.namespace = 'demo';
  m.block_props.destroy_time = 3;
  m.block_props.category = 'nature';
  m.block_props.collision_boxes = [{ origin: [-8, 0, -8], size: [16, 8, 16] }];
  m.block_props.selection_box = { origin: [-8, 0, -8], size: [16, 4, 16] };
  const proj = makeProject(m, { textureDataUrl: 'data:image/png;base64,AAAA', packVersion: 7 });
  assert.equal(proj.app, 'bbb-project');
  assert.equal(proj.version, 1);
  const back = importProject(JSON.parse(JSON.stringify(proj)));
  assert.equal(back.model.namespace, 'demo');
  assert.equal(back.model.block_props.destroy_time, 3);
  assert.equal(back.model.block_props.category, 'nature');
  assert.deepEqual(back.model.block_props.collision_boxes, [{ origin: [-8, 0, -8], size: [16, 8, 16] }]);
  assert.deepEqual(back.model.block_props.selection_box, { origin: [-8, 0, -8], size: [16, 4, 16] });
  assert.equal(back.textureDataUrl, 'data:image/png;base64,AAAA');
  assert.equal(back.packVersion, 7);
  assert.throws(() => importProject({ minecraft_geometry: [] }), /not a BlockBenchBlock project/);
  const bare = normalizeModel({ bones: [] });
  assert.equal(bare.namespace, 'bbb');
  assert.equal(bare.block_props.category, 'construction');
});

ok('editable collision/selection boxes: multi-box export, 1.26.0 bump, BBB034', () => {
  // The stairs preset ships one collision box per step (3 boxes).
  const def = exportSnippets(PRESETS.stairs());
  assert.equal(def.block_definition.format_version, '1.26.0');
  const presetBoxes = def.block_definition['minecraft:block'].components['minecraft:collision_box'];
  assert.equal(presetBoxes.length, 3);
  assert.equal(presetBoxes[2].size[1], 4);
  // A single-box model still exports at the 1.21.50 baseline.
  const single = exportSnippets(PRESETS.full());
  assert.equal(single.block_definition.format_version, '1.21.50');
  assert.equal(single.block_definition['minecraft:block'].components['minecraft:collision_box'].size[1], 16);

  const m = PRESETS.stairs();
  m.block_props.collision_boxes = [
    { origin: [-8, 0, -8], size: [16, 8, 16] },
    { origin: [-8, 8, -8], size: [16, 8, 8] },
  ];
  m.block_props.selection_box = { origin: [-8, 0, -8], size: [16, 16, 16] };
  const s = exportSnippets(m);
  const comps = s.block_definition['minecraft:block'].components;
  // Arrays were released without the Upcoming Creator Features
  // experiment in 1.26.0 (MS Learn); 1.21.130 would need it enabled.
  assert.equal(s.block_definition.format_version, '1.26.0');
  assert.deepEqual(comps['minecraft:collision_box'], m.block_props.collision_boxes);
  assert.deepEqual(comps['minecraft:selection_box'], m.block_props.selection_box);
  assert.deepEqual(s.voxel_shape['minecraft:collision_box'], m.block_props.collision_boxes);
  const packs = buildAddonPacks(m);
  const bpMan = JSON.parse(dec(packs.bp.find(([n]) => n === 'manifest.json')[1]));
  const rpMan = JSON.parse(dec(packs.rp.find(([n]) => n === 'manifest.json')[1]));
  assert.deepEqual(bpMan.header.min_engine_version, [1, 26, 0]);
  assert.deepEqual(rpMan.header.min_engine_version, [1, 26, 0]);
  const packedDef = JSON.parse(dec(packs.bp.find(([n]) => n === 'blocks/stairs_block.json')[1]));
  assert.equal(packedDef.format_version, '1.26.0');

  const tall = PRESETS.full();
  tall.block_props.collision_boxes = [{ origin: [-8, 0, -8], size: [16, 20, 16] }];
  const tallS = exportSnippets(tall);
  assert.equal(tallS.block_definition.format_version, '1.26.0');
  assert.equal(tallS.block_definition['minecraft:block'].components['minecraft:collision_box'].size[1], 20);

  const badSel = PRESETS.full();
  badSel.block_props.selection_box = { origin: [-8, 0, -8], size: [16, 17, 16] };
  assert.ok(validateModel(badSel).some((i) => i.code === 'BBB034' && i.level === 'error'));
  const badCol = PRESETS.full();
  badCol.block_props.collision_boxes = [
    { origin: [-9, 0, -8], size: [16, 16, 16] },
    { origin: [-8, 0, -8], size: [16, -1, 16] },
  ];
  assert.equal(validateModel(badCol).filter((i) => i.code === 'BBB034').length, 2);
  const many = PRESETS.full();
  many.block_props.collision_boxes = Array.from({ length: 17 }, () => ({ origin: [-8, 0, -8], size: [16, 16, 16] }));
  assert.ok(validateModel(many).some((i) => i.code === 'BBB034' && /at most 16/.test(i.message)));
});

ok('pack rejects a non-PNG texture instead of embedding it verbatim', () => {
  const bogus = new TextEncoder().encode('{"format_version":"1.12.0"}');
  assert.throws(() => buildAddonPacks(PRESETS.slab(), { texturePng: bogus }), /invalid texture PNG/);
  assert.throws(() => buildAddon(PRESETS.slab(), { texturePng: bogus }), /invalid texture PNG/);
  // No texturePng at all still packs (placeholder generated), as before.
  const packs = buildAddonPacks(PRESETS.slab());
  assert.ok(packs.rp.some(([n]) => n === 'textures/blocks/slab_block.png'));
});

ok('left panel layout: Model section is not squeezed out by the tree/block panels', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const css = readFileSync(join(root, 'web', 'style.css'), 'utf8');
  // The outliner tree must be shrinkable and the two .props sections must
  // share the remaining height with min-height:0 (previously .tree was
  // flex:none and .props shrank by content size, hiding the Format field
  // behind the Model panel's scroll).
  const tree = css.match(/\.tree\s*\{[^}]*\}/)[0];
  assert.ok(!/flex:\s*none/.test(tree), `.tree must shrink: ${tree}`);
  const props = css.match(/\.props\s*\{[^}]*\}/)[0];
  assert.match(props, /flex:\s*1\s+1\s+0/);
  assert.match(props, /min-height:\s*0/);
});

ok('on load, menus and drop hint are hidden ([hidden] beats display rules)', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const css = readFileSync(join(root, 'web', 'style.css'), 'utf8');
  // .dropdown (display:flex) and #drop-hint (display:grid) would otherwise
  // override the UA [hidden] rule and show on load, blocking buttons.
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important/, 'style.css needs the [hidden] rule');
  const html = readFileSync(join(root, 'web', 'index.html'), 'utf8');
  for (const id of ['menu-new', 'menu-export', 'drop-hint']) {
    const m = html.match(new RegExp(`id="${id}"[^>]*`));
    assert.ok(m && /\bhidden\b/.test(m[0]), `#${id} must start hidden`);
  }
});

ok('committed examples/*.geo.json validate cleanly and match preset exports', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const files = readdirSync(join(root, 'examples')).filter((f) => f.endsWith('.geo.json')).sort();
  assert.ok(files.length >= 5, files.join(','));
  const byPreset = { 'full_cube.geo.json': 'full', 'slab.geo.json': 'slab', 'pillar.geo.json': 'pillar', 'stairs.geo.json': 'stairs', 'crate.geo.json': 'crate' };
  for (const f of files) {
    const fileJson = JSON.parse(readFileSync(join(root, 'examples', f), 'utf8'));
    const model = importGeometry(fileJson);
    const errs = validateModel(model).filter((i) => i.level === 'error');
    assert.deepEqual(errs, [], `${f}: ${JSON.stringify(errs)}`);
    // export -> import is stable
    const again = importGeometry(exportGeometry(model));
    assert.deepEqual(computeBounds(again), computeBounds(model), f);
    // preset exports must match the committed files exactly (drift guard
    // shared with the Rust test of the same name)
    const preset = byPreset[f];
    if (preset) assert.deepStrictEqual(exportGeometry(PRESETS[preset]()), fileJson, `${f} != PRESETS.${preset} export`);
  }
});

ok('collision versions: 1.26.70 uses min/max, min/max input converts back', () => {
  assert.deepEqual(parseSemver('1.26.70'), [1, 26, 70]);
  assert.equal(parseSemver('banana'), null);
  assert.equal(parseSemver('1.26'), null);
  assert.ok(cmpSemver([1, 26, 0], [1, 26, 70]) < 0);
  assert.ok(cmpSemver([1, 21, 50], [1, 26, 0]) < 0);

  const m = PRESETS.full();
  m.format_version = '1.26.70';
  m.block_props.collision_boxes = [
    { origin: [-8, 0, -8], size: [16, 8, 16] },
    { origin: [-8, 8, -8], size: [16, 16, 16] },
  ];
  const s = exportSnippets(m);
  assert.equal(s.block_definition.format_version, '1.26.70');
  // min/max are corner-based (0..16, X unmirrored) per the 26.60.28
  // manual conversion — NOT origin/origin+size (deep test 2 item 3).
  assert.deepEqual(s.block_definition['minecraft:block'].components['minecraft:collision_box'], [
    { min: [0, 0, 0], max: [16, 8, 16] },
    { min: [0, 8, 0], max: [16, 24, 16] },
  ]);
  // The changelog's worked example: origin [-8,0,-8] size [12,24,8]
  // -> min [4,0,0] max [16,24,8].
  const ex = PRESETS.full();
  ex.format_version = '1.26.70';
  ex.block_props.collision_boxes = [{ origin: [-8, 0, -8], size: [12, 24, 8] }];
  assert.deepEqual(exportSnippets(ex).block_definition['minecraft:block'].components['minecraft:collision_box'],
    [{ min: [4, 0, 0], max: [16, 24, 8] }]);
  // From 1.26.60 the value is always an array, even for one box;
  // at 1.26.60 it stays origin/size, at 1.26.70 it is min/max.
  const m60 = PRESETS.full();
  m60.format_version = '1.26.60';
  m60.block_props.collision_boxes = [{ origin: [-8, 0, -8], size: [16, 16, 16] }];
  assert.deepEqual(exportSnippets(m60).block_definition['minecraft:block'].components['minecraft:collision_box'],
    [{ origin: [-8, 0, -8], size: [16, 16, 16] }]);
  // Selection box stays origin/size at every version.
  assert.ok('origin' in s.block_definition['minecraft:block'].components['minecraft:selection_box']);
  assert.ok(!validateModel(m).some((i) => i.code === 'BBB002'));

  // Model already targeting >= 1.26.0 keeps its version for arrays.
  const m2 = PRESETS.full();
  m2.format_version = '1.26.0';
  m2.block_props.collision_boxes = [
    { origin: [-8, 0, -8], size: [16, 8, 16] },
    { origin: [-8, 8, -8], size: [16, 8, 16] },
  ];
  const s2 = exportSnippets(m2);
  assert.equal(s2.block_definition.format_version, '1.26.0');
  assert.deepEqual(s2.block_definition['minecraft:block'].components['minecraft:collision_box'][0],
    { origin: [-8, 0, -8], size: [16, 8, 16] });

  // {min, max} input (e.g. a 1.26.70 file) normalises back to
  // centre-based origin/size (inverse conversion).
  const props = defaultBlockProps({ collision_boxes: [{ min: [4, 0, 0], max: [16, 24, 8] }] });
  assert.deepEqual(props.collision_boxes, [{ origin: [-8, 0, -8], size: [12, 24, 8] }]);
  const propsFull = defaultBlockProps({ collision_boxes: [{ min: [0, 0, 0], max: [16, 24, 16] }] });
  assert.deepEqual(propsFull.collision_boxes, [{ origin: [-8, 0, -8], size: [16, 24, 16] }]);
});

ok('damaged geometry import: strict errors, multi-geometry warning (deep test)', () => {
  const wrap = (cubes, extra = {}) => ({
    format_version: '1.12.0',
    'minecraft:geometry': [{ description: { identifier: 'geometry.x' }, bones: [{ name: 'b', cubes }], ...extra }],
  });
  // Missing size must not become a silent [1,1,1].
  assert.throws(() => importGeometry(wrap([{ origin: [0, 0, 0] }])), /missing the required "size"/);
  // Non-numeric size component.
  assert.throws(() => importGeometry(wrap([{ origin: [0, 0, 0], size: ['big', 8, 8] }])), /must be an array of three numbers/);
  // Short vector.
  assert.throws(() => importGeometry(wrap([{ origin: [0, 0], size: [1, 1, 1] }])), /origin must be an array of three numbers/);
  // Bones not an array (was: "(g.bones || []).map is not a function").
  assert.throws(() => importGeometry({
    format_version: '1.12.0',
    'minecraft:geometry': [{ description: { identifier: 'geometry.x' }, bones: { not: 'array' } }],
  }), /"bones" must be an array/);
  // Cube not an object.
  assert.throws(() => importGeometry(wrap([42])), /must be an object/);
  // Geometry entry not an object.
  assert.throws(() => importGeometry({ 'minecraft:geometry': [null] }), /must be an object/);
  // Malformed per-face entries are errors here AND in the Rust
  // importer (deep test 2 small: numeric material_instance used to
  // error only in the editor via BBB028 and pass the Rust check).
  const faceWrap = (uv) => wrap([{ origin: [0, 0, 0], size: [16, 16, 16], uv }]);
  assert.throws(() => importGeometry(faceWrap({ north: { uv: [0, 0], uv_size: [16, 16], material_instance: 5 } })), /material_instance must be a string/);
  assert.throws(() => importGeometry(faceWrap({ north: { uv: 'bad', uv_size: [16, 16] } })), /uv\.north\.uv must be an array of two numbers/);
  assert.throws(() => importGeometry(faceWrap({ north: { uv: [0, 0], uv_size: 'bad' } })), /uv_size must be an array of two numbers/);
  assert.throws(() => importGeometry(faceWrap({ north: { uv: [0, 0], uv_size: [16, 16], uv_rotation: 'bad' } })), /uv_rotation must be a number/);
  assert.throws(() => importGeometry(faceWrap({ north: 'bad' })), /uv\.north must be an object/);
  assert.throws(() => importGeometry(faceWrap({ north: [0, 0, 16, 16] })), /uv\.north must be an object/);
  // Numeric bone names: renamed with warnings (as the Rust importer
  // does), so no BBB006 duplicate-name error afterwards.
  const named = importGeometry({
    format_version: '1.12.0',
    'minecraft:geometry': [{ description: { identifier: 'geometry.x' }, bones: [
      { name: 1, cubes: [{ origin: [0, 0, 0], size: [16, 16, 16] }] },
      { name: 1, cubes: [{ origin: [0, 0, 0], size: [8, 8, 8] }] },
    ] }],
  });
  assert.deepEqual(named.bones.map((b) => b.name), ['bone0', 'bone1']);
  assert.ok((named.importWarnings || []).filter((w) => /name must be a string/.test(w)).length === 2);
  assert.ok(!validateModel(named).some((i) => i.code === 'BBB006'));
  // Two geometries: first imported, warning attached (not silent loss).
  const two = wrap([{ origin: [0, 0, 0], size: [16, 16, 16] }]);
  two['minecraft:geometry'].push({ description: { identifier: 'geometry.second' }, bones: [{ name: 'b2', cubes: [{ origin: [0, 0, 0], size: [4, 4, 4] }] }] });
  const m = importGeometry(two);
  assert.equal(m.identifier, 'geometry.x');
  assert.ok((m.importWarnings || []).some((w) => /2 geometries/.test(w)));
  // Well-formed file imports with no warnings.
  const good = importGeometry(wrap([{ origin: [0, 0, 0], size: [16, 16, 16] }]));
  assert.equal(good.importWarnings, undefined);
});

console.log(`\n${passed} tests passed`);
