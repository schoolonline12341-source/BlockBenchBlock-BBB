//! Model validation with stable issue codes (mirrors `validateModel` in
//! web/core.js). Errors block export in the UI/CLI; warnings are advisory.

use crate::model::{compute_bounds, resolve_face_uv, EditorBox, Model, FACES};

#[derive(Clone, Debug, PartialEq)]
pub struct Issue {
    pub level: &'static str, // "error" | "warning"
    pub code: &'static str,
    pub message: String,
    pub path: String,
}

impl Issue {
    pub fn to_json(&self) -> crate::json::Value {
        crate::json::obj(vec![
            ("level", crate::json::Value::Str(self.level.to_string())),
            ("code", crate::json::Value::Str(self.code.to_string())),
            ("message", crate::json::Value::Str(self.message.clone())),
            ("path", crate::json::Value::Str(self.path.clone())),
        ])
    }
}

fn valid_identifier(id: &str) -> bool {
    // geometry.<lowercase letters, digits, _ . ->
    let rest = match id.strip_prefix("geometry.") {
        Some(r) => r,
        None => return false,
    };
    !rest.is_empty()
        && rest
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '.' || c == '-')
}

fn editor_box_problem(b: &EditorBox, label: &str, min: [f64; 3], max: [f64; 3]) -> Option<String> {
    for i in 0..3 {
        if !b.origin[i].is_finite() || !b.size[i].is_finite() {
            return Some(format!("{} must have finite origin[3] and size[3] arrays", label));
        }
        if b.origin[i] < min[i] || b.origin[i] > max[i] {
            return Some(format!("{} origin[{}]={} is outside [{}..{}]", label, i, b.origin[i], min[i], max[i]));
        }
        if b.size[i] < 0.0 {
            return Some(format!("{} size[{}]={} must not be negative", label, i, b.size[i]));
        }
        if b.origin[i] + b.size[i] > max[i] {
            return Some(format!("{} origin[{}]+size[{}]={} exceeds {}", label, i, i, b.origin[i] + b.size[i], max[i]));
        }
    }
    None
}

