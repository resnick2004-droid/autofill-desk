/**
 * Two small facts about checklist items that the run and the list keep (polish plan C6, C7):
 *
 * - `applyDefaultCompletionMode`: work found after the student chose how far the app goes starts in
 *   that mode (Settings → How far the app goes). An item already on the list keeps whatever mode it
 *   has, so a per-task choice is never overwritten.
 * - `buildTaskResult`: what a finished task did, from facts the run already holds (answers typed,
 *   answers prepared into a file, whether anything was sent, the course sources given to the
 *   writer, the first lines of what it wrote, the files it made, and a writing task's whole text
 *   as written into the page). Never read back out of the note text.
 *
 * Pure (no Electron), tested in scripts/tests/task-modes.test.ts.
 */
import {
  DEFAULT_COMPLETION_MODE_CHOICES,
  isTaskFinished,
  type PortalRunMissionOptions,
  type AutoFillRunItem,
  type DefaultCompletionMode,
  type PortalCompletionMode,
  type PortalDeliverableSummary,
  type PortalMissionItem,
  studentStepSentences,
  type PortalTaskAnswer,
  type PortalTaskCoverage,
  type PortalTaskResult,
  type PortalTaskWrittenText
} from '@copilot/shared'
import { hasFormatting, markupPlainText, parseMarkup } from '../../format/markup'

export function isDefaultCompletionMode(v: unknown): v is DefaultCompletionMode {
  return typeof v === 'string' && (DEFAULT_COMPLETION_MODE_CHOICES as readonly string[]).includes(v)
}

/**
 * Gives every item the list has not seen before the student's default mode, and remembers it.
 * Only fill-in work takes it: a deliverable or a student-only task has no page to fill or submit.
 * Returns how many items took the default.
 */
export function applyDefaultCompletionMode(
  items: PortalMissionItem[],
  known: Set<string>,
  defaultMode: () => DefaultCompletionMode
): number {
  let stamped = 0
  let mode: DefaultCompletionMode | null = null
  for (const item of items) {
    if (known.has(item.id)) continue
    known.add(item.id)
    if (item.bucket !== 'task') continue
    if (item.workLane && item.workLane !== 'fillable') continue
    mode ??= defaultMode()
    if (item.completionMode !== mode) item.completionMode = mode
    stamped += 1
  }
  return stamped
}

