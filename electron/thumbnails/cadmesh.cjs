// Turns a STEP, IGES or BREP model into triangles for the File Explorer thumbnail handler (windows-thumbnails/), which
// draws them as it draws a PLY. Only OpenCascade can read these files, and the handler is a small native DLL, so it
// runs this with the desktop app's own Node, the model on stdin and a binary PLY on stdout (Explorer may run handlers
// where they can't write files):
//   ELECTRON_RUN_AS_NODE=1 "3D Viewer.exe" cadmesh.cjs <step | iges | brep>
// Exits 0 with the PLY written, 2 if the model has no surfaces to draw, 1 if it couldn't be read.
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const kind = process.argv[2]
if (!['step', 'iges', 'brep'].includes(kind)) {
  console.error('usage: cadmesh.cjs <step | iges | brep>  (model on stdin, PLY on stdout)')
  process.exit(1)
}

/** OpenCascade (occt-import-js): next to this script, or from the repo's node_modules when run from a checkout. */
function occtModule() {
  const own = path.join(__dirname, 'occt-import-js.js')
  return require(fs.existsSync(own) ? own : 'occt-import-js')
}

/** Its WebAssembly: the app's copy of the site already carries it, so the installer doesn't carry it twice. */
function occtWasm() {
  const assets = path.join(__dirname, '..', 'web', 'assets')
  const inSite = fs.existsSync(assets) && fs.readdirSync(assets).find((n) => /^occt-import-js.*\.wasm$/.test(n))
  return fs.readFileSync(inSite ? path.join(assets, inSite) : require.resolve('occt-import-js/dist/occt-import-js.wasm'))
}

/** All of a buffer, written to a pipe (which can take less than asked). */
function writeAll(fd, data) {
  for (let at = 0; at < data.length; ) at += fs.writeSync(fd, data, at, data.length - at)
}

const byte = (c) => Math.max(0, Math.min(255, Math.round(c * 255)))

/** One binary PLY: positions, then triangles with a colour each when the model has any colours. */
function toPly(meshes) {
  let verts = 0
  let tris = 0
  let colored = false
  for (const m of meshes) {
    verts += m.attributes.position.array.length / 3
    tris += m.index.array.length / 3
    if (m.color || (m.brep_faces ?? []).some((f) => f.color)) colored = true
  }
  if (!tris) return null
  const header = Buffer.from(
    [
      'ply',
      'format binary_little_endian 1.0',
      `element vertex ${verts}`,
      'property float x',
      'property float y',
      'property float z',
      `element face ${tris}`,
      'property list uchar uint vertex_indices',
      ...(colored ? ['property uchar red', 'property uchar green', 'property uchar blue'] : []),
      'end_header',
      '',
    ].join('\n'),
  )
  const faceBytes = 13 + (colored ? 3 : 0)
  const body = Buffer.alloc(verts * 12 + tris * faceBytes)
  let at = 0
  for (const m of meshes) {
    for (const v of m.attributes.position.array) at = body.writeFloatLE(v, at)
  }
  let base = 0
  for (const m of meshes) {
    const idx = m.index.array
    const n = idx.length / 3
    // A colour per triangle: its B-Rep face's, else the part's, else the viewer's grey
    const rgb = new Array(n).fill(m.color ?? null)
    for (const f of m.brep_faces ?? []) if (f.color) for (let t = f.first; t <= f.last && t < n; t++) rgb[t] = f.color
    for (let t = 0; t < n; t++) {
      at = body.writeUInt8(3, at)
      for (let k = 0; k < 3; k++) at = body.writeUInt32LE(base + idx[t * 3 + k], at)
      if (colored) {
        const c = rgb[t] ?? [0.8, 0.8, 0.8]
        for (let k = 0; k < 3; k++) at = body.writeUInt8(byte(c[k]), at)
      }
    }
    base += m.attributes.position.array.length / 3
  }
  return Buffer.concat([header, body])
}

occtModule()({ wasmBinary: occtWasm(), print: () => {}, printErr: () => {} })
  .then((occt) => {
    const data = new Uint8Array(fs.readFileSync(0))
    // Coarser than the app's default: a preview is a few hundred pixels across
    const params = { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.002, angularDeflection: 0.5 }
    const res = kind === 'iges' ? occt.ReadIgesFile(data, params) : kind === 'brep' ? occt.ReadBrepFile(data, params) : occt.ReadStepFile(data, params)
    if (!res || !res.success) process.exit(1)
    const ply = toPly(res.meshes)
    if (!ply) process.exit(2)
    writeAll(1, ply)
    process.exit(0)
  })
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
