/**
 * Which element a selection names. The editor names a picked layer by its place in the frame's saved HTML (the
 * runtime's positional path); the package keys units by the `data-doop-id` the element wears. Every Layers row asks
 * for its element, so each frame's HTML is parsed once per version and its answers kept.
 */

interface Parsed {
  html: string
  doc: Document
  ids: Map<string, string | null>
}

/** The frames parsed most recently, oldest first: a canvas of hundreds of frames keeps only these. */
const parsed = new Map<string, Parsed>()
const KEPT = 48

export function elementIdAt(frameId: string, html: string, selector: string): string | null {
  let entry = parsed.get(frameId)
  if (entry?.html !== html) {
    entry = { html, doc: new DOMParser().parseFromString(html, 'text/html'), ids: new Map() }
    parsed.delete(frameId)
    parsed.set(frameId, entry)
    for (const oldest of parsed.keys()) {
      if (parsed.size <= KEPT) break
      parsed.delete(oldest)
    }
  }
  const known = entry.ids.get(selector)
  if (known !== undefined) return known
  let id: string | null = null
  try {
    id = entry.doc.querySelector(selector)?.getAttribute('data-doop-id') ?? null
  } catch {
    /* not a selector the browser reads: no element */
  }
  entry.ids.set(selector, id)
  return id
}