/** The first lines of a written text, cut at a word, for the result block (about two lines). */
export function draftStartOf(text: string, max = 220): string {
  const flat = String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[#*_>`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (flat.length <= max) return flat
  const cut = flat.slice(0, max)
  const at = cut.lastIndexOf(' ')
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[,;:.\s]+$/, '')}…`
}

export interface TaskOutcomeFacts {
  /** The mode the run used for this task */
  ranAs: PortalCompletionMode
  heldBack: boolean
  /** heldBack because the submit mode was not confirmed at Start (not the test-build floor) */
  notConfirmed?: boolean
  filled: number
  total: number
  prepared: number
  submitted: boolean
  /** Sources the writer was given on a form or writing task (a deliverable carries its own) */
  sources: Array<{ title: string; sourceKind: string }>
  /** What the app wrote, when it wrote prose (a post typed into the editor or saved to a file) */
  draft: string
  /**
   * A writing task only: each writing field the app wrote into on the page, with the text as the
   * writer gave it and the field's kind (a rich-text box shows the text without markup marks).
   */
  written?: Array<{ label: string; value: string; kind?: string }>
  /** The check of what was made against the instructions' requirement list (deliverable or post) */
  coverage?: PortalTaskCoverage | null
  /** A written post's other check findings, one sentence each (`PortalTaskResult.checkNotes`) */
  checkNotes?: string[]
  /** What the run did with each question of the page (the runner's own rows) */
  answerRows?: Array<Pick<AutoFillRunItem, 'label' | 'value' | 'outcome' | 'reason' | 'shown' | 'held'>>
}

const ANSWERS_MAX = 60
const ANSWER_VALUE_CHARS = 300

/**
 * The Check page's answers from the runner's rows: typed and confirmed → filled; typed but not
 * confirmed → unsure; kept out of the page only because the mode or the page's saving held it →
 * prepared. A question the run passed over (no answer, or a repeat of a wrong one) is not an answer.
 */
export function boundAnswers(rows: TaskOutcomeFacts['answerRows']): PortalTaskAnswer[] {
  const out: PortalTaskAnswer[] = []
  for (const r of rows ?? []) {
    const label = String(r.label || '').replace(/\s+/g, ' ').trim().slice(0, 120)
    const value = String(r.shown ?? r.value ?? '').trim()
    if (!label || !value) continue
    // The runner marks held rows itself; its reason wording is never read here
    const state: PortalTaskAnswer['state'] | null =
      r.outcome === 'verified' ? 'filled' : r.outcome === 'unverified' || r.held === 'left-in-field' ? 'unsure' : r.held === 'prepared' ? 'prepared' : null
    if (!state) continue
    out.push({ label, value: value.slice(0, ANSWER_VALUE_CHARS), state, ...(r.reason && state !== 'filled' ? { reason: String(r.reason).slice(0, 160) } : {}) })
    if (out.length >= ANSWERS_MAX) break
  }
  return out
}

/** Most missing requirements kept with a result, and the most characters of each. */
const COVERAGE_MISSING_MAX = 12
const COVERAGE_MISSING_CHARS = 240

/** The coverage summary as the record keeps it: whole counts, a bounded list of what is missing. */
export function boundCoverage(c: PortalTaskCoverage | null | undefined): PortalTaskCoverage | null {
  if (!c || !(c.total > 0)) return null
  const covered = Math.max(0, Math.min(c.total, Math.round(c.covered)))
  const missing = (c.missing ?? [])
    .map((m) => String(m || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, COVERAGE_MISSING_MAX)
    .map((m) => (m.length > COVERAGE_MISSING_CHARS ? `${m.slice(0, COVERAGE_MISSING_CHARS - 1)}…` : m))
  return { covered, total: Math.round(c.total), missing }
}

/** Most characters of written text kept with one task's result (`PortalTaskResult.written`). */
export const WRITTEN_TEXT_MAX_CHARS = 40_000

/** A field's text as it stands on the page: a rich-text box shows the writer's markup as formatting. */
function textAsWritten(value: string, kind?: string): string {
  const v = String(value || '')
  if (kind !== 'contenteditable') return v
  const blocks = parseMarkup(v)
  if (!blocks || blocks.length === 0 || !hasFormatting(blocks, v)) return v
  return markupPlainText(blocks, { numbers: true, links: true })
}

/** The written texts, in order, within `max` characters in all (the last one cut at a word). */
export function boundWrittenTexts(
  written: Array<{ label: string; value: string; kind?: string }>,
  max = WRITTEN_TEXT_MAX_CHARS
): { written: PortalTaskWrittenText[]; cut: boolean } {
  const out: PortalTaskWrittenText[] = []
  let room = max
  let cut = false
  for (const w of written) {
    const text = textAsWritten(w.value, w.kind).trim()
    if (!text) continue
    if (room <= 0) {
      cut = true
      break
    }
    if (text.length <= room) {
      out.push({ label: String(w.label || '').trim(), text })
      room -= text.length
      continue
    }
    const head = text.slice(0, room)
    const at = head.lastIndexOf(' ')
    out.push({ label: String(w.label || '').trim(), text: `${(at > room * 0.6 ? head.slice(0, at) : head).trimEnd()}…` })
    cut = true
    break
  }
  return { written: out, cut }
}

/**
 * A deliverable that is presented or recorded: a slide deck with its speaker script, or a video
 * task's script. Read from the deliverable's kind and the files made, never from the title.
 */
export function deliverableIsPresented(d: Pick<PortalDeliverableSummary, 'kind' | 'files'>): boolean {
  if (d.kind === 'video-script') return true
  if (d.kind === 'study-guide') return false
  const kinds = new Set(d.files.map((f) => f.kind))
  return kinds.has('pptx') && kinds.has('script')
}

/**
 * The status note of a finished deliverable: what was made and what the student does with it,
 * then any step a stated format leaves to them (a file type the app cannot build), in words built
 * from the step's structure.
 */
export function deliverableReadyNote(
  d: Pick<PortalDeliverableSummary, 'kind' | 'files' | 'studentSteps'>,
  opts: { todoChecklist: boolean }
): string {
  const labels = d.files.map((f) => f.label).join(' + ')
  const step = d.kind === 'video-script' ? ', record the video,' : deliverableIsPresented(d) ? ', give or record the presentation,' : ''
  const head = `Prepared ${labels || 'deliverable'} — review${step} & upload manually (${opts.todoChecklist ? 'to-do list checkboxes untouched' : 'Comments box untouched'}).`
  return [head, ...studentStepSentences(d.studentSteps)].join(' ')
}

export function buildTaskResult(item: PortalMissionItem, facts: TaskOutcomeFacts, now: number): PortalTaskResult {
  const given = facts.sources.length > 0 ? facts.sources : item.deliverable?.groundedSources ?? []
  const seen = new Set<string>()
  const sources: PortalTaskResult['sources'] = []
  for (const s of given) {
    const title = String(s.title || '').trim()
    const key = title.toLowerCase()
    if (!title || seen.has(key)) continue
    seen.add(key)
    sources.push({ title, sourceKind: s.sourceKind })
    if (sources.length >= 12) break
  }
  const draftStart = draftStartOf(facts.draft)
  // The files this run made, on every path that makes one (the item's deliverable is cleared when a
  // task starts, so what it holds now is this run's)
  const made = item.deliverable && item.deliverable.files.length > 0 ? item.deliverable : null
  const written = facts.written?.length ? boundWrittenTexts(facts.written) : null
  const coverage = boundCoverage(facts.coverage)
  const steps = made?.studentSteps?.length ? made.studentSteps.map((st) => ({ ...st })) : null
  const checkNotes = (facts.checkNotes ?? []).map((n) => String(n || '').trim()).filter(Boolean).slice(0, 6)
  const answers = boundAnswers(facts.answerRows)
  return {
    ranAs: facts.ranAs,
    ...(facts.heldBack ? { heldBack: true } : {}),
    ...(facts.heldBack && facts.notConfirmed ? { notConfirmed: true } : {}),
    filled: Math.max(0, facts.filled),
    total: Math.max(0, facts.total),
    prepared: Math.max(0, facts.prepared),
    submitted: facts.submitted,
    sources,
    ...(draftStart ? { draftStart } : {}),
    ...(answers.length > 0 ? { answers } : {}),
    ...(made ? { files: made.files.map((f) => ({ ...f })), folderPath: made.folderPath, fileKind: made.kind } : {}),
    ...(written && written.written.length > 0 ? { written: written.written, ...(written.cut ? { writtenCut: true } : {}) } : {}),
    ...(coverage ? { coverage } : {}),
    ...(steps ? { studentSteps: steps } : {}),
    ...(checkNotes.length > 0 ? { checkNotes } : {}),
    finishedAt: now
  }
}

/**
 * What a Start runs. With no ids: the checked tasks with an address that are still to do — a task
 * the last run finished (ready for review, done, prepared for the student) is left out, so one click
 * never redoes finished work. With ids (a row's "Do it again"): exactly those tasks, finished or not.
 */
export function selectRunQueue(items: PortalMissionItem[], opts?: PortalRunMissionOptions): PortalMissionItem[] {
  const named = opts?.itemIds?.length ? new Set(opts.itemIds) : null
  return items.filter((i) => {
    if (i.bucket !== 'task' || !i.url || i.status === 'running') return false
    if (named) return named.has(i.id)
    return i.selected && !isTaskFinished(i)
  })
}

/** A task that ran to an end has a result; one that was stopped, skipped or never ran has none. */
export function taskRanToAnEnd(status: PortalMissionItem['status']): boolean {
  return status === 'ready-review' || status === 'flagged' || status === 'error' || status === 'completed'
}
