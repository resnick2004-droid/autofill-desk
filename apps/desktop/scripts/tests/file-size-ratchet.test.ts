/**
 * File-size ratchet: product source files do not quietly turn into monoliths.
 *
 * AGENTS.md asks for a refactor alert on files past ~800 lines. As prose that fired on almost every
 * task (39 files were already past it on 2026-12-17), so it is enforced here instead:
 *   - a file NOT in file-size-baseline.json may not pass LIMIT lines: split it before it lands;
 *   - a file in the baseline (already oversized that day) may grow by at most HEADROOM lines over
 *     its recorded size: past that, extract a focused module first.
 * Shrinking is always fine. Raising a recorded size, or adding a file to the baseline, is the
 * owner's call, never a way to get the gate green.
 *
 * Covers product code only (electron/, src/, page-scripts/src/). Tests, eval sets and mock portals
 * under scripts/ grow with every regression case and are left out, as are generated files.
 *
 * Rewrite the baseline (owner-approved only): UPDATE_FILE_SIZE_BASELINE=1 npm run test:standalone
 * Standalone script: run by scripts/tests/run-standalone.mjs.
 */
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const LIMIT = 800
const HEADROOM = 200
const ROOTS = ['electron', 'src', 'page-scripts/src']

const desktopDir = [join(process.cwd(), 'apps/desktop'), process.cwd()].find((d) => existsSync(join(d, 'electron/services/autofill/controller.ts')))
assert.ok(desktopDir, 'apps/desktop found from the repo root or the desktop workspace')
const baselinePath = join(desktopDir as string, 'scripts/tests/file-size-baseline.json')

function sourceFiles(dir: string): string[] {
  const found: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      if (name !== 'node_modules') found.push(...sourceFiles(full))
    } else if (/\.tsx?$/.test(name) && !/\.generated\.ts$|\.d\.ts$/.test(name)) {
      found.push(full)
    }
  }
  return found
}

function lineCount(file: string): number {
  const text = readFileSync(file, 'utf8')
  if (!text) return 0
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
}

const sizes = new Map<string, number>()
for (const root of ROOTS) {
  for (const file of sourceFiles(join(desktopDir as string, root))) {
    sizes.set(relative(desktopDir as string, file).split('\\').join('/'), lineCount(file))
  }
}

if (process.env.UPDATE_FILE_SIZE_BASELINE === '1') {
  const oversized = [...sizes].filter(([, lines]) => lines > LIMIT).sort(([a], [b]) => a.localeCompare(b))
  writeFileSync(baselinePath, `${JSON.stringify(Object.fromEntries(oversized), null, 2)}\n`)
  console.log(`file-size-ratchet.test.ts: baseline rewritten (${oversized.length} files over ${LIMIT} lines)`)
} else {
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Record<string, number>
  const problems: string[] = []
  for (const [file, lines] of sizes) {
    const recorded = baseline[file]
    if (recorded === undefined) {
      if (lines > LIMIT) problems.push(`${file}: ${lines} lines. A file may not pass ${LIMIT}; split it into focused modules.`)
    } else if (lines > recorded + HEADROOM) {
      problems.push(`${file}: ${lines} lines, recorded at ${recorded} (+${HEADROOM} allowed). Extract a focused module before adding more here.`)
    }
  }
  assert.deepEqual(problems, [], `File-size ratchet (scripts/tests/file-size-baseline.json):\n${problems.join('\n')}`)
  const gone = Object.keys(baseline).filter((file) => (sizes.get(file) ?? 0) <= LIMIT)
  console.log('file-size-ratchet.test.ts')
  console.log(`  ok - no new file over ${LIMIT} lines; none of the ${Object.keys(baseline).length} recorded files grew more than ${HEADROOM}`)
  if (gone.length > 0) console.log(`  note - now at or under ${LIMIT} lines, can leave the baseline: ${gone.join(', ')}`)
  console.log('PASS (1 check)')
}