pub fn validate(model: &Model) -> Vec<Issue> {
    let mut issues: Vec<Issue> = Vec::new();
    let err = |code: &'static str, message: String, path: String, issues: &mut Vec<Issue>| {
        issues.push(Issue { level: "error", code, message, path });
    };
    let warn = |code: &'static str, message: String, path: String, issues: &mut Vec<Issue>| {
        issues.push(Issue { level: "warning", code, message, path });
    };

    if !valid_identifier(&model.identifier) {
        err(
            "BBB001",
            format!(
                "identifier \"{}\" must look like \"geometry.<name>\" (lowercase letters, digits, _ . -)",
                model.identifier
            ),
            "$.identifier".to_string(),
            &mut issues,
        );
    }
    {
        let ns = if model.namespace.is_empty() { "bbb" } else { &model.namespace };
        if ns == "minecraft" || !crate::model::valid_namespace(ns) {
            err(
                "BBB026",
                format!("namespace \"{}\" is invalid for a custom block (use e.g. \"bbb\"; \"minecraft\" is reserved for vanilla blocks)", ns),
                "$.namespace".to_string(),
                &mut issues,
            );
        }
    }
    if !matches!(model.block_props.category.as_str(), "construction" | "nature" | "equipment" | "items" | "none") {
        err(
            "BBB027",
            format!("block menu category \"{}\" is invalid (construction, nature, equipment, items or none)", model.block_props.category),
            "$.block_props.category".to_string(),
            &mut issues,
        );
    }
    if ![0.0, 90.0, 180.0, 270.0].contains(&model.block_props.placement_rotation_offset) {
        err(
            "BBB035",
            format!("placement_rotation_offset \"{}\" is invalid (0, 90, 180 or 270)", model.block_props.placement_rotation_offset),
            "$.block_props.placement_rotation_offset".to_string(),
            &mut issues,
        );
    }
    {
        let rm = if model.block_props.render_method.is_empty() { "opaque" } else { &model.block_props.render_method };
        if !crate::model::RENDER_METHODS.contains(&rm) {
            err(
                "BBB029",
                format!("render_method \"{}\" is invalid (opaque, alpha_test, alpha_test_single_sided, blend, double_sided, blend_to_opaque, alpha_test_single_sided_to_opaque)", rm),
                "$.block_props.render_method".to_string(),
                &mut issues,
            );
        }
        for name in crate::model::collect_material_instances(model) {
            if !crate::model::valid_namespace(&name) {
                err(
                    "BBB028",
                    format!("material instance name \"{}\" is invalid (lowercase letters, digits, underscore; starting with a letter)", name),
                    "$.bones".to_string(),
                    &mut issues,
                );
            }
        }
    }

    {
        let p = &model.block_props;
        let bad_num = |v: Option<f64>, label: &str, issues: &mut Vec<Issue>| {
            if let Some(x) = v {
                if !x.is_finite() || x < 0.0 {
                    err("BBB030", format!("{} \"{}\" is invalid (must be a number >= 0)", label, x), "$.block_props".to_string(), issues);
                }
            }
        };
        bad_num(p.destroy_time, "destroy_time", &mut issues);
        bad_num(p.explosion_resistance, "explosion_resistance", &mut issues);
        bad_num(p.friction, "friction", &mut issues);
        for (v, label) in [(p.flammable_catch, "flammable_catch"), (p.flammable_destroy, "flammable_destroy")] {
            if v.fract() != 0.0 || !(0.0..=100.0).contains(&v) {
                err("BBB030", format!("{} \"{}\" is invalid (integer 0..100)", label, v), "$.block_props".to_string(), &mut issues);
            }
        }
        for (v, label) in [(p.light_emission, "light_emission"), (p.light_dampening, "light_dampening")] {
            if let Some(x) = v {
                if x.fract() != 0.0 || !(0.0..=15.0).contains(&x) {
                    err("BBB031", format!("{} \"{}\" is invalid (integer 0..15)", label, x), "$.block_props".to_string(), &mut issues);
                }
            }
        }
        if !p.map_color.is_empty() {
            let ok = p.map_color.len() == 7
                && p.map_color.starts_with('#')
                && p.map_color[1..].chars().all(|c| c.is_ascii_hexdigit());
            if !ok {
                err(
                    "BBB032",
                    format!("map_color \"{}\" must look like \"#RRGGBB\"", p.map_color),
                    "$.block_props.map_color".to_string(),
                    &mut issues,
                );
            }
        }
    }
    if model.block_props.recipe_enabled {
        let r = &model.block_props;
        let ing = r.recipe_ingredient.as_str();
        let ing_ok = {
            let parts: Vec<&str> = ing.splitn(2, ':').collect();
            parts.len() == 2
                && crate::model::valid_namespace(parts[0])
                && !parts[1].is_empty()
                && parts[1].chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '.' | '/' | '-'))
        };
        if !ing_ok {
            err(
                "BBB033",
                format!("recipe ingredient \"{}\" must be a namespaced item id like \"minecraft:stone\"", ing),
                "$.block_props.recipe.ingredient".to_string(),
                &mut issues,
            );
        }
        if r.recipe_count.fract() != 0.0 || !(1.0..=64.0).contains(&r.recipe_count) {
            err(
                "BBB033",
                format!("recipe count \"{}\" is invalid (integer 1..64)", r.recipe_count),
                "$.block_props.recipe.count".to_string(),
                &mut issues,
            );
        }
        if !matches!(r.recipe_shape.as_str(), "full" | "slab" | "pillar" | "ring") {
            err(
                "BBB033",
                format!("recipe shape \"{}\" is invalid (full, slab, pillar, ring)", r.recipe_shape),
                "$.block_props.recipe.shape".to_string(),
                &mut issues,
            );
        }
        if !matches!(r.recipe_unlock.as_str(), "ingredient" | "always" | "none") {
            err(
                "BBB033",
                format!("recipe unlock \"{}\" is invalid (ingredient, always or none)", r.recipe_unlock),
                "$.block_props.recipe.unlock".to_string(),
                &mut issues,
            );
        }
    }
    if let Some(sb) = &model.block_props.selection_box {
        if let Some(msg) = editor_box_problem(sb, "selection_box", [-8.0, 0.0, -8.0], [8.0, 16.0, 8.0]) {
            err("BBB034", msg, "$.block_props.selection_box".to_string(), &mut issues);
        }
    }
    if model.block_props.collision_boxes.len() > 16 {
        err(
            "BBB034",
            format!(
                "collision_boxes has {} boxes; export at most 16 collision boxes",
                model.block_props.collision_boxes.len()
            ),
            "$.block_props.collision_boxes".to_string(),
            &mut issues,
        );
    }
    for (i, b) in model.block_props.collision_boxes.iter().enumerate() {
        if let Some(msg) = editor_box_problem(b, &format!("collision_boxes[{}]", i), [-8.0, 0.0, -8.0], [8.0, 24.0, 8.0]) {
            err(
                "BBB034",
                msg,
                format!("$.block_props.collision_boxes[{}]", i),
                &mut issues,
            );
        }
    }
    if !["1.12.0", "1.14.0", "1.16.0", "1.26.0", "1.26.70"].contains(&model.format_version.as_str()) {
        warn(
            "BBB002",
            format!(
                "format_version \"{}\" is not a known Bedrock geometry version (1.12.0 recommended for blocks)",
                model.format_version
            ),
            "$.format_version".to_string(),
            &mut issues,
        );
    }
    let (tex_w, tex_h) = (model.texture_width, model.texture_height);
    if !(tex_w > 0.0) || !(tex_h > 0.0) {
        err("BBB003", "texture_width/texture_height must be positive".to_string(), "$.texture_width".to_string(), &mut issues);
    }
    if model.bones.is_empty() {
        err("BBB004", "geometry has no bones".to_string(), "$.bones".to_string(), &mut issues);
        return issues;
    }

    let mut names: Vec<&str> = Vec::new();
    let mut total_cubes = 0usize;
    for (bi, bone) in model.bones.iter().enumerate() {
        let bp = format!("$.bones[{}]", bi);
        if bone.name.is_empty() {
            err("BBB005", "bone is missing a name".to_string(), format!("{}.name", bp), &mut issues);
        } else if names.contains(&bone.name.as_str()) {
            err("BBB006", format!("duplicate bone name \"{}\"", bone.name), format!("{}.name", bp), &mut issues);
        }
        names.push(bone.name.as_str());
        if let Some(parent) = &bone.parent {
            if parent == &bone.name {
                err("BBB007", format!("bone \"{}\" is its own parent", bone.name), format!("{}.parent", bp), &mut issues);
            }
        }
        for (ci, cube) in bone.cubes.iter().enumerate() {
            total_cubes += 1;
            let cp = format!("{}.cubes[{}]", bp, ci);
            if cube.size.iter().any(|s| !(*s > 0.0)) {
                err(
                    "BBB011",
                    format!(
                        "cube \"{}\" size must be > 0 on every axis (got {}, {}, {})",
                        cube.name, cube.size[0], cube.size[1], cube.size[2]
                    ),
                    format!("{}.size", cp),
                    &mut issues,
                );
            }
            if cube.rotation.iter().any(|r| r.abs() > 45.0) {
                warn(
                    "BBB013",
                    format!("cube \"{}\" rotation exceeds 45° on an axis; Bedrock may cull faces unexpectedly", cube.name),
                    format!("{}.rotation", cp),
                    &mut issues,
                );
            }
            for face in 0..6 {
                match resolve_face_uv(cube, face) {
                    None => {
                        // Omitted up/down faces are the standard open-ended
                        // plate construction (e.g. cross preset) — silent.
                        // Omitted side faces still warn BBB014.
                        if cube.per_face && !matches!(FACES[face], "up" | "down") {
                            warn(
                                "BBB014",
                                format!("cube \"{}\" omits face \"{}\"; it will not be drawn", cube.name, FACES[face]),
                                format!("{}.uv.{}", cp, FACES[face]),
                                &mut issues,
                            );
                        }
                    }
                    Some(r) => {
                        let (uv, uv_size) = (r.uv, r.uv_size);
                        if r.rotation != 0.0 && ((r.rotation % 90.0) + 90.0) % 90.0 != 0.0 {
                            warn(
                                "BBB023",
                                format!("cube \"{}\" face \"{}\" uv_rotation {} is not a multiple of 90", cube.name, FACES[face], r.rotation),
                                format!("{}.uv.{}", cp, FACES[face]),
                                &mut issues,
                            );
                        }
                        if uv_size[0] == 0.0 || uv_size[1] == 0.0 {
                            err(
                                "BBB015",
                                format!("cube \"{}\" face \"{}\" uv_size must not be zero", cube.name, FACES[face]),
                                format!("{}.uv.{}", cp, FACES[face]),
                                &mut issues,
                            );
                        }
                        let u1 = uv[0].min(uv[0] + uv_size[0]);
                        let u2 = uv[0].max(uv[0] + uv_size[0]);
                        let v1 = uv[1].min(uv[1] + uv_size[1]);
                        let v2 = uv[1].max(uv[1] + uv_size[1]);
                        if tex_w > 0.0 && tex_h > 0.0 && (u1 < 0.0 || v1 < 0.0 || u2 > tex_w || v2 > tex_h) {
                            warn(
                                "BBB016",
                                format!(
                                    "cube \"{}\" face \"{}\" UV [{}, {}] size [{}, {}] exceeds texture {}x{}",
                                    cube.name, FACES[face], uv[0], uv[1], uv_size[0], uv_size[1], tex_w, tex_h
                                ),
                                format!("{}.uv.{}", cp, FACES[face]),
                                &mut issues,
                            );
                        }
                    }
                }
            }
        }
    }

    let bone_names: Vec<&str> = model.bones.iter().map(|b| b.name.as_str()).collect();
    for bone in &model.bones {
        if let Some(parent) = &bone.parent {
            if !bone_names.contains(&parent.as_str()) {
                err(
                    "BBB017",
                    format!("bone \"{}\" parent \"{}\" does not exist", bone.name, parent),
                    format!("$.bones.{}.parent", bone.name),
                    &mut issues,
                );
            }
        }
    }
    for bone in &model.bones {
        let mut seen: Vec<&str> = vec![bone.name.as_str()];
        let mut cur = bone.parent.as_deref();
        let mut cycle = false;
        while let Some(p) = cur {
            if seen.contains(&p) {
                cycle = true;
                break;
            }
            seen.push(p);
            cur = model.bones.iter().find(|b| b.name == p).and_then(|b| b.parent.as_deref());
        }
        if cycle {
            err("BBB018", format!("bone parent cycle involving \"{}\"", bone.name), "$.bones".to_string(), &mut issues);
        }
        if bone.cubes.is_empty() && !model.bones.iter().any(|b| b.parent.as_deref() == Some(bone.name.as_str())) {
            warn(
                "BBB019",
                format!("bone \"{}\" has no cubes and no children", bone.name),
                format!("$.bones.{}", bone.name),
                &mut issues,
            );
        }
    }

    if total_cubes == 0 {
        err("BBB020", "geometry has no cubes".to_string(), "$.bones".to_string(), &mut issues);
    }

    if let Some((min, max)) = compute_bounds(model) {
        // Blockbench's Bedrock Block size limiter: the model must fit a
        // 30x30x30 box whose centre may be off-centre by at most 7 from the
        // block centre (0, 8, 0). That constrains the 30-box, NOT the
        // model's own centre: shifting the box by 7 reaches x/z in
        // [-22, 22] and y in [-14, 30], so any part of the model outside
        // that envelope can never fit, whatever its span (BBB024).
        let span = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
        if span.iter().any(|v| *v > 30.0) {
            warn(
                "BBB021",
                format!(
                    "model span {:.1}x{:.1}x{:.1} exceeds Blockbench's 30-unit Bedrock Block size limit",
                    span[0], span[1], span[2]
                ),
                "$.bones".to_string(),
                &mut issues,
            );
        }
        let limit_min = [-22.0, -14.0, -22.0];
        let limit_max = [22.0, 30.0, 22.0];
        let axis_names = ["x", "y", "z"];
        let mut outside: Vec<String> = Vec::new();
        for i in 0..3 {
            if min[i] < limit_min[i] {
                outside.push(format!("{} min {:.1} < {:.0}", axis_names[i], min[i], limit_min[i]));
            }
            if max[i] > limit_max[i] {
                outside.push(format!("{} max {:.1} > {:.0}", axis_names[i], max[i], limit_max[i]));
            }
        }
        if !outside.is_empty() {
            warn(
                "BBB024",
                format!(
                    "model extends outside the oversized-block envelope (x/z -22..22, y -14..30): {}",
                    outside.join("; ")
                ),
                "$.bones".to_string(),
                &mut issues,
            );
        }
        // Microsoft oversized custom blocks rule 3: at least 1 unit on
        // each axis inside the base 16x16x16 block (x/z -8..8, y 0..16),
        // achieved by at least one single cube.
        let base_min = [-8.0, 0.0, -8.0];
        let base_max = [8.0, 16.0, 8.0];
        let mut anchored = false;
        for bone in &model.bones {
            for cube in &bone.cubes {
                let (cmin, cmax) = crate::model::cube_bounds(model, bone, cube);
                if (0..3).all(|i| cmax[i].min(base_max[i]) - cmin[i].max(base_min[i]) >= 1.0) {
                    anchored = true;
                }
            }
        }
        if !anchored {
            warn(
                "BBB025",
                "no cube has at least 1 unit inside the base 16x16x16 block on every axis; Microsoft requires at least 1 unit inside on every axis".to_string(),
                "$.bones".to_string(),
                &mut issues,
            );
        }
        // Visible bounds using Blockbench's calculateVisibleBox maths.
        let smin = [min[0] + 8.0, min[1] + 8.0, min[2] + 8.0];
        let smax = [max[0] + 8.0, max[1] + 8.0, max[2] + 8.0];
        let radius = smax[0].max(smax[2]).max(-smin[0]).max(-smin[2]);
        let need_w = ((radius * 2.0) / 16.0).ceil();
        let need_y_min = (min[1] / 16.0).floor();
        let need_y_max = (max[1] / 16.0).ceil();
        let (u_w, u_h) = (model.visible_bounds_width, model.visible_bounds_height);
        let u_off = model.visible_bounds_offset[1];
        if u_w < need_w || u_off - u_h / 2.0 > need_y_min || u_off + u_h / 2.0 < need_y_max {
            warn(
                "BBB022",
                format!(
                    "visible_bounds {}x{} (offset y {}) may clip the model (needs width {}, y range {}..{}); export auto-expands these",
                    u_w, u_h, u_off, need_w, need_y_min, need_y_max
                ),
                "$.visible_bounds".to_string(),
                &mut issues,
            );
        }
    }
    issues
}

pub fn has_errors(issues: &[Issue]) -> bool {
    issues.iter().any(|i| i.level == "error")
}
