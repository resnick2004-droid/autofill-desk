/**
 * The screenshot fill's rule for pages that save as you type (decisions.md 2026-12-19 one gate,
 * closed 2026-12-21). The page-reading fill follows it through browser/autosave-guard.ts and the
 * save watch; the screenshot fill sees only pixels, so it asks the same questions of the tab behind
 * the screen and puts the decision in the action gate (`gateScreenField`, ScreenPageState).
 *
 *  - The static check says the page saves as you type → `saves`.
 *  - It says nothing, and the tab is the app's own browser → `clear`, with the save watch on while
 *    the app types: a request the page sends by itself with a typed answer in it is held back and
 *    the answers go to a file.
 *  - No readable tab, a window outside the app's own browser (nothing can see its requests) or no
 *    watch → `unwatched`, which Review first and Prepare only treat like `saves`.
 *
 * Fields typed through the screen cannot be read or put back: a held request names them as left in
 * the page. Submit for me and Step by step are not held here (the gate reads the mode's policy).
 */
import type { AutoFillRunItem, PortalCompletionMode } from '@copilot/shared'
import { isEvalMode } from '../eval/eval-mode'
import { preparedAnswerText, prepareOnlyNote, PREPARED_TICK_TEXT, savePreparedAnswers, screenCaughtNote, unwatchedHoldNote, autosaveHoldNote, type AutosaveVerdict, type PreparedAnswer, type PreparedCause } from '../browser/autosave-guard'
import { saveWatchApplies } from '../browser/save-watch'
import { runtimeAutosaveVerdict, TypingSaveWatch, type TypingSaveWatchDeps } from '../browser/typing-save-watch'
import type { BrowserTabTarget } from '../browser/types'
import { executionPolicy, type ExecutionPolicy } from '../policy/execution-policy'
import type { GateTicket, ScreenPageState } from '../portal/safety/action-gate'
import { gateScreenField } from '../portal/safety/persist-gate'
import type { DetectedField } from '../vision'

export interface ScreenFillGuardDeps {
  /** The static autosave check on a tab (ctx.detectAutosaveHold); null = no sign of saving */
  detect(tab: BrowserTabTarget, title: string, policy: ExecutionPolicy): Promise<AutosaveVerdict | null>
  log(level: 'info' | 'warn', message: string): void
  recordRoute?(url: string): void
  watchDeps?: Partial<TypingSaveWatchDeps>
  evalMode?: boolean
  /** The clock, for the name of an untitled answers file */
  now?: () => Date
  saveAnswers?: typeof savePreparedAnswers
}

/**
 * The tab to ask about, or null when it is not the page in front: with the app's own browser the
 * page read picks the tab used last, which can sit behind another browser's window, so such a tab
 * counts only while its window has focus. Any other tab is the one the page read found in front.
 */
export function tabOnScreen(target: BrowserTabTarget | null, appTabFocused: (tab: BrowserTabTarget) => boolean): BrowserTabTarget | null {
  if (!target) return null
  return target.engine === 'app' && !appTabFocused(target) ? null : target
}

