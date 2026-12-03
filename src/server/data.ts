import type { IntegrationServerApi } from '@doop-design/integration-api/server'
import type { Tables } from '../tables.ts'
import {
  EMPTY_FRAME,
  composeDataOf,
  type CanvasState,
  type ComposeData,
  type FrameState,
  type Languages,
  type StringState,
  type UnitState,
} from '../shared/model.ts'

/**
 * The package's rows as `FrameState`s, read from the database, and the copy `compose` reads from memory. Composition
 * is synchronous, so `loadPages` (awaited by every page load and one-frame render) reads what the frames on those
 * pages need first, and every write reads its frames back once it has written them (`refresh`).
 *
 * Reads of one frame can overlap (a page load, a write's read back): each is numbered as it starts and only lands if
 * no later read of that frame landed first. A read that starts after a write committed sees it, so the last read to
 * start holds the newest rows.
 */

type Rows<K extends keyof Tables> = Tables[K]['$inferSelect']

interface Cached {
  canvasId: string
  state: FrameState
  /** what `apply` is handed, made when `state` or the canvas's languages change: the same object until then */
  data: ComposeData | undefined
}

const IN_CHUNK = 500

function chunks<T>(list: readonly T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += IN_CHUNK) out.push(list.slice(i, i + IN_CHUNK))
  return out
}

/** Frame states built from a canvas's rows (or some frames' rows); a frame with no rows has none. */
function statesOf(units: Rows<'units'>[], strings: Rows<'strings'>[], shown: Rows<'shown'>[]): Map<string, FrameState> {
  const states = new Map<string, FrameState>()
  const of = (frameId: string) => {
    let state = states.get(frameId)
    if (!state) states.set(frameId, (state = { shown: null, layers: {}, units: {}, strings: {} }))
    return state
  }
  for (const row of units) {
    const unit: UnitState = {
      sourceHtml: row.sourceHtml,
      sourceHash: row.sourceHash,
      missing: row.missing,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
    }
    of(row.frameId).units[row.elementId] = unit
  }
  for (const row of strings) {
    const state = of(row.frameId)
    const string: StringState = {
      html: row.html,
      htmlHash: row.htmlHash,
      sourceHash: row.sourceHash,
      outdated: state.units[row.elementId] ? state.units[row.elementId]!.sourceHash !== row.sourceHash : false,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt,
    }
    ;(state.strings[row.elementId] ??= {})[row.language] = string
  }
  for (const row of shown) {
    const state = of(row.frameId)
    if (row.elementId === '') state.shown = row.language
    else state.layers[row.elementId] = row.language
  }
  return states
}

export type Data = ReturnType<typeof createData>

