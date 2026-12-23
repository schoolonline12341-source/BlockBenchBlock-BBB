# Repeat It (`repeat_it`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by Ocraftyone:
> https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/repeat_it.js
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Repeats cubes (or a whole bone) with an offset applied to each copy.

Array-duplicate: N stepped copies of the named cubes (or of a whole bone), each step adding `offset` to origin/pivot and `rotation_step` to rotation. Names get `_r{i}` suffixes (de-collided automatically). The default offset is a conservative `[0, 4, 0]` step, and the report always includes the resulting model span with `exceedsLimit` (plus a WARNING summary) when it would pass the 30-unit Bedrock limit (BBB021).

Headless callers name targets explicitly via `cube_names`/`bone_name` (empty = all cubes / first bone); there is no editor-selection dependency.

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `repeatCubes` | Repeat cubes with offset | model | count, offset, rotation_step, cube_names | For each target cube (cube_names; empty = every cube), add `count` copies stepped by `offset` (and `rotation_step`) per copy. Copies keep UV/pivot-relative data, names get a _r{i} suffix. |
| `repeatBone` | Repeat a bone with offset | model | count, offset, bone_name | Duplicate a whole bone (bone_name; default first bone) `count` times, stepping the bone pivot and every cube by `offset` per copy. New bones keep the original parent. |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/repeat_it/repeat_it.js';
const action = plugin.actions.find((a) => a.id === 'repeatCubes');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run repeat_it repeatCubes --consent \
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
