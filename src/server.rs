//! Secured local HTTP server: embedded editor UI + JSON API.
//!
//! Security model (see docs/ARCHITECTURE.md):
//! - Default bind is loopback (`127.0.0.1:8080`) — no token required there.
//! - Binding any non-loopback address (`0.0.0.0:8080`) requires a token:
//!   from `$BBB_TOKEN`, or one is generated and printed at startup. Every
//!   `/api/*` route except the unauthenticated `/api/health` probe then
//!   requires `Authorization: Bearer <token>` (or `X-BBB-Token`). The web UI
//!   accepts `?token=…` once and keeps it in sessionStorage.
//! - Only embedded assets are served (exact-match routing), so there is no
//!   filesystem path to traverse. Request bodies are capped at 8 MiB,
//!   headers at 64 KiB, only GET/POST are accepted, and responses carry a
//!   strict CSP plus `nosniff`/`Referrer-Policy` headers. No CORS headers
//!   are emitted: the API is same-origin only by design.

use crate::json::{self, Value};
use crate::model;
use crate::png;
use crate::render::{self, RenderOpts};
use crate::validate;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const INDEX_HTML: &str = include_str!("../web/index.html");
const APP_JS: &str = include_str!("../web/app.js");
const CORE_JS: &str = include_str!("../web/core.js");
const STYLE_CSS: &str = include_str!("../web/style.css");
const TEX_STONE: &[u8] = include_bytes!("../examples/textures/stone.png");
const TEX_PLANKS: &[u8] = include_bytes!("../examples/textures/planks.png");
const TEX_CRATE: &[u8] = include_bytes!("../examples/textures/crate.png");
// BBB-native plugins (plugins/<id>/<id>.js), embedded at compile time and
// served by exact-match route only — no filesystem path is ever taken
// from the request. See plugins/README.md (incl. the AI consent rule).
const PLUGIN_MANIFEST: &str = include_str!("../plugins/manifest.json");
const PLUGIN_BAKED_AMBIENT_OCCLUSION: &str = include_str!("../plugins/baked_ambient_occlusion/baked_ambient_occlusion.js");
const PLUGIN_BEDROCK_BLOCK_TRANSFORMS: &str = include_str!("../plugins/bedrock_block_transforms/bedrock_block_transforms.js");
const PLUGIN_BLOCK_MULTI_COLLISIONS: &str = include_str!("../plugins/block_multi_collisions/block_multi_collisions.js");
const PLUGIN_LET_THERE_BE_NOISE: &str = include_str!("../plugins/let_there_be_noise/let_there_be_noise.js");
const PLUGIN_MINECRAFT_BLOCK_WIZARD: &str = include_str!("../plugins/minecraft_block_wizard/minecraft_block_wizard.js");
const PLUGIN_OPTIMIZE: &str = include_str!("../plugins/optimize/optimize.js");
const PLUGIN_PALETTE_SWAP: &str = include_str!("../plugins/palette_swap/palette_swap.js");
const PLUGIN_PLASTER: &str = include_str!("../plugins/plaster/plaster.js");
const PLUGIN_QUICK_BOX_UV_LAYOUT: &str = include_str!("../plugins/quick_box_uv_layout/quick_box_uv_layout.js");
const PLUGIN_REPEAT_IT: &str = include_str!("../plugins/repeat_it/repeat_it.js");
const PLUGIN_REPEATING_TEXTURES: &str = include_str!("../plugins/repeating_textures/repeating_textures.js");
const PLUGIN_SHAPE_GENERATOR: &str = include_str!("../plugins/shape_generator/shape_generator.js");
const PLUGIN_SIMPLIFY: &str = include_str!("../plugins/simplify/simplify.js");
const PLUGIN_TEXTURE_STITCHER: &str = include_str!("../plugins/texture_stitcher/texture_stitcher.js");
const PLUGIN_TRUE_MIRROR: &str = include_str!("../plugins/true_mirror/true_mirror.js");

const MAX_BODY: usize = 8 * 1024 * 1024;
const MAX_HEADERS: usize = 64 * 1024;

const SECURITY_HEADERS: &[(&str, &str)] = &[
    (
        "Content-Security-Policy",
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    ),
    ("X-Content-Type-Options", "nosniff"),
    ("Referrer-Policy", "no-referrer"),
    ("X-Frame-Options", "DENY"),
];

pub fn is_loopback_host(host: &str) -> bool {
    matches!(host, "127.0.0.1" | "localhost" | "::1")
}

