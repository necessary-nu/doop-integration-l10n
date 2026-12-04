import type { Canvas, Frame, FramesCopied, IntegrationServerApi } from '@doop-design/integration-api/server'
import type { Tables } from '../tables.ts'
import { fittingTranslations, unitSources } from '../shared/compose.ts'
import { exportedFile, exportedStrings, importedStrings, type ExchangeFormat } from '../shared/exchange.ts'
import { addedInlineData } from '../shared/inlineData.ts'
import { textLeaves } from '../shared/leaves.ts'
import {
  ELEMENT_ID,
  attr,
  contentHash,
  normaliseTranslation,
  parseDocument,
  walk,
  type Element,
} from '../shared/markup.ts'
import {
  LANGUAGE_TAG,
  MAX_STRING_CHARS,
  MAX_TARGETS,
  MAX_UNITS_PER_FRAME,
  type FrameState,
  type Languages,
  type RoomMessage,
  type UnitState,
} from '../shared/model.ts'
import type { Data } from './data.ts'

/**
 * Every write the package makes, from its routes and its MCP tools alike. Each one writes its rows, reads the frames
 * it touched back into memory (`publish`), and then: retires the cached renders of the frames whose composition
 * changed (`bumpRender`, by the frame's id, the key Doop gives a render when `compose` names no `renderKeys`), sends
 * those frames composed again to the clients that do not compose the package's part (`restyle`), and tells the room
 * the frames' new state (`broadcast`). Inside a request or a tool call the last two wait for its commit.
 *
 * A refusal is a `Refusal`, with the HTTP status a route answers it with.
 */

export class Refusal extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

/** Where a flip applies: a page's frames, one frame, or one layer of a frame. */
export type FlipTarget = { pageId: string } | { frameId: string; elementId?: string }

/** An element to make translatable: by the id it wears, or by its place in the frame's saved HTML (the editor's
 *  selection), which Doop stamps an id into. `like` is the live element's excerpt, as `ensureElementId` takes it. */
export type UnitPick = { elementId: string } | { selector: string; like?: string }

export interface StringInput {
  frameId: string
  elementId: string
  language: string
  html: string
  /** the hash of the source this translation was made against; the unit's current source when not given */
  sourceHash?: string
}

export interface StringRefusal {
  frameId: string
  elementId: string
  language: string
  reason: string
  /** the status a route answers it with, when not the usual 404 or 409 */
  status?: number
}

/** How long a deleted frame's rows are kept, for the editor's undo to bring the frame back with its translations. */
export const KEEP_DELETED_MS = 24 * 60 * 60 * 1000

export type Service = ReturnType<typeof createService>

