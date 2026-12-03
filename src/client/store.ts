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
 * state and the canvas's languages are the same objects, as Doop's compose pipeline asks, so a frame is composed
 * again only when its own data changed.
 */
export interface RoomStore {
  onRoomData(canvasId: string, data: unknown): void
  onRoomMessage(canvasId: string, payload: unknown): void
  frameData(frameId: string): ComposeData | undefined
  subscribe(listener: () => void): () => void
  /** the open canvas's state, null before its room's `init` */
  getState(): CanvasState | null
  canvasId(): string | null
  /** hand the frame's composition a new data object, though its state is the same, so the frame is composed and
   *  posted to its document again: what puts back a person's edit of a translation that was not saved */
  recompose(frameId: string): void
}

const EMPTY: CanvasState = { languages: null, frames: {} }

export function createRoomStore(): RoomStore {
  let openCanvas: string | null = null
  let state: CanvasState | null = null
  const listeners = new Set<() => void>()
  const made = new WeakMap<FrameState, { languages: Languages | null; data: ComposeData | undefined }>()

  function set(next: CanvasState | null) {
    state = next
    for (const listener of [...listeners]) listener()
  }

  return {
    onRoomData(canvasId, data) {
      openCanvas = canvasId
      set(isCanvasState(data) ? data : EMPTY)
    },
    onRoomMessage(canvasId, payload) {
      if (canvasId !== openCanvas || !state || !isRoomMessage(payload)) return
      set(applyRoomMessage(state, payload))
    },
    frameData(frameId) {
      const frame = state?.frames[frameId]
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
    recompose(frameId) {
      const frame = state?.frames[frameId]
      if (state && frame) set({ ...state, frames: { ...state.frames, [frameId]: { ...frame } } })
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
