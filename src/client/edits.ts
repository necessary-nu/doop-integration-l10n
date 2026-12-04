import {
  beginIntegrationEdit,
  canEdit,
  getCurrentPageId,
  getFrames,
  getOpenCanvas,
  showToast,
  type CurrentFrameId,
  type IntegrationEdit,
} from '@doop-design/integration-api'
import { editedUnits, type EditedUnit } from '../shared/compose.ts'
import { contentHash } from '../shared/markup.ts'
import type { FrameState, Languages } from '../shared/model.ts'
import {
  deleteString,
  makeTextUnits,
  makeUnit,
  putString,
  reasonOf,
  removeUnit,
  setLanguages,
  show,
  type ShowTarget,
  type UnitPick,
} from './api.ts'
import { languageName, tr } from './i18n.ts'
import { languageShown } from './status.ts'
import { roomStore } from './store.ts'

/**
 * The package's writes as the editor makes them: each one, begun with `beginIntegrationEdit` and filed once it has
 * landed, is a step of the canvas's undo history whose undo and redo write the package's data back. A step finds its
 * frames by `current(frameId)`: undoing a frame's deletion brings the frame back under a new id, and its rows with it.
 * A refused write is a toast.
 */

function openCanvasId(): string | null {
  return getOpenCanvas()?.id ?? null
}

function frameState(frameId: string): FrameState | undefined {
  return roomStore.getState()?.frames[frameId]
}

/** Run `write`; once it has landed, file `step`. Answers whether it landed. */
async function undoable(
  label: string,
  write: () => Promise<void>,
  step: Pick<IntegrationEdit, 'undo' | 'redo'>,
): Promise<boolean> {
  const record = beginIntegrationEdit()
  try {
    await write()
  } catch (error) {
    showToast(tr('failed', { reason: reasonOf(error) }))
    return false
  }
  record({ label, ...step })
  return true
}

/** Write one translation, or delete it when `html` is empty. */
export async function translate(frameId: string, elementId: string, language: string, html: string): Promise<boolean> {
  const canvasId = openCanvasId()
  if (!canvasId) return false
  const before = frameState(frameId)?.strings[elementId]?.[language]?.html
  const write = (frame: string, value: string | undefined) =>
    value === undefined || value === ''
      ? deleteString(canvasId, frame, elementId, language)
      : putString(canvasId, frame, elementId, language, value)
  if ((before ?? '') === html) return true
  return undoable(tr('setStringLabel', { language: languageName(language) }), () => write(frameId, html), {
    undo: (current) => write(current(frameId), before),
    redo: (current) => write(current(frameId), html),
  })
}

/* ---- flips ---- */

interface Shown {
  shown: string | null
  layers: Record<string, string>
}

function shownOf(frameId: string): Shown {
  const state = frameState(frameId)
  return { shown: state?.shown ?? null, layers: { ...(state?.layers ?? {}) } }
}

/** Put a frame's flips back as they were: the frame's, then each layer's (a frame's flip resets its layers'). */
async function restore(canvasId: string, frameId: string, was: Shown): Promise<void> {
  await show(canvasId, { frameId }, was.shown)
  for (const [elementId, language] of Object.entries(was.layers)) await show(canvasId, { frameId, elementId }, language)
}

/** The frames a page has on the open canvas. */
export function framesOfPage(pageId: string): string[] {
  return getFrames(pageId).map((frame) => frame.id)
}

/** The target as it is now: a frame brought back by undo has another id. */
function targetNow(target: ShowTarget, current: CurrentFrameId): ShowTarget {
  return 'frameId' in target ? { ...target, frameId: current(target.frameId) } : target
}

/** Show `language` (null: the source; a layer: what its frame shows) on a page, a frame or a layer, as one step. */
export async function flip(target: ShowTarget, language: string | null): Promise<boolean> {
  const canvasId = openCanvasId()
  if (!canvasId) return false
  const label = tr('flipLabel', { language: language ? languageName(language) : tr('source') })
  const redo = (current: CurrentFrameId) => show(canvasId, targetNow(target, current), language)
  if ('elementId' in target && target.elementId !== undefined) {
    const { frameId, elementId } = target
    const was = frameState(frameId)?.layers[elementId] ?? null
    return undoable(label, () => show(canvasId, target, language), {
      undo: (current) => show(canvasId, { frameId: current(frameId), elementId }, was),
      redo,
    })
  }
  const frameIds = 'pageId' in target ? framesOfPage(target.pageId) : [target.frameId]
  const before = new Map(frameIds.map((frameId) => [frameId, shownOf(frameId)]))
  const [first] = before.values()
  const uniform =
    !!first && [...before.values()].every((was) => was.shown === first.shown && !Object.keys(was.layers).length)
  return undoable(label, () => show(canvasId, target, language), {
    undo: async (current) => {
      if (uniform && 'pageId' in target) return show(canvasId, target, first.shown)
      for (const [frameId, was] of before) await restore(canvasId, current(frameId), was)
    },
    redo,
  })
}

function pageLanguage(pageId: string): string | null | 'mixed' {
  return languageShown(framesOfPage(pageId).map(frameState))
}

/** Show the page in view in the language after the one it shows, the source after the last. */
export function showNextLanguage(): boolean {
  const languages = roomStore.getState()?.languages
  if (!languages?.targets.length || !canEdit()) return false
  const pageId = getCurrentPageId()
  if (!pageId) return false
  const order = [languages.source, ...languages.targets]
  const current = pageLanguage(pageId)
  const at = current === 'mixed' ? -1 : order.indexOf(current ?? languages.source)
  const next = order[(at + 1) % order.length]!
  void flip({ pageId }, next === languages.source ? null : next)
  return true
}

/* ---- units ---- */

