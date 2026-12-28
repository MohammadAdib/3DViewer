// 3D Viewer desktop app: the same web build, served from inside the app (works offline),
// with OS file associations, sidecar files for OBJ/glTF/DAE, and updates from GitHub Releases.
'use strict'

const { app, BrowserWindow, Menu, ipcMain, net, protocol, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

/** Vite's `base` for the web build (vite.config.ts). */
const BASE = '/3DViewer/'
const ORIGIN = 'app://viewer'
const WEB = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..', 'dist')
/** Unsigned macOS builds can't replace themselves (Squirrel.Mac checks the signature); they link to the release instead. */
const MAC_SIGNED = false
const RELEASES = 'https://github.com/MohammadAdib/3DViewer/releases'

/** Keep in sync with FORMATS in src/loaders.ts. */
const MODEL_EXTS = new Set(['stl', 'step', 'stp', 'iges', 'igs', 'brep', 'brp', 'glb', 'gltf', 'obj', 'fbx', '3mf', 'ply', 'dae', '3ds', 'amf', 'wrl', 'vrml', 'usdz', 'usda', 'usdc', 'usd', 'pcd'])
const SIDECAR_BUDGET = 512 * 1024 * 1024

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } },
])
// Launch speed: Chromium starts its helper processes one at a time, and where security software checks each new
// process (e.g. Defender for Endpoint) every launch costs 300-700 ms. The network service only serves the bundled
// page and the update check here, so running it inside this process saves a launch before the page's own (~0.8 s).
app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2')

let win = null
let rendererReady = false
let pendingPaths = []
let updateState = null // last update message, replayed when the page (re)loads

const extOf = (p) => path.extname(p).slice(1).toLowerCase()
const isModel = (p) => MODEL_EXTS.has(extOf(p))

/** Model paths in a command line (first launch, or a second launch forwarded to this one). */
function modelArgs(argv) {
  return argv.slice(1).filter((a) => !a.startsWith('-') && isModel(a) && fs.existsSync(a)).map((a) => path.resolve(a))
}

// ------------------------------------------------------------------ single instance + OS file opens
const smoke = process.env.VIEWER_SMOKE // automated check: open a file, screenshot, quit
if (!smoke && !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv) => {
    openPaths(modelArgs(argv))
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
  // macOS delivers files (Finder "Open With", dock drops) through this event, possibly before `ready`
  app.on('open-file', (e, p) => {
    e.preventDefault()
    openPaths([p])
  })
  pendingPaths.push(...modelArgs(process.argv))
  app.whenReady().then(start)
}

app.on('window-all-closed', () => app.quit())

function start() {
  protocol.handle('app', serveWeb)
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]))
  } else {
    Menu.setApplicationMenu(null) // the app has its own toolbar and shortcuts
  }
  ipcMain.on('desktop:ready', (e) => {
    if (e.sender !== win?.webContents) return
    rendererReady = true
    flushPaths()
    if (updateState) win.webContents.send('desktop:update', updateState)
  })
  // Not silent, so the installer's progress shows while the window is gone; it reopens the app when done.
  ipcMain.handle('desktop:open-path', (e, p) => {
    if (e.sender !== win?.webContents || typeof p !== 'string' || !isModel(p) || !fs.existsSync(p)) return false
    openPaths([p])
    return true
  })
  ipcMain.on('desktop:restart-to-update', () => require('electron-updater').autoUpdater.quitAndInstall(false, true))
  createWindow()
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow())
  if (smoke) runSmokeTest()
  else win.webContents.once('did-finish-load', () => setTimeout(checkForUpdates, 2000)) // keep it off the launch path
}

/** Serves the web build: app://viewer/3DViewer/... → <resources>/web/... */
async function serveWeb(req) {
  const { pathname } = new URL(req.url)
  let rel = decodeURIComponent(pathname)
  rel = rel.startsWith(BASE) ? rel.slice(BASE.length) : rel.replace(/^\/+/, '')
  const file = path.resolve(WEB, rel || 'index.html')
  if (file !== WEB && !file.startsWith(WEB + path.sep)) return new Response('Forbidden', { status: 403 })
  try {
    const stat = await fs.promises.stat(file)
    return net.fetch(pathToFileURL(stat.isDirectory() ? path.join(file, 'index.html') : file).toString())
  } catch {
    return new Response('Not found', { status: 404 })
  }
}

// ------------------------------------------------------------------ window
const stateFile = () => path.join(app.getPath('userData'), 'window.json')

