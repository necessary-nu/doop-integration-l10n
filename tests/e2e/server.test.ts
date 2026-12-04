import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CanvasState, FrameState } from '../../src/shared/model.ts'
import { DOOP_DIR, Person, Room, eventually, startDoop, type Doop } from './doop.ts'

/**
 * The package on a real Doop server, end to end: loaded and migrated at boot, its routes behind Doop's session gate,
 * its composition in what clients that cannot compose are sent (and out of what they send back), its room messages,
 * its MCP tools for an agent, and its rows following frames and canvases as they are deleted.
 */

interface Frame {
  id: string
  canvasId: string
  pageId?: string
  name: string
  html: string
  updatedAt: number
  approval?: { status: string } | null
}

const DESIGN = `<!doctype html><html><head><style>body { font-family: sans-serif }</style></head><body>
<main>
  <h1 class="title">Hello <b>world</b></h1>
  <p class="lede">Design once, ship everywhere.</p>
  <nav><a href="/pricing">Pricing</a><a href="/about">About</a></nav>
  <section><div><span>Loose label</span><p>Body copy</p></div></section>
</main>
</body></html>`

const PRICING = `<!doctype html><html><head></head><body>
<h2>Plans</h2><p>Pay <em>monthly</em> or yearly.</p><button>Start trial</button>
</body></html>`

let doop: Doop
let owner: Person
let visitor: Person
let canvasId: string
let home: Frame
let agentKey: string
let agent: McpClient
let unitOf: (source: string) => string

const l10n = (route = '') => `/api/canvases/${canvasId}/l10n${route}`
const state = () => owner.json<CanvasState>('GET', l10n())
const frameState = async (frameId: string): Promise<FrameState> => {
  const frame = (await state()).frames[frameId]
  if (!frame) throw new Error(`no l10n state for frame ${frameId}`)
  return frame
}

/** The frame as a client gets it: composed (one that cannot compose, a native app) or its source (the editor). */
async function frameAs(frameId: string, composes: boolean, canvas = canvasId): Promise<Frame> {
  const res = await owner.get(`/api/canvases/${canvas}`, composes)
  expect(res.status).toBe(200)
  const frame = ((await res.json()) as { frames: Frame[] }).frames.find((f) => f.id === frameId)
  if (!frame) throw new Error(`no frame ${frameId}`)
  return frame
}

const versionsOf = async (frameId: string) =>
  (await owner.json<unknown[]>('GET', `/api/frames/${frameId}/versions`)).length

async function agentApi(pathname: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers({ Authorization: `Bearer ${agentKey}`, 'Doop-Agent': 'Translator' })
  new Headers(init.headers).forEach((value, name) => headers.set(name, value))
  return fetch(`${doop.base}/api/v1${pathname}`, { ...init, headers })
}

async function tool<T = Record<string, unknown>>(name: string, args: Record<string, unknown>): Promise<T> {
  const result = (await agent.callTool({ name, arguments: { agent_name: 'Translator', ...args } })) as {
    content: Array<{ type: string; text?: string }>
    isError?: boolean
  }
  const text = result.content.map((part) => part.text ?? '').join('')
  if (result.isError) throw new Error(`${name}: ${text}`)
  return JSON.parse(text) as T
}

beforeAll(async () => {
  doop = await startDoop()
  try {
    owner = await new Person(doop).signUp('l10n-owner@test.dev', 'Owner')
    visitor = await new Person(doop).signUp('l10n-visitor@test.dev', 'Visitor')
    canvasId = (await owner.json<{ id: string }>('POST', '/api/canvases', { name: 'Localised site' })).id
    expect((await owner.send('PATCH', `/api/canvases/${canvasId}`, { linkAccess: 'view' })).status).toBe(200)
    home = await owner.json<Frame>('POST', `/api/canvases/${canvasId}/frames`, { name: 'Home', html: DESIGN })
    agentKey = (await owner.json<{ secret: string }>('POST', '/api/agent-keys', { name: 'l10n e2e' })).secret
    agent = new McpClient({ name: 'l10n-e2e', version: '1.0.0' })
    await agent.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', doop.base), {
        requestInit: { headers: { Authorization: `Bearer ${agentKey}` } },
      }),
    )
  } catch (error) {
    throw new Error(`${String(error)}\n--- Doop's log ---\n${doop.log()}`)
  }
})

