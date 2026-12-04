import { direction, type Direction } from './direction.ts'
import type { ComposeData } from './model.ts'
import {
  ELEMENT_ID,
  MARK_PREFIX,
  attr,
  contentHash,
  contentRange,
  elementChildren,
  escapeAttribute,
  holdsContent,
  innerHtml,
  parseDocument,
  walk,
  type Element,
  type ParentNode,
} from './markup.ts'

/**
 * The compose transform (spec: Frame pipeline): `apply` swaps translations into a frame's document where Doop
 * composes it, and `strip` takes them out of whatever comes back. Both work on the string, by the source offsets
 * parse5 reports, so every byte `apply` did not write is left as it was, and `strip(apply(x)) === x`.
 *
 * A translated element carries, besides its translation as content:
 *  - `data-l10n-lang`: the language shown, which is what marks it;
 *  - `lang`: that language, replacing the element's own `lang` attribute in place when it had one;
 *  - `data-l10n-src`: its source content, exactly as it was;
 *  - `data-l10n-was-lang`: the source text of its own `lang` attribute, when it had one;
 *  - `data-l10n-hash`: the hash of the translation, so the browser can tell a person's edit of it (`editedUnits`);
 *  - `dir`: only when the language shown runs the other way from the source (`direction`), replacing the element's
 *    own `dir` in place when it had one; `data-l10n-was-dir` then holds that attribute's source text, or nothing
 *    when the element had none, and its presence is what tells `strip` the `dir` is the package's.
 *
 * So `strip` needs nothing from outside the document, and a client that cannot compose and sends back what it was
 * sent stores the source. Inside the browser the document goes through the DOM and comes back serialized: the marks
 * survive that, and `strip` puts back the source content and `lang` from them while keeping any other change made to
 * the element's attributes.
 */

const LANG = `${MARK_PREFIX}lang`
const SRC = `${MARK_PREFIX}src`
const WAS_LANG = `${MARK_PREFIX}was-lang`
const HASH = `${MARK_PREFIX}hash`
const WAS_DIR = `${MARK_PREFIX}was-dir`
const OWN_MARKS = [LANG, SRC, WAS_LANG, HASH, WAS_DIR] as const

/** One element to translate: where it is, and what goes in. */
interface Swap {
  element: Element
  language: string
  html: string
  hash: string
  /** the direction to give the element: the language's, when it runs the other way from the source's */
  dir?: Direction
}

/** The elements `data` translates in this (unmarked) document: outermost first, never one inside another that is
 *  translated (its content is replaced whole). An element's language is the nearest layer flip around it, itself
 *  included, else the frame's. */
function swapsIn(root: ParentNode, data: ComposeData): Swap[] {
  const swaps: Swap[] = []
  const stack: Array<{ element: Element; language: string }> = elementChildren(root)
    .reverse()
    .map((element) => ({ element, language: data.frame ?? data.source }))
  for (let next = stack.pop(); next; next = stack.pop()) {
    const id = attr(next.element, ELEMENT_ID)
    const language = (id !== undefined ? data.layers[id] : undefined) ?? next.language
    const translation = id !== undefined && language !== data.source ? data.strings[id]?.[language] : undefined
    if (translation && holdsContent(next.element)) {
      const dir = direction(language)
      swaps.push({
        element: next.element,
        language,
        html: translation.html,
        hash: translation.hash,
        ...(dir !== direction(data.source) ? { dir } : {}),
      })
      continue
    }
    for (const child of elementChildren(next.element).reverse()) stack.push({ element: child, language })
  }
  return swaps
}

