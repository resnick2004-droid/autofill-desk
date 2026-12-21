/**
 * The save watch in a fill (decisions.md 2026-12-12 "A page that sends an answer by itself"): the
 * functions the controller calls around its writes on a tab of the app's own browser when the static
 * check said "not a saving page" (browser/autosave-guard.ts) and the policy says not to type into a
 * page that saves while you type (`saveWatchApplies`, browser/save-watch.ts).
 *
 *  1. `beforeWrite` — just before each write: starts the watch on the tab (the first time, or again
 *     after it was stopped), reads the field's state as it is (its restore point) and gives the watch
 *     what the write will put there (browser/save-watch.ts tokens).
 *  2. `heldCount` — between writes: has the page already sent a written value by itself? Then the
 *     caller stops writing.
 *  3. `settle` — after the last write: the watch stays on `SAVE_WATCH_SETTLE_MS`; nothing held → the
 *     watch is stopped and the fill stands as it is.
 *  4. `restoreAndStop` — something held: every field written is put back to its restore point (newest
 *     first) while the watch still holds requests, the watch stays on `SAVE_WATCH_GRACE_MS` more, then
 *     stops. Returns what was and was not put back, for the task's note.
 *  5. `stop` — always (finally), on stop/abort too; the transport also stops a watch when its tab
 *     closes or loads another document.
 *
 * The verdict it produces is an `AutosaveVerdict` whose signal says plainly what happened, so the log,
 * the flight recorder (`autosave_check`) and the note say it.
 */
import { isEvalMode } from '../eval/eval-mode'
import type { ExecutionPolicy } from '../policy/execution-policy'
import type { AutosaveVerdict } from './autosave-guard'
import { writtenTexts } from './dom-writer'
import { buildFieldStateReadScript, buildFieldStateRestoreScript, parseFieldRestore, parseFieldStateRead, type SavedFieldState } from './field-restore'
import { answerTokens, runtimeSaveSignal, SAVE_WATCH_GRACE_MS, SAVE_WATCH_SETTLE_MS, saveWatchApplies, type HeldRequest } from './save-watch'
import { executeInLockedTab } from './transport'
import { startOwnedSaveWatch, type OwnedSaveWatch } from './transport-owned'
import type { BrowserTabTarget, DomAnswerAction } from './types'

export interface TypingSaveWatchDeps {
  start(tab: BrowserTabTarget, signal: AbortSignal): OwnedSaveWatch | null
  exec(tab: BrowserTabTarget, js: string): Promise<string>
  sleep(ms: number, signal: AbortSignal): Promise<void>
  settleMs: number
  graceMs: number
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const onAbort = (): void => {
      clearTimeout(t)
      resolve()
    }
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

const DEFAULT_DEPS: TypingSaveWatchDeps = {
  start: (tab, signal) => startOwnedSaveWatch(tab, signal),
  exec: (tab, js) => executeInLockedTab(tab, js),
  sleep: abortableSleep,
  settleMs: SAVE_WATCH_SETTLE_MS,
  graceMs: SAVE_WATCH_GRACE_MS
}

export interface WrittenField {
  /** Null for a field typed through the screen: it has no page address to read or put back. */
  answer: DomAnswerAction | null
  label: string
  /** The field's state before the write; null when it could not be read */
  saved: SavedFieldState | null
}

export interface RestoreOutcome {
  /** Labels of the fields put back as they were */
  restored: string[]
  /** Fields still holding what the app wrote, with why */
  notRestored: Array<{ label: string; reason: string }>
  held: HeldRequest[]
}

export class TypingSaveWatch {
  private watch: OwnedSaveWatch | null = null
  private readonly tokens = new Set<string>()
  private readonly earlierHeld: HeldRequest[] = []
  private readonly written: WrittenField[] = []
  private unsettled = 0
  private readonly deps: TypingSaveWatchDeps

  constructor(
    private readonly tab: BrowserTabTarget,
    private readonly signal: AbortSignal,
    deps?: Partial<TypingSaveWatchDeps>
  ) {
    this.deps = { ...DEFAULT_DEPS, ...(deps || {}) }
  }

  /** The watch for a fill, or null when the fill does not use one (`saveWatchApplies`). */
  static forFill(
    policy: Pick<ExecutionPolicy, 'typeAnswers' | 'typeIntoAutosavingPage' | 'clickPersist'>,
    tab: BrowserTabTarget,
    signal: AbortSignal,
    deps?: Partial<TypingSaveWatchDeps>
  ): TypingSaveWatch | null {
    return saveWatchApplies(policy, tab, isEvalMode()) ? new TypingSaveWatch(tab, signal, deps) : null
  }

