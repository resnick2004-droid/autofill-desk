/**
 * Compiles the in-page script package (apps/desktop/page-scripts/src) to the strings the browser
 * transports execute, written to ONE checked-in module:
 * apps/desktop/electron/services/autofill/browser/page-bundle.generated.ts.
 *
 * Every file in page-scripts/src/entries/ is an entry. Each is bundled by esbuild (no new
 * dependency: the same esbuild every npm script here uses) to a self-contained IIFE, target ES2017,
 * ASCII only, minified, and emitted as `PAGE_<NAME>`: ONE JavaScript expression that evaluates to
 * the entry module's exports object. A caller runs it as `<expr>.run(<JSON args>)` (or binds the
 * exported helpers), so what reaches the page is still a single expression; nothing leaks a global.
 *
 *   node apps/desktop/scripts/page-scripts/build.mjs           write the module (only when it changed)
 *   node apps/desktop/scripts/page-scripts/build.mjs --check   fail when the module does not match the sources
 *
 * `npm run build:page-scripts` writes; `npm run dev` writes before launching; the gate runners
 * (test:autofill, test:transport, corpus:replay, quality:replay, bench:models) and the desktop
 * build (build:desktop, eval, sim:student, package:*) check, so the module cannot go stale silently.
 */
import { build } from 'esbuild'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const desktop = resolve(here, '..', '..')
const pkg = join(desktop, 'page-scripts')
const entriesDir = join(pkg, 'src', 'entries')
const OUT = join(desktop, 'electron', 'services', 'autofill', 'browser', 'page-bundle.generated.ts')
const OUT_REL = 'apps/desktop/electron/services/autofill/browser/page-bundle.generated.ts'
const GLOBAL = '__afPageModule'

const check = process.argv.includes('--check')

function constName(file) {
  return 'PAGE_' + file.replace(/\.ts$/, '').replace(/[^a-zA-Z0-9]+/g, '_').toUpperCase()
}

async function compile(file) {
  const result = await build({
    entryPoints: [join(entriesDir, file)],
    absWorkingDir: desktop,
    tsconfig: join(pkg, 'tsconfig.json'),
    bundle: true,
    write: false,
    format: 'iife',
    globalName: GLOBAL,
    platform: 'browser',
    target: 'es2017',
    charset: 'ascii',
    legalComments: 'none',
    minify: true,
    logLevel: 'silent'
  })
  const code = result.outputFiles[0].text
  const prefix = `var ${GLOBAL}=`
  if (!code.startsWith(prefix)) throw new Error(`${file}: unexpected esbuild output (no "${prefix}" prefix)`)
  const expr = code.slice(prefix.length).replace(/;\s*$/, '')
  // One expression, nothing else: it must parse as the operand of `return (…)`
  try {
    new Function(`return (${expr});`)
  } catch (e) {
    throw new Error(`${file}: compiled output is not a single expression (${e.message})`)
  }
  return `(${expr})`
}

const entries = readdirSync(entriesDir)
  .filter((f) => f.endsWith('.ts'))
  .sort()

let body = `// GENERATED FILE - do not edit. Source: apps/desktop/page-scripts/src (one constant per file in entries/).
// Regenerate with \`npm run build:page-scripts\`; the gate fails when this file does not match the sources.
// Each constant is ONE JavaScript expression evaluating to that entry module's exports object.
`
const sizes = []
for (const file of entries) {
  const expr = await compile(file)
  sizes.push(`${constName(file)} ${expr.length} chars`)
  body += `\n/** page-scripts/src/entries/${file} */\nexport const ${constName(file)}: string = ${JSON.stringify(expr)}\n`
}

const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : ''
if (check) {
  if (current !== body) {
    console.error(`${OUT_REL} is stale or missing: it does not match apps/desktop/page-scripts/src.`)
    console.error('Run `npm run build:page-scripts` and commit the result.')
    process.exit(1)
  }
  console.log(`page scripts up to date (${sizes.join(', ')})`)
} else {
  if (current !== body) writeFileSync(OUT, body)
  console.log(`${current !== body ? 'wrote' : 'unchanged'} ${OUT_REL} (${sizes.join(', ')})`)
}
