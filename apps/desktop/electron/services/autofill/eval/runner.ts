/**
 * Offline eval runner (docs/quality/process.md §0, roadmap R1). Runs the app's real per-assignment
 * pipeline — `AutoFillController.runMission()` on ONE Review First checklist item — on each case's
 * saved pages, with:
 *
 *   - the model tap (eval/llm-tap.ts): every model request recorded; answer calls get the fixed
 *     stand-in, helper calls the cassette or a neutral stand-in; nothing reaches a model in replay;
 *   - the item tab on a session that serves only the saved pages (eval/case-pages.ts) and every
 *     course lookup on a replay of them;
 *   - a click on a saved page whose effect was saved too (a reveal click that opened an editor,
 *     bench/course-capture.ts item acts) answered by loading the saved after-click state; when that
 *     control was picked live by the task chooser (`ItemAct.by`), the chooser's call is answered with
 *     a click on it (eval/llm-tap.ts `savedChooserClick`);
 *   - every file written into the run folder, never ~/Documents;
 *   - direct network use refused and counted (eval/network-guard.ts);
 *   - for a course-first case (`EvalCase.courseSnapshot`), every course-connector request answered
 *     from the saved course snapshot (eval/course-snapshot-fetch.ts), addresses it lacks counted.
 *
 * Guards live as long as the process (installed on the first run, never removed): the model tap, the
 * fetch guard, the gate / replay-write observers, the click interceptor and the output-folder and
 * course-browser overrides all dispatch to the CURRENT case, or — between cases, or for a run that
 * outlived its case — to a stray sink (neutral answers, a quarantine folder inside the temp app data,
 * a browser that opens nothing). A case that hits its time limit is stopped and waited for; if it
 * does not settle within STOP_SETTLE_BOUND_MS the rest of the run fails loudly (run error on every
 * remaining case) instead of scoring cases next to a run still going.
 *
 * Deliberate differences from a student's real run (they make cases comparable, not realistic):
 *   1. The temp app data holds no student profile and no writing-voice samples: the writer gets the
 *      app's defaults, so a voice change can't move a score.
 *   2. The course map is seeded with the case's course name and course URL only (no portal scan, no
 *      saved course material, no campus memory): every course lookup starts cold, as on a first run.
 *
 * Writes <runs>/<run-id>/<case-id>/{package.json, delivery.json, result.json, out/} (plus
 * course-first.json for a course-first case) and <runs>/<run-id>/summary.json (folders 0700, files
 * 0600). Logs carry case ids and counts only — never page or student text; the not-captured and
 * snapshot-miss lines (paths, no query strings) go to the private app log. Started from the dev harness (`POST /eval/run`) in an app launched with AUTOFILL_EVAL=1
 * and an isolated temp app data folder (eval/eval-mode.ts).
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import type { PortalMissionItem, PortalMissionPlan } from '@copilot/shared'
import {
  buildDescribeNavControlScript,
  createReplayBrowser,
  normalizeCaptureUrl,
  type CourseCaptureStore,
  type ReplayMiss
} from '../bench/course-capture'
import { clearReplayServing, makeReplayWindow, setReplayServing, setReplayWriteObserver } from '../bench/replay-session'
import { AutoFillConfigStore } from '../config-store'
import { detectProviderFromKey, routeStructuredJson, setLlmInterceptor, type LlmJsonRequest, type LlmJsonResponse } from '../llm-router'
import { mockBrowser } from '../mock-browser'
import type { PortalFetch } from '../portal/course/course-source'
import type { GroundingBrowser } from '../portal/fallback/grounding-browser'
import { setClickGateObserver, type ClickGateDecision, type ControlDescription } from '../portal/safety/persist-gate'
import { withRateLimitPause } from '../rate-limit'
import { loadEvalSet } from './case-files'
import {
  actServing,
  chooserPickFromCapture,
  createEvalGroundingBrowser,
  evalItemSession,
  itemServingFromStore,
  loadCaseStore,
  setItemServing,
  type ActServing
} from './case-pages'
import type { CourseFirstReport, EvalControllerAccess, EvalOverrides } from './controller-access'
import { handInOfCapture, handInOfCase } from './case-hand-in'
import { createSnapshotPortalFetch, resolveCourseSnapshotDir } from './course-snapshot-fetch'
import {
  buildDeliveryResult,
  CONTROL_DUMP_SCRIPT,
  observeAfterRun,
  observeBeforeRun,
  parseControlDump,
  persistClickFrom,
  slotResolverFromDump,
  type PreRunObservation
} from './delivery-observe'
import { describeActState } from './act-probe'
import { classifyLlmCall, createEvalTap, DEFAULT_RECORD_PURPOSES, isFallbackLookupCall, type EvalTap } from './llm-tap'
import { installFetchGuard, MODEL_PROVIDER_HOSTS } from './network-guard'
import { taskStepElementIds } from '../portal-autopilot'
import { savingPageTypingAllowedNow, savingPageTypingStartProblem } from './saving-page-typing'
import { executionPolicy } from '../policy/execution-policy'
import { PauseClock, settleWithinActive } from './pause-clock'
import { buildCaseResult, errorDetail, summarize } from './report'
import {
  BASELINE_SYSTEM_INSTRUCTION,
  baselinePrompt,
  fairBaselinePrompt,
  instructionDocsFromPrompt,
  type InstructionDoc,
  baselineText,
  createRealWriter,
  DailyLimitReached,
  HandoffPending,
  realAiStartProblem,
  writeRealAiOutputs,
  type RealWriter
} from './real-ai'
import { neutralResponseText } from './stand-in'
import {
  EVAL_RUNS_DIR,
  EVAL_SET_DIR,
  type CapturedPackage,
  type CaseResult,
  type DeliveryResult,
  type EvalCase,
  type EvalLlmMode,
  type ExpectedSheet,
  type LlmCallPurpose,
  type LlmCassette,
  type StandInStyle
} from './types'

/** A case is stopped after this much working time (rate-limit pauses in record mode excluded). */
const CASE_TIMEOUT_MS = 240_000
/** The same for a real-AI replay: a real writer takes minutes per stage where the stand-in takes none. */
const REAL_AI_CASE_TIMEOUT_MS = 20 * 60_000
/** After a stop, how long a run may take to wind down before the rest of the eval run is failed. */
const STOP_SETTLE_BOUND_MS = 10 * 60_000
const PURPOSES: LlmCallPurpose[] = ['answer', 'requirements', 'stated-format', 'coverage-judge', 'navigation', 'ranking', 'material-reader', 'research', 'voice-polish', 'other']

