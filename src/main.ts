import './style.css'
import { registerSW } from 'virtual:pwa-register'
import { Viewer, DEFAULTS, ENVS, formatLen, turnRotation } from './viewer'
import type { Settings, EnvId, ViewName, MaterialMode } from './viewer'
import { ACCEPT, FORMATS, cadCounter, extOf, loadFiles, tessellateCad } from './loaders'
import type { LoadedModel } from './loaders'
import { findLooseParts, splitMesh, splittableMeshes } from './parts'
import { EXPORTS, download, estimateSize } from './exporters'
import type { CadCount } from './cad.worker'
import type { ExportFormat } from './exporters'
import { DEFAULT_REPAIR, MAX_TRIANGLES, PRINT_FORMATS, analyzeMesh, gatherTriangles, issueCount, repairMesh as runRepair, repairedModel } from './health'
import type { IssueOverlay, MeshReport, RepairOptions } from './health'
import * as recents from './recents'
import type { Recent, Source } from './recents'

/** Present when running inside the desktop app (electron/preload.cjs). */
interface Desktop {
  platform: string
  onOpenFiles(cb: (files: { name: string; data: Uint8Array<ArrayBuffer> }[], error?: string, path?: string) => void): void
  /** Where a picked or dropped file is on disk ('' for files made in the page). */
  pathFor(file: File): string
  /** Opens a model (with its sidecar files) by path, like a double-click; false if it isn't there any more. */
  openPath(path: string): Promise<boolean>
  onUpdate(cb: (u: { state: 'ready' | 'available'; version: string; url?: string }) => void): void
  ready(): void
  restartToUpdate(): void
}
const desktop = (window as { desktop?: Desktop }).desktop

// The web app reloads into an update at once if nothing is open (no different from opening it again);
// otherwise, and always in the desktop app, where updating closes and reopens the window, the user picks when.
// One that's put off still lands: the web app picks it up next time it opens, the desktop app installs it on quit.
function offerUpdate(text: string, label: string, apply: () => void, { applyIfIdle = false, later = '' } = {}) {
  if (applyIfIdle && !viewer.model && !loading.classList.contains('show')) return apply()
  const note = h(
    'div',
    { class: 'toast glass update' },
    h('span', {}, text),
    h('button', { class: 'btn primary', onclick: () => (note.remove(), apply()) }, label),
    h('button', { class: 'btn ghost', onclick: () => (note.remove(), later && toast(later, 'ok', 5000)) }, 'Later'),
  )
  toasts.append(note)
}

// The desktop app serves its own copy of the site and updates through GitHub Releases instead.
const updateSW = desktop
  ? null
  : registerSW({ immediate: true, onNeedRefresh: () => offerUpdate('A new version is ready.', 'Reload', () => updateSW?.(true), { applyIfIdle: true }) })

// ------------------------------------------------------------------- helpers
type Attrs = Record<string, any>
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: (Node | string | null | false)[]) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'class') el.className = v
    else if (k === 'html') el.innerHTML = v
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const c of kids) if (c != null && c !== false) el.append(c)
  return el
}
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T

const ICON: Record<string, string> = {
  open: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/>',
  export: '<path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M4 20h16"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  video: '<rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 10 6-3v10l-6-3"/>',
  ruler: '<path d="M3 17 17 3l4 4L7 21zM7.5 12.5l2 2M10.5 9.5l2 2M13.5 6.5l2 2"/>',
  explode: '<rect x="9" y="9" width="6" height="6" rx="1"/><path d="M3 3l4 4M3 3h3.5M3 3v3.5M21 3l-4 4M21 3h-3.5M21 3v3.5M3 21l4-4M3 21h3.5M3 21v-3.5M21 21l-4-4M21 21h-3.5M21 21v-3.5"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  sliders: '<path d="M4 6h9m4 0h3M4 12h3m4 0h9M4 18h11m4 0h1M15 4v4M9 10v4M17 16v4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  fit: '<path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3"/><circle cx="12" cy="12" r="2.5"/>',
  rotate: '<path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4.5h-4.5"/>',
  grid: '<path d="M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18"/>',
  cube: '<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12 4 7.5"/>',
  section: '<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z" opacity=".45"/><path d="M2 12h20" stroke-dasharray="2.5 2.5"/>',
  edges: '<path d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
  wire: '<path d="M4 4h16v16H4zM4 4l16 16M12 4v16M4 12h16"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  paint: '<path d="M12 21a9 9 0 1 1 9-9c0 2-1.5 3-3 3h-2a2 2 0 0 0-1.5 3.3A1.7 1.7 0 0 1 12 21z"/><circle cx="7.5" cy="11" r=".6"/><circle cx="10" cy="7" r=".6"/><circle cx="15" cy="7.5" r=".6"/>',
  tools: '<path d="M12 3 2 8l10 5 10-5zM2 16l10 5 10-5M2 12l10 5 10-5"/>',
  install: '<path d="M12 3v12m0 0 4-4m-4 4-4-4M5 21h14"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01"/>',
  play: '<path d="M7 4v16l13-8z"/>',
  pause: '<path d="M7 4h3v16H7zM14 4h3v16h-3z"/>',
  reload: '<path d="M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5"/>',
  doctor: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.3 7.5 9.5 4.3-1.2 7.5-4.9 7.5-9.5V6z"/><path d="m8.8 12 2.2 2.2 4.4-4.4"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  wrench: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3.6 17.4a1.9 1.9 0 0 0 2.7 2.7l5.7-5.7a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.4-.4-2.4z"/>',
}
const icon = (n: string) => `<svg viewBox="0 0 24 24">${ICON[n]}</svg>`
const LOGO = $('.hero-logo')!.innerHTML

// ------------------------------------------------------------------- state
const STORE = 'viewer3d.settings.v2'
// v1 saved every setting, so untouched ones pinned that era's defaults; drop the ones that have since changed.
const STORE_V1 = 'viewer3d.settings.v1'
const V1_DEFAULTS: Partial<Settings> = { grid: false, color: '#8ab4f8', exposure: 1 }
/** Settings that belong to one model; reset on page load and when a new model opens. */
const PER_MODEL = { section: 'off', upAxis: 'auto', rotX: 0, rotY: 0, rotZ: 0 } satisfies Partial<Settings>
function loadSettings(): Settings {
  try {
    let saved = JSON.parse(localStorage.getItem(STORE) || 'null')
    if (!saved) {
      saved = JSON.parse(localStorage.getItem(STORE_V1) || '{}')
      for (const [k, v] of Object.entries(V1_DEFAULTS)) if (saved[k] === v) delete saved[k]
    }
    return { ...DEFAULTS, ...saved, ...PER_MODEL }
  } catch {
    return { ...DEFAULTS }
  }
}
let saveTimer = 0
const save = () => {
  clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    try {
      // Only store what differs from the defaults, so a changed default reaches everyone who never touched it.
      const s = { ...viewer.s, materialMode: chosenLook }
      const changed = Object.fromEntries(Object.entries(s).filter(([k, v]) => v !== DEFAULTS[k as keyof Settings]))
      localStorage.setItem(STORE, JSON.stringify(changed))
      localStorage.removeItem(STORE_V1)
    } catch { /* private mode */ }
  }, 300)
}

const app = $('#app')
const stage = $('#stage')
const viewer = new Viewer(stage)
let currentFiles: File[] = []
/** The material mode last picked (custom colour, normals, X-ray…), kept for models with no look of their own. */
let chosenLook: MaterialMode = 'original'
let loadMs = 0

const syncers: (() => void)[] = []
const sync = () => syncers.forEach((f) => f())
const set = (patch: Partial<Settings>) => {
  if (patch.materialMode) chosenLook = patch.materialMode
  viewer.apply(patch)
  save()
  sync()
}

// ------------------------------------------------------------------- controls
function slider(label: string, key: keyof Settings, min: number, max: number, step: number, fmt: (v: number) => string = (v) => String(+v.toFixed(2))) {
  const val = h('span', { class: 'val' })
  const input = h('input', { type: 'range', min, max, step }) as HTMLInputElement
  const paint = () => input.style.setProperty('--p', `${((+input.value - min) / (max - min)) * 100}%`)
  input.addEventListener('input', () => {
    paint()
    val.textContent = fmt(+input.value)
    set({ [key]: +input.value } as Partial<Settings>)
  })
  input.addEventListener('dblclick', () => set({ [key]: DEFAULTS[key] } as Partial<Settings>))
  syncers.push(() => {
    input.value = String(viewer.s[key])
    val.textContent = fmt(+input.value)
    paint()
  })
  return h('div', { class: 'ctl col', title: 'Double-click to reset' }, h('div', { class: 'head' }, h('label', {}, label), val), input)
}

function toggle(label: string, key: keyof Settings) {
  const input = h('input', { type: 'checkbox' }) as HTMLInputElement
  input.addEventListener('change', () => set({ [key]: input.checked } as Partial<Settings>))
  syncers.push(() => (input.checked = !!viewer.s[key]))
  return h('label', { class: 'ctl' }, h('label', {}, label), h('span', { class: 'switch' }, input, h('i')))
}

function seg<K extends keyof Settings>(label: string | null, key: K, opts: [Settings[K], string][], col = false) {
  const wrap = h('div', { class: 'seg' })
  const btns = opts.map(([v, text]) => {
    const b = h('button', { onclick: () => set({ [key]: v } as Partial<Settings>) }, text)
    wrap.append(b)
    return [v, b] as const
  })
  syncers.push(() => btns.forEach(([v, b]) => b.classList.toggle('active', viewer.s[key] === v)))
  if (!label) return wrap
  return h('div', { class: col ? 'ctl col' : 'ctl' }, col ? h('div', { class: 'head' }, h('label', {}, label)) : h('label', {}, label), wrap)
}

