// Behaviour tests for web/core.js — the spec the Rust binary mirrors.
// Run: node tests/core.test.mjs   (exits non-zero on failure)
import assert from 'node:assert';
import {
  PRESETS, validateModel, exportGeometry, importGeometry, computeBounds,
  boxUvRects, resolveFaceUv, renderPixels, FACES, makeModel, makeBone, makeCube,
} from '../web/core.js';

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

ok('full preset bounds are the unit block', () => {
  const b = computeBounds(PRESETS.full());
  assert.deepEqual(b.min, [0, 0, 0]);
  assert.deepEqual(b.max, [16, 16, 16]);
});

ok('slab bounds are half height', () => {
  const b = computeBounds(PRESETS.slab());
  assert.deepEqual(b.max, [16, 8, 16]);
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
  assert.deepEqual(lid.faces.up.uv, [32, 32]);
  const handle = cubes.find((c) => c.rotation[2] === 45);
  assert.ok(handle, 'rotated handle cube survives round-trip');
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

console.log(`\n${passed} tests passed`);
