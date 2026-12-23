# Architecture

## One spec, two implementations

`web/core.js` is the executable specification of the Bedrock Block model:
presets, validation codes, import/export, UV resolution, bone hierarchy
transforms and the software rasterizer. The Rust binary mirrors it
function-for-function in `src/model.rs`, `src/validate.rs` and `src/render.rs`.

| Concern | Browser (JS) | Headless (Rust) |
|---|---|---|
| Editing (orbit/drag, panels) | `web/app.js` | — |
| Model maths, presets, UV, bounds | `web/core.js` | `src/model.rs` |
| Validation (`BBB001`–`BBB025`) | `web/core.js` | `src/validate.rs` |
| Export (`.geo.json`, snippets) | `web/core.js` | `src/model.rs` |
| PNG render | core rasterizer (fallback) | `src/render.rs` + `src/png.rs` |
| HTTP server / API | `tools/preview.mjs` (dev shim) | `src/server.rs` |
| CLI / MCP | — | `src/main.rs`, `src/mcp.rs` |

Why Rust for those pieces: they are batchable, scriptable and latency-sensitive
(validate/export/render over thousands of blocks in CI), and a single static
std-only binary is trivial to ship next to a resource pack. The viewport stays
JS because it is inherently interactive and needs no build step.

## Rust crate (std-only, zero dependencies)

- `src/json.rs` — JSON `Value` (order-preserving objects), parser with
  `\u` escapes/surrogate pairs, pretty printer.
- `src/model.rs` — editor `Model/Bone/Cube`, `FaceUv`, transforms
  (inflate → cube rotation about pivot → bone chain), `collect_faces`,
  `compute_bounds`, import/export, presets, snippets.
- `src/validate.rs` — coded issues; errors block `export` in CLI and UI.
- `src/png.rs` — PNG encoder (stored DEFLATE blocks, hand-rolled CRC32/Adler32)
  and decoder (full DEFLATE inflate: stored/fixed/dynamic Huffman; PNG filters;
  grey/RGB/palette/grey+alpha/RGBA at 1/2/4/8/16 bits; no Adam7).
- `src/render.rs` — orthographic orbit rasterizer (painter's algorithm,
  per-face Lambert-ish shading vs a fixed sun, nearest-neighbour texel sampling).
- `src/server.rs` — `std::net` HTTP server, one thread per connection, embedded
  UI (`include_str!`/`include_bytes!`), token auth (see below).
- `src/mcp.rs` — stdio JSON-RPC (`initialize`, `ping`, `tools/list`,
  `tools/call`) exposing the same four tools.
- `src/main.rs` — CLI dispatch (`new/validate/info/export/render/serve/mcp`),
  exit codes `0` ok / `1` validation errors / `2` usage+IO.

Release profile: `opt-level=3`, LTO, `codegen-units=1`, stripped — a small,
fast-starting binary with no runtime dependencies.

## Coordinate & UV conventions (both implementations)

- Model units: 16 = 1 block; cube `origin` is the lower corner; +Y up.
  X/Z are centred on the block (full block: x/z ∈ [−8, 8], y ∈ [0, 16]),
  matching Blockbench's `bedrock_block` export (`centered_grid`).
- Oversized-block limits: span ≤ 30 per axis (`BBB021`); geometry inside the
  envelope x/z ∈ [−22, 22], y ∈ [−14, 30] (`BBB024` — the 30-box's centre may
  shift ≤ 7 from the block centre, which constrains the box, not the model's
  own centre); ≥ 1 unit inside the base 16×16×16 block on every axis (`BBB025`).
- Visible bounds are auto-expanded on export with Blockbench's
  `calculateVisibleBox` algorithm (never shrunk); see `autoVisibleBounds`.
- Per-face UVs support `uv_rotation` (multiples of 90°) and
  `material_instance`; cube `inflate`/`mirror` inherit from their bone on
  import, and export writes cube `mirror` only when it differs from the bone.
- Collision/selection boxes in the block definition and the `.voxel.json`
  export are derived from the model bounds, clamped to the block volume.
