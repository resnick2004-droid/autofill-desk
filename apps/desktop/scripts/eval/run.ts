/**
 * `npm run eval` — the eval set, one command (docs/quality/process.md §0, roadmap R1).
 *
 * Launches the app as a child process in offline eval mode (isolated temp app data, mock browser
 * window that serves only saved pages, no MOCK_SOLVER, its own harness port), asks it to run every
 * case through the real per-assignment pipeline with a stand-in answer in place of the model, and
 * prints the report. Exit code is non-zero only when the run itself fails.
 *
 *   npm run eval                          the private set (app data/eval-set → app data/eval-runs)
 *   npm run eval -- --case <part-of-id>   only matching cases (repeatable)
 *   npm run eval -- --root <dir> --runs <dir>
 *   npm run eval -- --record[=requirements,material-reader]
 *                                          record helper answers once with the app's own key
 *                                          (bare --record = requirements, stated-format; a call with
 *                                          a saved answer is replayed, only the others reach the
 *                                          model); answers stay stand-ins
 *   npm run eval -- --synthetic           the invented cases in a temp folder (regression guard);
 *                                          the temp folder (set + run) is deleted afterwards unless
 *                                          --keep is given (with --runs, only the set is deleted)
 *   npm run eval -- --messy               answer calls get the messy-format stand-in (markdown, lists,
 *                                          curly quotes, dash, accent, LaTeX, link; eval/messy-format.ts)
 *                                          and delivery adds the formatting checks. Combines with
 *                                          --synthetic and --case; replay only (refused with --record:
 *                                          the same cassette serves both modes, record in plain mode)
 *   npm run eval -- --type-on-saving-pages
 *                                          the app types into SAVED pages that save while typing (in the
 *                                          product it prepares a file there), so delivery is measured on
 *                                          the page: each part in its own control, read back. The report
 *                                          opens with a warning; not the standing measure. Replay only;
 *                                          the app refuses it unless eval mode, isolated app data and the
 *                                          sealed network hold (eval/saving-page-typing.ts)
 *   npm run eval -- --record-study        study cases (<root>/_study) only: a writer request the cassette
 *                                          lacks goes to the model with GEMINI_API_KEY (the owner's own
 *                                          key) and its answer is saved in the case's cassette.json
 *
 *   npm run eval -- --real-ai --case <id> [--strong-baseline]
 *                                          one saved real assignment, replayed offline (zero portal
 *                                          requests) with the REAL writer model on the key saved in the
 *                                          app (free tier) in place of the stand-in answer, plus the
 *                                          copy-paste baseline (the assignment text as shown, same model;
 *                                          --strong-baseline adds the strongest free model). Drafts,
 *                                          files, scorecard (with time to ready) and request counts go to
 *                                          <runs>/<run-id>/<case>/ and <case>/real-ai/. At the free tier's
 *                                          daily limit it stops cleanly; run the same command the next
 *                                          day and finished answers are reused (<runs>/real-ai/<case>/
 *                                          ledger.json), never asked again. Refused without the key.
 *
 * The study eval (eval/study-eval.ts) runs first, in this process, with the writer's answers replayed
 * from each case's cassette: no model call, no app window. --case also filters it by id.
 *
 * Output carries case ids, counts and short labels only — never page text, student text, keys or
 * URL query strings. The app's own log goes to <runs>/<run-id>/app.log (private).
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { appendFileSync, chmodSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { formatEvalReport } from '../../electron/services/autofill/eval/report'
import type { EvalSummary, LlmCallPurpose } from '../../electron/services/autofill/eval/types'
import { writeSyntheticSet } from './synthetic-set'
import { writeSyntheticStudy } from './synthetic-study'
import { routeStructuredJson } from '../../electron/services/autofill/llm-router'
import { formatStudyReport, loadStudyCases, STUDY_CASES_DIR, summarizeStudy, type StudyCaseResult } from '../../electron/services/autofill/eval/study-eval'
import { runStudyCase } from '../../electron/services/autofill/eval/study-run'

const PORT = Number(process.env.EVAL_HARNESS_PORT || 17931)
const BASE = `http://127.0.0.1:${PORT}`
const APP_DATA = join(homedir(), 'Library', 'Application Support', '@copilot', 'desktop')
/** Bare `--record`: the purposes the tap records by default (eval/llm-tap.ts DEFAULT_RECORD_PURPOSES). */
const RECORD_DEFAULT: LlmCallPurpose[] = ['requirements', 'stated-format']
const RECORDABLE: LlmCallPurpose[] = ['requirements', 'stated-format', 'coverage-judge', 'navigation', 'ranking', 'material-reader', 'research', 'voice-polish', 'other']
const PLACEHOLDER_KEY = 'AIzaEVAL-placeholder-not-a-real-key'