function color(label: string, key: keyof Settings) {
  const input = h('input', { type: 'color' }) as HTMLInputElement
  input.addEventListener('input', () => set({ [key]: input.value } as Partial<Settings>))
  syncers.push(() => (input.value = String(viewer.s[key])))
  return h('div', { class: 'ctl' }, h('label', {}, label), h('span', { class: 'colorpick' }, input))
}

const group = (title: string | Node, ...kids: (Node | null | false)[]) =>
  h('div', { class: 'group' }, typeof title === 'string' ? h('h5', {}, title) : title, ...kids)

// ------------------------------------------------------------------- topbar
const fileInput = h('input', { type: 'file', accept: ACCEPT, multiple: true, hidden: true }) as HTMLInputElement
fileInput.addEventListener('change', () => {
  if (fileInput.files?.length) openFiles([...fileInput.files])
  fileInput.value = ''
})
/** The Open dialog. Browsers that can hand out file handles get them, so the file can be reopened from Recent. */
async function pickFiles() {
  const picker = (window as any).showOpenFilePicker
  if (desktop || !picker) return fileInput.click()
  try {
    const exts = ACCEPT.split(',')
    const handles: FileSystemFileHandle[] = await picker({ id: 'models', multiple: true, types: [{ description: '3D models', accept: { 'application/octet-stream': exts } }] })
    openFiles(await Promise.all(handles.map((f) => f.getFile())), false, { kind: 'handles', handles })
  } catch (e) {
    if ((e as Error).name !== 'AbortError') fileInput.click() // e.g. blocked in an iframe
  }
}

const titleEl = h('span', { class: 'title' }, '3D Viewer')
const badgeEl = h('span', { class: 'badge' })
const btn = (name: string, title: string, onclick: (e: MouseEvent) => void, cls = '') =>
  h('button', { class: `btn icon ${cls}`, title, 'aria-label': title, html: icon(name), onclick })

// With "Each part to its own file" on, a format writes one file per part (STEP bodies, or an STL's loose parts).
const exportHeading = h('h6', {}, 'Export model')
const exportParts = h('input', { type: 'checkbox' }) as HTMLInputElement
exportParts.addEventListener('change', () => (exportHeading.textContent = exportParts.checked ? 'Export parts to a folder' : 'Export model'))
const exportPartsToggle = h('label', { class: 'menu-toggle' }, h('span', {}, 'Each part to its own file'), h('span', { class: 'switch' }, exportParts, h('i')))
const exportMenu = h(
  'div',
  { class: 'menu glass' },
  exportHeading,
  exportPartsToggle,
  ...EXPORTS.map((e) => h('button', { onclick: () => (exportParts.checked ? doExportParts(e.id) : doExport(e.id)) }, h('b', {}, e.label), h('span', {}, e.hint))),
  h('hr'),
  h('h6', {}, 'Capture'),
  h('button', { onclick: () => doScreenshot() }, h('b', {}, 'PNG'), h('span', {}, 'Hi-res screenshot · S')),
  h('button', { onclick: () => doRecord() }, h('b', {}, 'Turntable'), h('span', {}, '360° video · 6 s')),
)
const exportBtn = h('button', { class: 'btn primary needs-model', html: icon('export') + '<span class="hide-sm">Export</span>' })
exportBtn.addEventListener('click', (e) => {
  e.stopPropagation()
  exportMenu.classList.toggle('open')
})
document.addEventListener('click', (e) => {
  if (!exportMenu.contains(e.target as Node)) exportMenu.classList.remove('open')
})

const installBtn = btn('install', 'Install app', () => installPrompt?.prompt(), 'hide-sm')
installBtn.hidden = true
const measureBtn = btn('ruler', 'Measure distance (M)', () => toggleMeasure(), 'needs-model')
const statsBtn = btn('info', 'Model info (I)', () => toggleStats(), 'needs-model')
const panelBtn = btn('sliders', 'Settings panel (H)', () => togglePanel(), 'needs-model')
const doctorBtn = btn('doctor', 'Mesh check & repair (D)', () => toggleDoctor(), 'needs-model doctor-btn')

const topbar = h(
  'header',
  { class: 'topbar' },
  h('div', { class: 'brand glass' }, h('span', { class: 'logo', html: LOGO }), titleEl, badgeEl),
  h('div', { class: 'spacer' }),
  h(
    'div',
    { class: 'toolbar glass' },
    btn('open', 'Open file (O)', () => pickFiles()),
    installBtn,
    btn('help', 'Shortcuts (?)', () => help.classList.add('show'), 'hide-sm'),
    btn('full', 'Fullscreen', () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()), 'hide-sm'),
    measureBtn,
    doctorBtn,
    statsBtn,
    panelBtn,
    h('span', { class: 'sep needs-model' }),
    h('div', { class: 'menu-wrap needs-model' }, exportBtn, exportMenu),
  ),
)

// ------------------------------------------------------------------- stats card
const stats = h('aside', { class: 'stats glass needs-model' })
function renderStats() {
  const m = viewer.model
  if (!m) return
  const s = viewer.stats()
  const n = (v: number) => v.toLocaleString()
  const unit = FORMATS[extOf(m.name)]?.cad ? 'millimetres' : 'model units'
  const row = (a: string, b: string) => h('div', { class: 'row' }, h('span', {}, a), h('span', {}, b))
  stats.replaceChildren(
    row('Format', m.format),
    m.bytes ? row('File size', fmtBytes(m.bytes)) : '',
    loadMs ? row('Load time', `${loadMs.toFixed(0)} ms`) : '',
    row('Triangles', n(s.triangles)),
    row('Vertices', n(s.vertices)),
    row('Meshes', n(s.meshes)),
    row('Materials', n(s.materials)),
    h(
      'div',
      { class: 'dims' },
      h('div', { class: 'dim' }, h('i', {}, 'X'), h('b', {}, formatLen(s.size.x))),
      h('div', { class: 'dim' }, h('i', {}, 'Y'), h('b', {}, formatLen(s.size.y))),
      h('div', { class: 'dim' }, h('i', {}, 'Z'), h('b', {}, formatLen(s.size.z))),
    ),
    h('div', { class: 'unit' }, `Bounding box · ${unit}`),
    healthRow(),
  )
}
const fmtBytes = (b: number) => (b > 1 << 20 ? `${(b / (1 << 20)).toFixed(1)} MB` : `${(b / 1024).toFixed(1)} KB`)
let statsOpen = matchMedia('(min-width: 761px)').matches
function toggleStats(force?: boolean) {
  statsOpen = force ?? !statsOpen
  stats.classList.toggle('hidden', !statsOpen)
  stats.classList.toggle('mobile-show', statsOpen)
  statsBtn.classList.toggle('on', statsOpen)
}

// ------------------------------------------------------------------- mesh doctor
type Health =
  | { state: 'idle' }
  | { state: 'checking'; triangles: number }
  | { state: 'repairing'; msg: string; pct: number }
  | { state: 'error'; error: string }
  | {
      state: 'done'
      report: MeshReport
      overlay: IssueOverlay
      ms: number
      repair?: { before: MeshReport; log: string[]; ms: number }
    }
let health: Health = { state: 'idle' }
const repairOpts: RepairOptions = { ...DEFAULT_REPAIR }

const ROWS: { key: keyof MeshReport; label: string; help: string; minor?: boolean; info?: boolean }[] = [
  { key: 'nakedEdges', label: 'Naked edges', help: 'Edges used by only one triangle: the surface has a gap there, so the part is not watertight.' },
  { key: 'planarHoles', label: 'Planar holes', help: 'Openings whose rim lies flat. Repair caps them with a flat patch.' },
  { key: 'nonPlanarHoles', label: 'Non-planar holes', help: 'Openings with a warped rim. Repair fills them with a minimum-area patch.' },
  { key: 'nonManifoldEdges', label: 'Non-manifold edges', help: 'Edges shared by more than two triangles: stacked faces, internal walls, or bodies touching along an edge.' },
  { key: 'invertedNormals', label: 'Inverted normals', help: 'Triangles facing into the part. Slicers can read those regions as empty space.' },
  { key: 'duplicateFaces', label: 'Duplicate faces', help: 'Triangles lying exactly on top of another one.' },
  { key: 'degenerateFaces', label: 'Degenerate faces', minor: true, help: 'Zero-area slivers. Harmless to most slicers; repair removes them only where that cannot open a gap.' },
  { key: 'fragments', label: 'Loose fragments', help: 'Tiny disconnected bits such as specks or stray triangles.' },
  { key: 'shells', label: 'Shells', info: true, help: 'Separate bodies in the file. Several is fine for multi-part prints.' },
]

const doctor = h('aside', { class: 'doctor glass' })
let doctorOpen = false
function toggleDoctor(force?: boolean) {
  doctorOpen = force ?? !doctorOpen
  document.body.classList.toggle('doctor-open', doctorOpen)
  doctorBtn.classList.toggle('on', doctorOpen)
  if (doctorOpen && health.state === 'idle') checkMesh(false)
  renderDoctor()
}

const isPrintFormat = () => !!viewer.model && PRINT_FORMATS.has(extOf(viewer.model.name))