pub fn generate_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0x9E37_79B9_7F4A_7C15);
    let mut state = nanos ^ (std::process::id() as u64).rotate_left(23) ^ 0xA076_1D64_78BD_642F;
    let mut out = String::with_capacity(32);
    for _ in 0..32 {
        // xorshift64*
        state ^= state >> 12;
        state ^= state << 25;
        state ^= state >> 27;
        let v = state.wrapping_mul(0x2545_F491_4F6C_DD1D);
        out.push(char::from_digit((v >> 60) as u32 % 16, 16).unwrap());
    }
    out
}

fn resolve_token(host: &str) -> Option<String> {
    match std::env::var("BBB_TOKEN") {
        Ok(t) if !t.trim().is_empty() => Some(t.trim().to_string()),
        _ if !is_loopback_host(host) => Some(generate_token()),
        _ => None,
    }
}

fn token_matches(given: &str, expected: &str) -> bool {
    let (g, e) = (given.as_bytes(), expected.as_bytes());
    if g.len() != e.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for i in 0..g.len() {
        diff |= g[i] ^ e[i];
    }
    diff == 0
}

struct Request {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Request {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
    fn authorized(&self, token: &Option<String>) -> bool {
        match token {
            None => true,
            Some(t) => {
                let given = self
                    .header("authorization")
                    .and_then(|h| h.strip_prefix("Bearer "))
                    .or_else(|| self.header("x-bbb-token"))
                    .unwrap_or("");
                token_matches(given, t)
            }
        }
    }
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        405 => "Method Not Allowed",
        411 => "Length Required",
        413 => "Payload Too Large",
        431 => "Request Header Fields Too Large",
        500 => "Internal Server Error",
        _ => "Status",
    }
}

fn respond(stream: &mut TcpStream, status: u16, content_type: &str, body: &[u8]) {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n",
        status,
        reason(status),
        content_type,
        body.len()
    );
    for (k, v) in SECURITY_HEADERS {
        head.push_str(&format!("{}: {}\r\n", k, v));
    }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn respond_json(stream: &mut TcpStream, status: u16, value: &Value) {
    let body = json::stringify(value, false);
    respond(stream, status, "application/json", body.as_bytes());
}

fn respond_error(stream: &mut TcpStream, status: u16, message: &str) {
    respond_json(
        stream,
        status,
        &json::obj(vec![("error", Value::Str(message.to_string()))]),
    );
}

