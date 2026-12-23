#!/usr/bin/env node
// Zero-dependency *preview shim* for environments without a Rust toolchain.
//
// It serves the exact same web/ UI and implements the same HTTP API as the
// Rust server (`bbb serve`), using the shared spec in web/core.js. On any
// machine with Rust, prefer the real binary:
//
//   cargo run --release -- serve --bind 127.0.0.1:8080
//
// Security: binds 127.0.0.1 by default. Binding a non-loopback address
// requires BBB_TOKEN (all /api/* then require `Authorization: Bearer <t>`
// or `X-BBB-Token: <t>`). For the sandboxed live-preview proxy only, set
// BBB_PREVIEW_INSECURE=1 to allow 0.0.0.0 without a token.
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRESETS, validateModel, exportGeometry, exportSnippets, importGeometry, renderPixels, modelSummary, presetNames, buildAddon } from '../web/core.js';
import { encodePng } from './png.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'web');
const MAX_BODY = 8 * 1024 * 1024;

const args = process.argv.slice(2);
function argVal(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const bindArg = argVal('--bind', process.env.BBB_BIND || '127.0.0.1:8080');
const sep = bindArg.lastIndexOf(':');
const host = bindArg.slice(0, sep) || '127.0.0.1';
const port = parseInt(bindArg.slice(sep + 1), 10) || 8080;
const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
const insecurePreview = process.env.BBB_PREVIEW_INSECURE === '1';
let token = process.env.BBB_TOKEN || '';
if (!isLoopback && !token && !insecurePreview) {
  token = Array.from({ length: 16 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
  console.log(`[bbb-preview] non-loopback bind: generated API token ${token}`);
  console.log('[bbb-preview] pass ?token=<token> once in the UI URL or send Authorization: Bearer <token>');
}
if (!isLoopback && !token && insecurePreview) {
  console.warn('[bbb-preview] WARNING: BBB_PREVIEW_INSECURE=1 — API is unauthenticated on a non-loopback bind (sandbox preview only)');
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const STATIC_FILES = { '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/core.js': 'core.js', '/style.css': 'style.css' };

function secureHeaders(extra = {}) {
  return {
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    ...extra,
  };
}

function authed(req) {
  if (!token) return true;
  const h = req.headers.authorization || '';
  const given = h.startsWith('Bearer ') ? h.slice(7) : (req.headers['x-bbb-token'] || '');
  if (given.length !== token.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i++) diff |= given.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, secureHeaders({ 'Content-Type': 'application/json', 'Content-Length': body.length }));
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function decodeTexture(t) {
  if (!t || !t.data_b64) return null;
  const data = new Uint8Array(Buffer.from(t.data_b64, 'base64'));
  if (!t.width || !t.height || data.length < t.width * t.height * 4) return null;
  return { width: t.width, height: t.height, data };
}

async function handleApi(req, res, path) {
  if (path === '/api/health') return sendJson(res, 200, { ok: true, service: 'bbb-preview-shim', version: '0.1.0' });
  if (!authed(req)) return sendJson(res, 401, { error: 'unauthorized: send Authorization: Bearer <BBB_TOKEN>' });
  if (path === '/api/examples') {
    return sendJson(res, 200, { presets: presetNames(), examples: presetNames().map((p) => exportGeometry(PRESETS[p]())) });
  }
  if (path === '/api/plugins') {
    return sendJson(res, 200, JSON.parse(readFileSync(join(ROOT, 'plugins', 'manifest.json'), 'utf8')));
  }
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
  let payload;
  try { payload = JSON.parse((await readBody(req)).toString('utf8') || '{}'); }
  catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
  if (!payload.model) return sendJson(res, 400, { error: 'missing "model" in body' });
  // Normalize like the Rust server (from_editor_value): fill defaults/names
  // via an export->import round-trip, falling back to the raw model.
  let model = payload.model;
  try {
    const raw = model;
    model = importGeometry(exportGeometry(payload.model, payload.format_version));
    // namespace/block_props are editor-level state, not geometry-file fields:
    if (raw.namespace) model.namespace = raw.namespace;
    if (raw.block_props) model.block_props = { ...model.block_props, ...raw.block_props, recipe: { ...model.block_props.recipe, ...(raw.block_props.recipe || {}) } };
  } catch { /* keep raw */ }
  try {
    if (path === '/api/validate') return sendJson(res, 200, { issues: validateModel(model), summary: modelSummary(model) });
    if (path === '/api/export') {
      const geo = exportGeometry(model, payload.format_version);
      return sendJson(res, 200, { geometry: geo, ...exportSnippets(model, payload) });
    }
    if (path === '/api/normalize') return sendJson(res, 200, { model: importGeometry(exportGeometry(model)) });
    if (path === '/api/addon') {
      const pngBytes = payload.texture_png_b64 ? new Uint8Array(Buffer.from(payload.texture_png_b64, 'base64')) : undefined;
      const bytes = buildAddon(model, {
        namespace: payload.namespace, texture: payload.texture, sound: payload.sound,
        displayName: payload.displayName, texturePng: pngBytes, packVersion: payload.pack_version,
      });
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length });
      return res.end(Buffer.from(bytes));
    }
    if (path === '/api/render') {
      const texture = decodeTexture(payload.texture);
      const img = renderPixels(model, texture, {
        size: Math.min(1024, Math.max(16, payload.size || 256)),
        yaw: payload.yaw ?? 45, pitch: payload.pitch ?? 35.264,
      });
      const png = encodePng(img.width, img.height, img.data);
      return sendJson(res, 200, { png_b64: png.toString('base64'), width: img.width, height: img.height });
    }
  } catch (e) {
    return sendJson(res, 400, { error: String(e && e.message || e) });
  }
  return sendJson(res, 404, { error: 'unknown api route' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  try {
    if (path.startsWith('/api/')) return await handleApi(req, res, path);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, secureHeaders()); return res.end(); }
    const file = STATIC_FILES[path];
    if (file) {
      const body = readFileSync(join(WEB, file));
      res.writeHead(200, secureHeaders({ 'Content-Type': MIME[extname(file)], 'Content-Length': body.length, 'Cache-Control': 'no-cache' }));
      return res.end(req.method === 'HEAD' ? undefined : body);
    }
    // Bundled examples (read-only, exact filenames only)
    if (path.startsWith('/examples/')) {
      const name = path.slice('/examples/'.length);
      const full = join(ROOT, 'examples', name);
      if (/^[a-z0-9_.\-/]+$/i.test(name) && existsSync(full) && (name.endsWith('.geo.json') || name.endsWith('.png'))) {
        const body = readFileSync(full);
        res.writeHead(200, secureHeaders({ 'Content-Type': MIME[extname(full)] || 'application/octet-stream', 'Content-Length': body.length }));
        return res.end(body);
      }
    }
    // BBB-native plugins (exact plugin-id paths only, read-only)
    if (path === '/plugins/manifest.json' || /^\/plugins\/([a-z_]+)\/\1\.js$/.test(path)) {
      const rel = path.slice('/plugins/'.length);
      const full = join(ROOT, 'plugins', rel);
      if (existsSync(full)) {
        const body = readFileSync(full);
        res.writeHead(200, secureHeaders({ 'Content-Type': MIME[extname(full)] || 'application/octet-stream', 'Content-Length': body.length }));
        return res.end(req.method === 'HEAD' ? undefined : body);
      }
    }
    res.writeHead(404, secureHeaders({ 'Content-Type': 'text/plain' }));
    res.end('not found');
  } catch (e) {
    try { sendJson(res, 500, { error: String(e && e.message || e) }); } catch { /* socket gone */ }
  }
});

server.listen(port, host, () => {
  console.log(`[bbb-preview] serving BlockBenchBlock on http://${host}:${port} (shim; use "bbb serve" for the Rust binary)`);
});
