import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type {
  Browser,
  BrowserContext,
  ElementHandle,
  HTTPRequest,
  KeyInput,
  Frame as PageFrame,
  Page,
} from 'puppeteer-core'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { CanvasState } from '../../src/shared/model.ts'
import { Person, eventually, startDoop, type Doop } from '../e2e/doop.ts'
import { findBrowserPath, launchChrome } from './chrome.ts'

/**
 * The package in Doop's real editor: a production Doop server serving its built client, with this package mounted,
 * driven in Chrome. The owner sets the canvas's languages, makes a frame's text translatable, translates it, flips
 * the page and edits the German text in the frame; a second person on the canvas, in a browser of their own, sees
 * every change as it happens.
 */

const HOME = `<!doctype html><html><head></head><body style="margin:0;font-family:sans-serif;background:#fff">
<h1 style="position:absolute;left:40px;top:40px;width:300px;margin:0;font-size:32px;line-height:40px;white-space:nowrap;overflow:hidden">Hello world</h1>
<p style="position:absolute;left:40px;top:120px;width:300px;margin:0;font-size:16px">Design once, ship everywhere.</p>
<small style="position:absolute;left:40px;top:220px;font-size:14px">Version 1</small>
</body></html>`

/** Where screenshots of a failing test go: `L10N_SHOTS`, else a directory in the system's temp. */
const SHOTS = process.env.L10N_SHOTS ?? path.join(tmpdir(), 'l10n-browser-shots')

/** With `L10N_SNAPSHOTS` set to a directory, a screenshot of each step's result goes there, to look the UI over. */
async function snap(page: Page, name: string): Promise<void> {
  const dir = process.env.L10N_SNAPSHOTS
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: path.join(dir, `${name}.png`) })
}

interface StoredFrame {
  id: string
  html: string
  updatedAt: number
  approval?: { status: string } | null
}

let doop: Doop
let browser: Browser
let owner: Person
let reader: Person
let canvasId: string
let frameId: string
/** the owner's editor, and the reader's in a browser context of their own */
let alice: Page
let bob: Page
let downloads: string
const pageErrors: string[] = []

const l10n = (route = '') => `/api/canvases/${canvasId}/l10n${route}`
const state = () => owner.json<CanvasState>('GET', l10n())
/** The frame as stored: its source, as the editor is sent it. */
async function stored(): Promise<StoredFrame> {
  const res = await owner.get(`/api/canvases/${canvasId}`, true)
  return ((await res.json()) as { frames: StoredFrame[] }).frames.find((frame) => frame.id === frameId)!
}
const germanOf = async (source: string) => {
  const frame = (await state()).frames[frameId]!
  const [elementId] = Object.entries(frame.units).find(([, unit]) => unit.sourceHtml === source)!
  return frame.strings[elementId]?.de?.html
}

async function openAs(person: Person, url: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.createBrowserContext()
  await context.setCookie(...[...person.cookies].map(([name, value]) => ({ name, value, domain: 'localhost' })))
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  await page.setViewport({ width: 1500, height: 950 })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error' && message.text().includes('[integrations]')) pageErrors.push(message.text())
  })
  await page.goto(url)
  return { context, page }
}

async function frameDocument(page: Page): Promise<PageFrame> {
  const iframe = await page.waitForSelector('iframe[title="Home"]')
  return (await iframe!.contentFrame())!
}

/** The text of the first element `selector` names in the frame's document, once it is `text`. */
async function frameShows(page: Page, selector: string, text: string): Promise<void> {
  const doc = await frameDocument(page)
  await doc.waitForFunction(
    (selector, text) => document.querySelector(selector)?.textContent === text,
    {},
    selector,
    text,
  )
}

/** Where an element of the frame is on the page's screen. */
async function onScreen(page: Page, selector: string): Promise<{ x: number; y: number }> {
  const iframe = (await page.$('iframe[title="Home"]'))!
  const outer = await iframe.evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect)
  const inner = await (await iframe.contentFrame())!.$eval(
    selector,
    (el) => el.getBoundingClientRect().toJSON() as DOMRect,
  )
  const zoom = outer.width / 480
  return { x: outer.x + (inner.x + 10) * zoom, y: outer.y + (inner.y + inner.height / 2) * zoom }
}

