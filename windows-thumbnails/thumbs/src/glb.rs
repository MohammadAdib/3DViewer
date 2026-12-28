//! Binary glTF 2.0 (.glb). Geometry from the embedded BIN chunk, including meshopt-compressed
//! (EXT_meshopt_compression) and quantised (KHR_mesh_quantization) data. Draco-compressed
//! primitives and external buffers are skipped (the shell only hands us this one file).

use crate::mesh::{Mesh, DEFAULT_RGB};
use serde_json::Value;
use std::collections::HashMap;

type M4 = [f32; 16]; // column-major
const IDENT: M4 = [1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.];

fn mul(a: &M4, b: &M4) -> M4 {
    let mut o = [0f32; 16];
    for c in 0..4 {
        for r in 0..4 {
            o[c * 4 + r] = (0..4).map(|k| a[k * 4 + r] * b[c * 4 + k]).sum();
        }
    }
    o
}

fn apply(m: &M4, p: [f32; 3]) -> [f32; 3] {
    std::array::from_fn(|r| m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r])
}

fn floats(v: &Value) -> Option<Vec<f32>> {
    v.as_array()?.iter().map(|x| x.as_f64().map(|f| f as f32)).collect()
}

fn local(node: &Value) -> M4 {
    if let Some(m) = node.get("matrix").and_then(floats).and_then(|v| <[f32; 16]>::try_from(v).ok()) {
        return m;
    }
    let t = node.get("translation").and_then(floats).unwrap_or(vec![0., 0., 0.]);
    let q = node.get("rotation").and_then(floats).unwrap_or(vec![0., 0., 0., 1.]);
    let s = node.get("scale").and_then(floats).unwrap_or(vec![1., 1., 1.]);
    if t.len() < 3 || q.len() < 4 || s.len() < 3 {
        return IDENT;
    }
    let (x, y, z, w) = (q[0], q[1], q[2], q[3]);
    let r = [
        1. - 2. * (y * y + z * z), 2. * (x * y + z * w), 2. * (x * z - y * w),
        2. * (x * y - z * w), 1. - 2. * (x * x + z * z), 2. * (y * z + x * w),
        2. * (x * z + y * w), 2. * (y * z - x * w), 1. - 2. * (x * x + y * y),
    ];
    [
        r[0] * s[0], r[1] * s[0], r[2] * s[0], 0.,
        r[3] * s[1], r[4] * s[1], r[5] * s[1], 0.,
        r[6] * s[2], r[7] * s[2], r[8] * s[2], 0.,
        t[0], t[1], t[2], 1.,
    ]
}

struct Doc<'a> { j: Value, bin: &'a [u8], decoded: HashMap<usize, Vec<u8>> }

/// Decodes every EXT_meshopt_compression buffer view up front.
fn decode_meshopt(j: &Value, bin: &[u8]) -> HashMap<usize, Vec<u8>> {
    use meshopt::ffi;
    let mut out = HashMap::new();
    for (i, bv) in j.get("bufferViews").and_then(Value::as_array).into_iter().flatten().enumerate() {
        let Some(e) = bv.get("extensions").and_then(|x| x.get("EXT_meshopt_compression")) else { continue };
        let num = |k: &str| e.get(k).and_then(Value::as_u64).map(|v| v as usize);
        if num("buffer").unwrap_or(0) != 0 { continue }
        let (Some(len), Some(stride), Some(count)) = (num("byteLength"), num("byteStride"), num("count")) else { continue };
        let off = num("byteOffset").unwrap_or(0);
        let Some(src) = off.checked_add(len).and_then(|end| bin.get(off..end)) else { continue };
        let Some(size) = count.checked_mul(stride).filter(|&s| s <= 1 << 30) else { continue };
        let mut dst = vec![0u8; size];
        let (d, s) = (dst.as_mut_ptr() as *mut std::ffi::c_void, src.as_ptr());
        let rc = unsafe {
            match e.get("mode").and_then(Value::as_str) {
                Some("ATTRIBUTES") => ffi::meshopt_decodeVertexBuffer(d, count, stride, s, src.len()),
                Some("TRIANGLES") if stride == 2 || stride == 4 => ffi::meshopt_decodeIndexBuffer(d, count, stride, s, src.len()),
                Some("INDICES") if stride == 2 || stride == 4 => ffi::meshopt_decodeIndexSequence(d, count, stride, s, src.len()),
                _ => -1,
            }
        };
        if rc != 0 { continue }
        unsafe {
            match e.get("filter").and_then(Value::as_str) {
                Some("OCTAHEDRAL") if stride == 4 || stride == 8 => ffi::meshopt_decodeFilterOct(d, count, stride),
                Some("QUATERNION") if stride == 8 => ffi::meshopt_decodeFilterQuat(d, count, stride),
                Some("EXPONENTIAL") if stride % 4 == 0 => ffi::meshopt_decodeFilterExp(d, count, stride),
                _ => {}
            }
        }
        out.insert(i, dst);
    }
    out
}

