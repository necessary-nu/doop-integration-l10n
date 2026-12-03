import { describe, expect, it } from 'vitest'
import { parse } from 'parse5'
import { textLeaves } from '../../src/shared/leaves.ts'
import { attr, elementChildren, type Element, type ParentNode } from '../../src/shared/markup.ts'

/** The element a positional selector names, resolved the way Doop's server does (server/elementIds.ts): steps of
 *  `tag:nth-of-type(n)` from the root element, counting siblings by lower-cased tag. */
function resolve(html: string, selector: string): Element | undefined {
  let node: ParentNode | undefined = elementChildren(parse(html)).find((element) => element.tagName === 'html')
  for (const step of selector.split(' > ')) {
    const [, tag, nth] = /^([a-zA-Z][\w-]*):nth-of-type\((\d+)\)$/.exec(step)!
    node = node && elementChildren(node).filter((element) => element.tagName.toLowerCase() === tag)[Number(nth) - 1]
  }
  return node && 'tagName' in node ? node : undefined
}

describe('textLeaves', () => {
  const html = `<!doctype html><html><head><title>t</title></head><body>
    <header><nav><a href="/">Home</a><a href="/about">About <em>us</em></a></nav></header>
    <main>
      <h1 data-doop-id="title0">Hello <b>world</b></h1>
      <section><p>First</p><p>Second <a href="#">link</a></p><div><span>Loose</span><p>Block</p></div></section>
      <button><svg viewBox="0 0 1 1"><path d="M0"/></svg> Save</button>
      <div data-doop-instance="card"><p>Instance text</p></div>
      <p>   </p>
      <ul><li>One</li><li>Two</li></ul>
      <script>var text = "not a leaf"</script>
    </main>
  </body></html>`

  it('finds the outermost elements holding only text and inline formatting, by id or by path', () => {
    const leaves = textLeaves(html)
    expect(leaves).toContainEqual({ elementId: 'title0' })
    const texts = leaves.flatMap((leaf) => {
      if (leaf.elementId) return []
      const element = resolve(html, leaf.selector!)
      return element
        ? [element.childNodes.map((node) => ('value' in node ? node.value : '…')).join('')]
        : ['UNRESOLVED']
    })
    expect(texts).toEqual(['Home', 'About …', 'First', 'Second …', 'Loose', 'Block', 'One', 'Two'])
  })

  it('names each leaf by a path Doop resolves to it', () => {
    for (const leaf of textLeaves(html)) {
      if (!leaf.selector) continue
      expect(leaf.selector.startsWith('body:nth-of-type(1) > ')).toBe(true)
      expect(resolve(html, leaf.selector)).toBeDefined()
    }
    const first = textLeaves(html).find((leaf) => leaf.selector?.endsWith('p:nth-of-type(1)'))!
    expect(attr(resolve(html, first.selector!)!, 'data-doop-id')).toBeUndefined()
  })

  it('stops at the limit', () => {
    expect(textLeaves(html, 3)).toHaveLength(3)
  })

  it('finds nothing in a document without a body’s text', () => {
    expect(textLeaves('<!doctype html><html><body><img src=x></body></html>')).toEqual([])
  })
})