/** Click the item `selector` names in whatever menu is open. */
async function pickMenuItem(page: Page, selector: string): Promise<void> {
  const item = await page.waitForSelector(`[role="menu"] ${selector}`, { visible: true })
  await item!.click()
}

async function stringsField(page: Page, source: string, language = 'de'): Promise<ElementHandle<HTMLTextAreaElement>> {
  const handle = await page.waitForFunction(
    (source, language) => {
      for (const cell of document.querySelectorAll('[data-l10n-cell]'))
        if (cell.querySelector('.l10n-source')?.textContent === source)
          return cell.querySelector(`textarea[data-l10n-field="${language}"]`)
      return null
    },
    {},
    source,
    language,
  )
  return handle as ElementHandle<HTMLTextAreaElement>
}

/** Select all the text of the frame element `selector` names and type `text` over it, then leave the edit. */
async function retype(page: Page, selector: string, text: string): Promise<void> {
  const at = await onScreen(page, selector)
  await page.mouse.click(at.x, at.y)
  await page.mouse.click(at.x, at.y, { count: 2 })
  const doc = await frameDocument(page)
  await doc.waitForSelector('[contenteditable]')
  await doc.evaluate((selector) => {
    const range = document.createRange()
    range.selectNodeContents(document.querySelector(selector)!)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
  }, selector)
  await page.keyboard.type(text)
  await page.keyboard.press('Escape')
}

/** The saves of the frame (`PATCH /api/frames/:id`) a page sends while it is counted. */
function countSaves(page: Page): { saves: () => number; stop: () => void } {
  let saves = 0
  const listener = (request: { method(): string; url(): string }) => {
    if (request.method() === 'PATCH' && new URL(request.url()).pathname === `/api/frames/${frameId}`) saves++
  }
  page.on('request', listener)
  return { saves: () => saves, stop: () => void page.off('request', listener) }
}

const versionsOf = async () => (await owner.json<unknown[]>('GET', `/api/frames/${frameId}/versions`)).length

/** Leave any text edit and selection, and put the keyboard on the canvas: a click on the empty stage. */
async function focusCanvas(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.mouse.click(390, 250)
}

async function chord(page: Page, key: KeyInput): Promise<void> {
  await page.keyboard.down('Meta')
  await page.keyboard.press(key)
  await page.keyboard.up('Meta')
}

async function typeInto(field: ElementHandle<HTMLTextAreaElement>, text: string): Promise<void> {
  await field.click({ count: 3 })
  await field.evaluate((el) => el.select())
  await field.type(text)
  await field.evaluate((el) => el.blur())
}