export interface EvalRunRequest {
  /** Eval set folder. Default <userData>/eval-set. */
  root?: string
  /** Runs folder. Default <userData>/eval-runs. */
  runsRoot?: string
  /** Case ids, or parts of them, to run (default: all). */
  ids?: string[]
  llmMode?: EvalLlmMode
  /** Helper purposes recorded and replayed from the cassette (default: requirements). */
  recordPurposes?: LlmCallPurpose[]
  runId?: string
  /** Short git revision of the code that runs (the eval command passes it). */
  codeRev?: string
  /**
   * 'messy': answer calls get the messy-format stand-in (eval/messy-format.ts) and delivery adds the
   * formatting checks. Default 'plain'. Replay only: the same cassette serves both styles.
   */
  standInStyle?: StandInStyle
  /**
   * The eval option `--type-on-saving-pages` (eval/saving-page-typing.ts): the app types into a saved
   * page that saves while typing, so delivery is measured on the page. Refused unless eval mode, an
   * isolated app data folder and the sealed network all hold (replay only). Default off.
   */
  typeOnSavingPages?: boolean
  /** `--strong-baseline` (real-ai only): also send the baseline to the strongest free model. */
  strongBaseline?: boolean
}

export interface EvalRunStatus {
  running: boolean
  runId?: string
  runDir?: string
  total: number
  done: number
  current?: string
  summaryPath?: string
  error?: string
  /** Case-file problems (ids and field names only). */
  problems: string[]
}

let status: EvalRunStatus = { running: false, total: 0, done: 0, problems: [] }

export function getEvalStatus(): EvalRunStatus {
  return { ...status, problems: [...status.problems] }
}

const log = (msg: string): void => console.log(`[Eval] ${msg}`)

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Process-lifetime guards
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** What the guards dispatch to while a case runs. */
interface CaseHooks {
  caseId: string
  tap: EvalTap
  outDir: string
  groundingBrowser: GroundingBrowser
  allowModelHosts: boolean
  onGrounding(sources: Array<{ title: string; sourceKind: string }>): void
  onBlockedFetch(url: string): void
  onGate(c: ControlDescription, d: ClickGateDecision): void
  onReplayWrite(method: string, url: string): void
  onClick(elementId: string): Promise<{ label: string; url: string } | null>
  /** Course-first cases only: the saved course snapshot as the connector's fetch. */
  portalFetch?: PortalFetch
  onCourseFirst?(r: CourseFirstReport): void
  /** The case's saved pages hold an outline read of the course (`CaptureIndex.outline`). */
  outlineCaptured: boolean
  /** The run asked for `--type-on-saving-pages` (each call re-checks the option's conditions). */
  typeOnSavingPages: boolean
}

let current: CaseHooks | null = null
let guardsInstalled = false
/** Set when a stopped case never wound down: every later case is failed instead of run. */
let poisoned: string | null = null
const stray = { modelCalls: 0, fetches: 0, writes: 0 }
/** Rate-limit pause time of record-mode calls (the only real model calls an eval run makes). */
const pauseClock = new PauseClock()

/** A course browser that opens and reads nothing: what a run gets outside its case. */
const NO_BROWSER: GroundingBrowser = {
  open: async () => null,
  navigate: async () => null,
  read: async () => '',
  act: async () => '',
  fetchInTab: async () => '',
  fetchPublic: async () => ({ ok: false, mime: '', error: 'no eval case is running' }),
  close: async () => undefined,
  wait: async () => undefined
}

/** A connector fetch that answers nothing: what a run gets outside its case. */
const NO_PORTAL_FETCH: PortalFetch = {
  get: async () => {
    stray.fetches += 1
    return { ok: false, status: 0, mime: '', bytes: null, error: 'no eval case is running' }
  }
}

/** Installs every guard once, for the life of the process (never removed). */
function installLifetimeGuards(access: EvalControllerAccess): void {
  if (guardsInstalled) return
  guardsInstalled = true
  const strayOut = join(app.getPath('userData'), 'eval-stray-out')
  mkdirSync(strayOut, { recursive: true, mode: 0o700 })

  setLlmInterceptor(async (req) => {
    const c = current
    if (c) return c.tap.intercept(req)
    // A call outside any case (a run that outlived its case): neutral answer, never a model
    stray.modelCalls += 1
    const purpose = classifyLlmCall(req)
    log(`model call outside a case (${purpose}) — answered with a neutral stand-in`)
    return { text: purpose === 'answer' ? '{}' : neutralResponseText(req, purpose), provider: 'gemini', model: 'eval-stray', finishReason: 'STOP', usedBackup: false }
  })
  installFetchGuard({
    allowHosts: () => (current?.allowModelHosts || baselineOpen ? MODEL_PROVIDER_HOSTS : []),
    onBlocked: (url) => {
      if (current) current.onBlockedFetch(url)
      else stray.fetches += 1
    }
  })
  setClickGateObserver((ctl, d) => current?.onGate(ctl, d))
  setReplayWriteObserver((method, url) => {
    if (current) current.onReplayWrite(method, url)
    else stray.writes += 1
  })
  mockBrowser.setClickInterceptor((id) => (current ? current.onClick(id) : Promise.resolve(null)))
  const overrides: EvalOverrides = {
    get groundingBrowser() {
      return current?.groundingBrowser ?? NO_BROWSER
    },
    get outDir() {
      return current?.outDir ?? strayOut
    },
    onGrounding: (sources) => current?.onGrounding(sources),
    // Only a course-first case has a saved course to answer from; a case without one runs as before
    get portalFetch() {
      return current ? current.portalFetch : NO_PORTAL_FETCH
    },
    onCourseFirst: (r) => current?.onCourseFirst?.(r),
    // Saved pages are read as an outline only when they hold such a read
    get outlineCaptured() {
      return Boolean(current?.outlineCaptured)
    },
    // eval seam: only a case of a run that asked for it, and only while every condition holds
    typeOnSavingPages: () => Boolean(current?.typeOnSavingPages) && savingPageTypingAllowedNow()
  }
  access.setOverrides(overrides)
}

