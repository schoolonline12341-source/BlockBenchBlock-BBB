//! Headless software renderer: orthographic orbit projection of textured
//! cubes into an RGBA buffer. Mirrors `renderPixels` in web/core.js so
//! `bbb render` output matches the browser editor's preview math.

use crate::model::{collect_faces, compute_bounds, sub, Model, Vec3};
use crate::png::Image as RgbaImage;

pub const FACE_TINTS: [[u8; 3]; 6] = [
    [178, 184, 196], // north
    [196, 200, 210], // south
    [150, 156, 170], // east
    [163, 168, 182], // west
    [222, 226, 233], // up
    [110, 114, 126], // down
];

const LIGHT_DIR: Vec3 = [-0.45, 0.85, 0.55];

pub struct Projected {
    pub x: f64,
    pub y: f64,
    pub depth: f64,
}

pub fn project_point(p: Vec3, yaw_deg: f64, pitch_deg: f64, scale: f64, cx: f64, cy: f64) -> Projected {
    let yaw = yaw_deg.to_radians();
    let pitch = pitch_deg.to_radians();
    let x1 = p[0] * yaw.cos() + p[2] * yaw.sin();
    let z1 = -p[0] * yaw.sin() + p[2] * yaw.cos();
    let y2 = p[1] * pitch.cos() - z1 * pitch.sin();
    let z2 = p[1] * pitch.sin() + z1 * pitch.cos();
    Projected {
        x: cx + x1 * scale,
        y: cy - y2 * scale,
        depth: z2,
    }
}

fn face_normal(corners: &[Vec3; 4]) -> Vec3 {
    let a = sub(corners[1], corners[0]);
    let b = sub(corners[3], corners[0]);
    let n = [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ];
    let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt().max(1e-12);
    [n[0] / len, n[1] / len, n[2] / len]
}

pub fn shade_for_face(corners: &[Vec3; 4]) -> f64 {
    let n = face_normal(corners);
    let len = (LIGHT_DIR[0] * LIGHT_DIR[0] + LIGHT_DIR[1] * LIGHT_DIR[1] + LIGHT_DIR[2] * LIGHT_DIR[2]).sqrt();
    let d = (n[0] * LIGHT_DIR[0] + n[1] * LIGHT_DIR[1] + n[2] * LIGHT_DIR[2]) / len;
    (0.55 + 0.5 * d).clamp(0.42, 1.0)
}

fn sample_texel(tex: &RgbaImage, u: f64, v: f64) -> [u8; 4] {
    let x = (u.floor() as i64).clamp(0, tex.width as i64 - 1) as usize;
    let y = (v.floor() as i64).clamp(0, tex.height as i64 - 1) as usize;
    let i = (y * tex.width as usize + x) * 4;
    [tex.data[i], tex.data[i + 1], tex.data[i + 2], tex.data[i + 3]]
}

/// Cube ceiling for raster renders. The software rasterizer is
/// roughly linear in cubes x pixels touched: 20,000 cubes at size
/// 1024 took over 60s in the deep test, so /api/render and
/// `bbb render` refuse larger models instead of hanging.
pub const MAX_RENDER_CUBES: usize = 5000;

pub struct RenderOpts {
    pub size: u32,
    pub yaw: f64,
    pub pitch: f64,
    pub background: [u8; 4],
}

impl Default for RenderOpts {
    fn default() -> Self {
        RenderOpts { size: 256, yaw: 45.0, pitch: 35.264, background: [0, 0, 0, 0] }
    }
}

