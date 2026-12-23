//! bbb — headless Blockbench-style core for Minecraft Bedrock blocks.
//!
//! Commands: new / validate / info / export / render / serve / mcp.
//! Exit codes: 0 ok, 1 validation errors (or export refused), 2 usage/IO.

mod base64;
mod json;
mod mcp;
mod model;
mod png;
mod render;
mod server;
mod validate;
mod zip;

use json::Value;
use std::path::Path;

const HELP: &str = r#"bbb — headless editor core for Minecraft Bedrock blocks (format 1.12.0)

USAGE:
  bbb <command> [options]

COMMANDS:
  new <path.geo.json> [--preset full|slab|pillar|stairs|crate|cross] [--project]
      Write a new Bedrock geometry file from a preset. --project writes a
      .bbb.json project instead, preserving block props such as the cross
      preset's alpha_test render method (geometry files cannot store it).
  validate <path.geo.json> [--json]
      Validate a geometry/editor model. Exit 1 on errors.
  info <path.geo.json> [--json]
      Print bones/cubes/faces/bounds summary.
  export <path.geo.json> [--out DIR] [--format-version 1.12.0] [--namespace NS]
      Write <name>.geo.json, <name>.blocks.json, <name>.block.json, en_US.lang, <name>.voxel.json.
  pack <path.geo.json> [--out DIR] [--texture-png tex.png] [--namespace NS] [--pack-version N]
      [--render-method opaque|alpha_test|...]
      Write a complete <name>.mcaddon (behavior + resource packs) ready to import.
      --render-method overrides the material render method (for .geo.json
      inputs, which cannot store block props).
  render <path.geo.json> [--texture tex.png] [--out preview.png]
         [--size 512] [--yaw 45] [--pitch 35.264]
      Render a textured isometric PNG preview (pure-Rust rasterizer).
  serve [--bind 127.0.0.1:8080]
      Run the editor UI + JSON API. Default loopback has no token; any
      non-loopback bind requires $BBB_TOKEN (or generates and prints one).
  plugin list [--json]
      List the BBB-native plugins in plugins/ (embedded manifest).
      Running a plugin is done via the editor Plugins menu or
      `node plugins/run.mjs run <id> <action> --consent ...` — an AI
      must never run one without the requester's consent (plugins/README.md).
  mcp
      JSON-RPC/MCP-shaped tools over stdio (bbb_validate, bbb_info,
      bbb_export, bbb_render, bbb_plugin_list) for coding agents.
  version | --help

EXAMPLES:
  bbb new examples/textures/../my_block.geo.json --preset crate
  bbb validate my_block.geo.json --json
  bbb render my_block.geo.json --texture textures/stone.png --size 512
  bbb serve --bind 127.0.0.1:8080
"#;

fn main() {
    std::process::exit(run(&std::env::args().skip(1).collect::<Vec<_>>()));
}

fn flag<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    let prefix = format!("{}=", name);
    let mut i = 0;
    while i < args.len() {
        if let Some(v) = args[i].strip_prefix(&prefix) {
            return Some(v);
        }
        if args[i] == name {
            return args.get(i + 1).map(|s| s.as_str());
        }
        i += 1;
    }
    None
}

/// Reject flags the command does not know, instead of silently
/// ignoring typos like `--fromat-version` (deep test). Supports both
/// `--flag value` and `--flag=value` forms for value flags.
fn unknown_flag(args: &[String], value_flags: &[&str], bool_flags: &[&str]) -> Option<String> {
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if a.starts_with("--") {
            let (full, has_eq) = match a.find('=') {
                Some(p) => (&a[..p], true),
                None => (a.as_str(), false),
            };
            if value_flags.contains(&full) {
                if !has_eq {
                    i += 1; // skip the flag's value
                }
            } else if bool_flags.contains(&full) {
                if has_eq {
                    return Some(format!("flag {} takes no value", full));
                }
            } else {
                return Some(format!("unknown flag {}", full));
            }
        }
        i += 1;
    }
    None
}