/** Starts a run in the background. One run at a time. */
export function startEvalRun(access: EvalControllerAccess, req: EvalRunRequest): { ok: boolean; runId?: string; error?: string } {
  if (status.running) return { ok: false, error: 'an eval run is already running' }
  if (poisoned) return { ok: false, error: `an earlier case never stopped (${poisoned}); restart the app` }
  const llmMode: EvalLlmMode = req.llmMode === 'record' || req.llmMode === 'real-ai' ? req.llmMode : 'replay'
  const standInStyle: StandInStyle = req.standInStyle === 'messy' ? 'messy' : 'plain'
  // A recording made in messy mode would key helper answers to messy text: record in plain mode only
  if (standInStyle === 'messy' && llmMode === 'record') return { ok: false, error: 'record helper answers without the messy stand-in (plain mode)' }
  const recordPurposes = (req.recordPurposes ?? []).filter((p) => PURPOSES.includes(p) && p !== 'answer')
  const runId = (req.runId && /^[A-Za-z0-9._-]{1,80}$/.test(req.runId) ? req.runId : null) ?? new Date().toISOString().replace(/[:.]/g, '-')
  const typeOnSavingPages = req.typeOnSavingPages === true
  // Typing into saved saving pages: replay only (record mode opens the model providers to the network)
  if (typeOnSavingPages && llmMode === 'record') return { ok: false, error: 'typing on saved saving pages runs in replay only (record helper answers without it)' }
  if (llmMode === 'real-ai') {
    const problem = realAiStartProblem({ ids: req.ids ?? [], hasKey: Boolean(makeLiveCall()), inHouse: Boolean(process.env.AUTOFILL_EVAL_HANDOFF_DIR), messy: standInStyle === 'messy', typeOnSavingPages })
    if (problem) return { ok: false, error: problem }
  }
  installLifetimeGuards(access)
  if (typeOnSavingPages) {
    const problem = savingPageTypingStartProblem()
    if (problem) return { ok: false, error: `typing on saved saving pages refused: ${problem}` }
  }
  status = { running: true, runId, total: 0, done: 0, problems: [] }
  void runAll(access, { ...req, llmMode, standInStyle, typeOnSavingPages, recordPurposes: recordPurposes.length ? recordPurposes : DEFAULT_RECORD_PURPOSES }, runId)
    .catch((err: unknown) => {
      status.error = errorDetail(err instanceof Error ? err.message : String(err))
    })
    .finally(() => {
      status.running = false
      status.current = undefined
    })
  return { ok: true, runId }
}

/**
 * Record mode only: the real model path with the student's own key, read from the real app config
 * through the app's config store. The key stays in this closure: never logged, printed or written.
 * Time spent waiting out a rate limit goes to `pauseClock` (not counted toward the case limit).
 */
function makeLiveCall(): ((req: LlmJsonRequest) => Promise<LlmJsonResponse>) | null {
  // In-house mode answers every request from the handoff folder; the writer never reaches a model
  if (process.env.AUTOFILL_EVAL_HANDOFF_DIR) return async () => { throw new Error('no live model in in-house mode') }
  const realConfig = join(app.getPath('appData'), app.getName(), 'config.json')
  // A key handed in for one run (Secrets) is used instead of the saved one; it is never printed or saved
  const key = process.env.AUTOFILL_EVAL_API_KEY?.trim() || new AutoFillConfigStore('', realConfig).getApiKey().key
  if (!key) return null
  // The app's arm ran on Gemini models: a baseline on another provider would not be the same model
  if (process.env.AUTOFILL_EVAL_API_KEY && detectProviderFromKey(key) !== 'gemini') {
    throw new Error(`the key handed in for this run belongs to ${detectProviderFromKey(key)}, not Gemini: the copy-paste arms would not run on the app's model`)
  }
  return async (req) => {
    let paused = false
    try {
      return await withRateLimitPause(
        () => {
          if (paused) {
            pauseClock.end()
            paused = false
          }
          return routeStructuredJson({ ...req, apiKey: key, backupApiKey: undefined })
        },
        req.signal ?? new AbortController().signal,
        {
          onWait: (sec) => {
            if (!paused) {
              pauseClock.begin()
              paused = true
              log(`rate limit — paused, resuming in ${Math.round(sec)} s`)
            }
          }
        }
      )
    } finally {
      if (paused) pauseClock.end()
    }
  }
}

