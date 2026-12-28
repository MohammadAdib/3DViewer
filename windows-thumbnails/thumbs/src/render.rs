//! Software rasteriser: flat-shaded, supersampled, transparent background. The camera matches
//! the viewer's default "iso" view (front-right, slightly above) and the part fills the frame.

use crate::mesh::Mesh;

/// Straight-alpha BGRA, top-down rows.
pub struct Image {
    pub w: u32,
    pub h: u32,
    pub bgra: Vec<u8>,
}

type V3 = [f32; 3];
#[inline] fn sub(a: V3, b: V3) -> V3 { [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
#[inline] fn dot(a: V3, b: V3) -> f32 { a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
#[inline] fn cross(a: V3, b: V3) -> V3 { [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] }
#[inline] fn scale(a: V3, s: f32) -> V3 { [a[0] * s, a[1] * s, a[2] * s] }
#[inline] fn add(a: V3, b: V3) -> V3 { [a[0] + b[0], a[1] + b[1], a[2] + b[2]] }
fn norm(a: V3) -> V3 { let l = dot(a, a).sqrt(); if l > 0.0 { scale(a, 1.0 / l) } else { a } }

fn srgb_to_linear(c: u8) -> f32 {
    let s = c as f32 / 255.0;
    if s <= 0.04045 { s / 12.92 } else { ((s + 0.055) / 1.055).powf(2.4) }
}

fn linear_to_srgb(l: f32) -> u8 {
    let l = l.clamp(0.0, 1.0);
    let s = if l <= 0.0031308 { l * 12.92 } else { 1.055 * l.powf(1.0 / 2.4) - 0.055 };
    (s * 255.0 + 0.5) as u8
}

struct Lights { key: V3, fill: V3, rim: V3 }

impl Lights {
    /// Lights are fixed relative to the camera, like a studio setup.
    fn new(right: V3, up: V3, back: V3) -> Self {
        let dir = |r: f32, u: f32, b: f32| norm(add(add(scale(right, r), scale(up, u)), scale(back, b)));
        Lights { key: dir(-0.45, 0.8, 0.55), fill: dir(0.85, 0.1, 0.45), rim: dir(0.25, 0.55, -0.8) }
    }

    fn shade(&self, n: V3, view: V3, base: V3) -> V3 {
        // hemisphere ambient (sky white, ground slightly blue-grey) like the viewer's HemisphereLight
        let h = 0.5 + 0.5 * n[1];
        let amb = [0.10 + 0.22 * h, 0.10 + 0.22 * h, 0.12 + 0.21 * h];
        let k = dot(n, self.key).max(0.0) * 0.72;
        let f = dot(n, self.fill).max(0.0) * 0.16;
        let r = dot(n, self.rim).max(0.0) * 0.12;
        let hv = norm(add(self.key, view));
        let spec = dot(n, hv).max(0.0).powf(48.0) * 0.10;
        std::array::from_fn(|i| base[i] * (amb[i] + k + f + r) + spec)
    }
}

