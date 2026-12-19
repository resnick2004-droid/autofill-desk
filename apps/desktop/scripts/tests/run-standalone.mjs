/**
 * Runs every test file in this folder that is a standalone script (runs its checks when loaded and
 * exits non-zero on a failure) instead of a suite imported by suites.ts or test-autofill.ts.
 *
 * Why it exists: 17 such files, the click-gate audit in walk-safety.test.ts among them, were in no
 * npm script, so `npm run check` and CI never ran them. A new `*.test.ts` is now always run by one
 * of the two runners: list it in suites.ts, or leave it standalone and this picks it up.
 *
 * Called at the end of `npm run test:autofill`. Each file is bundled to
 * apps/desktop/out/standalone-tests/ (two folders below apps/desktop, which the files that resolve
 * paths from __dirname rely on) and run with plain node from the repo root.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// A named-suite run (AUTOFILL_TEST_SUITES, see tests/select-suites.ts) runs only those suites.
if (process.env.AUTOFILL_TEST_SUITES?.trim()) {
  console.log('Standalone tests skipped: AUTOFILL_TEST_SUITES names suites only.')
  process.exit(0)
}

const testsDir = dirname(fileURLToPath(import.meta.url))
const desktopDir = resolve(testsDir, '../..')
const repoRoot = resolve(desktopDir, '../..')
const outDir = join(desktopDir, 'out', 'standalone-tests')

const suiteRunners = readFileSync(join(testsDir, 'suites.ts'), 'utf8') + readFileSync(join(desktopDir, 'scripts', 'test-autofill.ts'), 'utf8')
const standalone = readdirSync(testsDir)
  .filter((f) => f.endsWith('.test.ts'))
  .map((f) => f.slice(0, -'.ts'.length))
  .filter((name) => !suiteRunners.includes(`/${name}'`))
  .sort()

rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const failed = []
for (const name of standalone) {
  const outfile = join(outDir, `${name}.cjs`)
  try {
    await build({ entryPoints: [join(testsDir, `${name}.ts`)], bundle: true, platform: 'node', external: ['electron'], outfile, logLevel: 'silent' })
  } catch (error) {
    failed.push(name)
    console.error(`✗ ${name}: does not build\n${error instanceof Error ? error.message : String(error)}`)
    continue
  }
  const run = spawnSync(process.execPath, [outfile], { cwd: repoRoot, env, encoding: 'utf8' })
  const output = `${run.stdout || ''}${run.stderr || ''}`.trim()
  if (run.status !== 0) {
    failed.push(name)
    console.error(`✗ ${name}: exit ${run.status}\n${output}`)
  } else if (!output) {
    // A file that prints nothing ran no checks here: it is a suite nobody imports.
    failed.push(name)
    console.error(`✗ ${name}: ran no checks. Import its suite in suites.ts, or make it run its checks when loaded.`)
  } else {
    console.log(`  ✓ ${name}`)
  }
}

if (failed.length > 0) {
  console.error(`\n✗ Standalone tests failed: ${failed.join(', ')}`)
  process.exit(1)
}
console.log(`✓ Standalone tests passed (${standalone.length} files)`)