afterAll(async () => {
  await agent?.close()
  await doop?.stop()
  if (process.env.L10N_E2E_LOG) writeFileSync(process.env.L10N_E2E_LOG, doop.log())
  doop?.remove()
})

describe('loading', () => {
  it('is listed as loaded, by its manifest', async () => {
    const { packages } = await owner.json<{ packages: Array<Record<string, unknown>> }>('GET', '/api/integrations')
    expect(packages).toContainEqual({
      folder: 'l10n',
      id: 'l10n',
      name: 'Localisation',
      version: '0.1.0',
      loaded: true,
    })
    expect(doop.log()).not.toContain('[integrations] l10n not loaded')
  })

  it('answers a canvas with nothing kept from its tables', async () => {
    expect(await state()).toEqual({ languages: null, frames: {} })
  })

  it('keeps writes to editors', async () => {
    expect((await visitor.send('PUT', l10n('/languages'), { source: 'en', targets: ['fr'] })).status).toBe(403)
    expect((await visitor.get(l10n())).status).toBe(200)
  })
})

describe('translating a frame', () => {
  it('sets the canvas’s languages', async () => {
    const res = await owner.json<{ languages: unknown }>('PUT', l10n('/languages'), {
      source: 'en',
      targets: ['fr', 'de', 'en'],
    })
    expect(res.languages).toEqual({ source: 'en', targets: ['fr', 'de'] })
    expect((await owner.send('PUT', l10n('/languages'), { source: 'english', targets: [] })).status).toBe(400)
  })

  it('makes every text of the frame translatable in one stamp, leaving sign-off alone', async () => {
    const approved = await owner.json<Frame>('PUT', `/api/frames/${home.id}/approval`, {
      status: 'ready_for_dev',
      expectedUpdatedAt: home.updatedAt,
    })
    expect(approved.approval?.status).toBe('ready_for_dev')
    const versions = await versionsOf(home.id)
    const result = await owner.json<{ added: string[]; skipped: unknown[]; frame: FrameState }>(
      'POST',
      l10n('/units/text'),
      { frameId: home.id },
    )
    expect(result.skipped).toEqual([])
    const sources = Object.values(result.frame.units).map((unit) => unit.sourceHtml)
    expect(sources.sort()).toEqual(
      ['Hello <b>world</b>', 'Design once, ship everywhere.', 'Pricing', 'About', 'Loose label', 'Body copy'].sort(),
    )
    const source = await frameAs(home.id, true)
    for (const id of result.added) expect(source.html).toContain(`data-doop-id="${id}"`)
    expect(source.approval?.status).toBe('ready_for_dev')
    expect(await versionsOf(home.id)).toBe(versions)
    unitOf = (text) => Object.entries(result.frame.units).find(([, unit]) => unit.sourceHtml === text)![0]
    /* again: nothing new to stamp */
    const again = await owner.json<{ added: string[] }>('POST', l10n('/units/text'), { frameId: home.id })
    expect(again.added).toEqual([])
  })

  it('makes one element translatable by its place in the frame, as the editor picks it', async () => {
    const before = await frameAs(home.id, true)
    const selector = 'body:nth-of-type(1) > main:nth-of-type(1) > section:nth-of-type(1)'
    const res = await owner.json<{ elementId: string; frame: FrameState }>(
      'POST',
      l10n('/units'),
      { frameId: home.id, selector },
      201,
    )
    expect(res.frame.units[res.elementId]!.sourceHtml).toContain('<span')
    expect((await frameAs(home.id, true)).html).not.toBe(before.html)
    expect(await owner.json('DELETE', l10n(`/units/${home.id}/${res.elementId}`))).toBeTruthy()
    expect((await frameState(home.id)).units[res.elementId]).toBeUndefined()
    const lost = await owner.send('POST', l10n('/units'), {
      frameId: home.id,
      selector: 'body:nth-of-type(1) > table:nth-of-type(4)',
    })
    expect(lost.status).toBe(409)
    const title = unitOf('Hello <b>world</b>')
    const already = await owner.send('POST', l10n('/units'), { frameId: home.id, elementId: title })
    expect(already.status).toBe(200)
    expect(((await already.json()) as { elementId: string }).elementId).toBe(title)
  })

  it('writes translations, refusing one whose markup cannot sit in its element', async () => {
    const put = (elementId: string, language: string, html: string) =>
      owner.send('PUT', l10n('/strings'), { frameId: home.id, elementId, language, html })
    expect((await put(unitOf('Hello <b>world</b>'), 'fr', 'Bonjour <b>le monde</b>')).status).toBe(200)
    expect(
      (await put(unitOf('Design once, ship everywhere.'), 'fr', 'Concevez une fois, livrez partout.')).status,
    ).toBe(200)
    expect((await put(unitOf('Hello <b>world</b>'), 'de', 'Hallo <b>Welt</b>')).status).toBe(200)
    const blocked = await put(unitOf('Design once, ship everywhere.'), 'fr', '<p>un bloc</p>')
    expect(blocked.status).toBe(409)
    expect(((await blocked.json()) as { error: string }).error).toContain('does not fit')
    expect((await put(unitOf('Pricing'), 'es', 'Precios')).status).toBe(409)
    /* a file carried in a translation is refused, as frame writes refuse it */
    const inline = await put(unitOf('Pricing'), 'fr', 'Tarifs <img src="data:image/png;base64,iVBORw0KGgo=">')
    expect(inline.status).toBe(422)
    expect(((await inline.json()) as { error: string }).error).toContain('inline data (image/png)')
    const embedded = await owner.json<{ imported: number; refused: Array<{ reason: string }> }>(
      'POST',
      l10n('/import'),
      {
        format: 'json',
        content: JSON.stringify({
          units: [
            { frameId: home.id, elementId: unitOf('Pricing'), translations: { fr: `Tarifs ${'QUJD'.repeat(1100)}` } },
          ],
        }),
      },
    )
    expect(embedded.imported).toBe(0)
    expect(embedded.refused[0]!.reason).toContain('inline data (base64)')
    /* the same element and language twice in one import: the last one counts */
    const twice = await owner.json<{ imported: number; refused: unknown[] }>('POST', l10n('/import'), {
      format: 'json',
      content: JSON.stringify({
        units: [
          { frameId: home.id, elementId: unitOf('About'), translations: { fr: 'À propos (brouillon)' } },
          { frameId: home.id, elementId: unitOf('About'), translations: { fr: 'À propos' } },
        ],
      }),
    })
    expect(twice).toEqual({ imported: 1, refused: [] })
    const strings = (await frameState(home.id)).strings
    expect(strings[unitOf('About')]!.fr!.html).toBe('À propos')
    expect(strings[unitOf('Hello <b>world</b>')]!.fr).toMatchObject({
      html: 'Bonjour <b>le monde</b>',
      outdated: false,
      updatedBy: 'Owner',
    })
  })
})

