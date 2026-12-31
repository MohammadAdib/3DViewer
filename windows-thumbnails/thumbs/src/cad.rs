//! STEP and IGES previews. These files hold exact surfaces that only OpenCascade can turn into triangles, far too
//! much to build into this DLL, so the 3D Viewer desktop app does it: its `cadmesh.cjs`
//! (`electron/thumbnails/cadmesh.cjs`) runs with the app's own Node (`ELECTRON_RUN_AS_NODE`), the model piped in
//! and a binary PLY piped back, which is drawn like any other model. Without the app these files keep their icons.

use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::{ply, render, Image, Mesh};

/// File types drawn this way, registered only while the desktop app is installed.
pub const EXTENSIONS: &[&str] = &[".step", ".stp", ".iges", ".igs"];

/// The CAD format of a file (`"step"` or `"iges"`, as cadmesh.cjs takes it), from its name or a STEP file's first bytes.
pub fn kind_of(name: Option<&str>, d: &[u8]) -> Option<&'static str> {
    let ext = name.and_then(|n| n.rsplit_once('.')).map(|(_, e)| e.to_ascii_lowercase());
    match ext.as_deref() {
        Some("step" | "stp") => Some("step"),
        Some("iges" | "igs") => Some("iges"),
        _ if d.starts_with(b"ISO-10303-21") => Some("step"),
        _ => None,
    }
}

/// The model's triangles, from the app's cadmesh.cjs; gives up after `timeout`.
pub fn load(app: &Path, script: &Path, kind: &str, model: &[u8], timeout: Duration) -> Result<Mesh, String> {
    let mut cmd = Command::new(app);
    cmd.arg(script).arg(kind);
    cmd.env("ELECTRON_RUN_AS_NODE", "1");
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| format!("couldn't start {}: {e}", app.display()))?;

    // In and out at once, so neither side waits on a full pipe
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let data = model.to_vec();
    let writer = std::thread::spawn(move || {
        let _ = stdin.write_all(&data); // it may stop reading early: a file it can't open
    });
    let mut stdout = child.stdout.take().ok_or("no stdout")?;
    let reader = std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.read_to_end(&mut out);
        out
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(15)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("timed out".into());
            }
            Err(e) => return Err(e.to_string()),
        }
    };
    let _ = writer.join();
    let ply = reader.join().map_err(|_| "reading the triangles failed")?;
    if !status.success() {
        return Err(format!("cadmesh: {status}"));
    }
    ply::load(&ply)
}

/// Renders a `size`×`size` thumbnail of a STEP or IGES model, or `None` if the app couldn't read it.
pub fn thumbnail(app: &Path, script: &Path, kind: &str, model: &[u8], size: u32, timeout: Duration) -> Option<Image> {
    render::render(&load(app, script, kind, model, timeout).ok()?, size)
}