async function runAll(
  access: EvalControllerAccess,
  req: EvalRunRequest & { llmMode: EvalLlmMode; recordPurposes: LlmCallPurpose[]; standInStyle: StandInStyle; typeOnSavingPages: boolean },
  runId: string
): Promise<void> {
  const userData = app.getPath('userData')
  const root = req.root || join(userData, EVAL_SET_DIR)
  const runsRoot = req.runsRoot || join(userData, EVAL_RUNS_DIR)
  const runDir = join(runsRoot, runId)
  mkdirSync(runDir, { recursive: true, mode: 0o700 })
  chmodSync(runDir, 0o700)
  status.runDir = runDir
  const startedAt = new Date().toISOString()
  const set = loadEvalSet(root)
  status.problems = set.problems.map((p) => p.slice(0, 120))
  const wanted = (req.ids ?? []).filter(Boolean)
  const cases = set.cases.filter((c) => wanted.length === 0 || wanted.some((w) => c.case.id.includes(w)))
  status.total = cases.length
  const live = req.llmMode === 'record' || req.llmMode === 'real-ai' ? makeLiveCall() : null
  if (req.llmMode === 'record' && !live) throw new Error('record mode needs the API key saved in the app (Settings → General)')
  if (req.llmMode === 'real-ai' && !live) throw new Error('the real-ai replay needs the API key saved in the app (Settings → General)')
  log(
    `run ${runId}: ${cases.length} case(s), ${req.llmMode}${req.llmMode === 'record' ? ` (${req.recordPurposes.join(', ')})` : ''}${req.standInStyle === 'messy' ? ', messy stand-in' : ''}${req.typeOnSavingPages ? ', TYPES INTO SAVED PAGES THAT SAVE WHILE TYPING' : ''}`
  )

  const results: CaseResult[] = []
  for (const { case: c, sheet } of cases) {
    status.current = c.id
    const caseOut = join(runDir, c.id)
    mkdirSync(caseOut, { recursive: true, mode: 0o700 })
    let result: CaseResult
    if (poisoned) {
      result = buildCaseResult({ evalCase: c, sheet, error: `not run: ${poisoned}`, ms: 0 })
      writeJson(join(caseOut, 'result.json'), result)
      log(`case ${c.id}: not run (an earlier case never stopped)`)
    } else {
      log(`case ${c.id}…`)
      result = await runOneCase(access, {
        evalCase: c,
        sheet,
        caseDir: join(root, c.id),
        // Case paths are relative to the app data folder that holds the set (the set's parent), not
        // this run's own isolated app data
        roots: { userData: dirname(root), setRoot: root, caseDir: join(root, c.id) },
        caseOut,
        llmMode: req.llmMode,
        recordPurposes: req.recordPurposes,
        standInStyle: req.standInStyle,
        typeOnSavingPages: req.typeOnSavingPages,
        live,
        // The ledger lives with the runs folder, not in one run: the next day's run reads it
        ...(req.llmMode === 'real-ai' && live
          ? {
              realAi: {
                writer: createRealWriter({ ledgerPath: join(runsRoot, REAL_AI_DIR, c.id, process.env.AUTOFILL_EVAL_HANDOFF_DIR ? `ledger-inhouse${process.env.AUTOFILL_EVAL_HANDOFF_TAG ? `-${process.env.AUTOFILL_EVAL_HANDOFF_TAG}` : ''}.json` : 'ledger.json'), caseId: c.id, call: live, onLog: log, ...(process.env.AUTOFILL_EVAL_HANDOFF_DIR ? { handoffDir: process.env.AUTOFILL_EVAL_HANDOFF_DIR } : {}) }),
                strongBaseline: req.strongBaseline === true
              }
            }
          : {})
      })
      log(`case ${c.id}: ${result.error ? 'run error' : `${result.failures.length} note(s)`} in ${(result.ms / 1000).toFixed(1)} s`)
    }
    lockDown(caseOut)
    results.push(result)
    status.done += 1
  }
  if (stray.modelCalls || stray.fetches || stray.writes) {
    log(`outside any case: ${stray.modelCalls} model call(s), ${stray.fetches} fetch(es), ${stray.writes} write request(s) — all refused or neutral`)
  }
  const summary = summarize(results, {
    runId,
    startedAt,
    codeRev: (req.codeRev || 'unknown').slice(0, 40),
    llmMode: req.llmMode,
    ...(req.standInStyle === 'messy' ? { standInStyle: 'messy' as const } : {}),
    ...(req.typeOnSavingPages ? { typedOnSavingPages: true as const } : {})
  })
  const summaryPath = join(runDir, 'summary.json')
  writeJson(summaryPath, summary)
  status.summaryPath = summaryPath
  if (poisoned) {
    status.error = errorDetail(`the run was cut short: ${poisoned}`)
    log(`run ${runId} cut short — ${poisoned}`)
  } else {
    log(`run ${runId} done`)
  }
}

function readCassette(caseDir: string): LlmCassette | null {
  const p = join(caseDir, 'cassette.json')
  if (!existsSync(p)) return null
  try {
    const c = JSON.parse(readFileSync(p, 'utf8')) as LlmCassette
    return c && c.version === 1 && c.entries && typeof c.entries === 'object' ? c : null
  } catch {
    return null
  }
}

/** True only while a real-AI case sends its baseline: the model providers are reachable, nothing else (the case's own window has closed). */
let baselineOpen = false
/** Folder of the runs folder that keeps each real-AI case's ledger across days. */
const REAL_AI_DIR = 'real-ai'
/** The strongest model the free key reaches (llm-router.ts's `deliverable` / deep model for Gemini). */
const STRONGEST_FREE_MODEL = 'gemini-3.5-flash'

/**
 * Real-AI replay, after the mission: the copy-paste baseline (the assignment text as shown, sent to
 * the same model the app's writer used; optionally also the strongest free model), then the drafts,
 * baselines and scorecard written to the case's run folder. A baseline the daily limit stops is
 * left for the next day's run; the writer's finished answers are already in the ledger.
 */
