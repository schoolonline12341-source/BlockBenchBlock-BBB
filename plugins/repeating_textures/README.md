# Repeating Textures (`repeating_textures`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by 0x13F:
> https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/repeating_textures
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Enables repeating (tiling) textures: tile the pixels and/or wrap model UV origins into texture space.

Two halves of tiling in BBB terms: `tileTexture` physically repeats pixels NxM (4096 cap), and `wrapModelUVs` wraps UV origins into [0, texture) space via modulo while keeping uv_size, listing faces still oversize for the texture. The wrap is sign-aware: for flipped faces (negative `uv_size`, the up/down convention) the rect's low corner is anchored, so wrapping never flips a face outside the texture (BBB016) or changes how it renders (verified by a render-comparison test).

Bedrock geometry has no per-texture repeat flag BBB could export, and BBB validation expects UVs inside the texture — hence the physical tile + wrap approach instead of a flag.

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `tileTexture` | Tile texture NxM | texture | repeat_x, repeat_y | Repeats the texture repeat_x by repeat_y times (output width*repeat_x, height*repeat_y, capped at 4096 per side). Pair with larger model texture_width/height + wrapModelUVs, or scaled-up UVs, to actually tile on the block. |
| `wrapModelUVs` | Wrap model UV origins | model | — | Wraps every UV origin into the texture via modulo texels (uv_size unchanged), sign-aware for flipped faces (negative uv_size: the low corner is anchored, so up/down rects stay put instead of flipping outside the texture). Faces whose \|uv_size\| exceeds the texture, or whose rect still lies outside after wrapping, are listed in the report. |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/repeating_textures/repeating_textures.js';
const action = plugin.actions.find((a) => a.id === 'tileTexture');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run repeating_textures tileTexture --consent \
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
