# BlockBenchBlock (BBB)

**A headless, CLI-first recreation of Blockbench for Minecraft Bedrock _blocks_ only.**
Model custom blocks in the browser, then validate, export and render them with a
single dependency-free Rust binary — no GUI install, no crates.io downloads, works
offline and in CI.

![Crate block rendered by the BBB core](docs/img/crate.png)
![Full stone block rendered by the BBB core](docs/img/full.png)
![Slab block rendered by the BBB core](docs/img/slab.png)
![Pillar block rendered by the BBB core](docs/img/pillar.png)
![Stairs block rendered by the BBB core](docs/img/stairs.png)

## Why

Blockbench's Bedrock Block format is small and well-specified, but the full
Blockbench app is a large GUI. BBB recreates the *Bedrock Block workspace* as a
clean-room, headless tool:

- **Same model maths everywhere** — the web editor, the CLI and the MCP tools share
  one specification (`web/core.js`, mirrored function-for-function in Rust).
- **Rust where it pays off** — validation, export, the PNG rasterizer and the HTTP
  server are a single static binary (std-only: JSON, DEFLATE and PNG are implemented
  in-tree). Startup is instant and `cargo build --release` needs no network.
- **JS where it pays off** — the interactive 3D viewport (orbit/drag editing) stays
  in the browser with zero build step.

## Quick start

### Option A — the Rust binary (recommended)

Requires Rust 1.74+ (`rust-toolchain.toml` pins it; rustup will fetch it).

```bash
cargo build --release          # zero external crates — works fully offline
cargo test                     # unit tests incl. PNG/DEFLATE fixtures

# Create + validate + export a block
./target/release/bbb new my_block.geo.json --preset crate
./target/release/bbb validate my_block.geo.json          # exit 1 on errors
./target/release/bbb export my_block.geo.json --out dist/ # .geo.json + blocks.json + block def + .lang

# Render a preview (texture optional)
./target/release/bbb render my_block.geo.json --texture examples/textures/crate.png --size 512

# Editor UI + API on 127.0.0.1:8080
./target/release/bbb serve --bind 127.0.0.1:8080
# then open http://127.0.0.1:8080
```

### Option B — zero-install preview (no Rust handy)

```bash
node tools/preview.mjs --bind 127.0.0.1:8080   # same UI + API via the JS spec
```

`tools/preview.mjs` is a development shim that serves the identical web UI and API
using `web/core.js`. It is **not** the product binary; the Rust `bbb serve` is.

## The editor (Bedrock Block only)

A clean-room recreation of the Blockbench *Bedrock Block* workspace:

- **Outliner** — bones and their cubes (the Bedrock geometry hierarchy), visibility toggles.
- **3D viewport** — orbit by dragging empty space, drag cubes to move them
  (`Alt` = vertical), wheel zoom, block-boundary grid, X/Y/Z axes.
- **Inspector** — cube `origin`/`size`/`pivot`/`rotation`/`inflate`/`mirror`,
  bone `parent`/`pivot`/`rotation`, and **UV editing**: box UV or per-face UV with
  editable `uv`/`uv_size` per face.
- **Model panel** — `identifier`, `format_version`, texture size, visible bounds.
- **Texture panel** — upload or drag-and-drop a PNG; it binds and previews with a checkerboard.
- **Validation panel** — live, coded issues (`BBB001`…`BBB025`) explaining exactly
  what Bedrock will reject or clip.
- **Export menu** — geometry (`.geo.json`), legacy `blocks.json` entry, modern
  `1.21.50+` block definition, `.lang` entry, collision/selection voxel shape,
  copy-to-clipboard, and a server-rendered PNG.
- **Blockbench-aligned details** (from studying the upstream `bedrock_block` format):
  centred coordinates (X/Z −8…8), the 30-unit size limit with its ±22 / −14…30
  envelope and ≥1-unit-inside-the-base-block rule, auto-expanded visible
  bounds, bone-inherited inflate/mirror, per-face `uv_rotation` /
  `material_instance`, and Blockbench-style flipped up/down UVs. See
  [docs/RESEARCH.md](docs/RESEARCH.md) — upstream is GPL, so behaviour was
  reimplemented clean-room, with no code copied.

Presets: full block, slab, stairs, pillar, crate (box UV + per-face lid + rotated
handle), cross plates. Import any Bedrock `.geo.json` (box or per-face UV) by
drag-and-drop or the Import button. Shortcuts: `Del` delete, `Ctrl+D` duplicate,
`Ctrl+S` export geometry, arrows/`PgUp`/`PgDn` nudge the selected cube.

## CLI (`bbb`)

```
bbb new <path.geo.json> [--preset full|slab|pillar|stairs|crate|cross] [--project]
bbb validate <path.geo.json> [--json]        # exit 1 on errors
bbb info <path.geo.json> [--json]
bbb export <path.geo.json> [--out DIR] [--format-version 1.12.0]  # also writes <name>.voxel.json
bbb pack <path.geo.json> [--out DIR] [--texture-png tex.png] [--render-method alpha_test]
bbb render <path.geo.json> [--texture tex.png|tex.ppm] [--out preview.png] [--size N] [--yaw --pitch]
bbb serve [--bind 127.0.0.1:8080]
bbb mcp                                      # JSON-RPC tools over stdio
```

