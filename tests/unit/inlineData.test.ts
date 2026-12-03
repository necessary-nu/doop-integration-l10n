import { describe, expect, it } from 'vitest'
import { EMBEDDED_MIN_LENGTH, addedInlineData } from '../../src/shared/inlineData.ts'

const block = (length: number) => 'QUJD'.repeat(Math.ceil(length / 4)).slice(0, length)

describe('addedInlineData', () => {
  it('finds a base64 data: URI of any kind', () => {
    expect(addedInlineData('Hallo <img src="data:image/png;base64,iVBORw0KGgo=">')).toEqual(['image/png'])
    expect(addedInlineData('<span style="background:url(\'data:;base64,AAAA\')">x</span>')).toEqual([
      'application/octet-stream',
    ])
    expect(addedInlineData('<a href="DATA:font/woff2;charset=binary;base64,d09GMg">x</a>')).toEqual(['font/woff2'])
  })

  it('lets a data: URI through that the source already holds, and one that is not base64', () => {
    const icon = '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">'
    expect(addedInlineData(`${icon} Bonjour`, `${icon} Hello`)).toEqual([])
    expect(addedInlineData('<img src="data:image/svg+xml,%3Csvg%3E%3C/svg%3E">')).toEqual([])
  })

  it('finds a long block of base64 outside a data: URI, wrapped over lines too', () => {
    expect(addedInlineData(`Text ${block(EMBEDDED_MIN_LENGTH)} more`)).toEqual(['base64'])
    const wrapped = Array.from({ length: 80 }, () => block(64)).join('\n')
    expect(addedInlineData(`<span>${wrapped}</span>`)).toEqual(['base64'])
    expect(addedInlineData(`<b>${block(EMBEDDED_MIN_LENGTH - 1)}</b>`)).toEqual([])
    /* prose of short words never adds up to a block */
    expect(addedInlineData('lorem ipsum dolor '.repeat(400))).toEqual([])
  })

  it('counts the payload of a data: URI once', () => {
    expect(addedInlineData(`<img src="data:image/png;base64,${block(EMBEDDED_MIN_LENGTH + 10)}">`)).toEqual([
      'image/png',
    ])
  })
})
