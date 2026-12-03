import type { IntegrationFactory } from '@doop-design/integration-api/server'
import { apply, strip } from './shared/compose.ts'
import type { ComposeData } from './shared/model.ts'
import { createData } from './server/data.ts'
import { MCP_GUIDE_LINES, registerMcpTools } from './server/mcp.ts'
import { HTML_FREE_ROUTES, canvasRoutes } from './server/routes.ts'
import { createService, frameKey } from './server/service.ts'
import { tables } from './tables.ts'

/**
 * The localisation integration's server side (server.js). Translations live in the package's tables; a frame shows
 * one through `compose`, so flipping a page, a frame or a layer writes no frame. See DESIGN.md.
 */
const l10n: IntegrationFactory = (doop) => {
  const t = tables(doop.drizzle.pgCore)
  const data = createData(doop, t)
  const service = createService(doop, t, data)

  /* frame writes, one frame at a time in the order Doop tells of them. A copy waits for what its sources have
     queued (a deletion an undo brings back keeps its rows first) and is queued under each frame it makes, so the
     `onFrameWritten` Doop tells of a new frame next runs once its rows are there */
  const queues = new Map<string, Promise<void>>()
  function inOrder(frameIds: readonly string[], work: () => Promise<void>, after: readonly string[] = []) {
    const before = [...frameIds, ...after].flatMap((frameId) => queues.get(frameId) ?? [])
    const next = Promise.allSettled(before).then(work)
    for (const frameId of frameIds) queues.set(frameId, next)
    void next
      .catch(() => undefined)
      .finally(() => {
        for (const frameId of frameIds) if (queues.get(frameId) === next) queues.delete(frameId)
      })
    return next
  }

  return {
    id: 'l10n',
    canvasRouter: (helpers) => canvasRoutes(doop, data, service, helpers),
    htmlFreeCanvasRoutes: HTML_FREE_ROUTES,
    registerMcpTools: (server, helpers) => registerMcpTools(doop, data, service, server, helpers),
    mcpGuideLines: MCP_GUIDE_LINES,
    initData: (canvasId) => data.canvasState(canvasId),
    loadPages: (canvasId, pageIds, frameIds) => data.loadPages(canvasId, pageIds, frameIds),
    evictPages: (canvasId, pageIds) => data.evictPages(canvasId, pageIds),
    compose: {
      frameData: (canvasId, frameId) => data.frameData(canvasId, frameId),
      apply: (html, composeData) => apply(html, composeData as ComposeData),
      strip,
      renderKeys: (frame) => [frameKey(frame.id)],
    },
    onFrameWritten: (change) =>
      'deleted' in change
        ? inOrder([change.frameId], () => service.frameDeleted(change.canvasId, change.frameId))
        : inOrder([change.frame.id], () => service.frameWritten(change.canvasId, change.frame)),
    onFramesCopied: (copied) =>
      inOrder(
        copied.frames.map(({ to }) => to.frameId),
        () => service.framesCopied(copied),
        copied.frames.map(({ from }) => from.frameId),
      ),
    onCanvasDeleted: (canvasId) => service.canvasDeleted(canvasId),
  }
}

export default l10n
