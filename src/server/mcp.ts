import type { IntegrationServerApi, IntegrationToolRegistry, McpToolHelpers } from '@doop-design/integration-api/server'
import type { ExportedUnit } from '../shared/exchange.ts'
import { exportedStrings } from '../shared/exchange.ts'
import { LANGUAGE_TAG, MAX_STRING_CHARS } from '../shared/model.ts'
import type { Data } from './data.ts'
import { Refusal, type FlipTarget, type Service } from './service.ts'

/**
 * The agents' side of localisation, on the same writes as the routes: read a canvas's translations, set its
 * languages, make text translatable, write translations and flip what a page, a frame or a layer shows. Each tool's
 * name starts with the package's id and an underscore, as Doop asks of a package's tools.
 */

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

export const MCP_GUIDE_LINES = [
  '- Localisation (l10n): a canvas can be translated without copying frames. l10n_get_translations lists its languages and every translatable element (unit) with its source and translations, flagging missing and outdated ones; l10n_set_languages names the source and target languages; l10n_make_translatable makes a frame’s text (or elements by data-doop-id) translatable; l10n_set_translation writes translations (HTML, inline formatting kept) for one language; l10n_show_language flips a page, frame or layer to a language (null: back to the source). Flipping writes no frame and leaves sign-off alone; frames you read with get_frame are always the source.',
]

