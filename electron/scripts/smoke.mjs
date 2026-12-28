// Launches the packaged app (release/<platform>-unpacked) with a generated STL and checks that
// it renders: no console errors, model loaded. Used by CI; run locally after `npm run pack`.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url))) // electron/
const out = path.join(root, 'release', 'smoke')
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

// a 20 mm binary STL cube
const v = (i) => [i & 1 ? 20 : 0, i & 2 ? 20 : 0, i & 4 ? 20 : 0]
const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]
const tris = quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]])
const stl = Buffer.alloc(84 + tris.length * 50)
stl.write('smoke test cube', 0)
stl.writeUInt32LE(tris.length, 80)
tris.forEach((t, i) => t.forEach((k, j) => v(k).forEach((x, a) => stl.writeFloatLE(x, 84 + i * 50 + 12 + j * 12 + a * 4))))
const model = path.join(out, 'cube.stl')
fs.writeFileSync(model, stl)

const exe = {
  win32: path.join(root, 'release', 'win-unpacked', '3D Viewer.exe'),
  darwin: path.join(root, 'release', process.arch === 'arm64' ? 'mac-arm64' : 'mac', '3D Viewer.app', 'Contents', 'MacOS', '3D Viewer'),
  linux: path.join(root, 'release', 'linux-unpacked', '3d-viewer'),
}[process.platform]
if (!fs.existsSync(exe)) {
  console.error(`packaged app not found: ${exe}`)
  process.exit(1)
}
// Linux CI runners have no GPU, and Chromium won't make a WebGL context on Xvfb's Mesa, so use
// its software renderer there (SMOKE_SOFTWARE_GL=1 forces it on other OSes too).
const softwareGL = process.platform === 'linux' || process.env.SMOKE_SOFTWARE_GL === '1'
const args = [
  model,
  ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
  ...(softwareGL ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : []),
]
const run = spawnSync(exe, args, { env: { ...process.env, VIEWER_SMOKE: out }, timeout: 150_000, stdio: 'inherit' })

let report = null
try {
  report = JSON.parse(fs.readFileSync(path.join(out, 'smoke.json'), 'utf8'))
} catch {}
console.log(JSON.stringify(report ?? { error: 'no report', exit: run.status, signal: run.signal }, null, 2))
process.exit(run.status === 0 && report?.page?.hasModel && !report.errors.length ? 0 : 1)
