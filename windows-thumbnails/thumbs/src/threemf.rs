//! 3MF: a ZIP of XML model parts. Handles build items, components (incl. the production
//! extension's `p:path` parts used by PrusaSlicer/Orca/Bambu), transforms, and base/colour groups.

use crate::mesh::{parse_f32, Mesh};
use std::collections::HashMap;

const MAX_PART: usize = 1 << 30;

// ------------------------------------------------------------------ zip
struct Entry { name: String, method: u16, csize: u64, size: u64, offset: u64 }

fn u16le(d: &[u8], o: usize) -> Option<u16> { Some(u16::from_le_bytes(d.get(o..o + 2)?.try_into().ok()?)) }
fn u32le(d: &[u8], o: usize) -> Option<u32> { Some(u32::from_le_bytes(d.get(o..o + 4)?.try_into().ok()?)) }
fn u64le(d: &[u8], o: usize) -> Option<u64> { Some(u64::from_le_bytes(d.get(o..o + 8)?.try_into().ok()?)) }

fn entries(d: &[u8]) -> Option<Vec<Entry>> {
    let lo = d.len().saturating_sub(22 + 65535);
    let eocd = (lo..=d.len().checked_sub(22)?).rev().find(|&i| u32le(d, i) == Some(0x0605_4b50))?;
    let mut count = u16le(d, eocd + 10)? as u64;
    let mut cd = u32le(d, eocd + 16)? as u64;
    if cd == 0xFFFF_FFFF || count == 0xFFFF {
        // ZIP64 end of central directory
        let loc = eocd.checked_sub(20)?;
        if u32le(d, loc)? == 0x0706_4b50 {
            let z = u64le(d, loc + 8)? as usize;
            if u32le(d, z)? == 0x0606_4b50 {
                count = u64le(d, z + 32)?;
                cd = u64le(d, z + 48)?;
            }
        }
    }
    let mut out = Vec::new();
    let mut p = cd as usize;
    for _ in 0..count {
        if u32le(d, p)? != 0x0201_4b50 { break }
        let method = u16le(d, p + 10)?;
        let mut csize = u32le(d, p + 20)? as u64;
        let mut size = u32le(d, p + 24)? as u64;
        let nlen = u16le(d, p + 28)? as usize;
        let xlen = u16le(d, p + 30)? as usize;
        let clen = u16le(d, p + 32)? as usize;
        let mut offset = u32le(d, p + 42)? as u64;
        let name = String::from_utf8_lossy(d.get(p + 46..p + 46 + nlen)?).into_owned();
        // ZIP64 extra field: only the fields that overflowed are present, in this order
        let mut x = p + 46 + nlen;
        let xend = x + xlen;
        while x + 4 <= xend {
            let (id, len) = (u16le(d, x)?, u16le(d, x + 2)? as usize);
            if id == 1 {
                let mut q = x + 4;
                for f in [&mut size, &mut csize, &mut offset] {
                    if *f == 0xFFFF_FFFF { *f = u64le(d, q)?; q += 8; }
                }
            }
            x += 4 + len;
        }
        out.push(Entry { name, method, csize, size, offset });
        p = xend + clen;
    }
    Some(out)
}

fn read(d: &[u8], e: &Entry) -> Option<Vec<u8>> {
    let o = e.offset as usize;
    if u32le(d, o)? != 0x0403_4b50 { return None }
    let start = o + 30 + u16le(d, o + 26)? as usize + u16le(d, o + 28)? as usize;
    let raw = d.get(start..start.checked_add(e.csize as usize)?)?;
    match e.method {
        0 => Some(raw.to_vec()),
        8 => miniz_oxide::inflate::decompress_to_vec_with_limit(raw, (e.size as usize).clamp(1, MAX_PART)).ok(),
        _ => None,
    }
}

// ------------------------------------------------------------------ xml
struct Tag<'a> { name: &'a [u8], close: bool, attrs: &'a [u8] }

/// Minimal tag scanner: yields start/empty/end tags with the namespace prefix stripped.
struct Tags<'a> { d: &'a [u8], i: usize }

