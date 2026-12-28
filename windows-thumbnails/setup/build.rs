//! Embeds the already-built thumbnail DLL, plus the icon, version info and manifest.
//! Build the DLL first (see build.ps1): cargo build --release -p viewer3d_thumbs

use std::path::PathBuf;
use std::{env, fs};

fn main() {
    let dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let dll = env::var("THUMBS_DLL")
        .map(PathBuf::from)
        .unwrap_or_else(|_| dir.join("../target/release/viewer3d_thumbs.dll"));
    println!("cargo:rerun-if-env-changed=THUMBS_DLL");
    println!("cargo:rerun-if-changed={}", dll.display());
    println!("cargo:rerun-if-changed=assets");
    if !dll.exists() {
        panic!("{} not found; build it first: cargo build --release -p viewer3d_thumbs", dll.display());
    }
    println!("cargo:rustc-env=THUMBS_DLL={}", dll.canonicalize().unwrap().display());

    // resource script with the crate version filled in
    let ver = env::var("CARGO_PKG_VERSION").unwrap();
    let nums: Vec<&str> = ver.split(['.', '-']).take(3).collect();
    let commas = format!("{},{},{},0", nums[0], nums[1], nums[2]);
    let esc = |p: PathBuf| p.display().to_string().replace('\\', "\\\\");
    let rc = format!(
        r#"#include <winver.h>
1 ICON "{icon}"
1 24 "{manifest}"
VS_VERSION_INFO VERSIONINFO
FILEVERSION {commas}
PRODUCTVERSION {commas}
FILEOS VOS_NT_WINDOWS32
FILETYPE VFT_APP
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904B0"
    BEGIN
      VALUE "CompanyName", "Mohammad Adib"
      VALUE "FileDescription", "3D Viewer Thumbnails Setup"
      VALUE "FileVersion", "{ver}"
      VALUE "ProductName", "3D Viewer Thumbnails"
      VALUE "ProductVersion", "{ver}"
      VALUE "OriginalFilename", "3DViewer-Thumbnails-Setup.exe"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1200
  END
END
"#,
        icon = esc(dir.join("assets/app.ico")),
        manifest = esc(dir.join("assets/setup.manifest")),
    );
    let out = PathBuf::from(env::var("OUT_DIR").unwrap()).join("setup.rc");
    fs::write(&out, rc).unwrap();
    embed_resource::compile(&out, embed_resource::NONE).manifest_required().unwrap();
}