interface Args {
  root?: string
  runs?: string
  cases: string[]
  record: LlmCallPurpose[] | null
  synthetic: boolean
  keep: boolean
  messy: boolean
  typeOnSavingPages: boolean
  recordStudy: boolean
  realAi: boolean
  strongBaseline: boolean
}

function parseArgs(argv: string[]): Args {
  const a: Args = { cases: [], record: null, synthetic: false, keep: false, messy: false, typeOnSavingPages: false, recordStudy: false, realAi: false, strongBaseline: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = (): string => {
      const v = argv[++i]
      if (!v) throw new Error(`${arg} needs a value`)
      return v
    }
    if (arg === '--root') a.root = resolve(next())
    else if (arg === '--runs') a.runs = resolve(next())
    else if (arg === '--case') a.cases.push(next())
    else if (arg === '--synthetic') a.synthetic = true
    else if (arg === '--keep') a.keep = true
    else if (arg === '--messy') a.messy = true
    else if (arg === '--type-on-saving-pages') a.typeOnSavingPages = true
    else if (arg === '--record-study') a.recordStudy = true
    else if (arg === '--real-ai') a.realAi = true
    else if (arg === '--strong-baseline') a.strongBaseline = true
    else if (arg === '--record') a.record = [...RECORD_DEFAULT]
    else if (arg.startsWith('--record=')) {
      const list = arg.slice('--record='.length).split(',').map((s) => s.trim()).filter(Boolean)
      const bad = list.filter((p) => !RECORDABLE.includes(p as LlmCallPurpose))
      if (bad.length) throw new Error(`--record: unknown purpose(s) ${bad.join(', ')} (one of ${RECORDABLE.join(', ')})`)
      a.record = list.length ? (list as LlmCallPurpose[]) : [...RECORD_DEFAULT]
    } else throw new Error(`unknown argument ${arg}`)
  }
  if (a.messy && a.record) throw new Error('--messy runs in replay only: record helper answers without it')
  if (a.typeOnSavingPages && a.record) throw new Error('--type-on-saving-pages runs in replay only: record helper answers without it')
  if (a.strongBaseline && !a.realAi) throw new Error('--strong-baseline goes with --real-ai')
  if (a.realAi) {
    if (process.env.AUTOFILL_EVAL_HANDOFF_DIR ? a.cases.length < 1 : a.cases.length !== 1) throw new Error('--real-ai runs one named saved case: give exactly one --case <id>')
    if (a.record || a.messy || a.typeOnSavingPages || a.recordStudy || a.synthetic) throw new Error('--real-ai runs alone: not with --record, --messy, --type-on-saving-pages, --record-study or --synthetic')
  }
  return a
}

