import { CourseModel } from '../portal/course-model/course-model'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { app, shell } from 'electron'
import { generateStructuredJson } from '../llm-router'
import { loadStoredBlueprint, refineDeliverableFromFeedback, restoreDeliverableUndoSnapshot } from '../portal/deliver/deliverable-engine'
import { countWrittenWords, refineWritingDraftText } from '../portal/writing/draft-refine'
import { humanizeWritingDraftText } from '../portal/writing/humanize-draft'
import { asksForOutsideResearch, researchOutsideSources } from '../portal/writing/outside-research'
import { courseSourceFor, portalFetchForTab } from '../portal/course/course-context'
import { courseDuePlan, dropSelfTrackingItems, dropSettledItems, isListedOnChecklist, readClassDue, type ClassDueResult } from '../portal/mission/course-due'
import { courseDueState } from '../portal/course/course-due-list'
import type { CourseSourceContext } from '../portal/course/course-source'
import { createOutlineSource } from '../portal/course/outline-source'
import { createScannedDocumentReader, type ScannedDocumentReader } from '../portal/documents/scanned-document-reader'
import { createAiCourseNavigator, type AiCourseNavigator } from '../portal/fallback/ai-course-navigator'
import { createRelevanceRanker, type RelevanceRanker } from '../portal/fallback/relevance-ranker'
import { createGroundingJudge, type GroundingJudge } from '../portal/fallback/grounding-judge'
import { liveGroundingBrowser, type GroundingBrowser } from '../portal/fallback/grounding-browser'
import { runCourseFirstProbeCase, type CourseFirstProbeCase } from '../bench/course-first-probe'
import { buildDescribeNavControlScript, CourseCaptureStore, createRecordingBrowser, createReplayBrowser, type CapturedAssignment, type ItemAct, type ItemActControl, type ReplayMiss } from '../bench/course-capture'
import { openEditorByChooserForCapture } from '../bench/item-act-chooser'
import { courseScrubber, type Scrubber } from '../bench/private-scrub'
import { savePageOnly } from '../bench/past-course-read'
import { runGroundingCase, type GroundingCaseResult } from '../bench/grounding-batch'
import { clearReplayServing, makeReplayWindow, setReplayServing } from '../bench/replay-session'
import { deliverablesRoot } from '../portal/deliver/deliverables-root'
import { classifyControl, gateControlClick, navControlDescription, previewControlClick } from '../portal/safety/persist-gate'
import { isAbortLikeError } from '../portal/mission/run-control'
import { detectOpenWritingTask, findWritingEditor, revealWritingEditor } from '../portal/writing/open-writing'
import { type AutoFillState, type HumanizerStrength, type HumanizeWritingDraftInput, type PortalDeliverableSummary, type PortalMissionItem, type PortalMissionPlan, type RefineDeliverableInput, type RefineDeliverableResult, type RefineWritingDraftInput, type RefineWritingDraftResult, type UndoRefineDeliverableResult, type WritingVoiceTestResult } from '@copilot/shared'
import { captureBrowserUniversalActionMap, clickAndFollowNewTab, bringBrowserTabToFront, detectActiveBrowserTab, listBrowserWindowTabs, recaptureBrowserDomSnapshot, type BrowserTabTarget } from '../browser-dom'
import { decideUniversalTaskStep } from '../portal-autopilot'
import { formatWaitDuration, withRateLimitPause } from '../rate-limit'
import { analyzeVoiceProfile, testWritingVoice } from '../voice-engine'
import { executeInLockedTab } from '../browser-dom'
import type { BenchContext } from './contexts'
import { delay } from './helpers'

export class BenchAndRefineRunner {
  constructor(private readonly ctx: BenchContext) {}

  /**
   * Dev harness only: runs the outside-research step alone (one search call) and returns what it
   * kept and the log lines, so the search path can be checked without a full deliverable run.
   */
  async runResearchProbe(input: {
    assignmentTitle: string
    instructions: string
    course?: string
  }): Promise<{ ok: boolean; asked: boolean; sources?: Array<{ publisher: string; year: string; title: string; url: string; facts: number }>; queries?: string[]; log: string[] }> {
    const log: string[] = []
    const asked = asksForOutsideResearch(input.instructions)
    const ctl = new AbortController()
    const research = await researchOutsideSources({
      apiKey: this.ctx.store.getApiKey().key,
      backupApiKey: this.ctx.getBackupKey(),
      assignmentTitle: input.assignmentTitle,
      courseName: input.course || '',
      instructions: input.instructions,
      signal: ctl.signal,
      onLog: (lvl, msg) => {
        log.push(`${lvl}: ${msg}`)
        this.ctx.log(lvl, msg)
      }
    })
    return {
      ok: Boolean(research),
      asked,
      sources: research?.sources.map((s) => ({ publisher: s.publisher, year: s.year, title: s.title, url: s.url, facts: s.facts.length })),
      queries: research?.queries,
      log
    }
  }

  protected courseBenchRunning = false

