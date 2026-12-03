import { parse, parseFragment, serialize, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { fnv1a } from './hash.ts'

/**
 * The parse5 plumbing the compose transform, the source hashes and the bulk selectors share. Everything here reads
 * the document the way a browser would and reports places in it by source offset, so the callers can edit the string
 * itself and leave every other byte of a frame as it was.
 */

export type Element = Tree.Element
export type ParentNode = Tree.ParentNode
export type Document = Tree.Document

/** The attribute Doop stamps into an element for anything outside the frame to point at it. */
export const ELEMENT_ID = 'data-doop-id'

/** Every attribute this package writes starts with this; a source never carries one (they are stripped). */
export const MARK_PREFIX = 'data-l10n-'

const DOOP_PREFIX = 'data-doop-'

/** Elements whose content is not HTML (raw text, escapable raw text) or that have none: never a unit. */
const NOT_CONTENT = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'plaintext',
  'template',
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
])

export function parseDocument(html: string): Document {
  return parse(html, { sourceCodeLocationInfo: true })
}

export function isElement(node: Tree.ChildNode | Tree.Node): node is Element {
  return 'tagName' in node
}

export function elementChildren(node: ParentNode): Element[] {
  return node.childNodes.filter(isElement)
}

export function attr(element: Element, name: string): string | undefined {
  return element.attrs.find((a) => a.name === name)?.value
}

/** Whether an element can hold a translation: it has HTML content, and an end tag in the source to say where that
 *  content stops (an implied end, `<li>one<li>two`, gives no place to cut). */
export function holdsContent(element: Element): boolean {
  return !NOT_CONTENT.has(element.tagName) && element.sourceCodeLocation?.endTag !== undefined
}

export function contentRange(element: Element): { start: number; end: number } | undefined {
  const start = element.sourceCodeLocation?.startTag?.endOffset
  const end = element.sourceCodeLocation?.endTag?.startOffset
  return start === undefined || end === undefined ? undefined : { start, end }
}

/** An attribute value as it can sit between double quotes and parse back to exactly `value`: `\r` is escaped too,
 *  since the tokenizer turns a raw one into `\n` before anything reads it. */
export function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r/g, '&#13;')
}

/** The document's elements in document order. Without recursion: a frame's HTML is untrusted and may nest deeper
 *  than the call stack allows. */
export function* walk(root: ParentNode): Generator<Element> {
  const stack: Element[] = elementChildren(root).reverse()
  for (let next = stack.pop(); next; next = stack.pop()) {
    yield next
    for (const child of elementChildren(next).reverse()) stack.push(child)
  }
}

function withoutOwnAttributes(node: Tree.Node): void {
  const stack: Tree.Node[] = [node]
  for (let next = stack.pop(); next; next = stack.pop()) {
    if ('attrs' in next)
      next.attrs = next.attrs.filter((a) => !a.name.startsWith(DOOP_PREFIX) && !a.name.startsWith(MARK_PREFIX))
    if ('childNodes' in next) stack.push(...next.childNodes)
    if ('content' in next) stack.push(next.content)
  }
}

/** HTML content as it is compared: parsed and serialized again, so quoting, entity spellings and the like do not
 *  count, without Doop's `data-doop-*` annotations or this package's marks (stamping an element id into a sentence
 *  does not change what it says), and with every run of whitespace one space. */
export function normalisedContent(html: string): string {
  const fragment = parseFragment(html)
  withoutOwnAttributes(fragment)
  return serialize(fragment).replace(/\s+/g, ' ').trim()
}

/** The hash a unit's source and a translation are compared by: of their normalised content. */
export function contentHash(html: string): string {
  return fnv1a(normalisedContent(html))
}

/** A translation as it is stored: parsed in the context of the element it goes into (when known) and serialized, so
 *  what is stored is what a browser would make of it, without this package's marks. */
export function normaliseTranslation(html: string, context?: Element): string {
  const fragment = context ? parseFragment(context, html, {}) : parseFragment(html)
  const stack: Tree.Node[] = [fragment]
  for (let next = stack.pop(); next; next = stack.pop()) {
    if ('attrs' in next) next.attrs = next.attrs.filter((a) => !a.name.startsWith(MARK_PREFIX))
    if ('childNodes' in next) stack.push(...next.childNodes)
    if ('content' in next) stack.push(next.content)
  }
  return serialize(fragment)
}

/** The serialized content of an element in a parsed document, as the browser's innerHTML would give it. */
export function innerHtml(element: Element): string {
  return serialize(element)
}
