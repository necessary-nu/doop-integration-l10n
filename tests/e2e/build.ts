import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

/* The e2e project's global setup: the package is built once, as an operator would get it, before any server
   mounts it. Doop refuses to run its tests on another Node major, and so does this. */
export function setup(): void {
  const root = path.join(import.meta.dirname, '..', '..')
  const wanted = readFileSync(path.join(root, '.node-version'), 'utf8').trim().split('.')[0]
  if (process.versions.node.split('.')[0] !== wanted)
    throw new Error(`these tests run on Node ${wanted} (.node-version), not ${process.versions.node}`)
  const built = spawnSync(process.execPath, [path.join(root, 'scripts', 'build.ts')], { stdio: 'inherit' })
  if (built.status !== 0) throw new Error('the package did not build')
}