  /** Whether this watch is over that tab (a fill that moved to another tab starts another watch). */
  isFor(tab: Pick<BrowserTabTarget, 'tabId' | 'engine'> | null | undefined): boolean {
    return Boolean(tab && tab.tabId === this.tab.tabId && tab.engine === this.tab.engine)
  }

  private ensureOn(): boolean {
    if (this.watch && this.watch.isOn()) return true
    if (this.watch) this.earlierHeld.push(...this.watch.held())
    this.watch = this.signal.aborted ? null : this.deps.start(this.tab, this.signal)
    if (this.watch) this.watch.addTokens([...this.tokens])
    return Boolean(this.watch)
  }

  /** Requests held back so far (all watches of this fill). */
  held(): HeldRequest[] {
    return [...this.earlierHeld, ...(this.watch ? this.watch.held() : [])]
  }

  heldCount(): number {
    return this.held().length
  }

  /** Whether fields were written since the last settle. */
  hasUnsettledWrites(): boolean {
    return this.unsettled > 0
  }

  /** Fields written so far (in write order). */
  writtenFields(): WrittenField[] {
    return this.written.map((w) => ({ ...w }))
  }

  /** Just before one write: watch on, the field's restore point read, its tokens given to the watch. */
  async beforeWrite(answer: DomAnswerAction, label: string): Promise<void> {
    this.ensureOn()
    let read: ReturnType<typeof parseFieldStateRead> = null
    try {
      read = parseFieldStateRead(await this.deps.exec(this.tab, buildFieldStateReadScript(answer)))
    } catch {
      read = null
    }
    const toks = answerTokens({ texts: writtenTexts(answer), choices: read?.tokens })
    for (const t of toks) this.tokens.add(t)
    this.watch?.addTokens(toks)
    this.written.push({ answer, label, saved: read?.saved ?? null })
    this.unsettled++
  }

  /**
   * Just before text is typed through the screen (the screenshot path): watch on and the text's
   * tokens given to the watch. The field cannot be read or put back, so a held request leaves it
   * reported as not put back.
   */
  noteScreenTyped(texts: Array<string | null | undefined>, label: string): void {
    this.ensureOn()
    const toks = answerTokens({ texts })
    for (const t of toks) this.tokens.add(t)
    this.watch?.addTokens(toks)
    this.written.push({ answer: null, label, saved: null })
    this.unsettled++
  }

  /**
   * After the last write: keeps watching for the settle time. Returns whether the page sent a
   * written value by itself; when it did not, the watch is stopped (the fill stands).
   */
  async settle(): Promise<boolean> {
    if (this.unsettled > 0 && this.watch && this.watch.isOn()) await this.deps.sleep(this.deps.settleMs, this.signal)
    this.unsettled = 0
    const any = this.heldCount() > 0
    if (!any) this.stop()
    return any
  }

  /**
   * Puts every written field back (newest first) while the watch still holds requests, keeps it on
   * for the grace time, then stops it.
   */
  async restoreAndStop(): Promise<RestoreOutcome> {
    this.ensureOn()
    const restored: string[] = []
    const notRestored: Array<{ label: string; reason: string }> = []
    for (const w of [...this.written].reverse()) {
      if (!w.saved || !w.answer) {
        notRestored.push({ label: w.label, reason: w.answer ? 'its earlier state could not be read' : 'it was typed through the screen, which cannot put it back' })
        continue
      }
      let r: { ok: boolean; reason?: string }
      try {
        r = parseFieldRestore(await this.deps.exec(this.tab, buildFieldStateRestoreScript(w.answer, w.saved)))
      } catch (err) {
        r = { ok: false, reason: err instanceof Error ? err.message.slice(0, 80) : 'the page did not answer' }
      }
      if (r.ok) restored.push(w.label)
      else notRestored.push({ label: w.label, reason: r.reason || 'not put back' })
    }
    restored.reverse()
    notRestored.reverse()
    await this.deps.sleep(this.deps.graceMs, this.signal)
    const held = this.held()
    this.stop()
    return { restored, notRestored, held }
  }

  stop(): void {
    if (this.watch) {
      this.earlierHeld.push(...this.watch.held())
      this.watch.stop()
    }
    this.watch = null
  }
}

/** The verdict a held request gives: the same shape the static check gives, with a plain signal. */
export function runtimeAutosaveVerdict(outcome: Pick<RestoreOutcome, 'held' | 'notRestored'>): AutosaveVerdict {
  const signals = [runtimeSaveSignal(outcome.held)]
  if (outcome.notRestored.length > 0) {
    signals.push(`${outcome.notRestored.length} field${outcome.notRestored.length === 1 ? '' : 's'} could not be put back as ${outcome.notRestored.length === 1 ? 'it was' : 'they were'}`)
  }
  return { autosave: true, signals }
}