  /**
   * Course grounding benchmark (dev harness only; bench/course-capture.ts). `capture` runs the app's
   * own grounding live, read-only, for each listed assignment and saves every page it saw;
   * `replay` runs the current grounding code offline over that capture and scores every assignment.
   * Runs in the background: progress and the scorecard go to the log ("[Bench]") and to
   * benchmark/course-capture/<course>/replay-*.json.
   */
  startCourseGroundingBench(input: {
    mode: 'capture' | 'replay'
    course: string
    assignments?: CapturedAssignment[]
    /** Use the AI ranker/navigator (the app's default); false = rules only, no model calls */
    ai?: boolean
    /** Add the grounding judge (portal/fallback/grounding-judge.ts) on top of the AI ranker/navigator */
    judge?: boolean
    /** Replay only these assignment ids */
    ids?: string[]
    /** Replay: share one store across assignments in list order (as the app does over a term) */
    sequential?: boolean
    /**
     * Capture: 'item-acts' = only the saved after-click states of open-writing pages (no grounding
     * run); 'pages' = only each page as it opens, nothing clicked (a past course)
     */
    only?: 'item-acts' | 'pages'
    /**
     * A label added to the course's folder name (letters, digits, dashes): the capture goes to
     * `<course>--<label>` and leaves the course's own capture — which eval cases point at — untouched.
     */
    label?: string
    /** Capture: 'outline' = the course-first pass leaves the portal's connector out (the generic outline reader's walk is what is saved). */
    reader?: 'outline'
    /** Capture: through the scrubber a past-course read left for this course (refused without one) */
    scrub?: boolean
  }): { ok: boolean; error?: string; dir?: string } {
    if (this.courseBenchRunning) return { ok: false, error: 'a course benchmark is already running' }
    const courseEntry = this.ctx.courseModel.routes.list().find((c) => this.ctx.courseNameMatchesItem(c.name, input.course))
    if (!courseEntry?.courseUrl) return { ok: false, error: `no course home link saved for "${input.course}"` }
    const slug = courseEntry.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    const label = (input.label || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    const dir = join(app.getPath('userData'), 'benchmark', 'course-capture', label ? `${slug}--${label}` : slug)
    if (input.mode === 'capture' && !input.assignments?.length) return { ok: false, error: 'assignments are required to capture' }
    if (input.mode === 'replay' && !existsSync(join(dir, 'capture.json'))) return { ok: false, error: 'no capture for this course yet' }
    const scrub = input.scrub ? courseScrubber(courseEntry.name) : undefined
    if (input.scrub && !scrub) return { ok: false, error: 'no past-course read of this course in this run of the app (POST /bench/past-courses first)' }
    if (input.scrub && input.only !== 'pages') return { ok: false, error: "a capture through the scrubber is of a past course: pages only (only: 'pages'), nothing clicked" }
    this.courseBenchRunning = true
    const judge = input.ai !== false && Boolean(input.judge)
    const run = input.mode === 'capture'
      ? this.captureCourseForBench(dir, courseEntry.name, courseEntry.courseUrl, input.assignments || [], input.ai !== false, judge, input.only, input.reader, scrub)
      : this.replayCourseGrounding(dir, input.ai !== false, input.ids, Boolean(input.sequential), judge)
    run
      .catch((err: unknown) => this.ctx.log('warn', `[Bench] ${input.mode} failed: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`))
      .finally(() => {
        this.courseBenchRunning = false
      })
    return { ok: true, dir }
  }

  /**
   * Dev only (dev-harness POST /bench/course-first; bench/course-first-probe.ts): the course-first
   * lookup run live and read-only for a list of assignments through the chosen browser, into a
   * throwaway course store, with the result saved under benchmark/course-first-live/ (private).
   * Tabs are never shown; nothing is clicked or typed; no model is asked.
   */
  startCourseFirstProbe(input: {
    course: string
    courseUrl?: string
    assignments?: CapturedAssignment[]
    /** 'outline': the portal's connector is left out, so the generic outline reader reads the course. */
    reader?: 'outline'
    /** Only look: the entries the outline reader would open, read and not clicked; no assignment is opened. */
    look?: boolean
  }): { ok: boolean; error?: string; out?: string } {
    if (this.courseBenchRunning) return { ok: false, error: 'a course benchmark is already running' }
    // The course's home address: the one given (an eval case carries it), else the saved course map's
    const given = /^https:\/\//i.test(input.courseUrl || '') ? { name: input.course, courseUrl: input.courseUrl as string } : null
    const courseEntry = given ?? this.ctx.courseModel.routes.list().find((c) => this.ctx.courseNameMatchesItem(c.name, input.course))
    if (!courseEntry?.courseUrl) return { ok: false, error: `no course home link saved for "${input.course}"` }
    const assignments = input.assignments || []
    if (!assignments.length && !input.look) return { ok: false, error: 'assignments are required' }
    const slug = courseEntry.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    const outDir = join(app.getPath('userData'), 'benchmark', 'course-first-live')
    const out = join(outDir, `${slug}${input.look ? '--outline-look' : input.reader === 'outline' ? '--outline' : ''}.json`)
    this.courseBenchRunning = true
    const run = async (): Promise<void> => {
      const ctl = new AbortController()
      const appStart = await this.ctx.appBrowserStart(ctl.signal, 'Bench')
      if (appStart && 'error' in appStart) throw new Error(appStart.error)
      const fromTab = appStart ? appStart.tab : await detectActiveBrowserTab()
      if (!fromTab) throw new Error('no browser tab to open background tabs from')
      if (input.look) {
        // Read and not clicked: what the outline reader would open on this course
        const source = createOutlineSource({ browser: liveGroundingBrowser, tab: fromTab })
        const seen: string[] = []
        const look = await source.look(
          { courseUrl: courseEntry.courseUrl as string },
          { fetch: { get: async () => ({ ok: false, status: 0, mime: '', bytes: null, error: 'no connector' }) }, readDocument: async () => ({ text: '', quality: 'empty', kind: 'unknown', byteLength: 0 }), signal: ctl.signal, onLog: (_l, m) => void seen.push(String(m).slice(0, 200)) }
        )
        mkdirSync(outDir, { recursive: true, mode: 0o700 })
        writeFileSync(out, JSON.stringify({ course: courseEntry.name, at: new Date().toISOString(), look, log: seen }), { mode: 0o600 })
        this.ctx.log('success', `[Bench] Outline look saved: ${look ? `${look.entries.length} entr${look.entries.length === 1 ? 'y' : 'ies'} in the table of contents, ${look.groups.length} group(s), ${look.sections} headed unit(s)` : 'the course page could not be read'} (nothing clicked)`)
        return
      }
      const storeDir = mkdtempSync(join(tmpdir(), 'af-cf-probe-'))
      const cases: CourseFirstProbeCase[] = []
      try {
        const store = new CourseModel(storeDir).tree
        this.ctx.log('info', `[Bench] Course-first probe: ${assignments.length} assignment(s) of ${courseEntry.name} (read-only, tabs never shown, ${appStart ? "the app's own browser" : "the student's browser"})`)
        for (const [i, a] of assignments.entries()) {
          const res = await runCourseFirstProbeCase({ browser: liveGroundingBrowser, fromTab, assignment: a, course: courseEntry.name, courseUrl: courseEntry.courseUrl as string, store, signal: ctl.signal, reader: input.reader })
          cases.push(res)
          const size = (res.packed || []).reduce((n, s) => n + s.chars, 0)
          this.ctx.log('info', `[Bench]   ${i + 1}/${assignments.length} ${res.outcome}: ${(res.packed || []).length} source(s), ${size} chars, ${(res.left || []).length} left (${Math.round(res.ms / 1000)}s)`)
          if (res.outcome === 'signed-out') break
        }
      } finally {
        rmSync(storeDir, { recursive: true, force: true })
        mkdirSync(outDir, { recursive: true, mode: 0o700 })
        writeFileSync(out, JSON.stringify({ course: courseEntry.name, transport: appStart ? 'app-browser' : 'student-browser', ...(input.reader ? { reader: input.reader } : {}), at: new Date().toISOString(), cases }), { mode: 0o600 })
      }
      this.ctx.log('success', `[Bench] Course-first probe saved: ${cases.filter((c) => c.outcome === 'ok').length}/${assignments.length} read`)
    }
    run()
      .catch((err: unknown) => this.ctx.log('warn', `[Bench] course-first probe failed: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`))
      .finally(() => {
        this.courseBenchRunning = false
      })
    return { ok: true, out }
  }

  /**
   * Dev-only, read-only: what each mapped course's own data says is due (the connector's `listDue`
   * through portal/mission/course-due.ts — no page opened, no model call), with the student's state
   * of each item as the portal gives it (done / exempt / open / unknown) and whether the checklist
   * would list it. The reference a sweep's checklist is compared with. Titles are cut short; the
   * file stays in the private data folder.
   */
  async listCoursesDue(): Promise<{
    ok: boolean
    error?: string
    out?: string
    courses?: Array<{
      course: string
      source: string
      nodes: number
      activities: number
      dated: number
      upcoming: number
      listed: number
      done: number
      exempt: number
      open: number
      unknown: number
      served: boolean
    }>
  }> {
    if (this.courseBenchRunning) return { ok: false, error: 'a course benchmark is already running' }
    this.courseBenchRunning = true
    try {
      const ctl = new AbortController()
      const appStart = await this.ctx.appBrowserStart(ctl.signal, 'Bench')
      if (appStart && 'error' in appStart) return { ok: false, error: appStart.error }
      const tab = appStart ? appStart.tab : await detectActiveBrowserTab()
      if (!tab) return { ok: false, error: 'no browser tab to read through' }
      const now = Date.now()
      const evidence: Record<string, Record<string, number>> = {}
      const detail: Array<{
        course: string
        source: string
        nodes: number
        activities: number
        served: boolean
        items: Array<{ kind: string; title: string; dueAt: string | null; hidden: boolean; state: string; canSubmit: boolean | null; closesAt: string | null; listed: boolean }>
      }> = []
      for (const c of this.ctx.courseModel.routes.list()) {
        if (!c.enabled || !c.courseUrl) continue
        const source = courseSourceFor(c.courseUrl)
        if (!source) {
          detail.push({ course: c.name, source: 'none', nodes: 0, activities: 0, served: false, items: [] })
          continue
        }
        const dueCtx = this.courseDueContext(tab, c.courseUrl, ctl.signal)
        const due = await readClassDue(source, { name: c.name, courseUrl: c.courseUrl }, dueCtx, now)
        // The states compared with a second record of the student, where the portal keeps one
        const second = due.read.items && source.dueEvidence ? await source.dueEvidence({ name: c.name, courseUrl: c.courseUrl }, dueCtx, due.read.items).catch(() => null) : null
        if (second && due.read.items) {
          const has = new Set(second.withResult)
          const tally: Record<string, number> = {}
          for (const i of due.read.items.filter((x) => second.known.includes(x.id))) {
            const k = `${courseDueState(i)} · ${has.has(i.id) ? 'has a result' : 'no result'}`
            tally[k] = (tally[k] ?? 0) + 1
          }
          evidence[c.name] = tally
          this.ctx.log('info', `[Bench] ${c.name}: states against the student's own results — ${Object.entries(tally).map(([k, n]) => `${k}: ${n}`).join(' | ') || 'nothing to compare'}`)
        }
        detail.push({
          course: c.name,
          source: due.read.items ? source.id : `${source.id}: not read`,
          nodes: due.read.tree?.nodes.length ?? 0,
          activities: due.read.activities,
          served: due.served,
          items: (due.read.items ?? []).map((n) => ({
            kind: n.kind,
            title: n.title.slice(0, 60),
            dueAt: n.dueAt ?? null,
            hidden: Boolean(n.hidden),
            state: courseDueState(n),
            canSubmit: n.canSubmit ?? null,
            closesAt: n.closesAt ?? null,
            listed: isListedOnChecklist(n, now)
          }))
        })
      }
      const outDir = join(app.getPath('userData'), 'benchmark', 'course-first-live')
      const out = join(outDir, 'due-list.json')
      mkdirSync(outDir, { recursive: true, mode: 0o700 })
      writeFileSync(out, JSON.stringify({ at: new Date(now).toISOString(), courses: detail, evidence }, null, 1), { mode: 0o600 })
      const count = (items: (typeof detail)[number]['items'], state: string): number => items.filter((i) => i.state === state).length
      return {
        ok: true,
        out,
        courses: detail.map((d) => ({
          course: d.course,
          source: d.source,
          nodes: d.nodes,
          activities: d.activities,
          dated: d.items.filter((i) => i.dueAt).length,
          upcoming: d.items.filter((i) => i.dueAt && !i.hidden && Date.parse(i.dueAt) >= now).length,
          listed: d.items.filter((i) => i.listed).length,
          done: count(d.items, 'done'),
          exempt: count(d.items, 'exempt'),
          open: count(d.items, 'open'),
          unknown: count(d.items, 'unknown'),
          served: d.served
        }))
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message.slice(0, 200) : String(err) }
    } finally {
      this.courseBenchRunning = false
    }
  }

  /** Reading one class's course data through the student's tab or session (GET only, no file read). */
  courseDueContext(tab: BrowserTabTarget, courseUrl: string, signal: AbortSignal): CourseSourceContext {
    return {
      // The course's own site, wherever the tab is at the moment (session reads go by this origin)
      fetch: portalFetchForTab({ ...tab, url: courseUrl }, (js) => liveGroundingBrowser.read(tab, js), courseUrl),
      readDocument: async (bytes) => ({ text: '', quality: 'empty', kind: 'unknown', byteLength: bytes.length }),
      signal,
      onLog: (level, msg) => this.ctx.log(level, `[Course data] ${msg}`)
    }
  }

  /** What one class's own data says is due (portal/mission/course-due.ts); null when no connector serves it. */
  async readClassDueFor(tab: BrowserTabTarget, name: string, courseUrl: string, signal: AbortSignal): Promise<ClassDueResult | null> {
    const source = courseSourceFor(courseUrl)
    if (!source || signal.aborted) return null
    const due = await readClassDue(source, { name, courseUrl }, this.courseDueContext(tab, courseUrl, signal))
    // Grades the portal gives are kept in the Course Model, where Study reads them back
    if (due.read.items) this.ctx.courseModel.recordResults(name, due.read.items)
    this.ctx.log(
      'info',
      `[Course data] ${name}: ${
        due.read.items === null
          ? 'course data not read — its pages are read instead'
          : due.served
            ? `${due.listed.length} due of ${due.read.activities} activit${due.read.activities === 1 ? 'y' : 'ies'}`
            : 'no activities in the course data — its pages are read instead'
      }`
    )
    return due
  }

  /** The course-data part of the checklist for these classes: one annotation call for all of them. */
  courseDuePlanFor(classes: ClassDueResult[], base: PortalMissionPlan, apiKey: string, model: string, signal: AbortSignal, label: string, previous?: { items: PortalMissionItem[]; atMs: number }): Promise<PortalMissionPlan | null> {
    return courseDuePlan(
      classes,
      base,
      this.ctx.nextMissionId++,
      {
        apiKey,
        backupApiKey: this.ctx.getBackupKey(),
        model,
        signal,
        previous,
        onRateLimitWait: (sec) => {
          this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.ctx.emitPause(sec, `${label} · resuming in ${formatWaitDuration(sec)}`, this.ctx.aiPauseReason(), 0, 0, true)
        }
      },
      (level, msg) => this.ctx.log(level, `[Course data] ${msg}`)
    )
  }

  /** Scouted items that are a class's own self-tracking list (tree kind `checklist`) are not work. */
  dropSelfTrackingFrom(plan: PortalMissionPlan, classes: ClassDueResult[]): void {
    const { items, dropped } = dropSelfTrackingItems(plan.items, classes.flatMap((c) => c.checklistAddresses))
    for (const d of dropped) {
      this.ctx.log('info', `[Course data] dropped "${d.title.slice(0, 60)}" (${d.course}): the class's own self-tracking list, not work to do`)
    }
    // The same for an activity the class's own data holds and does not list (done, closed, hidden)
    const settled = dropSettledItems(items, classes.filter((c) => c.served).flatMap((c) => c.settledAddresses))
    for (const d of settled.dropped) {
      this.ctx.log('info', `[Course data] dropped "${d.title.slice(0, 60)}" (${d.course}): the class's own data says it is done, closed or not open`)
    }
    plan.items = settled.items
  }

  /**
   * Dev-only, read-only: the SHAPE of what a GET on the portal's own site returns through the
   * signed-in tab — status, type, size, and for JSON the field names and list lengths. Never the
   * values. For working out what a portal's data interface offers before a connector reads it.
   */
  async portalGetShape(path: string): Promise<{ ok: boolean; error?: string; status?: number; mime?: string; bytes?: number; shape?: unknown }> {
    try {
      const ctl = new AbortController()
      const appStart = await this.ctx.appBrowserStart(ctl.signal, 'Bench')
      if (appStart && 'error' in appStart) return { ok: false, error: appStart.error }
      const tab = appStart ? appStart.tab : await detectActiveBrowserTab()
      if (!tab) return { ok: false, error: 'no browser tab to read through' }
      const home = this.ctx.store.getSettings().portalHomeUrl || tab.url
      const url = new URL(path, new URL(home).origin)
      if (url.origin !== new URL(home).origin) return { ok: false, error: 'only the portal\'s own site' }
      const res = await portalFetchForTab(tab, (js) => liveGroundingBrowser.read(tab, js), home).get(url.toString(), ctl.signal)
      const shapeOf = (v: unknown, depth: number): unknown => {
        if (Array.isArray(v)) return { list: v.length, of: v.length && depth < 3 ? shapeOf(v[0], depth + 1) : null }
        if (v && typeof v === 'object') {
          if (depth >= 3) return 'object'
          const o: Record<string, unknown> = {}
          for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = x === null ? 'null' : typeof x === 'object' ? shapeOf(x, depth + 1) : typeof x
          return o
        }
        return v === null ? 'null' : typeof v
      }
      let shape: unknown = null
      if (res.bytes && /json/i.test(res.mime)) {
        try {
          shape = shapeOf(JSON.parse(res.bytes.toString('utf8').replace(/^while\(1\);/, '')), 0)
        } catch {
          shape = 'unparsed'
        }
      }
      return { ok: res.ok, status: res.status, mime: res.mime, bytes: res.bytes?.length ?? 0, shape }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message.slice(0, 200) : String(err) }
    }
  }