- Faces: north −Z, south +Z, west −X, east +X, up +Y, down −Y. Face corners
  are ordered so UV (0,0) is upper-left **when looking at the face from
  outside** (per Microsoft's schema wording) — textures read correctly in-game.
- Box UV layout (`boxUvRects`): top row `up|down`, second row
  `west|north|east|south`, sized by the cube's dimensions.
- Per-face `uv_size` defaults to the face's texel dimensions; a missing face
  in per-face mode is not drawn (validator warns `BBB014`).
- Rotations: degrees, applied X→Y→Z about the cube pivot (default: cube
  centre) then up the bone chain about each bone's pivot.
- `inflate` expands the cube on all sides before rotation.

## Server & security

Default bind `127.0.0.1:8080` (loopback). Non-loopback binds (`0.0.0.0:8080`)
require a token (`$BBB_TOKEN` or a generated one printed at startup); every
`/api/*` route except the liveness probe `/api/health` then checks
`Authorization: Bearer …` / `X-BBB-Token` with a constant-time compare.
The UI accepts `?token=` once per session.

Hardening, in `src/server.rs` (mirrored by `tools/preview.mjs`):

- Exact-match routing over embedded assets only — there is no filesystem path
  to traverse and no directory listing.
- Header cap 64 KiB (`431`), body cap 8 MiB (`413`), `POST` needs
  `Content-Length` (`411`), 10 s read timeouts, one thread per connection.
- Only `GET`/`POST`; `HEAD` answered for static assets.
- Response headers: strict CSP (`default-src 'self'`; `object-src 'none'`;
  `frame-ancestors 'none'`; `form-action 'self'`), `nosniff`,
  `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`.
- No CORS headers: same-origin only. (This also means the Arena-style preview
  proxy works unchanged: it serves the page and API from one origin.)

`BBB_PREVIEW_INSECURE=1` exists **only** for `tools/preview.mjs` in sandboxed
previews where the proxy is the sole ingress; the Rust server has no such
escape hatch — a non-loopback bind without a token simply gets one generated.

## Plugins (`plugins/`)

Fifteen BBB-native plugins (clean-room reimplementations of Blockbench
plugin ideas; no upstream code copied) live in `plugins/<id>/<id>.js`,
one folder per plugin with its own README. `plugins/manifest.json` is
the single source of truth for ids/actions/params; `bbb serve` embeds
the manifest and plugin files at compile time and serves them by
exact-match route (`/plugins/...`, plus `/api/plugins`), the preview
shim serves the same files from disk, `bbb plugin list` and the MCP
`bbb_plugin_list` tool expose read-only discovery, and
`node plugins/run.mjs run …` executes actions headlessly. The Rust
binary deliberately never executes plugin JS.

**AI consent rule:** an AI must never run a plugin unless the local
user/requester asked or explicitly consented (suggesting is allowed).
Enforced where possible: the runner requires `--consent`, the editor
host `window.BBBPlugins.run` requires `{ consent: true }`, and a
Plugins-menu click is the user's consent. See `plugins/README.md`.

## Verification status

- `node tests/core.test.mjs` — spec tests (presets validate, bounds, box UV,
  export→import round-trip of the crate showcase, inflate, rasterizer sampling).
- `node tests/plugins.test.mjs` — every plugin folder/module/README, manifest
  agreement, per-plugin behaviour fixtures, editor/server/CLI wiring, and the
  runner's consent gate (refused without `--consent`, runs with it).
- Rust `#[cfg(test)]` suites mirror those cases and add: JSON round-trip,
  base64, and PNG/DEFLATE fixtures generated by Python's zlib (dynamic-Huffman
  stream + filtered PNG) decoded by `src/png.rs`.
- Both suites include a drift guard over the committed `examples/*.geo.json`:
  each file must validate cleanly and equal the preset export (canonically),
  in JS (`tests/core.test.mjs`) and in Rust (`committed_examples_*` test), so
  the two implementations cannot silently diverge on the shared rules.
- GitHub Actions (`.github/workflows/ci.yml`) runs `cargo build --release`,
  `cargo test`, CLI validation of every example, a render smoke test, and the
  JS tests. (The original authoring sandbox had no `rustc`; the build was
  verified on a real toolchain before CI was added.)
