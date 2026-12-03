import { contentHash } from './markup.ts'
import type { CanvasState } from './model.ts'
import { XmlError, child, descendants, escapeXml, parseXml, type XmlElement, type XmlNode } from './xml.ts'

/**
 * A canvas's strings out to translators and back: JSON (this package's own shape) and XLIFF 1.2 (what translation
 * tools read), on both sides. A unit is `<frame id>/<element id>`. A unit's source and its translations are HTML;
 * XLIFF carries them as escaped text with `datatype="html"`, so inline formatting survives a tool that leaves the
 * text alone.
 */

export type ExchangeFormat = 'json' | 'xliff'

/** One unit as exported: where it is, its source, and its translations. */
export interface ExportedUnit {
  frameId: string
  frameName: string
  elementId: string
  source: string
  sourceHash: string
  translations: Record<string, { html: string; outdated: boolean }>
}

export interface ExportedStrings {
  format: 'doop-l10n'
  version: 1
  canvasId: string
  source: string
  languages: string[]
  units: ExportedUnit[]
}

/** One translation read from a file: `sourceHash` is the hash of the source the file paired it with, when the file
 *  has one, so a translation made against an older source comes in outdated; `NEEDS_REVIEW` when the file says it
 *  still needs review (an XLIFF `needs-review-*` state, `outdated: true` in JSON), so it stays outdated until someone
 *  saves it again. */
export interface ImportedString {
  frameId: string
  elementId: string
  language: string
  html: string
  sourceHash?: string
}

export class ImportError extends Error {}

/** The `sourceHash` of a translation that needs review whatever its source: no content hashes to it. */
export const NEEDS_REVIEW = ''

const REVIEW_STATES = /^(needs-review|needs-adaptation|needs-l10n|needs-translation|new$)/

/** The units of a canvas's state as exported: the frames `frameIds` names in that order (else every frame, by name),
 *  units in each frame by element id; `languages` keeps only those translations, and missing units are left out. */
export function exportedStrings(
  canvasId: string,
  state: CanvasState,
  frameNames: Record<string, string>,
  options: { languages?: readonly string[]; frameIds?: readonly string[] } = {},
): ExportedStrings {
  const languages = state.languages
  if (!languages) throw new ImportError('set the canvas’s languages first')
  const wanted = options.languages?.length ? options.languages : languages.targets
  const frameIds = options.frameIds?.length
    ? options.frameIds.filter((id) => state.frames[id])
    : Object.keys(state.frames).sort(byName(frameNames))
  const units: ExportedUnit[] = []
  for (const frameId of frameIds) {
    const frame = state.frames[frameId]!
    for (const elementId of Object.keys(frame.units).sort()) {
      const unit = frame.units[elementId]!
      if (unit.missing) continue
      const translations: ExportedUnit['translations'] = {}
      for (const language of wanted) {
        const string = frame.strings[elementId]?.[language]
        if (string) translations[language] = { html: string.html, outdated: string.outdated }
      }
      units.push({
        frameId,
        frameName: frameNames[frameId] ?? '',
        elementId,
        source: unit.sourceHtml,
        sourceHash: unit.sourceHash,
        translations,
      })
    }
  }
  return { format: 'doop-l10n', version: 1, canvasId, source: languages.source, languages: [...wanted], units }
}

function byName(names: Record<string, string>) {
  return (a: string, b: string) => (names[a] ?? '').localeCompare(names[b] ?? '') || a.localeCompare(b)
}

/** XLIFF 1.2: one `<file>` per target language, a `<group>` per frame, a `<trans-unit>` per unit. A translation made
 *  against an older source is `needs-review-translation`; a unit with none has no `<target>`. */
