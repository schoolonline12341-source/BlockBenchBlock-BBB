# REA study — Blockbench (Bedrock Block) as the target

Following the [REA](https://github.com/morluto/rea) approach: inspect the target,
record evidence and limits, then rebuild clean-room in the requested stack
(the [Craft Anything](https://github.com/storytold/craft-anything) loop:
Study → Build → Check). No Blockbench source code or assets were copied; the
format facts below come from Microsoft's public Bedrock schema documentation
and from observing the public web editor's Bedrock Block workspace.

## Target

`https://web.blockbench.net/` — the browser build of Blockbench. Its start
screen offers model types including **Java Block/Item**, **Bedrock Entity** and
**Bedrock Block**. This project recreates **Bedrock Block only**.

## Evidence (Bedrock geometry format 1.12.0)

From Microsoft Learn's geometry 1.12.0 schema reference
(`minecraftschema_geometry_1.12.0`):

- Top level: `{ "format_version": "1.12.0", "minecraft:geometry": [ … ] }`.
- Each geometry has `description` (`identifier`, `texture_width`,
  `texture_height`, `visible_bounds_width/height`, `visible_bounds_offset`)
  and `bones[]`.
- A bone has `name`, optional `parent`, `pivot`, `rotation`, `mirror`,
  `inflate`, and `cubes[]`.
- A cube has `origin` (lower corner), `size`, optional `pivot`/`rotation`
  (degrees), `inflate`, `mirror`, and `uv` in one of two forms:
  - **Box UV**: `uv: [x, y]` — the upper-left corner of the classic unfolded
    box layout (top row `up|down`, second row `west|north|east|south`).
  - **Per-face UV**: `uv: { north|south|east|west|up|down: { uv, uv_size?,
    material_instance? } }`. Omitting a face means it is not drawn.
    `uv_size` defaults to the face dimensions; negative values flip the face.
- Face orientation (schema wording): north faces −Z, south +Z, west −X,
  east +X, up +Y, down −Y; each face's `uv` origin is its upper-left corner
  *when looking at that face*, with the up/down origins defined relative to
  facing north. BBB follows exactly this "readable from outside" convention
  (`faceCorners` in the core spec).
- Blockbench's own Bedrock Block export (public tutorials, e.g. Microsoft's
  "Create a Sushi Block") writes `format_version 1.12.0`, a bone named
  `bb_main` with pivot `[0,0,0]`, and cubes in model units where a full block
  spans 16 units. Geometry is referenced from the block definition by its
  `identifier` (`geometry.<name>`).

## Workspace behaviour mapped from the web editor

| Blockbench (Bedrock Block) concept | BBB equivalent |
|---|---|
| Outliner tree of bones → cubes | Outliner panel (bones, nested cubes, visibility) |
| 3D viewport: orbit, grid, axes, cube selection | Canvas viewport, orbit/move/zoom, grid + block footprint, axis legend |
| Element panel: From/To/Size, rotation, pivot | Inspector vec3 editors (see below) |
| UV editor with per-face tabs | Box-UV offset or per-face chips with `uv`/`uv_size` |
| Texture panel (import PNG) | Texture panel with upload/drop + checkerboard preview |
| File → Export Bedrock Geometry | Export menu (geometry + RP snippets + PNG) |
| … | … |

Deliberately **not** recreated: animations/timeline (Bedrock block geometry has
no animation of its own), Java/OptiFine/entity formats, plugins, marketplace,
accounts. The timeline in Blockbench exists for entities; for blocks it is dead
weight, and omitting it is a feature of this recreation.

## Upstream source study (Blockbench itself, v5.2.4)

Blockbench is open source, so the second pass studied the upstream code directly:
`JannisX11/blockbench` @ `a9603c8` (v5.2.4), files `js/formats/bedrock/bedrock.js`
(the shared Bedrock codec + the `bedrock_block` format definition),
`js/formats/bedrock/bedrock_voxel_shape.ts` (collision/selection boxes),
`js/outliner/types/cube.js` (UV modes), `js/io/project.ts` (defaults) and
`lang/en.json` (format info strings).

> **License boundary:** upstream Blockbench is GPL-3.0. BBB is MIT. Nothing was
> copied; the study only extracted *format behaviour* (facts: coordinate
> conversions, defaults, limits, export structure) and reimplemented it
> clean-room in BBB's own code, with the upstream file/function named as the
> evidence where it matters.

Findings that changed BBB (each verified against the upstream code):

| Upstream behaviour | Where | BBB alignment |
|---|---|---|
| Block coords centred: X/Z −8…8, Y 0…16 (`centered_grid`, X-mirrored cube/pivot/rotation export) | `bedrock_block` format + `parseCube`/`compileCube` negating X and X/Y rotations | Presets/examples/viewport/validator now use centred file coords; BBB's rotation order (X→Y→Z, three.js `ZYX`) matches upstream's negated-angle composition |
| Size limit: 30 units span; the 30-box's centre may be off-centre ≤ 7, i.e. geometry within x/z −22…22, y −14…30; ≥1 unit inside the base block per axis | `block_format.cube_size_limiter` (`getModelCenter` centre range [−7,1,−7, 7,15,7]); `format.bedrock_block.info.size_limit`; Microsoft oversized-block rules 1–3 | Validator `BBB021` (span) / `BBB024` (envelope — bounds, not the model's centre: a floor carpet's centre is 7.5 below the block centre yet perfectly legal) / `BBB025` (base-block overlap) |
| Visible bounds auto-computed, nevershrunk (`calculateVisibleBox`, +8 shift; default box `[1,1,0]`) | `bedrock.js` `calculateVisibleBox()` | `autoVisibleBounds` on export; reproduces upstream's sushi-tutorial numbers (2 / 2.5 / 0.75) for a full block |
| Cube `inflate` inherits bone `inflate`; cube `mirror` inherits bone `mirror`; bone mirror written when set; cube mirror written only when it differs from the bone | `parseCube` (`s.inflate ?? bone_data.inflate`), `compileGroup`/`compileCube` | Import resolves inheritance; export mirrors the relative-mirror rule |
| Per-face `uv_rotation` and `material_instance` supported | `parseCube`/`compileCube` (`face.rotation`, `face.material_name`) | Model, editor UI, renderer sampling, validator `BBB023` |
| Up/down faces exported flipped (negative `uv_size`) | `compileCube` up/down branch | Preset per-face cubes emit BB-style flipped up/down UVs |
| Collision/selection boxes generated from bounding-box elements (`origin: [-toX, fromY, fromZ]`) | `bedrock_voxel_shape.ts` | BBB derives a clamped box from model bounds; new voxel-shape export |

Not adopted (out of scope for Bedrock Block here): texture meshes, locators,
display transforms, animations — upstream gates most of these off for
`bedrock_block` (`animation_mode: false`), and the rest belong to entities.

## Limits of this examination

- The web editor is a compiled bundle; per REA practice we did **not** extract
  or decompile its code. Behaviour was mapped from the public UI, the public
  format schema and public export examples — a clean-room spec, not a copy.
- Exact game-version rendering nuances (face culling with >45° rotations,
  material instance alpha modes, `1.16.0` locator fields) are documented as
  validation warnings rather than emulated; they belong to Minecraft, not to
  the geometry file.
- Rotation composition order is documented as X→Y→Z in the core spec and
  implemented identically in JS and Rust; exotic multi-axis cases should be
  eyeballed against the real game.

## Craft-Anything loop as applied here

1. **Study** — this document; the format is small enough to specify completely
   (faces, UV layouts, pivots, bounds) before writing code.
2. **Build** — requested stack honoured: a headless CLI/CDI core in Rust
   (std-only single binary) with the interactive viewport in dependency-free JS.
3. **Check** — every build artefact is compared against the spec:
   `tests/core.test.mjs` (JS), mirrored Rust unit tests incl. Python-generated
   DEFLATE/PNG fixtures, example renders in `docs/img/`, and API smoke tests
   against `/api/health|validate|export|render`.