fn positional<'a>(args: &'a [String], skip_flags_with_values: &[&str]) -> Option<&'a str> {
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if skip_flags_with_values.contains(&a.as_str()) {
            i += 2;
            continue;
        }
        if a.starts_with("--") {
            i += 1;
            continue;
        }
        return Some(a.as_str());
    }
    None
}

fn model_from_any(v: &Value) -> Result<model::Model, String> {
    if v.get("app").and_then(|x| x.as_str()) == Some("bbb-project") {
        model::import_project(v).map(|(m, _, _)| m)
    } else if v.get("minecraft:geometry").is_some() {
        model::import_geometry(v)
    } else if v.get("bones").is_some() {
        Ok(model::from_editor_value(v))
    } else {
        Err("expected a Bedrock geometry file (\"minecraft:geometry\"), a BBB project file, or an editor model (\"bones\")".to_string())
    }
}

fn load_model(path: &str) -> Result<model::Model, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("cannot read {}: {}", path, e))?;
    let v = json::parse(&text).map_err(|e| format!("{}: invalid JSON: {}", path, e))?;
    let model = model_from_any(&v).map_err(|e| format!("{}: {}", path, e))?;
    for w in &model.import_warnings {
        eprintln!("warning: {}: {}", path, w);
    }
    Ok(model)
}

fn run(args: &[String]) -> i32 {
    if args.is_empty() || args[0] == "--help" || args[0] == "-h" || args[0] == "help" {
        if args.is_empty() {
            eprint!("{}", HELP);
            return 2;
        }
        print!("{}", HELP);
        return 0;
    }
    match args[0].as_str() {
        "version" | "--version" | "-V" => {
            println!("bbb {}", env!("CARGO_PKG_VERSION"));
            0
        }
        "new" => cmd_new(&args[1..]),
        "validate" => cmd_validate(&args[1..]),
        "info" => cmd_info(&args[1..]),
        "export" => cmd_export(&args[1..]),
        "pack" => cmd_pack(&args[1..]),
        "render" => cmd_render(&args[1..]),
        "plugin" => cmd_plugin(&args[1..]),
        "serve" => {
            if let Some(e) = unknown_flag(&args[1..], &["--bind"], &[]) {
                eprintln!("bbb serve: {}", e);
                2
            } else {
                match server::serve(flag(&args[1..], "--bind").unwrap_or("127.0.0.1:8080")) {
                    Ok(()) => 0,
                    Err(e) => {
                        eprintln!("bbb serve: {}", e);
                        2
                    }
                }
            }
        }
        "mcp" => match mcp::serve_stdio() {
            Ok(()) => 0,
            Err(e) => {
                eprintln!("bbb mcp: {}", e);
                2
            }
        },
        other => {
            eprintln!("bbb: unknown command \"{}\"\n\n{}", other, HELP);
            2
        }
    }
}

const PLUGIN_MANIFEST: &str = include_str!("../plugins/manifest.json");

fn cmd_plugin(args: &[String]) -> i32 {
    // Read-only discovery only. Executing plugins happens in the editor
    // (Plugins menu) or via `node plugins/run.mjs run ... --consent`;
    // the Rust binary deliberately does not execute plugin JS, and an
    // AI must never run a plugin without the requester's consent.
    if args.first().map(|s| s.as_str()) != Some("list") {
        eprintln!("usage: bbb plugin list [--json]");
        return 2;
    }
    if let Some(e) = unknown_flag(&args[1..], &[], &["--json"]) {
        eprintln!("bbb plugin list: {}", e);
        return 2;
    }
    if args.iter().any(|a| a == "--json") {
        println!("{}", PLUGIN_MANIFEST.trim_end());
        return 0;
    }
    let man = match json::parse(PLUGIN_MANIFEST) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("bbb plugin: embedded manifest does not parse: {}", e);
            return 2;
        }
    };
    let plugins = man.get("plugins").and_then(|v| v.as_arr());
    match plugins {
        Some(list) => {
            for p in list {
                println!(
                    "{} — {} [{}]",
                    p.get("id").and_then(|v| v.as_str()).unwrap_or("?"),
                    p.get("title").and_then(|v| v.as_str()).unwrap_or("?"),
                    p.get("group").and_then(|v| v.as_str()).unwrap_or("?")
                );
                if let Some(actions) = p.get("actions").and_then(|v| v.as_arr()) {
                    for a in actions {
                        println!(
                            "  {} ({}): {}",
                            a.get("id").and_then(|v| v.as_str()).unwrap_or("?"),
                            a.get("kind").and_then(|v| v.as_str()).unwrap_or("?"),
                            a.get("title").and_then(|v| v.as_str()).unwrap_or("?")
                        );
                    }
                }
            }
            0
        }
        None => {
            eprintln!("bbb plugin: embedded manifest has no plugins array");
            2
        }
    }
}