export function toXliff(exported: ExportedStrings): string {
  const files = exported.languages.map((language) => {
    const groups = new Map<string, ExportedUnit[]>()
    for (const unit of exported.units) groups.set(unit.frameId, [...(groups.get(unit.frameId) ?? []), unit])
    const body = [...groups].map(([frameId, units]) => {
      const transUnits = units.map((unit) => {
        const translation = unit.translations[language]
        const target = translation
          ? `\n          <target state="${translation.outdated ? 'needs-review-translation' : 'translated'}">${escapeXml(translation.html)}</target>`
          : ''
        return `        <trans-unit id="${escapeXml(`${frameId}/${unit.elementId}`)}" datatype="html">
          <source>${escapeXml(unit.source)}</source>${target}
        </trans-unit>`
      })
      const name = units[0]?.frameName ?? ''
      return `      <group id="${escapeXml(frameId)}" resname="${escapeXml(name)}">
${transUnits.join('\n')}
      </group>`
    })
    return `  <file original="doop:canvas/${escapeXml(exported.canvasId)}" source-language="${escapeXml(exported.source)}" target-language="${escapeXml(language)}" datatype="html">
    <body>
${body.join('\n')}
    </body>
  </file>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">
${files.join('\n')}
</xliff>
`
}

/** The text of XLIFF inline content as the HTML it stands for: `<g>`, `<mrk>` and `<sub>` are read through, the
 *  native code `<ph>`, `<bpt>`, `<ept>` and `<it>` carry is taken as it is, and the empty placeholders (`<x/>`,
 *  `<bx/>`, `<ex/>`) have no code to give back. */
function inlineText(nodes: readonly XmlNode[]): string {
  let text = ''
  for (const node of nodes) {
    if (typeof node === 'string') text += node
    else if (['ph', 'bpt', 'ept', 'it', 'g', 'mrk', 'sub'].includes(node.name)) text += inlineText(node.children)
  }
  return text
}

function unitKey(id: string): { frameId: string; elementId: string } | undefined {
  const slash = id.lastIndexOf('/')
  if (slash <= 0 || slash === id.length - 1) return undefined
  return { frameId: id.slice(0, slash), elementId: id.slice(slash + 1) }
}

export function fromXliff(xml: string): ImportedString[] {
  let root: XmlElement
  try {
    root = parseXml(xml)
  } catch (error) {
    throw new ImportError(error instanceof XmlError ? `not XLIFF: ${error.message}` : 'not XLIFF')
  }
  if (root.name !== 'xliff') throw new ImportError('not XLIFF: the root element is not <xliff>')
  const strings: ImportedString[] = []
  for (const file of descendants(root, 'file')) {
    const language = file.attrs['target-language']
    if (!language) throw new ImportError('an XLIFF <file> without a target-language')
    for (const unit of descendants(file, 'trans-unit')) {
      const key = unitKey(unit.attrs.id ?? '')
      const target = child(unit, 'target')
      if (!key || !target) continue
      const html = inlineText(target.children)
      if (!html.trim()) continue
      const source = child(unit, 'source')
      const sourceHash = REVIEW_STATES.test(target.attrs.state ?? '')
        ? NEEDS_REVIEW
        : source
          ? contentHash(inlineText(source.children))
          : undefined
      strings.push({ ...key, language, html, ...(sourceHash !== undefined ? { sourceHash } : {}) })
    }
  }
  return strings
}

export function toJson(exported: ExportedStrings): string {
  return `${JSON.stringify(exported, null, 2)}\n`
}

/** The translations in a JSON export, edited or not: each unit's `translations` by language, as `{ html }` or the
 *  HTML alone. A unit's `source` (else its `sourceHash`) is what the translations were made against. */
export function fromJson(json: string): ImportedString[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new ImportError('not JSON')
  }
  const units = (parsed as { units?: unknown })?.units
  if (!Array.isArray(units)) throw new ImportError('not a Doop localisation export: no units')
  const strings: ImportedString[] = []
  for (const unit of units as unknown[]) {
    if (!unit || typeof unit !== 'object') continue
    const { frameId, elementId, source, sourceHash, translations } = unit as Record<string, unknown>
    if (typeof frameId !== 'string' || typeof elementId !== 'string') continue
    if (!translations || typeof translations !== 'object') continue
    const against =
      typeof source === 'string' ? contentHash(source) : typeof sourceHash === 'string' ? sourceHash : undefined
    for (const [language, translation] of Object.entries(translations as Record<string, unknown>)) {
      const entry = typeof translation === 'string' ? { html: translation } : (translation as Record<string, unknown>)
      const html = entry?.html
      if (typeof html !== 'string' || !html.trim()) continue
      const sourceHash = entry.outdated === true ? NEEDS_REVIEW : against
      strings.push({ frameId, elementId, language, html, ...(sourceHash !== undefined ? { sourceHash } : {}) })
    }
  }
  return strings
}

export function importedStrings(format: ExchangeFormat, content: string): ImportedString[] {
  return format === 'xliff' ? fromXliff(content) : fromJson(content)
}

export function exportedFile(format: ExchangeFormat, exported: ExportedStrings): string {
  return format === 'xliff' ? toXliff(exported) : toJson(exported)
}