describe('flipping a frame', () => {
  let before: Frame
  let versions: number

  beforeAll(async () => {
    before = await frameAs(home.id, true)
    versions = await versionsOf(home.id)
  })

  it('shows the translation to a client that cannot compose and the source to the editor, writing no frame', async () => {
    const res = await owner.json<{ frames: Record<string, FrameState> }>('PUT', l10n('/shown'), {
      frameId: home.id,
      language: 'fr',
    })
    expect(res.frames[home.id]!.shown).toBe('fr')
    const composed = await frameAs(home.id, false)
    expect(composed.html).toContain('Bonjour <b>le monde</b>')
    expect(composed.html).toContain('Concevez une fois, livrez partout.')
    expect(composed.html).toContain('lang="fr"')
    /* a unit without a French translation keeps its source */
    expect(composed.html).toContain('>Pricing</a>')
    const source = await frameAs(home.id, true)
    expect(source.html).toBe(before.html)
    expect(source.updatedAt).toBe(before.updatedAt)
    expect(source.approval).toEqual(before.approval)
    expect(source.approval?.status).toBe('ready_for_dev')
    expect(await versionsOf(home.id)).toBe(versions)
  })

  it('shows it in the agent API’s rendered form, and the source in its own', async () => {
    const rendered = await (await agentApi(`/frames/${home.id}/html?form=rendered`)).text()
    expect(rendered).toContain('Bonjour <b>le monde</b>')
    const own = await (await agentApi(`/frames/${home.id}/html`)).text()
    expect(own).toContain('Hello <b>world</b>')
    expect(own).not.toContain('data-l10n')
  })

  it('stores the source when a client that cannot compose sends back what it was sent, with its own edits', async () => {
    const composed = await frameAs(home.id, false)
    const untouched = await owner.send('PATCH', `/api/frames/${home.id}`, { html: composed.html })
    expect(untouched.status).toBe(200)
    const stored = await frameAs(home.id, true)
    expect(stored.html).toBe(before.html)
    expect(stored.approval?.status).toBe('ready_for_dev')

    const edited = composed.html.replace('>Body copy<', '>Body text<')
    expect(edited).not.toBe(composed.html)
    expect((await owner.send('PATCH', `/api/frames/${home.id}`, { html: edited })).status).toBe(200)
    const after = await frameAs(home.id, true)
    expect(after.html).toBe(before.html.replace('>Body copy<', '>Body text<'))
    expect(after.html).not.toContain('data-l10n')
    /* the translation is still shown */
    expect((await frameAs(home.id, false)).html).toContain('Bonjour <b>le monde</b>')
  })

  it('lets a layer show another language than its frame, or the source', async () => {
    const title = unitOf('Hello <b>world</b>')
    await owner.json('PUT', l10n('/shown'), { frameId: home.id, elementId: title, language: 'de' })
    let composed = (await frameAs(home.id, false)).html
    expect(composed).toContain('Hallo <b>Welt</b>')
    expect(composed).toContain('Concevez une fois')
    await owner.json('PUT', l10n('/shown'), { frameId: home.id, elementId: title, language: 'en' })
    composed = (await frameAs(home.id, false)).html
    expect(composed).toContain('Hello <b>world</b>')
    expect(composed).toContain('Concevez une fois')
    await owner.json('PUT', l10n('/shown'), { frameId: home.id, elementId: title, language: null })
    expect((await frameAs(home.id, false)).html).toContain('Bonjour <b>le monde</b>')
  })

  it('marks a translation outdated when an agent changes its source, and still shows it', async () => {
    const lede = unitOf('Design once, ship everywhere.')
    const source = await agentApi(`/frames/${home.id}/html`)
    const html = (await source.text()).replace('ship everywhere.', 'ship anywhere.')
    const written = await agentApi(`/frames/${home.id}/html`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/html', 'If-Match': source.headers.get('ETag')! },
      body: html,
    })
    expect(written.status).toBe(200)
    const after = await eventually(async () => {
      const frame = await frameState(home.id)
      expect(frame.strings[lede]!.fr!.outdated).toBe(true)
      return frame
    })
    expect(after.units[lede]!.sourceHtml).toBe('Design once, ship anywhere.')
    expect(after.strings[unitOf('Hello <b>world</b>')]!.fr!.outdated).toBe(false)
    expect((await frameAs(home.id, false)).html).toContain('Concevez une fois, livrez partout.')
    /* saving the translation again makes it current */
    await owner.json('PUT', l10n('/strings'), {
      frameId: home.id,
      elementId: lede,
      language: 'fr',
      html: 'Concevez une fois, livrez n’importe où.',
    })
    expect((await frameState(home.id)).strings[lede]!.fr!.outdated).toBe(false)
  })
})

