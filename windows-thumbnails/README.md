# 3D Viewer Thumbnails for Windows

A small File Explorer add-on that shows real previews of 3D model files instead of blank
icons, drawn the way 3D Viewer shows them: grey parts, soft studio lighting, front-right view.

Supported: **STL** (binary and ASCII), **OBJ**, **PLY** (with vertex/face colours), **3MF**
(including PrusaSlicer / Orca / Bambu projects and colours) and **GLB** (including
meshopt-compressed and quantised files; Draco-compressed parts are skipped).

**STEP** and **IGES** too (with their colours) when the 3D Viewer desktop app is installed: only OpenCascade can
read them, and the app has it. Each takes a second or a few to draw; one that takes over a minute keeps its icon.

Files over 512 MB keep their icon.

![Thumbnails drawn by the add-on](../docs/screenshots/thumbnails.png)

A web app can't do this on its own: Explorer only takes previews from native thumbnail
handlers, so this is a separate, optional download.

## Install

The [3D Viewer desktop app](../README.md#desktop-app) installer for Windows sets this up for you. To install it on
its own, download
[`3DViewer-Thumbnails-Setup.exe`](https://github.com/MohammadAdib/3DViewer/releases/latest/download/3DViewer-Thumbnails-Setup.exe)
and run it.

- Installs for your Windows account only, no admin rights needed
  (`%LOCALAPPDATA%\Programs\3D Viewer Thumbnails`).
- Remove it from **Settings › Apps › Installed apps**, or run
  `uninstall.exe /uninstall` in that folder. Add `/quiet` to either for no dialogs.
- It only adds previews; it doesn't change which app opens your files.

## How it works

- `thumbs/` — the DLL Explorer loads (`IThumbnailProvider` + `IInitializeWithStream`,
  so it runs in Explorer's isolated thumbnail process). It parses the file and renders it
  with a small software rasteriser: supersampled, flat-shaded, Blender-style outline,
  transparent background. Registration is per user under `HKCU\Software\Classes`.
- STEP and IGES (`thumbs/src/cad.rs`): the DLL runs the desktop app's
  [`cadmesh.cjs`](../electron/thumbnails/cadmesh.cjs) with the app's own Node (`ELECTRON_RUN_AS_NODE`), the model
  piped in and a binary PLY piped back, at most two at once. The app's installer
  ([`installer.nsh`](../electron/build/installer.nsh)) says where the app is (`HKCU\Software\com.mohammadadib.viewer3d`),
  and the DLL registers for these files only while the app is there and no other program previews them.
- `setup/` — a one-file installer that embeds the DLL, copies it into place, registers it
  and adds the Apps entry.

## Build

Needs Rust (MSVC toolchain) and the Windows SDK (for `rc.exe`, included with Visual Studio's
C++ workload).

```powershell
./build.ps1          # → dist\3DViewer-Thumbnails-Setup.exe
```

Try the renderer without installing anything:

```powershell
cargo run --release --example render -- model.stl out.png 256
cargo run --release --example comtest -- target\release\viewer3d_thumbs.dll model.stl out.png
```

Pushing a `thumbnails-v*` tag builds and publishes a standalone release (`.github/workflows/thumbnails.yml`).
Those releases aren't marked *latest*, because the desktop app updates from the latest release. Every desktop
release builds and attaches `3DViewer-Thumbnails-Setup.exe` too, so the `releases/latest/download/` link always works.
