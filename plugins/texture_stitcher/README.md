# Texture Stitcher (`texture_stitcher`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by McHorse:
> https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/texture_stitcher
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Combines several textures into one atlas and reports each placement for UV remapping.

Shelf-packs several RGBA textures into one atlas in input order and returns exact `placements` ({x,y,width,height} per name) so UVs can be remapped deterministically. Atlas width defaults to a power of two; transparent padding supported.

Editor: choosing Stitch in the Plugins menu opens a multi-file picker; the chosen images are stitched (default params) and the atlas becomes the current bound texture, with placement names in the toast. Custom width/padding are available headlessly via the runner.

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `stitch` | Stitch textures into atlas | multi-texture | width, padding | Input {textures: [{name,width,height,data}]}. Shelf-packs in input order into one RGBA atlas. params: width (0 = auto power-of-two), padding (transparent gap texels around each texture). |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/texture_stitcher/texture_stitcher.js';
const action = plugin.actions.find((a) => a.id === 'stitch');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run texture_stitcher stitch --consent \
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
