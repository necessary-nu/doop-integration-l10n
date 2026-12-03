import { ApiError, canvasIntegrationFetch } from '@doop-design/integration-api'
import type { ExchangeFormat } from '../shared/exchange.ts'
import type { FrameState, Languages } from '../shared/model.ts'
import { roomStore } from './store.ts'

/**
 * The package's canvas routes (`/api/canvases/:id/l10n/…`), from the editor. Every write answers the state of the
 * frames it touched, which is applied to the room store at once, as the room message that follows will say it: the
 * frame shows the change without waiting for the broadcast, and a capture of an edit sees what was saved.
 */

const ID = 'l10n'

export type ShowTarget = { pageId: string } | { frameId: string; elementId?: string }

export type UnitPick = { elementId: string } | { selector: string }

function send<T>(canvasId: string, path: string, method: string, body?: unknown): Promise<T> {
  return canvasIntegrationFetch<T>(canvasId, ID, path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

function landed(canvasId: string, frames: Record<string, FrameState | null>): void {
  roomStore.onRoomMessage(canvasId, { type: 'frames', frames })
}

/** What a refused request says, for a toast. */
export function reasonOf(error: unknown): string {
  if (error instanceof ApiError && typeof error.body.error === 'string') return error.body.error
  return error instanceof Error ? error.message : String(error)
}

export async function setLanguages(canvasId: string, languages: Languages): Promise<Languages> {
  const answer = await send<{ languages: Languages }>(canvasId, '/languages', 'PUT', languages)
  roomStore.onRoomMessage(canvasId, { type: 'languages', languages: answer.languages })
  return answer.languages
}

/** Make one element translatable. Answers its element id. */
export async function makeUnit(canvasId: string, frameId: string, pick: UnitPick): Promise<string> {
  const answer = await send<{ elementId: string; frame: FrameState | null }>(canvasId, '/units', 'POST', {
    frameId,
    ...pick,
  })
  landed(canvasId, { [frameId]: answer.frame })
  return answer.elementId
}

export async function makeTextUnits(canvasId: string, frameId: string): Promise<{ added: string[] }> {
  const answer = await send<{ added: string[]; frame: FrameState | null }>(canvasId, '/units/text', 'POST', {
    frameId,
  })
  landed(canvasId, { [frameId]: answer.frame })
  return answer
}

export async function removeUnit(canvasId: string, frameId: string, elementId: string): Promise<void> {
  const path = `/units/${encodeURIComponent(frameId)}/${encodeURIComponent(elementId)}`
  const answer = await send<{ frame: FrameState | null }>(canvasId, path, 'DELETE')
  landed(canvasId, { [frameId]: answer.frame })
}

export async function putString(
  canvasId: string,
  frameId: string,
  elementId: string,
  language: string,
  html: string,
): Promise<void> {
  const answer = await send<{ frame: FrameState | null }>(canvasId, '/strings', 'PUT', {
    frameId,
    elementId,
    language,
    html,
  })
  landed(canvasId, { [frameId]: answer.frame })
}

export async function deleteString(canvasId: string, frameId: string, elementId: string, language: string) {
  const path = `/strings/${[frameId, elementId, language].map(encodeURIComponent).join('/')}`
  const answer = await send<{ frame: FrameState | null }>(canvasId, path, 'DELETE')
  landed(canvasId, { [frameId]: answer.frame })
}

/** Show `language` (null: the source; on a layer, what its frame shows) on a page, a frame or a layer. */
export async function show(canvasId: string, target: ShowTarget, language: string | null): Promise<void> {
  const answer = await send<{ frames: Record<string, FrameState | null> }>(canvasId, '/shown', 'PUT', {
    ...target,
    language,
  })
  landed(canvasId, answer.frames)
}

export async function importStrings(
  canvasId: string,
  format: ExchangeFormat,
  content: string,
): Promise<{ imported: number; refused: Array<{ reason: string }> }> {
  return send(canvasId, '/import', 'POST', { format, content })
}

/** Download the canvas's strings as a file, named as the server names it. */
export async function downloadStrings(canvasId: string, format: ExchangeFormat, languages?: string[]): Promise<void> {
  const query = new URLSearchParams({ format })
  if (languages?.length) query.set('language', languages.join(','))
  const url = `/api/canvases/${encodeURIComponent(canvasId)}/${ID}/export?${query}`
  const res = await fetch(url, { headers: { 'x-doop-composes-frames': '1' } })
  if (!res.ok) throw new ApiError(res.status, await res.text())
  const name =
    /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ??
    `strings.${format === 'xliff' ? 'xlf' : 'json'}`
  const link = document.createElement('a')
  link.href = URL.createObjectURL(await res.blob())
  link.download = decodeURIComponent(name)
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
}
