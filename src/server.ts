import type { IntegrationFactory } from '@doop-design/integration-api/server'
import { apply, strip } from './shared/compose.ts'
import type { ComposeData } from './shared/model.ts'
import { createData } from './server/data.ts'
import { MCP_GUIDE_LINES, registerMcpTools } from './server/mcp.ts'
import { HTML_FREE_ROUTES, canvasRoutes } from './server/routes.ts'
import { createService } from './server/service.ts'
import { tables } from './tables.ts'

/**
 * The localisation integration's server side (server.js). Translations live in the package's tables; a frame shows
 * one through `compose`, so flipping a page, a frame or a layer writes no frame. See DESIGN.md.
 *
 * A frame's render reads its translations and flips alone, so `compose` names no `renderKeys`: Doop keys each render
 * by its frame's id, which the service bumps. The notices come one at a time, in commit order, once what they tell
 * of is stored, so a copy's rows are in place before Doop tells of the copy written.
 */
const l10n: IntegrationFactory = (doop) => {
  const t = tables(doop.drizzle.pgCore)
  const data = createData(doop, t)
  const service = createService(doop, t, data)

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
    },
    onFrameWritten: (change) =>
      'deleted' in change
        ? service.frameDeleted(change.canvasId, change.frameId)
        : service.frameWritten(change.canvasId, change.frame),
    onFramesCopied: (copied) => service.framesCopied(copied),
    onCanvasDeleted: (canvasId) => service.canvasDeleted(canvasId),
  }
}

export default l10n
