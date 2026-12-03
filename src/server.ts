import type { IntegrationFactory } from '@doop-design/integration-api/server'
import { apply, strip } from './shared/compose.ts'
import type { ComposeData } from './shared/model.ts'
import { createData } from './server/data.ts'
import { MCP_GUIDE_LINES, registerMcpTools } from './server/mcp.ts'
import { canvasRoutes } from './server/routes.ts'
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

  /* frame writes, one frame at a time in the order Doop tells of them */
  const queues = new Map<string, Promise<void>>()
  function inOrder(frameId: string, work: () => Promise<void>): Promise<void> {
    const next = (queues.get(frameId) ?? Promise.resolve()).then(work, work)
    queues.set(frameId, next)
    void next.finally(() => queues.get(frameId) === next && queues.delete(frameId))
    return next
  }

  return {
    id: 'l10n',
    canvasRouter: (helpers) => canvasRoutes(doop, data, service, helpers),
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
        ? inOrder(change.frameId, () => service.frameDeleted(change.canvasId, change.frameId))
        : inOrder(change.frame.id, () => service.frameWritten(change.canvasId, change.frame)),
    onCanvasDeleted: (canvasId) => service.canvasDeleted(canvasId),
  }
}

export default l10n
