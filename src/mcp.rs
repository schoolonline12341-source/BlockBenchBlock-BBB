//! `bbb mcp` — newline-delimited JSON-RPC 2.0 over stdio, MCP-shaped.
//!
//! Implements `initialize`, `ping`, `tools/list` and `tools/call` for the
//! headless tools (validate/info/export/render) so agents can drive the same
//! core the CLI and HTTP server use, without any network listener.

use crate::json::{self, Value};
use crate::model;
use crate::png;
use crate::render::{self, RenderOpts};
use crate::validate;
use std::io::{BufRead, Write};

const PLUGIN_MANIFEST: &str = include_str!("../plugins/manifest.json");

fn model_from_any(v: &Value) -> Result<model::Model, String> {
    if v.get("minecraft:geometry").is_some() {
        model::import_geometry(v)
    } else if v.get("bones").is_some() {
        Ok(model::from_editor_value(v))
    } else {
        Err("model must be an editor model (with \"bones\") or a Bedrock geometry file (with \"minecraft:geometry\")".to_string())
    }
}

fn tool_schemas() -> Value {
    let schema = |desc: &str| {
        json::obj(vec![
            ("type", Value::Str("object".to_string())),
            ("description", Value::Str(desc.to_string())),
            (
                "properties",
                json::obj(vec![(
                    "model",
                    json::obj(vec![(
                        "description",
                        Value::Str("Editor model JSON or Bedrock .geo.json contents".to_string()),
                    )]),
                )]),
            ),
            ("required", Value::Arr(vec![Value::Str("model".to_string())])),
        ])
    };
    Value::Arr(vec![
        json::obj(vec![
            ("name", Value::Str("bbb_validate".to_string())),
            ("description", Value::Str("Validate a Bedrock block model; returns coded issues".to_string())),
            ("inputSchema", schema("Validate model")),
        ]),
        json::obj(vec![
            ("name", Value::Str("bbb_info".to_string())),
            ("description", Value::Str("Summarize a Bedrock block model (bones, cubes, faces, bounds)".to_string())),
            ("inputSchema", schema("Summarize model")),
        ]),
        json::obj(vec![
            ("name", Value::Str("bbb_export".to_string())),
            ("description", Value::Str("Export normalized Bedrock geometry + blocks.json/block-definition/lang snippets".to_string())),
            ("inputSchema", schema("Export model")),
        ]),
        json::obj(vec![
            ("name", Value::Str("bbb_render".to_string())),
            ("description", Value::Str("Render a PNG preview (base64) of the model. Optional: texture {width,height,data_b64} RGBA, size, yaw, pitch".to_string())),
            ("inputSchema", schema("Render model")),
        ]),
        json::obj(vec![
            ("name", Value::Str("bbb_plugin_list".to_string())),
            ("description", Value::Str("List BBB-native plugins (plugins/) and their actions with params. Read-only discovery: running a plugin is done via the editor Plugins menu or `node plugins/run.mjs run <id> <action> --consent ...`, and an AI must never run one without the local user/requester's consent (plugins/README.md)".to_string())),
            ("inputSchema", json::obj(vec![
                ("type", Value::Str("object".to_string())),
                ("description", Value::Str("No arguments".to_string())),
                ("properties", json::obj(vec![])),
            ])),
        ]),
    ])
}