/** Runs the study cases of the set (replay, or record with the owner's own key); prints their report. */
async function runStudyEval(root: string, args: Args): Promise<StudyCaseResult[]> {
  const { cases, problems } = loadStudyCases(root, args.cases, { recording: args.recordStudy })
  for (const p of problems) console.log(`[eval] study set problem: ${p}`)
  if (cases.length === 0) {
    console.log('[eval] no study cases (<root>/_study)')
    return []
  }
  const key = process.env.GEMINI_API_KEY || ''
  if (args.recordStudy && !key) throw new Error('--record-study needs GEMINI_API_KEY (your own key)')
  const ctl = new AbortController()
  // A model call that fails is kept as a short reason beside the cases: the run goes on without its answer
  const live = args.recordStudy
    ? (req: Parameters<typeof routeStructuredJson>[0]) =>
        routeStructuredJson({ ...req, apiKey: key, endpointOverride: undefined, signal: ctl.signal }).catch((e: unknown) => {
          appendFileSync(join(root, 'study-record.log'), `${String(e instanceof Error ? e.message : e).replace(/AIza\S+/g, '').slice(0, 300)}\n`)
          throw e
        })
    : undefined
  const results: StudyCaseResult[] = []
  for (const { case: c, cassette } of cases) {
    console.log(`[eval] study ${results.length + 1}/${cases.length} — ${c.id}`)
    const run = await runStudyCase(c, cassette, { live, signal: ctl.signal })
    results.push(run.result)
    if (args.recordStudy) {
      writeFileSync(join(root, STUDY_CASES_DIR, c.id, 'cassette.json'), JSON.stringify(run.cassette, null, 2), { mode: 0o600 })
      // What the run kept, in full, for the blind answer check and for choosing the sheet's concepts (private, next to the case)
      if (run.facts) writeFileSync(join(root, STUDY_CASES_DIR, c.id, 'recording.json'), JSON.stringify({ questions: run.facts.questions.map(({ sourceText: _text, ...q }) => ({ ...q, shown: run.facts?.handedIds?.includes(q.id) ?? false })), quizConcepts: run.facts.quizConcepts }, null, 2), { mode: 0o600 })
    }
  }
  console.log('')
  console.log(formatStudyReport(summarizeStudy(results)))
  console.log('')
  return results
}

function codeRev(): string {
  try {
    const rev = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
    const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim().length > 0
    return `${rev}${dirty ? '+dirty' : ''}`
  } catch {
    return 'unknown'
  }
}

async function harness<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000)
  })
  return (await res.json()) as T
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function portInUse(): Promise<boolean> {
  try {
    await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(1500) })
    return true
  } catch {
    return false
  }
}