fn cmd_new(args: &[String]) -> i32 {
    if let Some(e) = unknown_flag(args, &["--preset"], &["--project"]) {
        eprintln!("bbb new: {}", e);
        return 2;
    }
    let path = match positional(args, &["--preset"]) {
        Some(p) => p.to_string(),
        None => {
            eprintln!("usage: bbb new <path.geo.json> [--preset NAME] [--project]");
            return 2;
        }
    };
    let preset_name = flag(args, "--preset").unwrap_or("full");
    let project = args.iter().any(|a| a == "--project");
    let m = match model::preset(preset_name) {
        Some(m) => m,
        None => {
            eprintln!(
                "bbb new: unknown preset \"{}\" (try: {})",
                preset_name,
                model::preset_names().join(", ")
            );
            return 2;
        }
    };
    // A .geo.json cannot store block props: the cross preset's alpha_test
    // render method (like recipe/collision settings) only survives in a
    // .bbb.json project file. Default stays .geo.json for compatibility.
    let text = if project {
        json::stringify(&model::make_project(&m, None, 1.0), true) + "\n"
    } else {
        json::stringify(&model::export_geometry(&m, None), true) + "\n"
    };
    match std::fs::write(&path, text) {
        Ok(()) => {
            println!("created {} from preset \"{}\" ({})", path, preset_name, m.identifier);
            if !project && m.block_props.render_method != "opaque" {
                println!(
                    "note: .geo.json cannot store render_method \"{}\"; \
                     use --project here or `bbb pack --render-method {}`",
                    m.block_props.render_method, m.block_props.render_method
                );
            }
            0
        }
        Err(e) => {
            eprintln!("bbb new: cannot write {}: {}", path, e);
            2
        }
    }
}

fn cmd_validate(args: &[String]) -> i32 {
    if let Some(e) = unknown_flag(args, &[], &["--json"]) {
        eprintln!("bbb validate: {}", e);
        return 2;
    }
    let path = match positional(args, &[]) {
        Some(p) => p.to_string(),
        None => {
            eprintln!("usage: bbb validate <path.geo.json> [--json]");
            return 2;
        }
    };
    let m = match load_model(&path) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("bbb validate: {}", e);
            return 2;
        }
    };
    let issues = validate::validate(&m);
    let as_json = args.iter().any(|a| a == "--json");
    if as_json {
        let v = json::obj(vec![
            ("issues", Value::Arr(issues.iter().map(|i| i.to_json()).collect())),
            ("summary", model::model_summary_value(&m)),
        ]);
        println!("{}", json::stringify(&v, true));
    } else if issues.is_empty() {
        println!("{}: OK (no issues)", path);
    } else {
        for i in &issues {
            println!("{} {} [{}] {}", i.level.to_uppercase(), i.code, i.path, i.message);
        }
        let errors = issues.iter().filter(|i| i.level == "error").count();
        let warnings = issues.iter().filter(|i| i.level == "warning").count();
        println!("{}: {} error(s), {} warning(s)", path, errors, warnings);
    }
    if validate::has_errors(&issues) {
        1
    } else {
        0
    }
}

