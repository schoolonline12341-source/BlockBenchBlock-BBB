// Behaviour tests for the BBB-native plugins in plugins/.
// Run: node tests/plugins.test.mjs   (exits non-zero on failure)
import assert from 'node:assert';
import { readFileSync, existsSync, mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import {
  PRESETS, validateModel, makeModel, makeBone, makeCube, boxUvRects, FACES, renderPixels,
} from '../web/core.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'plugins', 'manifest.json'), 'utf8'));
const plugins = new Map();
for (const entry of manifest.plugins) {
  plugins.set(entry.id, (await import(`../plugins/${entry.id}/${entry.id}.js`)).default);
}
const act = (id, actionId) => {
  const p = plugins.get(id);
  const a = p.actions.find((x) => x.id === actionId);
  assert.ok(a, `${id} action ${actionId} exists`);
  return a;
};
const errs = (m) => validateModel(m).filter((i) => i.level === 'error');
const tex = (w, h, px) => {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(px(x, y), (y * w + x) * 4);
  return { width: w, height: h, data };
};
const pxAt = (t, x, y) => [...t.data.subarray((y * t.width + x) * 4, (y * t.width + x) * 4 + 4)];

let passed = 0;
function ok(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (e) { console.error(`FAIL - ${name}: ${e.message}`); process.exitCode = 1; }
}

ok('all 15 plugin folders exist with working module + README (consent + AI usage)', () => {
  assert.equal(manifest.plugins.length, 15);
  assert.equal(plugins.size, 15);
  for (const entry of manifest.plugins) {
    const dir = join(ROOT, 'plugins', entry.id);
    assert.ok(existsSync(join(dir, `${entry.id}.js`)), `${entry.id}.js exists`);
    const readme = join(dir, 'README.md');
    assert.ok(existsSync(readme), `${entry.id}/README.md exists`);
    const text = readFileSync(readme, 'utf8');
    assert.match(text, /never run this plugin unless/i, `${entry.id} README states the consent rule`);
    assert.match(text, /How an AI uses it/, `${entry.id} README documents AI usage`);
    assert.ok(text.includes(entry.upstream.url), `${entry.id} README credits upstream`);
    const mod = plugins.get(entry.id);
    assert.equal(mod.id, entry.id);
    assert.ok(Array.isArray(mod.actions) && mod.actions.length >= 1, `${entry.id} has actions`);
    for (const a of mod.actions) {
      assert.equal(typeof a.run, 'function', `${entry.id}.${a.id} is callable`);
      assert.ok(a.params && typeof a.params === 'object', `${entry.id}.${a.id} declares param defaults`);
    }
  }
  // No stray plugin folders without a manifest entry (or vice versa).
  const dirs = readdirSync(join(ROOT, 'plugins')).filter((d) => existsSync(join(ROOT, 'plugins', d, `${d}.js`)));
  assert.deepEqual(dirs.sort(), manifest.plugins.map((p) => p.id).sort());
});

ok('manifest.json matches the plugin modules (ids, titles, actions, kinds, param keys)', () => {
  for (const entry of manifest.plugins) {
    const mod = plugins.get(entry.id);
    assert.equal(entry.title, mod.title, entry.id);
    assert.equal(entry.description, mod.description, entry.id);
    assert.deepEqual(entry.actions.map((a) => a.id), mod.actions.map((a) => a.id), entry.id);
    for (let i = 0; i < entry.actions.length; i++) {
      assert.equal(entry.actions[i].kind, mod.actions[i].kind, `${entry.id}.${entry.actions[i].id} kind`);
      assert.deepEqual(
        Object.keys(entry.actions[i].params).sort(),
        Object.keys(mod.actions[i].params).filter((k) => mod.actions[i].params[k] !== undefined).sort(),
        `${entry.id}.${entry.actions[i].id} param keys`,
      );
    }
  }
});

ok('AI consent rule is stated in repo README and plugins/README', () => {
  const rootReadme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const pluginsReadme = readFileSync(join(ROOT, 'plugins', 'README.md'), 'utf8');
  for (const [name, text] of [['README.md', rootReadme], ['plugins/README.md', pluginsReadme]]) {
    assert.match(text, /never\*{0,2} run a plugin unless/i, `${name} states the consent rule`);
    assert.match(text, /suggest/i, `${name} allows suggesting`);
  }
  assert.match(pluginsReadme, /--consent/, 'plugins README documents the --consent gate');
});

ok('wizard createBlock: guided answers produce a valid model with props set', () => {
  const m = act('minecraft_block_wizard', 'createBlock').run({}, {
    name: 'Ruby Block', namespace: 'gem', preset: 'slab', display_name: 'Ruby Block',
    light_emission: 7, destroy_time: 2.5, sound: 'glass',
  });
  assert.equal(m.model.identifier, 'geometry.ruby_block');
  assert.equal(m.model.namespace, 'gem');
  assert.equal(m.model.block_props.light_emission, 7);
  assert.equal(m.model.block_props.destroy_time, 2.5);
  assert.equal(m.model.block_props.sound, 'glass');
  assert.deepEqual(errs(m.model), [], JSON.stringify(errs(m.model)));
  const cross = act('minecraft_block_wizard', 'createBlock').run({}, { name: 'fern', preset: 'cross' });
  assert.equal(cross.model.block_props.render_method, 'alpha_test');
  assert.throws(() => act('minecraft_block_wizard', 'createBlock').run({}, { namespace: 'minecraft' }), /BBB026/);
  assert.throws(() => act('minecraft_block_wizard', 'createBlock').run({}, { preset: 'spaceship' }), /unknown preset/);
});

ok('wizard rejects invalid render_method values at apply time (not just validation)', () => {
  assert.throws(
    () => act('minecraft_block_wizard', 'createBlock').run({}, { name: 'x', render_method: 'banana' }),
    /invalid render_method "banana"/,
  );
  const m = PRESETS.full();
  assert.throws(
    () => act('minecraft_block_wizard', 'applySettings').run(m, { render_method: 'banana' }),
    /invalid render_method/,
  );
});

ok('wizard settings prefilled from the model do not overwrite untouched choices', () => {
  // Simulates the editor form after the fix: fields are prefilled from
  // the current block_props, so an unchanged Run sends those values
  // back — alpha_test must survive (previously the plugin defaults
  // clobbered it to opaque).
  const cross = act('minecraft_block_wizard', 'createBlock').run({}, { name: 'fern', preset: 'cross' }).model;
  assert.equal(cross.block_props.render_method, 'alpha_test');
  const bp = cross.block_props;
  const prefilled = {
    render_method: bp.render_method, category: bp.category, sound: bp.sound,
    name: cross.identifier.replace(/^geometry\./, ''), namespace: cross.namespace,
  };
  const r = act('minecraft_block_wizard', 'applySettings').run(cross, prefilled);
  assert.equal(r.model.block_props.render_method, 'alpha_test');
  // And sending only the changed field leaves everything else alone.
  const r2 = act('minecraft_block_wizard', 'applySettings').run(cross, { friction: 0.5 });
  assert.equal(r2.model.block_props.render_method, 'alpha_test');
  assert.equal(r2.model.block_props.friction, 0.5);
});

ok('shape_generator caps radius/height/segments instead of generating warning spam', () => {
  const gen = act('shape_generator', 'generateShape');
  assert.throws(() => gen.run(PRESETS.full(), { radius: 100 }), /radius must be <= 14/);
  assert.throws(() => gen.run(PRESETS.full(), { height: 31 }), /height must be <= 30/);
  assert.throws(() => gen.run(PRESETS.full(), { segments: 2 }), /segments must be an integer in 3\.\.64/);
  assert.throws(() => gen.run(PRESETS.full(), { segments: 500 }), /segments must be an integer in 3\.\.64/);
});

ok('wizard applySettings: changes props only, input untouched', () => {
  const src = PRESETS.full();
  const before = JSON.stringify(src);
  const r = act('minecraft_block_wizard', 'applySettings').run(src, { friction: 0.9, name: 'icy_block' });
  assert.equal(JSON.stringify(src), before, 'input not mutated');
  assert.equal(r.model.identifier, 'geometry.icy_block');
  assert.equal(r.model.block_props.friction, 0.9);
  assert.equal(r.model.bones[0].cubes.length, src.bones[0].cubes.length);
});

ok('transforms: preview is side-effect free; apply bakes move/scale/rotate', () => {
  const src = PRESETS.slab();
  const before = JSON.stringify(src);
  const prev = act('bedrock_block_transforms', 'previewTransform').run(src, { move: [4, 0, 0] });
  assert.equal(JSON.stringify(src), before, 'preview must not mutate');
  assert.ok(prev.report.boundsAfter.min[0] > prev.report.boundsBefore.min[0]);
  assert.deepEqual(prev.model, src);
  const applied = act('bedrock_block_transforms', 'applyTransform').run(src, { move: [2, 0, 0], scale: [2, 1, 1], rotate: [0, 90, 0] });
  const cube = applied.model.bones[0].cubes[0];
  // Pivot [0,8,0], origin [-8,0,-8]: scale x2 -> [-16,-8,-8] relative;
  // rotateY 90 swings z=-8 into x -> x=-8; + pivot 0 + move 2 -> -6.
  assert.equal(cube.origin[0], -6);
  assert.equal(cube.size[0], 32);
  assert.equal(cube.rotation[1], 90);
  assert.equal(JSON.stringify(src), before, 'apply must not mutate input');
});

ok('multi-collision: fromCubes generates BBB034 boxes; merge + clear work', () => {
  const r = act('block_multi_collisions', 'fromCubes').run(PRESETS.stairs(), {});
  assert.equal(r.model.block_props.collision_boxes.length, 3);
  assert.deepEqual(r.model.block_props.collision_boxes[0], { origin: [-8, 0, -8], size: [16, 6, 16] });
  assert.deepEqual(errs(r.model), [], JSON.stringify(errs(r.model)));
  const m2 = PRESETS.full();
  m2.block_props.collision_boxes = [
    { origin: [-8, 0, -8], size: [8, 16, 16] },
    { origin: [0, 0, -8], size: [8, 16, 16] },
    { origin: [-8, 0, -8], size: [8, 16, 16] },
  ];
  const merged = act('block_multi_collisions', 'mergeAdjacent').run(m2, {});
  assert.deepEqual(merged.model.block_props.collision_boxes, [{ origin: [-8, 0, -8], size: [16, 16, 16] }]);
  assert.equal(merged.report.merges, 1);
  const cleared = act('block_multi_collisions', 'clearBoxes').run(m2, {});
  assert.deepEqual(cleared.model.block_props.collision_boxes, []);
});

ok('optimize: removes both sides of a shared internal face; leaves exposed faces', () => {
  const model = makeModel({
    bones: [makeBone({ cubes: [
      makeCube({ name: 'a', origin: [0, 0, 0], size: [8, 16, 16] }),
      makeCube({ name: 'b', origin: [8, 0, 0], size: [8, 16, 16] }),
    ] })],
  });
  const r = act('optimize', 'hideConcealedFaces').run(model, {});
  assert.ok(r.report.removedFaces.includes('bb_main/a:east'), r.report.removedFaces.join(','));
  assert.ok(r.report.removedFaces.includes('bb_main/b:west'), r.report.removedFaces.join(','));
  assert.equal(r.report.removed, 2);
  const [a, b] = r.model.bones[0].cubes;
  assert.equal(a.faces.east, undefined);
  assert.ok(a.faces.north, 'exposed faces stay');
  assert.equal(b.faces.west, undefined);
  assert.equal(model.bones[0].cubes[0].uv_mode, 'box', 'input not mutated');
  const solo = act('optimize', 'hideConcealedFaces').run(PRESETS.full(), {});
  assert.equal(solo.report.removed, 0);
});

ok('optimize removeHiddenCubes drops invisible cubes only', () => {
  const model = PRESETS.pillar();
  model.bones[0].cubes[0].visible = false;
  const r = act('optimize', 'removeHiddenCubes').run(model, {});
  assert.equal(r.report.removed, 1);
  assert.equal(r.model.bones[0].cubes.length, 2);
});

ok('plaster: insets every face rect, preserves centre + flipped convention', () => {
  const model = makeModel({ bones: [makeBone({ cubes: [makeCube({ name: 'c', origin: [0, 0, 0], size: [16, 16, 16], uv: [0, 0] })] })] });
  const r = act('plaster', 'plasterUVs').run(model, { inset: 0.5 });
  const cube = r.model.bones[0].cubes[0];
  assert.equal(cube.uv_mode, 'per-face', 'box cube converted');
  // Box north rect is uv [16,16] size [16,16]; centre [24,24] preserved.
  assert.deepEqual(cube.faces.north.uv, [16.5, 16.5]);
  assert.deepEqual(cube.faces.north.uv_size, [15, 15]);
  assert.equal(r.report.facesInset, 6);
  const flipped = makeModel({ bones: [makeBone({ cubes: [makeCube({
    name: 'f', origin: [0, 0, 0], size: [16, 16, 16], uv_mode: 'per-face',
    faces: { up: { uv: [16, 16], uv_size: [-16, -16], rotation: 0, material_instance: null } },
  })] })] });
  const r2 = act('plaster', 'plasterUVs').run(flipped, { inset: 0.5 });
  // Rect spans 0..16 on both axes; inset -> 0.5..15.5, flipped sign kept.
  assert.deepEqual(r2.model.bones[0].cubes[0].faces.up.uv, [15.5, 15.5]);
  assert.deepEqual(r2.model.bones[0].cubes[0].faces.up.uv_size, [-15, -15]);
});

ok('repeat_it: stepped copies for cubes and whole bones', () => {
  const src = makeModel({ bones: [makeBone({ cubes: [makeCube({ name: 'step', origin: [0, 0, 0], size: [4, 4, 4] })] })] });
  const r = act('repeat_it', 'repeatCubes').run(src, { count: 2, offset: [0, 8, 0], cube_names: ['step'] });
  assert.equal(r.model.bones[0].cubes.length, 3);
  assert.deepEqual(r.model.bones[0].cubes.map((c) => c.name), ['step', 'step_r1', 'step_r2']);
  assert.deepEqual(r.model.bones[0].cubes[2].origin, [0, 16, 0]);
  const rb = act('repeat_it', 'repeatBone').run(PRESETS.pillar(), { count: 1, offset: [16, 0, 0], bone_name: 'bb_main' });
  assert.equal(rb.model.bones.length, 2);
  assert.equal(rb.model.bones[1].cubes[0].origin[0], 10); // shaft -6 + 16
});

ok('true_mirror: copy adds a mirrored twin; replace mirrors in place; rest untouched', () => {
  const src = makeModel({ bones: [makeBone({ cubes: [
    makeCube({ name: 'arm', origin: [-8, 0, -2], size: [4, 16, 4], rotation: [0, 45, 0] }),
    makeCube({ name: 'keep', origin: [3, 1, 3], size: [2, 2, 2] }),
  ] })] });
  const copy = act('true_mirror', 'mirrorCubes').run(src, { plane: 'x', at: 0, mode: 'copy', cube_names: ['arm'] });
  assert.equal(copy.model.bones[0].cubes.length, 3);
  const twin = copy.model.bones[0].cubes.find((c) => c.name === 'arm_mirror');
  assert.equal(twin.origin[0], 4); // 2*0 - (-8 + 4)
  assert.equal(twin.rotation[1], -45);
  assert.deepEqual(copy.model.bones[0].cubes[1], src.bones[0].cubes[1], 'asymmetric detail untouched');
  const rep = act('true_mirror', 'mirrorCubes').run(src, { plane: 'x', at: 0, mode: 'replace', cube_names: ['arm'] });
  assert.equal(rep.model.bones[0].cubes.length, 2);
  assert.equal(rep.model.bones[0].cubes[0].origin[0], 4);
});

ok('shape_generator: cylinder/sphere/pyramid generate valid cube sets', () => {
  const empty = makeModel({ bones: [makeBone({ cubes: [] })] });
  const cyl = act('shape_generator', 'generateShape').run(empty, { shape: 'cylinder', segments: 8, radius: 6, height: 12 });
  assert.equal(cyl.report.cubesAdded, 8);
  assert.deepEqual(errs(cyl.model), [], JSON.stringify(errs(cyl.model)));
  const pyr = act('shape_generator', 'generateShape').run(empty, { shape: 'pyramid', height: 8, step: 2, radius: 6, replace: true });
  assert.equal(pyr.report.cubesAdded, 4);
  assert.equal(pyr.model.bones[0].cubes[0].size[0], 14); // widest layer first
  const sph = act('shape_generator', 'generateShape').run(empty, { shape: 'sphere', radius: 5, step: 2 });
  assert.ok(sph.report.cubesAdded > 3, `sphere cubes ${sph.report.cubesAdded}`);
});

ok('quick_box_uv_layout: exact-match conversion, skip unmatched, force overrides', () => {
  const size = [4, 8, 2], off = [10, 20];
  const rects = boxUvRects(size, off);
  const faces = {};
  for (const f of FACES) faces[f] = { uv: [...rects[f].uv], uv_size: [...rects[f].uv_size], rotation: 0, material_instance: null };
  const model = makeModel({ bones: [makeBone({ cubes: [makeCube({ name: 'c', origin: [0, 0, 0], size, uv_mode: 'per-face', faces })] })] });
  const r = act('quick_box_uv_layout', 'toBoxUv').run(model, {});
  assert.equal(r.report.converted, 1);
  assert.equal(r.model.bones[0].cubes[0].uv_mode, 'box');
  assert.deepEqual(r.model.bones[0].cubes[0].uv, off);
  assert.equal(r.model.bones[0].cubes[0].faces, null);
  const back = act('quick_box_uv_layout', 'toPerFaceUv').run(r.model, {});
  assert.equal(back.model.bones[0].cubes[0].uv_mode, 'per-face');
  assert.deepEqual(back.model.bones[0].cubes[0].faces.north.uv, rects.north.uv);
  const odd = makeModel({ bones: [makeBone({ cubes: [makeCube({
    name: 'o', origin: [0, 0, 0], size, uv_mode: 'per-face',
    faces: { north: { uv: [3, 3], uv_size: [4, 8] } },
  })] })] });
  const skipped = act('quick_box_uv_layout', 'toBoxUv').run(odd, {});
  assert.equal(skipped.report.converted, 0);
  const forced = act('quick_box_uv_layout', 'toBoxUv').run(odd, { force: true, uv: [10, 20] });
  assert.equal(forced.report.converted, 1);
  assert.deepEqual(forced.model.bones[0].cubes[0].uv, [10, 20]);
});

ok('simplify: rounds awkward values to the grid', () => {
  const model = makeModel({ bones: [makeBone({ cubes: [makeCube({
    name: 'c', origin: [0.99, 0, 0], size: [0.99, 4.24, 4], uv: [4.6, 0],
  })] })] });
  const r = act('simplify', 'simplifyModel').run(model, { grid: 0.5, uv_grid: 1 });
  const cube = r.model.bones[0].cubes[0];
  assert.equal(cube.origin[0], 1);
  assert.equal(cube.size[0], 1);
  assert.equal(cube.size[1], 4);
  assert.equal(cube.uv[0], 5);
  assert.ok(r.report.componentsChanged > 0);
});

ok('palette_swap: exact map recolours + preserves alpha/input; HSV shift recolours family', () => {
  const t = tex(2, 1, (x) => x === 0 ? [255, 0, 0, 200] : [10, 20, 30, 255]);
  const before = [...t.data];
  const swapped = act('palette_swap', 'swapColors').run({ texture: t }, { map: { '#FF0000': '#00FF00' } });
  assert.deepEqual(pxAt(swapped.texture, 0, 0), [0, 255, 0, 200]);
  assert.deepEqual(pxAt(swapped.texture, 1, 0), [10, 20, 30, 255]);
  assert.deepEqual([...t.data], before, 'input texture not mutated');
  const shifted = act('palette_swap', 'shiftHsv').run({ texture: t }, { hue: 120, saturation: 1, value: 1 });
  assert.deepEqual(pxAt(shifted.texture, 0, 0), [0, 255, 0, 200]);
});

ok('baked_ambient_occlusion: up/side/down factors land in the right face rects', () => {
  const t = tex(64, 32, () => [200, 200, 200, 255]); // full 16-cube box layout is 64 wide
  const model = makeModel({ texture_width: 64, texture_height: 32, bones: [makeBone({ cubes: [makeCube({ name: 'c', origin: [-8, 0, -8], size: [16, 16, 16], uv: [0, 0] })] })] });
  const r = act('baked_ambient_occlusion', 'bakeAO').run(
    { model, texture: t },
    { up: 1.0, side: 0.92, down: 0.72, edge_darkening: 0 },
  );
  assert.equal(r.report.facesShaded, 6);
  assert.deepEqual(pxAt(r.texture, 20, 4), [200, 200, 200, 255], 'up rect (uv 16,0)');
  assert.deepEqual(pxAt(r.texture, 36, 4), [144, 144, 144, 255], 'down rect (uv 32,0) x0.72');
  assert.deepEqual(pxAt(r.texture, 20, 20), [184, 184, 184, 255], 'north rect (uv 16,16) x0.92');
});

ok('noise: seeded reproducibility, channel mask, selection rect', () => {
  const t = tex(4, 4, () => [100, 100, 100, 255]);
  const a = act('let_there_be_noise', 'addNoise').run({ texture: t }, { amount: 20, seed: 7 });
  const b = act('let_there_be_noise', 'addNoise').run({ texture: t }, { amount: 20, seed: 7 });
  assert.deepEqual([...a.texture.data], [...b.texture.data], 'same seed, same noise');
  const c = act('let_there_be_noise', 'addNoise').run({ texture: t }, { amount: 20, seed: 8 });
  assert.notDeepEqual([...a.texture.data], [...c.texture.data], 'different seed differs');
  assert.deepEqual([...t.data], new Array(64).fill(100).map((v, i) => (i % 4 === 3 ? 255 : v)), 'input not mutated');
  const sel = act('let_there_be_noise', 'addNoise').run({ texture: t }, { amount: 50, seed: 1, selection: { x: 0, y: 0, width: 1, height: 1 } });
  assert.equal(sel.report.texelsTouched, 1);
  const alphaOnly = act('let_there_be_noise', 'addNoise').run({ texture: t }, { amount: 50, seed: 1, channels: 'a' });
  const rgbSame = every(alphaOnly.texture, (p, i) => i % 4 === 3 || p === 100);
  assert.ok(rgbSame, 'alpha-only noise leaves RGB alone');
  function every(tt, fn) { for (let i = 0; i < tt.data.length; i++) if (!fn(tt.data[i], i)) return false; return true; }
});

ok('texture_stitcher: shelf packing placements are exact and non-overlapping', () => {
  const a = { name: 'a', ...tex(16, 16, () => [255, 0, 0, 255]) };
  const b = { name: 'b', ...tex(8, 8, () => [0, 0, 255, 255]) };
  const r = act('texture_stitcher', 'stitch').run({ textures: [a, b] }, { width: 32, padding: 1 });
  assert.deepEqual(r.placements.a, { x: 1, y: 1, width: 16, height: 16 });
  assert.deepEqual(r.placements.b, { x: 19, y: 1, width: 8, height: 8 });
  assert.equal(r.texture.width, 32);
  assert.deepEqual(pxAt(r.texture, 1, 1), [255, 0, 0, 255]);
  assert.deepEqual(pxAt(r.texture, 19, 1), [0, 0, 255, 255]);
  assert.deepEqual(pxAt(r.texture, 0, 0), [0, 0, 0, 0], 'padding stays transparent');
});

ok('wrapModelUVs is sign-aware: presets gain no BBB016 and render identically', () => {
  const wrapAction = act('repeating_textures', 'wrapModelUVs');
  for (const [name, factory] of Object.entries(PRESETS)) {
    const m = factory();
    const texture = tex(m.texture_width, m.texture_height, (x, y) => [(x * 37) % 256, (y * 53) % 256, ((x + y) * 29) % 256, 255]);
    const before = renderPixels(m, texture, { size: 64 });
    const r = wrapAction.run(m, {});
    assert.equal(validateModel(r.model).filter((i) => i.code === 'BBB016').length, 0, `${name}: no BBB016 after wrap`);
    const after = renderPixels(r.model, texture, { size: 64 });
    assert.deepEqual([...after.data], [...before.data], `${name}: render identical after wrap`);
  }
  // Flipped face (negative uv_size): the low corner anchors the wrap.
  const flipped = makeModel({ texture_width: 16, texture_height: 16, bones: [makeBone({ cubes: [makeCube({
    name: 'f', origin: [0, 0, 0], size: [16, 16, 16], uv_mode: 'per-face',
    faces: { up: { uv: [40, 20], uv_size: [-16, -16] } },
  })] })] });
  const rf = wrapAction.run(flipped, {});
  assert.deepEqual(rf.model.bones[0].cubes[0].faces.up.uv, [24, 20]); // lo 24 -> 8 shift -16, size kept
  assert.deepEqual(rf.model.bones[0].cubes[0].faces.up.uv_size, [-16, -16]);
});

ok('true_mirror on the crate default adds no exact duplicates', () => {
  const r = act('true_mirror', 'mirrorCubes').run(PRESETS.crate(), {});
  const cubes = r.model.bones.flatMap((b) => b.cubes);
  const keys = cubes.map((c) => JSON.stringify([c.origin, c.size, c.pivot, c.rotation, c.uv_mode, c.uv, c.faces]));
  assert.equal(new Set(keys).size, keys.length, 'no exact duplicate cubes');
  assert.ok(r.report.skippedDuplicates >= 1, `skipped ${r.report.skippedDuplicates}`);
  assert.ok(cubes.length < 14, `crate mirror grew to ${cubes.length} cubes (was 14 with duplicates)`);
});

ok('shape_generator cylinder keeps every rotation within 45 degrees (no BBB013)', () => {
  const r = act('shape_generator', 'generateShape').run(PRESETS.full(), {});
  const segs = r.model.bones[0].cubes.slice(-r.report.cubesAdded);
  for (const c of segs) assert.ok(Math.abs(c.rotation[1]) <= 45, `${c.name} rotation ${c.rotation[1]}`);
  assert.equal(validateModel(r.model).filter((i) => i.code === 'BBB013').length, 0);
});

ok('repeat_it defaults stay inside the 30-unit limit on the crate (and warn when exceeded)', () => {
  const def = act('repeat_it', 'repeatCubes').run(PRESETS.crate(), {});
  assert.equal(def.report.exceedsLimit, false);
  assert.equal(validateModel(def.model).filter((i) => i.code === 'BBB021').length, 0);
  const big = act('repeat_it', 'repeatCubes').run(PRESETS.crate(), { offset: [0, 8, 0] });
  assert.equal(big.report.exceedsLimit, true);
  assert.match(big.summary, /WARNING.*30-unit/);
});

ok('repeating_textures: tile repeats pixels; wrapModelUVs wraps origins modulo texture', () => {
  const t = tex(2, 2, (x, y) => [x * 100, y * 100, 0, 255]);
  const tiled = act('repeating_textures', 'tileTexture').run({ texture: t }, { repeat_x: 2, repeat_y: 3 });
  assert.equal(tiled.texture.width, 4);
  assert.equal(tiled.texture.height, 6);
  assert.deepEqual(pxAt(tiled.texture, 3, 5), pxAt(t, 1, 1));
  const model = makeModel({ texture_width: 16, texture_height: 16, bones: [makeBone({ cubes: [makeCube({
    name: 'c', origin: [0, 0, 0], size: [16, 16, 16], uv_mode: 'per-face',
    faces: { north: { uv: [40, 20], uv_size: [32, 16] } },
  })] })] });
  const wrapped = act('repeating_textures', 'wrapModelUVs').run(model, {});
  assert.deepEqual(wrapped.model.bones[0].cubes[0].faces.north.uv, [8, 4]);
  assert.equal(wrapped.report.originsWrapped, 1);
  assert.deepEqual(wrapped.report.oversizeFaces, ['bb_main/c:north']);
});

ok('editor + servers + CLI/MCP wiring for plugins is in place', () => {
  const index = readFileSync(join(ROOT, 'web', 'index.html'), 'utf8');
  assert.match(index, /id="btn-plugins"/);
  assert.match(index, /id="menu-plugins"/);
  const app = readFileSync(join(ROOT, 'web', 'app.js'), 'utf8');
  assert.match(app, /window\.BBBPlugins/);
  assert.match(app, /buildPluginsMenu/);
  assert.match(app, /consent/);
  assert.match(app, /\.\.\/plugins\/\$\{id\}\/\$\{id\}\.js/, 'lazy plugin import path');
  // Plugins-check item 1: menu scrolls (CSS) and is grouped by plugin.
  const css = readFileSync(join(ROOT, 'web', 'style.css'), 'utf8');
  const dropdown = css.match(/\.dropdown\s*\{[^}]*\}/)[0];
  assert.match(dropdown, /max-height:/);
  assert.match(dropdown, /overflow-y:\s*auto/);
  assert.match(css, /\.dropdown \.menu-label/);
  assert.match(app, /menu-label/);
  assert.match(app, /label\.textContent = plugin\.title/, 'menu grouped under plugin names');
  // Plugins-check item 2: a parameter form built from action.params;
  // the menu path must not run actions with bare {} params.
  assert.match(app, /openPluginParamDialog/);
  assert.match(app, /Object\.entries\(action\.params/, 'form fields come from the declared params');
  assert.doesNotMatch(app, /action\.run\(input, \{\}\)/);
  assert.match(app, /plugin-dialog/);
  // Plugins-check item 3: stitcher picks several files in the editor.
  assert.match(app, /pickStitcherFiles/);
  assert.match(index, /id="file-stitch"[^>]*multiple/);
  // Plugins-check (1) item 1: wizard settings prefill from the model.
  assert.match(app, /wizardSettingsPrefill/);
  assert.match(app, /openPluginParamDialog\(plugin, action, prefill\)/);
  // Plugins-check (1) item 2: textureImg may be a canvas (no naturalWidth).
  assert.match(app, /function displayImageSize/);
  assert.match(app, /naturalWidth \|\|/);
  assert.doesNotMatch(app, /state\.textureImg\.naturalWidth/);
  // Plugins-check (1) smalls: render_method is a dropdown; stitcher
  // toast warns that UVs were not remapped.
  assert.match(app, /render_method: RENDER_METHODS/);
  assert.match(app, /UVs and texture size were NOT remapped/);
  const serverRs = readFileSync(join(ROOT, 'src', 'server.rs'), 'utf8');
  assert.match(serverRs, /\/plugins\/manifest\.json/);
  assert.match(serverRs, /\/api\/plugins/);
  for (const entry of manifest.plugins) {
    assert.ok(serverRs.includes(`/plugins/${entry.id}/${entry.id}.js`), `server route for ${entry.id}`);
  }
  const preview = readFileSync(join(ROOT, 'tools', 'preview.mjs'), 'utf8');
  assert.match(preview, /\/api\/plugins/);
  assert.match(preview, /plugins\\\/\(\[a-z_\]\+\)/);
  const mainRs = readFileSync(join(ROOT, 'src', 'main.rs'), 'utf8');
  assert.match(mainRs, /cmd_plugin/);
  assert.match(mainRs, /bbb plugin list/);
  const mcpRs = readFileSync(join(ROOT, 'src', 'mcp.rs'), 'utf8');
  assert.match(mcpRs, /bbb_plugin_list/);
});

ok('runner: refuses without --consent, runs with it, list is read-only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bbb-plugins-'));
  const model = makeModel({ bones: [makeBone({ cubes: [
    makeCube({ name: 'a', origin: [0, 0, 0], size: [8, 16, 16] }),
    makeCube({ name: 'b', origin: [8, 0, 0], size: [8, 16, 16] }),
  ] })] });
  const inPath = join(dir, 'in.json');
  const outPath = join(dir, 'out.json');
  writeFileSync(inPath, JSON.stringify(model));
  const runner = join(ROOT, 'plugins', 'run.mjs');

  const listed = spawnSync(process.execPath, [runner, 'list'], { encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /optimize/);

  const refused = spawnSync(process.execPath, [runner, 'run', 'optimize', 'hideConcealedFaces', '--model', inPath, '--out', outPath], { encoding: 'utf8' });
  assert.notEqual(refused.status, 0, 'run without --consent must be refused');
  assert.match(refused.stderr, /consent/i);
  assert.ok(!existsSync(outPath), 'no output written when refused');

  const ran = spawnSync(process.execPath, [runner, 'run', 'optimize', 'hideConcealedFaces', '--consent', '--model', inPath, '--out', outPath], { encoding: 'utf8' });
  assert.equal(ran.status, 0, ran.stderr);
  const report = JSON.parse(ran.stdout.trim());
  assert.equal(report.plugin, 'optimize');
  assert.match(report.summary, /Removed 2 concealed/);
  const out = JSON.parse(readFileSync(outPath, 'utf8'));
  assert.equal(out.bones[0].cubes[0].faces.east, undefined);
  assert.equal(out.bones[0].cubes[1].faces.west, undefined);
});

console.log(`\n${passed} tests passed`);
