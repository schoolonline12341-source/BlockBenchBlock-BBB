# Minecraft Block Wizard (`minecraft_block_wizard`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by JannisX11 & Mojang Studios:
> https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/minecraft_block_wizard
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Guided creation of custom Bedrock blocks: pick a shape + block properties, get a complete valid BBB model.

Wizard answers map straight onto BBB state: shape presets reuse BBB's own preset geometries, and every wizard field is a real `block_props` field (namespace/display name/category/render method/destroy+explosion/light emission+dampening/friction/map colour/flammable/sound/placement rotation/recipe). `createBlock` returns a whole new editor model; `applySettings` keeps the current geometry and only changes those fields.

The cross shape auto-selects `alpha_test` (plant-like cutout), matching BBB's cross preset. Geometry files (.geo.json) cannot store block props — save as a .bbb.json project or export from the editor so the settings survive.

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `createBlock` | Create guided block (new model) | create | name, namespace, preset, display_name, category, group, hidden_in_commands, render_method, destroy_time, explosion_resistance, light_emission, light_dampening, friction, map_color, flammable, sound, placement_rotation, placement_rotation_offset, recipe_enabled, recipe_ingredient, recipe_count | Build a new model from wizard answers: shape preset plus namespace/display name/category/render method/destruction/light/friction/map/sound/recipe settings. |
| `applySettings` | Apply wizard settings to current model | model | display_name, category, group, hidden_in_commands, render_method, destroy_time, explosion_resistance, light_emission, light_dampening, friction, map_color, flammable, sound, placement_rotation, placement_rotation_offset, recipe_enabled, recipe_ingredient, recipe_count | Keep the existing geometry; set identifier/namespace/block properties from wizard answers. |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/minecraft_block_wizard/minecraft_block_wizard.js';
const action = plugin.actions.find((a) => a.id === 'createBlock');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run minecraft_block_wizard createBlock --consent \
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
