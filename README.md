# 3D Viewer

A fast 3D model viewer and converter for STEP, IGES, STL, glTF, OBJ and more.
Use it [in your browser](https://mohammadadib.github.io/3DViewer/), where nothing is uploaded and it works offline once loaded,
or install the desktop app for Windows, macOS and Linux.

**[Open in browser](https://mohammadadib.github.io/3DViewer/)** &nbsp;·&nbsp;
**[Download for Windows, macOS, Linux](https://github.com/MohammadAdib/3DViewer/releases/latest)** &nbsp;·&nbsp;
**[File Explorer thumbnails](#file-explorer-thumbnails-windows)**

![3D Viewer showing a drone model with the lighting panel open](docs/screenshots/hero.jpg)

<table>
  <tr>
    <td><img src="docs/screenshots/explode.jpg" alt="Model separated into its loose parts and exploded"></td>
    <td><img src="docs/screenshots/gold.jpg" alt="Rover with the gold material preset"></td>
  </tr>
  <tr>
    <td align="center"><b>Explode into loose parts</b>, then export each one</td>
    <td align="center"><b>Material presets</b> and custom PBR surfaces</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/xray.jpg" alt="Submarine in X-ray mode"></td>
    <td><img src="docs/screenshots/chrome.jpg" alt="Plane in chrome under the sunset environment"></td>
  </tr>
  <tr>
    <td align="center"><b>X-ray</b>, normals, wireframe, edges and section cuts</td>
    <td align="center"><b>Six lighting environments</b> with soft shadows</td>
  </tr>
</table>

## Download

| Platform | File on the [latest release](https://github.com/MohammadAdib/3DViewer/releases/latest) |
| --- | --- |
| Windows 10 / 11 | `3DViewer-Setup-<version>.exe` |
| macOS, Apple silicon | `3DViewer-<version>-arm64.dmg` |
| macOS, Intel | `3DViewer-<version>-x64.dmg` |
| Linux (x64) | `3DViewer-<version>-x86_64.AppImage` |

- **Windows:** installs for your account only, no admin needed. The installers aren't code-signed yet, so
  SmartScreen may ask first: *More info › Run anyway*. It also sets up the
  [File Explorer thumbnails](#file-explorer-thumbnails-windows).
- **macOS:** the app isn't notarized yet. After the first launch is blocked, open
  *System Settings › Privacy & Security* and click *Open Anyway*.
- **Linux:** make the AppImage executable (`chmod +x`) and run it. If it doesn't start on a recent Ubuntu,
  install `libfuse2` (`libfuse2t64` on 24.04 and later).

The desktop app checks for updates when it starts. If no model is open, it installs the update right away;
otherwise it asks, or installs when you quit. Unsigned Mac builds can't update themselves, so on a Mac it
shows a link to the new version instead.

You can also install the web version from your browser (the install button at the top right). Once installed,
it registers as an **Open with…** handler for model files.

## Formats

| Open | Export |
| --- | --- |
| **STEP / STP**, **IGES / IGS**, BREP (OpenCascade WASM, in a worker) | **STL** (binary & ASCII) |
| **STL**, **glTF / GLB** (Draco, KTX2, Meshopt), **OBJ + MTL** | **OBJ** |
| FBX, 3MF, PLY, Collada (DAE), 3DS, AMF, USD/USDZ, VRML, PCD | **GLB / glTF**, PLY, USDZ |

Drop multiple files, or a whole folder, to load sidecar `.mtl`, `.bin` and texture files. The desktop app finds them
next to the model automatically.

## Features

- **Lighting:** environment presets (Studio, Lightbox, Overcast, Sunset, Neon, Moonlight), key light direction,
  color and intensity, exposure and tone mapping, soft shadows
- **Materials:** presets (ceramic, clay, chrome, gold, glass…), any color, metalness, roughness, clearcoat and
  transmission, plus normals and X-ray modes
- **Display:** wireframe, CAD-style edge lines, flat shading, section cuts on X/Y/Z
- **Camera:** perspective or orthographic, view gizmo, standard views, auto-rotate, double-click to set the pivot
- **Navigation:** mouse, touch, and Blender-style touchpad (two-finger orbit, Shift to pan, pinch to zoom)
- **Parts:** separate a model into its loose parts with an animated explode, toggle parts on and off, export each part
  to its own file in a folder
- **Orientation:** rotate the part, with 90° flips on any axis; exports keep the rotation
- **CAD export:** choose the tessellation detail when converting STEP/IGES, with a triangle count and file size estimate
- **Mesh check and repair:** finds holes, non-manifold edges, flipped normals and more, then fixes them for printing
- **Measuring and info:** point-to-point measuring, model stats, bounding-box dimensions, animation playback
- **Capture:** hi-res PNG screenshots and 360° turntable video
- `?url=<model-url>` opens a remote model

Press <kbd>?</kbd> in the app for keyboard shortcuts.

## File Explorer thumbnails (Windows)

![File Explorer thumbnails for GLB files](docs/screenshots/thumbnails.png)

An optional add-on that shows real previews of **STL, OBJ, PLY, 3MF and GLB** files in File Explorer, instead of
blank icons. The Windows desktop installer sets it up, or you can get it on its own:
[`3DViewer-Thumbnails-Setup.exe`](https://github.com/MohammadAdib/3DViewer/releases/latest/download/3DViewer-Thumbnails-Setup.exe).
It's a small native handler written in Rust; see [`windows-thumbnails/`](windows-thumbnails/README.md).

## Develop

```bash
npm install
npm run dev      # http://localhost:5173/3DViewer/
npm run build    # type-check + production build to dist/
```

Pushing to `main` builds and deploys the site to GitHub Pages (`.github/workflows/deploy.yml`).

The desktop app (`electron/`) wraps the same build with [Electron](https://www.electronjs.org) and serves it
from inside the app, so it works offline:

```bash
npm --prefix electron install
npm run desktop                 # build the site and run it in Electron
npm --prefix electron run pack  # package for this OS into electron/release/
npm --prefix electron run smoke # launch the packaged app on a test model
```

To release, bump `version` in `electron/package.json` and push a matching tag (`v1.2.3`).
`.github/workflows/desktop.yml` builds Windows, macOS and Linux and opens each packaged app on a test model.
It publishes the release only if all three pass, and installed apps update from that release.

Built with [three.js](https://threejs.org), [occt-import-js](https://github.com/kovacsv/occt-import-js),
[vite-plugin-pwa](https://vite-pwa-org.netlify.app) and [Electron](https://www.electronjs.org).
