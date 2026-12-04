import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MCP_GUIDE_LINES } from '../../src/server/mcp.ts'
import type { CanvasState } from '../../src/shared/model.ts'
import { Person, Room, eventually, startDoop, type Doop } from './doop.ts'

/**
 * The package's tools in a run of Doop's own agent: Doop gives the Doop Agent every integration's MCP tools. A person
 * queues a card asking for a frame in German; the model (a stand-in for the Anthropic API that answers turn by turn
 * with the calls a model would make) reads the frame's translations, writes the German ones and shows the frame in
 * German. The run counts that as its delivered work, and the frame itself is never written.
 */

interface Block {
  type: string
  [key: string]: unknown
}
interface Message {
  role: 'user' | 'assistant'
  content: string | Block[]
}
interface ModelRequest {
  model: string
  stream?: boolean
  system?: Array<{ type: 'text'; text: string }> | string
  tools?: Array<{ name: string; description?: string; input_schema: JsonSchema }>
  messages: Message[]
}
interface JsonSchema {
  type?: string
  properties?: Record<string, JsonSchema & { description?: string }>
  required?: string[]
}

const HOME = `<!doctype html><html><head></head><body style="margin:0;font-family:sans-serif">
<h1 style="margin:40px">Hello world</h1>
<p style="margin:40px">Design once, ship everywhere.</p>
</body></html>`

const GERMAN: Record<string, string> = {
  'Hello world': 'Hallo Welt',
  'Design once, ship everywhere.': 'Einmal entwerfen, überall ausliefern.',
}

const L10N_TOOLS = [
  'l10n_get_translations',
  'l10n_set_languages',
  'l10n_make_translatable',
  'l10n_set_translation',
  'l10n_show_language',
]

/**
 * The Anthropic Messages API as the Doop Agent's run reads it, streamed (the SDK's `messages.stream`). A request that
 * offers the l10n tools is the run: answered with the next call the work needs, by which calls already have results,
 * then a closing message. Anything else is answered with a line of text.
 */
class FakeModel {
  readonly requests: ModelRequest[] = []
  readonly server: Server
  frameId = ''
  private ids = 0

  constructor() {
    this.server = createServer((req, res) => void this.answer(req, res))
  }

  async listen(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()))
  }

  /** The run's requests: those offering the l10n tools. */
  runs(): ModelRequest[] {
    return this.requests.filter((request) => request.tools?.some((tool) => tool.name === 'l10n_get_translations'))
  }

  private async answer(req: IncomingMessage, res: ServerResponse) {
    let body = ''
    for await (const chunk of req) body += chunk
    if (req.method !== 'POST' || !req.url?.startsWith('/v1/messages')) {
      res.writeHead(404, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: req.url } }))
    }
    const request = JSON.parse(body) as ModelRequest
    this.requests.push(request)
    const isRun = request.tools?.some((tool) => tool.name === 'l10n_get_translations')
    const content = isRun ? this.nextStep(request.messages) : [{ type: 'text', text: 'Noted.' }]
    const stop = content.some((block) => block.type === 'tool_use') ? 'tool_use' : 'end_turn'
    if (request.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.end(this.events(request.model, content, stop))
    } else {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(this.message(request.model, content, stop)))
    }
  }

  /** What the run does next: read the translations, write the German ones, show the frame in German, say so. */
  private nextStep(messages: Message[]): Block[] {
    const named = new Map<string, string>()
    const answered = new Map<string, string>()
    for (const message of messages) {
      if (typeof message.content === 'string') continue
      for (const block of message.content) {
        if (block.type === 'tool_use') named.set(block.id as string, block.name as string)
        if (block.type === 'tool_result') answered.set(named.get(block.tool_use_id as string) ?? '', resultText(block))
      }
    }
    const call = (name: string, input: Record<string, unknown>): Block[] => [
      { type: 'text', text: `Calling ${name}.` },
      { type: 'tool_use', id: `toolu_${++this.ids}`, name, input },
    ]
    if (!answered.has('l10n_get_translations'))
      return call('l10n_get_translations', { frame_id: this.frameId, language: 'de' })
    if (!answered.has('l10n_set_translation')) {
      const read = JSON.parse(answered.get('l10n_get_translations')!) as {
        frames: Array<{ frame_id: string; units: Array<{ element_id: string; source: string }> }>
      }
      const units = read.frames.find((frame) => frame.frame_id === this.frameId)?.units ?? []
      return call('l10n_set_translation', {
        language: 'de',
        translations: units.map((unit) => ({
          frame_id: this.frameId,
          element_id: unit.element_id,
          html: GERMAN[unit.source] ?? unit.source,
        })),
      })
    }
    if (!answered.has('l10n_show_language'))
      return call('l10n_show_language', { frame_id: this.frameId, language: 'de' })
    return [{ type: 'text', text: 'The Home frame is translated into German and shows German now.' }]
  }

  private message(model: string, content: Block[], stop: string) {
    return {
      id: `msg_${++this.ids}`,
      type: 'message',
      role: 'assistant',
      model,
      content,
      stop_reason: stop,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 20 },
    }
  }

  /** The message as the SSE events the SDK's stream reads. */
  private events(model: string, content: Block[], stop: string): string {
    const lines: string[] = []
    const send = (type: string, data: Record<string, unknown>) =>
      lines.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    send('message_start', { message: { ...this.message(model, [], stop), stop_reason: null } })
    content.forEach((block, index) => {
      if (block.type === 'text') {
        send('content_block_start', { index, content_block: { type: 'text', text: '' } })
        send('content_block_delta', { index, delta: { type: 'text_delta', text: block.text } })
      } else {
        send('content_block_start', {
          index,
          content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
        })
        send('content_block_delta', {
          index,
          delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
        })
      }
      send('content_block_stop', { index })
    })
    send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 20 } })
    send('message_stop', {})
    return lines.join('')
  }
}

