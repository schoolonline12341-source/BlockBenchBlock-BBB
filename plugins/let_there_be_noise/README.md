# Let there Be Noise (`let_there_be_noise`)

> BBB-native plugin — original clean-room code for BlockBenchBlock (MIT).
> Idea adapted from the Blockbench plugin by Momoko:
> https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/let_there_be_noise
> No upstream code was copied (upstream plugins carry their own licences).

## What it does

Adds deterministic seeded noise to textures, with selection rect and colour-channel support.

Seeded (mulberry32) per-texel noise on a BBB RGBA texture: amount, channel mask (`rgb|rgba|r|g|b|a`), and an optional selection rect. Same seed + same inputs = identical output, so agents/tests are reproducible.

Transparent texels are only noised when the alpha channel is selected.

## Actions (AI-callable)

| Action | Title | Kind | Params | Description |
|---|---|---|---|---|
| `addNoise` | Add noise to texture | texture | amount, seed, channels, selection | Adds uniform random delta in [-amount, +amount] per selected channel per texel (seeded, reproducible). selection {x,y,width,height} optional (default whole texture); transparent texels are only noised when the alpha channel is selected. |

Kinds: `model` = input/output editor model JSON · `texture` = input `{texture}`,
output `{texture}` (RGBA `{width,height,data}`) · `model+texture` = both ·
`create` = builds a new model from params · `multi-texture` = input `{textures:[...]}`.

## How an AI uses it

```js
import plugin from './plugins/let_there_be_noise/let_there_be_noise.js';
const action = plugin.actions.find((a) => a.id === 'addNoise');
const result = action.run(/* input per kind above */, { /* params, defaults in manifest */ });
// result: { model?/texture?, report, summary } — inputs are never mutated.
```

Headless CLI (same actions, files in/out):

```bash
node plugins/run.mjs run let_there_be_noise addNoise --consent \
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