describe('the room', () => {
  it('opens with the canvas’s state and hears every change, composed again for a client that cannot compose', async () => {
    const watching = await Room.join(visitor, canvasId, true)
    const native = await Room.join(visitor, canvasId, false)
    try {
      const init = watching.messages.find((message) => message.type === 'init')!
      const data = (init.integrations as Record<string, CanvasState>).l10n!
      expect(data.languages).toEqual({ source: 'en', targets: ['fr', 'de'] })
      expect(data.frames[home.id]!.shown).toBe('fr')

      const from = { watching: watching.messages.length, native: native.messages.length }
      await owner.json('PUT', l10n('/shown'), { frameId: home.id, language: 'de' })
      const told = await watching.next((message) => message.type === 'integration', from.watching)
      expect(told.id).toBe('l10n')
      expect(told.payload).toMatchObject({ type: 'frames', frames: { [home.id]: { shown: 'de' } } })
      const restyled = await native.next(
        (message) => message.type === 'frame:updated' && (message.frame as Frame).id === home.id,
        from.native,
      )
      expect((restyled.frame as Frame).html).toContain('Hallo <b>Welt</b>')
      /* the editor composes for itself: it is told the data, not sent the frame */
      expect(
        watching.messages
          .slice(from.watching)
          .some((message) => message.type === 'frame:updated' && (message.frame as Frame).id === home.id),
      ).toBe(false)
    } finally {
      watching.close()
      native.close()
    }
  })
})