impl<'a> Iterator for Tags<'a> {
    type Item = Tag<'a>;
    fn next(&mut self) -> Option<Tag<'a>> {
        let d = self.d;
        loop {
            let lt = self.i + memchr(b'<', &d[self.i..])?;
            if d[lt..].starts_with(b"<!--") {
                self.i = lt + 4 + find(&d[lt + 4..], b"-->")? + 3;
                continue;
            }
            if d[lt..].starts_with(b"<![CDATA[") {
                self.i = lt + 9 + find(&d[lt + 9..], b"]]>")? + 3;
                continue;
            }
            // find the closing '>' outside quotes
            let mut j = lt + 1;
            let mut q = 0u8;
            while j < d.len() {
                let c = d[j];
                if q != 0 { if c == q { q = 0 } } else if c == b'"' || c == b'\'' { q = c } else if c == b'>' { break }
                j += 1;
            }
            if j >= d.len() { return None }
            self.i = j + 1;
            let inner = &d[lt + 1..j];
            if inner.first().is_some_and(|&c| c == b'?' || c == b'!') { continue }
            let close = inner.first() == Some(&b'/');
            let inner = if close { &inner[1..] } else { inner };
            let nend = inner.iter().position(|c| c.is_ascii_whitespace() || *c == b'/').unwrap_or(inner.len());
            let full = &inner[..nend];
            let name = full.iter().rposition(|&c| c == b':').map_or(full, |k| &full[k + 1..]);
            return Some(Tag { name, close, attrs: &inner[nend..] });
        }
    }
}

fn memchr(c: u8, h: &[u8]) -> Option<usize> { h.iter().position(|&x| x == c) }
fn find(h: &[u8], n: &[u8]) -> Option<usize> { h.windows(n.len()).position(|w| w == n) }

/// Attribute value by local name (prefix ignored), e.g. `path` matches `p:path`.
fn attr<'a>(a: &'a [u8], key: &[u8]) -> Option<&'a [u8]> {
    let mut i = 0;
    while i < a.len() {
        while i < a.len() && (a[i].is_ascii_whitespace() || a[i] == b'/') { i += 1 }
        let s = i;
        while i < a.len() && a[i] != b'=' && !a[i].is_ascii_whitespace() { i += 1 }
        let full = &a[s..i];
        while i < a.len() && a[i] != b'"' && a[i] != b'\'' { i += 1 }
        if i >= a.len() { return None }
        let q = a[i];
        let vs = i + 1;
        let ve = vs + memchr(q, &a[vs..])?;
        i = ve + 1;
        let local = full.iter().rposition(|&c| c == b':').map_or(full, |k| &full[k + 1..]);
        if local == key && !full.starts_with(b"xmlns") { return Some(&a[vs..ve]) }
    }
    None
}

fn attr_f(a: &[u8], k: &[u8]) -> Option<f32> { attr(a, k).and_then(parse_f32) }
fn attr_u(a: &[u8], k: &[u8]) -> Option<usize> { std::str::from_utf8(attr(a, k)?).ok()?.trim().parse().ok() }

fn color(s: &[u8]) -> Option<[u8; 3]> {
    let s = std::str::from_utf8(s).ok()?.trim().strip_prefix('#')?;
    let h = |i: usize| u8::from_str_radix(s.get(i..i + 2)?, 16).ok();
    Some([h(0)?, h(2)?, h(4)?])
}

// ------------------------------------------------------------------ model
/// Affine transform in 3MF's row-vector layout: p' = [x y z 1] · M (rows 0-2 linear, row 3 translation).
type Xf = [f32; 12];
const IDENT: Xf = [1., 0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0.];

fn parse_xf(a: &[u8]) -> Xf {
    let Some(s) = attr(a, b"transform") else { return IDENT };
    let v: Vec<f32> = s.split(|c| c.is_ascii_whitespace()).filter(|t| !t.is_empty()).filter_map(parse_f32).collect();
    v.try_into().unwrap_or(IDENT)
}

/// a then b
fn mul(a: &Xf, b: &Xf) -> Xf {
    let mut o = [0f32; 12];
    for r in 0..4 {
        for c in 0..3 {
            o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c] + if r == 3 { b[9 + c] } else { 0.0 };
        }
    }
    o
}

#[inline]
fn apply(m: &Xf, p: [f32; 3]) -> [f32; 3] {
    std::array::from_fn(|c| p[0] * m[c] + p[1] * m[3 + c] + p[2] * m[6 + c] + m[9 + c])
}

#[derive(Default)]
struct Object {
    verts: Vec<[f32; 3]>,
    tris: Vec<[u32; 3]>,
    tri_rgb: Vec<Option<[u8; 3]>>,
    comps: Vec<(Option<String>, usize, Xf)>,
}

#[derive(Default)]
struct Part { objects: HashMap<usize, Object>, items: Vec<(Option<String>, usize, Xf)> }

fn norm_path(p: &[u8]) -> String {
    String::from_utf8_lossy(p).trim_start_matches('/').to_ascii_lowercase()
}

