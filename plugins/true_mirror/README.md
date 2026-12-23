# True Mirror (`true_mirror`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by Kegoscho:
> https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/true_mirror
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Mirrors only the specified cubes across a plane (copy or replace) and keeps all asymmetric details untouched.

Mirrors exactly the named cubes across an x/y/z plane — as added copies (`copy`, `_mirror` suffix) or in place (`replace`). Every other cube is untouched, so asymmetric details elsewhere survive. A mirrored cube that would exactly duplicate an existing cube (common on symmetric models like the crate) is skipped and counted in `skippedDuplicates` instead of being stacked on top.

Honest divergence: upstream True Mirror is a *live* sync gizmo inside Blockbench; BBB has no live mirror tool, so this is the same end operation as a one-shot action. Mirrored texture reads mirrored, as a true reflection requires.

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `mirrorCubes` | Mirror cubes across plane | model | plane, at, mode, cube_names | plane x/y/z at position `at`; mode "copy" adds mirrored copies (_mirror suffix), mode "replace" mirrors in place. cube_names empty = every cube. UVs are kept (the texture reads mirrored, as a real reflection requires). A mirrored cube that would exactly duplicate an existing cube is skipped (skippedDuplicates in the report) instead of stacked on top of it. |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/true_mirror/true_mirror.js';
const action = plugin.actions.find((a) => a.id === 'mirrorCubes');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run true_mirror mirrorCubes --consent \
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
