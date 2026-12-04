import { spawn, type ChildProcess } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import WebSocket from 'ws'

/**
 * A real Doop server with this package mounted, the way Doop's own tests start one (its tests/harness.ts): Node
 * running `server/index.ts` from a Doop checkout, in a temp working directory of its own (PGlite persists to
 * `<cwd>/data/pg`), with the built package copied into a temp integrations directory. The checkout is `DOOP_DIR`,
 * else `../doop` beside this repo.
 *
 * Without `client`, no `dist` is found in the working directory, so no page is served. With it, the server runs in
 * production and serves the checkout's built client (`bun run build` there) as Doop's own browser tests do: `dist`
 * linked into the working directory before boot, so the page written at boot carries the package's client.
 */

export const DOOP_DIR = path.resolve(process.env.DOOP_DIR ?? path.join(import.meta.dirname, '..', '..', '..', 'doop'))
export const PACKAGE_DIR = path.join(import.meta.dirname, '..', '..', 'dist', 'l10n')

export interface Doop {
  base: string
  port: number
  /** the server's working directory: its PGlite database is `data/pg` under it */
  dir: string
  /** everything the server printed, for a failing test to show */
  log(): string
  /** shut down as SIGTERM does (its writes flushed, `onCanvasDeleted` awaited), keeping `dir` */
  stop(): Promise<void>
  /** remove the working and integrations directories */
  remove(): void
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0))
    })
  })
}