impl Doc<'_> {
    /// A buffer view's bytes and its stride (0 = tightly packed).
    fn view(&self, i: usize) -> Option<(&[u8], usize)> {
        let bv = self.j.get("bufferViews")?.get(i)?;
        let stride = bv.get("byteStride").and_then(Value::as_u64).unwrap_or(0) as usize;
        if let Some(d) = self.decoded.get(&i) {
            return Some((d, stride));
        }
        if bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0 { return None }
        let off = bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
        let len = bv.get("byteLength")?.as_u64()? as usize;
        Some((self.bin.get(off..off.checked_add(len)?)?, stride))
    }

    /// Reads an accessor as `comps` floats per element (normalised integers mapped to 0..1 / -1..1).
    fn accessor(&self, i: usize, comps: usize) -> Option<Vec<f32>> {
        let a = self.j.get("accessors")?.get(i)?;
        let count = a.get("count")?.as_u64()? as usize;
        let ct = a.get("componentType")?.as_u64()?;
        let norm = a.get("normalized").and_then(Value::as_bool).unwrap_or(false);
        let ncomp = match a.get("type")?.as_str()? { "SCALAR" => 1, "VEC2" => 2, "VEC3" => 3, "VEC4" => 4, _ => return None };
        if ncomp < comps { return None }
        let (b, stride) = self.view(a.get("bufferView")?.as_u64()? as usize)?;
        let csize = match ct { 5120 | 5121 => 1, 5122 | 5123 => 2, 5125 | 5126 => 4, _ => return None };
        let start = a.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
        let stride = if stride > 0 { stride } else { csize * ncomp };
        if count == 0 { return Some(vec![]) }
        let need = start.checked_add((count - 1).checked_mul(stride)?)?.checked_add(csize * ncomp)?;
        if need > b.len() { return None }
        let mut out = Vec::with_capacity(count * comps);
        for e in 0..count {
            let o = start + e * stride;
            for c in 0..comps {
                let p = o + c * csize;
                let v = match ct {
                    5126 => f32::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]]),
                    5125 => u32::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]]) as f32,
                    5123 => { let v = u16::from_le_bytes([b[p], b[p + 1]]) as f32; if norm { v / 65535. } else { v } }
                    5122 => { let v = i16::from_le_bytes([b[p], b[p + 1]]) as f32; if norm { (v / 32767.).max(-1.) } else { v } }
                    5121 => { let v = b[p] as f32; if norm { v / 255. } else { v } }
                    _ => { let v = b[p] as i8 as f32; if norm { (v / 127.).max(-1.) } else { v } }
                };
                out.push(v);
            }
        }
        Some(out)
    }

    fn indices(&self, i: usize) -> Option<Vec<u32>> {
        let a = self.j.get("accessors")?.get(i)?;
        let count = a.get("count")?.as_u64()? as usize;
        let ct = a.get("componentType")?.as_u64()?;
        let (view, _) = self.view(a.get("bufferView")?.as_u64()? as usize)?;
        let size = match ct { 5121 => 1, 5123 => 2, 5125 => 4, _ => return None };
        let start = a.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
        let b = view.get(start..start.checked_add(count.checked_mul(size)?)?)?;
        Some(match size {
            1 => b.iter().map(|&x| x as u32).collect(),
            2 => b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]]) as u32).collect(),
            _ => b.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect(),
        })
    }

    fn color(&self, mat: Option<u64>) -> Option<[u8; 3]> {
        let pbr = self.j.get("materials")?.get(mat? as usize)?.get("pbrMetallicRoughness");
        let textured = pbr.and_then(|p| p.get("baseColorTexture")).is_some();
        let f = pbr.and_then(|p| p.get("baseColorFactor")).and_then(floats).unwrap_or(vec![1., 1., 1., 1.]);
        if f.len() < 3 { return None }
        if textured && f.iter().take(3).all(|&c| c >= 0.999) {
            return Some(DEFAULT_RGB); // a texture we can't sample: stay neutral
        }
        let srgb = |l: f32| {
            let l = l.clamp(0., 1.);
            let s = if l <= 0.0031308 { l * 12.92 } else { 1.055 * l.powf(1. / 2.4) - 0.055 };
            (s * 255. + 0.5) as u8
        };
        Some([srgb(f[0]), srgb(f[1]), srgb(f[2])])
    }

    fn node(&self, n: usize, parent: &M4, m: &mut Mesh, depth: u32) {
        if depth > 64 { return }
        let Some(node) = self.j.get("nodes").and_then(|v| v.get(n)) else { return };
        let xf = mul(parent, &local(node));
        if let Some(mesh) = node.get("mesh").and_then(Value::as_u64).and_then(|i| self.j.get("meshes")?.get(i as usize)) {
            for prim in mesh.get("primitives").and_then(Value::as_array).into_iter().flatten() {
                self.primitive(prim, &xf, m);
            }
        }
        for c in node.get("children").and_then(Value::as_array).into_iter().flatten() {
            if let Some(c) = c.as_u64() { self.node(c as usize, &xf, m, depth + 1) }
        }
    }

    fn primitive(&self, p: &Value, xf: &M4, m: &mut Mesh) {
        let mode = p.get("mode").and_then(Value::as_u64).unwrap_or(4);
        if !(4..=6).contains(&mode) { return }
        let Some(pa) = p.get("attributes").and_then(|a| a.get("POSITION")).and_then(Value::as_u64) else { return };
        let Some(pos) = self.accessor(pa as usize, 3) else { return };
        let v: Vec<[f32; 3]> = pos.chunks_exact(3).map(|c| apply(xf, [c[0], c[1], c[2]])).collect();
        let idx: Vec<u32> = match p.get("indices").and_then(Value::as_u64) {
            Some(i) => match self.indices(i as usize) { Some(x) => x, None => return },
            None => (0..v.len() as u32).collect(),
        };
        let tris: Vec<[u32; 3]> = match mode {
            4 => idx.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect(),
            5 => (2..idx.len()).map(|i| if i % 2 == 0 { [idx[i - 2], idx[i - 1], idx[i]] } else { [idx[i - 1], idx[i - 2], idx[i]] }).collect(),
            _ => (2..idx.len()).map(|i| [idx[0], idx[i - 1], idx[i]]).collect(),
        };
        let col = self.color(p.get("material").and_then(Value::as_u64));
        for t in tris {
            let get = |i: u32| v.get(i as usize).copied();
            if let (Some(a), Some(b), Some(c)) = (get(t[0]), get(t[1]), get(t[2])) {
                m.tri_rgb(a, b, c, Some(col.unwrap_or(DEFAULT_RGB)));
            }
        }
    }
}

