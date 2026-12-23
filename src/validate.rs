//! Model validation with stable issue codes (mirrors `validateModel` in
//! web/core.js). Errors block export in the UI/CLI; warnings are advisory.

use crate::model::{compute_bounds, resolve_face_uv, Model, FACES};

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

pub fn validate(model: &Model) -> Vec<Issue> {
    let mut issues: Vec<Issue> = Vec::new();
    let mut err = |code: &'static str, message: String, path: String, issues: &mut Vec<Issue>| {
        issues.push(Issue { level: "error", code, message, path });
    };
    let mut warn = |code: &'static str, message: String, path: String, issues: &mut Vec<Issue>| {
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
    if !["1.12.0", "1.14.0", "1.16.0"].contains(&model.format_version.as_str()) {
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
            if cube.size.iter().any(|s| !(s > 0.0)) {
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
                        if cube.per_face {
                            warn(
                                "BBB014",
                                format!("cube \"{}\" omits face \"{}\"; it will not be drawn", cube.name, FACES[face]),
                                format!("{}.uv.{}", cp, FACES[face]),
                                &mut issues,
                            );
                        }
                    }
                    Some((uv, uv_size)) => {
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
        if min.iter().any(|v| *v < -16.0) || max.iter().any(|v| *v > 32.0) {
            warn(
                "BBB021",
                format!(
                    "model bounds [{:.1}, {:.1}, {:.1}]..[{:.1}, {:.1}, {:.1}] extend well past a single block; parts may be clipped in-game",
                    min[0], min[1], min[2], max[0], max[1], max[2]
                ),
                "$.bones".to_string(),
                &mut issues,
            );
        }
        let w = (max[0] - min[0]).max(max[2] - min[2]);
        let need_w = w / 16.0;
        let need_h = (max[1] - min[1]) / 16.0;
        if model.visible_bounds_width < need_w || model.visible_bounds_height < need_h {
            warn(
                "BBB022",
                format!(
                    "visible_bounds {}x{} may clip the model (needs ~{:.2}x{:.2})",
                    model.visible_bounds_width, model.visible_bounds_height, need_w, need_h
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
