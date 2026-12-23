# Shape Generator (`shape_generator`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by dragonmaster95:
> https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/shape_generator.js
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Generates shapes (cylinder, disc, sphere, pyramid, stairs) as BBB cubes.

Builds cube-built shapes into the first bone (or a fresh model with `replace: true`): cylinder/disc (rotated segment cubes about their centre pivots), sphere (step-quantised row boxes), pyramid (stacked shrinking slabs), stairs (ascending steps).

Generated cubes use box UV at [0,0]; size your shape to the 30-unit Bedrock block envelope or BBB024/BBB025 validation will (correctly) complain. Cylinder/disc segment Y rotations are normalised modulo 180° with width/depth swapped per segment as needed, so every rotation stays within 45° (no BBB013 warnings).

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `generateShape` | Generate shape | model | shape, radius, height, segments, thickness, step, center, name, replace | Adds generated cubes to the first bone (or replaces the whole model with one bone when replace=true). center is in BBB coords (x/z centred, y up from 0). Cylinder/disc use rotated segment cubes; sphere quantises by `step`. |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/shape_generator/shape_generator.js';
const action = plugin.actions.find((a) => a.id === 'generateShape');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run shape_generator generateShape --consent \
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