/** The student's own clock, as 2026-12-21 15-04-09 (a file name takes no colon). */
function localStamp(d: Date): string {
  const t = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${t(d.getMonth() + 1)}-${t(d.getDate())} ${t(d.getHours())}-${t(d.getMinutes())}-${t(d.getSeconds())}`
}

export interface ScreenHold {
  note: string
  path: string
  count: number
  cause: PreparedCause
  /** The student-facing status line and overlay detail for this cause */
  hud: string
  detail: string
}

/** A question with its answer: several choices of one question differ by answer, so only both together repeat. */
const answerKey = (label: string, value: string): string => `${label.replace(/\s+/g, ' ').trim().toLowerCase()}\u0000${value.replace(/\s+/g, ' ').trim().toLowerCase()}`

export interface ScreenSelection {
  actionable: DetectedField[]
  ticket?: GateTicket
  /** Rows for fields left untouched, in the order met */
  rows: AutoFillRunItem[]
}

export class ScreenFillGuard {
  private state: ScreenPageState | null = null
  private signals: string[] = []
  private watch: TypingSaveWatch | null = null
  private runtime = false
  private readonly prepared: PreparedAnswer[] = []
  /** Questions with answers prepared in the previous and the current section: a half-screen scroll shows the same still-empty question again, and reaches no further back */
  private prevSection = new Set<string>()
  private thisSection = new Set<string>()
  /** Everything typed through the screen so far, so a late catch can name fields from earlier sections too */
  private readonly typedFields: DetectedField[] = []
  private readonly typedRows: AutoFillRunItem[] = []
  private typedLabels: string[] = []

  constructor(
    private readonly tab: BrowserTabTarget | null,
    private readonly title: string,
    private readonly mode: PortalCompletionMode,
    private readonly signal: AbortSignal,
    private readonly deps: ScreenFillGuardDeps
  ) {}

  /** What is known about the page, read once per fill (a held request later turns it into `saves`). */
  async pageState(): Promise<ScreenPageState> {
    if (this.state) return this.state
    const policy = executionPolicy(this.mode)
    if (!this.tab) {
      this.signals = ['the page behind the screen could not be read']
      return (this.state = 'unwatched')
    }
    const verdict = await this.deps.detect(this.tab, this.title, policy)
    if (verdict?.autosave) {
      this.signals = verdict.signals
      return (this.state = 'saves')
    }
    if (saveWatchApplies(policy, this.tab, this.deps.evalMode ?? isEvalMode())) {
      this.watch = new TypingSaveWatch(this.tab, this.signal, this.deps.watchDeps)
      return (this.state = 'clear')
    }
    this.signals = ['nothing can watch what this page sends while the app types']
    return (this.state = 'unwatched')
  }

  /**
   * Every field passes the gate in the student's mode: a skip stays a skip, a control that saves or
   * pays is refused by its label, and a field on a page that saves (or cannot be watched) is kept
   * for the answers file.
   */
  async select(fields: DetectedField[]): Promise<ScreenSelection> {
    const state = await this.pageState()
    this.prevSection = this.thisSection
    this.thisSection = new Set()
    const actionable: DetectedField[] = []
    const rows: AutoFillRunItem[] = []
    let ticket: GateTicket | undefined
    for (const f of fields) {
      if (f.action === 'skip') continue
      const g = gateScreenField(f.label, this.mode, { path: 'screenshot', stage: 'fill' }, state)
      if (g.allowed) {
        ticket ??= g.ticket
        actionable.push(f)
        continue
      }
      if (g.pageHold) {
        const key = answerKey(f.label, this.valueOf(f))
        this.thisSection.add(key)
        if (this.prevSection.has(key)) continue
      }
      rows.push({ label: f.label, value: '', outcome: 'skipped', reason: g.reason })
      this.deps.log('info', g.reason)
      if (g.pageHold) this.keep(f, rows)
    }
    return { actionable, ticket, rows }
  }

  private valueOf(f: DetectedField): string {
    return f.action === 'type' ? f.value : f.value || PREPARED_TICK_TEXT
  }

  private keep(f: DetectedField, rows: AutoFillRunItem[]): void {
    this.addPrepared(f, preparedAnswerText(this.valueOf(f), undefined, f.fieldType))
    const row = rows[rows.length - 1]
    row.held = 'prepared'
    row.value = f.value
  }

  private addPrepared(f: DetectedField, value: string): void {
    this.thisSection.add(answerKey(f.label, this.valueOf(f)))
    this.prepared.push({ label: f.label, value })
  }

  /** Just before the app types this section: the watch learns what to look for in a request. */
  beforeTyping(fields: DetectedField[]): void {
    for (const f of fields) if (f.action === 'type') this.watch?.noteScreenTyped([f.value], f.label)
  }

  /**
   * After the section was typed: waits the settle time on the watch. A page that sent an answer by
   * itself turns into `saves`: everything typed in this fill, earlier sections included, moves to the
   * file, its rows are turned back and the fields are named (the screen cannot put them back).
   * Returns how many typed rows it turned back (0 when the fill stands).
   */
  async afterTyping(typed: DetectedField[], typedRows: AutoFillRunItem[]): Promise<number> {
    this.typedFields.push(...typed)
    this.typedRows.push(...typedRows)
    if (!this.watch || !this.watch.hasUnsettledWrites()) return 0
    if (!(await this.watch.settle())) return 0
    const res = await this.watch.restoreAndStop()
    const verdict = runtimeAutosaveVerdict(res)
    this.signals = verdict.signals
    this.runtime = true
    this.state = 'saves'
    this.watch = null
    this.deps.recordRoute?.(this.tab?.url || '')
    this.deps.log('warn', `[Safety] "${this.title}": ${verdict.signals.join('; ')} (${res.held.map((h) => `${h.method} ${h.url}`).join(', ')}) — preparing the answers in a file; nothing more is typed.`)
    // Every field typed this fill is on a page now known to save, and the held request may carry any of them
    for (const f of this.typedFields) this.addPrepared(f, preparedAnswerText(this.valueOf(f), undefined, f.fieldType))
    // One name per question: a multi-select question has an entry per ticked choice
    this.typedLabels = [...new Set(this.typedFields.map((f) => f.label))]
    let turned = 0
    for (const row of this.typedRows) {
      if (row.outcome !== 'verified') continue
      turned += 1
      row.outcome = 'skipped'
      row.held = 'left-in-field'
      row.reason = 'Typed, then the page tried to save it by itself — the request was held back, but the field cannot be put back through the screen: clear it yourself'
    }
    return turned
  }

  stop(): void {
    this.watch?.stop()
    this.watch = null
  }

  /** Writes the answers file and returns what to tell the student; null when nothing was held. */
  finish(): ScreenHold | null {
    this.stop()
    if (this.prepared.length === 0) return null
    const count = this.prepared.length
    const cause: PreparedCause = !executionPolicy(this.mode).typeAnswers ? 'prepare-only' : this.runtime ? 'typed-then-caught' : this.state === 'unwatched' ? 'unwatched' : 'autosave'
    // A fill with no readable page has no title: the time keeps it from overwriting an earlier file
    const title = this.title || `Screen fill ${localStamp(this.deps.now?.() ?? new Date())}`
    const saved = (this.deps.saveAnswers ?? savePreparedAnswers)({ course: '', title, answers: this.prepared, signals: this.signals, cause })
    const path = saved.files[0]?.path ?? saved.folderPath
    switch (cause) {
      case 'prepare-only':
        return { note: prepareOnlyNote(count, false), path, count, cause, hud: 'Answers prepared — Prepare only', detail: 'Prepare only — open your prepared answers file' }
      case 'typed-then-caught':
        return { note: screenCaughtNote(count, this.typedLabels), path, count, cause, hud: 'Typed, then the page tried to save — clear the fields', detail: 'Clear the typed fields, then use your prepared answers file' }
      case 'unwatched':
        return { note: unwatchedHoldNote(count), path, count, cause, hud: 'Answers prepared — could not tell if the page saves', detail: 'Could not tell if the page saves as you type — open your prepared answers file' }
      default:
        return { note: autosaveHoldNote(count, false), path, count, cause, hud: 'Answers prepared — page saves as you type', detail: 'Page saves as you type — open your prepared answers file' }
    }
  }
}