function launchApp(userData: string, logPath: string): ChildProcess {
  const electronBin = resolve(process.cwd(), 'node_modules/.bin/electron')
  const appDir = resolve(process.cwd(), 'apps/desktop')
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'MOCK_SOLVER', 'BACKUP_API_KEY', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ELECTRON_RENDERER_URL']) delete env[k]
  Object.assign(env, {
    AUTOFILL_EVAL: '1',
    MOCK_BROWSER: '1',
    MOCK_BROWSER_HEADLESS: '1',
    DEV_HARNESS: '1',
    DEV_HARNESS_PORT: String(PORT),
    AUTOFILL_DEV_USER_DATA: userData,
    // Anything written outside a case's own out folder lands in the temp profile, never in Documents
    AUTOFILL_DELIVERABLES_DIR: join(userData, 'deliverables'),
    // Scanned readings recognised once are reused by later runs (private folder, never in the repo)
    AUTOFILL_OCR_CACHE_DIR: process.env.AUTOFILL_OCR_CACHE_DIR || join(APP_DATA, 'eval-ocr-cache'),
    // Placeholder so the app takes its normal keyed path; the model tap answers before any call
    GEMINI_API_KEY: PLACEHOLDER_KEY
  })
  const log = createWriteStream(logPath, { flags: 'a', mode: 0o600 })
  log.on('open', () => {
    try {
      chmodSync(logPath, 0o600)
    } catch {
      // created with 0600 above
    }
  })
  const child = spawn(electronBin, [appDir], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout?.pipe(log)
  child.stderr?.pipe(log)
  return child
}

interface Status {
  ok: boolean
  running: boolean
  runId?: string
  runDir?: string
  total: number
  done: number
  current?: string
  summaryPath?: string
  error?: string
  problems: string[]
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2))
  let tempSet: string | null = null
  let root = args.root ?? join(APP_DATA, 'eval-set')
  let runs = args.runs ?? join(APP_DATA, 'eval-runs')
  if (args.synthetic) {
    tempSet = mkdtempSync(join(tmpdir(), 'af-eval-synthetic-'))
    root = join(tempSet, 'eval-set')
    const ids = writeSyntheticSet(root)
    runs = args.runs ?? join(tempSet, 'eval-runs')
    ids.push(await writeSyntheticStudy(root))
    console.log(`[eval] synthetic set: ${ids.length} case(s)`)
  }
  if (!existsSync(root)) {
    console.error('[eval] eval set folder not found (use --root or --synthetic)')
    return 1
  }
  try {
    if (!args.realAi) await runStudyEval(root, args)
  } catch (err) {
    console.error(`[eval] study run error: ${err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200)}`)
    return 1
  }
  if (args.recordStudy) return 0
  if (await portInUse()) {
    console.error(`[eval] port ${PORT} already answers — another app instance is running there; stop it or set EVAL_HARNESS_PORT`)
    return 1
  }
  const runId = new Date().toISOString().replace(/[:.]/g, '-')
  mkdirSync(join(runs, runId), { recursive: true, mode: 0o700 })
  chmodSync(join(runs, runId), 0o700)
  const userData = mkdtempSync(join(tmpdir(), 'af-eval-app-'))
  const child = launchApp(userData, join(runs, runId, 'app.log'))
  let exited = false
  child.on('exit', () => {
    exited = true
  })
  const started = Date.now()
  try {
    // Wait for the harness
    for (;;) {
      if (exited) throw new Error('the app exited during start-up (see app.log in the run folder)')
      if (Date.now() - started > 60_000) throw new Error('the app did not start within 60 s')
      try {
        const h = await harness<{ ok: boolean }>('GET', '/health')
        if (h.ok) break
      } catch {
        // not up yet
      }
      await sleep(400)
    }
    const startRes = await harness<{ ok: boolean; runId?: string; error?: string }>('POST', '/eval/run', {
      root,
      runsRoot: runs,
      ids: args.cases,
      llmMode: args.realAi ? 'real-ai' : args.record ? 'record' : 'replay',
      ...(args.strongBaseline ? { strongBaseline: true } : {}),
      recordPurposes: args.record ?? undefined,
      runId,
      codeRev: codeRev(),
      ...(args.messy ? { standInStyle: 'messy' } : {}),
      ...(args.typeOnSavingPages ? { typeOnSavingPages: true } : {})
    })
    if (!startRes.ok) throw new Error(startRes.error || 'the app refused the run')
    let last = ''
    let status: Status | null = null
    for (;;) {
      if (exited) throw new Error('the app exited during the run (see app.log in the run folder)')
      await sleep(1000)
      status = await harness<Status>('GET', '/eval/status').catch(() => null)
      if (!status) continue
      const line = status.current ? `[eval] ${status.done}/${status.total} — ${status.current}` : ''
      if (line && line !== last) {
        console.log(line)
        last = line
      }
      if (!status.running) break
    }
    for (const p of status?.problems ?? []) console.log(`[eval] set problem: ${p}`)
    if (status?.error) throw new Error(status.error)
    if (!status?.summaryPath || !existsSync(status.summaryPath)) throw new Error('no summary was written')
    const summary = JSON.parse(readFileSync(status.summaryPath, 'utf8')) as EvalSummary
    console.log('')
    console.log(formatEvalReport(summary))
    console.log('')
    if (args.realAi && status.runDir) {
      for (const r of summary.results) {
        const card = join(status.runDir, r.caseId, 'real-ai', 'scorecard.txt')
        if (existsSync(card)) console.log(readFileSync(card, 'utf8'))
      }
    }
    console.log(`[eval] run folder: ${status.runDir} (${Math.round((Date.now() - started) / 1000)} s)`)
    return 0
  } catch (err) {
    console.error(`[eval] run error: ${err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200)}`)
    return 1
  } finally {
    if (!exited) {
      child.kill('SIGTERM')
      for (let i = 0; i < 30 && !exited; i++) await sleep(100)
      if (!exited) child.kill('SIGKILL')
    }
    rmSync(userData, { recursive: true, force: true })
    // Synthetic set: invented pages only, but temp folders shouldn't pile up. Kept with --keep; with
    // --runs (outside the temp folder) the run folder survives and only the set goes.
    if (tempSet) {
      if (args.keep) console.log(`[eval] synthetic set kept: ${tempSet}`)
      else {
        rmSync(tempSet, { recursive: true, force: true })
        console.log(`[eval] synthetic temp folder removed${args.runs ? '' : ' (use --keep to keep the run folder)'}`)
      }
    }
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`[eval] run error: ${err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200)}`)
    process.exit(1)
  }
)