/** Analyses the current model off-thread. `auto` = triggered by opening a file. */
async function checkMesh(auto: boolean) {
  const model = viewer.model
  if (!model) return
  const soup = viewer.assembled(() => gatherTriangles(model.object))
  const triangles = soup.length / 9
  if (!triangles) return setHealth({ state: 'error', error: 'This model has no triangle meshes to check.' })
  if (triangles > MAX_TRIANGLES) return setHealth({ state: 'error', error: `Too dense to check (${triangles.toLocaleString()} triangles).` })
  setHealth({ state: 'checking', triangles })
  try {
    const r = await analyzeMesh(soup)
    if (viewer.model !== model) return
    setHealth({ state: 'done', report: r.report, overlay: r.overlay, ms: r.ms })
    const n = issueCount(r.report)
    if (auto && n) {
      toggleDoctor(true)
      toast(`${model.name}: ${n} problem${n > 1 ? 's' : ''} found. Highlighted in the view.`, 'err', 4500)
    }
  } catch (e) {
    if ((e as Error).name === 'AbortError' || viewer.model !== model) return
    setHealth({ state: 'error', error: (e as Error).message })
  }
}

async function repairMesh() {
  const model = viewer.model
  if (!model || health.state !== 'done') return
  const before = health.repair?.before ?? health.report
  const priorLog = health.repair?.log ?? []
  const soup = viewer.assembled(() => gatherTriangles(model.object))
  setHealth({ state: 'repairing', msg: 'Starting', pct: 0 })
  try {
    const r = await runRepair(soup, { ...repairOpts }, (msg, pct) => {
      if (health.state === 'repairing') {
        health.msg = msg
        health.pct = pct
        renderDoctor()
      }
    })
    if (viewer.model !== model) return
    showModel(repairedModel(model, r.positions, r.index), true)
    setHealth({ state: 'done', report: r.after, overlay: r.overlay, ms: r.ms, repair: { before, log: [...priorLog, ...r.log], ms: r.ms } })
    toast(r.after.watertight ? 'Repaired. The mesh is watertight.' : 'Repaired as far as possible. See the remaining issues.', r.after.watertight ? 'ok' : 'err', 4000)
  } catch (e) {
    if ((e as Error).name === 'AbortError') return
    setHealth({ state: 'error', error: `Repair failed: ${(e as Error).message}` })
  }
}

function setHealth(next: Health) {
  health = next
  const o = next.state === 'done' ? next.overlay : null
  viewer.setIssues(o && (o.naked.length || o.nonManifold.length || o.inverted.length) ? o : null)
  doctorBtn.classList.toggle('warn', next.state === 'done' && issueCount(next.report) > 0)
  renderDoctor()
  renderStats()
}

function healthRow() {
  if (health.state === 'idle') return ''
  let text = 'Checking…'
  let cls = ''
  if (health.state === 'done') {
    const n = issueCount(health.report)
    text = n ? `${n} problem${n > 1 ? 's' : ''}` : 'Watertight'
    cls = n ? 'bad' : 'good'
  } else if (health.state === 'repairing') text = 'Repairing…'
  else if (health.state === 'error') text = 'Not checked'
  return h('button', { class: 'row health-row', onclick: () => toggleDoctor(true) }, h('span', {}, 'Mesh'), h('span', { class: `pill ${cls}` }, text))
}

const fmtVolume = (v: number) => (v >= 1000 ? `${formatLen(v / 1000)} cm³` : `${formatLen(v)} mm³`)
const signed = (n: number) => (n > 0 ? `+${n.toLocaleString()}` : n < 0 ? `−${(-n).toLocaleString()}` : '±0')

function renderDoctor() {
  if (!doctorOpen) return
  const head = h(
    'div',
    { class: 'doc-head' },
    h('span', { class: 'doc-title', html: icon('doctor') + 'Mesh check' }),
    h('button', { class: 'btn icon ghost', title: 'Close (D)', html: icon('close'), onclick: () => toggleDoctor(false) }),
  )
  const body: (Node | string)[] = []
  if (health.state === 'idle' || health.state === 'checking') {
    const tri = health.state === 'checking' ? `${health.triangles.toLocaleString()} triangles` : 'model'
    body.push(h('div', { class: 'doc-wait' }, h('div', { class: 'spinner sm' }), `Analysing ${tri}…`))
  } else if (health.state === 'repairing') {
    body.push(
      h(
        'div',
        { class: 'doc-wait col' },
        h('div', { class: 'doc-msg' }, `${health.msg}…`),
        h('div', { class: 'bar' }, h('i', { style: { width: `${Math.round(health.pct * 100)}%` } })),
      ),
    )
  } else if (health.state === 'error') {
    body.push(h('p', { class: 'doc-error' }, health.error), h('div', { class: 'row-btns' }, h('button', { class: 'btn', onclick: () => checkMesh(false) }, 'Try again')))
  } else {
    const { report: r, repair } = health
    const n = issueCount(r)
    const facts = [r.watertight ? 'Watertight' : 'Not watertight', `${r.shells} shell${r.shells === 1 ? '' : 's'}`]
    if (r.watertight && r.volume > 0) facts.push(fmtVolume(r.volume))
    body.push(
      h(
        'div',
        { class: `doc-banner ${n ? 'bad' : 'good'}` },
        h('b', {}, n ? `${n} problem${n > 1 ? 's' : ''} found` : repair ? 'Repaired and ready to print' : 'Ready to print'),
        h('span', { title: r.watertight && r.volume > 0 ? 'Volume assumes millimetre units' : '' }, facts.join(' · ')),
      ),
    )
    const list = h('div', { class: 'doc-list' })
    for (const row of ROWS) {
      const v = r[row.key] as number
      const was = repair ? (repair.before[row.key] as number) : null
      const tone = row.info ? '' : v === 0 ? 'good' : row.minor ? 'warn' : 'bad'
      const line: HTMLElement = h(
        'button',
        { class: 'doc-row', onclick: () => line.classList.toggle('open') },
        h('span', { class: `num ${tone}` }, was != null && was !== v ? h('s', {}, was.toLocaleString()) : '', v.toLocaleString()),
        h('span', { class: 'lbl' }, row.label),
        h('span', { class: 'q', title: row.help }, '?'),
        h('span', { class: 'doc-help' }, row.help),
      )
      list.append(line)
    }
    body.push(list)

    const o = health.overlay
    if (o.naked.length || o.nonManifold.length || o.inverted.length) {
      const cb = h('input', { type: 'checkbox' }) as HTMLInputElement
      cb.checked = viewer.showIssues
      cb.onchange = () => viewer.setShowIssues(cb.checked)
      body.push(
        h('label', { class: 'ctl' }, h('label', {}, 'Highlight in view'), h('span', { class: 'switch' }, cb, h('i'))),
        h(
          'div',
          { class: 'legend' },
          o.naked.length ? h('span', {}, h('i', { class: 'naked' }), 'Naked') : '',
          o.nonManifold.length ? h('span', {}, h('i', { class: 'nm' }), 'Non-manifold') : '',
          o.inverted.length ? h('span', {}, h('i', { class: 'inv' }), 'Inverted') : '',
        ),
      )
    }

    if (repair) {
      const b = repair.before
      const lines = [
        ...(repair.log.length ? repair.log : ['Nothing needed changing']).map((l) => `-> ${l}`),
        `Time needed for repair: ${repair.ms.toFixed(0)} ms`,
        `--> Vertices ${b.vertices.toLocaleString()} → ${r.vertices.toLocaleString()} (${signed(r.vertices - b.vertices)})`,
        `--> Triangles ${b.triangles.toLocaleString()} → ${r.triangles.toLocaleString()} (${signed(r.triangles - b.triangles)})`,
      ]
      body.push(h('pre', { class: 'doc-log' }, lines.join('\n')))
    }

    const canRepair = n > 0 || r.degenerateFaces > 0
    if (canRepair) {
      const opt = (key: keyof RepairOptions, label: string) => {
        const cb = h('input', { type: 'checkbox' }) as HTMLInputElement
        cb.checked = repairOpts[key]
        cb.onchange = () => (repairOpts[key] = cb.checked)
        return h('label', { class: 'doc-opt' }, cb, label)
      }
      body.push(
        h(
          'details',
          { class: 'doc-opts' },
          h('summary', {}, 'Repair options'),
          opt('fillHoles', 'Fill holes'),
          opt('fixNormals', 'Fix inverted normals'),
          opt('removeInternal', 'Remove internal walls'),
          opt('removeFragments', 'Remove loose fragments'),
        ),
      )
    }
    const actions = h('div', { class: 'row-btns' })
    if (canRepair) actions.append(h('button', { class: `btn ${n ? 'primary' : ''}`, html: icon('wrench') + (repair ? 'Repair again' : 'Repair mesh'), onclick: repairMesh }))
    if (repair) {
      actions.append(h('button', { class: `btn ${n ? '' : 'primary'}`, html: icon('export') + 'Download STL', onclick: () => doExport('stl') }))
      if (currentFiles.length) actions.append(h('button', { class: 'btn', title: 'Reload the original file', onclick: () => openFiles(currentFiles, true) }, 'Revert'))
    }
    if (actions.childElementCount) body.push(actions)
    body.push(h('p', { class: 'note' }, `Checked ${r.triangles.toLocaleString()} triangles in ${health.ms.toFixed(0)} ms, on your device.`))
  }
  doctor.replaceChildren(head, ...body)
}

// ------------------------------------------------------------------- dock
const dockBtn = (label: string, title: string, onclick: () => void, isIcon = true, cls = '') =>
  h('button', { class: `btn ${isIcon ? 'icon' : 'txt'} ${cls}`, title, html: isIcon ? icon(label) : label, onclick })
