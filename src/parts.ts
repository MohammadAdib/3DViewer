// Separate by loose parts: finds the vertex-connected pieces of each mesh and splits them into their own meshes,
// so they can be exploded apart, listed and hidden one by one.
import * as THREE from 'three'
import type { PartsResult, PartsTask } from './parts.worker'

/**
 * Meshes that can be split. Skinned, instanced and morphing meshes are left whole: their pieces would lose the
 * deformation. They still count as one part each when exploding.
 */
export function splittableMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = []
  root.traverse((o) => {
    const m = o as THREE.Mesh
    if (!m.isMesh || o.userData.isOverlay) return
    if ((m as THREE.SkinnedMesh).isSkinnedMesh || (m as THREE.InstancedMesh).isInstancedMesh) return
    if (!m.geometry.attributes.position || Object.keys(m.geometry.morphAttributes).length) return
    out.push(m)
  })
  return out
}

/** Triangle positions of a geometry, 9 floats per triangle, in its own space. */
function soupOf(g: THREE.BufferGeometry): Float32Array {
  const pos = g.attributes.position
  const idx = g.index
  const n = Math.floor((idx ? idx.count : pos.count) / 3) * 3
  const out = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    const v = idx ? idx.getX(i) : i
    out[i * 3] = pos.getX(v)
    out[i * 3 + 1] = pos.getY(v)
    out[i * 3 + 2] = pos.getZ(v)
  }
  return out
}

let worker: Worker | null = null
let nextId = 0

/** For each mesh: which loose part each of its triangles belongs to, and how many parts it has. */
export function findLooseParts(meshes: THREE.Mesh[]): Promise<{ partOf: Int32Array; count: number }[]> {
  const soups = meshes.map((m) => soupOf(m.geometry))
  const w = (worker ??= new Worker(new URL('./parts.worker.ts', import.meta.url), { type: 'module' }))
  const id = ++nextId
  return new Promise((resolve, reject) => {
    const done = () => {
      w.removeEventListener('message', onMsg)
      w.removeEventListener('error', onErr)
    }
    const onMsg = (e: MessageEvent<PartsResult>) => {
      const m = e.data
      if (m.id !== id) return
      done()
      m.ok ? resolve(m.parts) : reject(new Error(m.error))
    }
    const onErr = (e: ErrorEvent) => {
      done()
      w.terminate()
      if (worker === w) worker = null
      reject(new Error(e.message || 'Finding loose parts failed (the model may be too large).'))
    }
    w.addEventListener('message', onMsg)
    w.addEventListener('error', onErr)
    w.postMessage({ id, soups } satisfies PartsTask, soups.map((s) => s.buffer))
  })
}

/** Copies the given vertices of an attribute (raw values, so normalized and interleaved data stay exact). */
function gather(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, used: Uint32Array, n: number) {
  const { itemSize } = attr
  const inter = (attr as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute
  const src = (inter ? (attr as THREE.InterleavedBufferAttribute).data.array : attr.array) as ArrayLike<number>
  const stride = inter ? (attr as THREE.InterleavedBufferAttribute).data.stride : itemSize
  const offset = inter ? (attr as THREE.InterleavedBufferAttribute).offset : 0
  const out = new (src.constructor as new (n: number) => THREE.TypedArray)(n * itemSize)
  for (let i = 0; i < n; i++) {
    const b = used[i] * stride + offset
    for (let c = 0; c < itemSize; c++) out[i * itemSize + c] = src[b + c]
  }
  return new THREE.BufferAttribute(out, itemSize, attr.normalized)
}

/**
 * Splits a mesh into one mesh per loose part, largest first. Every vertex attribute and per-face material
 * (geometry group) is kept; the pieces share the original material and sit in the same place.
 */
export function splitMesh(mesh: THREE.Mesh, partOf: Int32Array, count: number): THREE.Mesh[] {
  const g = mesh.geometry
  const idx = g.index
  const tris = partOf.length
  const vertCount = g.attributes.position.count

  // triangles of each part, in original order so material groups stay contiguous
  const sizes = new Uint32Array(count)
  for (let t = 0; t < tris; t++) sizes[partOf[t]]++
  const start = new Uint32Array(count + 1)
  for (let p = 0; p < count; p++) start[p + 1] = start[p] + sizes[p]
  const fill = start.slice(0, count)
  const order = new Uint32Array(tris)
  for (let t = 0; t < tris; t++) order[fill[partOf[t]]++] = t

  // material index per triangle, from the geometry groups
  let matOf: Int32Array | null = null
  if (g.groups.length) {
    matOf = new Int32Array(tris).fill(-1)
    for (const gr of g.groups) {
      const end = Math.min(tris, Math.floor((gr.start + gr.count) / 3))
      for (let t = Math.floor(gr.start / 3); t < end; t++) matOf[t] = gr.materialIndex ?? 0
    }
  }

  const remap = new Int32Array(vertCount).fill(-1)
  const pieces: { mesh: THREE.Mesh; tris: number }[] = []
  for (let p = 0; p < count; p++) {
    const list = order.subarray(start[p], start[p + 1])
    const used = new Uint32Array(list.length * 3)
    const index = new Uint32Array(list.length * 3)
    let nv = 0
    for (let i = 0; i < list.length; i++) {
      for (let k = 0; k < 3; k++) {
        const v = idx ? idx.getX(list[i] * 3 + k) : list[i] * 3 + k
        if (remap[v] < 0) {
          remap[v] = nv
          used[nv++] = v
        }
        index[i * 3 + k] = remap[v]
      }
    }
    const pg = new THREE.BufferGeometry()
    for (const [name, attr] of Object.entries(g.attributes)) pg.setAttribute(name, gather(attr, used, nv))
    pg.setIndex(new THREE.BufferAttribute(index, 1))
    if (matOf) {
      // one group per run of triangles sharing a material
      let runStart = 0
      for (let i = 1; i <= list.length; i++) {
        if (i === list.length || matOf[list[i]] !== matOf[list[runStart]]) {
          if (matOf[list[runStart]] >= 0) pg.addGroup(runStart * 3, (i - runStart) * 3, matOf[list[runStart]])
          runStart = i
        }
      }
    }
    for (let i = 0; i < nv; i++) remap[used[i]] = -1

    const piece = new THREE.Mesh(pg, mesh.material)
    piece.position.copy(mesh.position)
    piece.quaternion.copy(mesh.quaternion)
    piece.scale.copy(mesh.scale)
    piece.visible = mesh.visible
    piece.renderOrder = mesh.renderOrder
    piece.userData = { ...mesh.userData } // keeps userData.body, the source body index
    pieces.push({ mesh: piece, tris: list.length })
  }
  pieces.sort((a, b) => b.tris - a.tris)
  return pieces.map((p) => p.mesh)
}
