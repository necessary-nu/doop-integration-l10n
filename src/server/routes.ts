import type { CanvasRouteHelpers, IntegrationServerApi } from '@doop-design/integration-api/server'
import type { Request, Response, Router } from 'express'
import type { output, ZodType } from 'zod'
import { ImportError } from '../shared/exchange.ts'
import { LANGUAGE_TAG, MAX_STRING_CHARS } from '../shared/model.ts'
import type { Data } from './data.ts'
import { Refusal, type Service, type UnitPick } from './service.ts'

/**
 * The canvas routes, at `/api/canvases/:id/l10n/…`, behind Doop's session gate: reads need view access, everything
 * else edit access. Doop reads the canvas's frame HTML into memory before a route runs, so a handler reads it from
 * the canvas it is handed, except for the routes in `HTML_FREE_ROUTES`, which read only the package's rows and the
 * frames' names. Bodies are checked with Doop's zod; a refusal answers `{ error }` with its status.
 */

/** The routes that read no frame HTML (`ServerExtension.htmlFreeCanvasRoutes`): the state and the export, which a
 *  large canvas would otherwise have every page read for. The writing routes compare translations with the frame. */
export const HTML_FREE_ROUTES: readonly (readonly [method: string, path: RegExp])[] = [
  ['GET', /^\/$/],
  ['GET', /^\/export$/],
]
export function canvasRoutes(
  doop: IntegrationServerApi,
  data: Data,
  service: Service,
  { requireCanvas }: CanvasRouteHelpers,
): Router {
  const z = doop.zod
  const router = doop.express.Router({ mergeParams: true })
  const language = z.string().trim().regex(LANGUAGE_TAG, 'a language tag (en, pt-BR, es-419)')
  const id = z.string().trim().min(1).max(200)

  const languagesBody = z.object({ source: language, targets: z.array(language).max(100) })
  const unitBody = z.union([
    z.object({ frameId: id, elementId: id }),
    z.object({ frameId: id, selector: z.string().trim().min(1).max(500), like: z.string().max(400).optional() }),
  ])
  const textUnitsBody = z.object({ frameId: id })
  const stringBody = z.object({ frameId: id, elementId: id, language, html: z.string().max(MAX_STRING_CHARS) })
  const flipBody = z.union([
    z.object({ pageId: id, language: language.nullable() }),
    z.object({ frameId: id, elementId: id.optional(), language: language.nullable() }),
  ])
  const formatOf = z.enum(['json', 'xliff'])
  const importBody = z.object({ format: formatOf, content: z.string().min(1).max(8_000_000) })

  /** The handler, run once the caller's access to the canvas covers `need`; refusals answered as `{ error }`. */
  const handle =
    (
      need: 'view' | 'edit',
      run: (req: Request, res: Response, canvas: NonNullable<ReturnType<typeof requireCanvas>>) => Promise<unknown>,
    ) =>
    async (req: Request, res: Response) => {
      const canvas = requireCanvas(req, res, String(req.params.id), need)
      if (!canvas) return
      try {
        await run(req, res, canvas)
      } catch (error) {
        if (error instanceof Refusal) return res.status(error.status).json({ error: error.message })
        if (error instanceof ImportError) return res.status(400).json({ error: error.message })
        throw error
      }
    }

  /** The body, parsed, or a 400 naming what is wrong with it. */
  function body<Schema extends ZodType>(schema: Schema, req: Request): output<Schema> {
    const parsed = schema.safeParse(req.body)
    if (parsed.success) return parsed.data
    const issue = parsed.error.issues[0]
    throw new Refusal(issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'bad request')
  }

  const by = (req: Request) => (req as Request & { user?: { name?: string } }).user?.name || 'Someone'

  router.get(
    '/',
    handle('view', async (_req, res, canvas) => res.json(await data.canvasState(canvas.id))),
  )

  router.put(
    '/languages',
    handle('edit', async (req, res, canvas) => {
      res.json({ languages: await service.setLanguages(canvas.id, body(languagesBody, req)) })
    }),
  )

  router.post(
    '/units',
    handle('edit', async (req, res, canvas) => {
      const { frameId, ...pick } = body(unitBody, req)
      const result = await service.addUnits(canvas, frameId, [pick as UnitPick], by(req))
      const [added] = result.added
      const already = 'elementId' in pick && result.frame?.units[pick.elementId] ? pick.elementId : undefined
      const elementId = added ?? already
      if (!elementId) throw new Refusal(result.skipped[0]?.reason ?? 'the element could not be made translatable', 409)
      res.status(added ? 201 : 200).json({ elementId, frame: result.frame })
    }),
  )

  router.post(
    '/units/text',
    handle('edit', async (req, res, canvas) => {
      const { frameId } = body(textUnitsBody, req)
      res.json(await service.addTextUnits(canvas, frameId, by(req)))
    }),
  )

  router.delete(
    '/units/:frameId/:elementId',
    handle('edit', async (req, res, canvas) => {
      res.json({ frame: await service.removeUnit(canvas.id, String(req.params.frameId), String(req.params.elementId)) })
    }),
  )

  router.put(
    '/strings',
    handle('edit', async (req, res, canvas) => {
      const input = body(stringBody, req)
      const { refused, frames } = await service.setStrings(canvas, [input], by(req))
      const [refusal] = refused
      if (refusal)
        throw new Refusal(refusal.reason, refusal.status ?? (refusal.reason.startsWith('no such') ? 404 : 409))
      res.json({ frame: frames[input.frameId] ?? null })
    }),
  )

  router.delete(
    '/strings/:frameId/:elementId/:language',
    handle('edit', async (req, res, canvas) => {
      const { frameId, elementId, language } = req.params as Record<string, string>
      res.json({ frame: await service.removeString(canvas.id, frameId!, elementId!, language!) })
    }),
  )

  router.put(
    '/shown',
    handle('edit', async (req, res, canvas) => {
      const { language, ...target } = body(flipBody, req)
      res.json({ frames: await service.flip(canvas, target, language) })
    }),
  )

  router.get(
    '/export',
    handle('view', async (req, res, canvas) => {
      const format = formatOf.safeParse(req.query.format ?? 'json')
      if (!format.success) throw new Refusal('format is json or xliff')
      const list = (value: unknown) =>
        typeof value === 'string' && value
          ? value
              .split(',')
              .map((item) => item.trim())
              .filter(Boolean)
          : undefined
      const languages = list(req.query.language)
      if (format.data === 'xliff' && !languages?.length) throw new Refusal('name the language to export (?language=fr)')
      const file = await service.exportFile(canvas, format.data, { languages, frameIds: list(req.query.frameIds) })
      const name = `${canvas.name.replace(/[^\w.-]+/g, '-') || 'canvas'}${languages?.length ? `.${languages.join('+')}` : ''}`
      res
        .type(format.data === 'xliff' ? 'application/x-xliff+xml' : 'application/json')
        .attachment(`${name}.${format.data === 'xliff' ? 'xlf' : 'json'}`)
        .send(file)
    }),
  )

  router.post(
    '/import',
    handle('edit', async (req, res, canvas) => {
      const { format, content } = body(importBody, req)
      const { set, refused } = await service.importFile(canvas, format, content, by(req))
      res.json({ imported: set.length, refused })
    }),
  )

  return router
}