  protected benchAi(
    ai: boolean,
    judge = false
  ): { relevanceRanker?: RelevanceRanker; aiNavigator?: AiCourseNavigator; readScannedDocument?: ScannedDocumentReader; groundingJudge?: GroundingJudge } {
    const key = this.ctx.store.getApiKey().key
    if (!ai || !key) return {}
    return {
      relevanceRanker: createRelevanceRanker(key, this.ctx.getBackupKey()),
      aiNavigator: createAiCourseNavigator(key, this.ctx.getBackupKey()),
      readScannedDocument: createScannedDocumentReader(key, this.ctx.getBackupKey()),
      groundingJudge: judge ? createGroundingJudge(key, this.ctx.getBackupKey()) : undefined
    }
  }

  /** Bench mode label: pages are captured per mode; judged runs share the AI-mode capture's pages first. */
  protected benchMode(ai: boolean, judge: boolean): 'rules' | 'ai' | 'judged' {
    return !ai ? 'rules' : judge ? 'judged' : 'ai'
  }

  protected async captureCourseForBench(dir: string, course: string, courseUrl: string, assignments: CapturedAssignment[], ai: boolean, judge = false, only?: 'item-acts' | 'pages', reader?: 'outline', scrub?: Scrubber): Promise<void> {
    const serializePath = join(app.getAppPath(), 'scripts', 'page-corpus', 'capture-page.js')
    if (!existsSync(serializePath)) throw new Error('page serializer (scripts/page-corpus/capture-page.js) not found')
    const serializeJs = readFileSync(serializePath, 'utf8')
    // App-browser mode: the app's own tab on the portal (or a new one), never the student's browser
    const appStart = await this.ctx.appBrowserStart(new AbortController().signal, 'Bench')
    if (appStart && 'error' in appStart) throw new Error(appStart.error)
    const fromTab = appStart ? appStart.tab : await detectActiveBrowserTab()
    if (!fromTab) throw new Error('no Chrome window to open background tabs in')
    const capture = new CourseCaptureStore(dir, { course, courseUrl, assignments }, scrub)
    const browser = createRecordingBrowser(liveGroundingBrowser, capture, serializeJs, (m) => this.ctx.log('warn', `[Bench] ${m}`))
    const ctl = new AbortController()
    this.ctx.log('info', `[Bench] Capturing ${assignments.length} assignment(s) of ${course} (read-only, background tabs${only === 'item-acts' ? ', editor states only' : only === 'pages' ? ', pages only, nothing clicked' : ''})`)
    for (const [i, a] of assignments.entries()) {
      this.ctx.log('info', `[Bench] ${i + 1}/${assignments.length} "${a.title.slice(0, 70)}"`)
      const mode = this.benchMode(ai, judge)
      capture.scope = `${mode}:${a.id}`
      if (only === 'item-acts') {
        await this.captureItemActs({ capture, browser, fromTab, a, serializeJs, signal: ctl.signal, ai })
        capture.save()
        continue
      }
      if (only === 'pages') {
        const got = await savePageOnly(browser, fromTab, a.url, ctl.signal)
        if (got === 'signed-out') {
          capture.dropScope(capture.scope)
          capture.save()
          this.ctx.log('warn', '[Bench] Signed out of the portal (its sign-in page came back) — capture stopped. Sign in and run it again.')
          return
        }
        this.ctx.log(got === 'saved' ? 'info' : 'warn', `[Bench]   page ${got === 'saved' ? 'saved' : 'did not open'}`)
        capture.save()
        continue
      }
      const res = await runGroundingCase({
        browser,
        fromTab,
        assignment: a,
        course,
        courseUrl,
        store: new CourseModel(null).sources,
        signal: ctl.signal,
        otherAssignmentTitles: assignments.map((x) => x.title),
        ...this.benchAi(ai, judge)
      }).catch((err: unknown) => {
        this.ctx.log('warn', `[Bench] "${a.title.slice(0, 60)}" failed: ${err instanceof Error ? err.message.slice(0, 160) : String(err)}`)
        return null
      })
      if (res?.signedOut) {
        capture.dropScope(capture.scope)
        capture.save()
        this.ctx.log('warn', '[Bench] Signed out of the portal (its sign-in page came back) — capture stopped, nothing from this run kept. Sign in and run it again.')
        return
      }
      if (res) {
        capture.index.live = capture.index.live ?? {}
        capture.index.live[mode] = { ...(capture.index.live[mode] ?? {}), [a.id]: { verdict: res.verdict, sources: res.sources.map((s) => s.title), log: res.log } }
        this.ctx.log('info', `[Bench]   live (${mode}): ${res.verdict} — ${res.reasons.join('; ')} (${res.sources.length} source(s), ${Math.round(res.ms / 1000)}s)`)
      }
      capture.save()
      // The course-first lookup reads pages the click-navigation above never visits (an outside page
      // the assignment's unit links to; on a portal with no connector, the walk through the
      // course's table of contents — outline-source.ts). Run it once through the same recording
      // browser, read-only and with no model, so a replay finds those pages and clicks too
      if (/^https?:\/\//i.test(courseUrl)) {
        const storeDir = mkdtempSync(join(tmpdir(), 'af-cf-capture-'))
        try {
          const cf = await runCourseFirstProbeCase({ browser, fromTab, assignment: a, course, courseUrl, store: new CourseModel(storeDir).tree, signal: ctl.signal, reader })
          this.ctx.log('info', `[Bench]   course-first: ${cf.outcome} — ${(cf.packed || []).length} source(s) (its pages saved)`)
        } catch (err: unknown) {
          this.ctx.log('warn', `[Bench]   course-first pass failed: ${err instanceof Error ? err.message.slice(0, 160) : String(err)}`)
        } finally {
          rmSync(storeDir, { recursive: true, force: true })
        }
        capture.save()
      }
      // Open writing: also save the page after the product's own reveal click (eval item tab)
      await this.captureItemActs({ capture, browser, fromTab, a, serializeJs, signal: ctl.signal, ai })
      capture.save()
    }
    capture.save()
    this.ctx.log('success', `[Bench] Capture saved: ${Object.keys(capture.index.pages).length} page state(s), ${Object.keys(capture.index.fetchInTab).length + Object.keys(capture.index.fetchPublic).length} document(s)`)
  }