fn cmd_info(args: &[String]) -> i32 {
    if let Some(e) = unknown_flag(args, &[], &["--json"]) {
        eprintln!("bbb info: {}", e);
        return 2;
    }
    let path = match positional(args, &[]) {
        Some(p) => p.to_string(),
        None => {
            eprintln!("usage: bbb info <path.geo.json> [--json]");
            return 2;
        }
    };
    let m = match load_model(&path) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("bbb info: {}", e);
            return 2;
        }
    };
    if args.iter().any(|a| a == "--json") {
        println!("{}", json::stringify(&model::model_summary_value(&m), true));
        return 0;
    }
    print_summary(&m);
    0
}

fn print_summary(m: &model::Model) {
    let cubes: usize = m.bones.iter().map(|b| b.cubes.len()).sum();
    println!("identifier      {}", m.identifier);
    println!("format_version  {}", m.format_version);
    println!("texture         {}x{}", m.texture_width, m.texture_height);
    println!("bones           {}", m.bones.len());
    println!("cubes           {}", cubes);
    println!("faces           {}", model::collect_faces(m).len());
    match model::compute_bounds(m) {
        Some((min, max)) => println!(
            "bounds          [{}, {}, {}] .. [{}, {}, {}]",
            fmt(min[0]), fmt(min[1]), fmt(min[2]), fmt(max[0]), fmt(max[1]), fmt(max[2])
        ),
        None => println!("bounds          (empty)"),
    }
    for b in &m.bones {
        let parent = b.parent.as_deref().unwrap_or("-");
        println!("  bone {} (parent {}, {} cube(s))", b.name, parent, b.cubes.len());
    }
}

fn fmt(n: f64) -> String {
    if n == n.trunc() && n.abs() < 1e15 {
        format!("{}", n as i64)
    } else {
        format!("{:.2}", n)
    }
}

fn cmd_export(args: &[String]) -> i32 {
    if let Some(e) = unknown_flag(args, &["--out", "--format-version", "--namespace", "--texture", "--sound", "--display-name"], &[]) {
        eprintln!("bbb export: {}", e);
        return 2;
    }
    if let Some(fv) = flag(args, "--format-version") {
        if model::parse_semver(fv).is_none() {
            eprintln!("bbb export: --format-version \"{}\" is not a version (expected e.g. 1.12.0)", fv);
            return 2;
        }
    }
    let path = match positional(args, &["--out", "--format-version", "--namespace", "--texture", "--sound", "--display-name"]) {
        Some(p) => p.to_string(),
        None => {
            eprintln!("usage: bbb export <path.geo.json> [--out DIR] [--format-version V] [--namespace NS] [--texture NAME] [--sound NAME] [--display-name NAME]");
            return 2;
        }
    };
    let m = match load_model(&path) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("bbb export: {}", e);
            return 2;
        }
    };
    let issues = validate::validate(&m);
    if validate::has_errors(&issues) {
        for i in issues.iter().filter(|i| i.level == "error") {
            eprintln!("ERROR {} [{}] {}", i.code, i.path, i.message);
        }
        eprintln!("bbb export: refusing to export a model with errors");
        return 1;
    }
    let out_dir = flag(args, "--out").unwrap_or(".");
    if let Err(e) = std::fs::create_dir_all(out_dir) {
        eprintln!("bbb export: cannot create {}: {}", out_dir, e);
        return 2;
    }
    let fv = flag(args, "--format-version");
    let short = model::short_name(&m.identifier);
    let snippets = model::export_snippets(
        &m,
        flag(args, "--texture"),
        flag(args, "--sound"),
        flag(args, "--display-name"),
        flag(args, "--namespace"),
    );
    let (blocks, blockdef, lang, voxel) = match snippets {
        Ok(v) => v,
        Err(e) => {
            eprintln!("bbb export: {}", e);
            return 2;
        }
    };
    let mut files: Vec<(String, String)> = vec![
        (format!("{}.geo.json", short), json::stringify(&model::export_geometry(&m, fv), true) + "\n"),
        (format!("{}.blocks.json", short), json::stringify(&blocks, true) + "\n"),
        (format!("{}.block.json", short), json::stringify(&blockdef, true) + "\n"),
        ("en_US.lang".to_string(), lang + "\n"),
        (format!("{}.voxel.json", short), json::stringify(&voxel, true) + "\n"),
    ];
    if let Ok(Some(recipe)) = model::recipe_snippet(&m, flag(args, "--namespace")) {
        files.push((format!("{}.recipe.json", short), json::stringify(&recipe, true) + "\n"));
    }
    for (name, content) in files {
        let dest = Path::new(out_dir).join(&name);
        match std::fs::write(&dest, content) {
            Ok(()) => println!("wrote {}", dest.display()),
            Err(e) => {
                eprintln!("bbb export: cannot write {}: {}", dest.display(), e);
                return 2;
            }
        }
    }
    0
}

