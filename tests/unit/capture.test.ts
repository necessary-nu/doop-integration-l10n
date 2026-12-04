import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../../src/shared/compose.ts'
import { contentHash } from '../../src/shared/markup.ts'
import { composeDataOf, type FrameState } from '../../src/shared/model.ts'

/* The editor's half of a translation edited in the frame (`captureEdits`), against a stand-in for Doop's client API:
   the package's routes answered from memory, the undo history and the toast recorded. */

const api = vi.hoisted(() => {
  class ApiError extends Error {
    status: number
    body: Record<string, unknown>
    constructor(status: number, text: string) {
      super(`${status} ${text}`)
      this.status = status
      this.body = JSON.parse(text) as Record<string, unknown>
    }
  }
  return {
    ApiError,
    canEdit: true,
    steps: [] as Array<{
      label?: string
      coalesce?: { integration: string; key: string }
      undo(current: (frameId: string) => string): Promise<unknown>
      redo(current: (frameId: string) => string): Promise<unknown>
    }>,
    toasts: [] as string[],
    requests: [] as Array<{ method: string; path: string; body?: Record<string, string> }>,
    refuse: null as string | null,
    respond: (_method: string, _path: string, _body?: Record<string, string>): unknown => undefined,
  }
})

vi.mock('@doop-design/integration-api', () => ({
  ApiError: api.ApiError,
  getOpenCanvas: () => ({ id: 'canvas', name: 'Canvas' }),
  canEdit: () => api.canEdit,
  beginIntegrationEdit: () => (step: (typeof api.steps)[number]) => api.steps.push(step),
  showToast: (text: string) => api.toasts.push(text),
  getLanguage: () => 'en',
  useLanguage: () => 'en',
  getCurrentPageId: () => null,
  getFrames: () => [],
  canvasIntegrationFetch: async (_canvasId: string, _id: string, path: string, init: RequestInit) => {
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, string>) : undefined
    api.requests.push({ method: init.method ?? 'GET', path, body })
    if (api.refuse) throw new api.ApiError(422, JSON.stringify({ error: api.refuse }))
    return api.respond(init.method ?? 'GET', path, body)
  },
}))

const { captureEdits } = await import('../../src/client/edits.ts')
const { roomStore } = await import('../../src/client/store.ts')

const SOURCE = '<!doctype html><html><head></head><body><h1 data-doop-id="title0">Hello</h1></body></html>'

function frameWith(german: string | null): FrameState {
  const string = (html: string) => ({
    html,
    htmlHash: contentHash(html),
    sourceHash: contentHash('Hello'),
    outdated: false,
    updatedBy: 'Owner',
    updatedAt: 1,
  })
  return {
    shown: 'de',
    layers: {},
    units: {
      title0: { sourceHtml: 'Hello', sourceHash: contentHash('Hello'), missing: false, createdBy: 'O', createdAt: 1 },
    },
    strings: german === null ? {} : { title0: { de: string(german) } },
  }
}

/** The frame's document as the runtime sends it back after a person typed `typed` over the German heading. */
function edited(typed: string): string {
  const composed = apply(SOURCE, composeDataOf({ source: 'en', targets: ['de'] }, roomStore.getState()!.frames.home)!)
  return composed.replace(/>[^<]*<\/h1>/, `>${typed}</h1>`)
}

/** Every save of the store's frame lands as the server would answer it. */
function serve() {
  api.respond = (method, _path, body) => {
    if (method === 'PUT') return { frame: frameWith(body!.html!) }
    if (method === 'DELETE') return { frame: frameWith(null) }
    return undefined
  }
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 20))

/** Every frame under the id it had: what Doop hands a step's undo and redo while no frame came back under another. */
const same = (frameId: string) => frameId

beforeEach(() => {
  api.canEdit = true
  api.steps.length = 0
  api.toasts.length = 0
  api.requests.length = 0
  api.refuse = null
  serve()
  roomStore.onRoomData('canvas', { languages: { source: 'en', targets: ['de'] }, frames: { home: frameWith('Hallo') } })
})

