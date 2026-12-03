/**
 * Just enough XML to read an XLIFF file back: elements, attributes, text, CDATA and the predefined and numeric
 * character references. A DOCTYPE is skipped and nothing it declares is expanded, so a file cannot pull in other
 * files or blow up through entities. Names keep their prefix off (`xliff:trans-unit` reads as `trans-unit`).
 */

export interface XmlElement {
  name: string
  attrs: Record<string, string>
  children: XmlNode[]
}

export type XmlNode = XmlElement | string

export class XmlError extends Error {}

const PREDEFINED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, ref: string) => {
    if (ref.startsWith('#x')) return codePoint(parseInt(ref.slice(2), 16), whole)
    if (ref.startsWith('#')) return codePoint(parseInt(ref.slice(1), 10), whole)
    const known = PREDEFINED[ref]
    if (known === undefined) throw new XmlError(`unknown entity &${ref};`)
    return known
  })
}

function codePoint(code: number, whole: string): string {
  if (!Number.isFinite(code) || code > 0x10ffff) throw new XmlError(`bad character reference ${whole}`)
  return String.fromCodePoint(code)
}

function localName(name: string): string {
  const colon = name.indexOf(':')
  return colon === -1 ? name : name.slice(colon + 1)
}

const NAME = /[A-Za-z_:][\w.:-]*/y
const ATTRIBUTE = /\s+([A-Za-z_:][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y
const TAG_END = /\s*(\/?)>/y

/** `pattern` (sticky) matched at `at`, or null. */
function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at
  return pattern.exec(text)
}

/** The document's root element. Throws `XmlError` for what is not well formed. */
export function parseXml(xml: string): XmlElement {
  const root: XmlElement = { name: '#document', attrs: {}, children: [] }
  const open: XmlElement[] = [root]
  let at = 0
  const fail = (what: string): never => {
    throw new XmlError(`${what} at offset ${at}`)
  }
  while (at < xml.length) {
    const lt = xml.indexOf('<', at)
    if (lt === -1) {
      const tail = xml.slice(at)
      if (tail.trim()) open.at(-1)!.children.push(decode(tail))
      break
    }
    if (lt > at) open.at(-1)!.children.push(decode(xml.slice(at, lt)))
    at = lt
    if (xml.startsWith('<!--', at)) {
      const end = xml.indexOf('-->', at + 4)
      if (end === -1) fail('unclosed comment')
      at = end + 3
    } else if (xml.startsWith('<![CDATA[', at)) {
      const end = xml.indexOf(']]>', at + 9)
      if (end === -1) fail('unclosed CDATA')
      open.at(-1)!.children.push(xml.slice(at + 9, end))
      at = end + 3
    } else if (xml.startsWith('<?', at)) {
      const end = xml.indexOf('?>', at + 2)
      if (end === -1) fail('unclosed processing instruction')
      at = end + 2
    } else if (xml.startsWith('<!', at)) {
      /* a DOCTYPE, with any internal subset: skipped, never expanded */
      let depth = 0
      let i = at + 2
      for (; i < xml.length; i++) {
        if (xml[i] === '[') depth++
        else if (xml[i] === ']') depth--
        else if (xml[i] === '>' && depth <= 0) break
      }
      if (i >= xml.length) fail('unclosed declaration')
      at = i + 1
    } else if (xml.startsWith('</', at)) {
      const name = matchAt(NAME, xml, at + 2)?.[0] ?? fail('bad end tag')
      const end = xml.indexOf('>', at)
      if (end === -1) fail('unclosed end tag')
      const element = open.pop()
      if (!element || element === root || element.name !== localName(name)) fail(`unexpected </${name}>`)
      at = end + 1
    } else {
      const name = matchAt(NAME, xml, at + 1)?.[0] ?? fail('bad start tag')
      at += 1 + name.length
      const element: XmlElement = { name: localName(name), attrs: {}, children: [] }
      for (let attribute = matchAt(ATTRIBUTE, xml, at); attribute; attribute = matchAt(ATTRIBUTE, xml, at)) {
        element.attrs[localName(attribute[1]!)] = decode(attribute[2] ?? attribute[3] ?? '')
        at += attribute[0].length
      }
      const close = matchAt(TAG_END, xml, at) ?? fail(`bad start tag <${name}>`)
      at += close[0].length
      open.at(-1)!.children.push(element)
      if (!close[1]) open.push(element)
    }
  }
  if (open.length !== 1) throw new XmlError(`unclosed <${open.at(-1)!.name}>`)
  const top = root.children.find((child): child is XmlElement => typeof child !== 'string')
  if (!top) throw new XmlError('no root element')
  return top
}

/** Every element named `name` below `element`, in document order. */
export function descendants(element: XmlElement, name: string): XmlElement[] {
  const found: XmlElement[] = []
  const stack = [...element.children].reverse()
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (typeof next === 'string') continue
    if (next.name === name) found.push(next)
    stack.push(...[...next.children].reverse())
  }
  return found
}

export function child(element: XmlElement, name: string): XmlElement | undefined {
  return element.children.find((node): node is XmlElement => typeof node !== 'string' && node.name === name)
}

/** XML 1.0 has no place for most control characters, even escaped: they are left out. */
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g

export function escapeXml(text: string): string {
  return text
    .replace(NOT_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
