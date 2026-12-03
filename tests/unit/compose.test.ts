import { describe, expect, it } from 'vitest'
import { apply, editedUnits, fitsElement, fittingTranslations, strip, unitSources } from '../../src/shared/compose.ts'
import { attr, contentHash, innerHtml, parseDocument, walk } from '../../src/shared/markup.ts'
import type { ComposeData } from '../../src/shared/model.ts'

const page = (body: string, head = '') => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`

function data(
  strings: Record<string, Record<string, string>>,
  flips: { frame?: string | null; layers?: Record<string, string> } = {},
): ComposeData {
  return {
    source: 'en',
    frame: flips.frame === undefined ? 'fr' : flips.frame,
    layers: flips.layers ?? {},
    strings: Object.fromEntries(
      Object.entries(strings).map(([id, byLanguage]) => [
        id,
        Object.fromEntries(Object.entries(byLanguage).map(([lang, html]) => [lang, { html, hash: contentHash(html) }])),
      ]),
    ),
  }
}

/** The content of the element wearing `id` in a composed document, as a browser would read it. */
function shown(html: string, id: string): string | undefined {
  for (const element of walk(parseDocument(html))) if (attr(element, 'data-doop-id') === id) return innerHtml(element)
  return undefined
}

const HERO = page(
  '<main><h1 data-doop-id="title0" class="big">Hello <b>world</b></h1><p data-doop-id="note00">Quiet note</p></main>',
)

describe('apply', () => {
  it('swaps in the translation of the language the frame shows and marks the element', () => {
    const composed = apply(HERO, data({ title0: { fr: 'Bonjour <b>le monde</b>' } }))
    expect(composed).toContain('lang="fr"')
    expect(composed).toContain('data-l10n-lang="fr"')
    expect(shown(composed, 'title0')).toBe('Bonjour <b>le monde</b>')
    expect(composed).toContain('class="big"')
    /* the element it has no translation for keeps its source */
    expect(shown(composed, 'note00')).toBe('Quiet note')
  })

  it('leaves every other byte of the document as it was', () => {
    const composed = apply(HERO, data({ title0: { fr: 'Bonjour' } }))
    const before = HERO.slice(0, HERO.indexOf('<h1'))
    const after = HERO.slice(HERO.indexOf('</h1>'))
    expect(composed.startsWith(before + '<h1')).toBe(true)
    expect(composed.endsWith(after)).toBe(true)
  })

  it('round-trips: strip(apply(x)) is x', () => {
    const cases = [
      HERO,
      page('<p data-doop-id="aaaaaa" lang=en-GB>Colour</p>'),
      page("<p data-doop-id='aaaaaa' LANG='en'   class=x>Odd   spacing</p>"),
      page('<p\n  data-doop-id="aaaaaa"\r\n  style="color:red">Line\r\nbreaks\r</p>'),
      page('<div data-doop-id="aaaaaa"><p data-doop-id="bbbbbb">nested</p> and more</div>'),
    ]
    for (const html of cases) {
      const composed = apply(html, data({ aaaaaa: { fr: 'X' }, bbbbbb: { fr: 'Y' }, title0: { fr: 'Z' } }))
      expect(composed).not.toBe(html)
      expect(strip(composed)).toBe(html)
    }
  })

  it('is idempotent', () => {
    const d = data({ title0: { fr: 'Bonjour' }, note00: { fr: 'Note' } })
    const once = apply(HERO, d)
    expect(apply(once, d)).toBe(once)
  })

  it('leaves the source where a language has no translation', () => {
    expect(apply(HERO, data({ title0: { de: 'Hallo' } }))).toBe(HERO)
    expect(apply(HERO, data({}))).toBe(HERO)
    /* the frame shows its source */
    expect(apply(HERO, data({ title0: { fr: 'Bonjour' } }, { frame: null }))).toBe(HERO)
  })

  it('replaces an outer unit whole and translates an inner one only when the outer is not translated', () => {
    const html = page('<section data-doop-id="outer0"><h2 data-doop-id="inner0">Title</h2> <p>Body</p></section>')
    const both = data({ outer0: { fr: '<h2>Titre</h2> <p>Corps</p>' }, inner0: { fr: 'Titre seul' } })
    const composed = apply(html, both)
    expect(composed).toContain('<h2>Titre</h2> <p>Corps</p>')
    expect(composed).not.toContain('Titre seul')
    expect(strip(composed)).toBe(html)

    const innerOnly = apply(html, data({ inner0: { fr: 'Titre seul' } }))
    expect(innerOnly).toContain('Titre seul')
    expect(innerOnly).toContain('<p>Body</p>')
    expect(strip(innerOnly)).toBe(html)
  })

  it('lets a layer flip override the frame’s, for the layer and what is inside it', () => {
    const html = page(
      '<div data-doop-id="card00"><h2 data-doop-id="head00">Hi</h2><p data-doop-id="body00">Text</p></div><p data-doop-id="foot00">Foot</p>',
    )
    const strings = {
      head00: { fr: 'Salut', de: 'Hallo' },
      body00: { fr: 'Texte', de: 'Text DE' },
      foot00: { fr: 'Pied', de: 'Fuß' },
    }
    const composed = apply(html, data(strings, { frame: 'fr', layers: { card00: 'de' } }))
    expect(shown(composed, 'head00')).toBe('Hallo')
    expect(shown(composed, 'body00')).toBe('Text DE')
    expect(shown(composed, 'foot00')).toBe('Pied')
    /* a layer flipped back to the source inside a flipped frame */
    const back = apply(html, data(strings, { frame: 'fr', layers: { head00: 'en' } }))
    expect(shown(back, 'head00')).toBe('Hi')
    expect(shown(back, 'body00')).toBe('Texte')
    /* a layer flipped on its own in a frame that shows its source */
    const one = apply(html, data(strings, { frame: null, layers: { foot00: 'de' } }))
    expect(shown(one, 'foot00')).toBe('Fuß')
    expect(shown(one, 'head00')).toBe('Hi')
    for (const doc of [composed, back, one]) expect(strip(doc)).toBe(html)
  })

  it('round-trips hostile content in the source and the translation', () => {
    const html = page(
      `<p data-doop-id="aaaaaa" title='"quoted" &amp; <odd>'>a &lt; b &amp;&amp; "c" 'd' <script>alert("x</p>")</script> &nbsp;é</p>`,
    )
    const translations = [
      'x &lt; y &amp; "z"',
      '<img src=x onerror="alert(1)">',
      '<script>document.write("</p>")<\/script>',
      '"><b>',
      '&quot;data-l10n-lang="de"',
    ]
    for (const fr of translations) {
      const composed = apply(html, data({ aaaaaa: { fr } }))
      expect(strip(composed)).toBe(html)
      expect(apply(composed, data({ aaaaaa: { fr } }))).toBe(composed)
    }
  })

  it('leaves out a translation that would break out of its element, and keeps the others', () => {
    const html = page('<p data-doop-id="aaaaaa">One</p><p data-doop-id="bbbbbb">Two</p>')
    const composed = apply(html, data({ aaaaaa: { fr: 'Un</p><p>leak' }, bbbbbb: { fr: 'Deux' } }))
    expect(composed).not.toContain('leak')
    expect(shown(composed, 'bbbbbb')).toBe('Deux')
    expect(strip(composed)).toBe(html)
    /* a paragraph inside a paragraph closes it */
    expect(fitsElement(html, 'aaaaaa', '<p>inner</p>')).toBe(false)
    expect(fitsElement(html, 'aaaaaa', 'fine <em>text</em>')).toBe(true)
  })

  it('does not translate what cannot hold a translation', () => {
    const html = page(
      '<textarea data-doop-id="aaaaaa">x</textarea><img data-doop-id="bbbbbb"><li data-doop-id="cccccc">open',
    )
    expect(apply(html, data({ aaaaaa: { fr: 'y' }, bbbbbb: { fr: 'y' }, cccccc: { fr: 'y' } }))).toBe(html)
  })

  it('translates every element wearing an id twice', () => {
    const html = page('<p data-doop-id="aaaaaa">One</p><p data-doop-id="aaaaaa">One</p>')
    const composed = apply(html, data({ aaaaaa: { fr: 'Un' } }))
    expect(composed.match(/>Un</g)).toHaveLength(2)
    expect(strip(composed)).toBe(html)
  })
})

describe('strip', () => {
  it('leaves a document without marks as it is', () => {
    for (const html of [HERO, '<p>fragment', '', 'not html at all <<<', page('<p data-l10n="x">near miss</p>')])
      expect(strip(html)).toBe(html)
  })

  it('is idempotent', () => {
    const composed = apply(HERO, data({ title0: { fr: 'Bonjour' } }))
    expect(strip(strip(composed))).toBe(strip(composed))
  })

  it('restores the source from a document the browser serialized again, keeping other attribute edits', () => {
    const html = page('<p data-doop-id="aaaaaa" lang="en-GB" class="a">Colour</p>')
    const composed = apply(html, data({ aaaaaa: { fr: 'Couleur' } }))
    /* what the runtime sends back: attributes reordered and re-quoted, a style added while flipped */
    const reserialized = page(
      '<p data-doop-id="aaaaaa" lang="fr" class="a" style="color: red" data-l10n-lang="fr" data-l10n-hash="00000000" data-l10n-src="Colour" data-l10n-was-lang="lang=&quot;en-GB&quot;">Couleur</p>',
    )
    expect(composed).toContain('data-l10n-was-lang')
    expect(strip(reserialized)).toBe(
      page('<p data-doop-id="aaaaaa" lang="en-GB" class="a" style="color: red">Colour</p>'),
    )
  })
})

describe('editedUnits', () => {
  it('finds a translation a person changed in place, and nothing else', () => {
    const composed = apply(HERO, data({ title0: { fr: 'Bonjour <b>le monde</b>' }, note00: { fr: 'Note' } }))
    expect(editedUnits(composed)).toEqual([])
    /* re-serialized the way a browser would, unchanged */
    expect(editedUnits(composed.replace('Bonjour <b>', 'Bonjour   <b>'))).toEqual([])
    const edited = composed.replace('>Note<', '>Note modifiée<')
    expect(editedUnits(edited)).toEqual([{ elementId: 'note00', language: 'fr', html: 'Note modifiée' }])
    expect(editedUnits(HERO)).toEqual([])
  })
})

describe('unitSources', () => {
  it('reads each unit’s source content as written, with a hash that ignores formatting and Doop’s annotations', () => {
    const html = page(
      '<p data-doop-id="aaaaaa">Hello <a href=x>there</a></p><p data-doop-id="bbbbbb">  Hello   <a href="x">there</a> </p>',
    )
    const sources = unitSources(html, ['aaaaaa', 'bbbbbb', 'gone00'])
    expect(sources.get('aaaaaa')!.html).toBe('Hello <a href=x>there</a>')
    expect(sources.get('aaaaaa')!.hash).toBe(sources.get('bbbbbb')!.hash)
    expect(sources.has('gone00')).toBe(false)
    const stamped = page('<p data-doop-id="aaaaaa">Hello <a href=x data-doop-id="cccccc">there</a></p>')
    expect(unitSources(stamped, ['aaaaaa']).get('aaaaaa')!.hash).toBe(sources.get('aaaaaa')!.hash)
    const changed = page('<p data-doop-id="aaaaaa">Goodbye <a href=x>there</a></p>')
    expect(unitSources(changed, ['aaaaaa']).get('aaaaaa')!.hash).not.toBe(sources.get('aaaaaa')!.hash)
  })

  it('reads the source of a composed document', () => {
    const composed = apply(HERO, data({ title0: { fr: 'Bonjour' } }))
    expect(unitSources(composed, ['title0']).get('title0')!.html).toBe('Hello <b>world</b>')
  })
})

describe('fittingTranslations', () => {
  it('answers which translations fit, nested ones and broken ones included', () => {
    const html = page(
      '<div data-doop-id="outer0"><p data-doop-id="inner0">In</p></div><p data-doop-id="para00">P</p><p data-doop-id="para01">Q</p>',
    )
    const fits = fittingTranslations(
      html,
      new Map([
        ['outer0', '<p>Dedans</p>'],
        ['inner0', 'Dedans'],
        ['para00', '<p>block in a paragraph</p>'],
        ['para01', 'Fine'],
        ['absent', 'Nowhere'],
      ]),
    )
    expect([...fits].sort()).toEqual(['inner0', 'outer0', 'para01'])
  })
})
