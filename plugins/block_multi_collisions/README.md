# Block Multi-Collision Editor (`block_multi_collisions`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by minato4743:
> https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/block_multi_collisions
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Make and generate several collision boxes for one Bedrock block from its cubes (BBB collision_boxes, BBB034 limits).

BBB already supports multiple collision boxes (`block_props.collision_boxes`, validated by BBB034: x/z origin in [-8,8], y in [0,24], max 16 boxes). `fromCubes` generates one clamped box per cube (inflate applied, zero-size dropped), `mergeAdjacent` dedupes + merges face-sharing neighbours, `clearBoxes` returns to the auto-derived single box.

Collision boxes are axis-aligned in Bedrock, so rotated cubes contribute their unrotated box.

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `fromCubes` | Generate collision boxes from cubes | model | include_hidden, max_boxes | One collision box per cube (inflate applied, clamped to BBB034 limits, zero-size dropped, capped at 16). Rotated cubes contribute their unrotated box — collision boxes are axis-aligned in Bedrock. Replaces block_props.collision_boxes. |
| `mergeAdjacent` | Merge adjacent collision boxes | model | — | On the current block_props.collision_boxes: removes exact duplicates and repeatedly merges box pairs that share a full face. |
| `clearBoxes` | Clear collision boxes (auto) | model | — | Empties block_props.collision_boxes so BBB derives the single auto box from the model bounds on export. |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/block_multi_collisions/block_multi_collisions.js';
const action = plugin.actions.find((a) => a.id === 'fromCubes');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run block_multi_collisions fromCubes --consent \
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
