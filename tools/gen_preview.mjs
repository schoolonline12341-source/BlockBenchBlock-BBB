// Render example previews using the shared core rasterizer.
// Run: node tools/gen_preview.mjs  ->  docs/img/{lantern,flower_pot,crystal_block,castle_turret}.png (512x512)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { importGeometry, renderPixels } from '../web/core.js';
import { encodePng } from './png.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Minimal PNG reader for our own generated textures (RGBA8, filter 0 rows,
// non-interlaced). Full decoding lives in the Rust binary (src/png.rs).
function decodePngRgba(path) {
  const buf = readFileSync(path);
  let pos = 8;
  let w = 0, h = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const tag = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (tag === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); }
    if (tag === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * 4 + 1;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    if (raw[y * stride] !== 0) throw new Error(`expected filter 0 in ${path}`);
    out.set(raw.subarray(y * stride + 1, (y + 1) * stride), y * w * 4);
  }
  return { width: w, height: h, data: out };
}

mkdirSync(join(root, 'docs', 'img'), { recursive: true });
const jobs = [
  ['lantern', 'examples/textures/lantern.png', 'docs/img/lantern.png'],
  ['flower_pot', 'examples/textures/flower_pot.png', 'docs/img/flower_pot.png'],
  ['crystal_block', 'examples/textures/crystal_block.png', 'docs/img/crystal_block.png'],
  ['castle_turret', 'examples/textures/castle_turret.png', 'docs/img/castle_turret.png'],
];
for (const [name, texPath, outPath] of jobs) {
  const texture = decodePngRgba(join(root, texPath));
  const model = importGeometry(JSON.parse(readFileSync(join(root, 'examples', `${name}.geo.json`), 'utf8')));
  const img = renderPixels(model, texture, { size: 512, background: [26, 30, 40, 255] });
  writeFileSync(join(root, outPath), encodePng(img.width, img.height, img.data));
  console.log('wrote', outPath);
}
