import { describe, expect, it } from 'vitest'
import { createRoomStore } from '../../src/client/store.ts'
import { contentHash } from '../../src/shared/markup.ts'
import type { CanvasState, FrameState } from '../../src/shared/model.ts'

const frame = (shown: string | null, html = 'Bonjour'): FrameState => ({
  shown,
  layers: {},
  units: {
    aaaaaa: { sourceHtml: 'Hello', sourceHash: contentHash('Hello'), missing: false, createdBy: 'A', createdAt: 1 },
  },
  strings: {
    aaaaaa: {
      fr: {
        html,
        htmlHash: contentHash(html),
        sourceHash: contentHash('Hello'),
        outdated: false,
        updatedBy: 'A',
        updatedAt: 2,
      },
    },
  },
})

const init: CanvasState = {
  languages: { source: 'en', targets: ['fr'] },
  frames: { one: frame('fr'), two: frame(null) },
}

describe('the room store', () => {
  it('answers the same data object for a frame until its state changes', () => {
    const store = createRoomStore()
    store.onRoomData('canvas', init)
    const first = store.frameData('one')
    expect(first).toMatchObject({ source: 'en', frame: 'fr', strings: { aaaaaa: { fr: { html: 'Bonjour' } } } })
    expect(store.frameData('one')).toBe(first)
    /* a frame showing its source has nothing to compose */
    expect(store.frameData('two')).toBeUndefined()

    let heard = 0
    const stop = store.subscribe(() => heard++)
    store.onRoomMessage('canvas', { type: 'frames', frames: { two: frame('fr', 'Salut') } })
    expect(heard).toBe(1)
    expect(store.frameData('one')).toBe(first)
    expect(store.frameData('two')).toMatchObject({ strings: { aaaaaa: { fr: { html: 'Salut' } } } })

    store.onRoomMessage('canvas', { type: 'languages', languages: { source: 'en', targets: ['fr', 'de'] } })
    expect(store.frameData('one')).not.toBe(first)
    expect(store.frameData('one')).toEqual(first)

    store.onRoomMessage('canvas', { type: 'frames', frames: { one: null } })
    expect(store.frameData('one')).toBeUndefined()
    stop()
    store.onRoomMessage('canvas', { type: 'frames', frames: { one: frame('fr') } })
    expect(heard).toBe(3)
  })

  it('ignores what another canvas’s room says, and what it cannot read', () => {
    const store = createRoomStore()
    store.onRoomData('canvas', init)
    store.onRoomMessage('elsewhere', { type: 'frames', frames: { one: null } })
    store.onRoomMessage('canvas', { nonsense: true })
    expect(store.frameData('one')).toBeDefined()
    store.onRoomData('other', undefined)
    expect(store.getState()).toEqual({ languages: null, frames: {} })
    expect(store.canvasId()).toBe('other')
  })
})

describe('keep', () => {
  const french = (store: ReturnType<typeof createRoomStore>, frameId = 'one') =>
    store.frameData(frameId)?.strings.aaaaaa?.fr

  it('lays an edit over the frame’s data at once, the same object while nothing changes, until let go', () => {
    const store = createRoomStore()
    store.onRoomData('canvas', init)
    const one = store.frameData('one')
    let heard = 0
    store.subscribe(() => heard++)
    const release = store.keep('one', 'aaaaaa', 'fr', 'Salut', contentHash('Salut'))
    expect(heard).toBe(1)
    expect(french(store)).toEqual({ html: 'Salut', hash: contentHash('Salut') })
    expect(store.frameData('one')).toBe(store.frameData('one'))
    /* what the room's state says is what is stored */
    expect(store.getState()!.frames.one!.strings.aaaaaa!.fr!.html).toBe('Bonjour')
    release()
    expect(heard).toBe(2)
    expect(store.frameData('one')).toEqual(one)
    release()
    expect(heard).toBe(2)
  })

  it('keeps the edit over a room message about the frame that lands before its save', () => {
    const store = createRoomStore()
    store.onRoomData('canvas', init)
    const release = store.keep('one', 'aaaaaa', 'fr', 'Salut', contentHash('Salut'))
    store.onRoomMessage('canvas', { type: 'frames', frames: { one: { ...frame('fr'), layers: { x: 'fr' } } } })
    expect(french(store)?.html).toBe('Salut')
    /* the save landed: the stored translation is the edit, and letting it go changes nothing shown */
    store.onRoomMessage('canvas', { type: 'frames', frames: { one: frame('fr', 'Salut') } })
    release()
    expect(french(store)).toEqual({ html: 'Salut', hash: contentHash('Salut') })
  })

  it('lets a later edit of the same translation stand when an earlier one is let go', () => {
    const store = createRoomStore()
    store.onRoomData('canvas', init)
    const first = store.keep('one', 'aaaaaa', 'fr', 'Sal', contentHash('Sal'))
    const second = store.keep('one', 'aaaaaa', 'fr', 'Salut', contentHash('Salut'))
    first()
    expect(french(store)?.html).toBe('Salut')
    second()
    expect(french(store)?.html).toBe('Bonjour')
  })

  it('keeps a translation the frame has none of yet, and leaves the other frames', () => {
    const store = createRoomStore()
    store.onRoomData('canvas', {
      languages: { source: 'en', targets: ['fr'] },
      frames: { one: { ...frame('fr'), strings: {} }, two: frame(null) },
    })
    const two = store.frameData('two')
    store.keep('one', 'aaaaaa', 'fr', 'Salut', contentHash('Salut'))
    expect(french(store)?.html).toBe('Salut')
    expect(store.frameData('two')).toBe(two)
  })

  it('forgets what it kept when another canvas opens', () => {
    const store = createRoomStore()
    store.onRoomData('canvas', init)
    store.keep('one', 'aaaaaa', 'fr', 'Salut', contentHash('Salut'))
    store.onRoomData('canvas', init)
    expect(french(store)?.html).toBe('Bonjour')
  })
})