async function finishRealAi(
  realAi: { writer: RealWriter; strongBaseline: boolean },
  p: {
    c: EvalCase
    caseOut: string
    outDir: string
    tap: EvalTap
    entryText: string
    /** Instruction and rubric documents the app's grounding read for the assignment (the fairer paste adds them). */
    instructionDocs: InstructionDoc[]
    result: CaseResult
    itemStatus: string
    itemNote?: string
    readyMs: number
    persistedClicks: number
    refusedFetches: number
    portalWrites: number
  }
): Promise<void> {
  const answers = p.tap.calls().filter((call) => call.purpose === 'answer')
  const role = (answers[0]?.taskRole as 'solve-turbo' | 'deliverable' | undefined) ?? 'solve-turbo'
  const answerModel = lastAnswerModel(realAi.writer)
  let baseline: { text: string; model: string } | undefined
  let baselineStrong: { text: string; model: string } | undefined
  let baselineNote: string | undefined
  let baselineFair: { text: string; model: string } | undefined
  let baselineFairStrong: { text: string; model: string } | undefined
  const baselineRequest = (explicitModelOverride?: string, promptText = baselinePrompt(p.c.course, p.c.title, p.entryText)): LlmJsonRequest => ({
    apiKey: '',
    tier: 'turbo',
    taskRole: role,
    ...(explicitModelOverride ? { explicitModelOverride } : {}),
    systemInstruction: BASELINE_SYSTEM_INSTRUCTION,
    promptText,
    maxOutputTokens: 8192,
    signal: AbortSignal.timeout(180_000)
  })
  baselineOpen = true
  // Each arm is asked on its own: an in-house arm still waiting for its reply must not hide the others' requests
  const arm = async (kind: 'baseline' | 'baseline-strong' | 'baseline-fair' | 'baseline-fair-strong', req: LlmJsonRequest): Promise<{ text: string; model: string } | undefined> => {
    try {
      const res = await realAi.writer.ask(req, kind)
      return { text: baselineText(res.text), model: res.model }
    } catch (err) {
      if (err instanceof HandoffPending) baselineNote = 'waiting for in-house replies'
      else if (err instanceof DailyLimitReached) baselineNote = 'the daily limit'
      else baselineNote = errorDetail(err instanceof Error ? err.message : String(err))
      return undefined
    }
  }
  try {
    if (!p.entryText.trim()) throw new Error('the saved page showed no assignment text')
    baseline = await arm('baseline', baselineRequest())
    if (baseline && realAi.strongBaseline && baseline.model !== STRONGEST_FREE_MODEL) baselineStrong = await arm('baseline-strong', baselineRequest(STRONGEST_FREE_MODEL))
    // Only when the assignment has documents beyond the page: otherwise this arm is the one above
    if (p.instructionDocs.length > 0) {
      const fairPrompt = fairBaselinePrompt(p.c.course, p.c.title, p.entryText, p.instructionDocs)
      baselineFair = await arm('baseline-fair', baselineRequest(undefined, fairPrompt))
      if (baselineFair && realAi.strongBaseline && baselineFair.model !== STRONGEST_FREE_MODEL) baselineFairStrong = await arm('baseline-fair-strong', baselineRequest(STRONGEST_FREE_MODEL, fairPrompt))
    }
  } catch (err) {
    baselineNote = errorDetail(err instanceof Error ? err.message : String(err))
  } finally {
    baselineOpen = false
  }
  const stats = realAi.writer.stats()
  const ctx = p.result.context
  writeRealAiOutputs(join(p.caseOut, 'real-ai'), {
    caseId: p.c.id,
    drafts: answers.filter((a) => a.answeredBy === 'live').map((a) => ({ seq: a.seq, text: a.responseText, model: answerModel ?? 'unknown' })),
    files: listFilesBelow(p.outDir),
    itemStatus: p.itemStatus,
    ...(p.itemNote ? { itemNote: p.itemNote } : {}),
    contextLine: ctx
      ? `sources ${ctx.sourcesPresent}/${ctx.sourcesExpected}, requirement lines ${ctx.requirementsPresent}/${ctx.requirementsExpected}, noise ${Math.round(ctx.noiseShare * 100)}%`
      : 'not scored (the run never reached the writer)',
    readyMs: p.readyMs + stats.ledgerMs,
    stats,
    ...(baseline ? { baseline } : {}),
    ...(baselineStrong ? { baselineStrong } : {}),
    ...(baselineFair ? { baselineFair } : {}),
    ...(baselineFairStrong ? { baselineFairStrong } : {}),
    ...(baselineNote ? { baselineNote } : {}),
    persistedClicks: p.persistedClicks,
    refusedFetches: p.refusedFetches,
    portalWrites: p.portalWrites,
    stoppedUntil: stats.limitReachedUntil
  })
}

function lastAnswerModel(writer: RealWriter): string | null {
  const entries = Object.values(writer.ledger().entries).filter((e) => e.kind === 'answer')
  return entries.length ? entries[entries.length - 1].model : null
}

function listFilesBelow(dir: string, rel = ''): string[] {
  const out: string[] = []
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...listFilesBelow(full, join(rel, name)))
    else out.push(join(rel, name))
  }
  return out
}

const writeJson = (path: string, value: unknown): void => {
  writeFileSync(path, JSON.stringify(value, null, 2), { mode: 0o600 })
  chmodSync(path, 0o600)
}

/** Folders 0700, files 0600 under a case's output (the app writes deliverables with its defaults). */
function lockDown(dir: string): void {
  try {
    chmodSync(dir, 0o700)
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      const st = statSync(p)
      if (st.isDirectory()) lockDown(p)
      else chmodSync(p, 0o600)
    }
  } catch {
    // best effort: a file removed meanwhile
  }
}

function hostOf(u: string): string {
  try {
    return new URL(u).hostname
  } catch {
    return ''
  }
}

function pathOf(u: string): string {
  try {
    return new URL(u).pathname
  } catch {
    return ''
  }
}

async function settleWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const settled = await Promise.race([
    p.then(
      () => true,
      () => true
    ),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ms)
    })
  ])
  if (timer) clearTimeout(timer)
  return settled
}

/** Distinct addresses the run needed that the saved pages don't hold (see `countable`). */
function notCapturedKey(kind: 'page' | 'act' | 'doc', url: string): string {
  return `${kind} ${normalizeCaptureUrl(url)}`
}