const rotateBtn = dockBtn('rotate', 'Auto-rotate (R)', () => set({ autoRotate: !viewer.s.autoRotate }))
const gridBtn = dockBtn('grid', 'Grid (G)', () => set({ grid: !viewer.s.grid }))
const edgesBtn = dockBtn('edges', 'Edge lines (E)', () => set({ edges: !viewer.s.edges }))
const wireBtn = dockBtn('wire', 'Wireframe (W)', () => set({ wireframe: !viewer.s.wireframe }))
const projBtn = dockBtn('cube', 'Perspective / Orthographic (P)', () =>
  set({ projection: viewer.s.projection === 'perspective' ? 'orthographic' : 'perspective' }),
)
const sectionBtn = dockBtn('section', 'Section cut (X)', () => cycleSection())
syncers.push(() => {
  rotateBtn.classList.toggle('on', viewer.s.autoRotate)
  gridBtn.classList.toggle('on', viewer.s.grid)
  edgesBtn.classList.toggle('on', viewer.s.edges)
  wireBtn.classList.toggle('on', viewer.s.wireframe)
  projBtn.classList.toggle('on', viewer.s.projection === 'orthographic')
  sectionBtn.classList.toggle('on', viewer.s.section !== 'off')
})
// ------------------------------------------------------------------- loose parts / explode
// 'unknown' until first used: finding parts costs a pass over every triangle, so it only runs on request.
let looseState: 'unknown' | 'finding' | 'single' | 'ready' = 'unknown'
let looseCount = 0
let spread = 1
const explodeDockBtn = dockBtn('explode', 'Explode loose parts', () => toggleExplode())
const explodeBtn = h('button', { class: 'btn', onclick: () => toggleExplode() }) as HTMLButtonElement
const spreadVal = h('span', { class: 'val' })
const spreadInput = h('input', { type: 'range', min: 0, max: 2, step: 0.01 }) as HTMLInputElement
spreadInput.addEventListener('input', () => {
  spread = +spreadInput.value
  viewer.explode(spread, false)
  syncExplode()
})
spreadInput.addEventListener('dblclick', () => {
  spread = 1
  viewer.explode(spread)
  syncExplode()
})
const spreadCtl = h('div', { class: 'ctl col', title: 'Double-click to reset' }, h('div', { class: 'head' }, h('label', {}, 'Spread'), spreadVal), spreadInput)
const looseNote = h('p', { class: 'note' })
const explodeGroup = group('Loose parts', h('div', { class: 'row-btns' }, explodeBtn), spreadCtl, looseNote)
syncers.push(() => syncExplode())

function syncExplode() {
  const exploded = viewer.explodeTarget > 0
  const label =
    looseState === 'finding' ? 'Finding loose parts…' : looseState === 'single' ? 'Single piece' : exploded ? 'Assemble' : 'Explode'
  explodeBtn.innerHTML = icon('explode') + label
  explodeBtn.disabled = explodeDockBtn.disabled = looseState === 'finding' || looseState === 'single'
  explodeDockBtn.classList.toggle('on', exploded)
  explodeDockBtn.title = looseState === 'single' ? 'Single piece: nothing to explode' : exploded ? 'Assemble' : 'Explode loose parts'
  spreadCtl.style.display = looseState === 'ready' ? '' : 'none'
  spreadInput.value = String(spread)
  spreadInput.style.setProperty('--p', `${(spread / 2) * 100}%`)
  spreadVal.textContent = `${Math.round(spread * 100)}%`
  looseNote.textContent =
    looseState === 'ready'
      ? `${looseCount} loose parts. Show or hide them in the Parts list.`
      : looseState === 'single'
        ? 'This model is one connected piece.'
        : 'Splits the model into its separate pieces and moves them apart.'
}

/** First use finds and separates the loose parts, then explodes; after that it toggles explode / assemble. */
async function toggleExplode() {
  const model = viewer.model
  if (!model) return
  if (looseState === 'ready') {
    viewer.explode(viewer.explodeTarget > 0 ? 0 : spread)
    return syncExplode()
  }
  if ((await separateLooseParts(model)) && viewer.model === model) {
    viewer.explode(spread)
    syncExplode()
  }
}

/** Finds and splits the model's loose parts (once per model). Resolves true when it has two or more parts. */
async function separateLooseParts(model: LoadedModel): Promise<boolean> {
  if (looseState !== 'unknown') return looseState === 'ready'
  if (model.animations.length) {
    toast('Separating parts isn\'t available for animated models.', 'err')
    return false
  }
  looseState = 'finding'
  syncExplode()
  await new Promise((r) => setTimeout(r, 30)) // let the button repaint before the main-thread work
  try {
    const meshes = splittableMeshes(model.object)
    const found = await findLooseParts(meshes)
    if (viewer.model !== model) return false
    const splits: [(typeof meshes)[number], ReturnType<typeof splitMesh>][] = []
    meshes.forEach((m, i) => found[i].count > 1 && splits.push([m, splitMesh(m, found[i].partOf, found[i].count)]))
    viewer.separate(splits)
    looseCount = viewer.parts().length
    if (looseCount < 2) {
      looseState = 'single'
      toast(`${model.name} is one connected piece, so there are no parts to separate.`, '', 3500)
      return false
    }
    looseState = 'ready'
    renderParts()
    renderStats()
    toast(`Separated into ${looseCount} loose parts`, 'ok', 2200)
    return true
  } catch (e) {
    if (viewer.model !== model) return false
    looseState = 'unknown'
    toast(`Couldn't find loose parts: ${(e as Error).message}`, 'err', 6000)
    return false
  } finally {
    if (viewer.model === model) syncExplode()
  }
}

const views: [ViewName, string, string][] = [
  ['front', 'F', 'Front (1)'],
  ['top', 'T', 'Top (5)'],
  ['right', 'R', 'Right (4)'],
  ['iso', 'ISO', 'Isometric (0)'],
]
const dock = h(
  'nav',
  { class: 'dock glass needs-model' },
  dockBtn('fit', 'Fit to view (F)', () => viewer.fit()),
  ...views.map(([v, l, t]) => dockBtn(l, t, () => viewer.view(v), false, v === 'right' || v === 'top' ? 'hide-sm' : '')),
  h('span', { class: 'sep' }),
  projBtn,
  rotateBtn,
  gridBtn,
  h('span', { class: 'sep' }),
  wireBtn,
  edgesBtn,
  sectionBtn,
  explodeDockBtn,
)

// ------------------------------------------------------------------- panel
const envCards = (Object.keys(ENVS) as EnvId[]).map((id) => {
  const e = ENVS[id]
  const el = h(
    'button',
    {
      class: 'env',
      style: { background: `radial-gradient(circle at 50% 30%, ${e.bg[0]}, ${e.bg[1]})`, '--ball': `radial-gradient(circle at 35% 30%, #fff, ${e.bg[0]} 45%, ${e.bg[1]})` },
      onclick: () => set({ env: id }),
    },
    e.label,
  )
  el.style.setProperty('--ball', `radial-gradient(circle at 35% 30%, #fff, ${e.bg[0]} 45%, ${e.bg[1]})`)
  return [id, el] as const
})
syncers.push(() => envCards.forEach(([id, el]) => el.classList.toggle('active', viewer.s.env === id)))

const bgColorCtl = color('Background color', 'bgColor')
syncers.push(() => {
  bgColorCtl.style.display = viewer.s.background === 'solid' ? '' : 'none'
  const [a, b] = ENVS[viewer.s.env].bg
  stage.style.setProperty('--bg-a', a)
  stage.style.setProperty('--bg-b', viewer.s.background === 'solid' ? viewer.s.bgColor : b)
  stage.className = viewer.s.background === 'gradient' ? '' : viewer.s.background
})

const lightPage = h(
  'div',
  { class: 'tab-page' },
  group('Environment', h('div', { class: 'envs' }, ...envCards.map(([, el]) => el)), slider('Reflections', 'envIntensity', 0, 3, 0.01), slider('Rotation', 'envRotation', 0, 360, 1, (v) => `${v}°`)),
  group('Background', seg(null, 'background', [['gradient', 'Gradient'], ['env', 'Scene'], ['solid', 'Solid'], ['transparent', 'None']]), bgColorCtl),
  group(
    'Key light',
    slider('Intensity', 'keyIntensity', 0, 8, 0.01),
    slider('Azimuth', 'keyAzimuth', -180, 180, 1, (v) => `${v}°`),
    slider('Elevation', 'keyElevation', 5, 90, 1, (v) => `${v}°`),
    color('Color', 'keyColor'),
    toggle('Cast shadows', 'shadows'),
  ),
  group(
    'Exposure',
    slider('Ambient fill', 'ambient', 0, 3, 0.01),
    slider('Exposure', 'exposure', 0.1, 3, 0.01),
    seg('Tone map', 'toneMapping', [['agx', 'AgX'], ['aces', 'ACES'], ['neutral', 'Neutral'], ['none', 'Off']], true),
  ),
  h('div', { class: 'row-btns reset' }, h('button', { class: 'btn', onclick: () => resetLighting() }, 'Reset lighting')),
)
/** Everything on the Light tab, back to the defaults. */
const LIGHT_KEYS = ['env', 'envIntensity', 'envRotation', 'background', 'bgColor', 'keyIntensity', 'keyColor', 'keyAzimuth', 'keyElevation', 'shadows', 'ambient', 'exposure', 'toneMapping'] as const
const resetLighting = () => set(Object.fromEntries(LIGHT_KEYS.map((k) => [k, DEFAULTS[k]])))

