// Builds the layout audit's page (the app's own shell) and runs it in a hidden Electron window (main.ts).
// From the repo root or apps/desktop: node apps/desktop/scripts/layout-audit/run.mjs [--shots <folder>]
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = dirname(fileURLToPath(import.meta.url))
const desktop = resolve(here, '..', '..')
const out = join(desktop, 'out', 'layout-audit')
mkdirSync(out, { recursive: true })

await build({
  entryPoints: [join(here, 'study-entry.tsx')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.woff2': 'dataurl' },
  outfile: join(out, 'study.js'),
  logLevel: 'warning'
})
await build({ entryPoints: [join(here, 'main.ts')], bundle: true, platform: 'node', external: ['electron'], outfile: join(out, 'main.cjs'), logLevel: 'warning' })
writeFileSync(join(out, 'study.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="study.css"></head><body><div id="root"></div><script src="study.js"></script></body></html>\n')

const require = createRequire(import.meta.url)
const electron = require('electron')
if (typeof electron !== 'string' || !existsSync(electron)) throw new Error('layout audit: the Electron binary was not found')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const run = spawnSync(electron, [join(out, 'main.cjs'), ...process.argv.slice(2)], { stdio: 'inherit', env })
process.exit(run.status ?? 1)