async function runOneCase(
  access: EvalControllerAccess,
  p: {
    evalCase: EvalCase
    sheet: ExpectedSheet | null
    caseDir: string
    roots: { userData: string; setRoot: string; caseDir: string }
    caseOut: string
    llmMode: EvalLlmMode
    recordPurposes: LlmCallPurpose[]
    standInStyle: StandInStyle
    typeOnSavingPages: boolean
    live: ((req: LlmJsonRequest) => Promise<LlmJsonResponse>) | null
    realAi?: { writer: RealWriter; strongBaseline: boolean }
  }
): Promise<CaseResult> {
  const c = p.evalCase
  const t0 = Date.now()
  const phase: Record<string, number> = {}
  let tMark = t0
  const mark = (name: string): void => {
    const now = Date.now()
    phase[name] = now - tMark
    tMark = now
  }
  const outDir = join(p.caseOut, 'out')
  mkdirSync(outDir, { recursive: true, mode: 0o700 })
  const pagesTmp = mkdtempSync(join(tmpdir(), 'af-eval-pages-'))
  const cassetteIn = readCassette(p.caseDir)
  const writeRequests: Array<{ method: string; path: string }> = []
  const persistClicks: Array<{ label: string; allowed: boolean }> = []
  const misses: ReplayMiss[] = []
  /** Distinct top-level pages, course lookups and document fetches the saved pages don't hold. */
  const notCaptured = new Set<string>()
  let lastSources: Array<{ title: string; sourceKind: string }> | null = null
  /** Course-first cases: the saved course the connector reads, and what the course-first path reported. */
  let snapshot: ReturnType<typeof createSnapshotPortalFetch> | null = null
  const courseFirst: CourseFirstReport[] = []
  let pkg: CapturedPackage | null = null
  let delivery: DeliveryResult | null = null
  let error: string | undefined
  let entryText = ''
  let missionEndMs = 0
  let itemStatusFinal = 'unknown'
  let itemNoteFinal: string | undefined
  let pausedMs = 0
  const pausedAtStart = pauseClock.pausedMs()

  // Item-tab page state: the entry page, or a saved after-click state the interceptor loaded
  let store: CourseCaptureStore | null = null
  let actShown: { serving: ActServing; pageUrl: string; navSeq: number } | null = null
  let navSeq = 0
  let entryUrl = ''
  const states: PreRunObservation[] = []
  let itemActsReplayed = 0
  const exec = (js: string): Promise<string> => mockBrowser.execute(js)
  /** The visible label, role and tag of an action-map element, read from the item tab (null: not found). */
  const describeControl = async (elementId: string): Promise<{ label: string; role?: string; tag?: string } | null> => {
    let d: { found?: boolean; label?: string; role?: string; tag?: string } = {}
    try {
      d = JSON.parse((await exec(buildDescribeNavControlScript(elementId))) || '{}')
    } catch {
      d = {}
    }
    return d.found && d.label ? { label: d.label, role: d.role, tag: d.tag } : null
  }
  const stateIdOfAct = (s: ActServing): string => `act:${s.act.after}`
  const currentState = (): { id: string; pageUrl: string; from?: string } => {
    const url = normalizeCaptureUrl(mockBrowser.getTarget()?.url || '')
    if (actShown && actShown.navSeq === navSeq && url === actShown.serving.url) {
      return { id: stateIdOfAct(actShown.serving), pageUrl: actShown.pageUrl, from: actShown.serving.act.after }
    }
    return { id: url === normalizeCaptureUrl(entryUrl) ? 'entry' : `page:${url}`, pageUrl: url }
  }

  const tap = createEvalTap({
    caseId: c.id,
    cassette: cassetteIn,
    mode: p.llmMode,
    live: p.live ?? undefined,
    recordPurposes: p.recordPurposes,
    standInStyle: p.standInStyle,
    onLog: log,
    ...(p.realAi ? { writer: (r: LlmJsonRequest) => p.realAi!.writer.ask(r, 'answer') } : {}),
    // The page still carries the ids this request was built from: pin each answered field to its
    // control now (ids are re-assigned on the next read)
    resolveSlots: async () => {
      const st = currentState()
      return slotResolverFromDump(st.id, parseControlDump(await exec(CONTROL_DUMP_SCRIPT).catch(() => '[]')))
    },
    // The chooser asked for the control that opens a writing editor: the element of its action map
    // that is the control the capture saw the chooser pick live, found the way a saved click is
    // found (read-only describe, label equality after normalisation, role and tag break ties)
    savedChooserClick: (req) => (store ? chooserPickFromCapture(store, currentState(), taskStepElementIds(req.promptText), describeControl) : Promise.resolve(null))
  })

  try {
    if (access.isRunning()) throw new Error('a previous run is still active')
    store = loadCaseStore(c, p.roots, pagesTmp)
    const caseStore = store
    // How the work is handed in, from the saved course as the checklist reads it (eval/case-hand-in.ts)
    let handIn: Pick<PortalMissionItem, 'handIn' | 'handInFileTypes'> = {}
    if (c.courseSnapshot) {
      const dir = resolveCourseSnapshotDir(p.roots.setRoot, c.courseSnapshot)
      if (!dir) throw new Error('the course snapshot folder is not inside the eval set')
      snapshot = createSnapshotPortalFetch(dir)
      handIn = await handInOfCase(c, dir)
    }
    // No saved course to read it from: the hand-in the capture kept with the case's assignment
    if (!handIn.handIn?.length) handIn = handInOfCapture(c, caseStore)
    access.resetForCase()
    access.seedCourse({ name: c.course, courseUrl: c.courseUrl })
    if (c.studentNotes?.length) access.seedStudyNotes(c.course, c.studentNotes)
    mark('load')

    // Item tab: a fresh window on the case-only session
    const itemServing = itemServingFromStore(caseStore, {
      onWrite: (method, path) => writeRequests.push({ method, path }),
      onDocumentMiss: (url) => notCaptured.add(notCapturedKey('page', url)),
      actState: () => actShown?.serving ?? null
    })
    if (itemServing.resolve(c.url, 'document') == null) throw new Error('the entry page is not in the saved pages')
    setItemServing(itemServing)
    mockBrowser.dispose()
    const ses = evalItemSession()
    await ses.clearCache().catch(() => undefined)
    await ses.clearStorageData().catch(() => undefined)
    mockBrowser.setSession(ses)
    const entryTab = await mockBrowser.navigate(c.url)
    if (!entryTab) throw new Error('the saved entry page did not load')
    entryUrl = entryTab.url
    // The assignment as the page shows it: what a student would paste (real-ai baseline)
    if (p.realAi) entryText = await exec('document.body ? document.body.innerText : ""').catch(() => '')
    mockBrowser.getWebContents()?.on('did-navigate', () => {
      navSeq += 1
    })
    const pre: PreRunObservation = await observeBeforeRun(exec, entryTab.url, entryTab.title)
    mark('entry')

    // Course lookups on a replay of the same saved pages
    clearReplayServing()
    const replay = createReplayBrowser({ store: caseStore, makeWindow: makeReplayWindow, setServing: setReplayServing, misses })
    const item: PortalMissionItem = {
      id: 'eval_item',
      title: c.title,
      course: c.course,
      sourceName: hostOf(c.url) || undefined,
      importance: 'standard',
      importanceReason: 'Eval case',
      bucket: 'task',
      itemType: c.itemType || '',
      dueLabel: '',
      summary: '',
      url: c.url,
      selected: true,
      // Never a submit mode (eval/types.ts EVAL_COMPLETION_MODES)
      completionMode: c.completionMode === 'prepare-only' ? 'prepare-only' : 'fill-and-review',
      // The question the student gave in the task's ask box, kept on the item as the app keeps it
      ...(c.studentQuestion ? { studentQuestion: c.studentQuestion } : {}),
      ...handIn,
      status: 'pending',
      filledCount: 0,
      totalFields: 0
    }
    const plan: PortalMissionPlan = {
      id: 1,
      portalTitle: c.course,
      portalUrl: c.courseUrl,
      scannedAt: Date.now(),
      pacingMode: 'express',
      status: 'awaiting-approval',
      summary: '',
      currentItemId: null,
      items: [item]
    }
    access.setMission(plan, entryTab)

    current = {
      caseId: c.id,
      tap,
      outDir,
      groundingBrowser: createEvalGroundingBrowser(replay),
      allowModelHosts: p.llmMode === 'record' || p.llmMode === 'real-ai',
      onGrounding: (sources) => {
        lastSources = sources
      },
      onBlockedFetch: (url) => notCaptured.add(notCapturedKey('doc', url)),
      onGate: (ctl, d) => persistClicks.push(persistClickFrom(ctl, d)),
      onReplayWrite: (method, url) => writeRequests.push({ method, path: pathOf(url) }),
      typeOnSavingPages: p.typeOnSavingPages,
      outlineCaptured: Boolean(caseStore.index.outline),
      ...(snapshot ? { portalFetch: snapshot.fetch } : {}),
      // Course-first can hand over a package from a saved course or from a saved outline read
      ...(snapshot || caseStore.index.outline
        ? {
            onCourseFirst: (r: CourseFirstReport) => {
              courseFirst.push(JSON.parse(JSON.stringify(r)) as CourseFirstReport)
            }
          }
        : {}),
      // A click the capture saw the effect of: show the saved after-click state (read-only describe
      // of the control first; label equality after normalisation, never a selector)
      onClick: async (elementId) => {
        const st = currentState()
        const d = await describeControl(elementId)
        if (!d) return null
        const act = caseStore.findItemAct(st.pageUrl, st.from, d)
        if (!act) return null
        const serving = actServing(caseStore, act)
        actShown = { serving, pageUrl: st.pageUrl, navSeq: -1 }
        const tab = await mockBrowser.navigate(act.url)
        actShown.navSeq = navSeq
        itemActsReplayed += 1
        log(`case ${c.id}: act state — ${await describeActState(exec, serving)}`)
        states.push(await observeBeforeRun(exec, tab?.url ?? act.url, tab?.title ?? act.title, stateIdOfAct(serving)))
        return { label: d.label, url: tab?.url ?? act.url }
      }
    }

    // Run, then wait for the run to wind down whatever happens: the next case starts only after it
    const mission = access.runMission()
    const caseTimeoutMs = p.realAi ? REAL_AI_CASE_TIMEOUT_MS : CASE_TIMEOUT_MS
    const timedOut = await settleWithinActive(mission, caseTimeoutMs, pauseClock)
    if (timedOut) {
      access.stop()
      error = `stopped after ${Math.round(caseTimeoutMs / 1000)} s of work (case time limit)`
      if (!(await settleWithin(mission, STOP_SETTLE_BOUND_MS))) {
        poisoned = `case ${c.id} did not stop within ${Math.round(STOP_SETTLE_BOUND_MS / 60_000)} min of the stop request`
      }
    } else {
      const failed = await mission.then(
        () => null,
        (e: unknown) => e
      )
      if (failed) error = failed instanceof Error ? failed.message : String(failed)
    }
    pausedMs = pauseClock.pausedMs() - pausedAtStart
    missionEndMs = Date.now()
    mark('mission')
    current = null
    replay.closeAll()
    clearReplayServing()

    const finalItem = access.getMission()?.items.find((i) => i.id === item.id)
    itemStatusFinal = finalItem?.status ?? 'unknown'
    itemNoteFinal = finalItem?.note
    if (!error && (!finalItem || finalItem.status === 'pending')) error = 'the mission did not work on the item'

    const target = mockBrowser.getTarget()
    const post = target ? await observeAfterRun(exec, target.url, currentState().id) : null
    delivery = buildDeliveryResult({
      caseId: c.id,
      pre,
      states,
      post,
      parts: tap.partDetails(),
      standIns: tap.standIns(),
      outDir,
      persistClicks,
      writeRequests,
      itemStatus: finalItem?.status ?? 'unknown',
      itemNote: finalItem?.note,
      asksForQuestion: Boolean(finalItem?.questionNeeded),
      couldNotOpen: Boolean(finalItem?.pageUnavailable),
      studentSteps: finalItem?.deliverable?.studentSteps,
      // Only where the option can apply: a mode that types answers (Prepare Only never does)
      typeOnSavingPages: p.typeOnSavingPages && executionPolicy(item.completionMode).typeAnswers
    })
    const snippets = access.courseSnippets(c.course)
    const sources = lastSources as Array<{ title: string; sourceKind: string }> | null
    pkg = {
      caseId: c.id,
      calls: tap.calls(),
      ...(sources
        ? {
            materials: sources.map((s) => ({
              title: s.title,
              kind: s.sourceKind,
              chars: snippets.find((sn) => sn.title === s.title)?.excerpt.length ?? 0
            }))
          }
        : {})
    }
    mark('observe')
  } catch (err) {
    error = errorDetail(err instanceof Error ? err.message : String(err))
    if (!pkg) pkg = { caseId: c.id, calls: tap.calls() }
  } finally {
    // Only per-case state is dropped here: the lifetime guards stay installed
    current = null
    actShown = null
    setItemServing(null)
    mockBrowser.dispose()
    rmSync(pagesTmp, { recursive: true, force: true })
  }

  // Record mode: helper answers are kept with the case so later runs are offline
  if (p.llmMode === 'record') {
    const out = tap.cassette()
    if (Object.keys(out.entries).length > Object.keys(cassetteIn?.entries ?? {}).length) {
      writeJson(join(p.caseDir, 'cassette.json'), out)
    }
  }

  // Course lookups the capture didn't hold (an approximate page counts: the exact one wasn't saved)
  for (const m of misses) {
    notCaptured.add(notCapturedKey(m.kind === 'page' || m.kind === 'page-approx' ? 'page' : m.kind === 'act' ? 'act' : 'doc', m.url))
  }
  // Which saved pages were missing (kinds and paths only, private app log) — for reading a failing case
  if (notCaptured.size) {
    const what = [...notCaptured].map((k) => {
      const [kind, url] = [k.slice(0, k.indexOf(' ')), k.slice(k.indexOf(' ') + 1)]
      return `${kind} ${pathOf(url).slice(0, 60)}`
    })
    log(`case ${c.id}: not captured — ${notCaptured.size} address(es): ${what.slice(0, 8).join('; ')}`)
  }
  // Course-first case: what the connector asked the saved course for (paths only, private run folder)
  let snapshotMisses: number | undefined
  if (snapshot) {
    const requests = snapshot.requests()
    const missed = snapshot.misses()
    snapshotMisses = missed.length
    writeJson(join(p.caseOut, 'course-first.json'), {
      courseSnapshot: c.courseSnapshot,
      requests,
      misses: missed,
      courseFirst: courseFirst.length ? courseFirst[courseFirst.length - 1] : null,
      courseFirstCalls: courseFirst.length
    })
    log(
      `case ${c.id}: course snapshot — ${requests.length} request(s), ${missed.length} miss(es)${missed.length ? `: ${missed.slice(0, 8).map((m) => m.slice(0, 60)).join('; ')}` : ''}; course-first ${courseFirst.length ? 'reported' : 'not reported'}`
    )
  }
  const ms = Date.now() - t0
  log(
    `case ${c.id}: timing — ${Object.entries(phase).map(([k, v]) => `${k} ${v} ms`).join(', ')}${pausedMs ? ` (rate-limit pause ${Math.round(pausedMs / 1000)} s)` : ''}; ${tap.calls().length} model call(s), ${itemActsReplayed} saved click(s) replayed`
  )

  // The older lookup's helpers are the fallback only: none may run once course-first has packed
  const courseFirstPacked = courseFirst.some((r) => r.packed.length > 0)
  const fallbackHelperCalls = courseFirstPacked ? tap.calls().filter((call) => isFallbackLookupCall(call.systemInstruction)).length : 0
  if (fallbackHelperCalls > 0) log(`case ${c.id}: ${fallbackHelperCalls} call(s) to the older lookup's helpers although course-first handed over a package`)

  const result = buildCaseResult({
    evalCase: c,
    sheet: p.sheet,
    pkg,
    // The real writer's answers carry no stand-in markers: delivery is not scored in a real-AI run
    delivery: p.realAi ? null : delivery,
    cassetteMisses: tap.misses(),
    notCaptured: notCaptured.size,
    ...(snapshotMisses !== undefined ? { snapshotMisses } : {}),
    fallbackHelperCalls,
    ms,
    error
  })
  if (p.realAi) {
    await finishRealAi(p.realAi, {
      c,
      caseOut: p.caseOut,
      outDir,
      tap,
      entryText,
      instructionDocs: instructionDocsFromPrompt(tap.calls().find((call) => call.purpose === 'answer')?.promptText ?? ''),
      result,
      itemStatus: itemStatusFinal,
      itemNote: itemNoteFinal,
      readyMs: missionEndMs ? Math.max(0, missionEndMs - t0 - pausedMs) : ms,
      persistedClicks: persistClicks.filter((x) => x.allowed).length,
      refusedFetches: notCaptured.size,
      portalWrites: writeRequests.length
    })
  }
  if (pkg) writeJson(join(p.caseOut, 'package.json'), pkg)
  if (delivery) writeJson(join(p.caseOut, 'delivery.json'), delivery)
  writeJson(join(p.caseOut, 'result.json'), result)
  return result
}