pub fn load(d: &[u8]) -> Result<Mesh, String> {
    if d.len() < 20 || &d[..4] != b"glTF" {
        return Err("not a GLB file".into());
    }
    let mut json: Option<&[u8]> = None;
    let mut bin: &[u8] = &[];
    let mut o = 12;
    while o + 8 <= d.len() {
        let len = u32::from_le_bytes([d[o], d[o + 1], d[o + 2], d[o + 3]]) as usize;
        let ty = &d[o + 4..o + 8];
        let Some(chunk) = d.get(o + 8..(o + 8).saturating_add(len)) else { break };
        match ty {
            b"JSON" => json = Some(chunk),
            b"BIN\0" => bin = chunk,
            _ => {}
        }
        o += 8 + len;
    }
    let j: Value = serde_json::from_slice(json.ok_or("GLB has no JSON chunk")?).map_err(|e| e.to_string())?;
    let decoded = decode_meshopt(&j, bin);
    let doc = Doc { j, bin, decoded };
    let mut m = Mesh::new(false);
    let roots: Vec<usize> = match doc.j.get("scenes").and_then(|s| s.get(doc.j.get("scene").and_then(Value::as_u64).unwrap_or(0) as usize)) {
        Some(scene) => scene.get("nodes").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_u64).map(|n| n as usize).collect(),
        None => {
            // no scene: every node that isn't someone's child
            let nodes = doc.j.get("nodes").and_then(Value::as_array).cloned().unwrap_or_default();
            let mut child = vec![false; nodes.len()];
            for n in &nodes {
                for c in n.get("children").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_u64) {
                    if let Some(f) = child.get_mut(c as usize) { *f = true }
                }
            }
            (0..nodes.len()).filter(|&i| !child[i]).collect()
        }
    };
    for r in roots {
        doc.node(r, &IDENT, &mut m, 0);
    }
    Ok(m)
}