const PRESETS: { name: string; color: string; metalness: number; roughness: number; clearcoat: number; transmission?: number }[] = [
  { name: 'Ceramic', color: '#f1eee8', metalness: 0, roughness: 0.25, clearcoat: 0.7 },
  { name: 'Clay', color: '#c7b29b', metalness: 0, roughness: 0.95, clearcoat: 0 },
  { name: 'Plastic', color: '#3b82f6', metalness: 0, roughness: 0.35, clearcoat: 0.25 },
  { name: 'Rubber', color: '#2a2b30', metalness: 0, roughness: 0.92, clearcoat: 0 },
  { name: 'Carbon', color: '#1b1d22', metalness: 0.35, roughness: 0.3, clearcoat: 1 },
  { name: 'Aluminum', color: '#c9cdd3', metalness: 1, roughness: 0.32, clearcoat: 0 },
  { name: 'Chrome', color: '#ffffff', metalness: 1, roughness: 0.04, clearcoat: 0 },
  { name: 'Gold', color: '#ffc35a', metalness: 1, roughness: 0.18, clearcoat: 0 },
  { name: 'Copper', color: '#e3895e', metalness: 1, roughness: 0.27, clearcoat: 0 },
  { name: 'Glass', color: '#eef6ff', metalness: 0, roughness: 0.02, clearcoat: 1, transmission: 1 },
]
const swatchBg = (p: (typeof PRESETS)[number]) => {
  const hi = p.metalness > 0.5 ? '#ffffff' : 'rgba(255,255,255,.85)'
  const spread = 12 + p.roughness * 40
  return p.transmission
    ? `radial-gradient(circle at 35% 30%, #fff, rgba(200,230,255,.35) 30%, rgba(120,160,220,.25) 70%, rgba(255,255,255,.5))`
    : `radial-gradient(circle at 35% 30%, ${hi}, ${p.color} ${spread}%, color-mix(in srgb, ${p.color} 35%, #000) 100%)`
}
const presetBtns = PRESETS.map((p) => {
  const b = h(
    'button',
    {
      class: 'mat',
      onclick: () => set({ materialMode: 'custom', color: p.color, metalness: p.metalness, roughness: p.roughness, clearcoat: p.clearcoat, transmission: p.transmission ?? 0 }),
    },
    h('i', { style: { background: swatchBg(p) } }),
    p.name,
  )
  return [p, b] as const
})
syncers.push(() =>
  presetBtns.forEach(([p, b]) =>
    b.classList.toggle(
      'active',
      viewer.s.materialMode === 'custom' && viewer.s.color === p.color && viewer.s.metalness === p.metalness && viewer.s.roughness === p.roughness,
    ),
  ),
)
const PALETTE = ['#f8fafc', '#94a3b8', '#334155', '#0f172a', '#ef4444', '#f97316', '#facc15', '#22c55e', '#14b8a6', '#38bdf8', '#6366f1', '#a855f7', '#ec4899']
const customCtls = h(
  'div',
  {},
  color('Color', 'color'),
  h('div', { class: 'palette' }, ...PALETTE.map((c) => h('button', { style: { background: c }, title: c, onclick: () => set({ materialMode: 'custom', color: c }) }))),
  slider('Metalness', 'metalness', 0, 1, 0.01),
  slider('Roughness', 'roughness', 0, 1, 0.01),
  slider('Clearcoat', 'clearcoat', 0, 1, 0.01),
  slider('Transmission', 'transmission', 0, 1, 0.01),
)
syncers.push(() => (customCtls.style.display = viewer.s.materialMode === 'custom' ? '' : 'none'))

const materialPage = h(
  'div',
  { class: 'tab-page' },
  group('Shading', seg(null, 'materialMode', [['original', 'Original'], ['custom', 'Custom'], ['normals', 'Normals'], ['xray', 'X-Ray']])),
  group('Presets', h('div', { class: 'swatches' }, ...presetBtns.map(([, b]) => b))),
  group('Surface', customCtls, h('p', { class: 'note' }, 'Tip: recolor here, then export as GLB/glTF to keep the material.')),
  group(
    'Display',
    toggle('Wireframe', 'wireframe'),
    toggle('Edge lines', 'edges'),
    color('Edge color', 'edgeColor'),
    toggle('Flat shading', 'flatShading'),
    toggle('Double-sided', 'doubleSided'),
  ),
)

// Tools page
const sectionCtls = h('div', {}, slider('Position', 'sectionPos', 0, 1, 0.001, (v) => `${Math.round(v * 100)}%`), toggle('Flip side', 'sectionFlip'))
syncers.push(() => (sectionCtls.style.display = viewer.s.section === 'off' ? 'none' : ''))

const animGroup = h('div', {})
function renderAnim() {
  const clips = viewer.animationClips
  if (!clips.length) return animGroup.replaceChildren()
  const sel = h('select', { class: 'parts-filter', onchange: (e: Event) => viewer.playClip(+(e.target as HTMLSelectElement).value) }, ...clips.map((c, i) => h('option', { value: i }, c.name || `Clip ${i + 1}`)))
  const play = h('button', { class: 'btn', html: icon('pause') + 'Pause' })
  play.onclick = () => {
    viewer.toggleAnim()
    play.innerHTML = viewer.animPaused ? icon('play') + 'Play' : icon('pause') + 'Pause'
  }
  animGroup.replaceChildren(group(`Animation · ${clips.length}`, sel, h('div', { class: 'row-btns' }, play)))
}

const partsList = h('div', { class: 'parts' })
const partsFilter = h('input', { class: 'parts-filter', placeholder: 'Filter parts…' }) as HTMLInputElement
const partsTitle = h('h5', {}, 'Parts')
const partsGroup = group(
  partsTitle,
  partsFilter,
  h(
    'div',
    { class: 'row-btns' },
    h('button', { class: 'btn', onclick: () => setAllParts(true) }, 'Show all'),
    h('button', { class: 'btn', onclick: () => setAllParts(false) }, 'Hide all'),
  ),
  partsList,
)
partsFilter.addEventListener('input', () => renderParts())
function setAllParts(v: boolean) {
  const q = partsFilter.value.toLowerCase()
  viewer.parts().forEach((p) => {
    if (!q || p.name.toLowerCase().includes(q)) p.object.visible = v
  })
  viewer.invalidate()
  renderParts()
}
function renderParts() {
  const parts = viewer.parts()
  partsGroup.style.display = parts.length > 1 ? '' : 'none'
  partsTitle.textContent = `Parts · ${parts.length}`
  const q = partsFilter.value.toLowerCase()
  const shown = parts.filter((p) => !q || p.name.toLowerCase().includes(q))
  const LIMIT = 400
  partsList.replaceChildren(
    ...shown.slice(0, LIMIT).map((p) => {
      const cb = h('input', { type: 'checkbox' }) as HTMLInputElement
      cb.checked = p.object.visible
      const row = h('label', { class: `part ${p.object.visible ? '' : 'off'}` }, cb, h('span', { title: p.name }, p.name))
      cb.onchange = () => {
        p.object.visible = cb.checked
        row.classList.toggle('off', !cb.checked)
        viewer.invalidate()
      }
      return row
    }),
    shown.length > LIMIT ? h('p', { class: 'note' }, `…and ${shown.length - LIMIT} more — use the filter.`) : '',
  )
}

const cadGroup = h('div', {})
function renderCad() {
  const isCad = !!viewer.model && !!FORMATS[extOf(viewer.model.name)]?.cad
  cadGroup.replaceChildren(
    isCad
      ? group(
          'CAD tessellation',
          slider('Detail', 'cadQuality', 0, 1, 0.05, (v) => (v < 0.34 ? 'Coarse' : v < 0.67 ? 'Medium' : 'Fine')),
          h('div', { class: 'row-btns' }, h('button', { class: 'btn', html: icon('reload') + 'Re-tessellate', onclick: () => openFiles(currentFiles, true) })),
        )
      : '',
  )
  sync()
}

// Part rotation, in the file's own axes; exports are written rotated.
const ROT_AXES = [['x', 'rotX'], ['y', 'rotY'], ['z', 'rotZ']] as const
const resetRotBtn = h('button', { class: 'h5-btn', title: 'Clear rotation', onclick: () => set({ rotX: 0, rotY: 0, rotZ: 0 }) }, 'Reset') as HTMLButtonElement
syncers.push(() => (resetRotBtn.disabled = !(viewer.s.rotX || viewer.s.rotY || viewer.s.rotZ)))
// Flips turn about the fixed axis (see turnRotation), so they may move more than one angle slider.
const flipBtn = (axis: 'x' | 'y' | 'z', deg: number) => {
  const label = `${deg > 0 ? '+' : '−'}${Math.abs(deg)}°`
  return h('button', { class: 'btn', title: `Turn ${label} about ${axis.toUpperCase()}`, onclick: () => set(turnRotation(viewer.s, axis, deg)) }, label)
}
const rotateGroup = group(
  h('h5', {}, 'Rotate part', resetRotBtn),
  h('div', { class: 'flips' }, ...ROT_AXES.flatMap(([axis]) => [h('i', { class: axis }, axis.toUpperCase()), flipBtn(axis, -90), flipBtn(axis, 90)])),
  ...ROT_AXES.map(([axis, key]) => slider(`${axis.toUpperCase()} angle`, key, -180, 180, 1, (v) => `${v}°`)),
)

const meshGroup = group(
  'Mesh repair',
  h('p', { class: 'note' }, 'Find holes, non-manifold edges, flipped normals and more, then fix them for printing.'),
  h('div', { class: 'row-btns' }, h('button', { class: 'btn', html: icon('doctor') + 'Check & repair mesh', onclick: () => toggleDoctor(true) })),
)