fn parse_part(x: &[u8]) -> Part {
    let mut part = Part::default();
    let mut palettes: HashMap<usize, Vec<[u8; 3]>> = HashMap::new();
    let mut palette: Option<usize> = None;
    let mut cur: Option<(usize, Object, Option<(usize, usize)>)> = None;
    for t in (Tags { d: x, i: 0 }) {
        match (t.name, t.close) {
            (b"vertex", false) => {
                if let Some((_, o, _)) = &mut cur {
                    o.verts.push([attr_f(t.attrs, b"x").unwrap_or(0.), attr_f(t.attrs, b"y").unwrap_or(0.), attr_f(t.attrs, b"z").unwrap_or(0.)]);
                }
            }
            (b"triangle", false) => {
                if let Some((_, o, def)) = &mut cur {
                    let (Some(a), Some(b), Some(c)) = (attr_u(t.attrs, b"v1"), attr_u(t.attrs, b"v2"), attr_u(t.attrs, b"v3")) else { continue };
                    o.tris.push([a as u32, b as u32, c as u32]);
                    let pid = attr_u(t.attrs, b"pid").or(def.map(|d| d.0));
                    let p1 = attr_u(t.attrs, b"p1").or(if attr(t.attrs, b"pid").is_none() { def.map(|d| d.1) } else { None }).or(Some(0));
                    o.tri_rgb.push(pid.zip(p1).and_then(|(g, i)| palettes.get(&g)?.get(i).copied()));
                }
            }
            (b"object", false) => {
                let def = attr_u(t.attrs, b"pid").map(|p| (p, attr_u(t.attrs, b"pindex").unwrap_or(0)));
                cur = attr_u(t.attrs, b"id").map(|id| (id, Object::default(), def));
                if t.attrs.ends_with(b"/") {
                    if let Some((id, o, _)) = cur.take() { part.objects.insert(id, o); }
                }
            }
            (b"object", true) => {
                if let Some((id, o, _)) = cur.take() { part.objects.insert(id, o); }
            }
            (b"component", false) => {
                if let (Some((_, o, _)), Some(id)) = (&mut cur, attr_u(t.attrs, b"objectid")) {
                    o.comps.push((attr(t.attrs, b"path").map(norm_path), id, parse_xf(t.attrs)));
                }
            }
            (b"item", false) => {
                if let Some(id) = attr_u(t.attrs, b"objectid") {
                    part.items.push((attr(t.attrs, b"path").map(norm_path), id, parse_xf(t.attrs)));
                }
            }
            (b"basematerials" | b"colorgroup", false) => {
                palette = attr_u(t.attrs, b"id");
                if let Some(p) = palette { palettes.entry(p).or_default(); }
            }
            (b"basematerials" | b"colorgroup", true) => palette = None,
            (b"base" | b"color", false) => {
                if let Some(p) = palette {
                    let c = attr(t.attrs, b"displaycolor").or(attr(t.attrs, b"color")).and_then(color).unwrap_or(crate::mesh::DEFAULT_RGB);
                    palettes.entry(p).or_default().push(c);
                }
            }
            _ => {}
        }
    }
    part
}

pub fn load(d: &[u8]) -> Result<Mesh, String> {
    let ents = entries(d).ok_or("not a valid 3MF (zip) file")?;
    let mut parts: HashMap<String, Part> = HashMap::new();
    for e in ents.iter().filter(|e| e.name.to_ascii_lowercase().ends_with(".model")) {
        if let Some(x) = read(d, e) {
            parts.insert(norm_path(e.name.as_bytes()), parse_part(&x));
        }
    }
    let root = if parts.get("3d/3dmodel.model").is_some_and(|p| !p.items.is_empty()) {
        "3d/3dmodel.model".to_string()
    } else {
        parts.iter().find(|(_, p)| !p.items.is_empty()).map(|(k, _)| k.clone()).ok_or("3MF has no build items")?
    };
    let mut m = Mesh::new(true);
    for (path, id, xf) in &parts[&root].items {
        emit(&parts, path.as_deref().unwrap_or(&root), *id, xf, &mut m, 0);
    }
    Ok(m)
}

fn emit(parts: &HashMap<String, Part>, path: &str, id: usize, xf: &Xf, m: &mut Mesh, depth: u32) {
    if depth > 16 { return }
    let Some(o) = parts.get(path).and_then(|p| p.objects.get(&id)) else { return };
    let v: Vec<[f32; 3]> = o.verts.iter().map(|&p| apply(xf, p)).collect();
    for (k, t) in o.tris.iter().enumerate() {
        let get = |i: u32| v.get(i as usize).copied();
        if let (Some(a), Some(b), Some(c)) = (get(t[0]), get(t[1]), get(t[2])) {
            m.tri_rgb(a, b, c, o.tri_rgb.get(k).copied().flatten());
        }
    }
    for (cpath, cid, cxf) in &o.comps {
        emit(parts, cpath.as_deref().unwrap_or(path), *cid, &mul(cxf, xf), m, depth + 1);
    }
}
