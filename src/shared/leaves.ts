import { strip } from './compose.ts'
import { ELEMENT_ID, attr, elementChildren, holdsContent, parseDocument, type Element } from './markup.ts'

/**
 * The text of a frame as units: what "make every text translatable" stamps. A text leaf is the outermost element
 * that holds text itself and whose content is text and inline formatting alone (`<h1>`, `<p>`, a `<button>` with a
 * label, a `<span>` beside a block), so its translation keeps its emphasis and links. An element holding only inline
 * elements (a `<nav>` of links) is not one: each of them is. Text sitting loose beside blocks
 * (`<div>Hi <p>…</p></div>`) has no element of its own and is not found.
 */

/** Phrasing elements a sentence keeps inside it. Images, icons (SVG) and controls are not: an element holding one is
 *  not a leaf, so a translator never sees an icon's path data as text to translate. */
const INLINE = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'br',
  'cite',
  'code',
  'data',
  'del',
  'dfn',
  'em',
  'font',
  'i',
  'ins',
  'kbd',
  'mark',
  'q',
  's',
  'samp',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'time',
  'u',
  'var',
  'wbr',
])

/** Never looked into: not content, or (a component instance) markup a component renders, whose text is its props. */
const OPAQUE = new Set(['script', 'style', 'template', 'noscript', 'svg', 'math', 'iframe', 'textarea', 'select'])

const INSTANCE = 'data-doop-instance'

/** A tag Doop's positional selectors can name (`server/elementIds.ts`, its `STEP`). */
const NAMEABLE = /^[a-zA-Z][\w-]*$/

/** A text leaf: its element id when it wears one, else the positional selector Doop stamps one by
 *  (`body:nth-of-type(1) > main:nth-of-type(1) > p:nth-of-type(2)`, the runtime's `cssPath` from the root). */
export type TextLeaf = { elementId: string; selector?: undefined } | { elementId?: undefined; selector: string }

const ELEMENT_ID_SHAPE = /^[a-z0-9]{6}$/

function holdsText(element: Element): boolean {
  return element.childNodes.some((node) => node.nodeName === '#text' && 'value' in node && node.value.trim() !== '')
}

function inlineOnly(element: Element): boolean {
  const stack = elementChildren(element)
  for (let next = stack.pop(); next; next = stack.pop()) {
    if (!INLINE.has(next.tagName)) return false
    stack.push(...elementChildren(next))
  }
  return true
}

/** Every text leaf in the body of a frame's source, in document order, at most `limit`. */
export function textLeaves(html: string, limit = Infinity): TextLeaf[] {
  const document = parseDocument(strip(html))
  const root = elementChildren(document).find((element) => element.tagName === 'html')
  const body = root && elementChildren(root).find((element) => element.tagName === 'body')
  if (!body) return []
  const leaves: TextLeaf[] = []
  /* each element with its path from the root, or null once an ancestor's tag cannot be named */
  const stack: Array<{ element: Element; path: string | null }> = [{ element: body, path: 'body:nth-of-type(1)' }]
  for (let next = stack.pop(); next && leaves.length < limit; next = stack.pop()) {
    const { element, path } = next
    if (OPAQUE.has(element.tagName) || attr(element, INSTANCE) !== undefined) continue
    if (element !== body && holdsContent(element) && holdsText(element) && inlineOnly(element)) {
      const id = attr(element, ELEMENT_ID)
      if (id !== undefined && ELEMENT_ID_SHAPE.test(id)) leaves.push({ elementId: id })
      else if (path) leaves.push({ selector: path })
      continue
    }
    const children = elementChildren(element)
    const seen = new Map<string, number>()
    const paths = children.map((child) => {
      const tag = child.tagName.toLowerCase()
      const nth = (seen.get(tag) ?? 0) + 1
      seen.set(tag, nth)
      return path && NAMEABLE.test(tag) ? `${path} > ${tag}:nth-of-type(${nth})` : null
    })
    for (let i = children.length - 1; i >= 0; i--) stack.push({ element: children[i]!, path: paths[i]! })
  }
  return leaves
}