const toolsPage = h(
  'div',
  { class: 'tab-page' },
  meshGroup,
  rotateGroup,
  group(
    'Camera',
    seg('Projection', 'projection', [['perspective', 'Persp'], ['orthographic', 'Ortho']]),
    slider('Field of view', 'fov', 15, 90, 1, (v) => `${v}°`),
    toggle('Auto-rotate', 'autoRotate'),
    slider('Rotate speed', 'autoRotateSpeed', -10, 10, 0.1),
    seg('Touchpad swipe', 'touchpad', [['orbit', 'Orbit'], ['pan', 'Pan'], ['zoom', 'Zoom']]),
  ),
  group('Orientation', seg('Up axis', 'upAxis', [['auto', 'Auto'], ['y', 'Y-up'], ['z', 'Z-up']]), toggle('Show grid', 'grid')),
  group('Section cut', seg(null, 'section', [['off', 'Off'], ['x', 'X'], ['y', 'Y'], ['z', 'Z']]), sectionCtls),
  animGroup,
  cadGroup,
  explodeGroup,
  partsGroup,
)

const tabs: [string, string, HTMLElement][] = [
  ['Light', 'sun', lightPage],
  ['Material', 'paint', materialPage],
  ['Tools', 'tools', toolsPage],
]
const tabBtns = tabs.map(([name, ic, page], i) => {
  const b = h('button', { html: icon(ic) + name, onclick: () => selectTab(i) })
  return [b, page] as const
})
function selectTab(i: number) {
  tabBtns.forEach(([b, p], j) => {
    b.classList.toggle('active', i === j)
    p.classList.toggle('active', i === j)
  })
  try {
    localStorage.setItem('viewer3d.tab', String(i))
  } catch { /* ignore */ }
}
const panel = h('aside', { class: 'panel glass needs-model' }, h('div', { class: 'tabs' }, ...tabBtns.map(([b]) => b)), h('div', { class: 'panel-body' }, ...tabs.map((t) => t[2])))
let panelOpen = matchMedia('(min-width: 761px)').matches
function togglePanel(force?: boolean) {
  panelOpen = force ?? !panelOpen
  panel.classList.toggle('closed', !panelOpen)
  panelBtn.classList.toggle('on', panelOpen)
  syncInsets()
}

// On wide screens the panel covers the stage's right side (on narrow ones it's a bottom sheet): keep the
// model centred in the rest. On the home screen the Recent list takes the panel's place, if it has anything.
// Read from CSS, as neither has layout while hidden.
const wideLayout = matchMedia('(min-width: 761px)')
function syncInsets(animate = true) {
  const home = !document.body.classList.contains('has-model') && !document.documentElement.classList.contains('opening')
  const side = home ? (document.documentElement.classList.contains('has-recents') ? recentsEl : null) : panelOpen ? panel : null
  const cs = side && wideLayout.matches ? getComputedStyle(side) : null
  viewer.setInsets(cs ? parseFloat(cs.width) + parseFloat(cs.right) : 0, animate)
}
wideLayout.addEventListener('change', () => syncInsets(false))

// ------------------------------------------------------------------- overlays
const drop = h('div', { class: 'drop' }, h('div', {}, 'Drop to open'))
const loadingMsg = h('div', { class: 'msg' })
const loadingFile = h('div', { class: 'file' })
const loading = h('div', { class: 'loading' }, h('div', { class: 'box glass' }, h('div', { class: 'spinner' }), loadingFile, loadingMsg))
const toasts = h('div', { class: 'toasts' })
const measureHint = h('div', { class: 'measure-hint glass' }, 'Click two points on the model to measure · Esc to exit')
const recBadge = h('div', { class: 'rec glass' }, h('i'), h('span', {}, 'Recording turntable…'))

// ------------------------------------------------------------------- recent files (home screen)
const recentList = h('div', { class: 'recent-list' })
const recentsEl = h(
  'aside',
  { class: 'recents glass', 'aria-label': 'Recent files' },
  h('div', { class: 'recents-head' }, h('span', {}, 'Recent'), h('button', { class: 'btn ghost', onclick: () => recents.clear().then(renderRecents) }, 'Clear')),
  recentList,
)
let thumbUrls: string[] = []

async function renderRecents() {
  const items = await recents.list()
  thumbUrls.forEach((u) => URL.revokeObjectURL(u))
  thumbUrls = []
  recentList.replaceChildren(...items.map(recentItem))
  document.documentElement.classList.toggle('has-recents', items.length > 0)
  syncInsets()
}

function recentItem(r: Recent) {
  let pic: HTMLElement
  if (r.thumb) {
    const url = URL.createObjectURL(r.thumb)
    thumbUrls.push(url)
    pic = h('img', { src: url, alt: '' })
  } else {
    pic = h('div', { class: 'ph', html: icon('cube') })
  }
  const s = r.source
  return h(
    'div',
    {
      class: 'recent',
      role: 'button',
      tabindex: '0',
      title: s.kind === 'path' ? s.path : s.kind === 'url' ? s.url : r.name,
      onclick: () => reopen(r),
      onkeydown: (e: KeyboardEvent) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), reopen(r)),
    },
    pic,
    h('div', { class: 'meta' }, h('div', { class: 'name' }, r.name), h('div', { class: 'sub' }, `${r.format} · ${fmtBytes(r.size)} · ${ago(r.openedAt)}`)),
    h('button', {
      class: 'x',
      title: 'Remove from list',
      'aria-label': `Remove ${r.name} from the list`,
      html: icon('close'),
      onclick: (e: MouseEvent) => {
        e.stopPropagation()
        recents.remove(r.id).then(renderRecents)
      },
    }),
  )
}

function ago(t: number) {
  const s = (Date.now() - t) / 1000
  if (s < 60) return 'just now'
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute')
  if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour')
  if (s < 7 * 86400) return rtf.format(-Math.round(s / 86400), 'day')
  const d = new Date(t)
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) })
}

async function reopen(r: Recent) {
  const s = r.source
  const gone = () => {
    toast(`Can't find ${r.name}. It may have been moved or deleted.`, 'err', 5000)
    recents.remove(r.id).then(renderRecents)
  }
  if (s.kind === 'url') return openUrl(s.url)
  if (s.kind === 'path') {
    // the desktop app reads it (with its .mtl / textures / .bin) and sends it back as if double-clicked
    launching = true
    root.classList.add('opening')
    loadingFile.textContent = r.name
    loadingMsg.textContent = 'Opening…'
    loading.classList.add('show')
    if (!(await desktop?.openPath(s.path))) {
      cancelLaunch()
      gone()
    }
    return
  }
  try {
    const files = await recents.filesFrom(s.handles)
    if (files) openFiles(files, false, s)
  } catch (e) {
    if ((e as Error).name === 'NotFoundError') gone()
    else toast(`Couldn't open ${r.name}: ${(e as Error).message}`, 'err', 5000)
  }
}

/** Adds a model that just opened to the Recent list, with a picture of it. */
async function remember(model: LoadedModel, primary: File, source?: Source) {
  const path = desktop?.pathFor(primary)
  const src: Source | undefined = source ?? (path ? { kind: 'path', path } : undefined)
  if (!src) return // e.g. pasted, or dropped in a browser without file handles: nothing to reopen it from
  await new Promise(requestAnimationFrame)
  if (viewer.model !== model) return
  try {
    const thumb = await viewer.thumbnail().catch(() => null)
    await recents.add({ name: model.name, format: model.format, size: primary.size, openedAt: Date.now(), thumb, source: src })
    renderRecents()
  } catch (e) {
    console.warn('Could not save to recent files', e)
  }
}

const KEYS: [string, string][] = [
  ['O', 'Open file'], ['F', 'Fit view'], ['1–6', 'Front/Back/Left/Right/Top/Bottom'], ['0', 'Isometric'],
  ['P', 'Persp / Ortho'], ['R', 'Auto-rotate'], ['G', 'Grid'], ['W', 'Wireframe'], ['E', 'Edge lines'],
  ['X', 'Section cut'], ['D', 'Mesh check & repair'], ['M', 'Measure'], ['S', 'Screenshot'], ['I', 'Model info'], ['H', 'Panel'],
  ['Dbl-click', 'Set pivot'], ['2-finger swipe', 'Orbit / pan (Shift swaps)'], ['Pinch', 'Zoom'], ['Esc', 'Close / cancel'],
]
const help = h(
  'div',
  { class: 'modal', onclick: (e: MouseEvent) => e.target === help && help.classList.remove('show') },
  h('div', { class: 'box glass' }, h('h3', {}, 'Keyboard shortcuts'), h('div', { class: 'keys' }, ...KEYS.map(([k, d]) => h('div', {}, h('span', {}, d), h('kbd', {}, k))))),
)

// CAD export: B-Rep surfaces have no fixed triangle count, so let the user pick the export detail.
const CAD_LEVELS: [string, number][] = [['Coarse', 0], ['Low', 0.25], ['Medium', 0.5], ['High', 0.75], ['Fine', 1]]
const exportDlg = h('div', { class: 'modal', onclick: (e: MouseEvent) => e.target === exportDlg && exportDlgKey?.('escape') })
/** Key handler while the dialog is open; returns true for keys it consumed. */
let exportDlgKey: ((k: string) => boolean) | null = null