export async function makeTranslatable(frameId: string, pick: UnitPick): Promise<boolean> {
  const canvasId = openCanvasId()
  if (!canvasId) return false
  let elementId: string | undefined
  const landed = await undoable(
    tr('unitLabel'),
    async () => {
      elementId = await makeUnit(canvasId, frameId, pick)
    },
    {
      undo: (current) => removeUnit(canvasId, current(frameId), elementId!),
      redo: (current) => makeUnit(canvasId, current(frameId), { elementId: elementId! }),
    },
  )
  if (landed) showToast(roomStore.getState()?.languages ? tr('madeOne') : tr('setLanguagesFirst'))
  return landed
}

export async function makeAllTranslatable(frameIds: readonly string[]): Promise<void> {
  const canvasId = openCanvasId()
  if (!canvasId) return
  const added: Array<{ frameId: string; elementId: string }> = []
  await undoable(
    tr('makeAllTranslatable'),
    async () => {
      for (const frameId of frameIds)
        for (const elementId of (await makeTextUnits(canvasId, frameId)).added) added.push({ frameId, elementId })
    },
    {
      undo: async (current) => {
        for (const { frameId, elementId } of added) await removeUnit(canvasId, current(frameId), elementId)
      },
      redo: async (current) => {
        for (const { frameId, elementId } of added) await makeUnit(canvasId, current(frameId), { elementId })
      },
    },
  )
  showToast(added.length ? tr('madeTranslatable', { count: added.length }) : tr('madeNone'))
}

export async function stopTranslating(frameId: string, elementId: string): Promise<boolean> {
  const canvasId = openCanvasId()
  if (!canvasId) return false
  const strings = { ...(frameState(frameId)?.strings[elementId] ?? {}) }
  return undoable(tr('stopLabel'), () => removeUnit(canvasId, frameId, elementId), {
    undo: async (current) => {
      const frame = current(frameId)
      await makeUnit(canvasId, frame, { elementId })
      for (const [language, string] of Object.entries(strings))
        await putString(canvasId, frame, elementId, language, string.html)
    },
    redo: (current) => removeUnit(canvasId, current(frameId), elementId),
  })
}

/* ---- languages ---- */

export async function changeLanguages(next: Languages): Promise<boolean> {
  const canvasId = openCanvasId()
  if (!canvasId) return false
  const before = roomStore.getState()?.languages ?? null
  return undoable(
    tr('languagesLabel'),
    async () => {
      await setLanguages(canvasId, next)
    },
    {
      /* a canvas whose languages were never set keeps the new ones: the routes have no way to unset them */
      undo: async () => before && (await setLanguages(canvasId, before)),
      redo: () => setLanguages(canvasId, next),
    },
  )
}

/* ---- a person's edit of a translation, in the frame ---- */

/** The content each translation's save in flight carries, by `frame/element/language`. */
const inflight = new Map<string, string>()
/** Saves of one translation, one after another, so the last one typed is the one that stays. */
const queues = new Map<string, Promise<void>>()

/**
 * The frame's runtime sends back what a person typed into a translated element while the frame showed a language:
 * `strip` puts the source back, so each such edit is first saved as that language's translation. The edit is kept in
 * the room's store before `strip` returns, so the frame goes on showing it while its save is on its way (Doop shows
 * the stored document where it differs from what the package's data composes), and let go of once the save has
 * landed or been refused. A document is stripped more than once for one save, so an edit whose content is already
 * the stored translation, or on its way there, is not sent again.
 */
export function captureEdits(frameId: string, html: string): void {
  const edits = editedUnits(html)
  if (!edits.length) return
  const canvasId = openCanvasId()
  if (!canvasId || roomStore.canvasId() !== canvasId || !canEdit()) return
  for (const edit of edits) {
    const frame = frameState(frameId)
    if (!frame?.units[edit.elementId]) continue
    const key = `${frameId}/${edit.elementId}/${edit.language}`
    const hash = contentHash(edit.html)
    if (inflight.get(key) === hash || frame.strings[edit.elementId]?.[edit.language]?.htmlHash === hash) continue
    inflight.set(key, hash)
    const release = roomStore.keep(frameId, edit.elementId, edit.language, edit.html, hash)
    const queued = (queues.get(key) ?? Promise.resolve()).then(() =>
      saveEdit(canvasId, frameId, edit, key, hash, release),
    )
    queues.set(key, queued)
    void queued.finally(() => queues.get(key) === queued && queues.delete(key))
  }
}

async function saveEdit(
  canvasId: string,
  frameId: string,
  edit: EditedUnit,
  key: string,
  hash: string,
  release: () => void,
) {
  const { elementId, language, html } = edit
  const before = frameState(frameId)?.strings[elementId]?.[language]?.html
  const record = beginIntegrationEdit()
  try {
    /* a save queued behind one that stored the same text */
    if (before !== undefined && contentHash(before) === hash) return
    await putString(canvasId, frameId, elementId, language, html)
  } catch (error) {
    showToast(tr('notSaved', { language: languageName(language), reason: reasonOf(error) }))
    /* letting the edit go composes the frame with the stored translation again, rather than text that was not kept */
    return
  } finally {
    if (inflight.get(key) === hash) inflight.delete(key)
    /* landed, the store holds what was kept */
    release()
  }
  const write = (frame: string, value: string | undefined) =>
    value === undefined
      ? deleteString(canvasId, frame, elementId, language)
      : putString(canvasId, frame, elementId, language, value)
  /* saves of one translation in a typing run are one step, undone back to before the run */
  record({
    label: tr('editLabel', { language: languageName(language) }),
    coalesce: { integration: 'l10n', key },
    undo: (current) => write(current(frameId), before),
    redo: (current) => write(current(frameId), html),
  })
}
