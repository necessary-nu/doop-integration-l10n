import {
  canEditOpenCanvas,
  canvasPages,
  pageFrames,
  recordIntegration,
  showToast,
  useStore,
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
import { roomStore } from './store.ts'

/**
 * The package's writes as the editor makes them: each one, once it has landed, is a step of the canvas's undo
 * history (`recordIntegration`) whose undo and redo write the package's data back. A refused write is a toast.
 */

function openCanvasId(): string | null {
  return useStore.getState().canvas?.id ?? null
}

function frameState(frameId: string): FrameState | undefined {
  return roomStore.getState()?.frames[frameId]
}

/** Run `write`; once it has landed, record `step`. Answers whether it landed. */
async function undoable(
  label: string,
  write: () => Promise<void>,
  step: { undo: () => Promise<unknown>; redo: () => Promise<unknown> },
): Promise<boolean> {
  try {
    await write()
  } catch (error) {
    showToast(tr('failed', { reason: reasonOf(error) }))
    return false
  }
  recordIntegration({ label, ...step })
  return true
}

/** Write one translation, or delete it when `html` is empty. */
export async function translate(frameId: string, elementId: string, language: string, html: string): Promise<boolean> {
  const canvasId = openCanvasId()
  if (!canvasId) return false
  const before = frameState(frameId)?.strings[elementId]?.[language]?.html
  const write = (value: string | undefined) =>
    value === undefined || value === ''
      ? deleteString(canvasId, frameId, elementId, language)
      : putString(canvasId, frameId, elementId, language, value)
  if ((before ?? '') === html) return true
  return undoable(tr('setStringLabel', { language: languageName(language) }), () => write(html), {
    undo: () => write(before),
    redo: () => write(html),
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
  const canvas = useStore.getState().canvas
  return canvas ? pageFrames(canvas, pageId).map((frame) => frame.id) : []
}

/** Show `language` (null: the source; a layer: what its frame shows) on a page, a frame or a layer, as one step. */
export async function flip(target: ShowTarget, language: string | null): Promise<boolean> {
  const canvasId = openCanvasId()
  if (!canvasId) return false
  const label = tr('flipLabel', { language: language ? languageName(language) : tr('source') })
  if ('elementId' in target && target.elementId !== undefined) {
    const { frameId, elementId } = target
    const was = frameState(frameId)?.layers[elementId] ?? null
    return undoable(label, () => show(canvasId, target, language), {
      undo: () => show(canvasId, { frameId, elementId }, was),
      redo: () => show(canvasId, target, language),
    })
  }
  const frameIds = 'pageId' in target ? framesOfPage(target.pageId) : [target.frameId]
  const before = new Map(frameIds.map((frameId) => [frameId, shownOf(frameId)]))
  const [first] = before.values()
  const uniform =
    !!first && [...before.values()].every((was) => was.shown === first.shown && !Object.keys(was.layers).length)
  return undoable(label, () => show(canvasId, target, language), {
    undo: async () => {
      if (uniform && 'pageId' in target) return show(canvasId, target, first.shown)
      for (const [frameId, was] of before) await restore(canvasId, frameId, was)
    },
    redo: () => show(canvasId, target, language),
  })
}

/** The language a page shows: one every frame on it shows (null: the source), or `mixed`. */
export function pageLanguage(pageId: string): string | null | 'mixed' {
  const shown = new Set(framesOfPage(pageId).map((frameId) => frameState(frameId)?.shown ?? null))
  if (shown.size > 1) return 'mixed'
  const [language = null] = shown
  return language
}

/** Show the page in view in the language after the one it shows, the source after the last. */
export function showNextLanguage(): boolean {
  const state = useStore.getState()
  const languages = roomStore.getState()?.languages
  const canvas = state.canvas
  if (!languages?.targets.length || !canvas || !canEditOpenCanvas(state)) return false
  const pageId = state.activePageId ?? canvasPages(canvas)[0]?.id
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
      undo: () => removeUnit(canvasId, frameId, elementId!),
      redo: () => makeUnit(canvasId, frameId, { elementId: elementId! }),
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
      undo: async () => {
        for (const { frameId, elementId } of added) await removeUnit(canvasId, frameId, elementId)
      },
      redo: async () => {
        for (const { frameId, elementId } of added) await makeUnit(canvasId, frameId, { elementId })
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
    undo: async () => {
      await makeUnit(canvasId, frameId, { elementId })
      for (const [language, string] of Object.entries(strings))
        await putString(canvasId, frameId, elementId, language, string.html)
    },
    redo: () => removeUnit(canvasId, frameId, elementId),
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

/** Saves of one translation closer together than this are one undo step, as Doop coalesces a typing run. */
const COALESCE_MS = 1500

interface Burst {
  key: string
  before: string | undefined
  after: string
  at: number
}

/** The newest edit step, while further saves of the same text may still join it. */
let burst: Burst | null = null
/** The content each translation's save in flight carries, by `frame/element/language`. */
const inflight = new Map<string, string>()
/** Saves of one translation, one after another, so the last one typed is the one that stays. */
const queues = new Map<string, Promise<void>>()

/**
 * The frame's runtime sends back what a person typed into a translated element while the frame showed a language:
 * `strip` puts the source back, so each such edit is first saved as that language's translation. A document is
 * stripped more than once for one save, so an edit whose content is already the stored translation, or on its way
 * there, is not sent again.
 */
export function captureEdits(frameId: string, html: string): void {
  const edits = editedUnits(html)
  if (!edits.length) return
  const state = useStore.getState()
  const canvasId = state.canvas?.id
  if (!canvasId || roomStore.canvasId() !== canvasId || !canEditOpenCanvas(state)) return
  for (const edit of edits) {
    const unit = frameState(frameId)
    if (!unit?.units[edit.elementId]) continue
    const key = `${frameId}/${edit.elementId}/${edit.language}`
    const hash = contentHash(edit.html)
    if (inflight.get(key) === hash || unit.strings[edit.elementId]?.[edit.language]?.htmlHash === hash) continue
    inflight.set(key, hash)
    const queued = (queues.get(key) ?? Promise.resolve()).then(() => saveEdit(canvasId, frameId, edit, key, hash))
    queues.set(key, queued)
    void queued.finally(() => queues.get(key) === queued && queues.delete(key))
  }
}

async function saveEdit(canvasId: string, frameId: string, edit: EditedUnit, key: string, hash: string) {
  const { elementId, language, html } = edit
  const before = frameState(frameId)?.strings[elementId]?.[language]?.html
  try {
    /* a save queued behind one that stored the same text */
    if (before !== undefined && contentHash(before) === hash) return
    await putString(canvasId, frameId, elementId, language, html)
  } catch (error) {
    showToast(tr('notSaved', { language: languageName(language), reason: reasonOf(error) }))
    /* the frame shows the stored translation again rather than text that was not kept */
    roomStore.recompose(frameId)
    return
  } finally {
    if (inflight.get(key) === hash) inflight.delete(key)
  }
  const now = Date.now()
  if (burst?.key === key && now - burst.at < COALESCE_MS) {
    burst.after = html
    burst.at = now
    return
  }
  const step: Burst = { key, before, after: html, at: now }
  burst = step
  const write = (value: string | undefined) =>
    value === undefined
      ? deleteString(canvasId, frameId, elementId, language)
      : putString(canvasId, frameId, elementId, language, value)
  recordIntegration({
    label: tr('editLabel', { language: languageName(language) }),
    undo: () => {
      if (burst === step) burst = null
      return write(step.before)
    },
    redo: () => write(step.after),
  })
}
