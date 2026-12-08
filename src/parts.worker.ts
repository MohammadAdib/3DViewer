/// <reference lib="webworker" />
// Finds the loose parts of each mesh off the main thread (see looseParts in meshfix.ts).
import { looseParts } from './meshfix'

export interface PartsTask {
  id: number
  /** One triangle soup (9 floats per triangle) per mesh, in that mesh's own space. */
  soups: Float32Array[]
}

export type PartsResult =
  | { id: number; ok: true; parts: { partOf: Int32Array; count: number }[] }
  | { id: number; ok: false; error: string }

const post = (m: PartsResult, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer)

self.onmessage = (e: MessageEvent<PartsTask>) => {
  const { id, soups } = e.data
  try {
    const parts = soups.map((s) => looseParts(s))
    post({ id, ok: true, parts }, parts.map((p) => p.partOf.buffer))
  } catch (err) {
    post({ id, ok: false, error: (err as Error).message || String(err) })
  }
}