/** The source with these swaps made, edited back to front so earlier offsets stay true. */
function withSwaps(source: string, swaps: readonly Swap[]): string {
  let html = source
  for (const swap of [...swaps].sort((a, b) => startOf(b.element) - startOf(a.element))) {
    const location = swap.element.sourceCodeLocation!
    const startTag = location.startTag!
    const content = contentRange(swap.element)!
    const nameEnd = startTag.startOffset + 1 + swap.element.tagName.length
    const textOf = (at: { startOffset: number; endOffset: number }) => source.slice(at.startOffset, at.endOffset)
    /* the element's own `lang` (and `dir`) are replaced where they stand, back to front */
    const replaced: Array<{ start: number; end: number; text: string }> = []
    let marks = ` ${LANG}="${escapeAttribute(swap.language)}" ${HASH}="${swap.hash}" ${SRC}="${escapeAttribute(source.slice(content.start, content.end))}"`
    const ownLang = location.attrs?.lang
    if (ownLang) {
      marks += ` ${WAS_LANG}="${escapeAttribute(textOf(ownLang))}"`
      replaced.push({ ...offsets(ownLang), text: `lang="${escapeAttribute(swap.language)}"` })
    } else {
      marks += ` lang="${escapeAttribute(swap.language)}"`
    }
    if (swap.dir) {
      const ownDir = location.attrs?.dir
      marks += ` ${WAS_DIR}="${ownDir ? escapeAttribute(textOf(ownDir)) : ''}"`
      if (ownDir) replaced.push({ ...offsets(ownDir), text: `dir="${swap.dir}"` })
      else marks += ` dir="${swap.dir}"`
    }
    let rest = source.slice(nameEnd, startTag.endOffset)
    for (const edit of replaced.sort((a, b) => b.start - a.start))
      rest = rest.slice(0, edit.start - nameEnd) + edit.text + rest.slice(edit.end - nameEnd)
    const open = source.slice(startTag.startOffset, nameEnd) + marks + rest
    html = html.slice(0, startTag.startOffset) + open + swap.html + html.slice(content.end)
  }
  return html
}

function offsets(at: { startOffset: number; endOffset: number }): { start: number; end: number } {
  return { start: at.startOffset, end: at.endOffset }
}

function startOf(element: Element): number {
  return element.sourceCodeLocation?.startTag?.startOffset ?? 0
}

/**
 * The document with the translations `data` shows swapped in. Deterministic and idempotent: marks already in it are
 * taken out first. A translation whose markup would not stay inside its element (an unclosed tag that the parser
 * closes the element at, a block where only phrasing fits) would make the document unrecoverable, so the result is
 * checked by stripping it again, and a translation that breaks that is left out.
 */
export function apply(html: string, data: ComposeData): string {
  const source = stripMarks(html)
  const swaps = swapsIn(parseDocument(source), data)
  if (!swaps.length) return source
  const composed = withSwaps(source, swaps)
  if (stripMarks(composed) === source) return composed
  /* one at a time, keeping each that leaves the document recoverable */
  const kept: Swap[] = []
  for (const swap of swaps) if (stripMarks(withSwaps(source, [...kept, swap])) === source) kept.push(swap)
  return withSwaps(source, kept)
}

/** Every marked element, outermost first: what is inside one was swapped in, and is not looked at. */
function marked(root: ParentNode): Element[] {
  const found: Element[] = []
  const stack = elementChildren(root).reverse()
  for (let next = stack.pop(); next; next = stack.pop()) {
    if (attr(next, LANG) !== undefined) {
      found.push(next)
      continue
    }
    for (const child of elementChildren(next).reverse()) stack.push(child)
  }
  return found
}

/** One element's start tag without the marks, its own `lang` (and `dir`, when the package set one) put back, and
 *  its source content in place of what it holds. Anything else about the tag (a style edited while it showed a
 *  translation) stays. */
function unmarked(html: string, element: Element): { start: number; end: number; text: string } {
  const location = element.sourceCodeLocation!
  const startTag = location.startTag!
  const edits: Array<{ start: number; end: number; text: string }> = []
  const wasLang = attr(element, WAS_LANG)
  const wasDir = attr(element, WAS_DIR)
  for (const name of [...OWN_MARKS, 'lang', 'dir']) {
    const at = location.attrs?.[name]
    if (!at) continue
    /* a `dir` the package did not set is the element's own */
    if (name === 'dir' && wasDir === undefined) continue
    const was = name === 'lang' ? wasLang : name === 'dir' ? wasDir : undefined
    if (was) {
      edits.push({ start: at.startOffset, end: at.endOffset, text: was })
      continue
    }
    /* each attribute went in after one space: that space goes with it */
    const start = /\s/.test(html[at.startOffset - 1] ?? '') ? at.startOffset - 1 : at.startOffset
    edits.push({ start, end: at.endOffset, text: '' })
  }
  edits.sort((a, b) => b.start - a.start)
  let open = html.slice(startTag.startOffset, startTag.endOffset)
  for (const edit of edits)
    open = open.slice(0, edit.start - startTag.startOffset) + edit.text + open.slice(edit.end - startTag.startOffset)
  const source = attr(element, SRC)
  const content = contentRange(element)
  if (source === undefined || !content) return { start: startTag.startOffset, end: startTag.endOffset, text: open }
  return { start: startTag.startOffset, end: content.end, text: open + source }
}

