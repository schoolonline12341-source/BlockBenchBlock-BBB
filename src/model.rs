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
            *f = Some(FaceUv { uv: [0.0, 0.0], uv_size: None });
        }
        c
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Bone {
    pub name: String,
    pub parent: Option<String>,
    pub pivot: Vec3,
    pub rotation: Vec3,
    pub cubes: Vec<Cube>,
    pub visible: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Model {
    pub format_version: String,
    pub identifier: String,
    pub texture_width: f64,
    pub texture_height: f64,
    pub visible_bounds_width: f64,
    pub visible_bounds_height: f64,
    pub visible_bounds_offset: Vec3,
    pub bones: Vec<Bone>,
}

impl Default for Model {
    fn default() -> Self {
        Model {
            format_version: "1.12.0".to_string(),
            identifier: "geometry.custom_block".to_string(),
            texture_width: 16.0,
            texture_height: 16.0,
            visible_bounds_width: 2.0,
            visible_bounds_height: 2.0,
            visible_bounds_offset: [0.0, 0.0, 0.0],
            bones: vec![Bone {
                name: "bb_main".to_string(),
                parent: None,
                pivot: [0.0, 0.0, 0.0],
                rotation: [0.0, 0.0, 0.0],
                cubes: vec![Cube::default()],
                visible: true,
            }],
        }
    }
}

pub fn face_index(name: &str) -> Option<usize> {
    FACES.iter().position(|&f| f == name)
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

/// Resolved UV rect = (uv origin, uv_size). None => face omitted.
pub fn resolve_face_uv(cube: &Cube, face: usize) -> Option<(Vec2, Vec2)> {
    if cube.per_face {
        let f = cube.faces[face].as_ref()?;
        let sz = f.uv_size.unwrap_or_else(|| default_face_uv_size(cube.size, face));
        Some((f.uv, sz))
    } else {
        Some(box_uv_rect(cube.size, cube.uv, face))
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
                let (uv, uv_size) = match resolve_face_uv(cube, face) {
                    Some(r) => r,
                    None => continue,
                };
                let corners = face_corners(eo, es, face).map(|p| cube_point(model, bone, cube, p));
                out.push(FaceInstance {
                    bone_name: bone.name.clone(),
                    cube_name: cube.name.clone(),
                    face,
                    corners,
                    uv,
                    uv_size,
                });
            }
        }
    }
    out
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
        visible: true,
    }
}

