# BBB plugins

BBB-native reimplementations of 15 Blockbench plugins for Bedrock
blocks — original, clean-room code written against BBB's own APIs.
In the editor, the Plugins menu is grouped by plugin and scrollable,
choosing an action opens a parameter form built from that action's
declared params (prefilled with defaults), and the Texture Stitcher
opens a multi-file picker.
Upstream Blockbench plugins do **not** load in BBB (different host API,
and their licences differ per author; BBB is MIT, so no upstream code
was copied — each plugin folder credits its upstream idea and links to
it). Every plugin here is a real, working BBB plugin: usable from the
editor's **Plugins** menu, from Node, from the headless runner, and
(its metadata) from the Rust CLI/MCP.

## ⛔ AI consent rule — read this first

**An AI must never run a plugin unless the local user / requester asked
for it or explicitly gave consent.**

- An AI **may** list plugins, describe them, explain what they do, and
  **suggest** them (for example at the end of a task: "you could also run
  Optimize — want me to?").
- An AI **must not execute** a plugin — in the editor, via
  `window.BBBPlugins.run`, via `node plugins/run.mjs`, or by importing
  and calling a plugin module — **without the local user/requester's
  consent** for that run. "It would help" / "it was convenient" is not
  consent.
- The gate is also enforced in code where code can enforce it:
  `plugins/run.mjs run …` refuses without `--consent`, and the editor's
  `window.BBBPlugins.run(...)` refuses without `{ consent: true }`.
  Clicking a Plugins-menu item in the editor **is** the local user's
  consent for that click. A flag an AI passes by itself is not consent —
  the rule above is the policy; the flags just make unconsented runs
  impossible to do quietly.
- This applies to agents using this repository in any way (MCP, CLI,
  editor automation, scripts).

## Layout

```
plugins/
  manifest.json            single source of truth: ids, titles, actions, params, kinds
  run.mjs                  headless runner (Node): list + run with --consent
  README.md                this file
  <plugin_id>/
    <plugin_id>.js         the working BBB plugin (self-contained ESM, no deps)
    README.md              what it does, its actions, how an AI uses it, consent
```

`manifest.json` is generated from the plugin modules and verified by
`tests/plugins.test.mjs` (it must match the modules on disk). The Rust
binary embeds the manifest and the plugin files at compile time
(`bbb plugin list`, MCP `bbb_plugin_list`, and `/plugins/...` +
`/api/plugins` routes on `bbb serve`, exact-match only); the preview
shim (`tools/preview.mjs`) serves the same files from disk.

## Plugin contract (so an AI can use every feature)

Each module default-exports:

```js
{
  id, title, version, group, description,
  upstream: { author, url },
  actions: [
    { id, title, kind, description, params: { /* defaults */ },
      run(input, params) -> { model?, texture?, placements?, report, summary } }
  ]
}
```

- `kind: "model"` — input is an editor model (BBB model JSON:
  `bones[].cubes[]`, `block_props`, …); output model in `result.model`.
- `kind: "texture"` — input `{ texture: { width, height, data } }`
  (RGBA bytes); output `result.texture` (fresh `Uint8Array`).
- `kind: "model+texture"` — input `{ model, texture }`; both may return.
- `kind: "create"` — builds a new model purely from params (the wizard).
- `kind: "multi-texture"` — input `{ textures: [...] }` (the stitcher);
  output `result.texture` + `result.placements`.

Rules for every action: **inputs are never mutated** (results are
clones), params merge over the documented defaults, failures throw a
readable `Error`, and `report` + `summary` describe exactly what
changed. No plugin depends on Blockbench globals, the DOM, or
third-party packages — they run identically in the editor, in Node
tests, and headless.

## How an AI uses a plugin (with consent)

```js
// Node / ESM — direct module use
import optimize from './plugins/optimize/optimize.js';
const result = optimize.actions[0].run(model, {}); // defaults
const model2 = result.model; // use result.report / result.summary to explain the change
```

```bash
# Headless runner — files in/out, one JSON report line on stdout.
# --consent only after the requester asked / consented (see rule above).
node plugins/run.mjs list
node plugins/run.mjs run optimize hideConcealedFaces --consent \
  --model in.json --out out.json
node plugins/run.mjs run baked_ambient_occlusion bakeAO --consent \
  --model in.json --texture tex.png --out-texture baked.png
node plugins/run.mjs run texture_stitcher stitch --consent \
  --textures a.png,b.png --out-texture atlas.png
node plugins/run.mjs run minecraft_block_wizard createBlock --consent \
  --params '{"name":"ruby_block","preset":"slab","light_emission":7}' --out ruby.json
```

Model inputs may be editor-model JSON, a `.bbb.json` project, or a
`.geo.json`; `--format geo` writes Bedrock geometry instead of editor
JSON. Texture inputs are PNG (8/16-bit, non-interlaced). The editor
additionally exposes `window.BBBPlugins.list()` (free) and
`window.BBBPlugins.run(id, actionId, input, params, { consent: true })`.

## The 15 plugins

| Plugin | Group | Actions |
|---|---|---|
| Minecraft Block Wizard | Must have | `createBlock` (create), `applySettings` (model) |
| Bedrock Block Transformation Preview | Must have | `previewTransform`, `applyTransform` (bake move/rotate/scale) |
| Block Multi-Collision Editor | Must have | `fromCubes`, `mergeAdjacent`, `clearBoxes` |
| Optimize | Must have | `hideConcealedFaces`, `removeHiddenCubes` |
| Plaster | Must have | `plasterUVs` |
| Repeat It | Very useful for building | `repeatCubes`, `repeatBone` |
| True Mirror | Very useful for building | `mirrorCubes` |
| Shape Generator | Very useful for building | `generateShape` |
| Quick Box-UV Layout | Very useful for building | `toBoxUv`, `toPerFaceUv` |
| Simplify Models | Very useful for building | `simplifyModel` |
| Palette Swap | Nice for textures | `swapColors`, `shiftHsv` |
| Mr Salmon's Baked Ambient Occlusion | Nice for textures | `bakeAO` |
| Let there Be Noise | Nice for textures | `addNoise` |
| Texture Stitcher | Nice for textures | `stitch` |
| Repeating Textures | Nice for textures | `tileTexture`, `wrapModelUVs` |

Per-plugin details, divergences from the Blockbench originals, and
AI-usage examples are in each folder's `README.md`.
