import { measureOverflow, type ElementOverflow } from '@doop-design/integration-api'
import { useSyncExternalStore } from 'react'

/**
 * Which translated elements overflow their box, as each frame's runtime last measured them (Doop's
 * `measureOverflow`). The markers measure a flipped frame when its document or its translations change; the element
 * section reads the same answers.
 */

export type Overflow = Record<string, ElementOverflow | null>

const measured = new Map<string, Overflow>()
const listeners = new Set<() => void>()

function changed(): void {
  for (const listener of [...listeners]) listener()
}

/** Ask the frame's runtime about `elementIds` and keep its answer. A frame not on screen answers nothing. */
export async function measure(frameId: string, elementIds: readonly string[]): Promise<void> {
  if (!elementIds.length) return forget(frameId)
  const answer = await measureOverflow(frameId, [...elementIds])
  if (!answer) return
  if (JSON.stringify(answer) === JSON.stringify(measured.get(frameId))) return
  measured.set(frameId, answer)
  changed()
}

export function forget(frameId: string): void {
  if (measured.delete(frameId)) changed()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useOverflow(frameId: string): Overflow | undefined {
  return useSyncExternalStore(subscribe, () => measured.get(frameId))
}
