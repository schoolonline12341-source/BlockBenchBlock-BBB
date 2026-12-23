# Plaster (`plaster`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by JannisX11:
> https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/plaster.js
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Fixes thin lines at texture edges by slightly shrinking UVs (insets every face rect).

Shrinks every face UV rect by an inset (default 0.06 texels) on each side, preserving each rect's centre and the flipped (negative uv_size) up/down convention. Box-UV cubes are first converted to per-face with their exact box rects, since a box cube's rects cannot shrink in place.

Faces too small to inset are skipped and listed in the report.

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `plasterUVs` | Shrink UVs by inset | model | inset, convert_box | Converts box-UV cubes to per-face (exact box rects) when convert_box is true, then insets each face rect by `inset` texels per side. Centre and negative-size (flipped) conventions preserved. |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/plaster/plaster.js';
const action = plugin.actions.find((a) => a.id === 'plasterUVs');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run plaster plasterUVs --consent \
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