describe('captureEdits', () => {
  it('saves an edit once however many times the document is stripped, as one undo step', async () => {
    const html = edited('Hallo du')
    captureEdits('home', html)
    captureEdits('home', html)
    await settled()
    captureEdits('home', html)
    await settled()
    expect(api.requests).toEqual([
      {
        method: 'PUT',
        path: '/strings',
        body: { frameId: 'home', elementId: 'title0', language: 'de', html: 'Hallo du' },
      },
    ])
    expect(roomStore.getState()!.frames.home!.strings.title0!.de!.html).toBe('Hallo du')
    expect(api.steps).toHaveLength(1)

    await api.steps[0]!.undo(same)
    expect(api.requests.at(-1)!.body!.html).toBe('Hallo')
    await api.steps[0]!.redo(same)
    expect(api.requests.at(-1)!.body!.html).toBe('Hallo du')
  })

  it('names every save of one translation as one run, so Doop makes a typing run one step', async () => {
    captureEdits('home', edited('Hallo d'))
    await settled()
    captureEdits('home', edited('Hallo du da'))
    await settled()
    expect(api.requests.map((request) => request.body!.html)).toEqual(['Hallo d', 'Hallo du da'])
    expect(api.steps.map((step) => step.coalesce)).toEqual([
      { integration: 'l10n', key: 'home/title0/de' },
      { integration: 'l10n', key: 'home/title0/de' },
    ])
    /* Doop keeps the first change's undo, back to before the run, and the last one's redo */
    await api.steps[0]!.undo(same)
    expect(api.requests.at(-1)!.body!.html).toBe('Hallo')
    await api.steps[1]!.redo(same)
    expect(api.requests.at(-1)!.body!.html).toBe('Hallo du da')
  })

  it('undoes and redoes on the frame as it is now, when undo brought it back under another id', async () => {
    captureEdits('home', edited('Hallo du'))
    await settled()
    const restored = (frameId: string) => (frameId === 'home' ? 'home-again' : frameId)
    await api.steps[0]!.undo(restored)
    expect(api.requests.at(-1)!.body).toEqual({
      frameId: 'home-again',
      elementId: 'title0',
      language: 'de',
      html: 'Hallo',
    })
    await api.steps[0]!.redo(restored)
    expect(api.requests.at(-1)!.body).toMatchObject({ frameId: 'home-again', html: 'Hallo du' })
  })

  it('sends nothing for a document whose translations are as stored, or for someone who may not edit', async () => {
    captureEdits('home', edited('Hallo'))
    captureEdits('home', SOURCE)
    api.canEdit = false
    captureEdits('home', edited('Hallo du'))
    await settled()
    expect(api.requests).toEqual([])
  })

  it('composes the frame with the edit before the document’s strip returns, and after its save', async () => {
    const before = roomStore.frameData('home')
    captureEdits('home', edited('Hallo du'))
    /* Doop compares the document with the stored one composed as soon as strip returns */
    expect(roomStore.frameData('home')!.strings.title0!.de).toEqual({ html: 'Hallo du', hash: contentHash('Hallo du') })
    expect(roomStore.frameData('home')).not.toEqual(before)
    await settled()
    expect(roomStore.frameData('home')!.strings.title0!.de!.html).toBe('Hallo du')
    expect(roomStore.getState()!.frames.home!.strings.title0!.de!.html).toBe('Hallo du')
  })

  it('says why an edit was refused and composes the frame with the stored translation again', async () => {
    api.refuse = 'a translation may not carry inline data (image/png)'
    const before = roomStore.frameData('home')
    let heard = 0
    const stop = roomStore.subscribe(() => heard++)
    captureEdits('home', edited('Hallo <img src="data:image/png;base64,AAAA">'))
    expect(roomStore.frameData('home')!.strings.title0!.de!.html).toBe('Hallo <img src="data:image/png;base64,AAAA">')
    await settled()
    stop()
    expect(api.toasts).toEqual(['The German text was not saved: a translation may not carry inline data (image/png)'])
    expect(api.steps).toEqual([])
    /* kept, then let go: the frame was composed with the edit, then with what is stored */
    expect(heard).toBe(2)
    expect(roomStore.frameData('home')).toEqual(before)
  })

  it('goes on showing a later edit of the translation when an earlier one is refused', async () => {
    let refuseFirst = true
    api.respond = (method, _path, body) => {
      if (method !== 'PUT') return undefined
      if (refuseFirst) {
        refuseFirst = false
        throw new api.ApiError(422, JSON.stringify({ error: 'no' }))
      }
      return { frame: frameWith(body!.html!) }
    }
    captureEdits('home', edited('Hallo d'))
    captureEdits('home', edited('Hallo du'))
    await settled()
    expect(api.toasts).toHaveLength(1)
    expect(roomStore.frameData('home')!.strings.title0!.de!.html).toBe('Hallo du')
    expect(roomStore.getState()!.frames.home!.strings.title0!.de!.html).toBe('Hallo du')
  })
})