/** A marked element whose end tag the text does not hold, running to its end: an agent's stream cut off inside it,
 *  which a later chunk finishes. Doop strips each chunk joined to what came before it, so `strip` leaves such an
 *  element as it is, marks and all, until its end has arrived. One the parser closed early, ending before the text
 *  does, is not one: its end is not coming. */
function unfinished(html: string, element: Element): boolean {
  const location = element.sourceCodeLocation
  return location?.endTag === undefined && location?.endOffset === html.length
}

function stripMarks(html: string): string {
  if (!html.includes(LANG)) return html
  const elements = marked(parseDocument(html)).filter((element) => !unfinished(html, element))
  let source = html
  for (const element of elements.sort((a, b) => startOf(b) - startOf(a))) {
    const edit = unmarked(html, element)
    source = source.slice(0, edit.start) + edit.text + source.slice(edit.end)
  }
  return source
}

/** The document without anything `apply` added: pure, idempotent, and a document without marks comes back as it
 *  is. A person's edit of a translation inside it is dropped; the browser finds those first (`editedUnits`). A
 *  document cut off inside a translated element keeps that element as it is (`unfinished`). */
export function strip(html: string, _frameId?: string): string {
  return stripMarks(html)
}

/** A translated element whose content is no longer the translation `apply` put in: a person edited it in place. */
export interface EditedUnit {
  elementId: string
  language: string
  html: string
}

/** The translations a person changed in this composed document (the browser's runtime sends back what it holds):
 *  each element still marked whose content's hash is not the one it was marked with. Record each as that language's
 *  string before `strip` takes it out. */
export function editedUnits(html: string): EditedUnit[] {
  if (!html.includes(LANG)) return []
  const edited: EditedUnit[] = []
  for (const element of marked(parseDocument(html))) {
    const elementId = attr(element, ELEMENT_ID)
    const language = attr(element, LANG)
    if (!elementId || !language) continue
    const content = innerHtml(element)
    if (contentHash(content) !== attr(element, HASH)) edited.push({ elementId, language, html: content })
  }
  return edited
}

/** A unit's content in a frame's source. */
export interface UnitSource {
  html: string
  hash: string
}

/** The content of each element these ids name in a frame's source (the first where an id is worn twice): exactly as
 *  written, and its hash. An id the document does not have, or whose element cannot hold a translation, is left
 *  out. Marks in the document are taken out first. */
export function unitSources(html: string, elementIds: Iterable<string>): Map<string, UnitSource> {
  const wanted = new Set(elementIds)
  const found = new Map<string, UnitSource>()
  if (!wanted.size) return found
  const source = stripMarks(html)
  for (const element of walk(parseDocument(source))) {
    const id = attr(element, ELEMENT_ID)
    if (id === undefined || !wanted.has(id) || found.has(id) || !holdsContent(element)) continue
    const range = contentRange(element)!
    const content = source.slice(range.start, range.end)
    found.set(id, { html: content, hash: contentHash(content) })
  }
  return found
}

/** Whether `translation` can be shown in the element `elementId` names in this source: its markup stays inside the
 *  element, so the frame can be composed and stripped again. */
export function fitsElement(html: string, elementId: string, translation: string): boolean {
  /* not language tags (LANGUAGE_TAG), so no real language can be either */
  const data: ComposeData = {
    source: 'source',
    frame: 'target',
    layers: {},
    strings: { [elementId]: { target: { html: translation, hash: contentHash(translation) } } },
  }
  return apply(html, data).includes(` ${LANG}=`)
}

/** Which of these translations of one language can be shown in their elements in this source (`fitsElement` for
 *  each): one composition of them all, and each left out of it (one inside another translated one, or one that does
 *  not fit) checked on its own. */
export function fittingTranslations(html: string, translations: ReadonlyMap<string, string>): Set<string> {
  const strings: ComposeData['strings'] = {}
  for (const [elementId, translation] of translations)
    strings[elementId] = { target: { html: translation, hash: contentHash(translation) } }
  const composed = apply(html, { source: 'source', frame: 'target', layers: {}, strings })
  const fits = new Set<string>()
  if (composed.includes(` ${LANG}=`))
    for (const element of marked(parseDocument(composed))) {
      const id = attr(element, ELEMENT_ID)
      if (id !== undefined) fits.add(id)
    }
  for (const [elementId, translation] of translations)
    if (!fits.has(elementId) && fitsElement(html, elementId, translation)) fits.add(elementId)
  return fits
}
