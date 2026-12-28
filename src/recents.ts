// Recently opened models for the home screen. An entry keeps a way to open the model again, never the file:
// its path in the desktop app, its file handles in browsers with the File System Access API (Chrome, Edge),
// or the URL it was downloaded from. A small picture of the model, taken when it opened, goes with it.

export type Source =
  | { kind: 'path'; path: string }
  | { kind: 'handles'; handles: FileSystemHandle[] }
  | { kind: 'url'; url: string }

export interface Recent {
  id: string
  name: string
  format: string
  size: number
  openedAt: number
  thumb: Blob | null
  source: Source
}

const MAX = 20
/** Set while the list has entries, so index.html can make room for it before the first paint. */
export const HINT = 'viewer3d.recents'

let dbp: Promise<IDBDatabase> | null = null
function db() {
  return (dbp ??= new Promise((res, rej) => {
    const req = indexedDB.open('viewer3d', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('recent', { keyPath: 'id' })
    req.onsuccess = () => res(req.result)
    req.onerror = () => rej(req.error)
  }))
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const t = (await db()).transaction('recent', mode)
  const req = fn(t.objectStore('recent'))
  return new Promise((res, rej) => {
    t.oncomplete = () => res(req ? req.result : (undefined as T))
    t.onerror = t.onabort = () => rej(t.error)
  })
}

function hint(n: number) {
  try {
    if (n) localStorage.setItem(HINT, '1')
    else localStorage.removeItem(HINT)
  } catch { /* storage blocked */ }
}

/** Newest first. */
export async function list(): Promise<Recent[]> {
  try {
    const all = (await run<Recent[]>('readonly', (s) => s.getAll())).sort((a, b) => b.openedAt - a.openedAt)
    hint(all.length)
    return all
  } catch {
    return []
  }
}

/** Adds or refreshes an entry (matched by path, URL or file handle) and drops the oldest past MAX. */
export async function add(entry: Omit<Recent, 'id'>): Promise<void> {
  const all = await list()
  const same = await findSame(all, entry)
  const id = same?.id ?? crypto.randomUUID()
  const stale = all.filter((r) => r !== same).slice(MAX - 1)
  await run('readwrite', (s) => {
    s.put({ ...entry, id })
    for (const r of stale) s.delete(r.id)
  })
  hint(1)
}

async function findSame(all: Recent[], e: Omit<Recent, 'id'>) {
  const src = e.source
  for (const r of all) {
    const o = r.source
    // Windows and macOS ignore case in paths (on Linux this at worst merges two entries)
    if (src.kind === 'path' && o.kind === 'path' && src.path.toLowerCase() === o.path.toLowerCase()) return r
    if (src.kind === 'url' && o.kind === 'url' && src.url === o.url) return r
    if (src.kind === 'handles' && o.kind === 'handles' && r.name === e.name) {
      try {
        if (await src.handles[0].isSameEntry(o.handles[0])) return r
      } catch { /* handle no longer valid */ }
    }
  }
  return null
}

export async function remove(id: string) {
  await run('readwrite', (s) => s.delete(id))
  hint((await list()).length)
}

export async function clear() {
  await run('readwrite', (s) => s.clear())
  hint(0)
}

/** Files behind stored handles, asking for read access again if the browser has let it lapse. Null if refused. */
export async function filesFrom(handles: FileSystemHandle[]): Promise<File[] | null> {
  for (const h of handles as any[]) {
    if ((await h.queryPermission?.({ mode: 'read' })) === 'granted') continue
    if ((await h.requestPermission?.({ mode: 'read' })) !== 'granted') return null
  }
  const out: File[] = []
  const walk = async (h: any): Promise<void> => {
    if (h.kind === 'file') out.push(await h.getFile())
    else for await (const child of h.values()) await walk(child)
  }
  for (const h of handles) await walk(h)
  return out
}