  /**
   * Item acts (bench/course-capture.ts; docs/quality/process.md §0) for one assignment, live. Only
   * for a page the product treats as open writing (`detectOpenWritingTask` on its own read of the
   * page and the item's hand-in, as the product calls it). In a background tab it runs the PRODUCT's
   * own `revealWritingEditor`, so exactly the control the product would click in Review First is
   * clicked: before the click the control must be reveal-class (`classifyControl`) and allowed by the
   * Review First gate (`gateControlClick`), else nothing is clicked and the capture stops. When no
   * word rule knows a compose control and the request has `ai: true`, it asks the task chooser as the
   * product does (bench/item-act-chooser.ts): the Review First gate at the chooser's own stage
   * (`WRITING_CHOOSER_STAGE`, which lets the pick open the editor though no rule places the control),
   * never a persisting control, judged by outcome; the saved act is marked `by: 'task-chooser'`.
   * After the click the page (frames included) is saved as an item act. Nothing is ever typed. If no
   * editor appears in the background, the tab is brought to the front once, the reveal is retried
   * once, and the tab the student had active is restored. A tab that stays open after closing (a page pop-up asked first)
   * is left as it is — never answered (browser/page-dialog.ts) — and reported.
   */
  protected async captureItemActs(p: {
    capture: CourseCaptureStore
    browser: GroundingBrowser
    fromTab: BrowserTabTarget
    a: CapturedAssignment
    serializeJs: string
    signal: AbortSignal
    /** Ask the task chooser when no word rule knows a compose control (the capture request's `ai`) */
    ai: boolean
  }): Promise<void> {
    const { capture, a, signal } = p
    let clicks = 0
    let saved = false
    let leftOpen = 0
    let chooserNote = ''
    const chooserKey = p.ai ? this.ctx.store.getApiKey().key : ''
    const attempt = async (inFront: boolean): Promise<'revealed' | 'not-writing' | 'has-editor' | 'no-control' | 'gate-stop' | 'not-found' | 'no-tab'> => {
      const tab = await p.browser.open(p.fromTab, a.url, signal, 30_000)
      if (!tab) return 'no-tab'
      const opened: BrowserTabTarget[] = [tab]
      let tabNow: BrowserTabTarget = tab
      try {
        if (inFront) await bringBrowserTabToFront(tab)
        const snap = await recaptureBrowserDomSnapshot(tab)
        const task = detectOpenWritingTask({ title: a.title, itemType: a.itemType, pageText: snap?.documentText, handIn: a.handIn })
        if (!task.isWriting) return 'not-writing'
        // The product reveals only when no editor is on the page yet
        if (snap && findWritingEditor(snap.fields)) return 'has-editor'
        let lastMap: Awaited<ReturnType<typeof captureBrowserUniversalActionMap>> = null
        let gateStop = false
        let clicked: ItemActControl | null = null
        let by: ItemAct['by']
        const describe = async (id: string): Promise<ItemActControl | null> => {
          let d: { found?: boolean; label?: string; role?: string; tag?: string } = {}
          try {
            d = JSON.parse((await executeInLockedTab(tabNow, buildDescribeNavControlScript(id))) || '{}')
          } catch {
            d = {}
          }
          return d.found && d.label ? { label: d.label, ...(d.role ? { role: d.role } : {}), ...(d.tag ? { tag: d.tag } : {}) } : null
        }
        const clickNow = async (id: string, control: ItemActControl, stage: string): Promise<{ ok: boolean }> => {
          // Every click passes the gate here, whichever way it was chosen (the word rules or the task
          // chooser), at the stage the product asks for that way of choosing
          const el = lastMap?.elements.find((e) => e.id === id)
          const desc = el ? navControlDescription(el) : { id, label: control.label, ...(control.role ? { role: control.role } : {}), ...(control.tag ? { tag: control.tag } : {}) }
          const gate = gateControlClick(desc, 'fill-and-review', { path: 'bench', stage })
          if (!gate.allowed) {
            gateStop = true
            return { ok: false }
          }
          const c = await clickAndFollowNewTab(tabNow, id, signal, gate.ticket!)
          if (c.ok) {
            clicks += 1
            clicked = control
            if (c.openedNewTab) opened.push(c.target)
            tabNow = c.target
          }
          return c
        }
        const rev = await revealWritingEditor({
          captureActionMap: async () => (lastMap = await captureBrowserUniversalActionMap(tabNow)),
          click: async (id) => {
            const el = lastMap?.elements.find((e) => e.id === id)
            const desc = navControlDescription(el)
            if (!el || classifyControl(desc).effect !== 'reveal' || !previewControlClick(desc, 'fill-and-review').allowed) {
              gateStop = true
              return { ok: false }
            }
            const control = await describe(id)
            if (!control) {
              gateStop = true
              return { ok: false }
            }
            return clickNow(id, control, 'reveal')
          },
          recapture: () => recaptureBrowserDomSnapshot(tabNow),
          wait: (ms) => delay(ms, signal),
          signal
        })
        if (gateStop) return 'gate-stop'
        let revealed = rev.outcome === 'revealed'
        if (rev.outcome === 'no-reveal-control') {
          // No word rule knows a compose control: the product asks the task chooser (only with `ai`)
          const settings = this.ctx.store.getSettings()
          const res = await openEditorByChooserForCapture({
            ai: Boolean(chooserKey),
            task,
            before: snap?.fields ?? [],
            captureActionMap: () => captureBrowserUniversalActionMap(tabNow),
            decide: ({ actionMap, goal, unansweredCount }) =>
              decideUniversalTaskStep({
                apiKey: chooserKey,
                backupApiKey: this.ctx.getBackupKey(),
                model: settings.model,
                actionMap,
                taskTitle: `${capture.index.course} — ${a.title}`,
                completionMode: 'fill-and-review',
                stage: 'before-solve',
                unansweredCount,
                goal,
                signal
              }),
            describe,
            click: clickNow,
            recapture: () => recaptureBrowserDomSnapshot(tabNow),
            wait: (ms) => delay(ms, signal),
            signal
          })
          chooserNote = ` — ${res.reason}`
          if (res.outcome === 'not-asked' || res.outcome === 'no-pick') return 'no-control'
          if (res.outcome === 'gate-stop') return 'gate-stop'
          if (res.outcome === 'click-failed') return 'not-found'
          by = 'task-chooser'
          revealed = res.outcome === 'opened'
          if (!revealed) return 'not-found'
        }
        const control = clicked as ItemActControl | null
        if (control) {
          // A rich-text editor keeps loading after its first field shows (a plain box is swapped for
          // the editor frame, whose container stays hidden until it is ready). Save the state only
          // once the page's fields have stopped changing, or the replay holds a half-loaded editor.
          let lastSig = ''
          let stable = 0
          let editorReady = false
          for (let i = 0; i < 12 && stable < 2 && !signal.aborted; i += 1) {
            await delay(900, signal)
            const s = await recaptureBrowserDomSnapshot(tabNow)
            const sig = (s?.fields ?? []).map((f) => `${f.kind}:${f.label ?? ''}`).join('|')
            stable = sig === lastSig ? stable + 1 : 0
            lastSig = sig
            editorReady = Boolean(s && findWritingEditor(s.fields))
          }
          // Some editors finish loading only in a visible tab (the product shows the tab for a writing
          // task). No editor among the settled fields = not captured: the caller retries in front.
          this.ctx.log('info', `[Bench]   item acts: settled fields — ${lastSig.slice(0, 160) || 'none'}`)
          if (!editorReady) return 'not-found'
          const raw = await executeInLockedTab(tabNow, p.serializeJs).catch(() => '')
          // Keyed by the address the student's tab showed and the one the checklist links to
          const keys = [...new Set([tab.url, a.url])]
          for (const k of keys) if (raw && capture.putItemAct(k, control, raw, undefined, by)) saved = true
        }
        return revealed ? 'revealed' : 'not-found'
      } finally {
        for (const t of opened.reverse()) {
          await p.browser.close(t).catch(() => undefined)
          const still = await listBrowserWindowTabs(t.appName, t.engine, t.windowId).catch(() => [] as BrowserTabTarget[])
          if (still.some((x) => String(x.tabId) === String(t.tabId))) leftOpen += 1
        }
      }
    }
    let outcome = await attempt(false)
    let inFront = false
    if (outcome === 'not-found' && !signal.aborted) {
      inFront = true
      outcome = await attempt(true)
      await bringBrowserTabToFront(p.fromTab).catch(() => 'unknown')
    }
    const WHAT: Record<typeof outcome, string> = {
      revealed: `editor captured: yes${inFront ? ' (tab in front)' : ''}`,
      'not-writing': 'not open writing — skipped',
      'has-editor': 'editor already on the page — nothing to click',
      'no-control': 'editor captured: no (no compose / new-post control)',
      'gate-stop': 'editor captured: no (the control is not one the capture may click in Review First — stopped, nothing clicked)',
      'no-tab': 'editor captured: no (page did not open)',
      'not-found': 'editor captured: no (no editor appeared)'
    }
    const what = `${WHAT[outcome]}${outcome === 'not-writing' || outcome === 'has-editor' ? '' : chooserNote}`
    this.ctx.log(outcome === 'revealed' || outcome === 'not-writing' || outcome === 'has-editor' ? 'info' : 'warn', `[Bench]   item acts: ${what}; ${clicks} click(s)${saved ? ', state saved' : ''}`)
    if (leftOpen) {
      this.ctx.log('warn', `[Bench]   ${leftOpen} capture tab(s) stayed open — the page may be asking before it closes (a pop-up). AutoFill never answers it: close that tab yourself.`)
    }
  }

