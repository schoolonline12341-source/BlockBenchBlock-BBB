//! Bedrock Block model: editor representation, transforms, UV resolution,
//! import/export, and presets.
//!
//! This mirrors `web/core.js` function-for-function so the headless Rust
//! binary and the browser editor agree on geometry. Coordinate system:
//! origin = cube lower corner, +Y up, 16 units = 1 block; faces are
//! north=-Z, south=+Z, west=-X, east=+X, up=+Y, down=-Y.

use crate::json::{self, Value};
use std::collections::HashMap;

pub const FACES: [&str; 6] = ["north", "south", "east", "west", "up", "down"];
pub const FACE_NORTH: usize = 0;
pub const FACE_SOUTH: usize = 1;
pub const FACE_EAST: usize = 2;
pub const FACE_WEST: usize = 3;
pub const FACE_UP: usize = 4;
pub const FACE_DOWN: usize = 5;

pub type Vec3 = [f64; 3];
pub type Vec2 = [f64; 2];

#[derive(Clone, Debug, PartialEq)]
pub struct FaceUv {
    pub uv: Vec2,
    pub uv_size: Option<Vec2>,
    /// Per-face UV rotation in degrees (Blockbench `uv_rotation`).
    pub rotation: f64,
    /// Optional per-face `material_instance` (Blockbench material_name).
    pub material_instance: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Cube {
    pub name: String,
    pub origin: Vec3,
    pub size: Vec3,
    pub pivot: Option<Vec3>,
    pub rotation: Vec3,
    pub inflate: f64,
    pub mirror: bool,
    pub per_face: bool,
    pub uv: Vec2,
    /// Per-face UVs when `per_face` is true. `None` = face omitted (not drawn).
    pub faces: [Option<FaceUv>; 6],
    pub visible: bool,
}

impl Default for Cube {
    fn default() -> Self {
        Cube {
            name: "cube".to_string(),
            origin: [0.0, 0.0, 0.0],
            size: [16.0, 16.0, 16.0],
            pivot: None,
            rotation: [0.0, 0.0, 0.0],
            inflate: 0.0,
            mirror: false,
            per_face: false,
            uv: [0.0, 0.0],
            faces: [None, None, None, None, None, None],
            visible: true,
        }
    }
}

impl Cube {
    pub fn full_face(name: &str, origin: Vec3, size: Vec3) -> Cube {
        let mut c = Cube::default();
        c.name = name.to_string();
        c.origin = origin;
        c.size = size;
        c.per_face = true;
        for f in c.faces.iter_mut() {
            *f = Some(FaceUv { uv: [0.0, 0.0], uv_size: None, rotation: 0.0, material_instance: None });
        }
        // Blockbench exports up/down flipped (negative uv_size).
        let (w, d) = (size[0], size[2]);
        c.faces[FACE_UP] = Some(FaceUv { uv: [w, d], uv_size: Some([-w, -d]), rotation: 0.0, material_instance: None });
        c.faces[FACE_DOWN] = Some(FaceUv { uv: [w, d], uv_size: Some([-w, -d]), rotation: 0.0, material_instance: None });
        c
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Bone {
    pub name: String,
    pub parent: Option<String>,
    pub mirror: bool,
    pub pivot: Vec3,
    pub rotation: Vec3,
    pub cubes: Vec<Cube>,
    pub visible: bool,
}

/// An editable Bedrock `{origin, size}` collision/selection box.
#[derive(Clone, Debug, PartialEq)]
pub struct EditorBox {
    pub origin: Vec3,
    pub size: Vec3,
}

/// Block-behaviour properties written into the exported block definition
/// (menu category, material instances, mining/light components, recipe).
/// Editor/project-level state: not part of the .geo.json geometry file.
#[derive(Clone, Debug)]
pub struct BlockProps {
    pub category: String,
    pub group: String,
    pub hidden_in_commands: bool,
    pub display_name: String,
    pub render_method: String,
    pub ambient_occlusion: bool,
    pub face_dimming: bool,
    pub destroy_time: Option<f64>,
    pub explosion_resistance: Option<f64>,
    pub light_emission: Option<f64>,
    pub light_dampening: Option<f64>,
    pub friction: Option<f64>,
    pub map_color: String,
    pub flammable: bool,
    pub flammable_catch: f64,
    pub flammable_destroy: f64,
    pub sound: String,
    pub placement_rotation: bool,
    pub placement_rotation_offset: f64,
    pub collision_boxes: Vec<EditorBox>,
    pub selection_box: Option<EditorBox>,
    pub recipe_enabled: bool,
    pub recipe_ingredient: String,
    pub recipe_count: f64,
    pub recipe_shape: String,
    pub recipe_unlock: String,
}

impl Default for BlockProps {
    fn default() -> Self {
        BlockProps {
            category: "construction".to_string(),
            group: String::new(),
            hidden_in_commands: false,
            display_name: String::new(),
            render_method: "opaque".to_string(),
            ambient_occlusion: true,
            face_dimming: false,
            destroy_time: None,
            explosion_resistance: None,
            light_emission: None,
            light_dampening: None,
            friction: None,
            map_color: String::new(),
            flammable: false,
            flammable_catch: 50.0,
            flammable_destroy: 0.0,
            sound: "stone".to_string(),
            placement_rotation: false,
            placement_rotation_offset: 0.0,
            collision_boxes: Vec::new(),
            selection_box: None,
            recipe_enabled: false,
            recipe_ingredient: "minecraft:stone".to_string(),
            recipe_count: 1.0,
            recipe_shape: "full".to_string(),
            recipe_unlock: "ingredient".to_string(),
        }
    }
}

pub struct Model {
    pub format_version: String,
    pub identifier: String,
    pub namespace: String,
    pub texture_width: f64,
    pub texture_height: f64,
    pub visible_bounds_width: f64,
    pub visible_bounds_height: f64,
    pub visible_bounds_offset: Vec3,
    pub bones: Vec<Bone>,
    pub block_props: BlockProps,
    /// Non-fatal problems noticed while importing a file (e.g. extra
    /// geometries dropped). The CLI prints these; never serialised.
    pub import_warnings: Vec<String>,
}

impl Default for Model {
    fn default() -> Self {
        Model {
            format_version: "1.12.0".to_string(),
            identifier: "geometry.custom_block".to_string(),
            namespace: "bbb".to_string(),
            texture_width: 16.0,
            texture_height: 16.0,
            visible_bounds_width: 2.0,
            visible_bounds_height: 2.5,
            visible_bounds_offset: [0.0, 0.75, 0.0],
            block_props: BlockProps::default(),
            import_warnings: Vec::new(),
            bones: vec![Bone {
                name: "bb_main".to_string(),
                parent: None,
                pivot: [0.0, 0.0, 0.0],
                rotation: [0.0, 0.0, 0.0],
                cubes: vec![Cube::default()],
                mirror: false,
                visible: true,
            }],
        }
    }
}

// ------------------------------------------------------------------ math ---
pub fn rotate_vec(v: Vec3, rot: Vec3) -> Vec3 {
    let (mut x, mut y, mut z) = (v[0], v[1], v[2]);
    let rx = rot[0].to_radians();
    let (c, s) = (rx.cos(), rx.sin());
    let (y2, z2) = (y * c - z * s, y * s + z * c);
    y = y2;
    z = z2;
    let ry = rot[1].to_radians();
    let (c, s) = (ry.cos(), ry.sin());
    let (x2, z2) = (x * c + z * s, -x * s + z * c);
    x = x2;
    z = z2;
    let rz = rot[2].to_radians();
    let (c, s) = (rz.cos(), rz.sin());
    let (x2, y2) = (x * c - y * s, x * s + y * c);
    x = x2;
    y = y2;
    [x, y, z]
}

pub fn add(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
pub fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub fn effective_origin(cube: &Cube) -> Vec3 {
    let i = cube.inflate;
    [cube.origin[0] - i, cube.origin[1] - i, cube.origin[2] - i]
}
pub fn effective_size(cube: &Cube) -> Vec3 {
    let i = cube.inflate;
    [cube.size[0] + 2.0 * i, cube.size[1] + 2.0 * i, cube.size[2] + 2.0 * i]
}

pub fn default_face_uv_size(size: Vec3, face: usize) -> Vec2 {
    match face {
        FACE_NORTH | FACE_SOUTH => [size[0], size[1]],
        FACE_EAST | FACE_WEST => [size[2], size[1]],
        _ => [size[0], size[2]],
    }
}

/// Classic Minecraft box-UV unfolding rectangle for one face.
pub fn box_uv_rect(size: Vec3, uv: Vec2, face: usize) -> (Vec2, Vec2) {
    let (w, h, d) = (size[0], size[1], size[2]);
    let (x, y) = (uv[0], uv[1]);
    match face {
        FACE_UP => ([x + d, y], [w, d]),
        FACE_DOWN => ([x + d + w, y], [w, d]),
        FACE_WEST => ([x, y + d], [d, h]),
        FACE_NORTH => ([x + d, y + d], [w, h]),
        FACE_EAST => ([x + d + w, y + d], [d, h]),
        _ => ([x + 2.0 * d + w, y + d], [w, h]), // south
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ResolvedUv {
    pub uv: Vec2,
    pub uv_size: Vec2,
    pub rotation: f64,
    pub material_instance: Option<String>,
}

/// Resolved UV rect for a face. None => face omitted (per-face mode).
pub fn resolve_face_uv(cube: &Cube, face: usize) -> Option<ResolvedUv> {
    if cube.per_face {
        let f = cube.faces[face].as_ref()?;
        Some(ResolvedUv {
            uv: f.uv,
            uv_size: f.uv_size.unwrap_or_else(|| default_face_uv_size(cube.size, face)),
            rotation: f.rotation,
            material_instance: f.material_instance.clone(),
        })
    } else {
        let (uv, uv_size) = box_uv_rect(cube.size, cube.uv, face);
        Some(ResolvedUv { uv, uv_size, rotation: 0.0, material_instance: None })
    }
}

/// Face corners ordered P00,P10,P11,P01 with (u,v) = (0,0),(1,0),(1,1),(0,1),
/// reading correctly when viewed from outside the face.
pub fn face_corners(origin: Vec3, size: Vec3, face: usize) -> [Vec3; 4] {
    let (ox, oy, oz) = (origin[0], origin[1], origin[2]);
    let x1 = ox + size[0];
    let y1 = oy + size[1];
    let z1 = oz + size[2];
    match face {
        FACE_NORTH => [[x1, y1, oz], [ox, y1, oz], [ox, oy, oz], [x1, oy, oz]],
        FACE_SOUTH => [[ox, y1, z1], [x1, y1, z1], [x1, oy, z1], [ox, oy, z1]],
        FACE_EAST => [[x1, y1, z1], [x1, y1, oz], [x1, oy, oz], [x1, oy, z1]],
        FACE_WEST => [[ox, y1, oz], [ox, y1, z1], [ox, oy, z1], [ox, oy, oz]],
        FACE_UP => [[ox, y1, z1], [x1, y1, z1], [x1, y1, oz], [ox, y1, oz]],
        _ => [[x1, oy, z1], [ox, oy, z1], [ox, oy, oz], [x1, oy, oz]], // down
    }
}

fn bone_index_map(model: &Model) -> HashMap<String, usize> {
    let mut m = HashMap::new();
    for (i, b) in model.bones.iter().enumerate() {
        m.entry(b.name.clone()).or_insert(i);
    }
    m
}

pub fn bone_chain(model: &Model, bone_name: &str, point: Vec3) -> Vec3 {
    let by_name = bone_index_map(model);
    let mut chain: Vec<usize> = Vec::new();
    let mut guard: Vec<String> = Vec::new();
    let mut cur = by_name.get(bone_name).copied();
    while let Some(idx) = cur {
        let bone = &model.bones[idx];
        if guard.contains(&bone.name) {
            break;
        }
        guard.push(bone.name.clone());
        chain.push(idx);
        cur = bone.parent.as_ref().and_then(|p| by_name.get(p).copied());
    }
    chain.reverse();
    let mut p = point;
    for idx in chain {
        let bone = &model.bones[idx];
        if bone.rotation != [0.0, 0.0, 0.0] {
            p = add(bone.pivot, rotate_vec(sub(p, bone.pivot), bone.rotation));
        }
    }
    p
}

pub fn cube_point(model: &Model, bone: &Bone, cube: &Cube, p: Vec3) -> Vec3 {
    let mut q = p;
    if cube.rotation != [0.0, 0.0, 0.0] {
        let pivot = cube.pivot.unwrap_or([
            cube.origin[0] + cube.size[0] / 2.0,
            cube.origin[1] + cube.size[1] / 2.0,
            cube.origin[2] + cube.size[2] / 2.0,
        ]);
        q = add(pivot, rotate_vec(sub(q, pivot), cube.rotation));
    }
    bone_chain(model, &bone.name, q)
}

#[derive(Clone, Debug, PartialEq)]
pub struct FaceInstance {
    pub bone_name: String,
    pub cube_name: String,
    pub face: usize,
    pub corners: [Vec3; 4],
    pub uv: Vec2,
    pub uv_size: Vec2,
    pub rotation: f64,
}

pub fn collect_faces(model: &Model) -> Vec<FaceInstance> {
    let mut out = Vec::new();
    for bone in &model.bones {
        if !bone.visible {
            continue;
        }
        for cube in &bone.cubes {
            if !cube.visible {
                continue;
            }
            let eo = effective_origin(cube);
            let es = effective_size(cube);
            for face in 0..6 {
                let r = match resolve_face_uv(cube, face) {
                    Some(r) => r,
                    None => continue,
                };
                let (uv, uv_size) = (r.uv, r.uv_size);
                let corners = face_corners(eo, es, face).map(|p| cube_point(model, bone, cube, p));
                out.push(FaceInstance {
                    bone_name: bone.name.clone(),
                    cube_name: cube.name.clone(),
                    face,
                    corners,
                    uv,
                    uv_size,
                    rotation: r.rotation,
                });
            }
        }
    }
    out
}

pub fn cube_bounds(model: &Model, bone: &Bone, cube: &Cube) -> (Vec3, Vec3) {
    let eo = effective_origin(cube);
    let es = effective_size(cube);
    let mut min: Vec3 = [f64::INFINITY; 3];
    let mut max: Vec3 = [f64::NEG_INFINITY; 3];
    for face in 0..6 {
        for p in face_corners(eo, es, face) {
            let q = cube_point(model, bone, cube, p);
            for i in 0..3 {
                if q[i] < min[i] {
                    min[i] = q[i];
                }
                if q[i] > max[i] {
                    max[i] = q[i];
                }
            }
        }
    }
    (min, max)
}

pub fn compute_bounds(model: &Model) -> Option<(Vec3, Vec3)> {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut found = false;
    for bone in &model.bones {
        for cube in &bone.cubes {
            let eo = effective_origin(cube);
            let es = effective_size(cube);
            for face in 0..6 {
                for p in face_corners(eo, es, face) {
                    let q = cube_point(model, bone, cube, p);
                    found = true;
                    for i in 0..3 {
                        if q[i] < min[i] {
                            min[i] = q[i];
                        }
                        if q[i] > max[i] {
                            max[i] = q[i];
                        }
                    }
                }
            }
        }
    }
    if found {
        Some((min, max))
    } else {
        None
    }
}

pub fn model_summary_value(model: &Model) -> Value {
    let cubes: usize = model.bones.iter().map(|b| b.cubes.len()).sum();
    let bounds = compute_bounds(model);
    let bounds_v = match bounds {
        Some((min, max)) => json::obj(vec![
            ("min", json::num_vec(min)),
            ("max", json::num_vec(max)),
        ]),
        None => Value::Null,
    };
    json::obj(vec![
        ("identifier", Value::Str(model.identifier.clone())),
        ("bones", Value::Num(model.bones.len() as f64)),
        ("cubes", Value::Num(cubes as f64)),
        ("faces", Value::Num(collect_faces(model).len() as f64)),
        ("texture_width", Value::Num(model.texture_width)),
        ("texture_height", Value::Num(model.texture_height)),
        ("bounds", bounds_v),
    ])
}

// --------------------------------------------------------------- presets ---
fn std_bone(cubes: Vec<Cube>) -> Bone {
    Bone {
        name: "bb_main".to_string(),
        parent: None,
        pivot: [0.0, 0.0, 0.0],
        rotation: [0.0, 0.0, 0.0],
        cubes,
        mirror: false,
        visible: true,
    }
}

fn base(identifier: &str, bones: Vec<Bone>) -> Model {
    Model {
        format_version: "1.12.0".to_string(),
        identifier: identifier.to_string(),
        namespace: "bbb".to_string(),
        texture_width: 16.0,
        texture_height: 16.0,
        visible_bounds_width: 2.0,
        visible_bounds_height: 2.5,
        visible_bounds_offset: [0.0, 0.75, 0.0],
        block_props: BlockProps::default(),
        import_warnings: Vec::new(),
        bones,
    }
}

fn named(name: &str, origin: Vec3, size: Vec3) -> Cube {
    let mut c = Cube::default();
    c.name = name.to_string();
    c.origin = origin;
    c.size = size;
    c
}

pub fn preset_names() -> [&'static str; 6] {
    ["full", "slab", "pillar", "stairs", "crate", "cross"]
}

pub fn preset(name: &str) -> Option<Model> {
    match name {
        "full" => Some(base(
            "geometry.full_block",
            vec![std_bone(vec![Cube::full_face("cube", [-8.0, 0.0, -8.0], [16.0, 16.0, 16.0])])],
        )),
        "slab" => Some(base(
            "geometry.slab_block",
            vec![std_bone(vec![Cube::full_face("slab", [-8.0, 0.0, -8.0], [16.0, 8.0, 16.0])])],
        )),
        "pillar" => Some(base(
            "geometry.pillar_block",
            vec![std_bone(vec![
                Cube::full_face("shaft", [-6.0, 2.0, -6.0], [12.0, 12.0, 12.0]),
                Cube::full_face("cap_top", [-8.0, 14.0, -8.0], [16.0, 2.0, 16.0]),
                Cube::full_face("cap_bottom", [-8.0, 0.0, -8.0], [16.0, 2.0, 16.0]),
            ])],
        )),
        "stairs" => {
            let mut m = base(
                "geometry.stairs_block",
                vec![std_bone(vec![
                    Cube::full_face("step_low", [-8.0, 0.0, -8.0], [16.0, 6.0, 16.0]),
                    Cube::full_face("step_mid", [-8.0, 6.0, -4.0], [16.0, 6.0, 12.0]),
                    Cube::full_face("step_high", [-8.0, 12.0, 0.0], [16.0, 4.0, 8.0]),
                ])],
            );
            // One collision box per step (arrays need format >= 1.26.0).
            m.block_props.collision_boxes = vec![
                EditorBox { origin: [-8.0, 0.0, -8.0], size: [16.0, 6.0, 16.0] },
                EditorBox { origin: [-8.0, 6.0, -4.0], size: [16.0, 6.0, 12.0] },
                EditorBox { origin: [-8.0, 12.0, 0.0], size: [16.0, 4.0, 8.0] },
            ];
            Some(m)
        }
        "crate" => {
            let mut m = base(
                "geometry.crate_block",
                vec![std_bone(vec![
                    named("body", [-7.0, 1.0, -7.0], [14.0, 14.0, 14.0]),
                    post("post_a", [-8.0, 0.0, -8.0]),
                    post("post_b", [5.0, 0.0, -8.0]),
                    post("post_c", [-8.0, 0.0, 5.0]),
                    post("post_d", [5.0, 0.0, 5.0]),
                    lid_cube(),
                    handle_cube(),
                ])],
            );
            m.texture_width = 64.0;
            m.texture_height = 64.0;
            Some(m)
        }
        "cross" => {
            let plate_x = {
                let mut c = named("plate_x", [-0.5, 0.0, -8.0], [1.0, 16.0, 16.0]);
                c.per_face = true;
                for f in [FACE_NORTH, FACE_SOUTH, FACE_EAST, FACE_WEST] {
                    c.faces[f] = Some(FaceUv { uv: [0.0, 0.0], uv_size: Some([16.0, 16.0]), rotation: 0.0, material_instance: None });
                }
                c
            };
            let plate_z = {
                let mut c = named("plate_z", [-8.0, 0.0, -0.5], [16.0, 16.0, 1.0]);
                c.per_face = true;
                for f in [FACE_NORTH, FACE_SOUTH, FACE_EAST, FACE_WEST] {
                    c.faces[f] = Some(FaceUv { uv: [0.0, 0.0], uv_size: Some([16.0, 16.0]), rotation: 0.0, material_instance: None });
                }
                c
            };
            let mut m = base("geometry.cross_block", vec![std_bone(vec![plate_x, plate_z])]);
            // Plant-like crossed plates need alpha-tested cutout, not opaque.
            m.block_props.render_method = "alpha_test".to_string();
            Some(m)
        }
        _ => None,
    }
}

fn post(name: &str, origin: Vec3) -> Cube {
    let mut c = named(name, origin, [3.0, 16.0, 3.0]);
    c.uv = [32.0, 0.0];
    c
}

fn lid_cube() -> Cube {
    let mut c = named("lid", [-8.0, 15.0, -8.0], [16.0, 1.0, 16.0]);
    c.per_face = true;
    let set = |c: &mut Cube, face: usize, uv: Vec2, sz: Vec2| {
        c.faces[face] = Some(FaceUv { uv, uv_size: Some(sz), rotation: 0.0, material_instance: None });
    };
    set(&mut c, FACE_NORTH, [0.0, 32.0], [16.0, 1.0]);
    set(&mut c, FACE_SOUTH, [0.0, 33.0], [16.0, 1.0]);
    set(&mut c, FACE_EAST, [16.0, 32.0], [16.0, 1.0]);
    set(&mut c, FACE_WEST, [16.0, 33.0], [16.0, 1.0]);
    // Blockbench flips up/down UVs (negative uv_size) on export.
    set(&mut c, FACE_UP, [48.0, 48.0], [-16.0, -16.0]);
    set(&mut c, FACE_DOWN, [64.0, 48.0], [-16.0, -16.0]);
    c
}

fn handle_cube() -> Cube {
    let mut c = named("handle", [-2.5, 15.0, -1.0], [5.0, 1.5, 2.0]);
    c.pivot = Some([0.0, 15.5, 0.0]);
    c.rotation = [0.0, 0.0, 45.0];
    c.uv = [0.0, 48.0];
    c
}

// ---------------------------------------------------------- JSON helpers ---
fn get_num(v: &Value, default: f64) -> f64 {
    v.as_num().filter(|n| n.is_finite()).unwrap_or(default)
}
fn get_vec3(v: Option<&Value>, fallback: Vec3) -> Vec3 {
    match v.and_then(|x| x.as_arr()) {
        Some(a) => [
            get_num(a.get(0).unwrap_or(&Value::Null), fallback[0]),
            get_num(a.get(1).unwrap_or(&Value::Null), fallback[1]),
            get_num(a.get(2).unwrap_or(&Value::Null), fallback[2]),
        ],
        None => fallback,
    }
}
fn get_vec2(v: Option<&Value>, fallback: Vec2) -> Vec2 {
    match v.and_then(|x| x.as_arr()) {
        Some(a) => [
            get_num(a.get(0).unwrap_or(&Value::Null), fallback[0]),
            get_num(a.get(1).unwrap_or(&Value::Null), fallback[1]),
        ],
        None => fallback,
    }
}
fn get_str(v: Option<&Value>, fallback: &str) -> String {
    v.and_then(|x| x.as_str()).unwrap_or(fallback).to_string()
}

/// Editor model (the JSON the web UI sends) -> Model.
pub fn from_editor_value(v: &Value) -> Model {
    let mut m = Model::default();
    m.format_version = get_str(v.get("format_version"), "1.12.0");
    m.identifier = get_str(v.get("identifier"), "geometry.custom_block");
    m.namespace = get_str(v.get("namespace"), "bbb");
    m.texture_width = get_num(v.get("texture_width").unwrap_or(&Value::Null), 16.0);
    m.texture_height = get_num(v.get("texture_height").unwrap_or(&Value::Null), 16.0);
    m.visible_bounds_width = get_num(v.get("visible_bounds_width").unwrap_or(&Value::Null), 2.0);
    m.visible_bounds_height = get_num(v.get("visible_bounds_height").unwrap_or(&Value::Null), 2.0);
    m.visible_bounds_offset = get_vec3(v.get("visible_bounds_offset"), [0.0, 0.0, 0.0]);
    if let Some(bp) = v.get("block_props") {
        let p = &mut m.block_props;
        p.category = get_str(bp.get("category"), &p.category.clone());
        p.group = get_str(bp.get("group"), "");
        p.hidden_in_commands = bp.get("hidden_in_commands").and_then(|x| x.as_bool()).unwrap_or(false);
        p.display_name = get_str(bp.get("display_name"), "");
        p.render_method = get_str(bp.get("render_method"), "opaque");
        p.ambient_occlusion = bp.get("ambient_occlusion").and_then(|x| x.as_bool()).unwrap_or(true);
        p.face_dimming = bp.get("face_dimming").and_then(|x| x.as_bool()).unwrap_or(false);
        p.destroy_time = bp.get("destroy_time").and_then(|x| x.as_num()).filter(|n| n.is_finite());
        p.explosion_resistance = bp.get("explosion_resistance").and_then(|x| x.as_num()).filter(|n| n.is_finite());
        p.light_emission = bp.get("light_emission").and_then(|x| x.as_num()).filter(|n| n.is_finite());
        p.light_dampening = bp.get("light_dampening").and_then(|x| x.as_num()).filter(|n| n.is_finite());
        p.friction = bp.get("friction").and_then(|x| x.as_num()).filter(|n| n.is_finite());
        p.map_color = get_str(bp.get("map_color"), "");
        p.flammable = bp.get("flammable").and_then(|x| x.as_bool()).unwrap_or(false);
        p.flammable_catch = get_num(bp.get("flammable_catch").unwrap_or(&Value::Null), 50.0);
        p.flammable_destroy = get_num(bp.get("flammable_destroy").unwrap_or(&Value::Null), 0.0);
        p.sound = get_str(bp.get("sound"), "stone");
        p.placement_rotation = bp.get("placement_rotation").and_then(|x| x.as_bool()).unwrap_or(false);
        p.placement_rotation_offset = get_num(bp.get("placement_rotation_offset").unwrap_or(&Value::Null), 0.0);
        // Boxes may arrive as {origin,size} or {min,max} (>=1.26.70).
        fn read_box(b: &Value) -> EditorBox {
            if b.get("min").map(|v| v.as_arr().is_some()).unwrap_or(false)
                && b.get("max").map(|v| v.as_arr().is_some()).unwrap_or(false)
            {
                // min/max are corner-based (0..16, X unmirrored);
                // convert back to centre-based origin/size (inverse
                // of the 26.60.28 conversion): originX = 8 - maxX,
                // originZ = minZ - 8, size = max - min.
                let min = get_vec3(b.get("min"), [0.0, 0.0, 0.0]);
                let max = get_vec3(b.get("max"), [0.0, 0.0, 0.0]);
                return EditorBox {
                    origin: [8.0 - max[0], min[1], min[2] - 8.0],
                    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
                };
            }
            EditorBox {
                origin: get_vec3(b.get("origin"), [0.0, 0.0, 0.0]),
                size: get_vec3(b.get("size"), [0.0, 0.0, 0.0]),
            }
        }
        if let Some(boxes) = bp.get("collision_boxes").and_then(|x| x.as_arr()) {
            p.collision_boxes = boxes.iter().map(read_box).collect();
        }
        if let Some(sb) = bp.get("selection_box") {
            if !sb.is_null() {
                p.selection_box = Some(read_box(sb));
            }
        }
        if let Some(r) = bp.get("recipe") {
            p.recipe_enabled = r.get("enabled").and_then(|x| x.as_bool()).unwrap_or(false);
            p.recipe_ingredient = get_str(r.get("ingredient"), "minecraft:stone");
            p.recipe_count = get_num(r.get("count").unwrap_or(&Value::Null), 1.0);
            p.recipe_shape = get_str(r.get("shape"), "full");
            p.recipe_unlock = get_str(r.get("unlock"), "ingredient");
        }
    }
    m.bones = Vec::new();
    if let Some(bones) = v.get("bones").and_then(|x| x.as_arr()) {
        for (bi, b) in bones.iter().enumerate() {
            // Non-string bone names are renamed (mirrors import_geometry
            // and core.js) — with a warning, never silently.
            if let Some(nv) = b.get("name") {
                if nv.as_str().is_none() {
                    m.import_warnings.push(format!(
                        "bones[{}] name must be a string; renamed to \"bone{}\"",
                        bi, bi
                    ));
                }
            }
            let mut bone = Bone {
                name: get_str(b.get("name"), &format!("bone{}", bi)),
                parent: b.get("parent").and_then(|p| p.as_str()).map(|s| s.to_string()),
                mirror: b.get("mirror").and_then(|x| x.as_bool()).unwrap_or(false),
                pivot: get_vec3(b.get("pivot"), [0.0, 0.0, 0.0]),
                rotation: get_vec3(b.get("rotation"), [0.0, 0.0, 0.0]),
                cubes: Vec::new(),
                visible: b.get("visible").and_then(|x| x.as_bool()).unwrap_or(true),
            };
            if let Some(cubes) = b.get("cubes").and_then(|x| x.as_arr()) {
                for (ci, c) in cubes.iter().enumerate() {
                    // Editor-model JSON is machine-generated, so a bad
                    // size is defaulted — but never silently (deep test).
                    let size_ok = c
                        .get("size")
                        .and_then(|s| s.as_arr())
                        .map(|a| a.len() == 3 && a.iter().all(|n| n.as_num().map(|x| x.is_finite()).unwrap_or(false)))
                        .unwrap_or(false);
                    if !size_ok {
                        m.import_warnings.push(format!(
                            "bones[{}].cubes[{}] has no valid \"size\"; defaulted to [1,1,1]",
                            bi, ci
                        ));
                    }
                    let mut cube = Cube {
                        name: get_str(c.get("name"), &format!("cube{}", ci + 1)),
                        origin: get_vec3(c.get("origin"), [0.0, 0.0, 0.0]),
                        size: get_vec3(c.get("size"), [1.0, 1.0, 1.0]),
                        pivot: if c.get("pivot").map(|p| !p.is_null()).unwrap_or(false) {
                            Some(get_vec3(c.get("pivot"), [0.0, 0.0, 0.0]))
                        } else {
                            None
                        },
                        rotation: get_vec3(c.get("rotation"), [0.0, 0.0, 0.0]),
                        inflate: get_num(c.get("inflate").unwrap_or(&Value::Null), 0.0),
                        mirror: c.get("mirror").and_then(|x| x.as_bool()).unwrap_or(false),
                        per_face: c.get("uv_mode").and_then(|x| x.as_str()) == Some("per-face"),
                        uv: get_vec2(c.get("uv"), [0.0, 0.0]),
                        faces: [None, None, None, None, None, None],
                        visible: c.get("visible").and_then(|x| x.as_bool()).unwrap_or(true),
                    };
                    if cube.per_face {
                        if let Some(faces) = c.get("faces") {
                            for face in 0..6 {
                                if let Some(fv) = faces.get(FACES[face]) {
                                    // Malformed face fields are defaulted
                                    // here (infallible path) but reported,
                                    // matching import_geometry's errors.
                                    if let Some(mi) = fv.get("material_instance") {
                                        if !mi.is_null() && mi.as_str().is_none() {
                                            m.import_warnings.push(format!(
                                                "bones[{}].cubes[{}].faces.{} material_instance must be a string; ignored",
                                                bi, ci, FACES[face]
                                            ));
                                        }
                                    }
                                    if let Some(r) = fv.get("rotation") {
                                        if !r.is_null() && r.as_num().map(|n| !n.is_finite()).unwrap_or(true) {
                                            m.import_warnings.push(format!(
                                                "bones[{}].cubes[{}].faces.{} rotation must be a number; defaulted to 0",
                                                bi, ci, FACES[face]
                                            ));
                                        }
                                    }
                                    let uv = get_vec2(fv.get("uv"), [0.0, 0.0]);
                                    let uv_size = fv.get("uv_size").and_then(|x| x.as_arr()).map(|_| {
                                        get_vec2(fv.get("uv_size"), default_face_uv_size(cube.size, face))
                                    });
                                    let rotation = get_num(fv.get("rotation").unwrap_or(&Value::Null), 0.0);
                                    let material_instance = fv.get("material_instance").and_then(|x| x.as_str()).map(|x| x.to_string());
                                    cube.faces[face] = Some(FaceUv { uv, uv_size, rotation, material_instance });
                                }
                            }
                        }
                    }
                    bone.cubes.push(cube);
                }
            }
            m.bones.push(bone);
        }
    }
    m
}

/// Model -> editor JSON (for /api/normalize and MCP responses).
pub fn to_editor_value(m: &Model) -> Value {
    let bones: Vec<Value> = m
        .bones
        .iter()
        .map(|b| {
            let cubes: Vec<Value> = b
                .cubes
                .iter()
                .map(|c| {
                    let mut pairs: Vec<(String, Value)> = vec![
                        ("name".to_string(), Value::Str(c.name.clone())),
                        ("origin".to_string(), json::num_vec(c.origin)),
                        ("size".to_string(), json::num_vec(c.size)),
                        (
                            "pivot".to_string(),
                            c.pivot.map(json::num_vec).unwrap_or(Value::Null),
                        ),
                        ("rotation".to_string(), json::num_vec(c.rotation)),
                        ("inflate".to_string(), Value::Num(c.inflate)),
                        ("mirror".to_string(), Value::Bool(c.mirror)),
                        (
                            "uv_mode".to_string(),
                            Value::Str(if c.per_face { "per-face" } else { "box" }.to_string()),
                        ),
                        ("uv".to_string(), json::num_vec2(c.uv)),
                        ("visible".to_string(), Value::Bool(c.visible)),
                    ];
                    if c.per_face {
                        let mut face_pairs: Vec<(String, Value)> = Vec::new();
                        for face in 0..6 {
                            if let Some(f) = &c.faces[face] {
                                let mut fp: Vec<(String, Value)> =
                                    vec![("uv".to_string(), json::num_vec2(f.uv))];
                                if let Some(sz) = f.uv_size {
                                    fp.push(("uv_size".to_string(), json::num_vec2(sz)));
                                }
                                if f.rotation != 0.0 {
                                    fp.push(("rotation".to_string(), Value::Num(f.rotation)));
                                }
                                if let Some(mi) = &f.material_instance {
                                    fp.push(("material_instance".to_string(), Value::Str(mi.clone())));
                                }
                                face_pairs.push((FACES[face].to_string(), Value::Obj(fp)));
                            }
                        }
                        pairs.push(("faces".to_string(), Value::Obj(face_pairs)));
                    } else {
                        pairs.push(("faces".to_string(), Value::Null));
                    }
                    Value::Obj(pairs)
                })
                .collect();
            json::obj(vec![
                ("name", Value::Str(b.name.clone())),
                (
                    "parent",
                    b.parent.clone().map(Value::Str).unwrap_or(Value::Null),
                ),
                ("mirror", Value::Bool(b.mirror)),
                ("pivot", json::num_vec(b.pivot)),
                ("rotation", json::num_vec(b.rotation)),
                ("cubes", Value::Arr(cubes)),
                ("visible", Value::Bool(b.visible)),
            ])
        })
        .collect();
    json::obj(vec![
        ("format_version", Value::Str(m.format_version.clone())),
        ("identifier", Value::Str(m.identifier.clone())),
        ("texture_width", Value::Num(m.texture_width)),
        ("texture_height", Value::Num(m.texture_height)),
        ("visible_bounds_width", Value::Num(m.visible_bounds_width)),
        ("visible_bounds_height", Value::Num(m.visible_bounds_height)),
        ("visible_bounds_offset", json::num_vec(m.visible_bounds_offset)),
        ("namespace", Value::Str(m.namespace.clone())),
        ("block_props", block_props_to_editor_value(&m.block_props)),
        ("bones", Value::Arr(bones)),
    ])
}

/// Serialize BlockProps for the editor JSON shape (mirrors the JS model).
pub fn block_props_to_editor_value(p: &BlockProps) -> Value {
    let opt = |v: Option<f64>| v.map(Value::Num).unwrap_or(Value::Null);
    let box_value = |b: &EditorBox| {
        json::obj(vec![
            ("origin", json::num_vec(b.origin)),
            ("size", json::num_vec(b.size)),
        ])
    };
    json::obj(vec![
        ("category", Value::Str(p.category.clone())),
        ("group", Value::Str(p.group.clone())),
        ("hidden_in_commands", Value::Bool(p.hidden_in_commands)),
        ("display_name", Value::Str(p.display_name.clone())),
        ("render_method", Value::Str(p.render_method.clone())),
        ("ambient_occlusion", Value::Bool(p.ambient_occlusion)),
        ("face_dimming", Value::Bool(p.face_dimming)),
        ("destroy_time", opt(p.destroy_time)),
        ("explosion_resistance", opt(p.explosion_resistance)),
        ("light_emission", opt(p.light_emission)),
        ("light_dampening", opt(p.light_dampening)),
        ("friction", opt(p.friction)),
        ("map_color", Value::Str(p.map_color.clone())),
        ("flammable", Value::Bool(p.flammable)),
        ("flammable_catch", Value::Num(p.flammable_catch)),
        ("flammable_destroy", Value::Num(p.flammable_destroy)),
        ("sound", Value::Str(p.sound.clone())),
        ("placement_rotation", Value::Bool(p.placement_rotation)),
        ("placement_rotation_offset", Value::Num(p.placement_rotation_offset)),
        (
            "collision_boxes",
            Value::Arr(p.collision_boxes.iter().map(box_value).collect()),
        ),
        (
            "selection_box",
            p.selection_box.as_ref().map(box_value).unwrap_or(Value::Null),
        ),
        (
            "recipe",
            json::obj(vec![
                ("enabled", Value::Bool(p.recipe_enabled)),
                ("ingredient", Value::Str(p.recipe_ingredient.clone())),
                ("count", Value::Num(p.recipe_count)),
                ("shape", Value::Str(p.recipe_shape.clone())),
                ("unlock", Value::Str(p.recipe_unlock.clone())),
            ]),
        ),
    ])
}

// ---------------------------------------------------- Bedrock file import ---
/// Parse a Bedrock `.geo.json` file into the editor Model.
/// Strict vec3 for file import: a present-but-malformed vector is an
/// error, never a silent substitution (mirrors web/core.js).
fn strict_vec2(v: &Value, label: &str) -> Result<Vec2, String> {
    match v.as_arr() {
        Some(a) if a.len() == 2 && a.iter().all(|n| n.as_num().map(|x| x.is_finite()).unwrap_or(false)) => {
            Ok([a[0].as_num().unwrap(), a[1].as_num().unwrap()])
        }
        _ => Err(format!("{} must be an array of two numbers", label)),
    }
}

fn strict_vec3(v: Option<&Value>, fallback: Vec3, label: &str) -> Result<Vec3, String> {
    match v {
        None => Ok(fallback),
        Some(val) => match val.as_arr() {
            Some(a) if a.len() == 3 && a.iter().all(|n| n.as_num().map(|x| x.is_finite()).unwrap_or(false)) => {
                Ok([a[0].as_num().unwrap(), a[1].as_num().unwrap(), a[2].as_num().unwrap()])
            }
            _ => Err(format!("{} must be an array of three numbers", label)),
        },
    }
}

pub fn import_geometry(json: &Value) -> Result<Model, String> {
    let list = json
        .get("minecraft:geometry")
        .and_then(|v| v.as_arr())
        .ok_or("no \"minecraft:geometry\" array found")?;
    let g = list.first().ok_or("empty \"minecraft:geometry\" array")?;
    if !matches!(g, Value::Obj(_)) {
        return Err("\"minecraft:geometry[0]\" must be an object".to_string());
    }
    let mut m = Model::default();
    if list.len() > 1 {
        m.import_warnings.push(format!(
            "geometry file contains {} geometries; only the first was imported",
            list.len()
        ));
    }
    if let Some(bv) = g.get("bones") {
        if bv.as_arr().is_none() {
            return Err("geometry \"bones\" must be an array".to_string());
        }
    }
    if g.get("bones").and_then(|v| v.as_arr()).map(|b| b.is_empty()).unwrap_or(true) {
        m.import_warnings.push("geometry has no bones".to_string());
    }
    let desc = g.get("description").filter(|d| matches!(d, Value::Obj(_)));
    m.format_version = get_str(json.get("format_version"), "1.12.0");
    if let Some(d) = desc {
        m.identifier = get_str(d.get("identifier"), "geometry.custom_block");
        m.texture_width = get_num(d.get("texture_width").unwrap_or(&Value::Null), 16.0);
        m.texture_height = get_num(d.get("texture_height").unwrap_or(&Value::Null), 16.0);
        m.visible_bounds_width = get_num(d.get("visible_bounds_width").unwrap_or(&Value::Null), 2.0);
        m.visible_bounds_height = get_num(d.get("visible_bounds_height").unwrap_or(&Value::Null), 2.5);
        m.visible_bounds_offset = get_vec3(d.get("visible_bounds_offset"), [0.0, 0.75, 0.0]);
    }
    m.bones = Vec::new();
    if let Some(bones) = g.get("bones").and_then(|v| v.as_arr()) {
        for (bi, b) in bones.iter().enumerate() {
            if !matches!(b, Value::Obj(_)) {
                return Err(format!("bones[{}] must be an object", bi));
            }
            if let Some(cv) = b.get("cubes") {
                if cv.as_arr().is_none() {
                    return Err(format!("bones[{}].cubes must be an array", bi));
                }
            }
            let bone_inflate = get_num(b.get("inflate").unwrap_or(&Value::Null), 0.0);
            let bone_mirror = b.get("mirror").and_then(|x| x.as_bool()).unwrap_or(false);
            if let Some(nv) = b.get("name") {
                if nv.as_str().is_none() {
                    m.import_warnings.push(format!(
                        "bones[{}] name must be a string; renamed to \"bone{}\"",
                        bi, bi
                    ));
                }
            }
            let mut bone = Bone {
                name: get_str(b.get("name"), &format!("bone{}", bi)),
                parent: b.get("parent").and_then(|p| p.as_str()).map(|s| s.to_string()),
                mirror: bone_mirror,
                pivot: strict_vec3(b.get("pivot"), [0.0, 0.0, 0.0], &format!("bones[{}].pivot", bi))?,
                rotation: strict_vec3(b.get("rotation"), [0.0, 0.0, 0.0], &format!("bones[{}].rotation", bi))?,
                cubes: Vec::new(),
                visible: true,
            };
            if let Some(cubes) = b.get("cubes").and_then(|v| v.as_arr()) {
                for (ci, c) in cubes.iter().enumerate() {
                    if !matches!(c, Value::Obj(_)) {
                        return Err(format!("bones[{}].cubes[{}] must be an object", bi, ci));
                    }
                    if c.get("size").is_none() {
                        return Err(format!("bones[{}].cubes[{}] is missing the required \"size\"", bi, ci));
                    }
                    let mut cube = Cube {
                        name: format!("cube{}", ci + 1),
                        origin: strict_vec3(c.get("origin"), [0.0, 0.0, 0.0], &format!("bones[{}].cubes[{}].origin", bi, ci))?,
                        size: strict_vec3(c.get("size"), [1.0, 1.0, 1.0], &format!("bones[{}].cubes[{}].size", bi, ci))?,
                        pivot: if c.get("pivot").map(|p| !p.is_null()).unwrap_or(false) {
                            Some(strict_vec3(c.get("pivot"), [0.0, 0.0, 0.0], &format!("bones[{}].cubes[{}].pivot", bi, ci))?)
                        } else {
                            None
                        },
                        rotation: strict_vec3(c.get("rotation"), [0.0, 0.0, 0.0], &format!("bones[{}].cubes[{}].rotation", bi, ci))?,
                        inflate: c.get("inflate").and_then(|v| v.as_num()).unwrap_or(bone_inflate),
                        mirror: c.get("mirror").and_then(|v| v.as_bool()).unwrap_or(bone_mirror),
                        per_face: false,
                        uv: [0.0, 0.0],
                        faces: [None, None, None, None, None, None],
                        visible: true,
                    };
                    match c.get("uv") {
                        Some(Value::Obj(_)) => {
                            cube.per_face = true;
                            let uv_obj = c.get("uv").unwrap().clone();
                            // Strict per-face entries (mirrors core.js):
                            // malformed uv/uv_size/uv_rotation/
                            // material_instance is a file error, never
                            // a silent substitution (deep test 2 small).
                            for face in 0..6 {
                                let fv = match uv_obj.get(FACES[face]) {
                                    None => continue,
                                    Some(v) if v.is_null() => continue,
                                    Some(v) => v,
                                };
                                let fl = format!("bones[{}].cubes[{}].uv.{}", bi, ci, FACES[face]);
                                if !matches!(fv, Value::Obj(_)) {
                                    return Err(format!("{} must be an object", fl));
                                }
                                let uv = match fv.get("uv") {
                                    None => [0.0, 0.0],
                                    Some(v) => strict_vec2(v, &format!("{}.uv", fl))?,
                                };
                                let uv_size = match fv.get("uv_size") {
                                    None => None,
                                    Some(v) if v.is_null() => None,
                                    Some(v) => Some(strict_vec2(v, &format!("{}.uv_size", fl))?),
                                };
                                let rotation = match fv.get("uv_rotation") {
                                    None => 0.0,
                                    Some(v) if v.is_null() => 0.0,
                                    Some(v) => v
                                        .as_num()
                                        .filter(|n| n.is_finite())
                                        .ok_or_else(|| format!("{}.uv_rotation must be a number", fl))?,
                                };
                                let material_instance = match fv.get("material_instance") {
                                    None => None,
                                    Some(v) if v.is_null() => None,
                                    Some(v) => Some(
                                        v.as_str()
                                            .ok_or_else(|| format!("{}.material_instance must be a string", fl))?
                                            .to_string(),
                                    ),
                                };
                                cube.faces[face] = Some(FaceUv { uv, uv_size, rotation, material_instance });
                            }
                        }
                        Some(Value::Arr(_)) => {
                            cube.uv = get_vec2(c.get("uv"), [0.0, 0.0]);
                        }
                        _ => {}
                    }
                    bone.cubes.push(cube);
                }
            }
            m.bones.push(bone);
        }
    }
    Ok(m)
}

// --------------------------------------------------------- Bedrock export ---
fn clean(n: f64) -> f64 {
    if !n.is_finite() {
        return 0.0;
    }
    let r = (n * 10000.0).round() / 10000.0;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}
fn clean3(v: Vec3) -> Vec3 {
    [clean(v[0]), clean(v[1]), clean(v[2])]
}
fn clean2(v: Vec2) -> Vec2 {
    [clean(v[0]), clean(v[1])]
}

/// "1.21.50" -> [1, 21, 50]; None for anything not X.Y.Z numeric.
pub fn parse_semver(v: &str) -> Option<[i64; 3]> {
    let mut parts = [0i64; 3];
    for (i, part) in v.split('.').enumerate() {
        if i > 2 {
            return None;
        }
        let n: i64 = part.parse().ok()?;
        if n < 0 {
            return None;
        }
        parts[i] = n;
    }
    if v.split('.').count() != 3 {
        return None;
    }
    Some(parts)
}
pub fn cmp_semver(a: [i64; 3], b: [i64; 3]) -> i64 {
    for i in 0..3 {
        if a[i] != b[i] {
            return if a[i] < b[i] { -1 } else { 1 };
        }
    }
    0
}

/// Blockbench's `calculateVisibleBox`, adapted to file coordinates:
/// expands (never shrinks) the user's visible bounds to cover the model.
/// Bounds are shifted by +8 exactly as upstream does.
pub fn auto_visible_bounds(m: &Model) -> (f64, f64, f64) {
    let user_w = m.visible_bounds_width;
    let user_h = m.visible_bounds_height;
    let user_off = m.visible_bounds_offset[1];
    let (min, max) = match compute_bounds(m) {
        Some(b) => b,
        None => return (user_w, user_h, user_off),
    };
    let smin = [min[0] + 8.0, min[1] + 8.0, min[2] + 8.0];
    let smax = [max[0] + 8.0, max[1] + 8.0, max[2] + 8.0];
    let radius = smax[0].max(smax[2]).max(-smin[0]).max(-smin[2]);
    let width = (((radius * 2.0) / 16.0).ceil()).max(user_w);
    let mut y_min = (smin[1] / 16.0).floor().min(user_off - user_h / 2.0);
    let mut y_max = (smax[1] / 16.0).ceil().max(user_off + user_h / 2.0);
    if !y_min.is_finite() { y_min = 0.0; }
    if !y_max.is_finite() { y_max = 0.0; }
    (width, y_max - y_min, (y_max + y_min) / 2.0)
}

pub fn export_geometry(m: &Model, format_version: Option<&str>) -> Value {
    let bones: Vec<Value> = m
        .bones
        .iter()
        .map(|b| {
            let mut pairs: Vec<(String, Value)> = vec![("name".to_string(), Value::Str(b.name.clone()))];
            if let Some(parent) = &b.parent {
                pairs.push(("parent".to_string(), Value::Str(parent.clone())));
            }
            if b.mirror {
                pairs.push(("mirror".to_string(), Value::Bool(true)));
            }
            pairs.push(("pivot".to_string(), json::num_vec(clean3(b.pivot))));
            let brot = clean3(b.rotation);
            if brot != [0.0, 0.0, 0.0] {
                pairs.push(("rotation".to_string(), json::num_vec(brot)));
            }
            let cubes: Vec<Value> = b
                .cubes
                .iter()
                .map(|c| {
                    let mut cp: Vec<(String, Value)> = vec![
                        ("origin".to_string(), json::num_vec(clean3(c.origin))),
                        ("size".to_string(), json::num_vec(clean3(c.size))),
                    ];
                    let crot = clean3(c.rotation);
                    if crot != [0.0, 0.0, 0.0] {
                        let pivot = c.pivot.unwrap_or([
                            c.origin[0] + c.size[0] / 2.0,
                            c.origin[1] + c.size[1] / 2.0,
                            c.origin[2] + c.size[2] / 2.0,
                        ]);
                        cp.push(("pivot".to_string(), json::num_vec(clean3(pivot))));
                        cp.push(("rotation".to_string(), json::num_vec(crot)));
                    }
                    if clean(c.inflate) != 0.0 {
                        cp.push(("inflate".to_string(), Value::Num(clean(c.inflate))));
                    }
                    if c.mirror != b.mirror {
                        cp.push(("mirror".to_string(), Value::Bool(c.mirror)));
                    }
                    if c.per_face {
                        let mut face_pairs: Vec<(String, Value)> = Vec::new();
                        for face in 0..6 {
                            if let Some(f) = &c.faces[face] {
                                let mut fp: Vec<(String, Value)> =
                                    vec![("uv".to_string(), json::num_vec2(clean2(f.uv)))];
                                if let Some(sz) = f.uv_size {
                                    fp.push(("uv_size".to_string(), json::num_vec2(clean2(sz))));
                                }
                                if f.rotation != 0.0 {
                                    fp.push(("uv_rotation".to_string(), Value::Num(clean(f.rotation))));
                                }
                                if let Some(mi) = &f.material_instance {
                                    fp.push(("material_instance".to_string(), Value::Str(mi.clone())));
                                }
                                face_pairs.push((FACES[face].to_string(), Value::Obj(fp)));
                            }
                        }
                        cp.push(("uv".to_string(), Value::Obj(face_pairs)));
                    } else {
                        cp.push(("uv".to_string(), json::num_vec2(clean2(c.uv))));
                    }
                    Value::Obj(cp)
                })
                .collect();
            pairs.push(("cubes".to_string(), Value::Arr(cubes)));
            Value::Obj(pairs)
        })
        .collect();

    let (vb_w, vb_h, vb_off) = auto_visible_bounds(m);
    let desc = json::obj(vec![
        ("identifier", Value::Str(m.identifier.clone())),
        ("texture_width", Value::Num(m.texture_width)),
        ("texture_height", Value::Num(m.texture_height)),
        ("visible_bounds_width", Value::Num(vb_w)),
        ("visible_bounds_height", Value::Num(vb_h)),
        (
            "visible_bounds_offset",
            json::num_vec([0.0, vb_off, clean(m.visible_bounds_offset[2])]),
        ),
    ]);
    json::obj(vec![
        (
            "format_version",
            Value::Str(
                format_version
                    .unwrap_or(&m.format_version)
                    .to_string(),
            ),
        ),
        (
            "minecraft:geometry",
            Value::Arr(vec![json::obj(vec![
                ("description", desc),
                ("bones", Value::Arr(bones)),
            ])]),
        ),
    ])
}

pub fn short_name(identifier: &str) -> String {
    identifier.strip_prefix("geometry.").unwrap_or(identifier).to_string()
}

/// Collision/selection box from model bounds, clamped to the block volume
/// [-8,0,-8]..[8,16,8] (Blockbench generates these from BoundingBox elements).
pub fn block_box(m: &Model) -> (Vec3, Vec3) {
    let lo: Vec3 = [-8.0, 0.0, -8.0];
    let hi: Vec3 = [8.0, 16.0, 8.0];
    match compute_bounds(m) {
        Some((min, max)) => {
            let mut origin = [0.0; 3];
            let mut size = [0.0; 3];
            for i in 0..3 {
                origin[i] = clean(min[i].max(lo[i]));
                size[i] = clean((max[i].min(hi[i]) - min[i].max(lo[i])).max(0.0));
            }
            (origin, size)
        }
        None => (lo, [16.0, 16.0, 16.0]),
    }
}

/// A valid custom-block namespace: starts with a lowercase letter, then
/// lowercase letters/digits/underscore. "minecraft" is reserved (vanilla).
pub fn valid_namespace(ns: &str) -> bool {
    let mut chars = ns.chars();
    match chars.next() {
        Some(c) if c.is_ascii_lowercase() => {}
        _ => return false,
    }
    ns.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// Resolve the effective block namespace (explicit opt wins over the
/// model's), rejecting the reserved "minecraft" namespace.
pub fn resolve_namespace(m: &Model, namespace: Option<&str>) -> Result<String, String> {
    let ns = namespace.unwrap_or(&m.namespace);
    let ns = if ns.is_empty() { "bbb" } else { ns };
    if ns == "minecraft" {
        return Err("custom block namespace must not be \"minecraft\" (reserved for vanilla blocks); choose your own, e.g. \"bbb\"".to_string());
    }
    if !valid_namespace(ns) {
        return Err(format!("invalid block namespace \"{}\" (lowercase letters, digits, underscore; starting with a letter)", ns));
    }
    Ok(ns.to_string())
}

pub const RENDER_METHODS: [&str; 7] = [
    "opaque",
    "alpha_test",
    "alpha_test_single_sided",
    "blend",
    "double_sided",
    "blend_to_opaque",
    "alpha_test_single_sided_to_opaque",
];

/// Distinct per-face material_instance names, first-seen order.
pub fn collect_material_instances(m: &Model) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for bone in &m.bones {
        for cube in &bone.cubes {
            for face in cube.faces.iter().flatten() {
                if let Some(name) = &face.material_instance {
                    if !name.is_empty() && !out.contains(name) {
                        out.push(name.clone());
                    }
                }
            }
        }
    }
    out
}

/// (blocks.json entry, modern block definition, .lang line, voxel shape)
fn material_instances_value(m: &Model, default_texture: &str) -> Value {
    let p = &m.block_props;
    let entry = |tex: &str| {
        let mut pairs: Vec<(String, Value)> = vec![
            ("texture".to_string(), Value::Str(tex.to_string())),
            (
                "render_method".to_string(),
                Value::Str(if p.render_method.is_empty() { "opaque".to_string() } else { p.render_method.clone() }),
            ),
            (
                "ambient_occlusion".to_string(),
                Value::Num(if p.ambient_occlusion { 1.0 } else { 0.0 }),
            ),
        ];
        if p.face_dimming {
            pairs.push(("face_dimming".to_string(), Value::Bool(true)));
        }
        Value::Obj(pairs)
    };
    let mut pairs: Vec<(String, Value)> = vec![("*".to_string(), entry(default_texture))];
    for name in collect_material_instances(m) {
        if name == "*" {
            continue;
        }
        pairs.push((name.clone(), entry(&name)));
    }
    Value::Obj(pairs)
}

pub fn export_snippets(m: &Model, texture: Option<&str>, sound: Option<&str>, display_name: Option<&str>, namespace: Option<&str>) -> Result<(Value, Value, String, Value), String> {
    let short = short_name(&m.identifier);
    let ns = resolve_namespace(m, namespace)?;
    let identifier = format!("{}:{}", ns, short);
    let tex = texture.unwrap_or(&short).to_string();
    let snd = match sound {
        Some(s) => s.to_string(),
        None if !m.block_props.sound.is_empty() => m.block_props.sound.clone(),
        None => "stone".to_string(),
    };
    let blocks_entry = json::obj(vec![(
        &identifier.clone(),
        json::obj(vec![
            ("textures", Value::Str(tex.clone())),
            ("sound", Value::Str(snd)),
        ]),
    )]);
    let mut description_fields: Vec<(&str, Value)> = vec![("identifier", Value::Str(identifier.clone()))];
    {
        let p = &m.block_props;
        if !p.category.is_empty() && p.category != "none" {
            let mut menu: Vec<(&str, Value)> = vec![("category", Value::Str(p.category.clone()))];
            if !p.group.is_empty() {
                menu.push(("group", Value::Str(p.group.clone())));
            }
            if p.hidden_in_commands {
                menu.push(("is_hidden_in_commands", Value::Bool(true)));
            }
            description_fields.push(("menu_category", json::obj(menu)));
        }
        if p.placement_rotation {
            // y_rotation_offset 180 = front face toward the placed-by player
            // (Bedrock Wiki cardinal-orientation example); 0 (default) omitted.
            let mut placement: Vec<(&str, Value)> = vec![(
                "enabled_states",
                Value::Arr(vec![Value::Str("minecraft:cardinal_direction".to_string())]),
            )];
            if [90.0, 180.0, 270.0].contains(&p.placement_rotation_offset) {
                placement.push(("y_rotation_offset", Value::Num(p.placement_rotation_offset)));
            }
            description_fields.push((
                "traits",
                json::obj(vec![("minecraft:placement_direction", json::obj(placement))]),
            ));
        }
    }
    let (box_origin, box_size) = block_box(m);
    let auto_box = EditorBox {
        origin: box_origin,
        size: box_size,
    };
    let collision_boxes = if m.block_props.collision_boxes.is_empty() {
        vec![auto_box.clone()]
    } else {
        m.block_props.collision_boxes.clone()
    };
    let selection_box = m
        .block_props
        .selection_box
        .clone()
        .unwrap_or_else(|| auto_box.clone());
    let box_value = |b: &EditorBox| {
        json::obj(vec![
            ("origin", json::num_vec(b.origin)),
            ("size", json::num_vec(b.size)),
        ])
    };
    // Version facts (MS Learn collision_box docs + 26.60.28
    // changelog): arrays and Y<=24 needed 1.21.130 + Upcoming Creator
    // Features; released without the experiment/format from 1.26.0
    // (origin/size accepted); from 1.26.60 single box objects are
    // rejected (always an array); from 1.26.70 {min, max} is the
    // documented representation. Selection keeps {origin, size}.
    let model_fv = parse_semver(&m.format_version);
    let use_min_max_collision = model_fv
        .map(|fv| cmp_semver(fv, [1, 26, 70]) >= 0)
        .unwrap_or(false);
    let use_array_collision = model_fv
        .map(|fv| cmp_semver(fv, [1, 26, 60]) >= 0)
        .unwrap_or(false);
    // origin/size (centre-based, X mirrored) -> min/max (corner-based
    // 0..16, X unmirrored) per the 26.60.28 manual conversion.
    let minmax_value = |b: &EditorBox| {
        let adj = [b.origin[0] + 8.0, b.origin[1], b.origin[2] + 8.0];
        let corner2 = [
            adj[0] + b.size[0],
            adj[1] + b.size[1],
            adj[2] + b.size[2],
        ];
        let t_min = [
            adj[0].min(corner2[0]),
            adj[1].min(corner2[1]),
            adj[2].min(corner2[2]),
        ];
        let t_max = [
            adj[0].max(corner2[0]),
            adj[1].max(corner2[1]),
            adj[2].max(corner2[2]),
        ];
        json::obj(vec![
            (
                "min",
                json::num_vec([clean(16.0 - t_max[0]), clean(t_min[1]), clean(t_min[2])]),
            ),
            (
                "max",
                json::num_vec([clean(16.0 - t_min[0]), clean(t_max[1]), clean(t_max[2])]),
            ),
        ])
    };
    let emit_box = |b: &EditorBox| {
        if use_min_max_collision {
            minmax_value(b)
        } else {
            box_value(b)
        }
    };
    let collision_value = if collision_boxes.len() == 1 && !use_array_collision {
        emit_box(&collision_boxes[0])
    } else {
        Value::Arr(collision_boxes.iter().map(emit_box).collect())
    };
    let selection_value = box_value(&selection_box);
    let needs_modern_collision = collision_boxes.len() > 1
        || collision_boxes.iter().any(|b| b.origin[1] + b.size[1] > 16.0);
    let block_format_version_owned: String;
    let block_format_version: &str = if use_min_max_collision {
        block_format_version_owned = m.format_version.clone();
        &block_format_version_owned
    } else if needs_modern_collision {
        if model_fv.map(|fv| cmp_semver(fv, [1, 26, 0]) >= 0).unwrap_or(false) {
            block_format_version_owned = m.format_version.clone();
            &block_format_version_owned
        } else {
            "1.26.0"
        }
    } else {
        "1.21.50"
    };
    let mut component_pairs: Vec<(String, Value)> = vec![
        (
            "minecraft:geometry".to_string(),
            json::obj(vec![("identifier", Value::Str(m.identifier.clone()))]),
        ),
        ("minecraft:material_instances".to_string(), material_instances_value(m, &tex)),
        (
            "minecraft:collision_box".to_string(),
            collision_value.clone(),
        ),
        (
            "minecraft:selection_box".to_string(),
            selection_value.clone(),
        ),
    ];
    {
        let p = &m.block_props;
        if let Some(t) = p.destroy_time {
            component_pairs.push((
                "minecraft:destructible_by_mining".to_string(),
                json::obj(vec![("seconds_to_destroy", Value::Num(t))]),
            ));
        }
        if let Some(r) = p.explosion_resistance {
            component_pairs.push((
                "minecraft:destructible_by_explosion".to_string(),
                json::obj(vec![("explosion_resistance", Value::Num(r))]),
            ));
        }
        if let Some(f) = p.friction {
            component_pairs.push(("minecraft:friction".to_string(), Value::Num(f)));
        }
        if !p.map_color.is_empty() {
            component_pairs.push(("minecraft:map_color".to_string(), Value::Str(p.map_color.clone())));
        }
        if let Some(v) = p.light_emission {
            component_pairs.push(("minecraft:light_emission".to_string(), Value::Num(v)));
        }
        if let Some(v) = p.light_dampening {
            component_pairs.push(("minecraft:light_dampening".to_string(), Value::Num(v)));
        }
        if p.flammable {
            component_pairs.push((
                "minecraft:flammable".to_string(),
                json::obj(vec![
                    ("catch_chance_modifier", Value::Num(p.flammable_catch)),
                    ("destroy_chance_modifier", Value::Num(p.flammable_destroy)),
                ]),
            ));
        }
    }
    let mut block_pairs: Vec<(&str, Value)> = vec![
        ("description", json::obj(description_fields)),
        ("components", Value::Obj(component_pairs)),
    ];
    if m.block_props.placement_rotation {
        // MS "Using Block Traits": cardinal placement rotation permutations
        // (north 0, south 180, west 90, east 270).
        let permutations: Vec<Value> = [("north", 0), ("south", 180), ("west", 90), ("east", 270)]
            .iter()
            .map(|(dir, ry)| {
                json::obj(vec![
                    (
                        "condition",
                        Value::Str(format!("query.block_state('minecraft:cardinal_direction') == '{}'", dir)),
                    ),
                    (
                        "components",
                        json::obj(vec![(
                            "minecraft:transformation",
                            json::obj(vec![(
                                "rotation",
                                Value::Arr(vec![Value::Num(0.0), Value::Num(*ry as f64), Value::Num(0.0)]),
                            )]),
                        )]),
                    ),
                ])
            })
            .collect();
        block_pairs.push(("permutations", Value::Arr(permutations)));
    }
    let block_def = json::obj(vec![
        ("format_version", Value::Str(block_format_version.to_string())),
        ("minecraft:block", json::obj(block_pairs)),
    ]);
    let lang = format!(
        "tile.{}.name={}",
        identifier,
        match display_name {
            Some(d) => d,
            None if !m.block_props.display_name.is_empty() => &m.block_props.display_name,
            None => &short,
        }
    );
    let voxel_shape = json::obj(vec![
        ("minecraft:collision_box", collision_value),
        ("minecraft:selection_box", selection_value),
    ]);
    Ok((blocks_entry, block_def, lang, voxel_shape))
}


/// Deterministic UUIDv4-shaped string from a seed (stable across exports).
/// FNV-1a 64 over the seed, expanded with xorshift64* (mirrors core.js).
pub fn deterministic_uuid(seed: &str) -> String {
    let mut h: u64 = 14695981039346656037;
    for b in seed.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(1099511628211);
    }
    let mut state = h;
    let mut next = move || {
        state ^= state >> 12;
        state ^= state << 25;
        state ^= state >> 27;
        state.wrapping_mul(2685821657736338717)
    };
    let a = next();
    let b = next();
    let mut bytes = [0u8; 16];
    for i in 0..8 {
        bytes[i] = (a >> (56 - 8 * i)) as u8;
        bytes[8 + i] = (b >> (56 - 8 * i)) as u8;
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|x| format!("{:02x}", x)).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]
    )
}

fn version_value(v: [u32; 3]) -> Value {
    Value::Arr(vec![Value::Num(v[0] as f64), Value::Num(v[1] as f64), Value::Num(v[2] as f64)])
}

fn pack_manifest(
    name: &str,
    description: &str,
    header_uuid: &str,
    module_uuid: &str,
    module_type: &str,
    version: [u32; 3],
    min_engine_version: [u32; 3],
    dependency: Option<(&str, [u32; 3])>,
) -> Value {
    let mut pairs: Vec<(String, Value)> = vec![
        ("format_version".to_string(), Value::Num(2.0)),
        (
            "header".to_string(),
            json::obj(vec![
                ("name", Value::Str(name.to_string())),
                ("description", Value::Str(description.to_string())),
                ("uuid", Value::Str(header_uuid.to_string())),
                ("version", version_value(version)),
                ("min_engine_version", version_value(min_engine_version)),
            ]),
        ),
        (
            "modules".to_string(),
            Value::Arr(vec![json::obj(vec![
                ("type", Value::Str(module_type.to_string())),
                ("uuid", Value::Str(module_uuid.to_string())),
                ("version", version_value(version)),
            ])]),
        ),
    ];
    if let Some((uuid, ver)) = dependency {
        pairs.push((
            "dependencies".to_string(),
            Value::Arr(vec![json::obj(vec![
                ("uuid", Value::Str(uuid.to_string())),
                ("version", version_value(ver)),
            ])]),
        ));
    }
    Value::Obj(pairs)
}

/// 16x16 grey checker placeholder PNG when no texture is supplied.
pub fn placeholder_png() -> Vec<u8> {
    let mut data = vec![0u8; 16 * 16 * 4];
    for y in 0..16u32 {
        for x in 0..16u32 {
            let v = if (x / 4 + y / 4) % 2 == 0 { 200u8 } else { 120u8 };
            let i = ((y * 16 + x) * 4) as usize;
            data[i] = v;
            data[i + 1] = v;
            data[i + 2] = v;
            data[i + 3] = 255;
        }
    }
    crate::png::encode(&crate::png::Image { width: 16, height: 16, data })
}

/// The two inner packs of a block add-on: file lists for the behavior pack
/// and resource pack (each a stored ZIP with manifest.json at the root).
pub struct AddonPacks {
    pub bp_name: String,
    pub rp_name: String,
    pub bp: Vec<(String, Vec<u8>)>,
    pub rp: Vec<(String, Vec<u8>)>,
}

pub fn build_addon_packs(
    m: &Model,
    texture: Option<&str>,
    sound: Option<&str>,
    display_name: Option<&str>,
    namespace: Option<&str>,
    texture_png: Option<&[u8]>,
    version: [u32; 3],
) -> Result<AddonPacks, String> {
    // A supplied texture must really be a PNG: previously any file's bytes
    // (e.g. a JSON mistakenly passed to --texture-png) were packed verbatim
    // and the command exited 0.
    if let Some(bytes) = texture_png {
        crate::png::decode(bytes).map_err(|e| format!("invalid texture PNG: {}", e))?;
    }
    let (blocks_entry, block_def, lang, _voxel) = export_snippets(m, texture, sound, display_name, namespace)?;
    let short = short_name(&m.identifier);
    let ns = resolve_namespace(m, namespace)?;
    let identifier = format!("{}:{}", ns, short);
    let texture_name = texture.unwrap_or(&short).to_string();
    let display = match display_name {
        Some(d) if !d.is_empty() => d.to_string(),
        _ if !m.block_props.display_name.is_empty() => m.block_props.display_name.clone(),
        _ => short.clone(),
    };
    let uuid = |kind: &str| deterministic_uuid(&format!("{}:{}", identifier, kind));
    let bp_header = uuid("bp:header");
    let bp_module = uuid("bp:module");
    let rp_header = uuid("rp:header");
    let rp_module = uuid("rp:module");
    let json_bytes = |v: &Value| (json::stringify(v, true) + "\n").into_bytes();
    let min_engine_version: [u32; 3] = parse_semver(block_def.get("format_version").and_then(|v| v.as_str()).unwrap_or(""))
        .filter(|fv| cmp_semver(*fv, [1, 26, 0]) >= 0)
        .map(|fv| [fv[0] as u32, fv[1] as u32, fv[2] as u32])
        .unwrap_or([1, 21, 50]);

    let bp_manifest = pack_manifest(
        &format!("{} (Behavior Pack)", display),
        &format!("{} block behavior pack (generated by BlockBenchBlock)", display),
        &bp_header,
        &bp_module,
        "data",
        version,
        min_engine_version,
        Some((&rp_header, version)),
    );
    let rp_manifest = pack_manifest(
        &format!("{} (Resource Pack)", display),
        &format!("{} block resource pack (generated by BlockBenchBlock)", display),
        &rp_header,
        &rp_module,
        "resources",
        version,
        min_engine_version,
        None,
    );

    let mut bp = vec![
        ("manifest.json".to_string(), json_bytes(&bp_manifest)),
        (format!("blocks/{}.json", short), json_bytes(&block_def)),
    ];
    if let Some(recipe) = recipe_snippet(m, namespace)? {
        bp.push((format!("recipes/{}.json", short), json_bytes(&recipe)));
    }

    let mut blocks_pairs: Vec<(String, Value)> = vec![("format_version".to_string(), Value::Str("1.19.30".to_string()))];
    if let Value::Obj(inner) = blocks_entry {
        blocks_pairs.extend(inner);
    }
    let blocks_json = Value::Obj(blocks_pairs);
    let mut texture_data_pairs: Vec<(String, Value)> = vec![(
        texture_name.clone(),
        json::obj(vec![("textures", Value::Str(format!("textures/blocks/{}", texture_name)))]),
    )];
    {
        let mi = block_def
            .get("minecraft:block")
            .and_then(|b| b.get("components"))
            .and_then(|c| c.get("minecraft:material_instances"));
        if let Some(Value::Obj(entries)) = mi {
            for (_, entry_v) in entries {
                if let Some(key) = entry_v.get("texture").and_then(|v| v.as_str()) {
                    if !texture_data_pairs.iter().any(|(k, _)| k == key) {
                        texture_data_pairs.push((
                            key.to_string(),
                            json::obj(vec![("textures", Value::Str(format!("textures/blocks/{}", texture_name)))]),
                        ));
                    }
                }
            }
        }
    }
    let terrain_texture = json::obj(vec![
        ("resource_pack_name", Value::Str("BlockBenchBlock".to_string())),
        ("texture_name", Value::Str("atlas.terrain".to_string())),
        ("padding", Value::Num(8.0)),
        ("num_mip_levels", Value::Num(4.0)),
        ("texture_data", Value::Obj(texture_data_pairs)),
    ]);
    let rp = vec![
        ("manifest.json".to_string(), json_bytes(&rp_manifest)),
        ("blocks.json".to_string(), json_bytes(&blocks_json)),
        (format!("models/blocks/{}.geo.json", short), json_bytes(&export_geometry(m, None))),
        (
            format!("textures/blocks/{}.png", texture_name),
            texture_png.map(|b| b.to_vec()).unwrap_or_else(placeholder_png),
        ),
        ("textures/terrain_texture.json".to_string(), json_bytes(&terrain_texture)),
        ("texts/en_US.lang".to_string(), (lang + "\n").into_bytes()),
    ];

    Ok(AddonPacks {
        bp_name: format!("{}_bp.mcpack", short),
        rp_name: format!("{}_rp.mcpack", short),
        bp,
        rp,
    })
}

/// Crafting pattern rows per shape preset ('A' = the recipe ingredient).
pub fn recipe_pattern(shape: &str) -> Vec<&'static str> {
    match shape {
        "slab" => vec!["   ", "   ", "AAA"],
        "pillar" => vec![" A ", " A ", " A "],
        "ring" => vec!["AAA", "A A", "AAA"],
        _ => vec!["AAA", "AAA", "AAA"],
    }
}

/// Build a BBB project file value (editor model + texture data URL +
/// pack version). Mirrors JS makeProject.
pub fn make_project(m: &Model, texture_data_url: Option<&str>, pack_version: f64) -> Value {
    json::obj(vec![
        ("app", Value::Str("bbb-project".to_string())),
        ("version", Value::Num(1.0)),
        ("model", to_editor_value(m)),
        ("pack_version", Value::Num(pack_version)),
        (
            "texture",
            texture_data_url.map(|s| Value::Str(s.to_string())).unwrap_or(Value::Null),
        ),
    ])
}

/// Parse a BBB project file into (model, texture data URL, pack version).
/// Mirrors JS importProject.
pub fn import_project(v: &Value) -> Result<(Model, Option<String>, f64), String> {
    if v.get("app").and_then(|x| x.as_str()) != Some("bbb-project") {
        return Err("not a BlockBenchBlock project file".to_string());
    }
    let model_v = v.get("model").ok_or("project file has no \"model\"")?;
    let model = from_editor_value(model_v);
    let texture = v.get("texture").and_then(|x| x.as_str()).map(|s| s.to_string());
    let pack_version = v.get("pack_version").and_then(|x| x.as_num()).unwrap_or(1.0);
    Ok((model, texture, pack_version))
}

/// Shaped crafting recipe for this block (BP recipes/<name>.json), when
/// block_props.recipe is enabled. Mirrors JS buildRecipe.
pub fn recipe_snippet(m: &Model, namespace: Option<&str>) -> Result<Option<Value>, String> {
    let ns = resolve_namespace(m, namespace)?;
    if !m.block_props.recipe_enabled {
        return Ok(None);
    }
    let identifier = format!("{}:{}", ns, short_name(&m.identifier));
    let count = (m.block_props.recipe_count as i64).clamp(1, 64);
    // Recipe-book unlock (mirrors JS buildRecipe): ingredient | always | none.
    let mut shaped: Vec<(&str, Value)> = vec![
        ("description", json::obj(vec![("identifier", Value::Str(identifier.clone()))])),
        ("tags", Value::Arr(vec![Value::Str("crafting_table".to_string())])),
        (
            "pattern",
            Value::Arr(recipe_pattern(&m.block_props.recipe_shape).iter().map(|r| Value::Str(r.to_string())).collect()),
        ),
        (
            "key",
            json::obj(vec![(
                "A",
                json::obj(vec![("item", Value::Str(m.block_props.recipe_ingredient.clone()))]),
            )]),
        ),
        (
            "result",
            json::obj(vec![
                ("item", Value::Str(identifier)),
                ("count", Value::Num(count as f64)),
            ]),
        ),
    ];
    match m.block_props.recipe_unlock.as_str() {
        "always" => shaped.push((
            "unlock",
            Value::Arr(vec![json::obj(vec![("context", Value::Str("AlwaysUnlocked".to_string()))])]),
        )),
        "none" => {}
        _ => shaped.push((
            "unlock",
            Value::Arr(vec![json::obj(vec![(
                "item",
                Value::Str(m.block_props.recipe_ingredient.clone()),
            )])]),
        )),
    }
    Ok(Some(json::obj(vec![
        ("format_version", Value::Str("1.20.10".to_string())),
        ("minecraft:recipe_shaped", json::obj(shaped)),
    ])))
}

/// Assemble the full .mcaddon (ZIP of the two .mcpack files).
#[allow(clippy::too_many_arguments)]
pub fn build_addon(
    m: &Model,
    texture: Option<&str>,
    sound: Option<&str>,
    display_name: Option<&str>,
    namespace: Option<&str>,
    texture_png: Option<&[u8]>,
    version: [u32; 3],
) -> Result<Vec<u8>, String> {
    let packs = build_addon_packs(m, texture, sound, display_name, namespace, texture_png, version)?;
    Ok(crate::zip::store(&[
        (packs.bp_name.clone(), crate::zip::store(&packs.bp)),
        (packs.rp_name.clone(), crate::zip::store(&packs.rp)),
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_bounds() {
        let (min, max) = compute_bounds(&preset("full").unwrap()).unwrap();
        assert_eq!(min, [-8.0, 0.0, -8.0]);
        assert_eq!(max, [8.0, 16.0, 8.0]);
    }

    #[test]
    fn box_uv_layout() {
        let (uv, sz) = box_uv_rect([16.0, 8.0, 16.0], [0.0, 0.0], FACE_UP);
        assert_eq!(uv, [16.0, 0.0]);
        assert_eq!(sz, [16.0, 16.0]);
        let (uv, sz) = box_uv_rect([16.0, 8.0, 16.0], [0.0, 0.0], FACE_NORTH);
        assert_eq!(uv, [16.0, 16.0]);
        assert_eq!(sz, [16.0, 8.0]);
    }

    #[test]
    fn crate_roundtrip() {
        let m = preset("crate").unwrap();
        let geo = export_geometry(&m, None);
        let back = import_geometry(&geo).unwrap();
        assert_eq!(back.identifier, m.identifier);
        assert_eq!(back.texture_width, 64.0);
        assert_eq!(back.bones[0].cubes.len(), m.bones[0].cubes.len());
        let lid = back.bones[0].cubes.iter().find(|c| c.origin[1] == 15.0).unwrap();
        assert!(lid.per_face);
        assert_eq!(lid.faces[FACE_UP].as_ref().unwrap().uv, [48.0, 48.0]);
        assert_eq!(lid.faces[FACE_UP].as_ref().unwrap().uv_size, Some([-16.0, -16.0]));
    }

    #[test]
    fn all_presets_export_to_valid_wrapper() {
        for name in preset_names() {
            let geo = export_geometry(&preset(name).unwrap(), None);
            assert_eq!(geo.get("format_version").unwrap().as_str(), Some("1.12.0"));
        }
    }

    #[test]
    fn visible_bounds_expand_like_blockbench() {
        let mut m = preset("full").unwrap();
        m.visible_bounds_width = 1.0;
        m.visible_bounds_height = 1.0;
        m.visible_bounds_offset = [0.0, 0.0, 0.0];
        let (w, h, off) = auto_visible_bounds(&m);
        assert_eq!((w, h, off), (2.0, 2.5, 0.75));
    }

    #[test]
    fn bone_inflate_and_mirror_inheritance() {
        let file = json::parse(
            r#"{"format_version":"1.12.0","minecraft:geometry":[{"description":{"identifier":"geometry.legacy","texture_width":16,"texture_height":16},"bones":[{"name":"bb_main","pivot":[0,0,0],"mirror":true,"inflate":0.5,"cubes":[{"origin":[-8,0,-8],"size":[16,16,16],"uv":[0,0]}]}]}]}"#,
        )
        .unwrap();
        let m = import_geometry(&file).unwrap();
        assert!(m.bones[0].mirror);
        assert_eq!(m.bones[0].cubes[0].inflate, 0.5);
        assert!(m.bones[0].cubes[0].mirror);
        let geo = export_geometry(&m, None);
        let bone = &geo.get("minecraft:geometry").unwrap().as_arr().unwrap()[0].get("bones").unwrap().as_arr().unwrap()[0];
        assert_eq!(bone.get("mirror").unwrap().as_bool(), Some(true));
        let cube = &bone.get("cubes").unwrap().as_arr().unwrap()[0];
        assert!(cube.get("mirror").is_none(), "cube mirror omitted when equal to bone like Blockbench");
    }

    #[test]
    fn uv_rotation_roundtrip() {
        let file = json::parse(
            r#"{"format_version":"1.12.0","minecraft:geometry":[{"description":{"identifier":"geometry.rot","texture_width":16,"texture_height":16},"bones":[{"name":"bb_main","pivot":[0,0,0],"cubes":[{"origin":[-8,0,-8],"size":[16,16,16],"uv":{"north":{"uv":[0,0],"uv_size":[16,16],"uv_rotation":90,"material_instance":"glass"}}}]}]}]}"#,
        )
        .unwrap();
        let m = import_geometry(&file).unwrap();
        let face = m.bones[0].cubes[0].faces[FACE_NORTH].as_ref().unwrap();
        assert_eq!(face.rotation, 90.0);
        assert_eq!(face.material_instance.as_deref(), Some("glass"));
        let geo = export_geometry(&m, None);
        let cube = &geo.get("minecraft:geometry").unwrap().as_arr().unwrap()[0].get("bones").unwrap().as_arr().unwrap()[0].get("cubes").unwrap().as_arr().unwrap()[0];
        let north = cube.get("uv").unwrap().get("north").unwrap();
        assert_eq!(north.get("uv_rotation").unwrap().as_num(), Some(90.0));
        assert_eq!(north.get("material_instance").unwrap().as_str(), Some("glass"));
    }

    #[test]
    fn validator_flags_oversize_model() {
        let mut m = preset("full").unwrap();
        m.bones[0].cubes[0].origin = [-20.0, 0.0, -8.0];
        m.bones[0].cubes[0].size = [40.0, 16.0, 16.0];
        let issues = crate::validate::validate(&m);
        assert!(issues.iter().any(|i| i.code == "BBB021"), "{:?}", issues);
    }

    #[test]
    fn validator_allows_flat_carpet_on_block_floor() {
        // Centre y=0.5 is 7.5 below the block centre (0,8,0) -- irrelevant:
        // the 7-unit allowance constrains the 30-box, not the model's centre.
        let mut m = preset("full").unwrap();
        m.bones[0].cubes[0].origin = [-8.0, 0.0, -8.0];
        m.bones[0].cubes[0].size = [16.0, 1.0, 16.0];
        let issues = crate::validate::validate(&m);
        assert!(!issues.iter().any(|i| i.code == "BBB024"), "{:?}", issues);
        assert!(!issues.iter().any(|i| i.code == "BBB021"), "{:?}", issues);
        assert!(!issues.iter().any(|i| i.code == "BBB025"), "{:?}", issues);
    }

    #[test]
    fn validator_enforces_size_envelope_not_model_centre() {
        let mut m = preset("full").unwrap();
        // span 30 (BBB021 ok) and overlaps the base block, but x max 23 > 22
        m.bones[0].cubes[0].origin = [-7.0, 0.0, -8.0];
        m.bones[0].cubes[0].size = [30.0, 16.0, 16.0];
        let issues = crate::validate::validate(&m);
        assert!(issues.iter().any(|i| i.code == "BBB024"), "{:?}", issues);
        assert!(!issues.iter().any(|i| i.code == "BBB021"), "{:?}", issues);
        assert!(!issues.iter().any(|i| i.code == "BBB025"), "{:?}", issues);
        // exactly at the envelope limits is allowed: x -22..8, y 14..30
        m.bones[0].cubes[0].origin = [-22.0, 14.0, -8.0];
        m.bones[0].cubes[0].size = [30.0, 16.0, 16.0];
        let issues = crate::validate::validate(&m);
        assert!(!issues.iter().any(|i| i.code == "BBB024"), "{:?}", issues);
    }

    #[test]
    fn validator_requires_one_unit_inside_base_block() {
        let mut m = preset("full").unwrap();
        let set_cube = |m: &mut Model, origin: [f64; 3], size: [f64; 3]| {
            m.bones[0].cubes[0].origin = origin;
            m.bones[0].cubes[0].size = size;
        };
        // floating above the block: inside envelope/span limits, no overlap
        set_cube(&mut m, [-8.0, 20.0, -8.0], [16.0, 1.0, 16.0]);
        let issues = crate::validate::validate(&m);
        assert!(issues.iter().any(|i| i.code == "BBB025"), "{:?}", issues);
        assert!(!issues.iter().any(|i| i.code == "BBB024"), "{:?}", issues);
        assert!(!issues.iter().any(|i| i.code == "BBB021"), "{:?}", issues);
        // 0.5 units of y-overlap is not enough; exactly 1 unit is enough
        set_cube(&mut m, [-8.0, 15.5, -8.0], [16.0, 1.0, 16.0]);
        let issues = crate::validate::validate(&m);
        assert!(issues.iter().any(|i| i.code == "BBB025"), "{:?}", issues);
        set_cube(&mut m, [-8.0, 15.0, -8.0], [16.0, 1.0, 16.0]);
        let issues = crate::validate::validate(&m);
        assert!(!issues.iter().any(|i| i.code == "BBB025"), "{:?}", issues);
        // tiny cube at x=20..21 fits a shifted 30-box (no BBB024/BBB021) but
        // none of it lies inside the base block -> BBB025 only
        set_cube(&mut m, [20.0, 0.0, 0.0], [1.0, 1.0, 1.0]);
        let issues = crate::validate::validate(&m);
        assert!(issues.iter().any(|i| i.code == "BBB025"), "{:?}", issues);
        assert!(!issues.iter().any(|i| i.code == "BBB024"), "{:?}", issues);
        assert!(!issues.iter().any(|i| i.code == "BBB021"), "{:?}", issues);
        // two cubes either side of an empty centre: combined AABB overlaps
        // the base block, but no single cube does -> BBB025
        let mut m2 = preset("full").unwrap();
        m2.bones[0].cubes.clear();
        let mut a = Cube::default();
        a.origin = [-14.0, 0.0, -8.0];
        a.size = [5.0, 16.0, 16.0];
        let mut b = Cube::default();
        b.origin = [9.0, 0.0, -8.0];
        b.size = [5.0, 16.0, 16.0];
        m2.bones[0].cubes.push(a);
        m2.bones[0].cubes.push(b);
        let issues = crate::validate::validate(&m2);
        assert!(issues.iter().any(|i| i.code == "BBB025"), "{:?}", issues);
        assert!(!issues.iter().any(|i| i.code == "BBB021"), "{:?}", issues);
        // one anchored cube satisfies the rule
        let mut c = Cube::default();
        c.origin = [-1.0, 0.0, -1.0];
        c.size = [2.0, 2.0, 2.0];
        m2.bones[0].cubes.push(c);
        let issues = crate::validate::validate(&m2);
        assert!(!issues.iter().any(|i| i.code == "BBB025"), "{:?}", issues);
    }

    #[test]
    fn export_snippets_use_namespace_not_minecraft() {
        let m = preset("slab").unwrap();
        let (blocks, blockdef, lang, _voxel) = export_snippets(&m, None, None, None, None).unwrap();
        let desc = blockdef.get("minecraft:block").unwrap().get("description").unwrap();
        assert_eq!(desc.get("identifier").and_then(|v| v.as_str()), Some("bbb:slab_block"));
        assert!(blocks.get("bbb:slab_block").is_some(), "blocks.json key must be namespaced");
        assert!(lang.starts_with("tile.bbb:slab_block.name="), "{}", lang);
        // explicit opt wins over the model's namespace
        let (_, blockdef2, _, _) = export_snippets(&m, None, None, None, Some("demo")).unwrap();
        let desc2 = blockdef2.get("minecraft:block").unwrap().get("description").unwrap();
        assert_eq!(desc2.get("identifier").and_then(|v| v.as_str()), Some("demo:slab_block"));
        // minecraft: is reserved and rejected everywhere
        assert!(export_snippets(&m, None, None, None, Some("minecraft")).is_err());
        let mut bad = preset("slab").unwrap();
        bad.namespace = "minecraft".to_string();
        let issues = crate::validate::validate(&bad);
        assert!(issues.iter().any(|i| i.code == "BBB026" && i.level == "error"), "{:?}", issues);
    }

    #[test]
    fn export_snippets_menu_category() {
        let m = preset("slab").unwrap();
        let (_, blockdef, _, _) = export_snippets(&m, None, None, None, None).unwrap();
        let desc = blockdef.get("minecraft:block").unwrap().get("description").unwrap();
        let menu = desc.get("menu_category").unwrap();
        assert_eq!(menu.get("category").and_then(|v| v.as_str()), Some("construction"));
        let mut m2 = preset("slab").unwrap();
        m2.block_props.category = "equipment".to_string();
        m2.block_props.group = "bbb:item_group.custom".to_string();
        m2.block_props.hidden_in_commands = true;
        let (_, blockdef2, _, _) = export_snippets(&m2, None, None, None, None).unwrap();
        let desc2 = blockdef2.get("minecraft:block").unwrap().get("description").unwrap();
        let menu2 = desc2.get("menu_category").unwrap();
        assert_eq!(menu2.get("category").and_then(|v| v.as_str()), Some("equipment"));
        assert_eq!(menu2.get("group").and_then(|v| v.as_str()), Some("bbb:item_group.custom"));
        assert_eq!(menu2.get("is_hidden_in_commands").and_then(|v| v.as_bool()), Some(true));
        let mut m3 = preset("slab").unwrap();
        m3.block_props.category = "none".to_string();
        let (_, blockdef3, _, _) = export_snippets(&m3, None, None, None, None).unwrap();
        let desc3 = blockdef3.get("minecraft:block").unwrap().get("description").unwrap();
        assert!(desc3.get("menu_category").is_none());
        let mut bad = preset("slab").unwrap();
        bad.block_props.category = "bogus".to_string();
        let issues = crate::validate::validate(&bad);
        assert!(issues.iter().any(|i| i.code == "BBB027" && i.level == "error"), "{:?}", issues);
    }

    fn entry<'a>(pack: &'a [(String, Vec<u8>)], name: &str) -> &'a [u8] {
        pack.iter().find(|(n, _)| n == name).map(|(_, b)| b.as_slice()).expect("entry present")
    }

    #[test]
    fn deterministic_uuid_matches_js() {
        assert_eq!(deterministic_uuid("bbb:slab_block:bp:header"), "cf7fb7f7-f66c-4727-9284-92df372205cb");
        assert_ne!(deterministic_uuid("bbb:slab_block:rp:header"), deterministic_uuid("bbb:slab_block:bp:header"));
    }

    #[test]
    fn pack_rejects_non_png_texture() {
        let m = preset("slab").unwrap();
        // A JSON file mistakenly passed as --texture-png must fail, not pack.
        let bogus = br#"{"format_version":"1.12.0"}"#;
        let err = match build_addon_packs(&m, None, None, None, None, Some(bogus), [0, 0, 1]) {
            Ok(_) => panic!("non-PNG texture must be rejected"),
            Err(e) => e,
        };
        assert!(err.contains("invalid texture PNG"), "{}", err);
        assert!(build_addon(&m, None, None, None, None, Some(bogus), [0, 0, 1]).is_err());
        // A real PNG (the generated placeholder) packs fine.
        let good = placeholder_png();
        assert!(build_addon_packs(&m, None, None, None, None, Some(&good), [0, 0, 1]).is_ok());
        assert!(build_addon(&m, None, None, None, None, Some(&good), [0, 0, 1]).is_ok());
    }

    #[test]
    fn build_addon_packs_complete_bp_rp() {
        let m = preset("slab").unwrap();
        let packs = build_addon_packs(&m, None, None, None, None, None, [0, 0, 1]).unwrap();
        let bp_names: Vec<&str> = packs.bp.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(bp_names, ["manifest.json", "blocks/slab_block.json"]);
        let rp_names: Vec<&str> = packs.rp.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(
            rp_names,
            [
                "manifest.json",
                "blocks.json",
                "models/blocks/slab_block.geo.json",
                "textures/blocks/slab_block.png",
                "textures/terrain_texture.json",
                "texts/en_US.lang"
            ]
        );
        let bp_man = json::parse(std::str::from_utf8(entry(&packs.bp, "manifest.json")).unwrap()).unwrap();
        let rp_man = json::parse(std::str::from_utf8(entry(&packs.rp, "manifest.json")).unwrap()).unwrap();
        assert_eq!(bp_man.get("modules").unwrap().as_arr().unwrap()[0].get("type").and_then(|v| v.as_str()), Some("data"));
        assert_eq!(rp_man.get("modules").unwrap().as_arr().unwrap()[0].get("type").and_then(|v| v.as_str()), Some("resources"));
        let rp_header = rp_man.get("header").unwrap().get("uuid").and_then(|v| v.as_str()).unwrap().to_string();
        let dep = bp_man.get("dependencies").unwrap().as_arr().unwrap()[0].get("uuid").and_then(|v| v.as_str()).unwrap();
        assert_eq!(dep, rp_header);
        let terrain = json::parse(std::str::from_utf8(entry(&packs.rp, "textures/terrain_texture.json")).unwrap()).unwrap();
        assert_eq!(
            terrain.get("texture_data").unwrap().get("slab_block").unwrap().get("textures").and_then(|v| v.as_str()),
            Some("textures/blocks/slab_block")
        );
        let blocks = json::parse(std::str::from_utf8(entry(&packs.rp, "blocks.json")).unwrap()).unwrap();
        assert_eq!(blocks.get("bbb:slab_block").unwrap().get("sound").and_then(|v| v.as_str()), Some("stone"));
        let png = entry(&packs.rp, "textures/blocks/slab_block.png");
        assert_eq!(&png[0..8], b"\x89PNG\r\n\x1a\n");
        let addon = build_addon(&m, None, None, None, None, None, [0, 0, 1]).unwrap();
        assert!(addon.windows(20).any(|w| w == b"slab_block_bp.mcpack"));
        assert!(addon.windows(20).any(|w| w == b"slab_block_rp.mcpack"));
        assert!(build_addon(&m, None, None, None, Some("minecraft"), None, [0, 0, 1]).is_err());
    }

    #[test]
    fn named_material_instances_and_render_method() {
        let mut m = preset("full").unwrap();
        // full preset cube is per-face; tag two faces with instances
        m.bones[0].cubes[0].faces[0].as_mut().unwrap().material_instance = Some("glass_side".to_string());
        m.bones[0].cubes[0].faces[4].as_mut().unwrap().material_instance = Some("top_mat".to_string());
        m.block_props.render_method = "alpha_test".to_string();
        m.block_props.face_dimming = true;
        assert_eq!(collect_material_instances(&m), ["glass_side", "top_mat"]);
        let (_, blockdef, _, _) = export_snippets(&m, None, None, None, None).unwrap();
        let mi = blockdef.get("minecraft:block").unwrap().get("components").unwrap().get("minecraft:material_instances").unwrap();
        assert!(mi.get("*").is_some());
        let glass = mi.get("glass_side").unwrap();
        assert_eq!(glass.get("texture").and_then(|v| v.as_str()), Some("glass_side"));
        assert_eq!(glass.get("render_method").and_then(|v| v.as_str()), Some("alpha_test"));
        assert_eq!(glass.get("ambient_occlusion").and_then(|v| v.as_num()), Some(1.0));
        assert_eq!(glass.get("face_dimming").and_then(|v| v.as_bool()), Some(true));
        let mut bad = preset("full").unwrap();
        bad.bones[0].cubes[0].faces[0].as_mut().unwrap().material_instance = Some("Bad Name".to_string());
        let issues = crate::validate::validate(&bad);
        assert!(issues.iter().any(|i| i.code == "BBB028"), "{:?}", issues);
        let mut bad2 = preset("full").unwrap();
        bad2.block_props.render_method = "sparkly".to_string();
        let issues = crate::validate::validate(&bad2);
        assert!(issues.iter().any(|i| i.code == "BBB029"), "{:?}", issues);
    }

    #[test]
    fn block_behaviour_components() {
        let mut m = preset("slab").unwrap();
        m.block_props.destroy_time = Some(2.5);
        m.block_props.explosion_resistance = Some(6.0);
        m.block_props.friction = Some(0.4);
        m.block_props.map_color = "#00ff00".to_string();
        m.block_props.flammable = true;
        m.block_props.flammable_catch = 30.0;
        m.block_props.flammable_destroy = 10.0;
        m.block_props.sound = "wood".to_string();
        m.block_props.display_name = "My Slab".to_string();
        let (blocks, blockdef, lang, _) = export_snippets(&m, None, None, None, None).unwrap();
        let c = blockdef.get("minecraft:block").unwrap().get("components").unwrap();
        assert_eq!(c.get("minecraft:destructible_by_mining").unwrap().get("seconds_to_destroy").and_then(|v| v.as_num()), Some(2.5));
        assert_eq!(c.get("minecraft:destructible_by_explosion").unwrap().get("explosion_resistance").and_then(|v| v.as_num()), Some(6.0));
        assert_eq!(c.get("minecraft:friction").and_then(|v| v.as_num()), Some(0.4));
        assert_eq!(c.get("minecraft:map_color").and_then(|v| v.as_str()), Some("#00ff00"));
        let fl = c.get("minecraft:flammable").unwrap();
        assert_eq!(fl.get("catch_chance_modifier").and_then(|v| v.as_num()), Some(30.0));
        assert_eq!(blocks.get("bbb:slab_block").unwrap().get("sound").and_then(|v| v.as_str()), Some("wood"));
        assert!(lang.ends_with("=My Slab"), "{}", lang);
        let mut bad = preset("slab").unwrap();
        bad.block_props.destroy_time = Some(-1.0);
        bad.block_props.map_color = "#12".to_string();
        let issues = crate::validate::validate(&bad);
        assert!(issues.iter().any(|i| i.code == "BBB030"), "{:?}", issues);
        assert!(issues.iter().any(|i| i.code == "BBB032"), "{:?}", issues);
    }

    #[test]
    fn light_components_and_range_check() {
        let mut m = preset("full").unwrap();
        m.block_props.light_emission = Some(10.0);
        m.block_props.light_dampening = Some(15.0);
        let (_, blockdef, _, _) = export_snippets(&m, None, None, None, None).unwrap();
        let c = blockdef.get("minecraft:block").unwrap().get("components").unwrap();
        assert_eq!(c.get("minecraft:light_emission").and_then(|v| v.as_num()), Some(10.0));
        assert_eq!(c.get("minecraft:light_dampening").and_then(|v| v.as_num()), Some(15.0));
        for bad_v in [16.0, -1.0, 2.5] {
            let mut bad = preset("full").unwrap();
            bad.block_props.light_emission = Some(bad_v);
            let issues = crate::validate::validate(&bad);
            assert!(issues.iter().any(|i| i.code == "BBB031"), "{}: {:?}", bad_v, issues);
        }
    }

    #[test]
    fn shaped_recipe_snippet_and_pack() {
        let mut m = preset("slab").unwrap();
        assert!(recipe_snippet(&m, None).unwrap().is_none());
        m.block_props.recipe_enabled = true;
        m.block_props.recipe_ingredient = "minecraft:oak_planks".to_string();
        m.block_props.recipe_count = 2.0;
        m.block_props.recipe_shape = "pillar".to_string();
        let recipe = recipe_snippet(&m, None).unwrap().unwrap();
        let shaped = recipe.get("minecraft:recipe_shaped").unwrap();
        assert_eq!(shaped.get("description").unwrap().get("identifier").and_then(|v| v.as_str()), Some("bbb:slab_block"));
        let pattern: Vec<String> = shaped.get("pattern").unwrap().as_arr().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
        assert_eq!(pattern, [" A ", " A ", " A "]);
        assert_eq!(
            shaped.get("key").unwrap().get("A").unwrap().get("item").and_then(|v| v.as_str()),
            Some("minecraft:oak_planks")
        );
        let unlock = shaped.get("unlock").unwrap().as_arr().unwrap();
        assert_eq!(unlock[0].get("item").and_then(|v| v.as_str()), Some("minecraft:oak_planks"));
        let packs = build_addon_packs(&m, None, None, None, None, None, [0, 0, 1]).unwrap();
        assert!(packs.bp.iter().any(|(n, _)| n == "recipes/slab_block.json"));
        let mut always = preset("slab").unwrap();
        always.block_props.recipe_enabled = true;
        always.block_props.recipe_unlock = "always".to_string();
        let always_recipe = recipe_snippet(&always, None).unwrap().unwrap();
        let always_unlock = always_recipe.get("minecraft:recipe_shaped").unwrap().get("unlock").unwrap().as_arr().unwrap();
        assert_eq!(always_unlock[0].get("context").and_then(|v| v.as_str()), Some("AlwaysUnlocked"));
        let mut never = preset("slab").unwrap();
        never.block_props.recipe_enabled = true;
        never.block_props.recipe_unlock = "none".to_string();
        let never_recipe = recipe_snippet(&never, None).unwrap().unwrap();
        assert!(never_recipe.get("minecraft:recipe_shaped").unwrap().get("unlock").is_none());
        let mut bad = preset("slab").unwrap();
        bad.block_props.recipe_enabled = true;
        bad.block_props.recipe_ingredient = "stone".to_string();
        bad.block_props.recipe_count = 0.0;
        bad.block_props.recipe_shape = "blob".to_string();
        bad.block_props.recipe_unlock = "sometimes".to_string();
        let issues = crate::validate::validate(&bad);
        assert_eq!(issues.iter().filter(|i| i.code == "BBB033").count(), 4, "{:?}", issues);
    }

    #[test]
    fn cross_preset_alpha_test_and_no_bbb014() {
        let m = preset("cross").unwrap();
        let (_, blockdef, _, _) = export_snippets(&m, None, None, None, None).unwrap();
        let comps = blockdef.get("minecraft:block").unwrap().get("components").unwrap();
        let star = comps.get("minecraft:material_instances").unwrap().get("*").unwrap();
        assert_eq!(star.get("render_method").and_then(|v| v.as_str()), Some("alpha_test"));
        let issues = crate::validate::validate(&m);
        assert!(!issues.iter().any(|i| i.code == "BBB014"), "{:?}", issues);
        assert!(!issues.iter().any(|i| i.level == "warning"), "{:?}", issues);
    }

    #[test]
    fn placement_rotation_trait_and_permutations() {
        let mut m = preset("slab").unwrap();
        let (_, blockdef, _, _) = export_snippets(&m, None, None, None, None).unwrap();
        let b0 = blockdef.get("minecraft:block").unwrap();
        assert!(b0.get("description").unwrap().get("traits").is_none());
        assert!(b0.get("permutations").is_none());
        m.block_props.placement_rotation = true;
        let (_, blockdef2, _, _) = export_snippets(&m, None, None, None, None).unwrap();
        let b = blockdef2.get("minecraft:block").unwrap();
        let traits = b.get("description").unwrap().get("traits").unwrap();
        let enabled = traits.get("minecraft:placement_direction").unwrap().get("enabled_states").unwrap().as_arr().unwrap();
        assert_eq!(enabled.len(), 1);
        assert_eq!(enabled[0].as_str(), Some("minecraft:cardinal_direction"));
        let perms = b.get("permutations").unwrap().as_arr().unwrap();
        assert_eq!(perms.len(), 4);
        let mut rotations = Vec::new();
        for p in perms {
            let cond = p.get("condition").and_then(|v| v.as_str()).unwrap().to_string();
            let rot = p.get("components").unwrap().get("minecraft:transformation").unwrap().get("rotation").unwrap().as_arr().unwrap();
            rotations.push((cond, rot[1].as_num().unwrap()));
        }
        assert!(rotations.iter().any(|(c, y)| c.contains("'north'") && *y == 0.0), "{:?}", rotations);
        assert!(rotations.iter().any(|(c, y)| c.contains("'south'") && *y == 180.0), "{:?}", rotations);
        assert!(rotations.iter().any(|(c, y)| c.contains("'west'") && *y == 90.0), "{:?}", rotations);
        assert!(rotations.iter().any(|(c, y)| c.contains("'east'") && *y == 270.0), "{:?}", rotations);
        // y_rotation_offset: default 0 omitted; 180 = front faces the player.
        let pd = traits.get("minecraft:placement_direction").unwrap();
        assert!(pd.get("y_rotation_offset").is_none());
        m.block_props.placement_rotation_offset = 180.0;
        let (_, blockdef3, _, _) = export_snippets(&m, None, None, None, None).unwrap();
        let pd180 = blockdef3.get("minecraft:block").unwrap().get("description").unwrap().get("traits").unwrap().get("minecraft:placement_direction").unwrap();
        assert_eq!(pd180.get("y_rotation_offset").and_then(|v| v.as_num()), Some(180.0));
        let mut bad = preset("slab").unwrap();
        bad.block_props.placement_rotation_offset = 45.0;
        assert!(crate::validate::validate(&bad).iter().any(|i| i.code == "BBB035"));
    }

    #[test]
    fn project_roundtrip() {
        let mut m = preset("slab").unwrap();
        m.namespace = "demo".to_string();
        m.block_props.destroy_time = Some(3.0);
        m.block_props.category = "nature".to_string();
        m.block_props.collision_boxes = vec![EditorBox {
            origin: [-8.0, 0.0, -8.0],
            size: [16.0, 8.0, 16.0],
        }];
        m.block_props.selection_box = Some(EditorBox {
            origin: [-8.0, 0.0, -8.0],
            size: [16.0, 4.0, 16.0],
        });
        let proj = make_project(&m, Some("data:image/png;base64,AAAA"), 7.0);
        let (m2, tex, pack_version) = import_project(&proj).unwrap();
        assert_eq!(m2.namespace, "demo");
        assert_eq!(m2.block_props.destroy_time, Some(3.0));
        assert_eq!(m2.block_props.category, "nature");
        assert_eq!(m2.block_props.collision_boxes.len(), 1);
        assert_eq!(m2.block_props.collision_boxes[0].size, [16.0, 8.0, 16.0]);
        assert_eq!(m2.block_props.selection_box.as_ref().unwrap().size, [16.0, 4.0, 16.0]);
        assert_eq!(tex.as_deref(), Some("data:image/png;base64,AAAA"));
        assert_eq!(pack_version, 7.0);
        assert!(import_project(&json::obj(vec![])).is_err());
    }

    #[test]
    fn editable_collision_selection_boxes_and_bbb034() {
        // The stairs preset ships one collision box per step (3 boxes).
        let base = preset("stairs").unwrap();
        assert_eq!(base.block_props.collision_boxes.len(), 3);
        let (_, blockdef, _, voxel) = export_snippets(&base, None, None, None, None).unwrap();
        assert_eq!(blockdef.get("format_version").and_then(|v| v.as_str()), Some("1.26.0"));
        let comps0 = blockdef.get("minecraft:block").unwrap().get("components").unwrap();
        let preset_boxes = comps0.get("minecraft:collision_box").unwrap().as_arr().unwrap();
        assert_eq!(preset_boxes.len(), 3);
        assert_eq!(preset_boxes[2].get("size").unwrap().as_arr().unwrap()[1].as_num(), Some(4.0));
        assert_eq!(voxel.get("minecraft:collision_box").unwrap().as_arr().unwrap().len(), 3);
        // A single-box model still exports at the 1.21.50 baseline.
        let (_, blockdef_single, _, _) = export_snippets(&preset("full").unwrap(), None, None, None, None).unwrap();
        assert_eq!(blockdef_single.get("format_version").and_then(|v| v.as_str()), Some("1.21.50"));

        let mut m = preset("stairs").unwrap();
        m.block_props.collision_boxes = vec![
            EditorBox { origin: [-8.0, 0.0, -8.0], size: [16.0, 8.0, 16.0] },
            EditorBox { origin: [-8.0, 8.0, -8.0], size: [16.0, 8.0, 8.0] },
        ];
        m.block_props.selection_box = Some(EditorBox {
            origin: [-8.0, 0.0, -8.0],
            size: [16.0, 16.0, 16.0],
        });
        let (_, blockdef, _, voxel) = export_snippets(&m, None, None, None, None).unwrap();
        // Arrays released without the experiment in 1.26.0 (MS Learn).
        assert_eq!(blockdef.get("format_version").and_then(|v| v.as_str()), Some("1.26.0"));
        let comps = blockdef.get("minecraft:block").unwrap().get("components").unwrap();
        let collision = comps.get("minecraft:collision_box").unwrap().as_arr().unwrap();
        assert_eq!(collision.len(), 2);
        assert_eq!(collision[1].get("size").unwrap().as_arr().unwrap()[2].as_num(), Some(8.0));
        assert_eq!(comps.get("minecraft:selection_box").unwrap().get("size").unwrap().as_arr().unwrap()[1].as_num(), Some(16.0));
        assert_eq!(voxel.get("minecraft:collision_box").unwrap().as_arr().unwrap().len(), 2);

        let packs = build_addon_packs(&m, None, None, None, None, None, [0, 0, 1]).unwrap();
        let bp_man = json::parse(std::str::from_utf8(entry(&packs.bp, "manifest.json")).unwrap()).unwrap();
        let rp_man = json::parse(std::str::from_utf8(entry(&packs.rp, "manifest.json")).unwrap()).unwrap();
        let bp_min = bp_man.get("header").unwrap().get("min_engine_version").unwrap().as_arr().unwrap();
        let rp_min = rp_man.get("header").unwrap().get("min_engine_version").unwrap().as_arr().unwrap();
        assert_eq!(bp_min.iter().map(|v| v.as_num().unwrap()).collect::<Vec<f64>>(), [1.0, 26.0, 0.0]);
        assert_eq!(rp_min.iter().map(|v| v.as_num().unwrap()).collect::<Vec<f64>>(), [1.0, 26.0, 0.0]);
        let packed_def = json::parse(std::str::from_utf8(entry(&packs.bp, "blocks/stairs_block.json")).unwrap()).unwrap();
        assert_eq!(packed_def.get("format_version").and_then(|v| v.as_str()), Some("1.26.0"));

        let mut tall = preset("full").unwrap();
        tall.block_props.collision_boxes = vec![EditorBox {
            origin: [-8.0, 0.0, -8.0],
            size: [16.0, 20.0, 16.0],
        }];
        let (_, blockdef2, _, _) = export_snippets(&tall, None, None, None, None).unwrap();
        assert_eq!(blockdef2.get("format_version").and_then(|v| v.as_str()), Some("1.26.0"));

        let mut bad_sel = preset("full").unwrap();
        bad_sel.block_props.selection_box = Some(EditorBox {
            origin: [-8.0, 0.0, -8.0],
            size: [16.0, 17.0, 16.0],
        });
        let issues = crate::validate::validate(&bad_sel);
        assert!(issues.iter().any(|i| i.code == "BBB034" && i.level == "error"), "{:?}", issues);

        let mut bad_col = preset("full").unwrap();
        bad_col.block_props.collision_boxes = vec![
            EditorBox { origin: [-9.0, 0.0, -8.0], size: [16.0, 16.0, 16.0] },
            EditorBox { origin: [-8.0, 0.0, -8.0], size: [16.0, -1.0, 16.0] },
        ];
        let issues = crate::validate::validate(&bad_col);
        assert_eq!(issues.iter().filter(|i| i.code == "BBB034").count(), 2, "{:?}", issues);

        let mut many = preset("full").unwrap();
        many.block_props.collision_boxes = (0..17)
            .map(|_| EditorBox { origin: [-8.0, 0.0, -8.0], size: [16.0, 16.0, 16.0] })
            .collect();
        let issues = crate::validate::validate(&many);
        assert!(issues.iter().any(|i| i.code == "BBB034" && i.message.contains("at most 16")), "{:?}", issues);
    }

    #[test]
    fn collision_minmax_from_1_26_70() {
        assert_eq!(parse_semver("1.26.70"), Some([1, 26, 70]));
        assert_eq!(parse_semver("banana"), None);
        assert_eq!(parse_semver("1.26"), None);
        assert!(cmp_semver([1, 26, 0], [1, 26, 70]) < 0);

        let mut m = preset("full").unwrap();
        m.format_version = "1.26.70".to_string();
        m.block_props.collision_boxes = vec![
            EditorBox { origin: [-8.0, 0.0, -8.0], size: [16.0, 8.0, 16.0] },
            EditorBox { origin: [-8.0, 8.0, -8.0], size: [16.0, 16.0, 16.0] },
        ];
        let (_, blockdef, _, _) = export_snippets(&m, None, None, None, None).unwrap();
        assert_eq!(blockdef.get("format_version").and_then(|v| v.as_str()), Some("1.26.70"));
        let comps = blockdef.get("minecraft:block").unwrap().get("components").unwrap();
        let collision = comps.get("minecraft:collision_box").unwrap().as_arr().unwrap();
        assert_eq!(collision.len(), 2);
        // Corner-based (0..16, X unmirrored) per the 26.60.28 manual
        // conversion — not origin/origin+size (deep test 2 item 3).
        let min0 = collision[0].get("min").unwrap().as_arr().unwrap();
        let max0 = collision[0].get("max").unwrap().as_arr().unwrap();
        let max1 = collision[1].get("max").unwrap().as_arr().unwrap();
        assert_eq!(min0.iter().map(|v| v.as_num().unwrap()).collect::<Vec<f64>>(), [0.0, 0.0, 0.0]);
        assert_eq!(max0.iter().map(|v| v.as_num().unwrap()).collect::<Vec<f64>>(), [16.0, 8.0, 16.0]);
        assert_eq!(max1[1].as_num(), Some(24.0));
        assert!(collision[0].get("origin").is_none());
        // The changelog's worked example: origin [-8,0,-8] size
        // [12,24,8] -> min [4,0,0] max [16,24,8], as a one-item array.
        let mut ex = preset("full").unwrap();
        ex.format_version = "1.26.70".to_string();
        ex.block_props.collision_boxes = vec![EditorBox {
            origin: [-8.0, 0.0, -8.0],
            size: [12.0, 24.0, 8.0],
        }];
        let (_, blockdef_ex, _, _) = export_snippets(&ex, None, None, None, None).unwrap();
        let comps_ex = blockdef_ex.get("minecraft:block").unwrap().get("components").unwrap();
        let collision_ex = comps_ex.get("minecraft:collision_box").unwrap().as_arr().unwrap();
        assert_eq!(collision_ex.len(), 1);
        let min_ex = collision_ex[0].get("min").unwrap().as_arr().unwrap();
        let max_ex = collision_ex[0].get("max").unwrap().as_arr().unwrap();
        assert_eq!(min_ex.iter().map(|v| v.as_num().unwrap()).collect::<Vec<f64>>(), [4.0, 0.0, 0.0]);
        assert_eq!(max_ex.iter().map(|v| v.as_num().unwrap()).collect::<Vec<f64>>(), [16.0, 24.0, 8.0]);
        // From 1.26.60 a single box is a one-item array (origin/size
        // at 1.26.60; single objects are rejected from 1.26.60).
        let mut m60 = preset("full").unwrap();
        m60.format_version = "1.26.60".to_string();
        m60.block_props.collision_boxes = vec![EditorBox {
            origin: [-8.0, 0.0, -8.0],
            size: [16.0, 16.0, 16.0],
        }];
        let (_, blockdef60, _, _) = export_snippets(&m60, None, None, None, None).unwrap();
        let comps60 = blockdef60.get("minecraft:block").unwrap().get("components").unwrap();
        let collision60 = comps60.get("minecraft:collision_box").unwrap().as_arr().unwrap();
        assert_eq!(collision60.len(), 1);
        assert!(collision60[0].get("origin").is_some());
        // Selection box stays origin/size.
        assert!(comps.get("minecraft:selection_box").unwrap().get("origin").is_some());
        assert!(!crate::validate::validate(&m).iter().any(|i| i.code == "BBB002"));

        // {min, max} editor input converts back to centre-based
        // origin/size (inverse conversion).
        let model = from_editor_value(&json::obj(vec![
            ("bones", Value::Arr(vec![])),
            ("block_props", json::parse(r#"{"collision_boxes":[{"min":[4,0,0],"max":[16,24,8]}]}"#).unwrap()),
        ]));
        assert_eq!(model.block_props.collision_boxes.len(), 1);
        assert_eq!(model.block_props.collision_boxes[0].origin, [-8.0, 0.0, -8.0]);
        assert_eq!(model.block_props.collision_boxes[0].size, [12.0, 24.0, 8.0]);
    }

    #[test]
    fn damaged_geometry_import_is_strict() {
        let wrap = |cubes: &str| -> Value {
            json::parse(&format!(
                r#"{{"format_version":"1.12.0","minecraft:geometry":[{{"description":{{"identifier":"geometry.x"}},"bones":[{{"name":"b","cubes":{}}}]}}]}}"#,
                cubes
            ))
            .unwrap()
        };
        // Missing size must not become a silent [1,1,1].
        let err = import_geometry(&wrap(r#"[{"origin":[0,0,0]}]"#)).err().unwrap();
        assert!(err.contains("missing the required \"size\""), "{}", err);
        // Non-numeric size component.
        let err = import_geometry(&wrap(r#"[{"origin":[0,0,0],"size":["big",8,8]}]"#)).err().unwrap();
        assert!(err.contains("must be an array of three numbers"), "{}", err);
        // Short origin vector.
        let err = import_geometry(&wrap(r#"[{"origin":[0,0],"size":[1,1,1]}]"#)).err().unwrap();
        assert!(err.contains("origin must be an array of three numbers"), "{}", err);
        // Bones not an array.
        let bad = json::parse(r#"{"format_version":"1.12.0","minecraft:geometry":[{"description":{"identifier":"geometry.x"},"bones":{"not":"array"}}]}"#).unwrap();
        let err = import_geometry(&bad).err().unwrap();
        assert!(err.contains("\"bones\" must be an array"), "{}", err);
        // Cube not an object.
        let err = import_geometry(&wrap("[42]")).err().unwrap();
        assert!(err.contains("must be an object"), "{}", err);
        // Malformed per-face entries are errors here AND in core.js
        // (deep test 2 small: numeric material_instance used to pass
        // the Rust check silently while the editor errored BBB028).
        let face_err = |uv: &str| -> String {
            let cubes = format!(r#"[{{"origin":[0,0,0],"size":[16,16,16],"uv":{}}}]"#, uv);
            import_geometry(&wrap(&cubes)).err().unwrap()
        };
        let err = face_err(r#"{"north":{"uv":[0,0],"uv_size":[16,16],"material_instance":5}}"#);
        assert!(err.contains("material_instance must be a string"), "{}", err);
        let err = face_err(r#"{"north":{"uv":"bad","uv_size":[16,16]}}"#);
        assert!(err.contains("uv.north.uv must be an array of two numbers"), "{}", err);
        let err = face_err(r#"{"north":{"uv":[0,0],"uv_size":"bad"}}"#);
        assert!(err.contains("uv_size must be an array of two numbers"), "{}", err);
        let err = face_err(r#"{"north":{"uv":[0,0],"uv_size":[16,16],"uv_rotation":"bad"}}"#);
        assert!(err.contains("uv_rotation must be a number"), "{}", err);
        let err = face_err(r#"{"north":"bad"}"#);
        assert!(err.contains("uv.north must be an object"), "{}", err);
        let err = face_err(r#"{"north":[0,0,16,16]}"#);
        assert!(err.contains("uv.north must be an object"), "{}", err);
        // Numeric bone names: renamed with warnings (as core.js
        // does), so no BBB006 duplicate-name error afterwards.
        let named = json::parse(r#"{"format_version":"1.12.0","minecraft:geometry":[{"description":{"identifier":"geometry.x"},"bones":[{"name":1,"cubes":[{"origin":[0,0,0],"size":[16,16,16]}]},{"name":1,"cubes":[{"origin":[0,0,0],"size":[8,8,8]}]}]}]}"#).unwrap();
        let m_named = import_geometry(&named).unwrap();
        assert_eq!(m_named.bones[0].name, "bone0");
        assert_eq!(m_named.bones[1].name, "bone1");
        assert_eq!(m_named.import_warnings.iter().filter(|w| w.contains("name must be a string")).count(), 2);
        assert!(!crate::validate::validate(&m_named).iter().any(|i| i.code == "BBB006"));
        // Two geometries: first imported, warning recorded (not silent).
        let two = json::parse(r#"{"format_version":"1.12.0","minecraft:geometry":[{"description":{"identifier":"geometry.x"},"bones":[{"name":"b","cubes":[{"origin":[0,0,0],"size":[16,16,16]}]}]},{"description":{"identifier":"geometry.second"},"bones":[{"name":"b2","cubes":[{"origin":[0,0,0],"size":[4,4,4]}]}]}]}"#).unwrap();
        let m = import_geometry(&two).unwrap();
        assert_eq!(m.identifier, "geometry.x");
        assert!(m.import_warnings.iter().any(|w| w.contains("2 geometries")), "{:?}", m.import_warnings);
        // Well-formed file: no warnings.
        let good = import_geometry(&wrap(r#"[{"origin":[0,0,0],"size":[16,16,16]}]"#)).unwrap();
        assert!(good.import_warnings.is_empty());
    }

    fn canonical(v: &Value) -> Value {
        match v {
            Value::Obj(pairs) => {
                let mut ps: Vec<(String, Value)> =
                    pairs.iter().map(|(k, val)| (k.clone(), canonical(val))).collect();
                ps.sort_by(|a, b| a.0.cmp(&b.0));
                Value::Obj(ps)
            }
            Value::Arr(items) => Value::Arr(items.iter().map(canonical).collect()),
            other => other.clone(),
        }
    }

    #[test]
    fn committed_examples_validate_and_match_presets() {
        // Drift guard shared with tests/core.test.mjs: both implementations
        // must validate the committed example files and reproduce them
        // from the presets.
        let cases: [(&str, &str); 5] = [
            ("full", include_str!("../examples/full_cube.geo.json")),
            ("slab", include_str!("../examples/slab.geo.json")),
            ("pillar", include_str!("../examples/pillar.geo.json")),
            ("stairs", include_str!("../examples/stairs.geo.json")),
            ("crate", include_str!("../examples/crate.geo.json")),
        ];
        for (name, text) in cases {
            let file_v = json::parse(text).unwrap();
            let m = import_geometry(&file_v).unwrap();
            let errors: Vec<_> = crate::validate::validate(&m)
                .into_iter()
                .filter(|i| i.level == "error")
                .collect();
            assert!(errors.is_empty(), "{}: {:?}", name, errors);
            let exported = export_geometry(&preset(name).unwrap(), None);
            assert_eq!(canonical(&exported), canonical(&file_v), "{} preset export drifted from committed example", name);
        }
    }

    #[test]
    fn block_box_from_slab_bounds() {
        let (origin, size) = block_box(&preset("slab").unwrap());
        assert_eq!(origin, [-8.0, 0.0, -8.0]);
        assert_eq!(size, [16.0, 8.0, 16.0]);
    }
}
