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

describe('recompose', () => {
  it('hands a frame a new data object with the same content, and leaves the others', () => {
    const store = createRoomStore()
    store.onRoomData('canvas', init)
    const one = store.frameData('one')
    const two = store.frameData('two')
    let heard = 0
    store.subscribe(() => heard++)
    store.recompose('one')
    expect(heard).toBe(1)
    expect(store.frameData('one')).not.toBe(one)
    expect(store.frameData('one')).toEqual(one)
    expect(store.frameData('two')).toBe(two)
    store.recompose('nothing')
    expect(heard).toBe(1)
  })
})
