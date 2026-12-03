import { describe, expect, it } from 'vitest'
import { pending, plainText, showing } from '../../src/client/status.ts'
import type { FrameState, Languages } from '../../src/shared/model.ts'

const languages: Languages = { source: 'en', targets: ['de', 'fr'] }

const unit = (missing = false) => ({ sourceHtml: 'x', sourceHash: 'h', missing, createdBy: 'O', createdAt: 1 })
const string = (outdated: boolean) => ({
  html: 'y',
  htmlHash: 'k',
  sourceHash: 'h',
  outdated,
  updatedBy: 'O',
  updatedAt: 1,
})

const frame: FrameState = {
  shown: 'de',
  layers: { bbbbbb: 'en', cccccc: 'fr' },
  units: { aaaaaa: unit(), bbbbbb: unit(), cccccc: unit(), dddddd: unit(true) },
  strings: {
    aaaaaa: { de: string(false), fr: string(true) },
    cccccc: { de: string(false) },
  },
}

describe('showing', () => {
  it('lists the units on screen in another language than the source, with how each translation stands', () => {
    expect(showing(frame, languages)).toEqual([
      { elementId: 'aaaaaa', language: 'de', status: 'done' },
      /* bbbbbb is flipped back to the source; dddddd is gone from the frame */
      { elementId: 'cccccc', language: 'fr', status: 'missing' },
    ])
    expect(showing({ ...frame, shown: null, layers: {} }, languages)).toEqual([])
  })
})

describe('pending', () => {
  it('counts the missing and outdated translations of a frame, or of one unit', () => {
    expect(pending(frame, languages)).toEqual({ missing: 3, outdated: 1 })
    expect(pending(frame, languages, 'aaaaaa')).toEqual({ missing: 0, outdated: 1 })
    expect(pending(frame, languages, 'dddddd')).toEqual({ missing: 0, outdated: 0 })
  })
})

describe('plainText', () => {
  it('reads a unit’s markup as text', () => {
    expect(plainText('Hello <b>wide</b>\n  world &amp; <a href="/x">more</a>&nbsp;')).toBe('Hello wide world & more')
  })
})
