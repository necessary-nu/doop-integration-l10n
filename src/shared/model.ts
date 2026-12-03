/**
 * What the localisation integration keeps, as the server answers it and the room carries it. The browser's store
 * holds a `CanvasState` (the room's `init`) and applies each `RoomMessage` to it; `composeDataOf` turns one frame of
 * it into what `apply` is handed, on both sides.
 */

/** A canvas's languages: the one its designs are written in, and the ones they are translated into. */
export interface Languages {
  source: string
  targets: string[]
}

/** An element made translatable: its `data-doop-id` is its key in `FrameState.units`. `sourceHtml` is its content
 *  in the frame's source as last seen, `sourceHash` the hash it is compared by (`contentHash`). `missing`: the
 *  frame was written without the element; its strings are kept for when it comes back. */
export interface UnitState {
  sourceHtml: string
  sourceHash: string
  missing: boolean
  createdBy: string
  createdAt: number
}

/** One translation of a unit. `sourceHash` is the hash of the source it was made against; `outdated` is whether
 *  that is no longer the unit's. `htmlHash` is the hash of `html`, which `apply` marks the element with so the
 *  browser can tell a person's edit of the translation from the translation (`editedUnits`). */
export interface StringState {
  html: string
  htmlHash: string
  sourceHash: string
  outdated: boolean
  updatedBy: string
  updatedAt: number
}

/** What one frame shows and holds. `shown` is the language the frame is flipped to (null: its source). `layers`
 *  are the layers flipped on their own, by element id: the nearest one around an element wins over the frame's, and
 *  may be the source language. `strings` are by element id, then language. */
export interface FrameState {
  shown: string | null
  layers: Record<string, string>
  units: Record<string, UnitState>
  strings: Record<string, Record<string, StringState>>
}

/** A canvas's whole state: `initData`, and the answer of `GET /api/canvases/:id/l10n`. Frames with nothing kept are
 *  not listed. `languages` is null until someone sets them. */
export interface CanvasState {
  languages: Languages | null
  frames: Record<string, FrameState>
}

/** What `doop.broadcast` sends the room after a write, to apply to a `CanvasState`: the languages replaced, or each
 *  named frame's state replaced (null: it holds nothing any more). */
export type RoomMessage =
  { type: 'languages'; languages: Languages | null } | { type: 'frames'; frames: Record<string, FrameState | null> }

/** What `apply` is handed for one frame: the languages flipped, and the translations by element id and language. */
export interface ComposeData {
  source: string
  frame: string | null
  layers: Record<string, string>
  strings: Record<string, Record<string, { html: string; hash: string }>>
}

export const EMPTY_FRAME: FrameState = Object.freeze({ shown: null, layers: {}, units: {}, strings: {} })

/** The data `apply` needs for a frame, or undefined when nothing on it shows another language than the source (so
 *  composition skips it). */
export function composeDataOf(languages: Languages | null, frame: FrameState | undefined): ComposeData | undefined {
  if (!languages || !frame) return undefined
  const flipped = (language: string | null) => language !== null && language !== languages.source
  if (!flipped(frame.shown) && !Object.values(frame.layers).some(flipped)) return undefined
  const strings: ComposeData['strings'] = {}
  for (const [elementId, byLanguage] of Object.entries(frame.strings)) {
    if (!frame.units[elementId]) continue
    strings[elementId] = Object.fromEntries(
      Object.entries(byLanguage).map(([language, entry]) => [language, { html: entry.html, hash: entry.htmlHash }]),
    )
  }
  return { source: languages.source, frame: flipped(frame.shown) ? frame.shown : null, layers: frame.layers, strings }
}

/** `state` with `message` applied, as a new object (the frames it does not name are the same objects as before). */
export function applyRoomMessage(state: CanvasState, message: RoomMessage): CanvasState {
  if (message.type === 'languages') return { ...state, languages: message.languages }
  const frames = { ...state.frames }
  for (const [frameId, frame] of Object.entries(message.frames)) {
    if (frame) frames[frameId] = frame
    else delete frames[frameId]
  }
  return { ...state, frames }
}

/** A BCP 47 tag as people write them (`en`, `pt-BR`, `zh-Hant-TW`, `es-419`). */
export const LANGUAGE_TAG = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,3}$/

/** At most this many target languages per canvas. */
export const MAX_TARGETS = 40

/** A translation longer than this is refused. */
export const MAX_STRING_CHARS = 20_000

/** At most this many units in one frame. */
export const MAX_UNITS_PER_FRAME = 1_000