describe.skipIf(!findBrowserPath())('the localisation package in the editor', () => {
  beforeAll(async () => {
    doop = await startDoop({}, { client: true })
    try {
      browser = await launchChrome()
      owner = await new Person(doop).signUp('l10n-owner@test.dev', 'Owner')
      reader = await new Person(doop).signUp('l10n-reader@test.dev', 'Reader')
      canvasId = (await owner.json<{ id: string }>('POST', '/api/canvases', { name: 'Localised site' })).id
      expect((await owner.send('PATCH', `/api/canvases/${canvasId}`, { linkAccess: 'view' })).status).toBe(200)
      frameId = (
        await owner.json<{ id: string }>('POST', `/api/canvases/${canvasId}/frames`, {
          name: 'Home',
          html: HOME,
          width: 480,
          height: 320,
        })
      ).id
      downloads = mkdtempSync(path.join(tmpdir(), 'l10n-downloads-'))
    } catch (error) {
      throw new Error(`${String(error)}\n--- Doop's log ---\n${doop.log()}`)
    }
  })

  afterAll(async () => {
    await browser?.close()
    await doop?.stop()
    if (process.env.L10N_E2E_LOG) writeFileSync(process.env.L10N_E2E_LOG, doop.log())
    doop?.remove()
  })

  beforeEach((context) => {
    context.onTestFailed(async () => {
      mkdirSync(SHOTS, { recursive: true })
      const name = context.task.name.replace(/[^\w]+/g, '-').slice(0, 60)
      for (const [who, page] of [
        ['alice', alice],
        ['bob', bob],
      ] as const)
        if (page && !page.isClosed()) await page.screenshot({ path: path.join(SHOTS, `${name}-${who}.png`) })
      console.error(`screenshots in ${SHOTS}; page errors: ${JSON.stringify(pageErrors)}`)
    })
  })

  it('loads the package’s client in the browser, its control in the canvas bar', async () => {
    const { page: integrations } = await openAs(owner, `${doop.base}/integrations`)
    /* listed by name and version, with no reason it did not load on the server or in this browser */
    const row = await integrations.waitForFunction(
      () =>
        [...document.querySelectorAll('[data-slot="card-row"]')].find(
          (el) => el.querySelector('[data-package-name]')?.textContent === 'Localisation',
        )?.textContent ?? null,
    )
    expect(await row.jsonValue()).toBe('Localisation0.1.0')
    await integrations.close()

    alice = (await openAs(owner, `${doop.base}/c/${canvasId}`)).page
    await frameShows(alice, 'h1', 'Hello world')
    const bar = await alice.waitForSelector('[data-l10n-switch]')
    expect(await bar!.evaluate((el) => el.textContent)).toBe('Translate')
    expect(pageErrors).toEqual([])
  })

  it('makes the frame’s text translatable from its menu in the Layers panel', async () => {
    await alice.click(`[data-row-key="${frameId}"]`, { button: 'right' })
    await alice.waitForSelector('[role="menu"] [data-l10n-make-all]', { visible: true })
    await snap(alice, 'frame-menu')
    await pickMenuItem(alice, '[data-l10n-make-all]')
    await eventually(async () => expect(Object.keys((await state()).frames[frameId]?.units ?? {})).toHaveLength(3))
    const units = (await state()).frames[frameId]!.units
    expect(Object.values(units).map((unit) => unit.sourceHtml)).toEqual(
      expect.arrayContaining(['Hello world', 'Design once, ship everywhere.']),
    )
    /* stamping ids is an annotation: the design is the same */
    const html = (await stored()).html
    expect(html).toContain('>Hello world</h1>')
    expect(html.match(/data-doop-id=/g)).toHaveLength(3)
  })

  it('names the languages and enters a translation in the Strings tab', async () => {
    await alice.click('[data-slot="panel-icon-tab"][title="Strings"]')
    await alice.waitForSelector('[data-l10n-tab]')
    expect(await alice.$eval('input[data-l10n-source]', (el) => (el as HTMLInputElement).value)).toBe('en')
    await alice.type('input[data-l10n-add-language]', 'de')
    await alice.keyboard.press('Enter')
    await alice.waitForSelector('[data-l10n-target="de"]')
    expect((await state()).languages).toEqual({ source: 'en', targets: ['de'] })
    await alice.waitForSelector('[data-l10n-dot="de:missing"]')
    await snap(alice, 'strings-tab-untranslated')

    /* the Layers panel marks the frame as wanting German translations */
    await alice.click('[data-slot="panel-icon-tab"][title="Layers"]')
    await alice.waitForSelector(`[data-row-key="${frameId}"] [data-l10n-badge="missing"]`)
    /* and each of its three texts, on their own rows */
    await alice.waitForFunction(() => document.querySelectorAll('[data-l10n-badge="missing"]').length === 4)
    await snap(alice, 'layers-badge')
    await alice.click('[data-slot="panel-icon-tab"][title="Strings"]')

    await typeInto(await stringsField(alice, 'Hello world'), 'Hallo Welt')
    await typeInto(await stringsField(alice, 'Design once, ship everywhere.'), 'Einmal entwerfen, überall ausliefern.')
    await eventually(async () => expect(await germanOf('Hello world')).toBe('Hallo Welt'))
    await eventually(async () =>
      expect(await germanOf('Design once, ship everywhere.')).toBe('Einmal entwerfen, überall ausliefern.'),
    )
    await alice.waitForFunction(() => document.querySelectorAll('[data-l10n-dot="de:done"]').length === 2)
    await snap(alice, 'strings-tab-translated')
  })

  it('flips the page from the canvas bar, writing no frame, and a second browser sees it', async () => {
    bob = (await openAs(reader, `${doop.base}/c/${canvasId}`)).page
    await frameShows(bob, 'h1', 'Hello world')
    const before = (await stored()).html

    await alice.click('[data-l10n-switch]')
    await alice.waitForSelector('[role="menu"] [data-l10n-language="de"]', { visible: true })
    await snap(alice, 'canvas-bar-menu')
    await pickMenuItem(alice, '[data-l10n-language="de"]')
    await frameShows(alice, 'h1', 'Hallo Welt')
    await frameShows(alice, 'p', 'Einmal entwerfen, überall ausliefern.')
    expect(await (await frameDocument(alice)).$eval('h1', (el) => el.getAttribute('lang'))).toBe('de')
    await alice.waitForFunction(() => document.querySelector('[data-l10n-switch]')?.textContent === 'DE')

    await frameShows(bob, 'h1', 'Hallo Welt')
    await bob.waitForFunction(() => document.querySelector('[data-l10n-switch]')?.textContent === 'DE')
    expect((await stored()).html).toBe(before)
    await snap(bob, 'second-browser-flipped')
  })

  it('takes an edit of the German text in the frame as the German string, writing no frame', async () => {
    const signed = await stored()
    await owner.json('PUT', `/api/frames/${frameId}/approval`, {
      status: 'ready_for_dev',
      expectedUpdatedAt: signed.updatedAt,
    })
    const before = await stored()
    const versions = await versionsOf()
    const counted = countSaves(alice)
    await retype(alice, 'h1', 'Hallo schöne Welt')

    await eventually(async () => expect(await germanOf('Hello world')).toBe('Hallo schöne Welt'), 15_000)
    await frameShows(alice, 'h1', 'Hallo schöne Welt')
    await frameShows(bob, 'h1', 'Hallo schöne Welt')
    /* the frame is the same document: nothing sent, its version, author and sign-off as they were */
    await new Promise((resolve) => setTimeout(resolve, 1000))
    counted.stop()
    expect(counted.saves()).toBe(0)
    const after = await stored()
    expect(after.html).toBe(before.html)
    expect(after.updatedAt).toBe(before.updatedAt)
    expect(after.approval?.status).toBe('ready_for_dev')
    expect(await versionsOf()).toBe(versions)
  })

  it('undoes the edit: the previous German string comes back', async () => {
    await focusCanvas(alice)
    await chord(alice, 'z')
    await eventually(async () => expect(await germanOf('Hello world')).toBe('Hallo Welt'))
    await frameShows(alice, 'h1', 'Hallo Welt')
    await frameShows(bob, 'h1', 'Hallo Welt')
    expect((await stored()).html).not.toContain('schöne')
  })

  /* Doop compares the runtime's document with the frame composed from the package's data as soon as `strip` returns,
     and posts the stored document back in where they differ: the package keeps the edit in its data before then. */
  it('keeps showing an edit of the German text while its save is on its way', async () => {
    /* recorded inside the frame, so a document shown for a moment, between two of the test's reads, is caught */
    const doc = await frameDocument(alice)
    await doc.evaluate(() => {
      const seen: string[] = [document.querySelector('h1')?.textContent ?? '']
      new MutationObserver(() => {
        const text = document.querySelector('h1')?.textContent ?? ''
        if (seen.at(-1) !== text) seen.push(text)
      }).observe(document, { subtree: true, childList: true, characterData: true })
      ;(window as unknown as { l10nSeen: string[] }).l10nSeen = seen
    })
    const seen = () => doc.evaluate(() => (window as unknown as { l10nSeen: string[] }).l10nSeen)
    /* the translation's save is held until the frame has had time to show what it will */
    const held: HTTPRequest[] = []
    const hold = (request: HTTPRequest) => {
      if (request.method() === 'PUT' && new URL(request.url()).pathname === l10n('/strings')) held.push(request)
      else void request.continue()
    }
    await alice.setRequestInterception(true)
    alice.on('request', hold)
    try {
      await retype(alice, 'h1', 'Hallo neue Welt')
      await eventually(async () => expect(held.length).toBeGreaterThan(0))
      await new Promise((resolve) => setTimeout(resolve, 2000))
      await snap(alice, 'edit-while-saving')
      const whileSaving = await seen()
      for (const request of held.splice(0)) await request.continue()
      await eventually(async () => expect(await germanOf('Hello world')).toBe('Hallo neue Welt'), 15_000)
      await frameShows(alice, 'h1', 'Hallo neue Welt')
      /* once the text typed shows, nothing else does: not the translation it replaced */
      expect(whileSaving.slice(whileSaving.indexOf('Hallo neue Welt'))).toEqual(['Hallo neue Welt'])
    } finally {
      alice.off('request', hold)
      for (const request of held.splice(0)) await request.continue()
      await alice.setRequestInterception(false)
      const [elementId] = Object.entries((await state()).frames[frameId]!.units).find(
        ([, unit]) => unit.sourceHtml === 'Hello world',
      )!
      await owner.json('PUT', l10n('/strings'), { frameId, elementId, language: 'de', html: 'Hallo Welt' })
      await frameShows(alice, 'h1', 'Hallo Welt')
      await focusCanvas(alice)
    }
  })

  it('shows the stored German text again, and says why, when an edit of it is refused', async () => {
    const refuse = (request: HTTPRequest) => {
      if (request.method() === 'PUT' && new URL(request.url()).pathname === l10n('/strings'))
        void request.respond({
          status: 422,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'refused for the test' }),
        })
      else void request.continue()
    }
    await alice.setRequestInterception(true)
    alice.on('request', refuse)
    try {
      await retype(alice, 'h1', 'Hallo verweigerte Welt')
      await alice.waitForFunction(() => document.body.textContent?.includes('refused for the test'), {
        timeout: 15_000,
      })
      await frameShows(alice, 'h1', 'Hallo Welt')
      await snap(alice, 'edit-refused')
      expect(await germanOf('Hello world')).toBe('Hallo Welt')
    } finally {
      alice.off('request', refuse)
      await alice.setRequestInterception(false)
      await focusCanvas(alice)
    }
  })

  it('saves an edit of text the frame shows untranslated, as an edit of its design', async () => {
    const before = await stored()
    const counted = countSaves(alice)
    /* German is shown, but this text has no German yet: what shows is the source */
    await alice.waitForSelector('[data-integration-marker="l10n"] [data-l10n-marker="missing"]')
    await retype(alice, 'small', 'Version 2')
    await eventually(async () => expect((await stored()).html).toContain('>Version 2</small>'))
    counted.stop()
    expect(counted.saves()).toBeGreaterThan(0)
    const after = await stored()
    expect(after.updatedAt).toBeGreaterThan(before.updatedAt)
    expect(after.approval?.status).toBe('needs_review')
    expect(after.html).not.toContain('data-l10n-')
    /* the unit's source follows, and the German texts are as they were */
    await eventually(async () =>
      expect(Object.values((await state()).frames[frameId]!.units).map((unit) => unit.sourceHtml)).toContain(
        'Version 2',
      ),
    )
    expect(await germanOf('Hello world')).toBe('Hallo Welt')
    await frameShows(bob, 'small', 'Version 2')
    await focusCanvas(alice)
  })

  it('marks a German text that does not fit its box, on the frame and in the element panel', async () => {
    await typeInto(await stringsField(alice, 'Hello world'), 'Hallo Welt, und willkommen auf unserer neuen Seite')
    await frameShows(alice, 'h1', 'Hallo Welt, und willkommen auf unserer neuen Seite')
    const marker = await alice.waitForSelector('[data-integration-marker="l10n"] [data-l10n-marker="overflow"]', {
      timeout: 10_000,
    })
    expect(await marker!.evaluate((el) => el.textContent)).toBe('DE · Overflows')
    /* the paragraph's text fits */
    expect(await alice.$$('[data-l10n-marker="overflow"]')).toHaveLength(1)

    /* picked, the heading's translations show in the element panel, the German one overflowing */
    const at = await onScreen(alice, 'h1')
    await alice.mouse.click(at.x, at.y)
    const field = await alice.waitForSelector('[data-l10n-section] textarea[data-l10n-field="de"]')
    expect(await field!.evaluate((el) => (el as HTMLTextAreaElement).value)).toBe(
      'Hallo Welt, und willkommen auf unserer neuen Seite',
    )
    await alice.waitForSelector('[data-l10n-section] [data-l10n-state="overflow"]')
    await field!.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await snap(alice, 'overflow-marker-and-element-section')
    await focusCanvas(alice)
  })

  it('shows one layer in the source from its menu, and undo flips it back', async () => {
    await alice.click('[data-slot="panel-icon-tab"][title="Layers"]')
    const row = await alice.waitForFunction(() =>
      [...document.querySelectorAll('[data-row-key]')].find((el) => el.textContent?.startsWith('Design once')),
    )
    await (row as ElementHandle<Element>).click({ button: 'right' })
    const sub = await alice.waitForSelector('[role="menu"] [data-l10n-show-in]', { visible: true })
    await sub!.hover()
    await sub!.click()
    await alice.waitForSelector('[data-l10n-show="en"]', { visible: true })
    await snap(alice, 'element-menu-show-layer-in')
    await alice.click('[data-l10n-show="en"]')
    await frameShows(alice, 'p', 'Design once, ship everywhere.')
    await frameShows(alice, 'h1', 'Hallo Welt, und willkommen auf unserer neuen Seite')
    await frameShows(bob, 'p', 'Design once, ship everywhere.')
    await eventually(async () => expect(Object.values((await state()).frames[frameId]!.layers)).toEqual(['en']))
    /* the page as a whole shows German still, and the bar says so */
    expect(await alice.$eval('[data-l10n-switch]', (el) => el.textContent)).toBe('DE')

    await focusCanvas(alice)
    await chord(alice, 'z')
    await frameShows(alice, 'p', 'Einmal entwerfen, überall ausliefern.')
    await frameShows(bob, 'p', 'Einmal entwerfen, überall ausliefern.')
    expect((await state()).frames[frameId]!.layers).toEqual({})
    await alice.click('[data-slot="panel-icon-tab"][title="Strings"]')
  })

  it('brings a deleted frame back with its translations when the deletion is undone', async () => {
    await alice.click('[data-slot="panel-icon-tab"][title="Layers"]')
    await alice.click(`[data-row-key="${frameId}"]`, { button: 'right' })
    const remove = await alice.waitForFunction(() =>
      [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((item) =>
        item.textContent?.startsWith('Delete frame'),
      ),
    )
    await (remove as ElementHandle<Element>).click()
    await alice.waitForSelector('iframe[title="Home"]', { hidden: true })
    await eventually(async () => expect((await state()).frames[frameId]).toBeUndefined())

    await focusCanvas(alice)
    await chord(alice, 'z')
    await frameShows(alice, 'h1', 'Hallo Welt, und willkommen auf unserer neuen Seite')
    await frameShows(bob, 'h1', 'Hallo Welt, und willkommen auf unserer neuen Seite')
    const restored = (
      await owner.json<{ frames: Array<{ id: string; name: string }> }>('GET', `/api/canvases/${canvasId}`)
    ).frames.find((frame) => frame.name === 'Home')!
    expect(restored.id).not.toBe(frameId)
    frameId = restored.id
    expect(await germanOf('Design once, ship everywhere.')).toBe('Einmal entwerfen, überall ausliefern.')
    expect((await state()).frames[frameId]!.shown).toBe('de')
    await alice.click('[data-slot="panel-icon-tab"][title="Strings"]')
  })

  it('exports the strings as a JSON file', async () => {
    const session = await alice.createCDPSession()
    await session.send('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: downloads,
      browserContextId: alice.browserContext().id,
    })
    await alice.click('[data-l10n-export="json"]')
    const file = await eventually(async () => {
      const [name] = readdirSync(downloads).filter((entry) => entry.endsWith('.json'))
      if (!name) throw new Error('no download yet')
      return path.join(downloads, name)
    })
    expect(path.basename(file)).toBe('Localised-site.json')
    const exported = JSON.parse(readFileSync(file, 'utf8')) as {
      source: string
      languages: string[]
      units: Array<{ source: string; translations: Record<string, { html: string }> }>
    }
    expect(exported).toMatchObject({ source: 'en', languages: ['de'] })
    expect(exported.units.map((unit) => [unit.source, unit.translations.de?.html])).toEqual(
      expect.arrayContaining([
        ['Hello world', 'Hallo Welt, und willkommen auf unserer neuen Seite'],
        ['Design once, ship everywhere.', 'Einmal entwerfen, überall ausliefern.'],
      ]),
    )
  })

  it('shows the page in the next language from ⌘K', async () => {
    await focusCanvas(alice)
    await chord(alice, 'k')
    await alice.waitForSelector('[cmdk-input]')
    await alice.keyboard.type('next language')
    await alice.keyboard.press('Enter')
    await frameShows(alice, 'h1', 'Hello world')
    await frameShows(bob, 'h1', 'Hello world')
    expect((await state()).frames[frameId]!.shown).toBeNull()
    expect(pageErrors).toEqual([])
  })
})
