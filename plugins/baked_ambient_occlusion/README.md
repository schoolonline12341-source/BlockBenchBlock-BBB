# Mr Salmon's Baked Ambient Occlusion (`baked_ambient_occlusion`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by Kai Salmon:
> https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/baked_ambient_occlusion
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Adds instant baked shading to textures: per-face direction shading plus corner darkening inside each face UV rect.

Bakes static shading into the texture pixels for export/third-party use: each face's UV rect is multiplied by a direction factor (up/side/down) plus corner/edge falloff (fake vertex AO). Needs model + texture together (`model+texture`).

BBB's own renderer already shades faces at draw time, so this pass is for baked exports. Overlapping atlas rects multiply per application (counted in the report) — use a dedicated texture for one clean pass.

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `bakeAO` | Bake AO shading into texture | model+texture | up, side, down, edge_darkening | Input {model, texture}. Multiplies texels in each face rect (clipped to the texture) by face factor (up/side/down params) and an edge falloff: texels near rect corners/edges darken by up to edge_darkening. |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/baked_ambient_occlusion/baked_ambient_occlusion.js';
const action = plugin.actions.find((a) => a.id === 'bakeAO');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run baked_ambient_occlusion bakeAO --consent \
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
