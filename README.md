# 3D Viewer

**Live:** https://mohammadadib.github.io/3DViewer/

A fast, installable (PWA) 3D model viewer & converter that runs entirely in the browser — nothing is uploaded.
Also available as a desktop app for Windows, macOS and Linux.

## Formats

| Open | Export |
| --- | --- |
| **STEP / STP**, **IGES / IGS**, BREP (OpenCascade WASM, in a worker) | **STL** (binary & ASCII) |
| **STL**, **glTF / GLB** (Draco, KTX2, Meshopt), **OBJ + MTL** | **OBJ** |
| FBX, 3MF, PLY, Collada (DAE), 3DS, AMF, USD/USDZ, VRML, PCD | **GLB / glTF**, PLY, USDZ |

Drop multiple files (or a whole folder) to load sidecar `.mtl`, `.bin` and textures.

## Features

- Environment lighting presets (Studio, Lightbox, Overcast, Sunset, Neon, Moonlight), key light direction / color / intensity, exposure & tone mapping, soft shadows
- Material override: presets (ceramic, clay, chrome, gold, glass…), any color, metalness / roughness / clearcoat / transmission, normals and X-ray modes
- Wireframe, CAD-style edge lines, flat shading, section cuts on X/Y/Z
- Perspective / orthographic, view gizmo, standard views, auto-rotate, double-click to set pivot
- Point-to-point measuring, model stats & bounding-box dimensions, parts list with visibility toggles, animation playback
- Hi-res PNG screenshots and 360° turntable video recording
- Works offline; once installed, it registers as an **Open with…** handler for model files
- `?url=<model-url>` opens a remote model

Press <kbd>?</kbd> in the app for keyboard shortcuts.

## Desktop app

Installers for Windows, macOS and Linux are on the [releases page](https://github.com/MohammadAdib/3DViewer/releases/latest).
The desktop app is the same viewer, bundled with [Electron](https://www.electronjs.org) (`electron/`):

- Opens model files from Explorer / Finder ("Open with", double-click) with proper file-type icons
- Brings along an OBJ's `.mtl` and textures, a glTF's `.bin` and images, a DAE's images
- Works fully offline and checks for updates when it starts; an update installs right away if nothing
  is open, otherwise when you choose (or on quit). macOS builds aren't signed yet, so on a Mac the app
  links to new versions instead of installing them, and first launch needs *System Settings › Privacy &
  Security › Open Anyway*.
- On Windows it also installs the File Explorer thumbnail add-on below

## File Explorer thumbnails (Windows)

An optional add-on that shows real previews of STL, OBJ, PLY, 3MF and GLB files in File Explorer.
See [`windows-thumbnails/`](windows-thumbnails/README.md).

## Develop

```bash
npm install
npm run dev      # http://localhost:5173/3DViewer/
npm run build    # type-check + production build to dist/
```

Pushing to `main` builds and deploys to GitHub Pages via `.github/workflows/deploy.yml`.

Desktop app:

```bash
npm --prefix electron install
npm run desktop                 # build the site and run it in Electron
npm --prefix electron run pack  # package for this OS into electron/release/
npm --prefix electron run smoke # launch the packaged app on a test model
```

Pushing a `v*` tag that matches `electron/package.json`'s version builds all three platforms
(`.github/workflows/desktop.yml`), smoke-tests them and publishes the release that installed apps update from.

Built with [three.js](https://threejs.org), [occt-import-js](https://github.com/kovacsv/occt-import-js) and [vite-plugin-pwa](https://vite-pwa-org.netlify.app).