function resultText(block: Block): string {
  const content = block.content as string | Block[] | undefined
  if (typeof content === 'string') return content
  const first = (content ?? []).find((part) => part.type === 'text')
  return (first?.text as string | undefined) ?? ''
}

interface StoredFrame {
  id: string
  html: string
  updatedAt: number
  approval?: { status: string } | null
}

interface Task {
  id: string
  endedAt?: number
  failedAt?: number
  failureReason?: string
}

let model: FakeModel
let doop: Doop
let owner: Person
let canvasId: string
let frameId: string

const l10n = (route = '') => `/api/canvases/${canvasId}/l10n${route}`

async function frameAs(composes: boolean): Promise<StoredFrame> {
  const res = await owner.get(`/api/canvases/${canvasId}`, composes)
  return ((await res.json()) as { frames: StoredFrame[] }).frames.find((frame) => frame.id === frameId)!
}

describe('the Doop Agent with the localisation tools', () => {
  beforeAll(async () => {
    model = new FakeModel()
    const base = await model.listen()
    doop = await startDoop({
      DOOP_AGENT_PROVIDER: 'anthropic',
      ANTHROPIC_API_KEY: 'local-test',
      ANTHROPIC_BASE_URL: base,
      RESIDENT_TASK_LIMIT: '5',
    })
    try {
      owner = await new Person(doop).signUp('l10n-agent@test.dev', 'Owner')
      canvasId = (await owner.json<{ id: string }>('POST', '/api/canvases', { name: 'Agent canvas' })).id
      frameId = (
        await owner.json<{ id: string }>('POST', `/api/canvases/${canvasId}/frames`, { name: 'Home', html: HOME })
      ).id
      model.frameId = frameId
      await owner.json('PUT', l10n('/languages'), { source: 'en', targets: ['de'] })
      const { added } = await owner.json<{ added: string[] }>('POST', l10n('/units/text'), { frameId })
      expect(added).toHaveLength(2)
      await owner.json('PUT', `/api/frames/${frameId}/approval`, {
        status: 'ready_for_dev',
        expectedUpdatedAt: (await frameAs(true)).updatedAt,
      })
    } catch (error) {
      throw new Error(`${String(error)}\n--- Doop's log ---\n${doop.log()}`)
    }
  })

  afterAll(async () => {
    await doop?.stop()
    doop?.remove()
    await model?.close()
  })

  it('translates a frame and shows it in German from a card, as delivered work that writes no frame', async () => {
    const before = await frameAs(true)
    const versions = (await owner.json<unknown[]>('GET', `/api/frames/${frameId}/versions`)).length
    const room = await Room.join(owner, canvasId, true)
    try {
      const from = room.messages.length
      const card = await owner.json<Task>('POST', `/api/canvases/${canvasId}/cards`, {
        title: 'Translate the Home frame into German and show it in German',
        scope: { frameId },
      })
      const settled = await room
        .next(
          (message) => {
            const task = message.task as Task | undefined
            return message.type === 'task' && task?.id === card.id && !!(task.endedAt || task.failedAt)
          },
          from,
          60_000,
        )
        .catch((error: unknown) => {
          throw new Error(`${String(error)}\n--- Doop's log ---\n${doop.log()}`)
        })
      const task = settled.task as Task
      expect(task.failureReason, doop.log()).toBeUndefined()
      expect(task.endedAt).toBeTruthy()
    } finally {
      room.close()
    }

    /* the run was offered the package's tools as MCP agents get them, less the call context */
    const [first] = model.runs()
    const offered = new Map((first!.tools ?? []).map((tool) => [tool.name, tool]))
    for (const name of L10N_TOOLS) {
      const tool = offered.get(name)
      expect(tool, name).toBeDefined()
      expect(tool!.input_schema.type).toBe('object')
      expect(Object.keys(tool!.input_schema.properties ?? {})).toContain('canvas_id')
      expect(Object.keys(tool!.input_schema.properties ?? {})).not.toContain('agent_name')
      expect(tool!.input_schema.required ?? []).not.toContain('canvas_id')
    }
    const setTranslation = offered.get('l10n_set_translation')!
    expect(setTranslation.description).toContain('Write translations into one target language')
    expect(setTranslation.input_schema.required).toEqual(expect.arrayContaining(['language', 'translations']))
    expect(setTranslation.input_schema.properties!.translations!.type).toBe('array')
    expect(offered.get('l10n_show_language')!.input_schema.required ?? []).toEqual(['language'])

    /* and told of them in its system prompt, with the package's guide lines */
    const system = (Array.isArray(first!.system) ? first!.system.map((block) => block.text) : [first!.system]).join(
      '\n',
    )
    expect(system).toContain('# Integration tools')
    for (const name of L10N_TOOLS) expect(system).toContain(name)
    for (const line of MCP_GUIDE_LINES) expect(system).toContain(line)

    /* every call it made was answered without an error */
    const last = model.runs().at(-1)!
    const results = last.messages.flatMap((message) =>
      typeof message.content === 'string' ? [] : message.content.filter((block) => block.type === 'tool_result'),
    )
    expect(results).toHaveLength(3)
    expect(results.every((block) => block.is_error !== true)).toBe(true)

    /* the strings, the flip, and the frame shown in German to a client that cannot compose */
    const state = await owner.json<CanvasState>('GET', l10n())
    const frame = state.frames[frameId]!
    expect(frame.shown).toBe('de')
    const german = Object.entries(frame.units).map(([id, unit]) => [unit.sourceHtml, frame.strings[id]?.de?.html])
    expect(german).toEqual(
      expect.arrayContaining([
        ['Hello world', 'Hallo Welt'],
        ['Design once, ship everywhere.', 'Einmal entwerfen, überall ausliefern.'],
      ]),
    )
    expect(Object.values(frame.strings).every((byLanguage) => byLanguage.de?.updatedBy === 'Doop')).toBe(true)
    const composed = (await frameAs(false)).html
    expect(composed).toContain('>Hallo Welt</h1>')
    expect(composed).toContain('lang="de"')

    /* the frame itself was not written: no version, the same version stamp, and its sign-off stands */
    const after = await frameAs(true)
    expect(after.html).toBe(before.html)
    expect(after.updatedAt).toBe(before.updatedAt)
    expect(after.approval?.status).toBe('ready_for_dev')
    expect((await owner.json<unknown[]>('GET', `/api/frames/${frameId}/versions`)).length).toBe(versions)

    /* the run finished on its own and counted the two writes as its work */
    await eventually(async () =>
      expect(doop.log()).toMatch(/\[resident\] run end .*finished=true .*integrationWrites=2/),
    )
  })
})