export function createData(doop: IntegrationServerApi, t: Tables) {
  const { eq, inArray, and } = doop.drizzle.orm
  const cache = new Map<string, Cached>()
  const languages = new Map<string, Languages | null>()
  let reads = 0
  const landed = new Map<string, number>()
  /* the read of each frame still on its way, which a page load waits for rather than starting another */
  const inflight = new Map<string, Promise<unknown>>()

  async function readLanguages(canvasId: string): Promise<Languages | null> {
    const [row] = await doop.db.select().from(t.languages).where(eq(t.languages.canvasId, canvasId))
    return row ? { source: row.source, targets: row.targets } : null
  }

  /** Every frame's state on a canvas, from the database: the room's `init` and `GET /l10n`. */
  async function canvasState(canvasId: string): Promise<CanvasState> {
    const [lang, units, strings, shown] = await Promise.all([
      readLanguages(canvasId),
      doop.db.select().from(t.units).where(eq(t.units.canvasId, canvasId)),
      doop.db.select().from(t.strings).where(eq(t.strings.canvasId, canvasId)),
      doop.db.select().from(t.shown).where(eq(t.shown.canvasId, canvasId)),
    ])
    /* rows of a frame the canvas no longer has (deleted while the package was not installed) are not its state */
    const onCanvas = new Set(doop.getCanvas(canvasId)?.frames.map((frame) => frame.id))
    const frames = [...statesOf(units, strings, shown)].filter(([frameId]) => onCanvas.has(frameId))
    return { languages: lang, frames: Object.fromEntries(frames) }
  }

  async function readFrames(canvasId: string, frameIds: readonly string[]): Promise<Map<string, FrameState>> {
    const units: Rows<'units'>[] = []
    const strings: Rows<'strings'>[] = []
    const shown: Rows<'shown'>[] = []
    for (const ids of chunks(frameIds)) {
      const [u, s, f] = await Promise.all([
        doop.db
          .select()
          .from(t.units)
          .where(and(eq(t.units.canvasId, canvasId), inArray(t.units.frameId, ids))),
        doop.db
          .select()
          .from(t.strings)
          .where(and(eq(t.strings.canvasId, canvasId), inArray(t.strings.frameId, ids))),
        doop.db
          .select()
          .from(t.shown)
          .where(and(eq(t.shown.canvasId, canvasId), inArray(t.shown.frameId, ids))),
      ])
      units.push(...u)
      strings.push(...s)
      shown.push(...f)
    }
    return statesOf(units, strings, shown)
  }

  function remember(canvasId: string, frameId: string, state: FrameState) {
    const lang = languages.get(canvasId) ?? null
    cache.set(frameId, { canvasId, state, data: composeDataOf(lang, state) })
  }

  /** Read these frames (and the canvas's languages, when asked or not yet known) into memory. Answers each frame's
   *  state as read, for the frames whose read landed. */
  async function read(
    canvasId: string,
    frameIds: readonly string[],
    withLanguages = false,
  ): Promise<Map<string, FrameState>> {
    const numbered = frameIds.map((frameId) => [frameId, ++reads] as const)
    const reading = Promise.all([
      withLanguages || !languages.has(canvasId) ? readLanguages(canvasId) : undefined,
      frameIds.length ? readFrames(canvasId, frameIds) : new Map<string, FrameState>(),
    ])
    for (const frameId of frameIds) inflight.set(frameId, reading)
    let lang: Languages | null | undefined
    let states: Map<string, FrameState>
    try {
      ;[lang, states] = await reading
    } finally {
      for (const frameId of frameIds) if (inflight.get(frameId) === reading) inflight.delete(frameId)
    }
    if (lang !== undefined) {
      languages.set(canvasId, lang)
      for (const cached of cache.values())
        if (cached.canvasId === canvasId) cached.data = composeDataOf(lang, cached.state)
    }
    const read = new Map<string, FrameState>()
    for (const [frameId, n] of numbered) {
      if ((landed.get(frameId) ?? 0) > n) continue
      landed.set(frameId, n)
      const state = states.get(frameId) ?? EMPTY_FRAME
      remember(canvasId, frameId, state)
      read.set(frameId, state)
    }
    return read
  }

  return {
    canvasState,
    read,

    /** What `apply` is handed for this frame, from memory. */
    frameData(canvasId: string, frameId: string): ComposeData | undefined {
      const cached = cache.get(frameId)
      return cached?.canvasId === canvasId ? cached.data : undefined
    },

    /** The frame's state in memory, if it was read. */
    cached(frameId: string): (Cached & { frameId: string }) | undefined {
      const cached = cache.get(frameId)
      return cached && { ...cached, frameId }
    },

    languagesOf(canvasId: string): Languages | null | undefined {
      return languages.get(canvasId)
    },

    /** The frames of these pages (and `frameIds`) not in memory yet, read in. Answers at once when every one is. */
    async loadPages(canvasId: string, pageIds: readonly string[], frameIds: readonly string[]): Promise<void> {
      const canvas = doop.getCanvas(canvasId)
      if (!canvas) return
      const pages = new Set(pageIds)
      const firstPage = canvas.pages?.[0]?.id ?? `${canvas.id}:page1`
      const wanted = new Set(frameIds)
      for (const frame of canvas.frames) if (pages.has(frame.pageId ?? firstPage)) wanted.add(frame.id)
      const waiting = [...wanted].flatMap((frameId) => inflight.get(frameId) ?? [])
      const missing = [...wanted].filter((frameId) => !cache.has(frameId) && !inflight.has(frameId))
      if (!missing.length && !waiting.length && languages.has(canvasId)) return
      await Promise.all([read(canvasId, missing), ...waiting])
    },

    /** Forget the frames of these pages, and the canvas's languages once no frame of it is left. */
    evictPages(canvasId: string, pageIds: readonly string[]): void {
      const canvas = doop.getCanvas(canvasId)
      const pages = new Set(pageIds)
      const firstPage = canvas?.pages?.[0]?.id ?? `${canvasId}:page1`
      const onCanvas = new Map((canvas?.frames ?? []).map((frame) => [frame.id, frame.pageId ?? firstPage]))
      for (const [frameId, cached] of cache) {
        if (cached.canvasId !== canvasId) continue
        const page = onCanvas.get(frameId)
        if (page === undefined || pages.has(page)) forget(frameId)
      }
      if (![...cache.values()].some((cached) => cached.canvasId === canvasId)) languages.delete(canvasId)
    },

    forget,

    forgetCanvas(canvasId: string): void {
      for (const [frameId, cached] of cache) if (cached.canvasId === canvasId) forget(frameId)
      languages.delete(canvasId)
    },
  }

  function forget(frameId: string): void {
    cache.delete(frameId)
  }
}