pub fn render(mesh: &Mesh, size: u32) -> Option<Image> {
    let n = mesh.triangles();
    if n == 0 {
        return None;
    }
    let size = size.clamp(16, 2048);
    let ss = (1536 / size).clamp(1, 4) as usize; // supersampling factor
    let w = size as usize * ss;

    // ---- orientation: everything to Y-up
    let up_conv = |p: V3| if mesh.z_up { [p[0], p[2], -p[1]] } else { p };

    // ---- bounds
    let (mut lo, mut hi) = ([f32::MAX; 3], [f32::MIN; 3]);
    for p in &mesh.pos {
        if !(p[0].is_finite() && p[1].is_finite() && p[2].is_finite()) { continue }
        let q = up_conv(*p);
        for i in 0..3 {
            lo[i] = lo[i].min(q[i]);
            hi[i] = hi[i].max(q[i]);
        }
    }
    if lo[0] > hi[0] {
        return None;
    }
    let center = scale(add(lo, hi), 0.5);
    let radius = (dot(sub(hi, lo), sub(hi, lo)).sqrt() * 0.5).max(1e-6);

    // ---- camera (viewer's iso direction), mild perspective
    let back = norm([1.0, 0.75, 1.25]); // from target towards camera
    let fov = 28f32.to_radians();
    let eye = add(center, scale(back, radius / (fov / 2.0).sin() * 1.05));
    let fwd = scale(back, -1.0);
    let right = norm(cross(fwd, [0.0, 1.0, 0.0]));
    let up = cross(right, fwd);
    let lights = Lights::new(right, up, back);

    let project = |q: V3| {
        let v = sub(q, eye);
        let z = dot(v, fwd).max(1e-6);
        (dot(v, right) / z, dot(v, up) / z, z)
    };

    // ---- fit the projected silhouette to the frame
    let (mut x0, mut x1, mut y0, mut y1) = (f32::MAX, f32::MIN, f32::MAX, f32::MIN);
    for p in &mesh.pos {
        if !(p[0].is_finite() && p[1].is_finite() && p[2].is_finite()) { continue }
        let (x, y, _) = project(up_conv(*p));
        x0 = x0.min(x); x1 = x1.max(x); y0 = y0.min(y); y1 = y1.max(y);
    }
    let span = (x1 - x0).max(y1 - y0).max(1e-9);
    let margin = 0.05;
    let k = w as f32 * (1.0 - 2.0 * margin) / span;
    let (mx, my) = ((x0 + x1) * 0.5, (y0 + y1) * 0.5);
    let half = w as f32 * 0.5;
    let to_screen = |q: V3| {
        let (x, y, z) = project(q);
        ((x - mx) * k + half, half - (y - my) * k, 1.0 / z)
    };

    // ---- rasterise
    let mut depth = vec![0f32; w * w]; // 1/z, 0 = empty
    let mut color = vec![[0f32; 3]; w * w];
    let base_default = [srgb_to_linear(crate::mesh::DEFAULT_RGB[0]); 3];
    let mut lut = [0f32; 256];
    for (i, v) in lut.iter_mut().enumerate() { *v = srgb_to_linear(i as u8) }
    let wf = w as f32;

    for t in 0..n {
        let a = up_conv(mesh.pos[t * 3]);
        let b = up_conv(mesh.pos[t * 3 + 1]);
        let c = up_conv(mesh.pos[t * 3 + 2]);
        let nrm = cross(sub(b, a), sub(c, a));
        let len = dot(nrm, nrm).sqrt();
        if !(len > 0.0) || !len.is_finite() { continue }
        let mut nrm = scale(nrm, 1.0 / len);
        let view = norm(sub(eye, a));
        if dot(nrm, view) < 0.0 { nrm = scale(nrm, -1.0) } // double-sided
        let base = match mesh.rgb.get(t) {
            Some(c) => [lut[c[0] as usize], lut[c[1] as usize], lut[c[2] as usize]],
            None => base_default,
        };
        let col = lights.shade(nrm, view, base);

        let (ax, ay, az) = to_screen(a);
        let (bx, by, bz) = to_screen(b);
        let (cx, cy, cz) = to_screen(c);
        let area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        if area.abs() < 1e-12 { continue }
        let minx = ax.min(bx).min(cx).floor().max(0.0);
        let maxx = ax.max(bx).max(cx).ceil().min(wf - 1.0);
        let miny = ay.min(by).min(cy).floor().max(0.0);
        let maxy = ay.max(by).max(cy).ceil().min(wf - 1.0);
        if minx > maxx || miny > maxy { continue }
        let inv = 1.0 / area;
        for py in miny as usize..=maxy as usize {
            let y = py as f32 + 0.5;
            for px in minx as usize..=maxx as usize {
                let x = px as f32 + 0.5;
                let w0 = ((cx - bx) * (y - by) - (cy - by) * (x - bx)) * inv;
                let w1 = ((ax - cx) * (y - cy) - (ay - cy) * (x - cx)) * inv;
                let w2 = 1.0 - w0 - w1;
                if w0 < 0.0 || w1 < 0.0 || w2 < 0.0 { continue }
                let iz = w0 * az + w1 * bz + w2 * cz;
                let i = py * w + px;
                if iz > depth[i] {
                    depth[i] = iz;
                    color[i] = col;
                }
            }
        }
    }

    // ---- outline, like Blender's solid mode: darken samples next to empty space or to
    // something much farther away (so overlapping parts stay readable on light backgrounds)
    let reach = ss.max(1); // about one output pixel
    let jump = radius * 0.04;
    let ink = [0.015f32, 0.015, 0.02];
    for y in 0..w {
        for x in 0..w {
            let i = y * w + x;
            if depth[i] == 0.0 { continue }
            let z = 1.0 / depth[i];
            let far = |j: usize| depth[j] == 0.0 || 1.0 / depth[j] - z > jump;
            let edge = (x >= reach && far(i - reach))
                || (x + reach < w && far(i + reach))
                || (y >= reach && far(i - reach * w))
                || (y + reach < w && far(i + reach * w));
            if edge {
                let c = &mut color[i];
                for k in 0..3 { c[k] = c[k] * 0.25 + ink[k] * 0.75 }
            }
        }
    }

    // ---- resolve: box-filter the supersamples, straight alpha
    let out = size as usize;
    let mut bgra = vec![0u8; out * out * 4];
    let inv_n = 1.0 / (ss * ss) as f32;
    for oy in 0..out {
        for ox in 0..out {
            let (mut sum, mut hits) = ([0f32; 3], 0u32);
            for sy in 0..ss {
                let row = (oy * ss + sy) * w + ox * ss;
                for sx in 0..ss {
                    if depth[row + sx] > 0.0 {
                        let c = color[row + sx];
                        sum = add(sum, c);
                        hits += 1;
                    }
                }
            }
            if hits == 0 { continue }
            let o = (oy * out + ox) * 4;
            let avg = scale(sum, 1.0 / hits as f32);
            bgra[o] = linear_to_srgb(avg[2]);
            bgra[o + 1] = linear_to_srgb(avg[1]);
            bgra[o + 2] = linear_to_srgb(avg[0]);
            bgra[o + 3] = (hits as f32 * inv_n * 255.0 + 0.5) as u8;
        }
    }
    Some(Image { w: size, h: size, bgra })
}