/** Resolves to the chosen detail level, or null if cancelled. */
function askCadExportQuality(fmt: ExportFormat, file: File, perPart = false): Promise<number | null> {
  return new Promise((resolve) => {
    const model = viewer.model!
    const shown = model.cadQuality ?? viewer.s.cadQuality
    const label = EXPORTS.find((x) => x.id === fmt)!.label
    const levels = CAD_LEVELS.map(([name, q]) => ({ name, q }))
    if (!levels.some((l) => l.q === shown)) levels.push({ name: `Detail ${Math.round(shown * 100)}%`, q: shown })
    levels.sort((a, b) => a.q - b.q)

    let chosen = shown
    const rows = levels.map((l) => {
      const tris = h('span', { class: 'n' }, '…')
      const size = h('span', { class: 'n' })
      const row = h('button', { class: 'qrow', onclick: () => pick(l.q), ondblclick: () => finish(l.q) }, h('span', { class: 'name' }, l.name, l.q === shown ? h('em', {}, 'as shown') : ''), tris, size)
      return { ...l, row, tris, size }
    })
    const pick = (q: number) => {
      chosen = q
      rows.forEach((r) => r.row.classList.toggle('active', r.q === q))
    }
    const fill = (r: (typeof rows)[number], c: CadCount) => {
      r.tris.textContent = `${c.triangles.toLocaleString()} tris`
      r.size.textContent = `≈ ${fmtBytes(estimateSize(fmt, c.triangles, c.vertices))}`
    }

    const counter = cadCounter(file)
    let open = true
    const finish = (q: number | null) => {
      if (!open) return
      open = false
      counter.dispose()
      exportDlgKey = null
      exportDlg.classList.remove('show')
      resolve(q)
    }
    exportDlgKey = (k) => {
      const i = rows.findIndex((r) => r.q === chosen)
      if (k === 'escape') finish(null)
      else if (k === 'enter') finish(chosen)
      else if (k === 'arrowup' || k === 'arrowdown') pick(rows[Math.max(0, Math.min(rows.length - 1, i + (k === 'arrowup' ? -1 : 1)))].q)
      else return false
      return true
    }

    exportDlg.replaceChildren(
      h(
        'div',
        { class: 'box glass' },
        h('h3', {}, perPart ? `Export parts as ${label}` : `Export ${label}`),
        h('p', { class: 'note' }, `${model.name} is a ${model.format} CAD model. Pick how finely its curved surfaces are turned into triangles.`),
        h('div', { class: 'qlist' }, ...rows.map((r) => r.row)),
        h('p', { class: 'note' }, 'Sizes are estimates. More detail gives smoother curves and bigger files.'),
        h(
          'div',
          { class: 'row-btns' },
          h('button', { class: 'btn', onclick: () => finish(null) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: () => finish(chosen) }, perPart ? 'Export parts' : `Export ${label}`),
        ),
      ),
    )
    pick(shown)
    exportDlg.classList.add('show')

    // The level on screen is known already; tessellate the others in the background, coarse to fine.
    ;(async () => {
      const s = viewer.stats()
      for (const r of rows) if (r.q === shown) fill(r, { triangles: s.triangles, vertices: s.vertices })
      for (const r of rows) {
        if (r.q === shown) continue
        try {
          const c = await counter.count(r.q)
          if (!open) return
          fill(r, c)
        } catch {
          if (!open) return
          // A finer level would fail the same way (usually out of memory), so stop here.
          for (const x of rows.filter((x) => x.q >= r.q && x.q !== shown)) x.tris.textContent = 'too large'
          return
        }
      }
    })()
  })
}

app.append(topbar, stats, doctor, dock, panel, recentsEl, drop, loading, toasts, measureHint, recBadge, help, exportDlg, fileInput)

function toast(msg: string, kind: 'ok' | 'err' | '' = '', ms = 3500) {
  const t = h('div', { class: `toast glass ${kind}` }, msg)
  toasts.append(t)
  setTimeout(() => t.remove(), ms)
}
viewer.onError = (m) => {
  toast(m, 'err')
  sync()
}

// ------------------------------------------------------------------- actions
// While a file opens, the home screen gives way to the spinner (`opening` on <html>). index.html sets it
// before the first paint when the app is launched with a file, so the home screen never flashes up.
const root = document.documentElement
let opens = 0
let launching = root.classList.contains('opening')

/** Ends a file launch that won't load anything (unreadable file, failed download, nothing arrived). */
function cancelLaunch() {
  if (!launching || opens) return
  launching = false
  loading.classList.remove('show')
  root.classList.remove('opening')
  syncInsets()
}

/** `source` says how to open the files again, for the Recent list; in the desktop app a picked file's path does. */
async function openFiles(files: File[], reload = false, source?: Source) {
  if (!files.length) return
  launching = false
  opens++
  root.classList.add('opening')
  syncInsets()
  const primary = files.find((f) => extOf(f.name) in FORMATS) ?? files[0]
  loadingFile.textContent = primary.name
  loadingMsg.textContent = 'Opening…'
  loading.classList.add('show')
  const t0 = performance.now()
  try {
    const model = await loadFiles(files, (m) => (loadingMsg.textContent = m), viewer.s.cadQuality)
    loadMs = performance.now() - t0
    currentFiles = files
    showModel(model, reload)
    if (!reload) remember(model, primary, source)
    if (isPrintFormat() || doctorOpen) checkMesh(isPrintFormat())
    toast(`Loaded ${model.name} in ${loadMs < 1000 ? loadMs.toFixed(0) + ' ms' : (loadMs / 1000).toFixed(2) + ' s'}`, 'ok', 2200)
  } catch (err) {
    console.error(err)
    toast((err as Error).message || 'Failed to load file', 'err', 6000)
  } finally {
    if (--opens === 0) {
      loading.classList.remove('show')
      root.classList.remove('opening')
      syncInsets()
    }
  }
}

/** `reload` re-opens the same files (e.g. re-tessellating), so the part keeps its orientation. */
function showModel(model: LoadedModel, reload = false) {
  exportDlgKey?.('escape') // a pending CAD export dialog belongs to the previous model
  const p = PER_MODEL
  const s = viewer.s
  if (!reload && (s.section !== p.section || s.upAxis !== p.upAxis || s.rotX || s.rotY || s.rotZ)) viewer.apply(p)
  // A model with colours or textures of its own opens as it is; a plain one takes the look last chosen
  const look = model.plain ? chosenLook : 'original'
  if (!reload && s.materialMode !== look) {
    viewer.apply({ materialMode: look })
    sync()
  }
  viewer.setMeasuring(false)
  viewer.setModel(model)
  document.body.classList.add('has-model')
  $('#hero')?.classList.add('gone')
  titleEl.textContent = model.name
  titleEl.title = model.name
  badgeEl.textContent = model.format
  document.title = `${model.name} — 3D Viewer`
  health = { state: 'idle' }
  doctorBtn.classList.remove('warn')
  looseState = 'unknown'
  syncExplode()
  renderStats()
  renderParts()
  renderAnim()
  renderCad()
  syncMeasure()
  renderDoctor()
}

const baseName = () => (viewer.model?.name ?? 'model').replace(/\.[^.]+$/, '')

/** The open model's CAD source file, if it is a B-Rep model that can be re-tessellated. */
function cadSource() {
  const m = viewer.model
  if (!m || !FORMATS[extOf(m.name)]?.cad) return null
  return currentFiles.find((f) => f.name === m.name) ?? null
}

async function doExport(fmt: ExportFormat) {
  exportMenu.classList.remove('open')
  if (!viewer.model) return
  const cad = cadSource()
  const quality = cad ? await askCadExportQuality(fmt, cad) : null
  if (cad && quality === null) return
  loadingFile.textContent = `Exporting ${fmt.toUpperCase()}`
  loadingMsg.textContent = 'Writing file…'
  loading.classList.add('show')
  await new Promise((r) => setTimeout(r, 30))
  try {
    const retess = cad && quality !== null && quality !== viewer.model.cadQuality
    const replacement = retess ? await tessellateCad(cad, quality, (m) => (loadingMsg.textContent = m)) : undefined
    loadingMsg.textContent = 'Writing file…'
    await viewer.export(fmt, baseName(), replacement)
    toast(`Exported ${baseName()}.${fmt === 'stl-ascii' ? 'stl' : fmt}`, 'ok')
  } catch (e) {
    console.error(e)
    toast(`Export failed: ${(e as Error).message}`, 'err', 6000)
  } finally {
    loading.classList.remove('show')
  }
}

/**
 * Writes every visible part to its own file: straight into a folder the user picks where the browser supports
 * it (Chrome, Edge), otherwise as separate downloads. STEP bodies are exported as they are; a single-mesh model
 * (e.g. STL) is split into its loose parts first.
 */