function createWindow() {
  let saved = {}
  try {
    saved = JSON.parse(fs.readFileSync(stateFile(), 'utf8'))
  } catch {}
  win = new BrowserWindow({
    width: saved.width ?? 1400,
    height: saved.height ?? 900,
    x: saved.x,
    y: saved.y,
    minWidth: 640,
    minHeight: 460,
    title: '3D Viewer',
    backgroundColor: '#0a0b10',
    show: false,
    autoHideMenuBar: true,
    // Windows: no system title bar. The page's top bar takes its place and Windows draws its buttons, with snap
    // layouts, over the page's top right corner (style.css .own-bar). Its height matches the top bar's.
    ...(process.platform === 'win32' && {
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#00000000', symbolColor: '#e8ebf2', height: 58 },
    }),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, spellcheck: false },
  })
  // Show the window right away (painted in backgroundColor) rather than after the page's first paint, which
  // waits on the renderer process starting.
  if (saved.maximized) win.maximize()
  if (!smoke) win.show()
  win.on('close', () => {
    try {
      fs.writeFileSync(stateFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }))
    } catch {}
  })
  win.on('closed', () => {
    win = null
    rendererReady = false
  })

  const wc = win.webContents
  wc.on('did-start-loading', () => (rendererReady = false))
  // links leave the app; the app itself never navigates away
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  wc.on('will-navigate', (e, url) => {
    if (url.startsWith(ORIGIN)) return
    e.preventDefault()
    if (/^https?:/i.test(url)) shell.openExternal(url)
  })
  // exports: native Save dialog, starting in the folder used last time
  wc.session.on('will-download', (_e, item) => {
    item.setSaveDialogOptions({ defaultPath: path.join(lastSaveDir(), item.getFilename()) })
    item.once('done', (_ev, state) => state === 'completed' && rememberSaveDir(path.dirname(item.getSavePath())))
  })
  // Launched with a file: `?open` makes the page show a spinner, not the home screen, until it arrives.
  const launchFile = pendingPaths.at(-1)
  win.loadURL(ORIGIN + BASE + (launchFile ? `?open=${encodeURIComponent(path.basename(launchFile))}` : ''))
}

let saveDir = null
function lastSaveDir() {
  if (saveDir) return saveDir
  try {
    saveDir = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'save.json'), 'utf8')).dir
  } catch {}
  return saveDir && fs.existsSync(saveDir) ? saveDir : app.getPath('downloads')
}
function rememberSaveDir(dir) {
  saveDir = dir
  try {
    fs.writeFileSync(path.join(app.getPath('userData'), 'save.json'), JSON.stringify({ dir }))
  } catch {}
}

// ------------------------------------------------------------------ opening files
function openPaths(paths) {
  pendingPaths.push(...paths.filter(isModel))
  flushPaths()
}

async function flushPaths() {
  if (!win || !rendererReady || !pendingPaths.length) return
  const next = pendingPaths.pop() // the viewer shows one model at a time: the latest wins
  pendingPaths = []
  try {
    const files = await Promise.all([next, ...sidecars(next)].map(async (p) => ({ name: path.basename(p), data: await fs.promises.readFile(p) })))
    win?.webContents.send('desktop:open-files', files, undefined, next)
  } catch (err) {
    console.error('open failed', err)
    win?.webContents.send('desktop:open-files', [], `Couldn't open ${path.basename(next)}: ${err.code ?? err.message}`)
  }
}

