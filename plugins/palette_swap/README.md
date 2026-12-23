# Palette Swap (`palette_swap`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by Cmetanochkaa (Cmetanochka Creations):
> https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/palette_swap
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Recolours a whole family of shades at once (exact colour map + hue/saturation/value shift).

Texture actions on BBB's RGBA texture shape `{width,height,data}`: `swapColors` recolours exact RGB matches from a hex map (alpha preserved), `shiftHsv` rotates/scales hue/saturation/value HSV-space for whole-family recolours. Inputs are never mutated.

Fully transparent pixels are skipped by both actions.

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `swapColors` | Swap exact colours | texture | map | params.map maps "#RRGGBB" -> "#RRGGBB"; every pixel with that exact RGB (alpha preserved, unless the pixel is fully transparent) is recoloured. Unmapped colours are untouched. |
| `shiftHsv` | Shift hue/saturation/value | texture | hue, saturation, value | Rotate every opaque pixel by params.hue degrees (0..360), multiply saturation by params.saturation and value by params.value, in HSV space. Whole-family recolour without an exact map. |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/palette_swap/palette_swap.js';
const action = plugin.actions.find((a) => a.id === 'swapColors');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run palette_swap swapColors --consent \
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
