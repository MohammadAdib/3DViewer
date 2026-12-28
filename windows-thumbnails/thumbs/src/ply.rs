use crate::mesh::{Mesh, Tokens};

#[derive(Clone, Copy, PartialEq)]
enum Ty { I8, U8, I16, U16, I32, U32, F32, F64 }

impl Ty {
    fn parse(s: &str) -> Option<Ty> {
        Some(match s {
            "char" | "int8" => Ty::I8,
            "uchar" | "uint8" => Ty::U8,
            "short" | "int16" => Ty::I16,
            "ushort" | "uint16" => Ty::U16,
            "int" | "int32" => Ty::I32,
            "uint" | "uint32" => Ty::U32,
            "float" | "float32" => Ty::F32,
            "double" | "float64" => Ty::F64,
            _ => return None,
        })
    }
    fn size(self) -> usize {
        match self { Ty::I8 | Ty::U8 => 1, Ty::I16 | Ty::U16 => 2, Ty::I32 | Ty::U32 | Ty::F32 => 4, Ty::F64 => 8 }
    }
}

struct Prop { name: String, ty: Ty, list: Option<Ty> }
struct Element { name: String, count: usize, props: Vec<Prop> }

#[derive(PartialEq)]
enum Fmt { Ascii, Le, Be }

/// Reads values one at a time from an ASCII or binary body.
struct Body<'a> { d: &'a [u8], i: usize, fmt: &'a Fmt, tok: Tokens<'a> }

impl<'a> Body<'a> {
    #[inline]
    fn read(&mut self, ty: Ty) -> Option<f64> {
        if *self.fmt == Fmt::Ascii {
            return std::str::from_utf8(self.tok.next()?).ok()?.parse().ok();
        }
        let n = ty.size();
        let b = self.d.get(self.i..self.i + n)?;
        self.i += n;
        let mut a = [0u8; 8];
        a[..n].copy_from_slice(b);
        if *self.fmt == Fmt::Be {
            a[..n].reverse();
        }
        Some(match ty {
            Ty::I8 => a[0] as i8 as f64,
            Ty::U8 => a[0] as f64,
            Ty::I16 => i16::from_le_bytes([a[0], a[1]]) as f64,
            Ty::U16 => u16::from_le_bytes([a[0], a[1]]) as f64,
            Ty::I32 => i32::from_le_bytes([a[0], a[1], a[2], a[3]]) as f64,
            Ty::U32 => u32::from_le_bytes([a[0], a[1], a[2], a[3]]) as f64,
            Ty::F32 => f32::from_le_bytes([a[0], a[1], a[2], a[3]]) as f64,
            Ty::F64 => f64::from_le_bytes(a),
        })
    }
}

