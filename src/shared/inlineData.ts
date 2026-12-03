/**
 * Base64 in a translation: a `data:` URI of any kind, or a long block of base64 text that is not one. Doop refuses
 * both in the frame HTML agents write (its `server/inlineData.ts`), since a frame is sent whole to every viewer and
 * kept whole in every version. A translation is composed into the frame wherever it is shown and sent to every
 * person joining the canvas, so the same rule holds here: files go in by URL.
 *
 * Only what the translation adds counts: a data: URI or a block the unit's source already holds (an inline icon in
 * a sentence) may be carried over into its translation.
 */

/** A run of base64 characters this long is data, not words or markup: Doop's `EMBEDDED_MIN_LENGTH`. */
export const EMBEDDED_MIN_LENGTH = 4096

const DATA_URI = /data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?(?:;[a-z0-9-]+=[^;,"'()\s]*)*;base64,[a-z0-9+/=_-]*/gi

/** A line of base64 at least this long goes on across a line break or spaces: prose never does. */
const WRAPPED_LINE_MIN = 32

const BASE64 = /[A-Za-z0-9+/_-]/

/** What a translation carries that its source does not, by kind (`image/png`, `base64`), or nothing. */
export function addedInlineData(translation: string, source = ''): string[] {
  const found: string[] = []
  const payloads: Array<{ start: number; end: number }> = []
  for (const match of translation.matchAll(DATA_URI)) {
    payloads.push({ start: match.index, end: match.index + match[0].length })
    if (!source.includes(match[0])) found.push((match[1] ?? 'application/octet-stream').toLowerCase())
  }
  if (translation.length < EMBEDDED_MIN_LENGTH) return found
  for (const run of base64Runs(translation)) {
    if (payloads.some((uri) => uri.start <= run.start && uri.end >= run.end)) continue
    if (source.includes(translation.slice(run.start, run.end))) continue
    found.push('base64')
  }
  return found
}

/** Every run of at least `EMBEDDED_MIN_LENGTH` base64 characters, a block wrapped over lines counted as one. */
function base64Runs(text: string): Array<{ start: number; end: number }> {
  const runs: Array<{ start: number; end: number }> = []
  let at = 0
  while (at < text.length) {
    if (!BASE64.test(text[at]!)) {
      at++
      continue
    }
    const start = at
    let chars = 0
    let end = at
    for (;;) {
      const line = at
      while (at < text.length && BASE64.test(text[at]!)) at++
      chars += at - line
      end = at
      if (at - line < WRAPPED_LINE_MIN) break
      let next = at
      while (next < text.length && /\s/.test(text[next]!)) next++
      if (next === at || next >= text.length || !BASE64.test(text[next]!)) break
      at = next
    }
    if (chars >= EMBEDDED_MIN_LENGTH) runs.push({ start, end })
  }
  return runs
}
