/**
 * FNV-1a, 32 bits, over the string's UTF-16 code units, as 8 hex digits. Small and deterministic, so the server and
 * the browser agree on it without a crypto API: it tells a changed source text from an unchanged one, which is all it
 * is used for (never as a key anything trusts).
 */
export function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}