fn call_tool(name: &str, args: &Value) -> Result<Value, String> {
    if name == "bbb_plugin_list" {
        // Read-only discovery (no model, no plugin execution).
        return json::parse(PLUGIN_MANIFEST).map_err(|e| format!("embedded plugin manifest does not parse: {}", e));
    }
    let model_v = args.get("model").ok_or("missing argument \"model\"")?;
    let model = model_from_any(model_v)?;
    match name {
        "bbb_validate" => {
            let issues: Vec<Value> = validate::validate(&model).iter().map(|i| i.to_json()).collect();
            Ok(json::obj(vec![
                ("issues", Value::Arr(issues)),
                ("summary", model::model_summary_value(&model)),
            ]))
        }
        "bbb_info" => Ok(model::model_summary_value(&model)),
        "bbb_export" => {
            let fv = args.get("format_version").and_then(|v| v.as_str());
            let ns = args.get("namespace").and_then(|v| v.as_str());
            let (blocks, blockdef, lang, voxel) = model::export_snippets(&model, None, None, None, ns)?;
            Ok(json::obj(vec![
                ("geometry", model::export_geometry(&model, fv)),
                ("blocks_json_entry", blocks),
                ("block_definition", blockdef),
                ("lang_entry", Value::Str(lang)),
                ("voxel_shape", voxel),
                ("recipe", model::recipe_snippet(&model, ns)?.unwrap_or(Value::Null)),
            ]))
        }
        "bbb_render" => {
            let size = args
                .get("size")
                .and_then(|v| v.as_num())
                .map(|n| (n as i64).clamp(16, 1024) as u32)
                .unwrap_or(256);
            let yaw = args.get("yaw").and_then(|v| v.as_num()).unwrap_or(45.0);
            let pitch = args.get("pitch").and_then(|v| v.as_num()).unwrap_or(35.264);
            let texture = match args.get("texture") {
                Some(t) if !t.is_null() => {
                    let w = t.get("width").and_then(|v| v.as_num()).unwrap_or(0.0) as u32;
                    let h = t.get("height").and_then(|v| v.as_num()).unwrap_or(0.0) as u32;
                    let b64 = t.get("data_b64").and_then(|v| v.as_str()).unwrap_or("");
                    let data = crate::base64::decode(b64)?;
                    if w == 0 || h == 0 || (w as usize).checked_mul(h as usize).map(|n| n * 4).unwrap_or(usize::MAX) > data.len() {
                        return Err("texture data_b64 does not match width/height".to_string());
                    }
                    Some(png::Image { width: w, height: h, data })
                }
                _ => None,
            };
            let cube_count: usize = model.bones.iter().map(|b| b.cubes.len()).sum();
            if cube_count > render::MAX_RENDER_CUBES {
                return Err(format!(
                    "model has {} cubes; render limit is {} cubes",
                    cube_count,
                    render::MAX_RENDER_CUBES
                ));
            }
            let img = render::render_pixels(&model, texture.as_ref(), &RenderOpts { size, yaw, pitch, background: [0, 0, 0, 0] });
            Ok(json::obj(vec![
                ("png_b64", Value::Str(crate::base64::encode(&png::encode(&img)))),
                ("width", Value::Num(size as f64)),
                ("height", Value::Num(size as f64)),
            ]))
        }
        other => Err(format!("unknown tool \"{}\"", other)),
    }
}

fn handle(line: &str) -> Option<String> {
    let req = json::parse(line).ok()?;
    let method = req.get("method").and_then(|v| v.as_str())?.to_string();
    let id = req.get("id").cloned();
    if id.is_none() {
        return None; // notification (e.g. notifications/initialized)
    }
    let result: Result<Value, (i64, String)> = match method.as_str() {
        "initialize" => Ok(json::obj(vec![
            ("protocolVersion", Value::Str("2024-11-05".to_string())),
            (
                "serverInfo",
                json::obj(vec![
                    ("name", Value::Str("bbb".to_string())),
                    ("version", Value::Str(env!("CARGO_PKG_VERSION").to_string())),
                ]),
            ),
            ("capabilities", json::obj(vec![("tools", json::obj(vec![]))])),
        ])),
        "ping" => Ok(json::obj(vec![])),
        "tools/list" => Ok(json::obj(vec![("tools", tool_schemas())])),
        "tools/call" => {
            let name = req
                .get("params")
                .and_then(|p| p.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let args = req.get("params").and_then(|p| p.get("arguments")).cloned().unwrap_or(Value::Null);
            match call_tool(&name, &args) {
                Ok(v) => Ok(json::obj(vec![(
                    "content",
                    Value::Arr(vec![json::obj(vec![
                        ("type", Value::Str("text".to_string())),
                        ("text", Value::Str(json::stringify(&v, false))),
                    ])]),
                )])),
                Err(e) => Err((-32602, e)),
            }
        }
        _ => Err((-32601, format!("method not found: {}", method))),
    };
    let response = match result {
        Ok(result) => json::obj(vec![
            ("jsonrpc", Value::Str("2.0".to_string())),
            ("id", id.unwrap()),
            ("result", result),
        ]),
        Err((code, message)) => json::obj(vec![
            ("jsonrpc", Value::Str("2.0".to_string())),
            ("id", id.unwrap()),
            (
                "error",
                json::obj(vec![
                    ("code", Value::Num(code as f64)),
                    ("message", Value::Str(message)),
                ]),
            ),
        ]),
    };
    Some(json::stringify(&response, false))
}

pub fn serve_stdio() -> Result<(), String> {
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let line = line.map_err(|e| e.to_string())?;
        if line.trim().is_empty() {
            continue;
        }
        if let Some(resp) = handle(&line) {
            writeln!(stdout, "{}", resp).map_err(|e| e.to_string())?;
            stdout.flush().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