export function registerMcpTools(
  doop: IntegrationServerApi,
  data: Data,
  service: Service,
  server: IntegrationToolRegistry,
  helpers: McpToolHelpers,
): void {
  const z = doop.zod
  const language = z.string().trim().regex(LANGUAGE_TAG, 'a language tag (en, pt-BR, es-419)')
  const canvasId = z.string().describe('The canvas id')
  const agentName = helpers.agentName.optional()

  /** The tool's answer, or its refusal as an error the agent reads. */
  async function answer(run: () => Promise<unknown>) {
    try {
      return helpers.text(await run())
    } catch (error) {
      if (error instanceof Refusal) return helpers.err(error.message)
      throw error
    }
  }

  server.registerTool(
    'l10n_get_translations',
    {
      title: 'Read a canvas’s translations',
      description:
        'The canvas’s languages and, per frame, what it shows (`shown`, and layers flipped on their own) and its translatable elements (units): each with its data-doop-id, its source HTML, its translations by language (`outdated` when the source changed since), and `missing`, the target languages it has no translation in. Narrow with frame_id and language. Use it before l10n_set_translation.',
      annotations: READ,
      inputSchema: {
        canvas_id: canvasId,
        frame_id: z.string().optional().describe('Only this frame'),
        language: language.optional().describe('Only translations in this language'),
        agent_name: agentName,
      },
    },
    ({ canvas_id, frame_id, language: only }) =>
      answer(async () => {
        const canvas = helpers.canvasFor(canvas_id, 'view')
        if (!canvas) throw new Refusal(`no canvas ${canvas_id} you can read`)
        const state = await data.canvasState(canvas.id)
        if (!state.languages)
          return {
            languages: null,
            note: 'No languages yet: set them with l10n_set_languages, then l10n_make_translatable.',
          }
        const names = Object.fromEntries(canvas.frames.map((frame) => [frame.id, frame.name]))
        const frameIds = canvas.frames.map((frame) => frame.id).filter((id) => (frame_id ? id === frame_id : true))
        const exported = exportedStrings(canvas.id, state, names, {
          languages: only ? [only] : undefined,
          frameIds: frameIds.filter((id) => state.frames[id]),
        })
        const wanted = exported.languages
        const frames = new Map<string, ExportedUnit[]>()
        for (const unit of exported.units) frames.set(unit.frameId, [...(frames.get(unit.frameId) ?? []), unit])
        return {
          languages: state.languages,
          frames: frameIds
            .filter((id) => state.frames[id])
            .map((id) => ({
              frame_id: id,
              name: names[id],
              shown: state.frames[id]!.shown,
              layers: state.frames[id]!.layers,
              units: (frames.get(id) ?? []).map((unit) => ({
                element_id: unit.elementId,
                source: unit.source,
                translations: unit.translations,
                missing: wanted.filter((lang) => !unit.translations[lang]),
              })),
            })),
        }
      }),
  )

  server.registerTool(
    'l10n_set_languages',
    {
      title: 'Set a canvas’s languages',
      description:
        'Name the language the canvas’s designs are written in (`source`) and the languages they are translated into (`targets`), as BCP 47 tags (en, fr, pt-BR). The whole list: a target left out is removed, and whatever showed it shows the source again (its translations are kept).',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: canvasId,
        source: language,
        targets: z.array(language).max(40),
        agent_name: agentName,
      },
    },
    ({ canvas_id, source, targets }) =>
      answer(async () => {
        const canvas = helpers.canvasFor(canvas_id, 'edit')
        if (!canvas) throw new Refusal(`no canvas ${canvas_id} you can edit`)
        return { languages: await service.setLanguages(canvas.id, { source, targets }) }
      }),
  )

  server.registerTool(
    'l10n_make_translatable',
    {
      title: 'Make text translatable',
      description:
        'Make elements of a frame translatable: `all_text: true` takes every element holding text with inline formatting (headings, paragraphs, labels, links), stamping each a data-doop-id; or name elements by the data-doop-id they wear. The frame’s design does not change. Answers the element ids made translatable and any it could not.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: canvasId,
        frame_id: z.string().describe('The frame'),
        all_text: z.boolean().optional().describe('Every text element of the frame'),
        element_ids: z.array(z.string()).max(1000).optional().describe('Elements by their data-doop-id'),
        agent_name: agentName,
      },
    },
    ({ canvas_id, frame_id, all_text, element_ids, agent_name }) =>
      answer(async () => {
        const canvas = helpers.canvasFor(canvas_id, 'edit')
        if (!canvas) throw new Refusal(`no canvas ${canvas_id} you can edit`)
        const by = helpers.actorFrom(agent_name).name
        if (!all_text && !element_ids?.length) throw new Refusal('pass all_text: true or element_ids')
        const result = all_text
          ? await service.addTextUnits(canvas, frame_id, by)
          : await service.addUnits(
              canvas,
              frame_id,
              element_ids!.map((elementId) => ({ elementId })),
              by,
            )
        return {
          added: result.added,
          skipped: result.skipped.map(({ pick, reason }) => ({ ...pick, reason })),
          units: Object.fromEntries(
            Object.entries(result.frame?.units ?? {}).map(([id, unit]) => [id, { source: unit.sourceHtml }]),
          ),
        }
      }),
  )

  server.registerTool(
    'l10n_set_translation',
    {
      title: 'Write translations',
      description:
        'Write translations into one target language, replacing any there. Each is the HTML that goes inside the element in place of its source: keep its inline formatting (<b>, <a href>, …) and write no element that cannot sit there (no <p> inside a paragraph). Answers what was written and what was refused, with why. The canvas does not change until a page, frame or layer shows the language (l10n_show_language).',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: canvasId,
        language,
        translations: z
          .array(
            z.object({
              frame_id: z.string(),
              element_id: z.string(),
              html: z.string().max(MAX_STRING_CHARS),
            }),
          )
          .min(1)
          .max(500),
        agent_name: agentName,
      },
    },
    ({ canvas_id, language: target, translations, agent_name }) =>
      answer(async () => {
        const canvas = helpers.canvasFor(canvas_id, 'edit')
        if (!canvas) throw new Refusal(`no canvas ${canvas_id} you can edit`)
        const { set, refused } = await service.setStrings(
          canvas,
          translations.map((entry) => ({
            frameId: entry.frame_id,
            elementId: entry.element_id,
            language: target,
            html: entry.html,
          })),
          helpers.actorFrom(agent_name).name,
        )
        return {
          written: set.length,
          refused: refused.map((entry) => ({
            frame_id: entry.frameId,
            element_id: entry.elementId,
            reason: entry.reason,
          })),
        }
      }),
  )

  server.registerTool(
    'l10n_show_language',
    {
      title: 'Show a language',
      description:
        'Flip what the canvas shows to a language, for everyone and in every render and export: a page (page_id: all its frames), a frame (frame_id), or one layer and what is inside it (frame_id and element_id). language null (or the source language) shows the source again; flipping a page or frame resets the layers flipped on their own inside it. No frame is written: versions and sign-off stay as they are, and frames read with get_frame stay the source.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: canvasId,
        page_id: z.string().optional(),
        frame_id: z.string().optional(),
        element_id: z.string().optional(),
        language: language.nullable(),
        agent_name: agentName,
      },
    },
    ({ canvas_id, page_id, frame_id, element_id, language: shown }) =>
      answer(async () => {
        const canvas = helpers.canvasFor(canvas_id, 'edit')
        if (!canvas) throw new Refusal(`no canvas ${canvas_id} you can edit`)
        const target: FlipTarget | undefined = page_id
          ? { pageId: page_id }
          : frame_id
            ? { frameId: frame_id, ...(element_id ? { elementId: element_id } : {}) }
            : undefined
        if (!target) throw new Refusal('name a page_id, a frame_id, or a frame_id and an element_id')
        const frames = await service.flip(canvas, target, shown)
        return { shown: Object.fromEntries(Object.entries(frames).map(([id, frame]) => [id, frame?.shown ?? null])) }
      }),
  )
}
