import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { setup as buildPackage } from '../e2e/build.ts'
import { DOOP_DIR } from '../e2e/doop.ts'

/* The browser project's global setup: the package built as an operator gets it, and Doop's client built in its
   checkout (`bun run build`), which the production server serves. `L10N_DOOP_BUILT=1` keeps the client already
   built there. */
export function setup(): void {
  buildPackage()
  if (process.env.L10N_DOOP_BUILT) return
  const built = spawnSync('bun', ['run', 'build'], { cwd: DOOP_DIR, stdio: ['ignore', 'ignore', 'inherit'] })
  if (built.status !== 0) throw new Error(`Doop's client did not build in ${path.resolve(DOOP_DIR)}`)
}
