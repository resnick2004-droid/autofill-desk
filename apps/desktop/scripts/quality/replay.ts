/**
 * Offline case replay: every case file → one scorecard per case, zero API calls, zero portal contact.
 *
 *   npm run quality:replay                  # private cases (app data) + the repo's synthetic cases
 *   npm run quality:replay -- econ320       # only cases whose id contains "econ320"
 *   npm run quality:replay -- --simulate-bug=todo-as-form       # replay with a known past bug put back
 *   npm run quality:replay -- --simulate-bug=skip-linked-docs   # (proves the scorecard catches it)
 *
 * Private cases: ~/Library/Application Support/@copilot/desktop/quality-cases/<id>.json, pages from
 * the private corpus next to it (never committed). Exit code 1 when any stage FAILS.
 */
import { app } from 'electron'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { validateQualityCase } from '../../electron/services/autofill/quality/case-file'
import { formatScorecardTable, type TaskScorecard } from '../../electron/services/autofill/quality/scorecard'
import { createOfflineReplayWindow, replayCase, type CorpusPage, type ReplayOverrides } from './case-replay'
import { SYNTHETIC_CASES } from './synthetic-cases'

const appData = join(homedir(), 'Library', 'Application Support', '@copilot', 'desktop')
const casesDir = join(appData, 'quality-cases')
const corpusDir = join(appData, 'page-corpus')

function readCorpusPage(name: string): CorpusPage | null {
  const file = join(corpusDir, name)
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as CorpusPage
  } catch {
    return null
  }
}

/** Past bugs (2026-12-10) the replay can put back, to show the scorecard line that catches each. */
const SIMULATED_BUGS: Record<string, ReplayOverrides> = {
  // Bug 1: to-do list checkboxes treated as a form (self-tracking controls not removed)
  'todo-as-form': { strip: (snap) => snap },
  // Bug 4: the linked instructions document was not followed from the page that links it
  'skip-linked-docs': { pickLinkedDocs: () => [] }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  const filter = args.find((a) => !a.startsWith('-') && !a.endsWith('.cjs'))
  const bug = args.find((a) => a.startsWith('--simulate-bug='))?.split('=')[1]
  if (bug && !SIMULATED_BUGS[bug]) {
    console.log(`unknown --simulate-bug "${bug}" (known: ${Object.keys(SIMULATED_BUGS).join(', ')})`)
    return 2
  }
  const overrides = bug ? SIMULATED_BUGS[bug] : undefined
  if (bug) console.log(`Simulating past bug "${bug}" — FAIL lines below are expected.`)
  const win = createOfflineReplayWindow()
  const cards: TaskScorecard[] = []
  let failed = 0
  try {
    const privateFiles = existsSync(casesDir) ? readdirSync(casesDir).filter((f) => f.endsWith('.json')).sort() : []
    if (!privateFiles.length) console.log(`(no private cases in ${casesDir})`)
    for (const f of privateFiles) {
      let raw: unknown
      try {
        raw = JSON.parse(readFileSync(join(casesDir, f), 'utf8'))
      } catch (e) {
        console.log(`\n✗ ${f}: not valid JSON (${e instanceof Error ? e.message : String(e)})`)
        failed++
        continue
      }
      const v = validateQualityCase(raw)
      if (!v.ok) {
        console.log(`\n✗ ${f}: invalid case file\n${v.errors.map((e) => `    - ${e}`).join('\n')}`)
        failed++
        continue
      }
      if (filter && !v.value.id.includes(filter)) continue
      cards.push(await replayCase(win, v.value, readCorpusPage, { overrides }))
    }
    for (const sc of SYNTHETIC_CASES) {
      if (filter && !sc.case.id.includes(filter)) continue
      cards.push(await replayCase(win, sc.case, (n) => sc.pages[n] ?? null, { blueprint: sc.blueprint, evidence: 'unit', overrides }))
    }
  } finally {
    win.destroy()
  }
  for (const card of cards) {
    console.log(`\n${formatScorecardTable(card, 220)}`)
    if (card.verdict === 'fail') failed++
  }
  console.log(`\n${cards.length} case(s) replayed — ${failed ? `${failed} with a FAIL` : 'no FAIL'}`)
  return failed ? 1 : 0
}

app.dock?.hide() // macOS: a test run must never show a Dock icon or take focus
app.whenReady().then(
  () => main().then((code) => app.exit(code), (e: unknown) => {
    console.error(e)
    app.exit(1)
  }),
  () => app.exit(1)
)
app.on('window-all-closed', () => undefined)
