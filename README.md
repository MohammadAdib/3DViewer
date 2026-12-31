<img src="public/favicon.svg" width="112" align="right" alt="">

# 3D Viewer

A fast 3D model viewer and converter for STEP, IGES, STL, glTF, OBJ and more.
Use it [in your browser](https://mohammadadib.github.io/3DViewer/), where nothing is uploaded and it works offline once loaded.
To keep it on your computer, [install the desktop app](#desktop-app) for Windows, macOS and Linux, or
[install the web app](#web-app) from Chrome or Edge.

**[Open in browser](https://mohammadadib.github.io/3DViewer/)** &nbsp;·&nbsp;
**[Download for Windows, macOS, Linux](https://github.com/MohammadAdib/3DViewer/releases/latest)** &nbsp;·&nbsp;
**[Install the web app](#web-app)** &nbsp;·&nbsp;
**[Keyboard shortcuts](#keyboard-shortcuts)**

![3D Viewer on Windows showing an RTX 4090 circuit board, 5.9 million triangles, with the lighting panel open](docs/screenshots/gpu.jpg)

<table>
  <tr>
    <td><img src="docs/screenshots/gpu_explode.jpg" alt="The RTX 4090 board separated into its 3,077 loose parts"></td>
    <td><img src="docs/screenshots/car_chrome.jpg" alt="McLaren P1 with the chrome material preset"></td>
  </tr>
  <tr>
    <td align="center"><b>Explode into loose parts</b>, then export each one</td>
    <td align="center"><b>Material presets</b> and custom PBR surfaces</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/car_xray.jpg" alt="McLaren P1 in X-ray mode"></td>
    <td><img src="docs/screenshots/a10_sunset.jpg" alt="A-10C under the sunset environment"></td>
  </tr>
  <tr>
    <td align="center"><b>X-ray</b>, normals, wireframe, edges and section cuts</td>
    <td align="center"><b>Six lighting environments</b> with soft shadows</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/car.jpg" alt="McLaren P1 with its original materials"></td>
    <td><img src="docs/screenshots/grass.jpg" alt="Patch of grass made of 9,437 meshes"></td>
  </tr>
  <tr>
    <td align="center"><b>Original materials and textures</b> from glTF, FBX, OBJ and more</td>
    <td align="center"><b>Big scenes</b>: 9,437 meshes in under a second</td>
  </tr>
</table>

## Install

Both give 3D Viewer its own window and icon and work offline. The desktop app also finds the `.mtl`, `.bin` and
texture files next to a model by itself, and on Windows it adds [File Explorer thumbnails](#file-explorer-thumbnails-windows).

### Desktop app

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

It shows up in **Open with…** for model files on Windows and macOS, without taking over the app that already opens them.
On Windows the app's top bar is also the window's title bar.

The desktop app checks for updates when it starts and downloads them in the background, then asks whether to restart
and update now. If you choose Later, the update installs when you close the app. Unsigned Mac builds can't update
themselves, so on a Mac it shows a link to the new version instead.

### Web app

Open [3D Viewer](https://mohammadadib.github.io/3DViewer/) in Chrome or Edge and click the install button at the top
right, or the install icon in the address bar. Once installed it registers as an **Open with…** handler for model files.
When a new version is out it updates right away if no model is open, and otherwise asks before reloading.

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
- **Recent files:** the home screen lists the models you've opened, with a preview of each, to open again in a click
  (desktop app, Chrome and Edge; the list keeps where each file is, not a copy of it)
- `?url=<model-url>` opens a remote model

## Keyboard shortcuts

| | |
| --- | --- |
| `O` / `Ctrl+O` | Open files |
| `1` … `6` | Front, back, left, right, top, bottom view |
| `0` | Isometric view |
| `F` | Fit the model in view |
| `P` | Perspective / orthographic |
| `R` | Auto-rotate |
| `G` | Grid |
| `W` / `E` | Wireframe / edge lines |
| `X` | Section cut along X, Y, Z, then off |
| `M` | Measure |
| `D` | Mesh check and repair |
| `I` | Model info |
| `S` | Screenshot |
| `H` | Show or hide the panel |
| `Esc` | Close or cancel |
| `?` | Show the shortcuts in the app |

Drag to orbit, right-drag to pan, scroll to zoom, and double-click to set the point the camera orbits around.
On a touchpad, swipe with two fingers to orbit (hold `Shift` to pan) and pinch to zoom. On a Mac, `Ctrl` is `⌘`.

## File Explorer thumbnails (Windows)

![File Explorer thumbnails for GLB files](docs/screenshots/thumbnails.png)

An optional add-on that shows real previews of **STL, OBJ, PLY, 3MF and GLB** files in File Explorer, instead of
blank icons, and of **STEP and IGES** files when the desktop app is installed. The Windows desktop installer sets it up,
or you can get it on its own:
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

Screenshot models, from Sketchfab: [PCB NVIDIA RTX 4090 Graphic Card](https://sketchfab.com/3d-models/pcb-nvidia-rtx-4090-graphic-card-0eeef36c440f44f586501532dd61bba0)
by [damongraphics](https://sketchfab.com/damongraphics) and
[A-10C with GBU-39 SDB](https://sketchfab.com/3d-models/a-10c-with-gbu-39-sdb-254f519c80b64416b79dab6d67dfcc31)
by [Jeyhun1985](https://sketchfab.com/Jeyhun1985), both [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/) and shown as rendered in 3D Viewer;
[AC - Mclaren P1](https://sketchfab.com/3d-models/ac-mclaren-p1-free-747cedadc302451db61deafc85941395) by [Meshava](https://sketchfab.com/7093)
and [Patch of Grass](https://sketchfab.com/3d-models/patch-of-grass-74d524a8fb4246fe9aaac63bcd5dec58) by
[assetfactory](https://sketchfab.com/assetfactory), under the Sketchfab Standard license.

Built with [three.js](https://threejs.org), [occt-import-js](https://github.com/kovacsv/occt-import-js),
[vite-plugin-pwa](https://vite-pwa-org.netlify.app) and [Electron](https://www.electronjs.org).