fn load_texture(path: &str) -> Result<png::Image, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("cannot read texture {}: {}", path, e))?;
    if bytes.starts_with(b"P6") || bytes.starts_with(b"P3") {
        return load_ppm(&bytes);
    }
    png::decode(&bytes).map_err(|e| format!("{}: {}", path, e))
}

fn load_ppm(bytes: &[u8]) -> Result<png::Image, String> {
    // Minimal PPM (P6 binary / P3 ascii) reader — handy for generated textures.
    let text_prefix = std::str::from_utf8(&bytes[..bytes.len().min(4096)]).map_err(|_| "bad PPM header".to_string())?;
    let mut tokens = text_prefix.split_whitespace();
    let magic = tokens.next().unwrap_or("");
    let w: u32 = tokens.next().and_then(|t| t.parse().ok()).ok_or("bad PPM width")?;
    let h: u32 = tokens.next().and_then(|t| t.parse().ok()).ok_or("bad PPM height")?;
    let maxval: u32 = tokens.next().and_then(|t| t.parse().ok()).ok_or("bad PPM maxval")?;
    if maxval != 255 {
        return Err(format!("PPM maxval {} not supported (expected 255)", maxval));
    }
    let npix = (w * h) as usize;
    let mut data = vec![0u8; npix * 4];
    if magic == "P6" {
        // payload starts after the header's 4 whitespace-separated tokens
        let mut idx = 0;
        let mut seen = 0;
        while idx < bytes.len() && seen < 4 {
            if bytes[idx].is_ascii_whitespace() {
                seen += 1;
                if seen == 4 {
                    idx += 1;
                    break;
                }
            }
            idx += 1;
        }
        if bytes.len() < idx + npix * 3 {
            return Err("PPM payload too short".to_string());
        }
        for i in 0..npix {
            data[i * 4] = bytes[idx + i * 3];
            data[i * 4 + 1] = bytes[idx + i * 3 + 1];
            data[i * 4 + 2] = bytes[idx + i * 3 + 2];
            data[i * 4 + 3] = 255;
        }
    } else if magic == "P3" {
        let vals: Vec<u8> = text_prefix
            .split_whitespace()
            .skip(4)
            .filter_map(|t| t.parse::<u8>().ok())
            .collect();
        if vals.len() < npix * 3 {
            return Err("PPM payload too short".to_string());
        }
        for i in 0..npix {
            data[i * 4] = vals[i * 3];
            data[i * 4 + 1] = vals[i * 3 + 1];
            data[i * 4 + 2] = vals[i * 3 + 2];
            data[i * 4 + 3] = 255;
        }
    } else {
        return Err(format!("unsupported PPM magic \"{}\"", magic));
    }
    Ok(png::Image { width: w, height: h, data })
}

