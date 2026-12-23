#!/usr/bin/env node
// Headless BBB plugin runner — the AI/agent entry point for plugins/.
//
// AI CONSENT RULE (see plugins/README.md and the repo README):
// an AI must NEVER run a plugin unless the local user / requester asked
// for it or explicitly gave consent. This runner enforces a visible
// gate: `run` requires --consent. Listing plugins (`list`) is read-only
// and needs no consent; discovering/suggesting is fine, running is not.
//
// Usage:
//   node plugins/run.mjs list [--json]
//   node plugins/run.mjs run <pluginId> <actionId> --consent
//       [--model in.json]         editor model, .bbb.json project, or .geo.json
//       [--texture tex.png]       RGBA PNG (8/16-bit, non-interlaced)
//       [--textures a.png,b.png]  for texture_stitcher
//       [--params '{"k":1}']      action params (merged over the defaults)
//       [--out out.json]          write resulting model (editor JSON; --format geo for .geo.json)
//       [--out-texture out.png]   write resulting texture as PNG
//
// Stdout is one JSON line: {plugin, action, summary, report, ...}.
// Exit codes: 0 ok, 2 usage / IO / plugin errors (incl. missing consent).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { importGeometry, importProject, exportGeometry, defaultBlockProps } from '../web/core.js';
import { encodePng } from '../tools/png.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = JSON.parse(readFileSync(join(ROOT, 'plugins', 'manifest.json'), 'utf8'));

function fail(msg) {
  console.error(`bbb-plugin: ${msg}`);
  process.exit(2);
}

// ---------------------------------------------------------------- PNG in --
function decodePng(bytes) {
  if (!bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    throw new Error('not a PNG file');
  }
  let off = 8, width = 0, height = 0, bitDepth = 8, colorType = 6, interlace = 0;
  let palette = null;
  const idat = [];
  while (off < bytes.length) {
    const len = bytes.readUInt32BE(off);
    const type = bytes.toString('ascii', off + 4, off + 8);
    const data = bytes.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (interlace !== 0) throw new Error('interlaced PNGs are not supported by the plugin runner');
  if (bitDepth !== 8 && bitDepth !== 16) throw new Error(`unsupported PNG bit depth ${bitDepth} (expected 8 or 16)`);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`unsupported PNG colour type ${colorType}`);
  const bpp = (channels * bitDepth) / 8; // bytes per pixel (bitDepth >= 8 here)
  const rowBytes = Math.ceil((width * channels * bitDepth) / 8);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const data = new Uint8Array(width * height * 4);
  const prior = new Uint8Array(rowBytes);
  let pos = 0;
  const paeth = (a, b, c) => {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const row = new Uint8Array(rowBytes);
    for (let x = 0; x < rowBytes; x++) {
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = prior[x];
      const c = x >= bpp ? prior[x - bpp] : 0;
      let v = raw[pos + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += Math.floor((a + b) / 2);
      else if (filter === 4) v += paeth(a, b, c);
      else if (filter !== 0) throw new Error(`unknown PNG filter ${filter}`);
      row[x] = v & 255;
    }
    pos += rowBytes;
    prior.set(row);
    const at = (x, ch) => bitDepth === 16 ? row[x * channels * 2 + ch * 2] : row[x * channels + ch];
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (colorType === 6) { data[o] = at(x, 0); data[o + 1] = at(x, 1); data[o + 2] = at(x, 2); data[o + 3] = at(x, 3); }
      else if (colorType === 2) { data[o] = at(x, 0); data[o + 1] = at(x, 1); data[o + 2] = at(x, 2); data[o + 3] = 255; }
      else if (colorType === 0) { const g = at(x, 0); data[o] = data[o + 1] = data[o + 2] = g; data[o + 3] = 255; }
      else if (colorType === 4) { const g = at(x, 0); data[o] = data[o + 1] = data[o + 2] = g; data[o + 3] = at(x, 1); }
      else if (colorType === 3) {
        const idx = at(x, 0) * 3;
        if (!palette || idx + 2 >= palette.length) throw new Error('palette PNG missing/short PLTE');
        data[o] = palette[idx]; data[o + 1] = palette[idx + 1]; data[o + 2] = palette[idx + 2]; data[o + 3] = 255;
      }
    }
  }
  return { width, height, data };
}

function loadTextureFile(path) {
  return decodePng(readFileSync(path));
}

function loadModelFile(path) {
  const json = JSON.parse(readFileSync(path, 'utf8'));
  if (json['minecraft:geometry']) return importGeometry(json);
  if (json.app === 'bbb-project') return importProject(json).model;
  if (Array.isArray(json.bones)) {
    json.block_props = { ...defaultBlockProps(), ...(json.block_props || {}) };
    return json;
  }
  throw new Error(`${path}: expected an editor model (bones), a .bbb.json project, or a .geo.json`);
}

