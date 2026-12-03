import { describe, expect, it } from 'vitest'
import {
  ImportError,
  NEEDS_REVIEW,
  exportedStrings,
  fromJson,
  fromXliff,
  toJson,
  toXliff,
  type ExportedStrings,
} from '../../src/shared/exchange.ts'
import { contentHash } from '../../src/shared/markup.ts'
import type { CanvasState } from '../../src/shared/model.ts'
import { parseXml, XmlError } from '../../src/shared/xml.ts'

const unit = (sourceHtml: string, missing = false) => ({
  sourceHtml,
  sourceHash: contentHash(sourceHtml),
  missing,
  createdBy: 'Ana',
  createdAt: 1,
})
const string = (html: string, sourceHash: string, outdated = false) => ({
  html,
  htmlHash: contentHash(html),
  sourceHash,
  outdated,
  updatedBy: 'Ana',
  updatedAt: 2,
})

const state: CanvasState = {
  languages: { source: 'en', targets: ['fr', 'de'] },
  frames: {
    home: {
      shown: null,
      layers: {},
      units: {
        title0: unit('Hello <b>world</b> & "friends"'),
        gone00: unit('Gone', true),
      },
      strings: {
        title0: {
          fr: string('Bonjour <b>le monde</b> & « amis »', contentHash('Hello <b>world</b> & "friends"')),
          de: string('Hallo', 'stale000', true),
        },
      },
    },
    about: {
      shown: 'fr',
      layers: {},
      units: { body00: unit('About <a href="/x?a=1&amp;b=2">us</a>') },
      strings: {},
    },
  },
}
const names = { home: 'Home', about: 'About' }

describe('export', () => {
  it('lists every unit that is there, frames by name, with the translations asked for', () => {
    const exported = exportedStrings('canvas1', state, names)
    expect(exported.units.map((u) => `${u.frameId}/${u.elementId}`)).toEqual(['about/body00', 'home/title0'])
    expect(exported.languages).toEqual(['fr', 'de'])
    expect(exported.units[1]!.translations).toEqual({
      fr: { html: 'Bonjour <b>le monde</b> & « amis »', outdated: false },
      de: { html: 'Hallo', outdated: true },
    })
    const french = exportedStrings('canvas1', state, names, { languages: ['fr'], frameIds: ['home'] })
    expect(french.units).toHaveLength(1)
    expect(Object.keys(french.units[0]!.translations)).toEqual(['fr'])
  })

  it('refuses a canvas with no languages', () => {
    expect(() => exportedStrings('c', { languages: null, frames: {} }, {})).toThrow(ImportError)
  })
})

describe('JSON', () => {
  it('reads its own export back, translations made against the source it carries', () => {
    const exported = exportedStrings('canvas1', state, names)
    const strings = fromJson(toJson(exported))
    expect(strings).toContainEqual({
      frameId: 'home',
      elementId: 'title0',
      language: 'fr',
      html: 'Bonjour <b>le monde</b> & « amis »',
      sourceHash: contentHash('Hello <b>world</b> & "friends"'),
    })
    /* the German one was outdated when exported: it comes back needing review */
    expect(strings).toContainEqual(expect.objectContaining({ language: 'de', sourceHash: NEEDS_REVIEW }))
    expect(strings).toHaveLength(2)
  })

  it('takes a translation as the HTML alone, and skips what it cannot read', () => {
    const json = JSON.stringify({
      units: [
        { frameId: 'f', elementId: 'e', translations: { fr: 'Salut', de: { html: '' } } },
        { frameId: 3, elementId: 'e', translations: { fr: 'x' } },
        'nonsense',
      ],
    })
    expect(fromJson(json)).toEqual([{ frameId: 'f', elementId: 'e', language: 'fr', html: 'Salut' }])
    expect(() => fromJson('{')).toThrow(ImportError)
    expect(() => fromJson('{"units": 3}')).toThrow(ImportError)
  })
})

describe('XLIFF 1.2', () => {
  const exported: ExportedStrings = exportedStrings('canvas1', state, names)

  it('writes a well-formed file per target language, with states', () => {
    const xliff = toXliff(exported)
    const root = parseXml(xliff)
    expect(root.name).toBe('xliff')
    expect(root.attrs.version).toBe('1.2')
    expect(xliff).toContain('target-language="fr"')
    expect(xliff).toContain('target-language="de"')
    expect(xliff).toContain('<trans-unit id="home/title0" datatype="html">')
    expect(xliff).toContain('<source>Hello &lt;b&gt;world&lt;/b&gt; &amp; &quot;friends&quot;</source>')
    expect(xliff).toContain('<target state="needs-review-translation">Hallo</target>')
    expect(xliff).toContain('<group id="home" resname="Home">')
  })

  it('reads its own file back', () => {
    const strings = fromXliff(toXliff(exported))
    expect(strings).toEqual([
      {
        frameId: 'home',
        elementId: 'title0',
        language: 'fr',
        html: 'Bonjour <b>le monde</b> & « amis »',
        sourceHash: contentHash('Hello <b>world</b> & "friends"'),
      },
      {
        frameId: 'home',
        elementId: 'title0',
        language: 'de',
        html: 'Hallo',
        sourceHash: NEEDS_REVIEW,
      },
    ])
  })

  it('reads what translation tools write: CDATA, inline codes, prefixes, a DOCTYPE it does not expand', () => {
    const xliff = `<?xml version="1.0"?>
<!DOCTYPE xliff [ <!ENTITY boom "&#x26;boom;"> ]>
<x:xliff version="1.2" xmlns:x="urn:oasis:names:tc:xliff:document:1.2">
  <x:file source-language="en" target-language="pt-BR" datatype="html" original="o">
    <x:body>
      <x:trans-unit id="f1/aaaaaa">
        <x:source>Hi <x:ph id="1">&lt;b&gt;</x:ph>there<x:ph id="2">&lt;/b&gt;</x:ph></x:source>
        <x:target state="translated">Oi <x:ph id="1">&lt;b&gt;</x:ph>aí<x:ph id="2">&lt;/b&gt;</x:ph><x:x id="3"/></x:target>
      </x:trans-unit>
      <x:trans-unit id="f1/bbbbbb"><x:source>Plain</x:source><x:target><![CDATA[<i>Simples</i> & claro]]></x:target></x:trans-unit>
      <x:trans-unit id="f1/cccccc"><x:source>No target</x:source></x:trans-unit>
      <x:trans-unit id="noslash"><x:source>x</x:source><x:target>y</x:target></x:trans-unit>
    </x:body>
  </x:file>
</x:xliff>`
    expect(fromXliff(xliff)).toEqual([
      {
        frameId: 'f1',
        elementId: 'aaaaaa',
        language: 'pt-BR',
        html: 'Oi <b>aí</b>',
        sourceHash: contentHash('Hi <b>there</b>'),
      },
      {
        frameId: 'f1',
        elementId: 'bbbbbb',
        language: 'pt-BR',
        html: '<i>Simples</i> & claro',
        sourceHash: contentHash('Plain'),
      },
    ])
  })

  it('refuses what is not XLIFF', () => {
    expect(() => fromXliff('<html></html>')).toThrow(ImportError)
    expect(() => fromXliff('<xliff><file><body>')).toThrow(ImportError)
    expect(() => fromXliff('<xliff><file target-language="fr"><x>&unknown;</x></file></xliff>')).toThrow(ImportError)
    expect(() => parseXml('<a></b>')).toThrow(XmlError)
  })
})