/// Apply a `--render-method` CLI override (for .geo.json inputs, which
/// cannot store block props — e.g. the cross preset's alpha_test).
fn apply_render_method(m: &mut model::Model, v: &str) -> Result<(), String> {
    if model::RENDER_METHODS.contains(&v) {
        m.block_props.render_method = v.to_string();
        Ok(())
    } else {
        Err(format!(
            "invalid render method \"{}\" (try: {})",
            v,
            model::RENDER_METHODS.join(", ")
        ))
    }
}

fn cmd_pack(args: &[String]) -> i32 {
    if let Some(e) = unknown_flag(args, &["--out", "--namespace", "--texture", "--texture-png", "--pack-version", "--sound", "--display-name", "--render-method"], &[]) {
        eprintln!("bbb pack: {}", e);
        return 2;
    }
    let path = match positional(args, &["--out", "--namespace", "--texture", "--texture-png", "--pack-version", "--sound", "--display-name", "--render-method"]) {
        Some(p) => p.to_string(),
        None => {
            eprintln!("usage: bbb pack <path.geo.json> [--out DIR] [--texture-png PATH] [--namespace NS] [--pack-version N] [--render-method M]");
            return 2;
        }
    };
    let mut m = match load_model(&path) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("bbb pack: {}", e);
            return 2;
        }
    };
    if let Some(rm) = flag(args, "--render-method") {
        if let Err(e) = apply_render_method(&mut m, rm) {
            eprintln!("bbb pack: {}", e);
            return 2;
        }
    }
    let issues = validate::validate(&m);
    if validate::has_errors(&issues) {
        for i in issues.iter().filter(|i| i.level == "error") {
            eprintln!("ERROR {} [{}] {}", i.code, i.path, i.message);
        }
        eprintln!("bbb pack: refusing to pack a model with errors");
        return 1;
    }
    let texture_png: Option<Vec<u8>> = match flag(args, "--texture-png") {
        Some(p) => match std::fs::read(p) {
            Ok(b) => Some(b),
            Err(e) => {
                eprintln!("bbb pack: cannot read texture {}: {}", p, e);
                return 2;
            }
        },
        None => None,
    };
    let version_n: u32 = flag(args, "--pack-version").and_then(|v| v.parse().ok()).unwrap_or(1);
    let addon = model::build_addon(
        &m,
        flag(args, "--texture"),
        flag(args, "--sound"),
        flag(args, "--display-name"),
        flag(args, "--namespace"),
        texture_png.as_deref(),
        [0, 0, version_n],
    );
    let bytes = match addon {
        Ok(b) => b,
        Err(e) => {
            eprintln!("bbb pack: {}", e);
            return 2;
        }
    };
    let out_dir = flag(args, "--out").unwrap_or(".");
    if let Err(e) = std::fs::create_dir_all(out_dir) {
        eprintln!("bbb pack: cannot create {}: {}", out_dir, e);
        return 2;
    }
    let out_path = Path::new(out_dir).join(format!("{}.mcaddon", model::short_name(&m.identifier)));
    match std::fs::write(&out_path, &bytes) {
        Ok(()) => {
            println!("{}", out_path.display());
            0
        }
        Err(e) => {
            eprintln!("bbb pack: cannot write {}: {}", out_path.display(), e);
            2
        }
    }
}