pub fn render_pixels(model: &Model, texture: Option<&RgbaImage>, opts: &RenderOpts) -> RgbaImage {
    let size = opts.size.max(1) as usize;
    let mut data = vec![0u8; size * size * 4];
    for i in 0..size * size {
        data[i * 4..i * 4 + 4].copy_from_slice(&opts.background);
    }
    let bounds = match compute_bounds(model) {
        Some(b) => b,
        None => return RgbaImage { width: size as u32, height: size as u32, data },
    };
    let (min, max) = bounds;
    let center = [
        (min[0] + max[0]) / 2.0,
        (min[1] + max[1]) / 2.0,
        (min[2] + max[2]) / 2.0,
    ];
    // Fit-to-frame: project bounds corners, scale projected box to 92%.
    let (mut min_x, mut max_x, mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
    for &px in &[min[0], max[0]] {
        for &py in &[min[1], max[1]] {
            for &pz in &[min[2], max[2]] {
                let q = project_point(
                    [px - center[0], py - center[1], pz - center[2]],
                    opts.yaw, opts.pitch, 1.0, 0.0, 0.0,
                );
                min_x = min_x.min(q.x); max_x = max_x.max(q.x);
                min_y = min_y.min(q.y); max_y = max_y.max(q.y);
            }
        }
    }
    let fit_w = if max_x > min_x { (size as f64 * 0.92) / (max_x - min_x) } else { 1.0 };
    let fit_h = if max_y > min_y { (size as f64 * 0.92) / (max_y - min_y) } else { 1.0 };
    let scale = fit_w.min(fit_h);
    let cx = size as f64 / 2.0 - ((min_x + max_x) / 2.0) * scale;
    let cy = size as f64 / 2.0 - ((min_y + max_y) / 2.0) * scale;

    struct Prepared {
        pts: [Projected; 4],
        uv: [[f64; 2]; 4],
        face: usize,
        depth: f64,
        shade: f64,
        rotation: f64,
    }
    let mut faces: Vec<Prepared> = Vec::new();
    for f in collect_faces(model) {
        let pts: [Projected; 4] = f.corners.map(|p| project_point(sub(p, center), opts.yaw, opts.pitch, scale, cx, cy));
        let depth = pts.iter().map(|p| p.depth).sum::<f64>() / 4.0;
        let uv = [
            [f.uv[0], f.uv[1]],
            [f.uv[0] + f.uv_size[0], f.uv[1]],
            [f.uv[0] + f.uv_size[0], f.uv[1] + f.uv_size[1]],
            [f.uv[0], f.uv[1] + f.uv_size[1]],
        ];
        faces.push(Prepared {
            shade: shade_for_face(&f.corners),
            pts,
            uv,
            face: f.face,
            depth,
            rotation: f.rotation,
        });
    }
    faces.sort_by(|a, b| a.depth.partial_cmp(&b.depth).unwrap_or(std::cmp::Ordering::Equal));

    let edge = |ax: f64, ay: f64, bx: f64, by: f64, px: f64, py: f64| (px - ax) * (by - ay) - (py - ay) * (bx - ax);

    for f in &faces {
        let tris: [(usize, usize, usize); 2] = [(0, 1, 2), (0, 2, 3)];
        for tri in tris {
            let p = [&f.pts[tri.0], &f.pts[tri.1], &f.pts[tri.2]];
            let area = edge(p[0].x, p[0].y, p[1].x, p[1].y, p[2].x, p[2].y);
            if area == 0.0 {
                continue;
            }
            let min_x = (p.iter().map(|q| q.x).fold(f64::INFINITY, f64::min).floor() as i64).max(0);
            let max_x = (p.iter().map(|q| q.x).fold(f64::NEG_INFINITY, f64::max).ceil() as i64).min(size as i64 - 1);
            let min_y = (p.iter().map(|q| q.y).fold(f64::INFINITY, f64::min).floor() as i64).max(0);
            let max_y = (p.iter().map(|q| q.y).fold(f64::NEG_INFINITY, f64::max).ceil() as i64).min(size as i64 - 1);
            let tint = FACE_TINTS[f.face];
            for py in min_y..=max_y {
                for px in min_x..=max_x {
                    let cxp = px as f64 + 0.5;
                    let cyp = py as f64 + 0.5;
                    let w0 = edge(p[1].x, p[1].y, p[2].x, p[2].y, cxp, cyp) / area;
                    let w1 = edge(p[2].x, p[2].y, p[0].x, p[0].y, cxp, cyp) / area;
                    let w2 = 1.0 - w0 - w1;
                    if w0 < -0.001 || w1 < -0.001 || w2 < -0.001 {
                        continue;
                    }
                    let mut u = w0 * f.uv[tri.0][0] + w1 * f.uv[tri.1][0] + w2 * f.uv[tri.2][0];
                    let mut v = w0 * f.uv[tri.0][1] + w1 * f.uv[tri.1][1] + w2 * f.uv[tri.2][1];
                    if texture.is_some() && f.rotation != 0.0 {
                        let (ou, ov) = (f.uv[0][0], f.uv[0][1]);
                        let (sw, sh) = (f.uv[1][0] - f.uv[0][0], f.uv[3][1] - f.uv[0][1]);
                        if sw != 0.0 && sh != 0.0 {
                            let mut fu = (u - ou) / sw;
                            let mut fv = (v - ov) / sh;
                            let rot = ((f.rotation.round() as i64) % 360 + 360) % 360;
                            match rot {
                                90 => { let t = fu; fu = 1.0 - fv; fv = t; }
                                180 => { fu = 1.0 - fu; fv = 1.0 - fv; }
                                270 => { let t = fu; fu = fv; fv = 1.0 - t; }
                                _ => {}
                            }
                            u = ou + fu * sw;
                            v = ov + fv * sh;
                        }
                    }
                    let (r, g, b, a) = if let Some(tex) = texture {
                        let s = sample_texel(tex, u, v);
                        (
                            (s[0] as f64 * f.shade).round() as u8,
                            (s[1] as f64 * f.shade).round() as u8,
                            (s[2] as f64 * f.shade).round() as u8,
                            s[3],
                        )
                    } else {
                        (
                            (tint[0] as f64 * f.shade).round() as u8,
                            (tint[1] as f64 * f.shade).round() as u8,
                            (tint[2] as f64 * f.shade).round() as u8,
                            255,
                        )
                    };
                    if a < 8 {
                        continue;
                    }
                    let idx = ((py as usize) * size + px as usize) * 4;
                    if a >= 250 || data[idx + 3] == 0 {
                        data[idx] = r;
                        data[idx + 1] = g;
                        data[idx + 2] = b;
                        data[idx + 3] = a;
                    } else {
                        let af = a as f64 / 255.0;
                        let bf = 1.0 - af;
                        data[idx] = (r as f64 * af + data[idx] as f64 * bf) as u8;
                        data[idx + 1] = (g as f64 * af + data[idx + 1] as f64 * bf) as u8;
                        data[idx + 2] = (b as f64 * af + data[idx + 2] as f64 * bf) as u8;
                        data[idx + 3] = (a as f64 + data[idx + 3] as f64 * bf) as u8;
                    }
                }
            }
        }
    }
    RgbaImage {
        width: size as u32,
        height: size as u32,
        data,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::preset;

    #[test]
    fn renders_opaque_center() {
        let img = render_pixels(&preset("full").unwrap(), None, &RenderOpts { size: 64, ..Default::default() });
        let c = (32 * 64 + 32) * 4;
        assert!(img.data[c + 3] > 0, "center should be opaque");
        let opaque = img.data.chunks(4).filter(|p| p[3] > 0).count();
        assert!(opaque > 500, "opaque={}", opaque);
    }

    #[test]
    fn renders_texture_color() {
        let mut tex = vec![0u8; 16 * 16 * 4];
        for i in 0..16 * 16 {
            tex[i * 4] = 200;
            tex[i * 4 + 1] = 30;
            tex[i * 4 + 2] = 30;
            tex[i * 4 + 3] = 255;
        }
        let image = RgbaImage { width: 16, height: 16, data: tex };
        let img = render_pixels(&preset("full").unwrap(), Some(&image), &RenderOpts { size: 64, ..Default::default() });
        let c = (32 * 64 + 32) * 4;
        assert!(img.data[c] > 60 && img.data[c + 1] < 60, "center={:?}", &img.data[c..c + 4]);
    }
}