  protected async replayCourseGrounding(dir: string, ai: boolean, ids: string[] | undefined, sequential: boolean, judge = false): Promise<void> {
    const capture = new CourseCaptureStore(dir)
    const { course, courseUrl } = capture.index
    const cases = capture.index.assignments.filter((a) => !ids?.length || ids.includes(a.id))
    const ctl = new AbortController()
    const shared = sequential ? new CourseModel(null).sources : null
    const results: Array<GroundingCaseResult & { misses: ReplayMiss[]; live: { verdict: string; sources: string[] } | null; sameAsLive: boolean | null }> = []
    const mode = this.benchMode(ai, judge)
    const otherAssignmentTitles = capture.index.assignments.map((x) => x.title)
    this.ctx.log('info', `[Bench] Replaying grounding for ${cases.length} assignment(s) of ${course} offline (${mode === 'judged' ? 'AI ranking + grounding judge' : ai ? 'with AI ranking' : 'rules only'}${sequential ? ', shared store' : ''})`)
    clearReplayServing()
    for (const a of cases) {
      const misses: ReplayMiss[] = []
      // A judged run replays its own captured path; without one, the AI run's pages are the closest
      capture.scope = `${mode === 'judged' && !capture.index.live?.judged ? 'ai' : mode}:${a.id}`
      const browser = createReplayBrowser({ store: capture, makeWindow: makeReplayWindow, setServing: setReplayServing, misses })
      try {
        const res = await runGroundingCase({
          browser,
          fromTab: { appName: 'replay', engine: 'chromium', windowId: 'replay', tabId: '0', url: courseUrl, title: '' },
          assignment: a,
          course,
          courseUrl,
          store: shared ?? new CourseModel(null).sources,
          signal: ctl.signal,
          otherAssignmentTitles,
          ...this.benchAi(ai, judge)
        })
        const live = capture.index.live?.[mode]?.[a.id]
        const sameAsLive = live ? live.sources.join('|') === res.sources.map((s) => s.title).join('|') : null
        results.push({ ...res, misses, live: live ?? null, sameAsLive })
        const src = res.sources.map((s) => `"${s.title.slice(0, 40)}"${s.noise ? ` [${s.noise}]` : s.admin ? ' [admin]' : ''}`).join(', ') || '—'
        const judged = res.judge ? ` | judge: ${res.judge.enough ? 'enough' : `missing ${res.judge.lookFor.map((x) => `"${x.slice(0, 40)}"`).join(', ') || '?'}`} (${res.judge.calls} call(s), ${res.judge.lookups} lookup(s))` : ''
        this.ctx.log(res.verdict === 'FAIL' ? 'warn' : 'info', `[Bench] ${res.verdict.padEnd(4)} ${a.title.slice(0, 60)} — ${res.reasons.join('; ')} | writer got: ${src}${judged}${misses.length ? ` | ${misses.filter((m) => m.kind !== 'page-approx').length} not captured, ${misses.filter((m) => m.kind === 'page-approx').length} approx` : ''}${sameAsLive === null ? '' : sameAsLive ? ' | = live' : ` | live was ${live?.verdict}: ${live?.sources.map((t) => `"${t.slice(0, 30)}"`).join(', ') || '—'}`}`)
      } finally {
        browser.closeAll()
        clearReplayServing()
      }
    }
    const tally = (v: string): number => results.filter((r) => r.verdict === v).length
    const out = join(dir, `replay-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
    writeFileSync(out, JSON.stringify({ ai, judge, mode, sequential, results }, null, 2), { mode: 0o600 })
    const noise = results.reduce((n, r) => n + r.sources.filter((s) => s.noise).length, 0)
    const sent = results.reduce((n, r) => n + r.sources.length, 0)
    const compared = results.filter((r) => r.sameAsLive !== null)
    const fidelity = compared.length ? ` · replay = live on ${compared.filter((r) => r.sameAsLive).length}/${compared.length}` : ''
    this.ctx.log('success', `[Bench] Grounding replay (${mode}): ${tally('PASS')} PASS · ${tally('WARN')} WARN · ${tally('FAIL')} FAIL of ${results.length} · noise ${noise}/${sent} source(s) sent · ${results.reduce((n, r) => n + r.misses.filter((m) => m.kind !== 'page-approx').length, 0)} uncaptured${fidelity} — details in ${out.split('/').slice(-2).join('/')}`)
  }

  /**
   * Benchmark baseline (roadmap M3, dev harness only): what a student gets by pasting the assignment
   * into a chatbot — the same model the app uses, no course material, no checks, no voice. Runs on
   * the app's own key; the key never leaves the main process.
   */
  async runBenchmarkBaseline(input: {
    prompt: string
    taskRole?: 'solve-turbo' | 'deliverable'
  }): Promise<{ ok: boolean; text?: string; model?: string; error?: string }> {
    const key = this.ctx.store.getApiKey().key
    if (!key) return { ok: false, error: 'No API key saved in the app' }
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 180_000)
    try {
      const res = await withRateLimitPause(
        () =>
          generateStructuredJson({
            apiKey: key,
            backupApiKey: this.ctx.getBackupKey(),
            tier: 'turbo',
            taskRole: input.taskRole || 'solve-turbo',
            systemInstruction:
              'You are a helpful assistant. Do exactly what the user asks. Reply with JSON only: {"answer": "<your complete response, as you would write it in a chat>"}.',
            promptText: input.prompt,
            maxOutputTokens: 8192,
            signal: ctl.signal
          }),
        ctl.signal
      )
      let text = res.text
      try {
        const parsed = JSON.parse(res.text) as { answer?: unknown }
        if (typeof parsed.answer === 'string') text = parsed.answer
      } catch {
        // keep the raw text
      }
      return { ok: true, text, model: res.model }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message.slice(0, 200) : String(err) }
    } finally {
      clearTimeout(timer)
    }
  }

  async analyzeVoice(): Promise<{ ok: boolean; state: AutoFillState; error?: string }> {
    const { key: apiKey } = this.ctx.store.getApiKey()
    if (!apiKey) {
      return {
        ok: false,
        state: this.ctx.getState(),
        error: 'Add an API key under Settings → Advanced first to generate your Voice Blueprint.'
      }
    }
    const settings = this.ctx.store.getSettings()
    const profile = this.ctx.voiceStore.getProfile()
    try {
      const { summary, avoidWords } = await analyzeVoiceProfile({
        apiKey,
        backupApiKey: this.ctx.getBackupKey(),
        model: settings.model,
        samples: profile.samples,
        metrics: profile.metrics
      })
      this.ctx.voiceStore.saveAnalysis(summary, avoidWords)
      return { ok: true, state: this.ctx.getState() }
    } catch (error) {
      return {
        ok: false,
        state: this.ctx.getState(),
        error: error instanceof Error ? error.message : 'Could not analyze writing voice.'
      }
    }
  }

  async testVoice(prompt: string): Promise<WritingVoiceTestResult> {
    const { key: apiKey } = this.ctx.store.getApiKey()
    if (!apiKey) {
      return {
        ok: false,
        error: 'Add an API key under Settings → Advanced first to preview your writing voice.'
      }
    }
    const settings = this.ctx.store.getSettings()
    const profile = this.ctx.voiceStore.getProfile()
    try {
      return await testWritingVoice({
        apiKey,
        backupApiKey: this.ctx.getBackupKey(),
        model: settings.model,
        profile,
        prompt
      })
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Could not generate preview.'
      }
    }
  }

  openPortalUrl(url: string): void {
    if (!/^https?:\/\//i.test(url)) return
    void shell.openExternal(url)
  }

  /** The tab the last task worked in, for the dev harness (null before any task ran). */
  getLastTaskTab(): BrowserTabTarget | null {
    return this.ctx.lastTaskTab
  }

  openLocalPath(filePath: string): void {
    const allowedRoot = resolve(deliverablesRoot())
    const resolved = resolve(filePath)
    if (
      resolved !== allowedRoot &&
      !resolved.startsWith(`${allowedRoot}/`) &&
      !resolved.startsWith(`${allowedRoot}\\`)
    ) {
      return
    }
    void shell.openPath(resolved).then((errStr) => {
      if (errStr) this.ctx.log('warn', `Could not open "${resolved}": ${errStr}`)
    })
  }

  /**
   * In-app Refine: rebuild an already-generated deliverable in place from a 1-line tweak,
   * reusing the grounded course materials saved in its .blueprint.json. No tab switching,
   * no copy-pasting, no re-grounding — the whole point is to beat ChatGPT's back-and-forth.
   */
  async refineDeliverable(input: RefineDeliverableInput): Promise<RefineDeliverableResult> {
    if (this.ctx.run) {
      return { ok: false, error: 'Another task is currently running — stop or wait for it first.' }
    }
    const folderPath = (input.folderPath || '').trim()
    if (!folderPath) {
      return { ok: false, error: 'No deliverable folder to refine.' }
    }
    // Same allow-list guard as openLocalPath: never write outside the deliverables root.
    const allowedRoot = resolve(deliverablesRoot())
    const resolved = resolve(folderPath)
    if (
      resolved !== allowedRoot &&
      !resolved.startsWith(`${allowedRoot}/`) &&
      !resolved.startsWith(`${allowedRoot}\\`)
    ) {
      return { ok: false, error: 'That folder is outside the AutoFill Deliverables directory.' }
    }
    const refinementPrompt = (input.refinementPrompt || '').trim()
    if (!refinementPrompt) {
      return { ok: false, error: 'Type a one-line tweak describing what to change.' }
    }
    const { key: apiKey } = this.ctx.store.getApiKey()
    if (!apiKey) {
      return {
        ok: false,
        error: 'Add an API key under Settings → Advanced first to refine deliverables.'
      }
    }
    const settings = this.ctx.store.getSettings()
    const refineStarted = Date.now()
    const countBlueprintWords = (folder: string): number => {
      const stored = loadStoredBlueprint(folder)?.blueprint
      if (!stored) return 0
      const parts: string[] = []
      for (const sec of stored.sections || []) {
        if (sec.heading) parts.push(sec.heading)
        if (Array.isArray(sec.paragraphs)) parts.push(...sec.paragraphs)
      }
      for (const sl of stored.slides || []) {
        if (sl.heading) parts.push(sl.heading)
        if (Array.isArray(sl.bullets)) parts.push(...sl.bullets)
        if (sl.speakerNotes) parts.push(sl.speakerNotes)
      }
      return parts.join(' ').trim().split(/\s+/).filter(Boolean).length
    }
    const wordsBefore = countBlueprintWords(resolved)
    const ac = new AbortController()
    this.ctx.run = ac
    this.ctx.registerAbortKey()
    this.ctx.setStatus('thinking')
    this.ctx.emitHud('Refining deliverable…', 'working')
    this.ctx.emitOverlay(
      'solving',
      'Refining deliverable',
      'Rebuilding files in place from your tweak…',
      0,
      1,
      true
    )
    let refineReceipt: { changeReceipt: string; canUndo: boolean; guardNote?: string } | undefined
    try {
      const summary = await refineDeliverableFromFeedback({
        apiKey,
        backupApiKey: this.ctx.getBackupKey(),
        model: settings.model,
        folderPath: resolved,
        course: (input.course || '').trim(),
        assignmentTitle: (input.assignmentTitle || '').trim() || 'Assignment Deliverable',
        refinementPrompt,
        critiqueTags: Array.isArray(input.critiqueTags) ? input.critiqueTags : undefined,
        courseSources:
          input.groundedSources && input.groundedSources.length > 0
            ? input.groundedSources
            : undefined,
        writingVoice: this.ctx.voiceStore.getProfile(),
        saveUndoBackup: true,
        onReceipt: (r) => {
          refineReceipt = r
        },
        signal: ac.signal,
        onRateLimitWait: (sec) => {
          this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.ctx.emitPause(sec,
            `Resuming in ${formatWaitDuration(sec)}…`,
            this.ctx.aiPauseReason(),
            0,
            1,
            true
          )
        }
      })
      if (ac.signal.aborted) {
        return { ok: false, error: 'Stopped refining deliverable.' }
      }
      this.ctx.logDeliverableIntegrity(summary.folderPath)
      // Preserve the grounded-sources badge if the refine pass didn't re-attach it.
      if (input.groundedSources && input.groundedSources.length > 0 && !summary.groundedSources) {
        summary.groundedSources = input.groundedSources
      }
      this.applyRefinedDeliverable(resolved, summary)
      const wordsAfter = countBlueprintWords(resolved)
      const lengthDeltaRatio = wordsBefore > 0 && wordsAfter > 0 ? wordsAfter / wordsBefore : undefined
      const round = (this.ctx.refineRoundsByFolder.get(resolved) ?? 0) + 1
      this.ctx.refineRoundsByFolder.set(resolved, round)
      const critiqueTags = Array.isArray(input.critiqueTags) ? input.critiqueTags : []
      if (critiqueTags.length > 0) {
        const biasResult = this.ctx.voiceStore.recordCritiqueTags(
          input.taskType || summary.kind || 'paper',
          resolved,
          critiqueTags
        )
        if (biasResult.newlyApplied.length > 0) {
          this.ctx.log(
            'info',
            `[Voice] Auto-learned style preference from repeat feedback: ${biasResult.newlyApplied.join(' · ')}`
          )
        }
      }
      if (settings.engagementLogEnabled) {
        const profile = this.ctx.voiceStore.getProfile()
        this.ctx.engagementLog.append(true, {
          installId: this.ctx.store.getRotatingEngagementInstallId(),
          taskType: input.taskType || summary.kind || 'other',
          autonomyMode: 'refine',
          voiceSource: this.ctx.voiceSourceForEngagement(),
          styleVector: profile.styleVector,
          critiqueTags,
          freeTextUsed: Boolean(refinementPrompt),
          revisionRound: round,
          lengthDeltaRatio,
          acceptedWithoutFurtherEdit: false,
          resolutionStrategy: 'refine-in-place',
          resolutionSuccess: true,
          timeToSettleMs: Date.now() - refineStarted
        })
      }
      const labels = summary.files.map((f) => f.label).join(' + ')
      this.ctx.log(
        'success',
        `[Refine] Rebuilt deliverable (${labels || summary.kind}) in place → ${summary.folderPath}${refineReceipt?.changeReceipt ? ` · ${refineReceipt.changeReceipt}` : ''}`
      )
      this.ctx.emitHud('Deliverable refined', 'success', 4000)
      this.ctx.emitOverlay(
        'done',
        'Deliverable refined',
        refineReceipt?.changeReceipt || labels || 'Files updated in place',
        summary.files.length,
        summary.files.length,
        false,
        4500
      )
      return {
        ok: true,
        summary,
        changeReceipt: refineReceipt?.changeReceipt,
        canUndo: refineReceipt?.canUndo,
        guardNote: refineReceipt?.guardNote
      }
    } catch (error) {
      if (ac.signal.aborted || isAbortLikeError(error)) {
        return { ok: false, error: 'Stopped refining deliverable.' }
      }
      const message = error instanceof Error ? error.message : 'Could not refine deliverable.'
      this.ctx.emitHud('Refine failed', 'warn', 4000)
      this.ctx.emitOverlay('error', 'Refine failed', message, 0, 1, false, 4500)
      this.ctx.log('error', `[Refine] ${message}`)
      return { ok: false, error: message }
    } finally {
      this.ctx.unregisterAbortKey()
      if (this.ctx.run === ac) this.ctx.run = null
      if (this.ctx.status !== 'error') this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
    }
  }

  /** Patch the refined summary back into the quick-fill record and any matching mission item (incl. item.result). */
  protected applyRefinedDeliverable(folderPath: string, summary: PortalDeliverableSummary): void {
    const norm = resolve(folderPath)
    if (
      this.ctx.lastDeliverable &&
      resolve(this.ctx.lastDeliverable.summary.folderPath) === norm
    ) {
      this.ctx.lastDeliverable = { ...this.ctx.lastDeliverable, summary }
    }
    let missionChanged = false
    if (this.ctx.mission) {
      for (const item of this.ctx.mission.items) {
        const matchDeliverable = item.deliverable && resolve(item.deliverable.folderPath) === norm
        const matchResult = item.result?.folderPath && resolve(item.result.folderPath) === norm
        if (matchDeliverable || matchResult) {
          item.deliverable = summary
          if (item.result) {
            item.result = {
              ...item.result,
              folderPath: summary.folderPath,
              files: summary.files
            }
          }
          missionChanged = true
        }
      }
    }
    if (missionChanged) this.ctx.broadcastMission()
  }

  /** Restores the previous deliverable version backed up right before Refine. */
  async undoRefineDeliverable(folderPath: string): Promise<UndoRefineDeliverableResult> {
    if (this.ctx.run) {
      return { ok: false, error: 'Wait for the current task to finish first.' }
    }
    const trimmed = (folderPath || '').trim()
    if (!trimmed) return { ok: false, error: 'No deliverable folder to restore.' }
    const allowedRoot = resolve(deliverablesRoot())
    const resolved = resolve(trimmed)
    if (
      resolved !== allowedRoot &&
      !resolved.startsWith(`${allowedRoot}/`) &&
      !resolved.startsWith(`${allowedRoot}\\`)
    ) {
      return { ok: false, error: 'That folder is outside the AutoFill Deliverables directory.' }
    }
    const restored = restoreDeliverableUndoSnapshot(resolved)
    if (!restored) {
      return { ok: false, error: 'No earlier version is saved to undo.' }
    }
    this.applyRefinedDeliverable(resolved, restored)
    this.ctx.log('info', `[Refine] Restored previous deliverable version → ${resolved}`)
    return { ok: true, summary: restored }
  }

  /** Targeted in-place revision for a finished discussion post or open-writing draft. */
  async refineWritingDraft(input: RefineWritingDraftInput): Promise<RefineWritingDraftResult> {
    if (this.ctx.run) {
      return { ok: false, error: 'Another task is currently running — stop or wait for it first.' }
    }
    const itemId = (input.itemId || '').trim()
    const refinementPrompt = (input.refinementPrompt || '').trim()
    if (!itemId || !refinementPrompt) {
      return { ok: false, error: 'Pick a quick fix or type what you want changed.' }
    }
    const item = this.ctx.mission?.items.find((i) => i.id === itemId)
    const existing = item?.result?.written
    if (!item || !item.result || !existing || existing.length === 0) {
      return { ok: false, error: 'No drafted text found for this task.' }
    }
    const { key: apiKey } = this.ctx.store.getApiKey()
    if (!apiKey) {
      return { ok: false, error: 'Add an API key under Settings → Advanced first.' }
    }

    const settings = this.ctx.store.getSettings()
    const refineStarted = Date.now()
    const wordsBefore = countWrittenWords(existing)
    const ac = new AbortController()
    this.ctx.run = ac
    this.ctx.registerAbortKey()
    this.ctx.setStatus('thinking')
    this.ctx.emitHud('Revising draft…', 'working')
    this.ctx.emitOverlay('solving', 'Revising draft', 'Applying your fix…', 0, 1, true)
    try {
      const courseSnippets = this.ctx.courseModel.sources.listForCourse(item.course || '')
      const courseContextBlock = courseSnippets
        .slice(0, 6)
        .map((s) => `### ${s.title}\n${s.excerpt.slice(0, 2_500)}`)
        .join('\n\n')

      const guarded = await refineWritingDraftText({
        apiKey,
        backupApiKey: this.ctx.getBackupKey(),
        model: settings.model,
        course: item.course || '',
        title: item.title,
        existing,
        refinementPrompt,
        critiqueTags: Array.isArray(input.critiqueTags) ? input.critiqueTags : undefined,
        courseContextBlock: courseContextBlock || undefined,
        writingVoice: this.ctx.voiceStore.getProfile(),
        signal: ac.signal
      })
      if (ac.signal.aborted) {
        return { ok: false, error: 'Stopped revising draft.' }
      }

      // Backup current text + any saved .md draft files for 1-click Undo
      const fileBackups: Array<{ path: string; content: string }> = []
      const allowedRoot = resolve(deliverablesRoot())
      for (const f of item.result.files || []) {
        if (!f.path.endsWith('.md')) continue
        const p = resolve(f.path)
        if (!p.startsWith(`${allowedRoot}/`) && !p.startsWith(`${allowedRoot}\\`)) continue
        try {
          if (existsSync(p)) {
            fileBackups.push({ path: p, content: readFileSync(p, 'utf8') })
          }
        } catch {
          // Best effort
        }
      }
      this.ctx.writingUndoSnapshots.set(item.id, {
        written: existing.map((w) => ({ ...w })),
        draftStart: item.result.draftStart,
        fileBackups
      })

      // Update task result & any saved .md draft file in place
      item.result = {
        ...item.result,
        written: guarded.written,
        draftStart: (guarded.written[guarded.written.length - 1]?.text || guarded.written[0]?.text || '').slice(0, 240)
      }
      if (fileBackups.length > 0) {
        const mdBody = [
          `# ${item.title}`,
          '',
          ...guarded.written.flatMap((w) => [w.label ? `## ${w.label}` : '', w.text, ''])
        ]
          .filter((line, idx, arr) => line !== '' || arr[idx - 1] !== '')
          .join('\n')
        try {
          writeFileSync(fileBackups[0].path, mdBody, 'utf8')
        } catch {
          // Best effort
        }
      }
      this.ctx.broadcastMission()

      const wordsAfter = countWrittenWords(guarded.written)
      const lengthDeltaRatio = wordsBefore > 0 && wordsAfter > 0 ? wordsAfter / wordsBefore : undefined
      const critiqueTags = Array.isArray(input.critiqueTags) ? input.critiqueTags : []
      if (critiqueTags.length > 0) {
        const biasResult = this.ctx.voiceStore.recordCritiqueTags(
          item.itemType || 'discussion',
          item.id,
          critiqueTags
        )
        if (biasResult.newlyApplied.length > 0) {
          this.ctx.log(
            'info',
            `[Voice] Auto-learned style preference from repeat feedback: ${biasResult.newlyApplied.join(' · ')}`
          )
        }
      }
      if (settings.engagementLogEnabled) {
        const profile = this.ctx.voiceStore.getProfile()
        this.ctx.engagementLog.append(true, {
          installId: this.ctx.store.getRotatingEngagementInstallId(),
          taskType: 'discussion',
          autonomyMode: 'refine',
          voiceSource: this.ctx.voiceSourceForEngagement(),
          styleVector: profile.styleVector,
          critiqueTags,
          freeTextUsed: Boolean(refinementPrompt),
          revisionRound: 1,
          lengthDeltaRatio,
          acceptedWithoutFurtherEdit: false,
          resolutionStrategy: 'refine-in-place',
          resolutionSuccess: true,
          timeToSettleMs: Date.now() - refineStarted
        })
      }

      this.ctx.log('success', `[Refine] Updated draft for "${item.title}" · ${guarded.changeReceipt}`)
      this.ctx.emitHud('Draft updated', 'success', 3500)
      this.ctx.emitOverlay('done', 'Draft updated', guarded.changeReceipt, 1, 1, false, 4000)
      return {
        ok: true,
        mission: this.ctx.mission ? { ...this.ctx.mission, items: this.ctx.mission.items.map((i) => ({ ...i })) } : null,
        changeReceipt: guarded.changeReceipt,
        canUndo: true,
        guardNote: guarded.guardNote
      }
    } catch (error) {
      if (ac.signal.aborted || isAbortLikeError(error)) {
        return { ok: false, error: 'Stopped revising draft.' }
      }
      const message = error instanceof Error ? error.message : 'Could not revise draft.'
      this.ctx.emitHud('Revision failed', 'warn', 3500)
      this.ctx.emitOverlay('error', 'Revision failed', message, 0, 1, false, 4000)
      this.ctx.log('error', `[Refine] ${message}`)
      return { ok: false, error: message }
    } finally {
      this.ctx.unregisterAbortKey()
      if (this.ctx.run === ac) this.ctx.run = null
      if (this.ctx.status !== 'error') this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
    }
  }

