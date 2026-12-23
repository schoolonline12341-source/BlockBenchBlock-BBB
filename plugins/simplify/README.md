# Simplify Models (`simplify`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by ThePinkHacker:
> https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/simplify.js
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Rounds awkward cube sizes/positions (0.99 -> 1) by snapping the model to a grid.

Snaps cube origin/size/pivot, bone pivots (grid, default 0.5), UVs (uv_grid, default 1), and optionally rotations to clean values — 0.99 becomes 1. Sizes are clamped to at least `min_size`; UV sizes that would snap to 0 keep a minimal signed step.

Every changed component is counted in the report so the edit is auditable.

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `simplifyModel` | Snap model to grid | model | grid, uv_grid, rotation_grid, min_size | Snaps origin/size/pivot to `grid` (sizes clamped >= min_size), bone pivots too, cube/face UVs to `uv_grid`, and rotations to `rotation_grid` degrees when > 0. |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/simplify/simplify.js';
const action = plugin.actions.find((a) => a.id === 'simplifyModel');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run simplify simplifyModel --consent \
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
