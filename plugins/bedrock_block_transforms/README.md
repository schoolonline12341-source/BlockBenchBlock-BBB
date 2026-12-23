# Bedrock Block Transformation Preview (`bedrock_block_transforms`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by JannisX11:
> https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/bedrock_block_transforms
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Edit and preview a block transformation (move, rotate, scale about a pivot); apply bakes it into the cubes.

BBB has no separate native block-transformation component to preview inside the block definition, so `previewTransform` computes before/after bounds (model returned unchanged) and `applyTransform` bakes move/rotate/scale into every cube (origin, pivot, size) and bone pivots. In the editor the viewport shows the result immediately and the change is undoable.

Rotation is added to each cube's own rotation and scale multiplies cube size per axis — exact for moves/uniform scales/single-axis rotations, an approximation when combining non-uniform scale with multi-axis rotation.

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `previewTransform` | Preview transform (no changes) | model | move, rotate, scale, pivot | Returns the current bounds and the bounds the model (cube corners) would have after move/rotate/scale about the pivot. The model itself is returned unchanged. |
| `applyTransform` | Apply transform (bake into model) | model | move, rotate, scale, pivot | Move/rotate/scale every cube (and bone pivots) about the pivot. Point positions are transformed exactly; per-axis scale multiplies cube size; rotation is added to each cube rotation. Undoable in the editor. |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/bedrock_block_transforms/bedrock_block_transforms.js';
const action = plugin.actions.find((a) => a.id === 'previewTransform');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run bedrock_block_transforms previewTransform --consent \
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