export function createService(doop: IntegrationServerApi, t: Tables, data: Data) {
  const { and, eq, inArray, lt, ne, notInArray, or, sql } = doop.drizzle.orm

  /**
   * Read the frames back, tell everyone what changed, and answer their states. A frame's renders are retired and its
   * clients restyled when what `apply` is handed for it changed, or when it was not in memory before: its renders
   * from before it left (an image, a thumbnail) composed what it held then, which is not known here. `flipped` are
   * the frames a change of languages can change besides those in memory and `frameIds`, retired without being read.
   */
  async function publish(
    canvasId: string,
    frameIds: Iterable<string>,
    options: { languages?: boolean; flipped?: Iterable<string> } = {},
  ): Promise<Record<string, FrameState | null>> {
    const ids = [...new Set(frameIds)]
    /* what each frame composed with before, or undefined when it was not in memory */
    const before = new Map<string, string | undefined>()
    const composed = (frameId: string) => JSON.stringify(data.frameData(canvasId, frameId) ?? null)
    const onCanvas = (doop.getCanvas(canvasId)?.frames ?? []).map((frame) => frame.id)
    const held = (frameId: string) => data.cached(frameId)?.canvasId === canvasId
    /* a change of languages can change every flipped frame's composition */
    const watched = options.languages
      ? [...new Set([...ids, ...onCanvas.filter(held), ...(options.flipped ?? [])])]
      : ids
    for (const frameId of watched) before.set(frameId, held(frameId) ? composed(frameId) : undefined)
    const states = await data.read(canvasId, ids, options.languages)
    const changed = watched.filter((frameId) => {
      const was = before.get(frameId)
      return was === undefined || composed(frameId) !== was
    })
    for (const frameId of changed) doop.bumpRender(canvasId, frameId)
    if (changed.length) doop.restyle(canvasId, changed)
    const frames: Record<string, FrameState | null> = {}
    for (const frameId of ids) {
      const state = states.get(frameId) ?? data.cached(frameId)?.state
      frames[frameId] = state && !isEmpty(state) ? state : null
    }
    if (options.languages) say(canvasId, { type: 'languages', languages: data.languagesOf(canvasId) ?? null })
    if (ids.length) say(canvasId, { type: 'frames', frames })
    return frames
  }

  function say(canvasId: string, message: RoomMessage) {
    doop.broadcast(canvasId, message)
  }

  function frameOn(canvas: Canvas, frameId: string): Frame {
    const frame = canvas.frames.find((candidate) => candidate.id === frameId)
    if (!frame) throw new Refusal(`no frame ${frameId} on this canvas`, 404)
    return frame
  }

  async function languagesOf(canvasId: string): Promise<Languages> {
    await data.read(canvasId, [], true)
    const languages = data.languagesOf(canvasId)
    if (!languages) throw new Refusal('set the canvas’s languages first', 409)
    return languages
  }

  async function unitsOf(
    frameId: string,
  ): Promise<Map<string, Pick<UnitState, 'sourceHtml' | 'sourceHash' | 'missing'>>> {
    const rows = await doop.db
      .select({
        elementId: t.units.elementId,
        sourceHtml: t.units.sourceHtml,
        sourceHash: t.units.sourceHash,
        missing: t.units.missing,
      })
      .from(t.units)
      .where(eq(t.units.frameId, frameId))
    return new Map(rows.map((row) => [row.elementId, row]))
  }

  /** The element ids `picks` name, stamped where they wear none. Answers the picks it could not find. */
  async function idsOf(
    frame: Frame,
    picks: readonly UnitPick[],
    by: string,
  ): Promise<{ ids: string[]; lost: UnitPick[] }> {
    const ids: string[] = []
    const lost: UnitPick[] = []
    const bySelector = picks.filter((pick): pick is Extract<UnitPick, { selector: string }> => 'selector' in pick)
    for (const pick of picks) if ('elementId' in pick) ids.push(pick.elementId)
    if (bySelector.length === 1) {
      /* one element, as the editor picks it: Doop's own stamp, durable before it answers */
      const [pick] = bySelector
      const stamped = await doop.ensureElementId(frame.id, pick!.selector, by, pick!.like)
      if (stamped) ids.push(stamped.id)
      else lost.push(pick!)
    } else if (bySelector.length) {
      /* many at once: one annotation write, every stamp in it, durable before it answers */
      const result = await doop.ensureElementIds(
        frame.id,
        bySelector.map((pick) => pick.selector),
        by,
      )
      if (!result) throw new Refusal('the frame is being written into: try again once it is done', 409)
      result.ids.forEach((id, i) => {
        if (id !== null) ids.push(id)
        else lost.push(bySelector[i]!)
      })
    }
    return { ids, lost }
  }

  return {
    publish,

    async setLanguages(canvasId: string, input: Languages): Promise<Languages> {
      const source = input.source.trim()
      const targets = [...new Set(input.targets.map((language) => language.trim()))].filter(
        (language) => language !== source,
      )
      for (const language of [source, ...targets])
        if (!LANGUAGE_TAG.test(language)) throw new Refusal(`“${language}” is not a language tag (en, pt-BR, es-419)`)
      if (targets.length > MAX_TARGETS) throw new Refusal(`at most ${MAX_TARGETS} target languages`)
      await doop.db
        .insert(t.languages)
        .values({ canvasId, source, targets, updatedAt: Date.now() })
        .onConflictDoUpdate({ target: t.languages.canvasId, set: { source, targets, updatedAt: Date.now() } })
      /* only a flipped frame composes anything, so these are every frame the change can show differently */
      const flipped = await doop.db
        .selectDistinct({ frameId: t.shown.frameId })
        .from(t.shown)
        .where(eq(t.shown.canvasId, canvasId))
      /* a flip to a language the canvas no longer has, or a frame flipped to its source, shows nothing */
      const dropped = await doop.db
        .delete(t.shown)
        .where(
          and(
            eq(t.shown.canvasId, canvasId),
            or(
              notInArray(t.shown.language, [source, ...targets]),
              and(eq(t.shown.elementId, ''), eq(t.shown.language, source)),
            ),
          ),
        )
        .returning({ frameId: t.shown.frameId })
      await publish(
        canvasId,
        dropped.map((row) => row.frameId),
        { languages: true, flipped: flipped.map((row) => row.frameId) },
      )
      return { source, targets }
    },

    /** Make elements of a frame translatable. Answers the ids made units and the picks that were not. */
    async addUnits(
      canvas: Canvas,
      frameId: string,
      picks: readonly UnitPick[],
      by: string,
    ): Promise<{ added: string[]; skipped: Array<{ pick: UnitPick; reason: string }>; frame: FrameState | null }> {
      const frame = frameOn(canvas, frameId)
      const existing = await unitsOf(frameId)
      const fresh = picks.filter((pick) => !('elementId' in pick) || !existing.has(pick.elementId))
      if (existing.size + fresh.length > MAX_UNITS_PER_FRAME)
        throw new Refusal(`a frame holds at most ${MAX_UNITS_PER_FRAME} translatable elements`)
      const { ids, lost } = await idsOf(frame, fresh, by)
      const skipped = lost.map((pick) => ({ pick, reason: 'the element is not in the frame’s saved HTML' }))
      const html = doop.getFrame(frameId)?.html ?? ''
      const sources = unitSources(html, ids)
      const worn = elementIdsIn(html)
      const now = Date.now()
      const rows = [...new Set(ids)].flatMap((elementId) => {
        const source = sources.get(elementId)
        if (source)
          return [
            {
              canvasId: canvas.id,
              frameId,
              elementId,
              sourceHtml: source.html,
              sourceHash: source.hash,
              missing: false,
              createdBy: by,
              createdAt: now,
            },
          ]
        skipped.push({
          pick: { elementId },
          reason: worn.has(elementId)
            ? 'the element cannot hold a translation (no content, or no end tag)'
            : 'no element in the frame wears that id',
        })
        return []
      })
      if (rows.length)
        await doop.db
          .insert(t.units)
          .values(rows)
          .onConflictDoUpdate({
            target: [t.units.frameId, t.units.elementId],
            set: {
              sourceHtml: sql`excluded.source_html`,
              sourceHash: sql`excluded.source_hash`,
              missing: false,
            },
          })
      const states = await publish(canvas.id, [frameId])
      return { added: rows.map((row) => row.elementId), skipped, frame: states[frameId] ?? null }
    },

    /** Every text leaf of the frame that is not a unit yet, made one. */
    async addTextUnits(canvas: Canvas, frameId: string, by: string) {
      const frame = frameOn(canvas, frameId)
      const existing = await unitsOf(frameId)
      const leaves = textLeaves(frame.html, MAX_UNITS_PER_FRAME).filter(
        (leaf) => !leaf.elementId || !existing.has(leaf.elementId),
      )
      const picks: UnitPick[] = leaves.map((leaf) =>
        leaf.elementId ? { elementId: leaf.elementId } : { selector: leaf.selector! },
      )
      return this.addUnits(canvas, frameId, picks.slice(0, MAX_UNITS_PER_FRAME - existing.size), by)
    },

    async removeUnit(canvasId: string, frameId: string, elementId: string): Promise<FrameState | null> {
      const where = (table: Tables['units'] | Tables['strings']) =>
        and(eq(table.canvasId, canvasId), eq(table.frameId, frameId), eq(table.elementId, elementId))
      const removed = await doop.db.delete(t.units).where(where(t.units)).returning({ elementId: t.units.elementId })
      if (!removed.length) throw new Refusal('that element is not translatable', 404)
      await doop.db.delete(t.strings).where(where(t.strings))
      return (await publish(canvasId, [frameId]))[frameId] ?? null
    },

    /** Set translations; those that cannot be set are answered with why, the rest are written. Each frame is read
     *  once, and its translations of one language checked in one composition. */
    async setStrings(
      canvas: Canvas,
      inputs: readonly StringInput[],
      by: string,
    ): Promise<{ set: StringInput[]; refused: StringRefusal[]; frames: Record<string, FrameState | null> }> {
      const languages = await languagesOf(canvas.id)
      const refused: StringRefusal[] = []
      const byFrame = new Map<string, StringInput[]>()
      /* one translation per element and language: the last one given */
      const last = new Map(inputs.map((input) => [`${input.frameId}/${input.elementId}/${input.language}`, input]))
      for (const input of last.values()) {
        const refuse = (reason: string) => refused.push({ ...input, reason })
        if (!languages.targets.includes(input.language))
          refuse(`${input.language} is not one of the canvas’s target languages (${languages.targets.join(', ')})`)
        else if (input.html.length > MAX_STRING_CHARS) refuse(`a translation is at most ${MAX_STRING_CHARS} characters`)
        else if (!canvas.frames.some((frame) => frame.id === input.frameId)) refuse('no such frame on this canvas')
        else byFrame.set(input.frameId, [...(byFrame.get(input.frameId) ?? []), input])
      }
      const set: StringInput[] = []
      const rows: Array<typeof t.strings.$inferInsert> = []
      const now = Date.now()
      for (const [frameId, frameInputs] of byFrame) {
        const html = frameOn(canvas, frameId).html
        const units = await unitsOf(frameId)
        const sources = unitSources(html, units.keys())
        const elements = new Map<string, Element>()
        for (const element of walk(parseDocument(html))) {
          const id = attr(element, ELEMENT_ID)
          if (id !== undefined && !elements.has(id)) elements.set(id, element)
        }
        const candidates: Array<StringInput & { normalised: string; source: string }> = []
        for (const input of frameInputs) {
          const source = sources.get(input.elementId)
          const inline = source ? addedInlineData(input.html, source.html) : []
          if (!units.has(input.elementId))
            refused.push({ ...input, reason: 'that element is not translatable: make it translatable first' })
          else if (!source) refused.push({ ...input, reason: 'the element is not in the frame any more' })
          else if (inline.length)
            refused.push({
              ...input,
              reason: `a translation may not carry inline data (${inline.join(', ')}): upload the file as an asset and link it by URL, as frames do`,
              status: 422,
            })
          else
            candidates.push({
              ...input,
              normalised: normaliseTranslation(input.html, elements.get(input.elementId)),
              source: source.hash,
            })
        }
        for (const language of new Set(candidates.map((candidate) => candidate.language))) {
          const ofLanguage = candidates.filter((candidate) => candidate.language === language)
          const fits = fittingTranslations(html, new Map(ofLanguage.map((c) => [c.elementId, c.normalised])))
          for (const candidate of ofLanguage) {
            const { normalised, source, ...input } = candidate
            if (!fits.has(input.elementId)) {
              refused.push({
                ...input,
                reason:
                  'the translation’s markup does not fit inside the element (a block inside a paragraph, a tag left open)',
              })
              continue
            }
            set.push(input)
            rows.push({
              canvasId: canvas.id,
              frameId,
              elementId: input.elementId,
              language,
              html: normalised,
              htmlHash: contentHash(normalised),
              sourceHash: input.sourceHash ?? source,
              updatedBy: by,
              updatedAt: now,
            })
          }
        }
      }
      if (rows.length)
        await doop.db
          .insert(t.strings)
          .values(rows)
          .onConflictDoUpdate({
            target: [t.strings.frameId, t.strings.elementId, t.strings.language],
            set: {
              html: sql`excluded.html`,
              htmlHash: sql`excluded.html_hash`,
              sourceHash: sql`excluded.source_hash`,
              updatedBy: sql`excluded.updated_by`,
              updatedAt: sql`excluded.updated_at`,
            },
          })
      const frames = rows.length
        ? await publish(
            canvas.id,
            rows.map((row) => row.frameId),
          )
        : {}
      return { set, refused, frames }
    },

    async removeString(canvasId: string, frameId: string, elementId: string, language: string) {
      const removed = await doop.db
        .delete(t.strings)
        .where(
          and(
            eq(t.strings.canvasId, canvasId),
            eq(t.strings.frameId, frameId),
            eq(t.strings.elementId, elementId),
            eq(t.strings.language, language),
          ),
        )
        .returning({ frameId: t.strings.frameId })
      if (!removed.length) throw new Refusal('no such translation', 404)
      return (await publish(canvasId, [frameId]))[frameId] ?? null
    },

    /**
     * Show a language on a page's frames, a frame or a layer; null shows the source. Flipping a page or a frame
     * flips everything on it, so the layers flipped on their own there are flipped back first. A layer may be flipped
     * to the source language, inside a frame showing another.
     */
    async flip(
      canvas: Canvas,
      target: FlipTarget,
      language: string | null,
    ): Promise<Record<string, FrameState | null>> {
      const languages = await languagesOf(canvas.id)
      if (language !== null && language !== languages.source && !languages.targets.includes(language))
        throw new Refusal(`${language} is not one of the canvas’s languages`)
      if ('pageId' in target || target.elementId === undefined) {
        const frameIds = 'pageId' in target ? framesOfPage(canvas, target.pageId) : [frameOn(canvas, target.frameId).id]
        if ('pageId' in target && !(canvas.pages ?? []).some((page) => page.id === target.pageId) && !frameIds.length)
          throw new Refusal('no such page on this canvas', 404)
        if (frameIds.length) {
          await doop.db.delete(t.shown).where(and(eq(t.shown.canvasId, canvas.id), inArray(t.shown.frameId, frameIds)))
          if (language !== null && language !== languages.source)
            await doop.db
              .insert(t.shown)
              .values(frameIds.map((frameId) => ({ canvasId: canvas.id, frameId, elementId: '', language })))
              .onConflictDoUpdate({ target: [t.shown.frameId, t.shown.elementId], set: { language } })
        }
        return publish(canvas.id, frameIds)
      }
      const frame = frameOn(canvas, target.frameId)
      const elementId = target.elementId
      if (!elementIdsIn(frame.html).has(elementId)) throw new Refusal('no element wears that id in the frame', 404)
      const where = and(
        eq(t.shown.canvasId, canvas.id),
        eq(t.shown.frameId, frame.id),
        eq(t.shown.elementId, elementId),
      )
      await doop.db.delete(t.shown).where(where)
      if (language !== null)
        await doop.db
          .insert(t.shown)
          .values({ canvasId: canvas.id, frameId: frame.id, elementId, language })
          .onConflictDoUpdate({ target: [t.shown.frameId, t.shown.elementId], set: { language } })
      return publish(canvas.id, [frame.id])
    },

    async exportFile(
      canvas: Canvas,
      format: ExchangeFormat,
      options: { languages?: string[]; frameIds?: string[] },
    ): Promise<string> {
      const state = await data.canvasState(canvas.id)
      if (!state.languages) throw new Refusal('set the canvas’s languages first', 409)
      const names = Object.fromEntries(canvas.frames.map((frame) => [frame.id, frame.name]))
      const order = canvas.frames.map((frame) => frame.id).filter((frameId) => state.frames[frameId])
      if (format === 'xliff' && options.languages?.length === 0) throw new Refusal('name a language to export')
      return exportedFile(
        format,
        exportedStrings(canvas.id, state, names, {
          languages: options.languages,
          frameIds: options.frameIds?.length ? options.frameIds : order,
        }),
      )
    },

    async importFile(canvas: Canvas, format: ExchangeFormat, content: string, by: string) {
      return this.setStrings(canvas, importedStrings(format, content), by)
    },

    /** A frame was written: each unit's source as the frame now has it, and which ones it lost. `frame` is the
     *  version Doop tells of; without its HTML (not in memory when the notice was queued) the frame is read as it
     *  is now, and a frame gone since is left to the notice of its deletion. */
    async frameWritten(canvasId: string, frame: Frame): Promise<void> {
      const cached = data.cached(frame.id)
      const known: Record<string, Pick<UnitState, 'sourceHtml' | 'sourceHash' | 'missing'>> = cached
        ? cached.state.units
        : Object.fromEntries(await unitsOf(frame.id))
      const ids = Object.keys(known)
      if (!ids.length) return
      let html: string
      try {
        html = frame.html
      } catch {
        const now = await doop.loadFrame(frame.id)
        if (!now) return
        html = now.html
      }
      const sources = unitSources(html, ids)
      let changed = false
      /* only the units whose source moved are written, each only if its row still says what memory did */
      for (const elementId of ids) {
        const was = known[elementId]!
        const source = sources.get(elementId)
        const where = and(eq(t.units.frameId, frame.id), eq(t.units.elementId, elementId))
        if (!source) {
          if (was.missing) continue
          const updated = await doop.db
            .update(t.units)
            .set({ missing: true })
            .where(and(where, eq(t.units.missing, false)))
            .returning({ elementId: t.units.elementId })
          changed ||= updated.length > 0
        } else if (was.missing || was.sourceHtml !== source.html || was.sourceHash !== source.hash) {
          const updated = await doop.db
            .update(t.units)
            .set({ sourceHtml: source.html, sourceHash: source.hash, missing: false })
            .where(
              and(
                where,
                or(ne(t.units.sourceHtml, source.html), ne(t.units.sourceHash, source.hash), eq(t.units.missing, true)),
              ),
            )
            .returning({ elementId: t.units.elementId })
          changed ||= updated.length > 0
        }
      }
      if (changed) await publish(canvasId, [frame.id])
    },

    /** A frame was deleted: its rows are kept a while (`KEEP_DELETED_MS`) for an undo that brings it back, and the
     *  room hears it holds nothing. Rows kept longer than that go. */
    async frameDeleted(canvasId: string, frameId: string): Promise<void> {
      const held = await Promise.all(
        [t.units, t.strings, t.shown].map((table) =>
          doop.db.select({ frameId: table.frameId }).from(table).where(eq(table.frameId, frameId)).limit(1),
        ),
      )
      data.forget(frameId)
      if (held.some((rows) => rows.length)) {
        const deletedAt = Date.now()
        await doop.db
          .insert(t.deleted)
          .values({ frameId, canvasId, deletedAt })
          .onConflictDoUpdate({ target: t.deleted.frameId, set: { canvasId, deletedAt } })
        say(canvasId, { type: 'frames', frames: { [frameId]: null } })
      }
      await prune()
    },

    /**
     * New frames made from others (Doop's `onFramesCopied`). Element ids survive every copy, so a unit, its strings
     * and the flips follow as `(to.frameId, elementId)`:
     *  - `restore`, the editor's undo of a deletion: the deleted frame's rows move to the new frame;
     *  - `page`, `canvas`, `frame` (⌘D, a paste): they are copied, attributed as they were;
     *  - `community`, a gallery copy made by someone who may not open the source: copied too, since the translations
     *    are part of the published design (its renders show them), attributed to the copy's author, as Doop
     *    attributes the copied canvas's tokens and guidelines.
     * A canvas with no languages takes the source canvas's, so what was copied shows; a flip to a language the
     * destination does not have is dropped. Each destination frame is published once.
     */
    async framesCopied({ reason, frames }: FramesCopied): Promise<void> {
      const touched = new Map<string, string[]>()
      const adopted = new Set<string>()
      for (const { from, to } of frames) {
        if (reason === 'restore') await moveRows(from.frameId, to)
        else {
          if (from.canvasId !== to.canvasId && !adopted.has(to.canvasId) && (await adoptLanguages(from, to)))
            adopted.add(to.canvasId)
          const by = reason === 'canvas' || reason === 'community' ? doop.getFrame(to.frameId)?.updatedBy : undefined
          await copyRows(from.frameId, to, by)
        }
        touched.set(to.canvasId, [...(touched.get(to.canvasId) ?? []), to.frameId])
      }
      for (const [canvasId, frameIds] of touched)
        await publish(canvasId, frameIds, { languages: adopted.has(canvasId) })
    },

    async canvasDeleted(canvasId: string): Promise<void> {
      for (const table of [t.units, t.strings, t.shown, t.languages, t.deleted])
        await doop.db.delete(table).where(eq(table.canvasId, canvasId))
      data.forgetCanvas(canvasId)
    },
  }

  /** The rows of frames deleted longer ago than `KEEP_DELETED_MS`, gone. */
  async function prune(): Promise<void> {
    const expired = await doop.db
      .delete(t.deleted)
      .where(lt(t.deleted.deletedAt, Date.now() - KEEP_DELETED_MS))
      .returning({ frameId: t.deleted.frameId })
    const ids = expired.map((row) => row.frameId)
    for (let at = 0; at < ids.length; at += 500)
      for (const table of [t.units, t.strings, t.shown])
        await doop.db.delete(table).where(inArray(table.frameId, ids.slice(at, at + 500)))
  }

  /** A deleted frame's rows, now the restored frame's. */
  async function moveRows(fromFrameId: string, to: { canvasId: string; frameId: string }): Promise<void> {
    for (const table of [t.units, t.strings, t.shown])
      await doop.db
        .update(table)
        .set({ frameId: to.frameId, canvasId: to.canvasId })
        .where(eq(table.frameId, fromFrameId))
    await doop.db.delete(t.deleted).where(eq(t.deleted.frameId, fromFrameId))
    data.forget(fromFrameId)
  }

  /** The source canvas's languages for a canvas that has none. Answers whether it took them. */
  async function adoptLanguages(from: { canvasId: string }, to: { canvasId: string }): Promise<boolean> {
    const [source] = await doop.db.select().from(t.languages).where(eq(t.languages.canvasId, from.canvasId))
    if (!source) return false
    const taken = await doop.db
      .insert(t.languages)
      .values({ ...source, canvasId: to.canvasId, updatedAt: Date.now() })
      .onConflictDoNothing()
      .returning({ canvasId: t.languages.canvasId })
    return taken.length > 0
  }

  /** A frame's rows copied to another frame; `by` names who the copies are attributed to, when not their authors. */
  async function copyRows(
    fromFrameId: string,
    to: { canvasId: string; frameId: string },
    by: string | undefined,
  ): Promise<void> {
    const [units, strings, shown, [languages]] = await Promise.all([
      doop.db.select().from(t.units).where(eq(t.units.frameId, fromFrameId)),
      doop.db.select().from(t.strings).where(eq(t.strings.frameId, fromFrameId)),
      doop.db.select().from(t.shown).where(eq(t.shown.frameId, fromFrameId)),
      doop.db.select().from(t.languages).where(eq(t.languages.canvasId, to.canvasId)),
    ])
    const place = { canvasId: to.canvasId, frameId: to.frameId }
    if (units.length)
      await doop.db
        .insert(t.units)
        .values(units.map((row) => ({ ...row, ...place, ...(by ? { createdBy: by } : {}) })))
        .onConflictDoNothing()
    if (strings.length)
      await doop.db
        .insert(t.strings)
        .values(strings.map((row) => ({ ...row, ...place, ...(by ? { updatedBy: by } : {}) })))
        .onConflictDoNothing()
    /* a flip shows a language the destination has: a frame one of its targets, a layer its source too */
    const shows = shown.filter((row) =>
      languages
        ? languages.targets.includes(row.language) || (row.elementId !== '' && row.language === languages.source)
        : false,
    )
    if (shows.length)
      await doop.db
        .insert(t.shown)
        .values(shows.map((row) => ({ ...row, ...place })))
        .onConflictDoNothing()
  }
}

function isEmpty(state: FrameState): boolean {
  return (
    state.shown === null &&
    !Object.keys(state.layers).length &&
    !Object.keys(state.units).length &&
    !Object.keys(state.strings).length
  )
}

function framesOfPage(canvas: Canvas, pageId: string): string[] {
  const firstPage = canvas.pages?.[0]?.id ?? `${canvas.id}:page1`
  return canvas.frames.filter((frame) => (frame.pageId ?? firstPage) === pageId).map((frame) => frame.id)
}

function elementIdsIn(html: string): Set<string> {
  const ids = new Set<string>()
  for (const element of walk(parseDocument(html))) {
    const id = attr(element, ELEMENT_ID)
    if (id !== undefined) ids.add(id)
  }
  return ids
}