// -------------------------------------------------------------------- CLI --
const args = process.argv.slice(2);
const flagVal = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const hasFlag = (name) => args.includes(name);

async function main() {
  const cmd = args[0];
  if (cmd === 'list') {
    if (hasFlag('--json')) console.log(JSON.stringify(MANIFEST, null, 2));
    else {
      for (const p of MANIFEST.plugins) {
        console.log(`${p.id} — ${p.title} [${p.group}]`);
        for (const a of p.actions) console.log(`  ${a.id} (${a.kind}): ${a.title}`);
      }
    }
    return 0;
  }
  if (cmd !== 'run') fail('usage: node plugins/run.mjs list [--json] | run <pluginId> <actionId> --consent [--model F] [--texture F] [--textures a,b] [--params JSON] [--out F] [--out-texture F]');

  const [, pluginId, actionId] = args;
  if (!pluginId || !actionId) fail('run needs <pluginId> <actionId> (see: node plugins/run.mjs list)');
  // Consent gate: checked before anything runs. `list` above is read-only.
  if (!hasFlag('--consent')) {
    fail(`refusing to run plugin "${pluginId}" action "${actionId}" without --consent: an AI must never run a plugin unless the local user/requester asked for it or gave consent (suggesting plugins is fine; running them is not). Re-run with --consent only after that consent.`);
  }
  const entry = MANIFEST.plugins.find((p) => p.id === pluginId);
  if (!entry) fail(`unknown plugin "${pluginId}" (see: node plugins/run.mjs list)`);
  const actionMeta = entry.actions.find((a) => a.id === actionId);
  if (!actionMeta) fail(`plugin "${pluginId}" has no action "${actionId}" (try: ${entry.actions.map((a) => a.id).join(', ')})`);

  let plugin;
  try {
    plugin = (await import(join(ROOT, 'plugins', pluginId, `${pluginId}.js`))).default;
  } catch (e) {
    fail(`cannot load plugin "${pluginId}": ${e && e.message || e}`);
  }
  const action = plugin.actions.find((a) => a.id === actionId);
  if (!action) fail(`plugin "${pluginId}" has no action "${actionId}"`);

  let params = {};
  if (flagVal('--params')) {
    try { params = JSON.parse(flagVal('--params')); }
    catch (e) { fail(`--params is not valid JSON: ${e.message}`); }
  }

  const modelPath = flagVal('--model');
  const model = modelPath ? loadModelFile(modelPath) : undefined;
  const texturePath = flagVal('--texture');
  const texture = texturePath ? loadTextureFile(texturePath) : undefined;
  let textures;
  if (flagVal('--textures')) {
    textures = flagVal('--textures').split(',').filter(Boolean).map((f) => {
      const t = loadTextureFile(f.trim());
      return { name: f.trim().split(/[\\/]/).pop(), ...t };
    });
  }

  let input;
  if (action.kind === 'model') {
    // Contract: kind "model" takes the editor model itself as input.
    if (!model) fail(`action "${actionId}" needs --model`);
    input = model;
  } else if (action.kind === 'texture') {
    if (!texture) fail(`action "${actionId}" needs --texture`);
    input = { texture };
  } else if (action.kind === 'model+texture') {
    if (!model) fail(`action "${actionId}" needs --model`);
    if (!texture) fail(`action "${actionId}" needs --texture`);
    input = { model, texture };
  } else if (action.kind === 'multi-texture') {
    input = { textures: textures || (texture ? [{ name: 'texture_1', ...texture }] : undefined) };
    if (!input.textures) fail(`action "${actionId}" needs --textures a.png,b.png`);
  } else if (action.kind === 'create') {
    input = {};
  } else {
    fail(`unknown action kind "${action.kind}"`);
  }

  let result;
  try {
    result = action.run(input, params);
  } catch (e) {
    fail(`plugin action failed: ${e && e.message || e}`);
  }

  if (flagVal('--out') && result.model) {
    const out = flagVal('--format') === 'geo'
      ? JSON.stringify(exportGeometry(result.model), null, 2) + '\n'
      : JSON.stringify(result.model, null, 2) + '\n';
    writeFileSync(flagVal('--out'), out);
  }
  if (flagVal('--out-texture') && result.texture) {
    writeFileSync(flagVal('--out-texture'), encodePng(result.texture.width, result.texture.height, result.texture.data));
  }
  console.log(JSON.stringify({
    plugin: pluginId, action: actionId, kind: action.kind, consent: true,
    summary: result.summary, report: result.report || {},
    ...(result.placements ? { placements: result.placements } : {}),
  }));
  return 0;
}

main().then((code) => process.exit(code ?? 0)).catch((e) => fail(String(e && e.message || e)));