Exit codes: `0` ok · `1` validation errors · `2` usage/IO errors.

## Headless API (`bbb serve`, default `127.0.0.1:8080`)

| Route | Method | Description |
|---|---|---|
| `/` | GET | Editor UI (embedded in the binary) |
| `/api/health` | GET | Liveness probe (unauthenticated) |
| `/api/examples` | GET | Presets as exported geometries |
| `/api/validate` | POST `{model}` | Coded validation issues + summary |
| `/api/export` | POST `{model}` | Geometry + block snippets + lang |
| `/api/normalize` | POST `{model}` | Canonical editor model (export→import round-trip) |
| `/api/render` | POST `{model, texture?, size?, yaw?, pitch?}` | PNG preview (`png_b64`) |

### Security model for the port

- Default bind is **loopback only** (`127.0.0.1:8080`) — nothing is exposed to the network.
- Binding a non-loopback address (`0.0.0.0:8080`, LAN/VPN, container port publish…)
  **requires a token**: set `BBB_TOKEN=…` or the binary generates one and prints it.
  All `/api/*` routes (except `/api/health`) then require
  `Authorization: Bearer <token>` (or `X-BBB-Token`). In the UI, open
  `http://<host>:8080/?token=<token>` once; it is kept in `sessionStorage`.
- Only embedded assets are served (exact-match routing → no path traversal),
  bodies are capped at 8 MiB, headers at 64 KiB, only `GET`/`POST` are accepted,
  and responses carry a strict CSP (`default-src 'self'`, `object-src 'none'`,
  `frame-ancestors 'none'`), `nosniff` and `Referrer-Policy: no-referrer`.
  No CORS headers are emitted — the API is same-origin only by design.
- Token comparison is constant-time; generated tokens use a xorshift64* mixer
  seeded from time + pid (fine for a local tool; prefer `BBB_TOKEN` from a real
  secret when you control the environment).

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full model.

## Agent mode (`bbb mcp`)

`bbb mcp` speaks newline-delimited JSON-RPC 2.0 over stdio with MCP-shaped
`initialize` / `tools/list` / `tools/call`, exposing `bbb_validate`, `bbb_info`,
`bbb_export` and `bbb_render` — the same core as the CLI, so a coding agent can
generate → validate → render blocks without a browser or a listening port.

## How this was built (REA + Craft Anything loop)

This project followed the study→build→check loop used by
[REA](https://github.com/morluto/rea) (inspect a target, gather evidence, rebuild
clean-room) and [Craft Anything](https://github.com/storytold/craft-anything)
(model the target, build in the requested stack, check against the original):

1. **Study** — Blockbench's Bedrock Block workspace and Microsoft's geometry
   `1.12.0` schema (faces, box/per-face UV, pivots, visible bounds) were mapped
   to a written spec. Evidence and limits are in [docs/RESEARCH.md](docs/RESEARCH.md).
2. **Build** — clean-room implementation: shared JS spec for the editor, std-only
   Rust binary for CLI/server/render. No Blockbench code or assets were copied.
3. **Check** — `node tests/core.test.mjs` pins the spec (presets validate,
   export/import round-trips, rasterizer samples textures); Rust unit tests mirror
   them and add DEFLATE/PNG fixtures decoded from Python-produced files;
   `tools/gen_preview.mjs` renders the examples so output can be eyeballed.
   A second pass studied the **upstream Blockbench source** (`bedrock_block`
   format in `js/formats/bedrock/bedrock.js`) and aligned coordinates, limits,
   visible-bounds maths, UV conventions and voxel-box export to it — see
   [docs/RESEARCH.md](docs/RESEARCH.md).

## Status & honest limits

- **Verified:** JS spec tests (22/22) and Rust unit tests (22/22) both pass,
  including a shared drift guard: both implementations validate the committed
  `examples/*.geo.json` and reproduce them byte-for-byte (canonically) from the
  presets. The preview-server API was smoke-tested (health/validate/export/
  render, token auth, traversal rejection). The authoring sandbox itself had no
  `rustc`, but the build was verified on a real toolchain and is now enforced by
  GitHub Actions (`.github/workflows/ci.yml`: cargo build/test, example
  validation + render smoke test, JS tests) on every push/PR.
- Bedrock **Block** only: no entities, no animations, no Java models. Block
  definitions exported target the documented `minecraft:geometry` +
  `material_instances` components; always validate against your target game version.
- PNG decoding supports non-interlaced 8/16-bit grey/RGB/palette/grey+alpha/RGBA.
  Rendering is orthographic nearest-neighbour with a fixed sun — a preview, not a
  pixel-perfect game screenshot.

## Layout

```
src/            Rust binary: json, model, validate, png (DEFLATE), render, server, mcp, main (CLI)
web/            Editor UI (index.html, style.css, app.js) + core.js (shared spec)
examples/       Ready-to-use .geo.json blocks + generated textures (tools/make_textures.py)
tools/          preview.mjs shim, gen_examples.mjs, gen_preview.mjs, png.mjs
tests/          core.test.mjs — spec tests shared with the Rust mirrors
docs/           RESEARCH.md (REA study), ARCHITECTURE.md, img/ renders
```

License: MIT (see `LICENSE`).
