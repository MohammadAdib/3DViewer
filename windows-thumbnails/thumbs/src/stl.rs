use crate::mesh::{parse_f32, Mesh, Tokens};

/// True when the data is (probably) an ASCII STL rather than a binary one.
pub fn is_ascii(d: &[u8]) -> bool {
    if d.len() >= 84 {
        let n = u32::from_le_bytes([d[80], d[81], d[82], d[83]]) as u64;
        if 84 + n * 50 == d.len() as u64 {
            return false; // exact binary size, even if the header says "solid"
        }
    }
    let start = d.iter().position(|c| !c.is_ascii_whitespace()).unwrap_or(d.len());
    let head = &d[start..d.len().min(start + 1024)];
    head.len() >= 5 && head[..5].eq_ignore_ascii_case(b"solid") && find(head, b"facet").is_some()
}

pub fn looks_like(d: &[u8]) -> bool {
    if d.len() >= 84 {
        let n = u32::from_le_bytes([d[80], d[81], d[82], d[83]]) as u64;
        if n > 0 && 84 + n * 50 == d.len() as u64 {
            return true;
        }
    }
    is_ascii(d)
}

fn find(h: &[u8], n: &[u8]) -> Option<usize> {
    h.windows(n.len()).position(|w| w.eq_ignore_ascii_case(n))
}

pub fn load(d: &[u8]) -> Result<Mesh, String> {
    let mut m = Mesh::new(true);
    if is_ascii(d) {
        let mut t = Tokens::new(d);
        let mut tri = [[0f32; 3]; 3];
        let mut k = 0;
        while let Some(tok) = t.next() {
            if tok.eq_ignore_ascii_case(b"vertex") {
                let x = t.next().and_then(parse_f32);
                let y = t.next().and_then(parse_f32);
                let z = t.next().and_then(parse_f32);
                let (Some(x), Some(y), Some(z)) = (x, y, z) else { return Err("bad ASCII STL vertex".into()) };
                tri[k] = [x, y, z];
                k += 1;
                if k == 3 {
                    m.tri(tri[0], tri[1], tri[2]);
                    k = 0;
                }
            } else if tok.eq_ignore_ascii_case(b"endfacet") {
                k = 0;
            }
        }
    } else {
        if d.len() < 84 {
            return Err("file too small for binary STL".into());
        }
        let n = u32::from_le_bytes([d[80], d[81], d[82], d[83]]) as usize;
        let n = n.min((d.len() - 84) / 50);
        m.pos.reserve(n * 3);
        let f = |o: usize| f32::from_le_bytes([d[o], d[o + 1], d[o + 2], d[o + 3]]);
        let v = |o: usize| [f(o), f(o + 4), f(o + 8)];
        for i in 0..n {
            let o = 84 + i * 50 + 12;
            m.pos.extend_from_slice(&[v(o), v(o + 12), v(o + 24)]);
        }
    }
    Ok(m)
}
