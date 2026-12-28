use crate::mesh::{parse_f32, Mesh, Tokens};

/// Wavefront OBJ: positions and faces only (materials live in a separate .mtl the shell doesn't give us).
pub fn load(d: &[u8]) -> Result<Mesh, String> {
    let mut verts: Vec<[f32; 3]> = Vec::new();
    let mut idx: Vec<u32> = Vec::new();
    let mut face: Vec<i64> = Vec::new();
    for line in d.split(|&c| c == b'\n') {
        let line = trim(line);
        if line.len() < 2 {
            continue;
        }
        if line[0] == b'v' && line[1].is_ascii_whitespace() {
            let mut t = Tokens::new(&line[2..]);
            let x = t.next().and_then(parse_f32).unwrap_or(0.0);
            let y = t.next().and_then(parse_f32).unwrap_or(0.0);
            let z = t.next().and_then(parse_f32).unwrap_or(0.0);
            verts.push([x, y, z]);
        } else if line[0] == b'f' && line[1].is_ascii_whitespace() {
            face.clear();
            for tok in Tokens::new(&line[2..]) {
                let end = tok.iter().position(|&c| c == b'/').unwrap_or(tok.len());
                let Some(i) = std::str::from_utf8(&tok[..end]).ok().and_then(|s| s.parse::<i64>().ok()) else { continue };
                // 1-based; negative counts back from the latest vertex
                face.push(if i < 0 { verts.len() as i64 + i } else { i - 1 });
            }
            for k in 1..face.len().saturating_sub(1) {
                for &v in &[face[0], face[k], face[k + 1]] {
                    idx.push(if v < 0 { u32::MAX } else { v.min(u32::MAX as i64) as u32 });
                }
            }
        }
    }
    let mut m = Mesh::new(false);
    m.pos.reserve(idx.len());
    for t in idx.chunks_exact(3) {
        let get = |i: u32| verts.get(i as usize).copied();
        if let (Some(a), Some(b), Some(c)) = (get(t[0]), get(t[1]), get(t[2])) {
            m.tri(a, b, c);
        }
    }
    Ok(m)
}

fn trim(mut s: &[u8]) -> &[u8] {
    while let [first, rest @ ..] = s {
        if first.is_ascii_whitespace() { s = rest } else { break }
    }
    while let [rest @ .., last] = s {
        if last.is_ascii_whitespace() { s = rest } else { break }
    }
    s
}