fn read_request(stream: &mut TcpStream) -> Result<Request, (u16, String)> {
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    // Read headers first.
    let header_end;
    loop {
        if let Some(pos) = find_subsequence(&buf, b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
        if buf.len() > MAX_HEADERS {
            return Err((431, "request headers too large".to_string()));
        }
        let n = stream.read(&mut chunk).map_err(|e| (400, e.to_string()))?;
        if n == 0 {
            return Err((400, "empty request".to_string()));
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let header_text = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = header_text.lines();
    let first = lines.next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let raw_path = parts.next().unwrap_or("/").to_string();
    let path = raw_path.split('?').next().unwrap_or("/").to_string();
    let mut headers: Vec<(String, String)> = Vec::new();
    for line in lines {
        if let Some(colon) = line.find(':') {
            headers.push((line[..colon].trim().to_string(), line[colon + 1..].trim().to_string()));
        }
    }
    let mut body: Vec<u8> = buf[header_end..].to_vec();
    if method == "POST" {
        let len_hdr = headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
            .map(|(_, v)| v.clone());
        let len: usize = match len_hdr {
            Some(v) => v.parse().map_err(|_| (400, "invalid Content-Length".to_string()))?,
            None => return Err((411, "POST requires Content-Length".to_string())),
        };
        if len > MAX_BODY {
            return Err((413, "request body too large".to_string()));
        }
        while body.len() < len {
            let n = stream.read(&mut chunk).map_err(|e| (400, e.to_string()))?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&chunk[..n]);
            if body.len() > MAX_BODY {
                return Err((413, "request body too large".to_string()));
            }
        }
        body.truncate(len);
    }
    Ok(Request { method, path, headers, body })
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn parse_model_body(req: &Request) -> Result<model::Model, String> {
    let text = std::str::from_utf8(&req.body).map_err(|_| "body is not UTF-8".to_string())?;
    let payload = json::parse(text).map_err(|e| e.to_string())?;
    let model_v = payload.get("model").ok_or("missing \"model\" in body")?;
    Ok(model::from_editor_value(model_v))
}

fn handle_api(stream: &mut TcpStream, req: &Request, token: &Option<String>) {
    if req.path == "/api/health" {
        return respond_json(
            stream,
            200,
            &json::obj(vec![
                ("ok", Value::Bool(true)),
                ("service", Value::Str("bbb".to_string())),
                ("version", Value::Str(env!("CARGO_PKG_VERSION").to_string())),
            ]),
        );
    }
    if !req.authorized(token) {
        return respond_error(stream, 401, "unauthorized: send Authorization: Bearer <BBB_TOKEN>");
    }
    match req.path.as_str() {
        "/api/examples" => {
            if req.method != "GET" {
                return respond_error(stream, 405, "method not allowed");
            }
            let names: Vec<Value> = model::preset_names().iter().map(|n| Value::Str(n.to_string())).collect();
            let examples: Vec<Value> = model::preset_names()
                .iter()
                .filter_map(|n| model::preset(n))
                .map(|m| model::export_geometry(&m, None))
                .collect();
            respond_json(
                stream,
                200,
                &json::obj(vec![
                    ("presets", Value::Arr(names)),
                    ("examples", Value::Arr(examples)),
                ]),
            );
        }
        "/api/plugins" => {
            if req.method != "GET" {
                return respond_error(stream, 405, "method not allowed");
            }
            respond(stream, 200, "application/json", PLUGIN_MANIFEST.as_bytes());
        }
        "/api/validate" | "/api/export" | "/api/normalize" | "/api/render" | "/api/addon" => {
            if req.method != "POST" {
                return respond_error(stream, 405, "method not allowed");
            }
            let model_v = match parse_model_body(req) {
                Ok(m) => m,
                Err(e) => return respond_error(stream, 400, &e),
            };
            // Re-parse payload for per-route options.
            let text = std::str::from_utf8(&req.body).unwrap_or("");
            let payload = json::parse(text).unwrap_or(Value::Null);
            match req.path.as_str() {
                "/api/validate" => {
                    let issues: Vec<Value> = validate::validate(&model_v).iter().map(|i| i.to_json()).collect();
                    respond_json(
                        stream,
                        200,
                        &json::obj(vec![
                            ("issues", Value::Arr(issues)),
                            ("summary", model::model_summary_value(&model_v)),
                        ]),
                    );
                }
                "/api/export" => {
                    let fv = payload.get("format_version").and_then(|v| v.as_str());
                    let tex = payload.get("texture").and_then(|v| v.as_str());
                    let sound = payload.get("sound").and_then(|v| v.as_str());
                    let display = payload.get("displayName").and_then(|v| v.as_str());
                    let ns = payload.get("namespace").and_then(|v| v.as_str());
                    let (blocks, blockdef, lang, voxel) = match model::export_snippets(&model_v, tex, sound, display, ns) {
                        Ok(v) => v,
                        Err(e) => return respond_error(stream, 400, &e),
                    };
                    respond_json(
                        stream,
                        200,
                        &json::obj(vec![
                            ("geometry", model::export_geometry(&model_v, fv)),
                            ("blocks_json_entry", blocks),
                            ("block_definition", blockdef),
                            ("lang_entry", Value::Str(lang)),
                            ("voxel_shape", voxel),
                            (
                                "recipe",
                                model::recipe_snippet(&model_v, ns).ok().flatten().unwrap_or(Value::Null),
                            ),
                        ]),
                    );
                }
                "/api/normalize" => {
                    // Round-trip through Bedrock export+import for a canonical model.
                    let geo = model::export_geometry(&model_v, None);
                    let mut normalized = match model::import_geometry(&geo) {
                        Ok(m) => m,
                        Err(e) => return respond_error(stream, 400, &e),
                    };
                    normalized.namespace = model_v.namespace.clone();
                    normalized.block_props = model_v.block_props.clone();
                    respond_json(
                        stream,
                        200,
                        &json::obj(vec![("model", model::to_editor_value(&normalized))]),
                    );
                }
                "/api/addon" => {
                    let tex = payload.get("texture").and_then(|v| v.as_str());
                    let sound = payload.get("sound").and_then(|v| v.as_str());
                    let display = payload.get("displayName").and_then(|v| v.as_str());
                    let ns = payload.get("namespace").and_then(|v| v.as_str());
                    let version_n = payload.get("pack_version").and_then(|v| v.as_num()).map(|n| n as u32).unwrap_or(1);
                    let texture_png: Option<Vec<u8>> = match payload.get("texture_png_b64").and_then(|v| v.as_str()) {
                        Some(b64) => match crate::base64::decode(b64) {
                            Ok(b) => Some(b),
                            Err(e) => return respond_error(stream, 400, &e),
                        },
                        None => None,
                    };
                    match model::build_addon(&model_v, tex, sound, display, ns, texture_png.as_deref(), [0, 0, version_n]) {
                        Ok(bytes) => respond(stream, 200, "application/octet-stream", &bytes),
                        Err(e) => respond_error(stream, 400, &e),
                    }
                }
                _ => {
                    // /api/render
                    let cube_count: usize = model_v.bones.iter().map(|b| b.cubes.len()).sum();
                    if cube_count > render::MAX_RENDER_CUBES {
                        return respond_error(
                            stream,
                            413,
                            &format!(
                                "model has {} cubes; render limit is {} cubes",
                                cube_count,
                                render::MAX_RENDER_CUBES
                            ),
                        );
                    }
                    let size = payload
                        .get("size")
                        .and_then(|v| v.as_num())
                        .map(|n| (n as i64).clamp(16, 1024) as u32)
                        .unwrap_or(256);
                    let yaw = payload.get("yaw").and_then(|v| v.as_num()).unwrap_or(45.0);
                    let pitch = payload.get("pitch").and_then(|v| v.as_num()).unwrap_or(35.264);
                    let texture = match payload.get("texture") {
                        Some(t) if !t.is_null() => {
                            let w = t.get("width").and_then(|v| v.as_num()).unwrap_or(0.0) as u32;
                            let h = t.get("height").and_then(|v| v.as_num()).unwrap_or(0.0) as u32;
                            let b64 = t.get("data_b64").and_then(|v| v.as_str()).unwrap_or("");
                            match crate::base64::decode(b64) {
                                Ok(data) if w > 0 && h > 0 && (w as usize).checked_mul(h as usize).map(|n| n * 4).unwrap_or(usize::MAX) <= data.len() => {
                                    Some(png::Image { width: w, height: h, data })
                                }
                                _ => None,
                            }
                        }
                        _ => None,
                    };
                    let img = render::render_pixels(
                        &model_v,
                        texture.as_ref(),
                        &RenderOpts { size, yaw, pitch, background: [0, 0, 0, 0] },
                    );
                    let png_bytes = png::encode(&img);
                    respond_json(
                        stream,
                        200,
                        &json::obj(vec![
                            ("png_b64", Value::Str(crate::base64::encode(&png_bytes))),
                            ("width", Value::Num(size as f64)),
                            ("height", Value::Num(size as f64)),
                        ]),
                    );
                }
            }
        }
        _ => respond_error(stream, 404, "unknown api route"),
    }
}

fn handle(stream: &mut TcpStream, token: &Option<String>) {
    let req = match read_request(stream) {
        Ok(r) => r,
        Err((status, msg)) => return respond_error(stream, status, &msg),
    };
    if req.path.starts_with("/api/") {
        return handle_api(stream, &req, token);
    }
    if req.method != "GET" && req.method != "HEAD" {
        return respond_error(stream, 405, "method not allowed");
    }
    let (content_type, body): (&str, &[u8]) = match req.path.as_str() {
        "/" | "/index.html" => ("text/html; charset=utf-8", INDEX_HTML.as_bytes()),
        "/app.js" | "/core.js" => ("text/javascript; charset=utf-8", if req.path == "/app.js" { APP_JS.as_bytes() } else { CORE_JS.as_bytes() }),
        "/style.css" => ("text/css; charset=utf-8", STYLE_CSS.as_bytes()),
        "/examples/textures/stone.png" => ("image/png", TEX_STONE),
        "/examples/textures/planks.png" => ("image/png", TEX_PLANKS),
        "/examples/textures/crate.png" => ("image/png", TEX_CRATE),
        "/plugins/manifest.json" => ("application/json", PLUGIN_MANIFEST.as_bytes()),
        "/plugins/baked_ambient_occlusion/baked_ambient_occlusion.js" => ("text/javascript; charset=utf-8", PLUGIN_BAKED_AMBIENT_OCCLUSION.as_bytes()),
        "/plugins/bedrock_block_transforms/bedrock_block_transforms.js" => ("text/javascript; charset=utf-8", PLUGIN_BEDROCK_BLOCK_TRANSFORMS.as_bytes()),
        "/plugins/block_multi_collisions/block_multi_collisions.js" => ("text/javascript; charset=utf-8", PLUGIN_BLOCK_MULTI_COLLISIONS.as_bytes()),
        "/plugins/let_there_be_noise/let_there_be_noise.js" => ("text/javascript; charset=utf-8", PLUGIN_LET_THERE_BE_NOISE.as_bytes()),
        "/plugins/minecraft_block_wizard/minecraft_block_wizard.js" => ("text/javascript; charset=utf-8", PLUGIN_MINECRAFT_BLOCK_WIZARD.as_bytes()),
        "/plugins/optimize/optimize.js" => ("text/javascript; charset=utf-8", PLUGIN_OPTIMIZE.as_bytes()),
        "/plugins/palette_swap/palette_swap.js" => ("text/javascript; charset=utf-8", PLUGIN_PALETTE_SWAP.as_bytes()),
        "/plugins/plaster/plaster.js" => ("text/javascript; charset=utf-8", PLUGIN_PLASTER.as_bytes()),
        "/plugins/quick_box_uv_layout/quick_box_uv_layout.js" => ("text/javascript; charset=utf-8", PLUGIN_QUICK_BOX_UV_LAYOUT.as_bytes()),
        "/plugins/repeat_it/repeat_it.js" => ("text/javascript; charset=utf-8", PLUGIN_REPEAT_IT.as_bytes()),
        "/plugins/repeating_textures/repeating_textures.js" => ("text/javascript; charset=utf-8", PLUGIN_REPEATING_TEXTURES.as_bytes()),
        "/plugins/shape_generator/shape_generator.js" => ("text/javascript; charset=utf-8", PLUGIN_SHAPE_GENERATOR.as_bytes()),
        "/plugins/simplify/simplify.js" => ("text/javascript; charset=utf-8", PLUGIN_SIMPLIFY.as_bytes()),
        "/plugins/texture_stitcher/texture_stitcher.js" => ("text/javascript; charset=utf-8", PLUGIN_TEXTURE_STITCHER.as_bytes()),
        "/plugins/true_mirror/true_mirror.js" => ("text/javascript; charset=utf-8", PLUGIN_TRUE_MIRROR.as_bytes()),
        _ => return respond_error(stream, 404, "not found"),
    };
    if req.method == "HEAD" {
        // respond() writes the body too; for HEAD send headers only via empty body trick:
        let mut head = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n",
            content_type,
            body.len()
        );
        for (k, v) in SECURITY_HEADERS {
            head.push_str(&format!("{}: {}\r\n", k, v));
        }
        head.push_str("\r\n");
        let _ = stream.write_all(head.as_bytes());
        let _ = stream.flush();
        return;
    }
    respond(stream, 200, content_type, body);
}

pub fn serve(bind: &str) -> Result<(), String> {
    let (host, port) = parse_bind(bind)?;
    let token = resolve_token(&host);
    let listener = TcpListener::bind((host.as_str(), port)).map_err(|e| format!("cannot bind {}: {}", bind, e))?;
    let loopback = is_loopback_host(&host);
    println!("bbb serve listening on http://{}:{}", host, port);
    if loopback {
        println!("  bind is loopback-only; no API token required (set BBB_TOKEN to require one anyway)");
    } else {
        println!("  WARNING: bound to a non-loopback address — API token authentication is ENABLED");
        if let Some(t) = &token {
            println!("  token: {}", t);
            println!("  open the UI once with ?token={} appended to the URL, or send header: Authorization: Bearer <token>", t);
        }
    }
    println!("  press Ctrl+C to stop");
    for stream in listener.incoming() {
        match stream {
            Ok(mut s) => {
                let _ = s.set_read_timeout(Some(Duration::from_secs(10)));
                let token_clone = token.clone();
                std::thread::spawn(move || handle(&mut s, &token_clone));
            }
            Err(e) => eprintln!("accept error: {}", e),
        }
    }
    Ok(())
}

fn parse_bind(bind: &str) -> Result<(String, u16), String> {
    // Supports "127.0.0.1:8080", "0.0.0.0:8080", "localhost:8080", ":8080", "[::1]:8080"
    if let Some(rest) = bind.strip_prefix('[') {
        if let Some(end) = rest.find(']') {
            let host = rest[..end].to_string();
            let port_str = rest[end + 1..].strip_prefix(':').unwrap_or("8080");
            return Ok((host, port_str.parse().map_err(|_| "invalid port".to_string())?));
        }
        return Err(format!("invalid bind address: {}", bind));
    }
    match bind.rfind(':') {
        Some(idx) => {
            let host = if idx == 0 { "127.0.0.1".to_string() } else { bind[..idx].to_string() };
            let port: u16 = bind[idx + 1..].parse().map_err(|_| "invalid port".to_string())?;
            Ok((host, port))
        }
        None => Ok((bind.to_string(), 8080)),
    }
}
