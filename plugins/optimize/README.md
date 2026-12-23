# Optimize (`optimize`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by Krozi:
> https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/optimize.js
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Hides concealed faces for better performance: removes faces fully covered by neighbouring cubes.

Removes faces fully covered by neighbouring cubes' opposite faces on the same plane (union-coverage tested), by deleting the per-face entry — exactly how BBB represents a not-drawn face. Also removes invisible cubes.

Only axis-aligned cubes in unrotated bones are considered; rotated cubes are skipped and counted in the report, never guessed at.

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `hideConcealedFaces` | Remove concealed faces | model | — | Deletes every face whose rectangle is fully covered by opposite faces of neighbouring axis-aligned cubes on the same plane. Rotated cubes/bones are skipped and reported. |
| `removeHiddenCubes` | Remove hidden cubes | model | — | Deletes cubes flagged invisible (visible === false) from every bone. |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/optimize/optimize.js';
const action = plugin.actions.find((a) => a.id === 'hideConcealedFaces');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run optimize hideConcealedFaces --consent \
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