describe('an agent over MCP', () => {
  it('lists the tools with their titles and annotations', async () => {
    const { tools } = await agent.listTools()
    const ours = tools.filter((tool) =>
      [
        'l10n_get_translations',
        'l10n_set_languages',
        'l10n_make_translatable',
        'l10n_set_translation',
        'l10n_show_language',
      ].includes(tool.name),
    )
    expect(ours).toHaveLength(5)
    for (const tool of ours) {
      expect(tool.title).toBeTruthy()
      expect(tool.annotations).toMatchObject({
        readOnlyHint: expect.any(Boolean),
        destructiveHint: expect.any(Boolean),
        openWorldHint: false,
      })
    }
  })

  it('translates a frame and flips it', async () => {
    const pricing = await owner.json<Frame>('POST', `/api/canvases/${canvasId}/frames`, {
      name: 'Pricing',
      html: PRICING,
    })
    const made = await tool<{ added: string[]; units: Record<string, { source: string }> }>('l10n_make_translatable', {
      canvas_id: canvasId,
      frame_id: pricing.id,
      all_text: true,
    })
    expect(Object.values(made.units).map((unit) => unit.source)).toEqual(
      expect.arrayContaining(['Plans', 'Pay <em>monthly</em> or yearly.', 'Start trial']),
    )
    const read = await tool<{
      frames: Array<{ frame_id: string; units: Array<{ element_id: string; source: string; missing: string[] }> }>
    }>('l10n_get_translations', { canvas_id: canvasId, frame_id: pricing.id, language: 'de' })
    const units = read.frames[0]!.units
    expect(units.every((unit) => unit.missing.includes('de'))).toBe(true)
    const written = await tool<{ written: number; refused: unknown[] }>('l10n_set_translation', {
      canvas_id: canvasId,
      language: 'de',
      translations: units.map((unit) => ({
        frame_id: pricing.id,
        element_id: unit.element_id,
        html: unit.source
          .replace('Plans', 'Tarife')
          .replace('Pay <em>monthly</em> or yearly.', 'Zahlen Sie <em>monatlich</em> oder jährlich.')
          .replace('Start trial', 'Testphase starten'),
      })),
    })
    expect(written).toEqual({ written: units.length, refused: [] })
    await expect(
      tool('l10n_set_translation', {
        canvas_id: canvasId,
        language: 'de',
        translations: [
          {
            frame_id: pricing.id,
            element_id: units[0]!.element_id,
            html: 'Tarife <img src="data:image/gif;base64,R0lGOD">',
          },
        ],
      }),
    ).resolves.toMatchObject({
      written: 0,
      refused: [expect.objectContaining({ reason: expect.stringContaining('inline data') })],
    })
    const shown = await tool<{ shown: Record<string, string | null> }>('l10n_show_language', {
      canvas_id: canvasId,
      frame_id: pricing.id,
      language: 'de',
    })
    expect(shown.shown[pricing.id]).toBe('de')
    const composed = (await frameAs(pricing.id, false)).html
    expect(composed).toContain('Zahlen Sie <em>monatlich</em> oder jährlich.')
    expect(composed).toContain('lang="de"')
    expect((await frameAs(pricing.id, true)).html).toBe(
      (await agentApi(`/frames/${pricing.id}/html`).then((res) => res.text())) || 'unreachable',
    )
    const after = await tool<{ frames: Array<{ units: Array<{ missing: string[] }> }> }>('l10n_get_translations', {
      canvas_id: canvasId,
      frame_id: pricing.id,
    })
    expect(after.frames[0]!.units.every((unit) => !unit.missing.includes('de'))).toBe(true)
    /* a reader’s refusal comes back as the tool’s error */
    await expect(
      tool('l10n_show_language', { canvas_id: 'nope', frame_id: pricing.id, language: 'de' }),
    ).rejects.toThrow(/no canvas nope/)
  })

  it('flips a whole page back to the source', async () => {
    const pageId = (await frameAs(home.id, true)).pageId ?? `${canvasId}:page1`
    await tool('l10n_show_language', { canvas_id: canvasId, page_id: pageId, language: null })
    const frames = (await state()).frames
    expect(Object.values(frames).every((frame) => frame.shown === null)).toBe(true)
    expect((await frameAs(home.id, false)).html).not.toContain('data-l10n-lang')
  })
})