export async function startDoop(env: Record<string, string> = {}, { client = false } = {}): Promise<Doop> {
  const entry = path.join(DOOP_DIR, 'server', 'index.ts')
  if (!existsSync(entry)) throw new Error(`no Doop checkout at ${DOOP_DIR} (set DOOP_DIR)`)
  const dir = mkdtempSync(path.join(tmpdir(), 'doop-l10n-e2e-'))
  if (client) {
    const dist = path.join(DOOP_DIR, 'dist')
    if (!existsSync(path.join(dist, 'index.html'))) throw new Error(`no client build in ${dist} (bun run build there)`)
    symlinkSync(dist, path.join(dir, 'dist'), 'junction')
  }
  const integrations = mkdtempSync(path.join(tmpdir(), 'doop-l10n-packages-'))
  cpSync(PACKAGE_DIR, path.join(integrations, 'l10n'), { recursive: true })
  const port = await freePort()
  const base = `http://localhost:${port}`
  const childEnv: Record<string, string | undefined> = {
    ...process.env,
    PORT: String(port),
    BETTER_AUTH_URL: base,
    /* the embedded PGlite in `dir`, never a database from the developer's shell */
    DATABASE_URL: '',
    POSTHOG_KEY: '',
    VITE_POSTHOG_KEY: '',
    /* a store write outside a write boundary throws, as in Doop's own tests */
    DOOP_WRITE_BOUNDARY: 'throw',
    DOOP_TEST_HOOKS: 'true',
    DOOP_INTEGRATIONS_DIR: integrations,
  }
  delete childEnv.NODE_ENV
  if (client) Object.assign(childEnv, { NODE_ENV: 'production', BETTER_AUTH_SECRET: 'only-for-the-l10n-browser-test' })
  Object.assign(childEnv, env)
  const proc: ChildProcess = spawn(process.execPath, [entry], {
    cwd: dir,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  let log = ''
  proc.stdout!.on('data', (chunk: Buffer) => (log += chunk.toString()))
  proc.stderr!.on('data', (chunk: Buffer) => (log += chunk.toString()))
  const exited = new Promise<void>((resolve) => proc.once('exit', () => resolve()))
  const deadline = Date.now() + 120_000
  for (;;) {
    if (proc.exitCode !== null) throw new Error(`Doop exited while starting:\n${log}`)
    try {
      if ((await fetch(`${base}/healthz`)).ok) break
    } catch {
      /* not listening yet */
    }
    if (Date.now() > deadline) throw new Error(`Doop did not start within 120s:\n${log}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return {
    base,
    port,
    dir,
    log: () => log,
    async stop() {
      if (proc.exitCode === null && proc.signalCode === null) {
        if (proc.connected) proc.send('shutdown')
        else proc.kill()
        const hard = setTimeout(() => proc.kill('SIGKILL'), 20_000)
        await exited
        clearTimeout(hard)
      }
    },
    remove() {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      rmSync(integrations, { recursive: true, force: true })
    },
  }
}

/** A signed-in person, by better-auth's session cookie. */
export class Person {
  readonly cookies = new Map<string, string>()
  readonly doop: Doop

  constructor(doop: Doop) {
    this.doop = doop
  }

  cookie(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
  }

  async req(pathname: string, init: RequestInit & { composes?: boolean } = {}): Promise<Response> {
    /* the server's own origin, as a page of it sends: a production server's auth refuses a request with cookies and
       no origin */
    const headers = new Headers({ 'Content-Type': 'application/json', Cookie: this.cookie(), Origin: this.doop.base })
    new Headers(init.headers).forEach((value, name) => headers.set(name, value))
    /* the headers by which the editor says it composes frames itself (Doop's COMPOSES_HEADER), this package's part
       included (COMPOSES_INTEGRATIONS_HEADER): a browser names each package whose client composes in it */
    if (init.composes) {
      headers.set('x-doop-composes-frames', '1')
      headers.set('x-doop-composes-integrations', 'l10n')
    }
    const res = await fetch(this.doop.base + pathname, { ...init, headers, redirect: 'manual' })
    for (const set of res.headers.getSetCookie()) {
      const [pair = ''] = set.split(';')
      const at = pair.indexOf('=')
      this.cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim())
    }
    return res
  }

  get(pathname: string, composes = false) {
    return this.req(pathname, { composes })
  }

  send(method: string, pathname: string, body?: unknown, composes = false) {
    return this.req(pathname, { method, composes, body: body === undefined ? undefined : JSON.stringify(body) })
  }

  async json<T>(method: string, pathname: string, body?: unknown, expected = 200): Promise<T> {
    const res = method === 'GET' ? await this.get(pathname) : await this.send(method, pathname, body)
    const text = await res.text()
    if (res.status !== expected) throw new Error(`${method} ${pathname}: ${res.status} ${text}`)
    return (text ? JSON.parse(text) : undefined) as T
  }

  async signUp(email: string, name: string): Promise<this> {
    const res = await this.send('POST', '/api/auth/sign-up/email', { email, password: 'password12345', name })
    if (res.status !== 200) throw new Error(`sign-up failed: ${res.status} ${await res.text()}`)
    return this
  }
}

type Message = { type: string; [key: string]: unknown }

/** One connection to a canvas's room: every message it was sent, in order. */
export class Room {
  readonly messages: Message[] = []
  private readonly ws: WebSocket
  private closed: number | null = null

  private constructor(ws: WebSocket) {
    this.ws = ws
    ws.on('message', (raw) => this.messages.push(JSON.parse(String(raw)) as Message))
    ws.on('close', (code) => (this.closed = code))
    ws.on('error', () => {})
  }

  /** Join as `person`. `composes`: the editor's join, which composes frames itself, this package's part included
   *  (sent sources); without it, a client that does not (a native app), sent frames composed. */
  static async join(person: Person, canvasId: string, composes: boolean): Promise<Room> {
    const ws = new WebSocket(`ws://localhost:${person.doop.port}/ws`, { headers: { Cookie: person.cookie() } })
    const room = new Room(ws)
    ws.on('open', () =>
      ws.send(
        JSON.stringify({
          type: 'join',
          canvasId,
          clientId: `l10n-${Math.random()}`,
          name: 'tester',
          kind: 'user',
          ...(composes ? { pagesOnDemand: true, composesFrames: true, composesIntegrations: ['l10n'] } : {}),
        }),
      ),
    )
    await room.next((message) => message.type === 'init')
    return room
  }

  /** The first message from `from` on that matches, waited for. */
  async next(match: (message: Message) => boolean, from = 0, timeout = 8000): Promise<Message> {
    const deadline = Date.now() + timeout
    for (;;) {
      if (this.closed !== null) throw new Error(`room closed with ${this.closed}`)
      const found = this.messages.slice(from).find(match)
      if (found) return found
      if (Date.now() > deadline) throw new Error(`no matching room message: ${String(match)}`)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }

  close(): void {
    this.ws.close()
  }
}

/** `check` retried until it stops throwing, or its last error after `timeout`. */
export async function eventually<T>(check: () => Promise<T>, timeout = 8000): Promise<T> {
  const deadline = Date.now() + timeout
  for (;;) {
    try {
      return await check()
    } catch (error) {
      if (Date.now() > deadline) throw error
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}
