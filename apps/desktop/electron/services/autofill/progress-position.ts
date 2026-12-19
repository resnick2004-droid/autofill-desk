/**
 * Where the app is, for the student (AGENTS.md principle 11; the `AutoFillProgressWhere` contract in
 * packages/shared/src/autofill.ts): which course and task, which step, which item of how many,
 * which page of how many, since when, and why it is slow. The controller keeps one
 * `ProgressPosition` and attaches its `current()` to every progress update it sends
 * (`emitOverlay`); `ProgressThrottle` keeps the renderer at about four updates a second without
 * ever dropping the last update of a step.
 *
 * Nothing here invents a count: a field is set only when the code that calls it has the number.
 * Pure (no Electron), so it is tested on its own (scripts/tests/progress-where.test.ts).
 */
import type { AutoFillOverlayState, AutoFillProgressStep, AutoFillProgressWhere, AutoFillSlowReason } from '@copilot/shared'
import type { CourseReadProgress } from './portal/course/course-source'

/** What a step update may set besides the step itself. Fields left out are cleared on a new step. */
export type StepDetail = Pick<AutoFillProgressWhere, 'item' | 'itemIndex' | 'itemTotal' | 'page' | 'pageTotal' | 'slowBecause' | 'course' | 'resumesAt'>

export class ProgressPosition {
  private context: Pick<AutoFillProgressWhere, 'course' | 'task' | 'taskIndex' | 'taskTotal' | 'taskStartedAt'> | null = null
  private where: AutoFillProgressWhere | null = null
  /** A slow reason set from outside the step (`markSlow`), until the work moves on */
  private marked: AutoFillSlowReason | null = null
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  /** A task of a run begins: its course and name, its place in the run. Step: reading its page. */
  startTask(t: { course?: string; task: string; taskIndex?: number; taskTotal?: number }): void {
    const at = this.now()
    this.context = {
      ...(t.course ? { course: t.course } : {}),
      task: t.task,
      ...(t.taskIndex ? { taskIndex: t.taskIndex } : {}),
      ...(t.taskTotal ? { taskTotal: t.taskTotal } : {}),
      taskStartedAt: at
    }
    this.where = null
    this.step('reading-assignment')
  }

  /** A sweep begins: finding what is due. */
  startSweep(): void {
    this.context = { taskStartedAt: this.now() }
    this.where = null
    this.step('finding-work')
  }

  /** Nothing is running: no position. */
  clear(): void {
    this.context = null
    this.where = null
  }

  get active(): boolean {
    return this.context !== null
  }

  get stepNow(): AutoFillProgressStep | undefined {
    return this.where?.step
  }

  /**
   * Sets the step and what is known about it. The same step keeps its start time; a new step
   * starts now. Item and page fields not given are cleared (they belonged to the last update).
   */
  step(step: AutoFillProgressStep, detail: StepDetail = {}): void {
    if (!this.context) return
    const same = this.where?.step === step
    const startedAt = same && this.where?.stepStartedAt ? this.where.stepStartedAt : this.now()
    const next: AutoFillProgressWhere = { step, ...this.context, stepStartedAt: startedAt }
    for (const [k, v] of Object.entries(detail) as Array<[keyof StepDetail, unknown]>) {
      if (v !== undefined && v !== null && v !== '') (next as unknown as Record<string, unknown>)[k] = v
    }
    this.where = next
    this.marked = null
  }

  /**
   * The step in hand is slow for a reason the step itself cannot know (the engine answered "busy",
   * the connection dropped, and the call is being tried again). Everything else about the step
   * stays: its item, its counts, its start time. False when nothing changed (nothing is running, a
   * pause is already shown, or the step is already marked so), so the caller sends nothing.
   */
  markSlow(reason: AutoFillSlowReason): boolean {
    if (!this.where || this.where.step === 'waiting' || this.where.slowBecause === reason) return false
    this.where = { ...this.where, slowBecause: reason }
    this.marked = reason
    return true
  }

  /** The work moved on (an update of the step arrived): a reason set by `markSlow` goes; the step's own stays. */
  workMoved(): void {
    if (this.marked && this.where && this.where.slowBecause === this.marked) {
      const { slowBecause: _gone, ...rest } = this.where
      this.where = rest
    }
    this.marked = null
  }

  /** Puts back a position taken by `current()` (the work a pause interrupted), start times included. */
  restore(where: AutoFillProgressWhere): void {
    if (!this.context) return
    this.where = { ...where }
    this.marked = null
  }

  /** The position now (a copy), or undefined when nothing is running. */
  current(): AutoFillProgressWhere | undefined {
    return this.where ? { ...this.where } : undefined
  }