  /**
   * Optional one-click Humanizer: rewrites a drafted open-writing / discussion answer so it reads
   * more naturally, preserving My Voice and meaning. Only ever called on the student's own click —
   * never automatically. Shares the writing-draft undo snapshot, so `undoRefineWritingDraft` undoes it.
   */
  async humanizeWritingDraft(input: HumanizeWritingDraftInput): Promise<RefineWritingDraftResult> {
    if (this.ctx.run) {
      return { ok: false, error: 'Another task is currently running — stop or wait for it first.' }
    }
    const itemId = (input.itemId || '').trim()
    const item = itemId ? this.ctx.mission?.items.find((i) => i.id === itemId) : undefined
    const existing = item?.result?.written
    if (!item || !item.result || !existing || existing.length === 0) {
      return { ok: false, error: 'No drafted text found for this task.' }
    }
    const { key: apiKey } = this.ctx.store.getApiKey()
    if (!apiKey) {
      return { ok: false, error: 'Add an API key under Settings → Advanced first.' }
    }
    const strength: HumanizerStrength =
      input.strength === 'light' || input.strength === 'strong' ? input.strength : 'standard'

    const settings = this.ctx.store.getSettings()
    const ac = new AbortController()
    this.ctx.run = ac
    this.ctx.registerAbortKey()
    this.ctx.setStatus('thinking')
    this.ctx.emitHud('Making it sound more natural…', 'working')
    this.ctx.emitOverlay('solving', 'Humanizing', 'Making it sound more natural…', 0, 1, true)
    try {
      const courseSnippets = this.ctx.courseModel.sources.listForCourse(item.course || '')
      const courseContextBlock = courseSnippets
        .slice(0, 6)
        .map((s) => `### ${s.title}\n${s.excerpt.slice(0, 2_500)}`)
        .join('\n\n')

      const result = await humanizeWritingDraftText({
        apiKey,
        backupApiKey: this.ctx.getBackupKey(),
        model: settings.model,
        course: item.course || '',
        title: item.title,
        existing,
        strength,
        courseContextBlock: courseContextBlock || undefined,
        writingVoice: this.ctx.voiceStore.getProfile(),
        signal: ac.signal
      })
      if (ac.signal.aborted) {
        return { ok: false, error: 'Stopped before changing your draft.' }
      }
      if (result.rejectedReason) {
        return { ok: false, error: result.rejectedReason }
      }
      if (!result.anyApplied) {
        this.ctx.emitHud('Already reads naturally', 'success', 3500)
        this.ctx.emitOverlay('done', 'No change needed', result.changeReceipt, 1, 1, false, 4000)
        return {
          ok: true,
          mission: this.ctx.mission ? { ...this.ctx.mission, items: this.ctx.mission.items.map((i) => ({ ...i })) } : null,
          changeReceipt: result.changeReceipt,
          canUndo: false
        }
      }

      // Back up current text + any saved .md draft for 1-click Undo (shared writing-draft undo path).
      const fileBackups: Array<{ path: string; content: string }> = []
      const allowedRoot = resolve(deliverablesRoot())
      for (const f of item.result.files || []) {
        if (!f.path.endsWith('.md')) continue
        const p = resolve(f.path)
        if (!p.startsWith(`${allowedRoot}/`) && !p.startsWith(`${allowedRoot}\\`)) continue
        try {
          if (existsSync(p)) fileBackups.push({ path: p, content: readFileSync(p, 'utf8') })
        } catch {
          // Best effort
        }
      }
      this.ctx.writingUndoSnapshots.set(item.id, {
        written: existing.map((w) => ({ ...w })),
        draftStart: item.result.draftStart,
        fileBackups
      })

      item.result = {
        ...item.result,
        written: result.written,
        draftStart: (result.written[result.written.length - 1]?.text || result.written[0]?.text || '').slice(0, 240)
      }
      if (fileBackups.length > 0) {
        const mdBody = [
          `# ${item.title}`,
          '',
          ...result.written.flatMap((w) => [w.label ? `## ${w.label}` : '', w.text, ''])
        ]
          .filter((line, idx, arr) => line !== '' || arr[idx - 1] !== '')
          .join('\n')
        try {
          writeFileSync(fileBackups[0].path, mdBody, 'utf8')
        } catch {
          // Best effort
        }
      }
      this.ctx.broadcastMission()

      this.ctx.log('success', `[Humanize] Rewrote draft for "${item.title}" · ${result.changeReceipt}`)
      this.ctx.emitHud('Sounds more natural', 'success', 3500)
      this.ctx.emitOverlay('done', 'Sounds more natural', result.changeReceipt, 1, 1, false, 4000)
      return {
        ok: true,
        mission: this.ctx.mission ? { ...this.ctx.mission, items: this.ctx.mission.items.map((i) => ({ ...i })) } : null,
        changeReceipt: result.changeReceipt,
        canUndo: true,
        guardNote: result.guardNote
      }
    } catch (error) {
      if (ac.signal.aborted || isAbortLikeError(error)) {
        return { ok: false, error: 'Stopped before changing your draft.' }
      }
      const message = error instanceof Error ? error.message : 'Could not humanize the draft.'
      this.ctx.emitHud('Could not humanize', 'warn', 3500)
      this.ctx.emitOverlay('error', 'Could not humanize', message, 0, 1, false, 4000)
      this.ctx.log('error', `[Humanize] ${message}`)
      return { ok: false, error: message }
    } finally {
      this.ctx.unregisterAbortKey()
      if (this.ctx.run === ac) this.ctx.run = null
      if (this.ctx.status !== 'error') this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
    }
  }

  /** Restores the previous text of an open-writing / discussion draft before its last Refine. */
  async undoRefineWritingDraft(itemId: string): Promise<RefineWritingDraftResult> {
    const snap = this.ctx.writingUndoSnapshots.get(itemId)
    const item = this.ctx.mission?.items.find((i) => i.id === itemId)
    if (!snap || !item || !item.result) {
      return { ok: false, error: 'No earlier draft is saved to undo.' }
    }
    item.result = {
      ...item.result,
      written: snap.written,
      draftStart: snap.draftStart
    }
    for (const fb of snap.fileBackups) {
      try {
        writeFileSync(fb.path, fb.content, 'utf8')
      } catch {
        // Best effort
      }
    }
    this.ctx.writingUndoSnapshots.delete(itemId)
    this.ctx.broadcastMission()
    this.ctx.log('info', `[Refine] Restored previous draft for "${item.title}"`)
    return {
      ok: true,
      mission: this.ctx.mission ? { ...this.ctx.mission, items: this.ctx.mission.items.map((i) => ({ ...i })) } : null,
      changeReceipt: 'Restored previous draft.',
      canUndo: false
    }
  }

}