pub fn load(d: &[u8]) -> Result<Mesh, String> {
    // ---- header
    let end = find(d, b"end_header").ok_or("PLY header not terminated")?;
    let mut body_start = end + b"end_header".len();
    while body_start < d.len() && d[body_start] != b'\n' {
        body_start += 1;
    }
    body_start += 1;
    let header = std::str::from_utf8(&d[..end]).map_err(|_| "PLY header is not text")?;
    let mut fmt = Fmt::Ascii;
    let mut elems: Vec<Element> = Vec::new();
    for line in header.lines() {
        let w: Vec<&str> = line.split_whitespace().collect();
        match w.as_slice() {
            ["format", f, ..] => {
                fmt = match *f {
                    "ascii" => Fmt::Ascii,
                    "binary_little_endian" => Fmt::Le,
                    "binary_big_endian" => Fmt::Be,
                    _ => return Err("unknown PLY format".into()),
                }
            }
            ["element", name, count] => elems.push(Element { name: name.to_string(), count: count.parse().map_err(|_| "bad PLY count")?, props: vec![] }),
            ["property", "list", ct, it, name] => {
                let e = elems.last_mut().ok_or("PLY property before element")?;
                e.props.push(Prop { name: name.to_string(), ty: Ty::parse(it).ok_or("bad PLY type")?, list: Some(Ty::parse(ct).ok_or("bad PLY type")?) });
            }
            ["property", ty, name] => {
                let e = elems.last_mut().ok_or("PLY property before element")?;
                e.props.push(Prop { name: name.to_string(), ty: Ty::parse(ty).ok_or("bad PLY type")?, list: None });
            }
            _ => {}
        }
    }

    // ---- body
    let body = &d[body_start.min(d.len())..];
    let mut r = Body { d: body, i: 0, fmt: &fmt, tok: Tokens::new(body) };
    let mut verts: Vec<[f32; 3]> = Vec::new();
    let mut vcols: Vec<[u8; 3]> = Vec::new();
    let mut m = Mesh::new(true);
    let mut list: Vec<usize> = Vec::new();
    for e in &elems {
        let find_prop = |names: &[&str]| e.props.iter().position(|p| names.contains(&p.name.as_str()));
        let (px, py, pz) = (find_prop(&["x"]), find_prop(&["y"]), find_prop(&["z"]));
        let (pr, pg, pb) = (find_prop(&["red", "diffuse_red", "r"]), find_prop(&["green", "diffuse_green", "g"]), find_prop(&["blue", "diffuse_blue", "b"]));
        let has_rgb = pr.is_some() && pg.is_some() && pb.is_some();
        let scale = |ty: Ty| if matches!(ty, Ty::F32 | Ty::F64) { 255.0 } else { 1.0 };
        let mut vals = vec![0f64; e.props.len()];
        let is_vertex = e.name == "vertex";
        let is_face = e.name == "face";
        let face_list = e.props.iter().position(|p| p.list.is_some() && (p.name == "vertex_indices" || p.name == "vertex_index"));
        if is_vertex {
            verts.reserve(e.count);
        }
        for _ in 0..e.count {
            list.clear();
            for (k, p) in e.props.iter().enumerate() {
                match p.list {
                    None => vals[k] = r.read(p.ty).ok_or("PLY body ended early")?,
                    Some(ct) => {
                        let n = r.read(ct).ok_or("PLY body ended early")? as usize;
                        for _ in 0..n {
                            let v = r.read(p.ty).ok_or("PLY body ended early")?;
                            if Some(k) == face_list {
                                list.push(v as usize);
                            }
                        }
                    }
                }
            }
            if is_vertex {
                let g = |o: Option<usize>| o.map_or(0.0, |k| vals[k] as f32);
                verts.push([g(px), g(py), g(pz)]);
                if has_rgb {
                    let c = |k: usize| (vals[k] * scale(e.props[k].ty)).clamp(0.0, 255.0) as u8;
                    vcols.push([c(pr.unwrap()), c(pg.unwrap()), c(pb.unwrap())]);
                }
            } else if is_face && list.len() >= 3 {
                let fcol = has_rgb.then(|| {
                    let c = |k: usize| (vals[k] * scale(e.props[k].ty)).clamp(0.0, 255.0) as u8;
                    [c(pr.unwrap()), c(pg.unwrap()), c(pb.unwrap())]
                });
                for k in 1..list.len() - 1 {
                    let (a, b, c) = (list[0], list[k], list[k + 1]);
                    let (Some(&va), Some(&vb), Some(&vc)) = (verts.get(a), verts.get(b), verts.get(c)) else { continue };
                    let col = fcol.or_else(|| {
                        let (ca, cb, cc) = (vcols.get(a)?, vcols.get(b)?, vcols.get(c)?);
                        Some(std::array::from_fn(|i| ((ca[i] as u32 + cb[i] as u32 + cc[i] as u32) / 3) as u8))
                    });
                    m.tri_rgb(va, vb, vc, col);
                }
            }
        }
    }
    Ok(m)
}

fn find(h: &[u8], n: &[u8]) -> Option<usize> {
    h.windows(n.len()).take(64 * 1024).position(|w| w == n)
}