fn base(identifier: &str, bones: Vec<Bone>) -> Model {
    Model {
        format_version: "1.12.0".to_string(),
        identifier: identifier.to_string(),
        texture_width: 16.0,
        texture_height: 16.0,
        visible_bounds_width: 2.0,
        visible_bounds_height: 2.0,
        visible_bounds_offset: [0.0, 0.0, 0.0],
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
            vec![std_bone(vec![Cube::full_face("cube", [0.0, 0.0, 0.0], [16.0, 16.0, 16.0])])],
        )),
        "slab" => Some(base(
            "geometry.slab_block",
            vec![std_bone(vec![Cube::full_face("slab", [0.0, 0.0, 0.0], [16.0, 8.0, 16.0])])],
        )),
        "pillar" => Some(base(
            "geometry.pillar_block",
            vec![std_bone(vec![
                Cube::full_face("shaft", [2.0, 2.0, 2.0], [12.0, 12.0, 12.0]),
                Cube::full_face("cap_top", [0.0, 14.0, 0.0], [16.0, 2.0, 16.0]),
                Cube::full_face("cap_bottom", [0.0, 0.0, 0.0], [16.0, 2.0, 16.0]),
            ])],
        )),
        "stairs" => Some(base(
            "geometry.stairs_block",
            vec![std_bone(vec![
                Cube::full_face("step_low", [0.0, 0.0, 0.0], [16.0, 6.0, 16.0]),
                Cube::full_face("step_mid", [0.0, 6.0, 4.0], [16.0, 6.0, 12.0]),
                Cube::full_face("step_high", [0.0, 12.0, 8.0], [16.0, 4.0, 8.0]),
            ])],
        )),
        "crate" => {
            let mut m = base(
                "geometry.crate_block",
                vec![std_bone(vec![
                    named("body", [1.0, 1.0, 1.0], [14.0, 14.0, 14.0]),
                    post("post_a", [0.0, 0.0, 0.0]),
                    post("post_b", [13.0, 0.0, 0.0]),
                    post("post_c", [0.0, 0.0, 13.0]),
                    post("post_d", [13.0, 0.0, 13.0]),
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
                let mut c = named("plate_x", [7.5, 0.0, 0.0], [1.0, 16.0, 16.0]);
                c.per_face = true;
                for f in [FACE_NORTH, FACE_SOUTH, FACE_EAST, FACE_WEST] {
                    c.faces[f] = Some(FaceUv { uv: [0.0, 0.0], uv_size: Some([16.0, 16.0]) });
                }
                c
            };
            let plate_z = {
                let mut c = named("plate_z", [0.0, 0.0, 7.5], [16.0, 16.0, 1.0]);
                c.per_face = true;
                for f in [FACE_NORTH, FACE_SOUTH, FACE_EAST, FACE_WEST] {
                    c.faces[f] = Some(FaceUv { uv: [0.0, 0.0], uv_size: Some([16.0, 16.0]) });
                }
                c
            };
            Some(base("geometry.cross_block", vec![std_bone(vec![plate_x, plate_z])]))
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
    let mut c = named("lid", [0.0, 15.0, 0.0], [16.0, 1.0, 16.0]);
    c.per_face = true;
    let set = |c: &mut Cube, face: usize, uv: Vec2, sz: Vec2| {
        c.faces[face] = Some(FaceUv { uv, uv_size: Some(sz) });
    };
    set(&mut c, FACE_NORTH, [0.0, 32.0], [16.0, 1.0]);
    set(&mut c, FACE_SOUTH, [0.0, 33.0], [16.0, 1.0]);
    set(&mut c, FACE_EAST, [16.0, 32.0], [16.0, 1.0]);
    set(&mut c, FACE_WEST, [16.0, 33.0], [16.0, 1.0]);
    set(&mut c, FACE_UP, [32.0, 32.0], [16.0, 16.0]);
    set(&mut c, FACE_DOWN, [48.0, 32.0], [16.0, 16.0]);
    c
}

fn handle_cube() -> Cube {
    let mut c = named("handle", [5.5, 15.0, 7.0], [5.0, 1.5, 2.0]);
    c.pivot = Some([8.0, 15.5, 8.0]);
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
    m.texture_width = get_num(v.get("texture_width").unwrap_or(&Value::Null), 16.0);
    m.texture_height = get_num(v.get("texture_height").unwrap_or(&Value::Null), 16.0);
    m.visible_bounds_width = get_num(v.get("visible_bounds_width").unwrap_or(&Value::Null), 2.0);
    m.visible_bounds_height = get_num(v.get("visible_bounds_height").unwrap_or(&Value::Null), 2.0);
    m.visible_bounds_offset = get_vec3(v.get("visible_bounds_offset"), [0.0, 0.0, 0.0]);
    m.bones = Vec::new();
    if let Some(bones) = v.get("bones").and_then(|x| x.as_arr()) {
        for (bi, b) in bones.iter().enumerate() {
            let mut bone = Bone {
                name: get_str(b.get("name"), &format!("bone{}", bi)),
                parent: b.get("parent").and_then(|p| p.as_str()).map(|s| s.to_string()),
                pivot: get_vec3(b.get("pivot"), [0.0, 0.0, 0.0]),
                rotation: get_vec3(b.get("rotation"), [0.0, 0.0, 0.0]),
                cubes: Vec::new(),
                visible: b.get("visible").and_then(|x| x.as_bool()).unwrap_or(true),
            };
            if let Some(cubes) = b.get("cubes").and_then(|x| x.as_arr()) {
                for (ci, c) in cubes.iter().enumerate() {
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
                                    let uv = get_vec2(fv.get("uv"), [0.0, 0.0]);
                                    let uv_size = fv.get("uv_size").and_then(|x| x.as_arr()).map(|_| {
                                        get_vec2(fv.get("uv_size"), default_face_uv_size(cube.size, face))
                                    });
                                    cube.faces[face] = Some(FaceUv { uv, uv_size });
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
        ("bones", Value::Arr(bones)),
    ])
}

// ---------------------------------------------------- Bedrock file import ---
/// Parse a Bedrock `.geo.json` file into the editor Model.
pub fn import_geometry(json: &Value) -> Result<Model, String> {
    let list = json
        .get("minecraft:geometry")
        .and_then(|v| v.as_arr())
        .ok_or("no \"minecraft:geometry\" array found")?;
    let g = list.first().ok_or("empty \"minecraft:geometry\" array")?;
    let desc = g.get("description");
    let mut m = Model::default();
    m.format_version = get_str(json.get("format_version"), "1.12.0");
    if let Some(d) = desc {
        m.identifier = get_str(d.get("identifier"), "geometry.custom_block");
        m.texture_width = get_num(d.get("texture_width").unwrap_or(&Value::Null), 16.0);
        m.texture_height = get_num(d.get("texture_height").unwrap_or(&Value::Null), 16.0);
        m.visible_bounds_width = get_num(d.get("visible_bounds_width").unwrap_or(&Value::Null), 2.0);
        m.visible_bounds_height = get_num(d.get("visible_bounds_height").unwrap_or(&Value::Null), 2.0);
        m.visible_bounds_offset = get_vec3(d.get("visible_bounds_offset"), [0.0, 0.0, 0.0]);
    }
    m.bones = Vec::new();
    if let Some(bones) = g.get("bones").and_then(|v| v.as_arr()) {
        for (bi, b) in bones.iter().enumerate() {
            let mut bone = Bone {
                name: get_str(b.get("name"), &format!("bone{}", bi)),
                parent: b.get("parent").and_then(|p| p.as_str()).map(|s| s.to_string()),
                pivot: get_vec3(b.get("pivot"), [0.0, 0.0, 0.0]),
                rotation: get_vec3(b.get("rotation"), [0.0, 0.0, 0.0]),
                cubes: Vec::new(),
                visible: true,
            };
            bone.rotation = get_vec3(b.get("rotation"), [0.0, 0.0, 0.0]);
            if let Some(cubes) = b.get("cubes").and_then(|v| v.as_arr()) {
                for (ci, c) in cubes.iter().enumerate() {
                    let mut cube = Cube {
                        name: format!("cube{}", ci + 1),
                        origin: get_vec3(c.get("origin"), [0.0, 0.0, 0.0]),
                        size: get_vec3(c.get("size"), [1.0, 1.0, 1.0]),
                        pivot: if c.get("pivot").map(|p| !p.is_null()).unwrap_or(false) {
                            Some(get_vec3(c.get("pivot"), [0.0, 0.0, 0.0]))
                        } else {
                            None
                        },
                        rotation: get_vec3(c.get("rotation"), [0.0, 0.0, 0.0]),
                        inflate: get_num(c.get("inflate").unwrap_or(&Value::Null), 0.0),
                        mirror: c.get("mirror").and_then(|v| v.as_bool()).unwrap_or(false),
                        per_face: false,
                        uv: [0.0, 0.0],
                        faces: [None, None, None, None, None, None],
                        visible: true,
                    };
                    match c.get("uv") {
                        Some(Value::Obj(_)) => {
                            cube.per_face = true;
                            let uv_obj = c.get("uv").unwrap().clone();
                            for face in 0..6 {
                                if let Some(fv) = uv_obj.get(FACES[face]) {
                                    let uv = get_vec2(fv.get("uv"), [0.0, 0.0]);
                                    let uv_size = if fv.get("uv_size").map(|v| v.as_arr().is_some()).unwrap_or(false) {
                                        Some(get_vec2(fv.get("uv_size"), default_face_uv_size(cube.size, face)))
                                    } else {
                                        None
                                    };
                                    cube.faces[face] = Some(FaceUv { uv, uv_size });
                                }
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

pub fn export_geometry(m: &Model, format_version: Option<&str>) -> Value {
    let bones: Vec<Value> = m
        .bones
        .iter()
        .map(|b| {
            let mut pairs: Vec<(String, Value)> = vec![("name".to_string(), Value::Str(b.name.clone()))];
            if let Some(parent) = &b.parent {
                pairs.push(("parent".to_string(), Value::Str(parent.clone())));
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
                    if c.mirror {
                        cp.push(("mirror".to_string(), Value::Bool(true)));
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

    let desc = json::obj(vec![
        ("identifier", Value::Str(m.identifier.clone())),
        ("texture_width", Value::Num(m.texture_width)),
        ("texture_height", Value::Num(m.texture_height)),
        ("visible_bounds_width", Value::Num(m.visible_bounds_width)),
        ("visible_bounds_height", Value::Num(m.visible_bounds_height)),
        (
            "visible_bounds_offset",
            json::num_vec(clean3(m.visible_bounds_offset)),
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

/// (blocks.json entry, modern block definition, .lang line)
pub fn export_snippets(m: &Model, texture: Option<&str>, sound: Option<&str>, display_name: Option<&str>) -> (Value, Value, String) {
    let short = short_name(&m.identifier);
    let tex = texture.unwrap_or(&short).to_string();
    let snd = sound.unwrap_or("stone").to_string();
    let blocks_entry = json::obj(vec![(
        &short.clone(),
        json::obj(vec![
            ("textures", Value::Str(tex.clone())),
            ("sound", Value::Str(snd)),
        ]),
    )]);
    let block_def = json::obj(vec![
        ("format_version", Value::Str("1.21.50".to_string())),
        (
            "minecraft:block",
            json::obj(vec![
                (
                    "description",
                    json::obj(vec![("identifier", Value::Str(format!("minecraft:{}", short)))]),
                ),
                (
                    "components",
                    json::obj(vec![
                        (
                            "minecraft:geometry",
                            json::obj(vec![("identifier", Value::Str(m.identifier.clone()))]),
                        ),
                        (
                            "minecraft:material_instances",
                            json::obj(vec![(
                                "*",
                                json::obj(vec![
                                    ("texture", Value::Str(tex.clone())),
                                    ("render_method", Value::Str("opaque".to_string())),
                                ]),
                            )]),
                        ),
                        (
                            "minecraft:collision_box",
                            json::obj(vec![
                                ("origin", json::num_vec([-8.0, 0.0, -8.0])),
                                ("size", json::num_vec([16.0, 16.0, 16.0])),
                            ]),
                        ),
                    ]),
                ),
            ]),
        ),
    ]);
    let lang = format!("tile.{}.name={}", short, display_name.unwrap_or(&short));
    (blocks_entry, block_def, lang)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_bounds() {
        let (min, max) = compute_bounds(&preset("full").unwrap()).unwrap();
        assert_eq!(min, [0.0, 0.0, 0.0]);
        assert_eq!(max, [16.0, 16.0, 16.0]);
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
        assert_eq!(lid.faces[FACE_UP].as_ref().unwrap().uv, [32.0, 32.0]);
    }

    #[test]
    fn all_presets_export_to_valid_wrapper() {
        for name in preset_names() {
            let geo = export_geometry(&preset(name).unwrap(), None);
            assert_eq!(geo.get("format_version").unwrap().as_str(), Some("1.12.0"));
        }
    }
}