async function doExportParts(fmt: ExportFormat) {
  exportMenu.classList.remove('open')
  const model = viewer.model
  if (!model) return
  // Pick the folder first, while the click still counts as a user gesture (the picker requires one).
  const pickFolder = (window as unknown as { showDirectoryPicker?: (o?: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker
  let dir: FileSystemDirectoryHandle | null = null
  if (pickFolder) {
    try {
      dir = await pickFolder.call(window, { id: 'export-parts', mode: 'readwrite', startIn: 'downloads' })
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast(`Couldn't use that folder: ${(e as Error).message}`, 'err', 6000)
      return
    }
  }
  if (viewer.parts().length < 2 && !(await separateLooseParts(model))) return
  if (viewer.model !== model) return
  const cad = cadSource()
  const quality = cad ? await askCadExportQuality(fmt, cad, true) : null
  if (cad && quality === null) return
  loadingFile.textContent = `Exporting parts as ${fmt === 'stl-ascii' ? 'STL' : fmt.toUpperCase()}`
  loadingMsg.textContent = 'Preparing…'
  loading.classList.add('show')
  await new Promise((r) => setTimeout(r, 30))
  try {
    const retess = cad && quality !== null && quality !== model.cadQuality
    const replacement = retess ? await tessellateCad(cad, quality, (m) => (loadingMsg.textContent = m)) : undefined
    const save = async (file: string, blob: Blob) => {
      if (dir) {
        const w = await (await dir.getFileHandle(file, { create: true })).createWritable()
        await w.write(blob)
        await w.close()
      } else {
        download(blob, file)
        await new Promise((r) => setTimeout(r, 250)) // browsers drop downloads fired too close together
      }
    }
    const n = await viewer.exportParts(fmt, save, replacement, (done, total) => (loadingMsg.textContent = `Writing part ${done} of ${total}…`))
    toast(dir ? `Exported ${n} parts to the “${dir.name}” folder` : `Exported ${n} parts`, 'ok', 4000)
  } catch (e) {
    console.error(e)
    toast(`Export failed: ${(e as Error).message}`, 'err', 6000)
  } finally {
    loading.classList.remove('show')
  }
}

async function doScreenshot() {
  exportMenu.classList.remove('open')
  await viewer.screenshot(baseName())
  toast('Screenshot saved', 'ok', 1800)
}

async function doRecord() {
  exportMenu.classList.remove('open')
  if (typeof MediaRecorder === 'undefined') return toast('Video recording is not supported in this browser', 'err')
  recBadge.classList.add('show')
  try {
    await viewer.recordTurntable(baseName(), 6, (p) => ((recBadge.lastChild as HTMLElement).textContent = `Recording turntable… ${Math.round(p * 100)}%`))
    toast('Turntable video saved', 'ok')
  } catch (e) {
    toast(`Recording failed: ${(e as Error).message}`, 'err')
  } finally {
    recBadge.classList.remove('show')
  }
}

function toggleMeasure(force?: boolean) {
  viewer.setMeasuring(force ?? !viewer.measuring)
  syncMeasure()
}
function syncMeasure() {
  measureBtn.classList.toggle('on', viewer.measuring)
  measureHint.classList.toggle('show', viewer.measuring)
}
viewer.onMeasure = (d) => {
  if (d != null) measureHint.textContent = `Distance: ${formatLen(d)} · click again to restart · Esc to exit`
  else measureHint.textContent = 'Click two points on the model to measure · Esc to exit'
}

function cycleSection() {
  const order: Settings['section'][] = ['off', 'x', 'y', 'z']
  const next = order[(order.indexOf(viewer.s.section) + 1) % order.length]
  set({ section: next })
  if (next !== 'off') toast(`Section along ${next.toUpperCase()} — adjust in Tools`, '', 1600)
}

// ------------------------------------------------------------------- drag & drop
let dragDepth = 0
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return
  e.preventDefault()
  dragDepth++
  drop.classList.add('show')
})
window.addEventListener('dragover', (e) => e.preventDefault())
window.addEventListener('dragleave', () => {
  if (--dragDepth <= 0) {
    dragDepth = 0
    drop.classList.remove('show')
  }
})
window.addEventListener('drop', async (e) => {
  e.preventDefault()
  dragDepth = 0
  drop.classList.remove('show')
  const dt = e.dataTransfer!
  // Handles (for reopening from Recent) are only available while the event runs, so ask before any await.
  const handles = desktop ? [] : [...dt.items].map((i) => i.kind === 'file' && (i as any).getAsFileSystemHandle?.()).filter(Boolean)
  const files = await filesFromDrop(dt)
  const got = (await Promise.all(handles).catch(() => [])).filter(Boolean) as FileSystemHandle[]
  openFiles(files, false, got.length && got.length === handles.length ? { kind: 'handles', handles: got } : undefined)
})

/** Collects files from a drop, recursing into dropped folders (e.g. a glTF with textures). */
async function filesFromDrop(dt: DataTransfer): Promise<File[]> {
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean) as FileSystemEntry[]
  if (!entries.length) return [...dt.files]
  const out: File[] = []
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      out.push(await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej)))
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader()
      let batch: FileSystemEntry[]
      do {
        batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej))
        await Promise.all(batch.map(walk))
      } while (batch.length)
    }
  }
  await Promise.all(entries.map(walk))
  return out
}

// paste a file from clipboard
window.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files ?? [])]
  if (files.length) openFiles(files)
})

// ------------------------------------------------------------------- keyboard
window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement).tagName
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
  if (e.ctrlKey || e.metaKey || e.altKey) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
      e.preventDefault()
      pickFiles()
    }
    return
  }
  const k = e.key.toLowerCase()
  if (exportDlgKey) {
    // Consume handled keys so e.g. Enter doesn't also click the still-focused Export menu item.
    if (exportDlgKey(k)) e.preventDefault()
    return
  }
  const hasModel = !!viewer.model
  const viewKeys: Record<string, ViewName> = { '1': 'front', '2': 'back', '3': 'left', '4': 'right', '5': 'top', '6': 'bottom', '0': 'iso' }
  if (k === 'o') pickFiles()
  else if (k === '?' || (k === '/' && e.shiftKey)) help.classList.toggle('show')
  else if (k === 'escape') {
    help.classList.remove('show')
    exportMenu.classList.remove('open')
    if (viewer.measuring) toggleMeasure(false)
    else if (doctorOpen) toggleDoctor(false)
  } else if (k === 'h') togglePanel()
  else if (!hasModel) return
  else if (k in viewKeys) viewer.view(viewKeys[k])
  else if (k === 'f') viewer.fit()
  else if (k === 'r') set({ autoRotate: !viewer.s.autoRotate })
  else if (k === 'g') set({ grid: !viewer.s.grid })
  else if (k === 'w') set({ wireframe: !viewer.s.wireframe })
  else if (k === 'e') set({ edges: !viewer.s.edges })
  else if (k === 'p') set({ projection: viewer.s.projection === 'perspective' ? 'orthographic' : 'perspective' })
  else if (k === 'x') cycleSection()
  else if (k === 'm') toggleMeasure()
  else if (k === 'd') toggleDoctor()
  else if (k === 's') doScreenshot()
  else if (k === 'i') toggleStats()
  else return
  e.preventDefault()
})

// ------------------------------------------------------------------- hero buttons
document.querySelectorAll<HTMLElement>('[data-action="open"]').forEach((el) => el.addEventListener('click', () => pickFiles()))

// Windows: offer the File Explorer thumbnail add-on (windows-thumbnails/) on the home page
const isWindows = /Windows/i.test((navigator as any).userAgentData?.platform ?? navigator.userAgent)
document.querySelectorAll<HTMLElement>('.hero-win').forEach((el) => (el.hidden = !isWindows || !!desktop))

// ------------------------------------------------------------------- PWA install + file handling
let installPrompt: (Event & { prompt: () => void }) | null = null
const runningInstalled = () =>
  matchMedia('(display-mode: standalone), (display-mode: window-controls-overlay)').matches || (navigator as any).standalone === true
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault()
  installPrompt = e as any
  installBtn.hidden = runningInstalled()
})
window.addEventListener('appinstalled', () => {
  installPrompt = null
  installBtn.hidden = true
})

// Installed PWA: OS "Open with 3D Viewer" hands us files via the launch queue.
const lq = (window as any).launchQueue
if (lq?.setConsumer) {
  lq.setConsumer(async (params: { files: FileSystemFileHandle[] }) => {
    if (!params.files?.length) return cancelLaunch()
    const files = await Promise.all(params.files.map((f) => f.getFile()))
    openFiles(files, false, { kind: 'handles', handles: params.files })
  })
}

// Desktop app: files opened from the OS (with their .mtl / textures / .bin), and downloaded updates.
if (desktop) {
  desktop.onOpenFiles((files, error, path) => {
    if (error) {
      toast(error, 'err', 6000)
      cancelLaunch()
    }
    openFiles(files.map((f) => new File([f.data], f.name)), false, path ? { kind: 'path', path } : undefined)
  })
  desktop.onUpdate((u) => {
    if (u.state === 'ready')
      offerUpdate(`Version ${u.version} is ready to install.`, 'Restart and update', () => desktop.restartToUpdate(), {
        later: 'It will install when you close 3D Viewer.',
      })
    else if (u.url) offerUpdate(`Version ${u.version} is available.`, 'Download', () => window.open(u.url, '_blank'))
  })
  desktop.ready()
}

// ?url=https://example.com/model.stl
async function openUrl(url: string) {
  loadingFile.textContent = url.split('/').pop() ?? 'model'
  loadingMsg.textContent = 'Downloading…'
  loading.classList.add('show')
  try {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const name = decodeURIComponent(new URL(url, location.href).pathname.split('/').pop() || 'model.glb')
    openFiles([new File([await res.blob()], name)], false, { kind: 'url', url })
  } catch (e) {
    loading.classList.remove('show')
    cancelLaunch()
    toast(`Could not fetch model: ${(e as Error).message}`, 'err', 6000)
  }
}
const urlParam = new URLSearchParams(location.search).get('url')
if (urlParam) openUrl(urlParam)

// ------------------------------------------------------------------- init
// Launched with a file: swap index.html's stand-in spinner for the real one until the file arrives.
document.querySelector('.loading.boot')?.remove()
if (launching && !urlParam) {
  loadingFile.textContent = root.dataset.opening ?? ''
  loadingMsg.textContent = 'Opening…'
  loading.classList.add('show')
  setTimeout(cancelLaunch, 15000) // nothing came (e.g. ?open typed by hand): back to the home screen
}
viewer.apply(loadSettings())
chosenLook = viewer.s.materialMode
viewer.onChange = () => {
  if (viewer.model) renderStatsDebounced()
}
let statsTimer = 0
const renderStatsDebounced = () => {
  clearTimeout(statsTimer)
  statsTimer = window.setTimeout(renderStats, 120)
}
let tab = 0
try {
  tab = +(localStorage.getItem('viewer3d.tab') ?? 0) || 0
} catch { /* ignore */ }
selectTab(Math.min(tab, tabs.length - 1))
togglePanel(panelOpen)
syncInsets(false)
renderRecents()
toggleStats(statsOpen)
sync()