/* Doop renders with a local Chrome (its server/screenshot.ts looks in these places) */
const browser = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find((candidate) => candidate && existsSync(candidate))

describe.skipIf(!browser)('server renders', () => {
  const render = async () => {
    const res = await owner.get(`/i/${home.id}.png?scale=1`)
    expect(res.status).toBe(200)
    return Buffer.from(await res.arrayBuffer())
  }

  it('renders the language shown, a flip retiring the cached image', async () => {
    await owner.json('PUT', l10n('/shown'), { frameId: home.id, language: null })
    const source = await render()
    expect((await render()).equals(source)).toBe(true)
    await owner.json('PUT', l10n('/shown'), { frameId: home.id, language: 'de' })
    const german = await render()
    expect(german.equals(source)).toBe(false)
    expect((await render()).equals(german)).toBe(true)
    await owner.json('PUT', l10n('/shown'), { frameId: home.id, language: null })
    expect((await render()).equals(german)).toBe(false)
  }, 60_000)
})

describe('exchanging files', () => {
  it('exports XLIFF and imports it back', async () => {
    const res = await owner.get(l10n('/export?format=xliff&language=fr'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toContain('.fr.xlf')
    const xliff = await res.text()
    const title = unitOf('Hello <b>world</b>')
    expect(xliff).toContain(`<trans-unit id="${home.id}/${title}" datatype="html">`)
    expect(xliff).toContain('Bonjour &lt;b&gt;le monde&lt;/b&gt;')
    const edited = xliff.replace('Bonjour &lt;b&gt;le monde', 'Salut &lt;b&gt;le monde')
    const imported = await owner.json<{ imported: number; refused: unknown[] }>('POST', l10n('/import'), {
      format: 'xliff',
      content: edited,
    })
    expect(imported.refused).toEqual([])
    expect(imported.imported).toBeGreaterThan(0)
    expect((await frameState(home.id)).strings[title]!.fr!.html).toBe('Salut <b>le monde</b>')
  })

  it('exports JSON', async () => {
    const res = await owner.get(l10n('/export?format=json'))
    const exported = (await res.json()) as { units: Array<{ frameId: string; translations: Record<string, unknown> }> }
    expect(exported.units.some((unit) => unit.frameId === home.id && 'fr' in unit.translations)).toBe(true)
  })
})

/** What a frame keeps, without what is particular to its copy: its units and strings (by element id), and flips. */
function kept(frame: FrameState | undefined) {
  if (!frame) return undefined
  const units = Object.fromEntries(Object.entries(frame.units).map(([id, unit]) => [id, unit.sourceHtml]))
  const strings = Object.fromEntries(
    Object.entries(frame.strings).map(([id, byLanguage]) => [
      id,
      Object.fromEntries(Object.entries(byLanguage).map(([language, string]) => [language, string.html])),
    ]),
  )
  return { shown: frame.shown, layers: frame.layers, units, strings }
}

describe('frames made from others', () => {
  let pageCopy: Frame

  beforeAll(async () => {
    await owner.json('PUT', l10n('/shown'), { frameId: home.id, language: 'fr' })
  })

  it('keeps the translations of a duplicated page’s frames, and their flips', async () => {
    const pageId = (await frameAs(home.id, true)).pageId ?? `${canvasId}:page1`
    const copy = await owner.json<{ frames: Frame[] }>(
      'POST',
      `/api/canvases/${canvasId}/pages/${encodeURIComponent(pageId)}/duplicate`,
    )
    pageCopy = copy.frames.find((frame) => frame.name === 'Home')!
    const source = kept((await state()).frames[home.id])
    expect(source!.shown).toBe('fr')
    await eventually(async () => expect(kept((await state()).frames[pageCopy.id])).toEqual(source))
    expect((await frameAs(pageCopy.id, false)).html).toContain('Salut <b>le monde</b>')
  })

  it('keeps the translations and languages of a duplicated canvas', async () => {
    const copy = await owner.json<{ id: string; frames: Frame[] }>('POST', `/api/canvases/${canvasId}/duplicate`)
    const before = await state()
    await eventually(async () => {
      const after = await owner.json<CanvasState>('GET', `/api/canvases/${copy.id}/l10n`)
      expect(after.languages).toEqual(before.languages)
      const originals = (await owner.json<{ frames: Frame[] }>('GET', `/api/canvases/${canvasId}`)).frames
      for (const frame of copy.frames) {
        const original = originals.find((candidate) => candidate.name === frame.name && before.frames[candidate.id])
        if (original) expect(kept(after.frames[frame.id])).toEqual(kept(before.frames[original.id]))
      }
      expect(Object.keys(after.frames).length).toBeGreaterThan(0)
    })
  })

  it('copies a frame’s translations to its duplicate (⌘D) or a paste', async () => {
    const source = await frameAs(home.id, true)
    const duplicate = await owner.json<Frame>('POST', `/api/canvases/${canvasId}/frames`, {
      name: 'Home copy',
      html: source.html,
      copiedFrom: { frameId: home.id, reason: 'frame' },
    })
    const expected = kept((await state()).frames[home.id])
    await eventually(async () => expect(kept((await state()).frames[duplicate.id])).toEqual(expected))
    /* a frame made with nothing to say where it came from is new: it keeps nothing */
    const fresh = await owner.json<Frame>('POST', `/api/canvases/${canvasId}/frames`, {
      name: 'New',
      html: source.html,
    })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect((await state()).frames[fresh.id]).toBeUndefined()
  })

  it('keeps a deleted frame’s translations for the editor’s undo to bring back', async () => {
    const watching = await Room.join(owner, canvasId, true)
    try {
      const expected = kept((await state()).frames[pageCopy.id])
      const deleted = await frameAs(pageCopy.id, true)
      const from = watching.messages.length
      expect((await owner.send('DELETE', `/api/frames/${pageCopy.id}`)).status).toBe(200)
      await watching.next(
        (message) =>
          message.type === 'integration' &&
          JSON.stringify(message.payload) === JSON.stringify({ type: 'frames', frames: { [pageCopy.id]: null } }),
        from,
      )
      expect((await state()).frames[pageCopy.id]).toBeUndefined()

      /* the editor's undo: the frame again, under a new id, naming the deleted one */
      const { id: _id, canvasId: _canvas, updatedAt: _at, approval: _approval, ...again } = deleted
      const restored = await owner.json<Frame>('POST', `/api/canvases/${canvasId}/frames`, {
        ...again,
        copiedFrom: { frameId: pageCopy.id, reason: 'restore' },
      })
      expect(restored.id).not.toBe(pageCopy.id)
      await eventually(async () => expect(kept((await state()).frames[restored.id])).toEqual(expected))
      expect((await frameAs(restored.id, false)).html).toContain('Salut <b>le monde</b>')
      /* a second claim on the same deletion makes a new frame */
      const twice = await owner.json<Frame>('POST', `/api/canvases/${canvasId}/frames`, {
        ...again,
        copiedFrom: { frameId: pageCopy.id, reason: 'restore' },
      })
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect((await state()).frames[twice.id]).toBeUndefined()
    } finally {
      watching.close()
    }
  })
})

describe('deleting', () => {
  let doomed: string

  it('tells the room a deleted frame holds nothing', async () => {
    const watching = await Room.join(owner, canvasId, true)
    try {
      const pricing = (await owner.json<{ frames: Frame[] }>('GET', `/api/canvases/${canvasId}`)).frames.find(
        (frame) => frame.name === 'Pricing',
      )!.id
      const from = watching.messages.length
      expect((await owner.send('DELETE', `/api/frames/${pricing}`)).status).toBe(200)
      const told = await watching.next(
        (message) =>
          message.type === 'integration' &&
          JSON.stringify(message.payload) === JSON.stringify({ type: 'frames', frames: { [pricing]: null } }),
        from,
      )
      expect(told).toBeTruthy()
      expect((await state()).frames[pricing]).toBeUndefined()
    } finally {
      watching.close()
    }
  })

  it('drops a deleted canvas’s rows', async () => {
    doomed = (await owner.json<{ id: string }>('POST', '/api/canvases', { name: 'Doomed' })).id
    const frame = await owner.json<Frame>('POST', `/api/canvases/${doomed}/frames`, { name: 'F', html: PRICING })
    await owner.json('PUT', `/api/canvases/${doomed}/l10n/languages`, { source: 'en', targets: ['fr'] })
    const { added } = await owner.json<{ added: string[] }>('POST', `/api/canvases/${doomed}/l10n/units/text`, {
      frameId: frame.id,
    })
    await owner.json('PUT', `/api/canvases/${doomed}/l10n/strings`, {
      frameId: frame.id,
      elementId: added[0],
      language: 'fr',
      html: 'Forfaits',
    })
    await owner.json('PUT', `/api/canvases/${doomed}/l10n/shown`, { frameId: frame.id, language: 'fr' })
    expect((await owner.send('DELETE', `/api/canvases/${doomed}`)).status).toBe(200)
  })

  it('ran its migrations, and left no row of the deleted canvas behind', async () => {
    /* the server's own database, read once it has shut down (onCanvasDeleted is waited for at shutdown) */
    await doop.stop()
    /* no hook of the package failed (Doop logs a compose, strip or renderKeys failure once per hook) */
    expect(doop.log()).not.toMatch(/\[integrations\] l10n .*failed/)
    expect(doop.log()).toContain('not stored: 0 frames')
    const pglite = pathToFileURL(path.join(DOOP_DIR, 'node_modules', '@electric-sql', 'pglite', 'dist', 'index.js'))
    const { PGlite } = (await import(pglite.href)) as {
      PGlite: new (dir: string) => {
        query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>
        close(): Promise<void>
      }
    }
    const db = new PGlite(path.join(doop.dir, 'data', 'pg'))
    try {
      const migrations = await db.query<{ hash: string }>('select hash from drizzle.__integration_l10n')
      expect(migrations.rows).toHaveLength(1)
      for (const table of ['l10n__languages', 'l10n__units', 'l10n__strings', 'l10n__shown', 'l10n__deleted']) {
        const gone = await db.query<{ n: number }>(`select count(*)::int as n from ${table} where canvas_id = $1`, [
          doomed,
        ])
        expect(gone.rows[0]!.n, table).toBe(0)
        const kept = await db.query<{ n: number }>(`select count(*)::int as n from ${table} where canvas_id = $1`, [
          canvasId,
        ])
        if (table !== 'l10n__shown') expect(kept.rows[0]!.n, table).toBeGreaterThan(0)
      }
    } finally {
      await db.close()
    }
  })
})
