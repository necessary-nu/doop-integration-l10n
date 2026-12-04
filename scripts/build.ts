import { build } from 'esbuild'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The package folder Doop mounts, `dist/l10n/`: manifest.json (without `$schema`, which points into this repo's
 * node_modules), server.js with every dependency bundled (Doop's libraries come through `doop`), client.js with the
 * four imports the editor page's import map resolves left out, client.css, and the drizzle-kit migrations.
 *
 * The manifest's `apiVersion` is the Doop the package was built for: the version of the `@doop-design/integration-api`
 * types installed, which the build reads, so the two never differ.
 */

const root = path.join(import.meta.dirname, '..')
const out = path.join(root, 'dist', 'l10n')

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

const { $schema: _schema, ...manifest } = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8')) as Record<
  string,
  unknown
>
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }
if (manifest.version !== version) throw new Error(`manifest.json is ${manifest.version}, package.json ${version}`)
const types = fileURLToPath(import.meta.resolve('@doop-design/integration-api/package.json'))
const { version: apiVersion } = JSON.parse(readFileSync(types, 'utf8')) as { version: string }
if (manifest.apiVersion !== apiVersion)
  throw new Error(`manifest.json's apiVersion is ${manifest.apiVersion}, the types installed are Doop ${apiVersion}'s`)
writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

await Promise.all([
  build({
    entryPoints: [path.join(root, 'src', 'server.ts')],
    outfile: path.join(out, 'server.js'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node26',
    legalComments: 'none',
    logLevel: 'warning',
  }),
  build({
    entryPoints: [path.join(root, 'src', 'client.tsx')],
    outfile: path.join(out, 'client.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    minify: true,
    legalComments: 'none',
    external: ['react', 'react/jsx-runtime', 'react-dom', '@doop-design/integration-api'],
    logLevel: 'warning',
  }),
])

cpSync(path.join(root, 'src', 'client.css'), path.join(out, 'client.css'))
cpSync(path.join(root, 'migrations'), path.join(out, 'migrations'), { recursive: true })
console.log(`built ${path.relative(root, out)}`)
