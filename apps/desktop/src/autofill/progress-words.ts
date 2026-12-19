import type {
  AutoFillProgressStep,
  AutoFillProgressWhere,
  AutoFillSlowReason
} from '@copilot/shared'

/**
 * The run's position in words a student can picture (AGENTS.md principle 11). Shared by the Today
 * screen and the floating status bar, so both say the same thing. Only what the harness reports is
 * shown; no count is ever invented.
 */

export const STEP_WORDS: Record<AutoFillProgressStep, string> = {
  'finding-work': 'Checking for new work',
  'reading-course': 'Reading the course',
  'reading-document': 'Reading a document',
  'reading-assignment': 'Reading the assignment',
  writing: 'Writing',
  filling: 'Filling in the page',
  checking: 'Checking the answers',
  waiting: 'Waiting'
}

/** What "item N of M" counts in each step */
const ITEM_NOUN: Record<AutoFillProgressStep, string> = {
  'finding-work': 'class',
  'reading-course': 'document',
  'reading-document': 'document',
  'reading-assignment': 'page',
  writing: 'part',
  filling: 'question',
  checking: 'question',
  waiting: 'item'
}

export const SLOW_WORDS: Record<AutoFillSlowReason, string> = {
  'scanned-pages': 'These are pictures of pages, so reading them takes longer.',
  'many-documents': 'This course has many documents. Each is read once and saved for next time.',
  'large-document': 'This is a long document, so reading it takes a while.',
  'rate-limit': 'The free engine asked the app to slow down. It carries on by itself.',
  'slow-site': 'Your school’s site is answering slowly.',
  'engine-busy': 'The free engine is busy right now. The app keeps trying by itself.',
  'connection-lost': 'The connection dropped. The app keeps trying by itself.'
}

/** Shorter forms for the status bar, which has one line */
export const SLOW_WORDS_SHORT: Record<AutoFillSlowReason, string> = {
  'scanned-pages': 'pictures of pages read slowly',
  'many-documents': 'many documents',
  'large-document': 'long document',
  'rate-limit': 'engine asked to slow down',
  'slow-site': 'school site is slow',
  'engine-busy': 'engine is busy, trying again',
  'connection-lost': 'connection dropped, trying again'
}

export interface WhereWords {
  /** "ECON 320 · Week 12 Quiz" (empty when neither is known) */
  heading: string
  /** "Reading the course" */
  step: string
  /** "document 12 of 31", "page 14 of 40" */
  counts: string[]
  /** "task 2 of 5" */
  taskCount: string
  /** The current document or question, when named */
  item: string
  /** 0–1 when counts allow a determinate bar */
  fraction: number | null
  /** When the clock for "time so far" started (step, else task) */
  since: number | null
  slow: string
  slowShort: string
}

const ordinalOf = (n?: number, m?: number): boolean =>
  typeof n === 'number' && typeof m === 'number' && m > 0 && n > 0

export function describeWhere(where: AutoFillProgressWhere): WhereWords {
  const counts: string[] = []
  const noun = ITEM_NOUN[where.step] ?? 'item'
  if (ordinalOf(where.itemIndex, where.itemTotal)) {
    counts.push(`${noun} ${where.itemIndex} of ${where.itemTotal}`)
  }
  if (ordinalOf(where.page, where.pageTotal)) {
    counts.push(`page ${where.page} of ${where.pageTotal}`)
  }
  let fraction: number | null = null
  if (ordinalOf(where.itemIndex, where.itemTotal)) {
    const within = ordinalOf(where.page, where.pageTotal) ? where.page! / where.pageTotal! : 0
    fraction = (where.itemIndex! - 1 + within) / where.itemTotal!
  } else if (ordinalOf(where.page, where.pageTotal)) {
    fraction = where.page! / where.pageTotal!
  }
  if (fraction !== null) fraction = Math.max(0, Math.min(1, fraction))
  return {
    heading: [where.course, where.task].filter((s) => s && s.trim()).join(' · '),
    step: STEP_WORDS[where.step] ?? 'Working',
    counts,
    taskCount: ordinalOf(where.taskIndex, where.taskTotal) ? `task ${where.taskIndex} of ${where.taskTotal}` : '',
    item: (where.item || '').trim(),
    fraction,
    since: where.stepStartedAt ?? where.taskStartedAt ?? null,
    slow: where.slowBecause ? SLOW_WORDS[where.slowBecause] ?? '' : '',
    slowShort: where.slowBecause ? SLOW_WORDS_SHORT[where.slowBecause] ?? '' : ''
  }
}

/** 7 s · 4:12 · 1 h 03 min */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}:${String(s % 60).padStart(2, '0')}`
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`
}
