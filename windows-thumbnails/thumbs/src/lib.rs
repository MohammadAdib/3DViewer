//! File Explorer thumbnails for 3D model files, rendered in the 3D Viewer's style.

pub mod cad;
pub mod mesh;
pub mod render;
mod glb;
mod obj;
mod ply;
mod stl;
mod threemf;

#[cfg(windows)]
mod com;

pub use mesh::Mesh;
pub use render::Image;

/// File types the thumbnail handler registers for (and [`cad::EXTENSIONS`] while the desktop app is installed).
pub const EXTENSIONS: &[&str] = &[".stl", ".obj", ".ply", ".3mf", ".glb"];

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind { Stl, Obj, Ply, ThreeMf, Glb }

/// Picks the format from the file name if we have one, otherwise from the content.
pub fn kind_of(name: Option<&str>, d: &[u8]) -> Option<Kind> {
    if d.starts_with(b"glTF") { return Some(Kind::Glb) }
    if d.starts_with(b"PK\x03\x04") { return Some(Kind::ThreeMf) }
    if d.len() >= 3 && d[..3].eq_ignore_ascii_case(b"ply") { return Some(Kind::Ply) }
    let ext = name.and_then(|n| n.rsplit_once('.')).map(|(_, e)| e.to_ascii_lowercase());
    match ext.as_deref() {
        Some("stl") => Some(Kind::Stl),
        Some("obj") => Some(Kind::Obj),
        _ if stl::looks_like(d) => Some(Kind::Stl),
        _ => Some(Kind::Obj),
    }
}

pub fn load(d: &[u8], name: Option<&str>) -> Result<Mesh, String> {
    match kind_of(name, d).ok_or("unknown format")? {
        Kind::Stl => stl::load(d),
        Kind::Obj => obj::load(d),
        Kind::Ply => ply::load(d),
        Kind::ThreeMf => threemf::load(d),
        Kind::Glb => glb::load(d),
    }
}

/// Renders a `size`×`size` thumbnail, or `None` if the file has no drawable triangles.
pub fn thumbnail(d: &[u8], name: Option<&str>, size: u32) -> Option<Image> {
    let mesh = load(d, name).ok()?;
    render::render(&mesh, size)
}