/** Files a model references next to it (OBJ → MTL → textures, glTF → .bin/images, DAE → images). */
function sidecars(file) {
  const dir = path.dirname(file)
  const found = new Set()
  let budget = SIDECAR_BUDGET
  const add = (ref, base = dir) => {
    if (!ref || /^(data|https?|blob):/i.test(ref)) return
    let r = ref.trim().replace(/^["']|["']$/g, '')
    try {
      r = decodeURIComponent(r)
    } catch {}
    for (const p of [path.resolve(base, r), path.join(dir, path.basename(r.replace(/\\/g, '/')))]) {
      if (found.has(p) || p === file) return
      try {
        const st = fs.statSync(p)
        if (!st.isFile() || st.size > budget) continue
        budget -= st.size
        found.add(p)
        return p
      } catch {}
    }
  }
  const head = (p, bytes) => {
    const fd = fs.openSync(p, 'r')
    try {
      const buf = Buffer.alloc(Math.min(bytes, fs.fstatSync(fd).size))
      fs.readSync(fd, buf, 0, buf.length, 0)
      return buf.toString('utf8')
    } finally {
      fs.closeSync(fd)
    }
  }
  try {
    const ext = extOf(file)
    if (ext === 'obj') {
      for (const m of head(file, 8 << 20).matchAll(/^\s*mtllib\s+(.+?)\s*$/gm)) {
        const mtl = add(m[1])
        if (!mtl) continue
        for (const t of fs.readFileSync(mtl, 'utf8').matchAll(/^\s*(?:map_\w+|bump|disp|decal|refl|norm)\s+(.+?)\s*$/gim)) {
          add(t[1].split(/\s+/).pop(), path.dirname(mtl)) // options (-s 1 1 1 …) come first; the file is last
        }
      }
    } else if (ext === 'gltf') {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'))
      for (const b of [...(j.buffers ?? []), ...(j.images ?? [])]) add(b.uri)
    } else if (ext === 'dae') {
      for (const m of head(file, 32 << 20).matchAll(/<init_from>\s*([^<]+?)\s*<\/init_from>/g)) add(m[1].replace(/^file:\/\/\/?/i, ''))
    }
  } catch (err) {
    console.warn('sidecar scan failed', err.message)
  }
  return [...found]
}

// ------------------------------------------------------------------ updates
/**
 * Checks GitHub Releases at launch and downloads in the background. The page then asks whether to
 * restart and update now; one that's put off installs (silently) when the app is closed.
 */
function checkForUpdates() {
  if (!app.isPackaged) return
  if (process.platform === 'linux' && !process.env.APPIMAGE) return // only AppImages can self-update
  const { autoUpdater } = require('electron-updater')
  const canInstall = process.platform !== 'darwin' || MAC_SIGNED
  autoUpdater.autoDownload = canInstall
  autoUpdater.autoInstallOnAppQuit = canInstall
  const send = (state) => {
    updateState = state
    if (win && rendererReady) win.webContents.send('desktop:update', state)
  }
  autoUpdater.on('update-available', (info) => {
    if (!canInstall) send({ state: 'available', version: info.version, url: `${RELEASES}/tag/v${info.version}` })
  })
  autoUpdater.on('update-downloaded', (info) => send({ state: 'ready', version: info.version }))
  autoUpdater.on('error', (err) => console.warn('update check failed:', err?.message ?? err))
  autoUpdater.checkForUpdates().catch(() => {})
}

// ------------------------------------------------------------------ smoke test (CI / local)
/** VIEWER_SMOKE=<out dir> electron . <model>: waits for the model, saves a screenshot + report, quits. */
function runSmokeTest() {
  const out = path.resolve(smoke)
  fs.mkdirSync(out, { recursive: true })
  const wc = win.webContents
  const report = { errors: [], loadFailures: [] }
  const expectModel = pendingPaths.length > 0
  wc.on('console-message', (e) => {
    const level = e.level ?? e.params?.level
    if (level === 'error' || level === 3) report.errors.push(e.message ?? e.params?.message)
  })
  wc.on('did-fail-load', (_e, code, desc, url) => report.loadFailures.push({ code, desc, url }))
  wc.on('render-process-gone', (_e, d) => report.loadFailures.push({ rendererGone: d.reason }))

  let finished = false
  const finish = async (status) => {
    if (finished) return
    finished = true
    report.status = status
    const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), ms))
    try {
      report.page = await Promise.race([
        wc.executeJavaScript(`({
          url: location.href,
          title: document.title,
          hasModel: document.body.classList.contains('has-model'),
          loading: document.querySelector('.loading.show')?.innerText ?? null,
          toasts: [...document.querySelectorAll('.toast')].map((t) => t.innerText),
          desktop: typeof window.desktop,
          directoryPicker: typeof window.showDirectoryPicker,
          serviceWorker: !!navigator.serviceWorker?.controller,
          stats: document.querySelector('.stats')?.innerText?.slice(0, 300) ?? null,
        })`),
        timeout(10000),
      ])
    } catch (err) {
      report.pageError = String(err)
    }
    try {
      const img = await Promise.race([wc.capturePage(), timeout(10000)])
      fs.writeFileSync(path.join(out, 'smoke.png'), img.toPNG())
    } catch (err) {
      report.screenshotError = String(err)
    }
    fs.writeFileSync(path.join(out, 'smoke.json'), JSON.stringify(report, null, 2))
    app.exit(report.page && (report.page.hasModel || !expectModel) && !report.errors.length ? 0 : 1)
  }

  win.setSize(1200, 800)
  win.showInactive()
  setTimeout(() => finish('timeout'), 120000)
  wc.once('did-finish-load', () => {
    const started = Date.now()
    let busy = false
    const poll = setInterval(async () => {
      if (busy || finished) return
      busy = true
      try {
        const done = await wc.executeJavaScript(`document.body.classList.contains('has-model') && !document.querySelector('.loading.show')`)
        if (done || (!expectModel && Date.now() - started > 2000)) {
          clearInterval(poll)
          setTimeout(() => finish(done ? 'loaded' : 'home'), 1500) // let a few frames render
        }
      } catch {}
      busy = false
    }, 250)
  })
}
