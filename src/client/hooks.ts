import { canEditOpenCanvas, canvasPages, pageFrames, useStore } from '@doop-design/integration-api'
import { useMemo, useSyncExternalStore } from 'react'
import type { CanvasState } from '../shared/model.ts'
import { languageShown } from './status.ts'
import { roomStore } from './store.ts'

/** The open canvas's localisation state, re-rendering when the room or a write changes it. */
export function useCanvasState(): CanvasState | null {
  return useSyncExternalStore(roomStore.subscribe, roomStore.getState)
}

/** Whether this person may change the canvas: flips are everyone's, so readers see them and cannot make them. */
export function useCanEdit(): boolean {
  return useStore(canEditOpenCanvas)
}

/** The page in view: the active page, else the canvas's first. */
export function usePageId(): string | null {
  return useStore((s) => s.activePageId ?? (s.canvas ? (canvasPages(s.canvas)[0]?.id ?? null) : null))
}

/** The language a page shows: the one every frame on it shows (null: the source), or `mixed`. */
export function usePageLanguage(pageId: string | null): string | null | 'mixed' {
  const canvas = useStore((s) => s.canvas)
  const state = useCanvasState()
  return useMemo(
    () => (canvas && pageId ? languageShown(pageFrames(canvas, pageId).map((frame) => state?.frames[frame.id])) : null),
    [canvas, pageId, state],
  )
}

/** Open the Strings tab of the Layers panel. */
export function openStrings(): void {
  const store = useStore.getState()
  store.setLayersOpen(true)
  store.setLayersTab('l10n:strings')
}
