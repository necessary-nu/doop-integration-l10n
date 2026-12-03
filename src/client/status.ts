import type { FrameState, Languages } from '../shared/model.ts'

/** Where a unit's translation into one language stands. */
export type StringStatus = 'done' | 'missing' | 'outdated'

export function statusOf(frame: FrameState, elementId: string, language: string): StringStatus {
  const string = frame.strings[elementId]?.[language]
  if (!string) return 'missing'
  return string.outdated ? 'outdated' : 'done'
}

/** The language these frames show: the one every one of them shows (null: the source), or `mixed`. */
export function languageShown(frames: ReadonlyArray<FrameState | undefined>): string | null | 'mixed' {
  const shown = new Set(frames.map((frame) => frame?.shown ?? null))
  if (shown.size > 1) return 'mixed'
  const [language = null] = shown
  return language
}

/** A unit the frame shows in another language than the source, and how its translation there stands. */
export interface Showing {
  elementId: string
  language: string
  status: StringStatus
}

/** The units on screen in a language other than the source: the language of a layer flipped on its own, else the
 *  frame's. A unit inside another layer flipped on its own is taken at the frame's language. */
export function showing(frame: FrameState, languages: Languages): Showing[] {
  const found: Showing[] = []
  for (const [elementId, unit] of Object.entries(frame.units)) {
    if (unit.missing) continue
    const language = frame.layers[elementId] ?? frame.shown ?? languages.source
    if (language === languages.source) continue
    found.push({ elementId, language, status: statusOf(frame, elementId, language) })
  }
  return found
}

/** How many of a unit's (or, without one, a frame's) translations into the canvas's targets are missing or out of
 *  date. Units the frame no longer has are left out. */
export function pending(
  frame: FrameState,
  languages: Languages,
  elementId?: string,
): { missing: number; outdated: number } {
  let missing = 0
  let outdated = 0
  const ids = elementId === undefined ? Object.keys(frame.units) : [elementId]
  for (const id of ids) {
    if (!frame.units[id] || frame.units[id].missing) continue
    for (const language of languages.targets) {
      const status = statusOf(frame, id, language)
      if (status === 'missing') missing++
      else if (status === 'outdated') outdated++
    }
  }
  return { missing, outdated }
}

/** A unit's source as text to read: its markup's text alone, whitespace runs as one space. */
export function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
}
