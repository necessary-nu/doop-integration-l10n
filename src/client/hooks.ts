import { openLayersTab, useFrames } from '@doop-design/integration-api'
import { useMemo, useSyncExternalStore } from 'react'
import type { CanvasState } from '../shared/model.ts'
import { languageShown } from './status.ts'
import { roomStore } from './store.ts'

/** The open canvas's localisation state, re-rendering when the room or a write changes it. */
export function useCanvasState(): CanvasState | null {
  return useSyncExternalStore(roomStore.subscribe, roomStore.getState)
}

/** The language a page shows: the one every frame on it shows (null: the source), or `mixed`. */
export function usePageLanguage(pageId: string | null): string | null | 'mixed' {
  /* with no page, every frame of the canvas, which the answer leaves out */
  const frames = useFrames(pageId ?? undefined)
  const state = useCanvasState()
  return useMemo(
    () => (pageId ? languageShown(frames.map((frame) => state?.frames[frame.id])) : null),
    [frames, pageId, state],
  )
}

/** Open the Strings tab of the Layers panel. */
export function openStrings(): void {
  openLayersTab('l10n', 'strings')
}
