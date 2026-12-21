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
import { preparedAnswerText, prepareOnlyNote, PREPARED_TICK_TEXT, savePreparedAnswers, unwatchedHoldNote, autosaveHoldNote, runtimeHoldNote, type AutosaveVerdict, type PreparedAnswer } from '../browser/autosave-guard'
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
  saveAnswers?: typeof savePreparedAnswers
}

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
  private notRestored: string[] = []
  private readonly prepared: PreparedAnswer[] = []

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
      rows.push({ label: f.label, value: '', outcome: 'skipped', reason: g.reason })
      this.deps.log('info', g.reason)
      if (g.pageHold) this.keep(f, rows)
    }
    return { actionable, ticket, rows }
  }

  private keep(f: DetectedField, rows: AutoFillRunItem[]): void {
    const value = f.action === 'type' ? f.value : f.value || PREPARED_TICK_TEXT
    this.prepared.push({ label: f.label, value: preparedAnswerText(value, undefined, f.fieldType) })
    const row = rows[rows.length - 1]
    row.held = 'prepared'
    row.value = f.value
  }

  /** Just before the app types this section: the watch learns what to look for in a request. */
  beforeTyping(fields: DetectedField[]): void {
    for (const f of fields) if (f.action === 'type') this.watch?.noteScreenTyped([f.value], f.label)
  }

  /**
   * After the section was typed: waits the settle time on the watch. A page that sent an answer by
   * itself turns into `saves`: what was typed this section moves to the file and the fields that
   * could not be put back are named. Returns how many typed rows it turned back (0 when the fill stands).
   */
  async afterTyping(typed: DetectedField[], typedRows: AutoFillRunItem[]): Promise<number> {
    if (!this.watch || !this.watch.hasUnsettledWrites()) return 0
    if (!(await this.watch.settle())) return 0
    const res = await this.watch.restoreAndStop()
    const verdict = runtimeAutosaveVerdict(res)
    this.signals = verdict.signals
    this.notRestored = res.notRestored.map((n) => n.label)
    this.runtime = true
    this.state = 'saves'
    this.watch = null
    this.deps.recordRoute?.(this.tab?.url || '')
    this.deps.log('warn', `[Safety] "${this.title}": ${verdict.signals.join('; ')} (${res.held.map((h) => `${h.method} ${h.url}`).join(', ')}) — preparing the answers in a file; nothing more is typed.`)
    for (const f of typed) {
      this.prepared.push({ label: f.label, value: preparedAnswerText(f.action === 'type' ? f.value : f.value || PREPARED_TICK_TEXT, undefined, f.fieldType) })
    }
    let turned = 0
    for (const row of typedRows) {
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

  heldAnswers(): number {
    return this.prepared.length
  }

  /** Writes the answers file and returns the plain note and its path; null when nothing was held. */
  finish(): { note: string; path: string; count: number } | null {
    this.stop()
    if (this.prepared.length === 0) return null
    const saved = (this.deps.saveAnswers ?? savePreparedAnswers)({
      course: '',
      title: this.title || 'This page',
      answers: this.prepared,
      signals: this.signals
    })
    const count = this.prepared.length
    const note = !executionPolicy(this.mode).typeAnswers
      ? prepareOnlyNote(count, false)
      : this.runtime
      ? runtimeHoldNote(count, false, this.notRestored)
      : this.state === 'unwatched'
        ? unwatchedHoldNote(count)
        : autosaveHoldNote(count, false)
    return { note, path: saved.files[0]?.path ?? saved.folderPath, count }
  }
}
