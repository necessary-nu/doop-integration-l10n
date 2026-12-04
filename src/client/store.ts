import {
  applyRoomMessage,
  composeDataOf,
  type CanvasState,
  type ComposeData,
  type FrameState,
  type Languages,
  type RoomMessage,
} from '../shared/model.ts'

/**
 * The browser's copy of the open canvas's localisation state: the room's `init` (`onRoomData`), then every
 * `RoomMessage` the server broadcasts (`onRoomMessage`). `frameData` answers the same object for a frame while its
 * state, the canvas's languages and what it keeps of the frame are the same objects, as Doop's compose pipeline
 * asks, so a frame is composed again only when its own data changed.
 *
 * A person's edit of a translation is kept (`keep`) the moment the frame's document is stripped: Doop compares the
 * document with the stored one composed as soon as `strip` returns, and shows the stored one where they differ, so the
 * edit has to be in `frameData` before the save that stores it lands. What is kept is laid over the room's state until
 * it is let go: once the save has landed, or when it is refused, the frame then composed with what is stored.
 */
export interface RoomStore {
  onRoomData(canvasId: string, data: unknown): void
  onRoomMessage(canvasId: string, payload: unknown): void
  frameData(frameId: string): ComposeData | undefined
  subscribe(listener: () => void): () => void
  /** the open canvas's state, null before its room's `init` */
  getState(): CanvasState | null
  canvasId(): string | null
  /** lay `html` over the frame's `language` translation of `elementId` in `frameData` (its listeners called) until
   *  the answer is called; a later `keep` of the same translation replaces it, and letting go of the earlier one
   *  then changes nothing. `hash` is `contentHash(html)`. */
  keep(frameId: string, elementId: string, language: string, html: string, hash: string): () => void
}

interface Kept {
  elementId: string
  language: string
  html: string
  hash: string
}

const EMPTY: CanvasState = { languages: null, frames: {} }

export function createRoomStore(): RoomStore {
  let openCanvas: string | null = null
  let state: CanvasState | null = null
  const listeners = new Set<() => void>()
  const made = new WeakMap<FrameState, { languages: Languages | null; data: ComposeData | undefined }>()
  /* by frame, then `element/language`; a frame's map is replaced, never changed, so it can key `merged` */
  const kept = new Map<string, ReadonlyMap<string, Kept>>()
  const merged = new WeakMap<FrameState, { kept: ReadonlyMap<string, Kept>; frame: FrameState }>()

  function notify() {
    for (const listener of [...listeners]) listener()
  }

  function set(next: CanvasState | null) {
    state = next
    notify()
  }

  /** the frame's state with what is kept of it laid over its strings */
  function shownFrame(frameId: string): FrameState | undefined {
    const frame = state?.frames[frameId]
    const edits = kept.get(frameId)
    if (!frame || !edits) return frame
    const known = merged.get(frame)
    if (known?.kept === edits) return known.frame
    const strings = { ...frame.strings }
    for (const { elementId, language, html, hash } of edits.values()) {
      const stored = strings[elementId]?.[language]
      strings[elementId] = {
        ...strings[elementId],
        [language]: stored
          ? { ...stored, html, htmlHash: hash }
          : {
              html,
              htmlHash: hash,
              sourceHash: frame.units[elementId]?.sourceHash ?? '',
              outdated: false,
              updatedBy: '',
              updatedAt: 0,
            },
      }
    }
    const shown = { ...frame, strings }
    merged.set(frame, { kept: edits, frame: shown })
    return shown
  }

  return {
    onRoomData(canvasId, data) {
      openCanvas = canvasId
      kept.clear()
      set(isCanvasState(data) ? data : EMPTY)
    },
    onRoomMessage(canvasId, payload) {
      if (canvasId !== openCanvas || !state || !isRoomMessage(payload)) return
      set(applyRoomMessage(state, payload))
    },
    frameData(frameId) {
      const frame = shownFrame(frameId)
      if (!state || !frame) return undefined
      const known = made.get(frame)
      if (known && known.languages === state.languages) return known.data
      const data = composeDataOf(state.languages, frame)
      made.set(frame, { languages: state.languages, data })
      return data
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getState: () => state,
    canvasId: () => openCanvas,
    keep(frameId, elementId, language, html, hash) {
      const key = `${elementId}/${language}`
      const edit: Kept = { elementId, language, html, hash }
      kept.set(frameId, new Map(kept.get(frameId)).set(key, edit))
      notify()
      return () => {
        const edits = kept.get(frameId)
        if (edits?.get(key) !== edit) return
        const rest = new Map(edits)
        rest.delete(key)
        if (rest.size) kept.set(frameId, rest)
        else kept.delete(frameId)
        notify()
      }
    },
  }
}

function isCanvasState(value: unknown): value is CanvasState {
  return typeof value === 'object' && value !== null && 'frames' in value && 'languages' in value
}

function isRoomMessage(value: unknown): value is RoomMessage {
  const type = (value as { type?: unknown } | null)?.type
  return type === 'languages' || type === 'frames'
}

/** The page's one store: the open canvas's room feeds it, and the editor's controls read it. */
export const roomStore = createRoomStore()