fn cmd_render(args: &[String]) -> i32 {
    if let Some(e) = unknown_flag(args, &["--texture", "--out", "--size", "--yaw", "--pitch"], &[]) {
        eprintln!("bbb render: {}", e);
        return 2;
    }
    let path = match positional(args, &["--texture", "--out", "--size", "--yaw", "--pitch"]) {
        Some(p) => p.to_string(),
        None => {
            eprintln!("usage: bbb render <path.geo.json> [--texture tex.png] [--out preview.png] [--size N]");
            return 2;
        }
    };
    let m = match load_model(&path) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("bbb render: {}", e);
            return 2;
        }
    };
    let cube_count: usize = m.bones.iter().map(|b| b.cubes.len()).sum();
    if cube_count > render::MAX_RENDER_CUBES {
        eprintln!(
            "bbb render: model has {} cubes; render limit is {} cubes",
            cube_count,
            render::MAX_RENDER_CUBES
        );
        return 2;
    }
    let texture = match flag(args, "--texture") {
        Some(tp) => match load_texture(tp) {
            Ok(t) => Some(t),
            Err(e) => {
                eprintln!("bbb render: {}", e);
                return 2;
            }
        },
        None => None,
    };
    let size: u32 = flag(args, "--size").and_then(|v| v.parse().ok()).unwrap_or(512).clamp(1, 4096);
    let yaw: f64 = flag(args, "--yaw").and_then(|v| v.parse().ok()).unwrap_or(45.0);
    let pitch: f64 = flag(args, "--pitch").and_then(|v| v.parse().ok()).unwrap_or(35.264);
    let img = render::render_pixels(&m, texture.as_ref(), &render::RenderOpts { size, yaw, pitch, background: [0, 0, 0, 0] });
    let stem = Path::new(&path).file_stem().and_then(|s| s.to_str()).unwrap_or("model");
    let out = flag(args, "--out").map(|s| s.to_string()).unwrap_or_else(|| format!("{}_preview.png", stem));
    match std::fs::write(&out, png::encode(&img)) {
        Ok(()) => {
            println!("wrote {} ({}x{}, yaw {} pitch {})", out, size, size, yaw, pitch);
            0
        }
        Err(e) => {
            eprintln!("bbb render: cannot write {}: {}", out, e);
            2
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn render_method_override_for_geo_inputs() {
        // `bbb new --preset cross` writes a .geo.json; importing it loses
        // the preset's alpha_test (geometry files cannot store block
        // props) — the pack --render-method override restores it.
        let geo_preset = model::preset("cross").unwrap();
        let geo_text = json::stringify(&model::export_geometry(&geo_preset, None), true);
        let imported = model::import_geometry(&json::parse(&geo_text).unwrap()).unwrap();
        assert_eq!(imported.block_props.render_method, "opaque");

        let mut m = imported;
        apply_render_method(&mut m, "alpha_test").unwrap();
        assert_eq!(m.block_props.render_method, "alpha_test");
        let (_, blockdef, _, _) = model::export_snippets(&m, None, None, None, None).unwrap();
        let star = blockdef
            .get("minecraft:block")
            .unwrap()
            .get("components")
            .unwrap()
            .get("minecraft:material_instances")
            .unwrap()
            .get("*")
            .unwrap();
        assert_eq!(star.get("render_method").and_then(|v| v.as_str()), Some("alpha_test"));

        assert!(apply_render_method(&mut m, "sparkly").is_err());

        // The project route preserves it without any override.
        let proj = model::make_project(&geo_preset, None, 1.0);
        let (back, _, _) = model::import_project(&proj).unwrap();
        assert_eq!(back.block_props.render_method, "alpha_test");
    }

    #[test]
    fn unknown_flags_are_reported() {
        let v = |xs: &[&str]| xs.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        // Known value flags (both forms) and bools pass.
        assert!(unknown_flag(&v(&["f.json", "--out", "dir", "--texture=t.png"]), &["--out", "--texture"], &[]).is_none());
        assert!(unknown_flag(&v(&["f.json", "--json"]), &[], &["--json"]).is_none());
        // A value that looks like a flag is consumed as the value.
        assert!(unknown_flag(&v(&["--out", "--weird", "f.json"]), &["--out"], &[]).is_none());
        // Typos and stray flags are reported by name.
        let err = unknown_flag(&v(&["f.json", "--fromat-version", "1.12.0"]), &["--format-version"], &[]).unwrap();
        assert!(err.contains("--fromat-version"), "{}", err);
        // Bool flag with a value is an error.
        let err = unknown_flag(&v(&["--json=true"]), &[], &["--json"]).unwrap();
        assert!(err.contains("takes no value"), "{}", err);
        // Non-flag positionals are untouched.
        assert!(unknown_flag(&v(&["a.geo.json", "b.geo.json"]), &[], &[]).is_none());
    }
}
