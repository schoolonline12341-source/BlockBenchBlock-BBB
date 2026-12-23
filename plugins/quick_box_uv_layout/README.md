# Quick Box-UV Layout (`quick_box_uv_layout`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by Manuel-3:
> https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/quick_box_uv_layout.js
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Changes per-face UV cubes to a box UV layout (exact-match verified, or forced), and back.

`toBoxUv` derives the candidate box offset from the north face and converts only when *every* present face rect exactly matches that box layout (rotation 0) — or unconditionally at a given offset with `force: true` (custom per-face rects discarded, reported). `toPerFaceUv` is the inverse materialisation.

A cube with a missing face never exact-matches (box UV would draw that face).

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `toBoxUv` | Per-face -> box UV | model | force, uv | Converts per-face cubes whose rects exactly match a box layout at the derived offset. force=true converts anyway at params uv (or the derived candidate), discarding per-face rects. Box cubes are skipped. |
| `toPerFaceUv` | Box UV -> per-face | model | — | Materialises box-UV cubes as per-face mode using the exact box rects (the inverse edit; useful before per-face tweaks or the Plaster plugin). |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/quick_box_uv_layout/quick_box_uv_layout.js';
const action = plugin.actions.find((a) => a.id === 'toBoxUv');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run quick_box_uv_layout toBoxUv --consent \
  --model your_model.json --texture your_texture.png \
  --params '{}' --out out_model.json --out-texture out_texture.png
```

Run `node plugins/run.mjs list` to see every plugin/action. Full contract:
[`../README.md`](../README.md).

## Editor

The **Plugins** menu in the BBB editor groups actions under this plugin's
name (scrollable menu). Choosing an action opens a small parameter form
built from the action's declared params, prefilled with defaults (blank =
plugin default); submitting it is the local user's consent to run. Results
apply to the current model/texture and are undoable (model changes).

## Consent rule (applies to every plugin)

**An AI must never run this plugin unless the local user / requester
asked for it or explicitly gave consent.** An AI may suggest the plugin
(at the end of its work, or when asked what is available) and may list
or describe it freely, but it must not execute it — in the editor, via
`window.BBBPlugins.run`, via `plugins/run.mjs`, or by importing it —
without that consent. See [`../README.md`](../README.md).