  /** The step a progress stage stands for, when the caller named none (the stage is all it said). */
  stepForStage(stage: AutoFillOverlayState['stage']): AutoFillProgressStep | null {
    if (!this.context) return null
    const now = this.where?.step
    switch (stage) {
      case 'solving':
        return 'writing'
      case 'filling':
        return 'filling'
      case 'retrying':
        return 'waiting'
      case 'reading':
      case 'scrolling':
        if (now === 'finding-work' || now === 'reading-course' || now === 'reading-document' || now === 'reading-assignment') return now
        return this.context.task ? 'reading-assignment' : 'finding-work'
      default:
        return null
    }
  }
}

/** A course-first read's position as a step and its detail. */
export function stepOfCourseRead(p: CourseReadProgress): { step: AutoFillProgressStep; detail: StepDetail } {
  switch (p.kind) {
    case 'tree':
      return { step: 'reading-course', detail: {} }
    case 'document':
      return { step: 'reading-course', detail: { item: p.title, itemIndex: p.index, itemTotal: p.total } }
    case 'pages':
      return {
        step: 'reading-document',
        detail: { item: p.title, itemIndex: p.index, itemTotal: p.total, page: p.page, pageTotal: p.pageTotal, slowBecause: 'scanned-pages' satisfies AutoFillSlowReason }
      }
  }
}

/** Why a document saved earlier is being read again, in the student's words (empty when it is not). */
function againWords(again: 'stopped-early' | 'older-reader' | undefined): string {
  if (again === 'stopped-early') return ' · reading it again: last time it stopped before the end'
  if (again === 'older-reader') return ' · reading it again: an older version of the app could not read it'
  return ''
}

/** The one-line summary of a course-first read, in the student's words (title and detail). */
export function courseReadSummary(p: CourseReadProgress, course: string, taskLabel: string): { title: string; detail: string } {
  const where = course ? `Reading ${course}` : 'Reading the course'
  const title = taskLabel ? `${taskLabel} · ${where}` : where
  switch (p.kind) {
    case 'tree':
      return { title, detail: 'Looking through the list of everything the course holds' }
    case 'document':
      return { title, detail: `Document ${p.index} of ${p.total}: ${p.title}${againWords(p.again)}` }
    case 'pages':
      return {
        title,
        detail:
          (p.page === 0
            ? `“${p.title}” is a scan: reading its ${p.pageTotal} page picture${p.pageTotal === 1 ? '' : 's'} (slower than text)`
            : `“${p.title}” is a scan: page ${p.page} of ${p.pageTotal} read (pictures of pages take longer)`) + againWords(p.again)
      }
  }
}

/**
 * At most one update per `intervalMs` reaches the renderer; updates in between replace each other,
 * except that the last update of a step is always delivered (before the first update of the next
 * step, which then waits its turn). An urgent update (the run stopped, finished or failed) goes at
 * once, after any update of another step still waiting. `flush()` delivers what waits.
 */
export class ProgressThrottle {
  private pending: { key: string; deliver: () => void } | null = null
  private lastSentAt = -Infinity
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly intervalMs: number
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  private readonly clearTimer: (t: ReturnType<typeof setTimeout>) => void

  constructor(opts: {
    intervalMs?: number
    now?: () => number
    setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
    clearTimer?: (t: ReturnType<typeof setTimeout>) => void
  } = {}) {
    this.intervalMs = opts.intervalMs ?? 250
    this.now = opts.now ?? Date.now
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t))
  }

  push(key: string, deliver: () => void, urgent = false): void {
    if (this.pending && this.pending.key !== key) {
      this.cancelTimer()
      this.sendPending()
    }
    if (urgent) {
      this.cancelTimer()
      this.pending = null
      this.send(deliver)
      return
    }
    this.pending = { key, deliver }
    const wait = this.lastSentAt + this.intervalMs - this.now()
    if (wait <= 0) {
      this.cancelTimer()
      this.sendPending()
      return
    }
    if (!this.timer) {
      this.timer = this.setTimer(() => {
        this.timer = null
        this.sendPending()
      }, wait)
    }
  }

  /** Delivers the update that waits, if any. */
  flush(): void {
    this.cancelTimer()
    this.sendPending()
  }

  private sendPending(): void {
    const p = this.pending
    this.pending = null
    if (p) this.send(p.deliver)
  }

  private send(deliver: () => void): void {
    this.lastSentAt = this.now()
    try {
      deliver()
    } catch {
      /* a closed window must not stop the run */
    }
  }

  private cancelTimer(): void {
    if (this.timer) {
      this.clearTimer(this.timer)
      this.timer = null
    }
  }
}
