import {
  PORTAL_COMPLETION_MODES,
  studentStepSentences,
  type AutoFillProgressStep,
  type PortalCompletionMode,
  type PortalMissionItem,
  type PortalTaskResult
} from '@copilot/shared'
import { STEP_WORDS } from './progress-words'

/**
 * How Today reads a task while it runs and after it ends (polish plan C5 interface side, C6, C7).
 * Pure: derived only from the structured fields the main process sends (`progress.where.step`,
 * `item.result`, `item.deliverable`), never from progress or note text. Tested in
 * scripts/tests/task-modes.test.ts.
 */

// ---------------------------------------------------------------- the step list (task view)

export type TaskStepKey = 'assignment' | 'course' | 'writing' | 'filling' | 'ready'

/** The step list's words: the harness's own step words, plus the end */
export const TASK_STEP_WORDS: Record<TaskStepKey, string> = {
  assignment: STEP_WORDS['reading-assignment'],
  course: STEP_WORDS['reading-course'],
  writing: STEP_WORDS.writing,
  filling: STEP_WORDS.filling,
  ready: 'Ready for you'
}

/**
 * Which line of the list a reported step stands on. A sweep (`finding-work`) has no task list and
 * a wait (`waiting`) stays on the line it interrupted: both give null.
 */
export function taskStepOf(step: AutoFillProgressStep): TaskStepKey | null {
  switch (step) {
    case 'reading-assignment':
      return 'assignment'
    case 'reading-course':
    case 'reading-document':
      return 'course'
    case 'writing':
    case 'checking':
      return 'writing'
    case 'filling':
      return 'filling'
    default:
      return null
  }
}

/**
 * The lines of one task, in the order a run takes them: the app opens the assignment first, then
 * reads what the course holds for it, writes, fills. A task that makes files, or runs as Prepare
 * Only, types nothing on the page, so it has no filling line.
 */
export function taskStepsFor(item: Pick<PortalMissionItem, 'workLane' | 'completionMode'> | undefined, ranAs?: PortalCompletionMode): TaskStepKey[] {
  const mode = ranAs ?? item?.completionMode
  const fills = (!item?.workLane || item.workLane === 'fillable') && mode !== 'prepare-only'
  return fills ? ['assignment', 'course', 'writing', 'filling', 'ready'] : ['assignment', 'course', 'writing', 'ready']
}

export type TaskStepState = 'done' | 'current' | 'todo' | 'skipped'

/**
 * Each line's state from the line the run is on and the lines it has been on during this task.
 * A line the run passed without visiting (no course material needed for a maths quiz) is
 * `skipped`, never shown as done.
 */
export function taskStepStates(
  steps: TaskStepKey[],
  current: TaskStepKey | null,
  visited: ReadonlySet<TaskStepKey>
): Array<{ key: TaskStepKey; state: TaskStepState }> {
  const at = current ? steps.indexOf(current) : -1
  const furthest = Math.max(at, ...steps.map((k, i) => (visited.has(k) ? i : -1)))
  return steps.map((key, i) => ({
    key,
    state:
      key === current
        ? 'current'
        : visited.has(key)
          ? 'done'
          : i < furthest
            ? 'skipped'
            : 'todo'
  }))
}

// ---------------------------------------------------------------- the result block

const modeLabel = (m: PortalCompletionMode): string => PORTAL_COMPLETION_MODES.find((x) => x.value === m)?.label ?? m
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/**
 * The files the task made, from its result record (`item.result.files`); a task with no record yet
 * (made before the record carried files) falls back to its deliverable.
 */
export function madeFilesOf(item: PortalMissionItem): NonNullable<PortalTaskResult['files']> {
  return item.result?.files ?? item.deliverable?.files ?? []
}

/** The folder the task's files are in (record first, as for the files). */
export function madeFolderOf(item: PortalMissionItem): string {
  return item.result?.folderPath ?? item.deliverable?.folderPath ?? ''
}

/** What the task did, in one line (null when the run recorded nothing worth saying) */
export function whatWasDone(item: PortalMissionItem): string | null {
  const r = item.result
  const files = madeFilesOf(item)
  if (r?.submitted && item.status === 'completed') {
    return r.filled > 0 ? `Filled ${plural(r.filled, 'answer')} and submitted it` : 'Submitted it'
  }
  if (r && r.filled > 0 && r.draftStart && !r.submitted) return 'Wrote your post into the page’s editor'
  if (r && r.filled > 0) {
    return r.total > r.filled ? `Filled ${r.filled} of ${plural(r.total, 'answer')} on the page` : `Filled ${plural(r.filled, 'answer')} on the page`
  }
  if (r && r.prepared > 0) return `Worked out ${plural(r.prepared, 'answer')} into a file. Nothing was typed on the page`
  if (files.length > 0) return `Made ${plural(files.length, 'file')}: ${files.map((f) => f.label).join(', ')}`
  if (r) return 'Nothing was filled on the page'
  return null
}

/** A post written into a file for the student to paste (its editor stayed closed): prose, a file, nothing typed */
function isPostDraft(item: PortalMissionItem): boolean {
  const r = item.result
  return Boolean(r?.draftStart && r.filled === 0 && madeFilesOf(item).length > 0)
}

/**
 * A made file's own tools (load the script in the teleprompter, ask for a change) apply to files
 * the app built for a deliverable, not to answers or a post saved to a file instead of typed.
 */
export function fileToolsApply(item: PortalMissionItem): boolean {
  if (madeFilesOf(item).length === 0) return false
  const r = item.result
  return !(r && (r.prepared > 0 || isPostDraft(item)))
}

/**
 * The steps a stated format leaves to the student ("The instructions ask for a PDF: save the Word
 * file as PDF before you upload it."), from the record's structured steps (the deliverable's, for a
 * task with no record yet). Never from the requirement's text.
 */
export function fileStepLinesOf(item: PortalMissionItem): string[] {
  return studentStepSentences(item.result?.studentSteps ?? item.deliverable?.studentSteps)
}

/** What is left for the student: one sentence, then any step a stated file type leaves to them */
export function leftForYou(item: PortalMissionItem): string {
  const base = leftForYouBase(item)
  if (madeFilesOf(item).length === 0) return base
  return [base, ...fileStepLinesOf(item)].join(' ')
}

function leftForYouBase(item: PortalMissionItem): string {
  const r = item.result
  const files = madeFilesOf(item)
  const kind = r?.fileKind ?? item.deliverable?.kind
  if (item.questionNeeded) return 'Type the question this task answers, then start it again.'
  if (item.status === 'error') return 'It didn’t finish. Open the page and do it yourself, or start it again.'
  if (item.status === 'completed' && r?.submitted) return 'Nothing: it was submitted for you.'
  if (files.length > 0) {
    if (isPostDraft(item)) return 'Paste your draft from the file into the page and post it yourself.'
    if (r && r.prepared > 0 && r.filled === 0) return 'Copy the answers from the file into the page, then submit it yourself.'
    const kinds = new Set(files.map((f) => f.kind))
    if (kind === 'study-guide') return 'Only you can sit this; your study guide is in the file.'
    if (kind === 'video-script') return 'Record the video; your script is in the file. Then upload it on the page.'
    // A talk is named only for a deck with its speaker script (a paper is not presented)
    if (kinds.has('pptx') && kinds.has('script')) return 'Record or give your talk; your script is in the file. Then upload what the page asks for.'
    if (kinds.has('pptx') && kinds.has('docx')) return 'Check the slides and the paper, then upload them on the page.'
    if (kinds.has('pptx')) return 'Check the slides, then upload them on the page.'
    return 'Read the file, then upload it on the page.'
  }
  if (r && r.filled > 0 && r.draftStart && !r.submitted) {
    return r.written?.length
      ? 'Read your post in the page’s editor, then post it yourself. If the editor was closed, copy your text from here and paste it in.'
      : 'Read your post in the page’s editor, then post it yourself.'
  }
  if (r && r.filled > 0) {
    return r.submitted
      ? 'Questions were checked one by one. Check the rest and press the final Submit on the page.'
      : 'Check the answers and press Submit on the page.'
  }
  if (item.status === 'flagged') return 'Open the page: the app left this one to you.'
  return 'Open the page and finish it yourself.'
}

/**
 * The coverage check in one short line, from the record: "Covers 17 of 17 things the instructions
 * ask for", and when some are missing, which (from the check's own list). Null with no check.
 */
export function coverageLineOf(item: PortalMissionItem): string | null {
  const c = item.result?.coverage
  if (!c || !(c.total > 0)) return null
  const head = `Covers ${c.covered} of ${c.total} ${c.total === 1 ? 'thing' : 'things'} the instructions ask for`
  const gap = c.total - c.covered
  if (gap <= 0 || c.missing.length === 0) return `${head}.`
  const shown = c.missing.slice(0, 3)
  const more = Math.max(gap, c.missing.length) - shown.length
  return `${head}. Missing: ${shown.join('; ')}${more > 0 ? ` (+${more} more)` : ''}.`
}

/**
 * The task's status note inside its result block: shown only where the record does not already say
 * it — a task with no record, or one that stopped short (flagged, failed), whose note says why. A
 * task that ended with a record has its note's parts said above it (what was made, what is left,
 * the coverage), so the note is not repeated; the status bar and rows without a record keep it.
 */
export function resultNoteOf(item: PortalMissionItem): string | null {
  if (!item.note) return null
  if (!item.result || item.status === 'flagged' || item.status === 'error') return item.note
  return null
}

/** The lines the block shows in place of the note: the coverage line and a post's other check findings */
export function resultCheckLinesOf(item: PortalMissionItem): string[] {
  if (resultNoteOf(item) !== null) return []
  const lines: string[] = []
  const coverage = coverageLineOf(item)
  if (coverage) lines.push(coverage)
  for (const n of item.result?.checkNotes ?? []) if (n.trim()) lines.push(n.trim())
  return lines
}

/** When a task ran below the student's choice (the test-build floor, or no confirmation at Start): what happened instead */
export function heldBackLine(item: PortalMissionItem): string | null {
  const r = item.result
  if (!r?.heldBack) return null
  if (r.notConfirmed) {
    return `You chose ${modeLabel(item.completionMode)}, but submitting was not confirmed for this run, so it ran as ${modeLabel(r.ranAs)}: nothing was sent. Start it again and confirm to let the app submit.`
  }
  return `You chose ${modeLabel(item.completionMode)}. Submitting is off in test builds, so it ran as ${modeLabel(r.ranAs)}: nothing was sent.`
}

/** A writing task's texts as written into the page, for the result block's copy buttons */
export function writtenTextsOf(item: PortalMissionItem): NonNullable<PortalTaskResult['written']> {
  return item.result?.written ?? []
}

/** Every written text, one after another, each under its field's label when there are several */
export function copyAllText(item: PortalMissionItem): string {
  const written = writtenTextsOf(item)
  if (written.length === 1) return written[0].text
  return written.map((w) => (w.label ? `${w.label}\n\n${w.text}` : w.text)).join('\n\n')
}

/** "From your course: Week 3 slides · Rubric" (empty when the writing used no course material) */
export function sourcesLine(item: PortalMissionItem): string {
  const sources = item.result?.sources?.length ? item.result.sources : item.deliverable?.groundedSources ?? []
  return sources.map((s) => s.title).join(' · ')
}

// ---------------------------------------------------------------- the mode control

/**
 * The tasks a Start would send for the student: checked, fill-in, set to Fill and Submit (the whole
 * hand-in) or Step-by-Step (each question's own submit). In a test build none really is
 * (`submitOff`); the list still names them, so the sentence can say so.
 */
export function tasksSetToSubmit(items: PortalMissionItem[], lane: (i: PortalMissionItem) => string): PortalMissionItem[] {
  return items.filter((i) => i.selected && Boolean(i.url) && sendsOnRun(i.completionMode) && lane(i) === 'fillable')
}

/** Today's footer: whether anything will be sent, in plain words. `stepByStep` of the `setToSubmit` only press each question's own submit. */
export function sendSentence(setToSubmit: number, submitOff: boolean, stepByStep = 0): string {
  if (setToSubmit === 0) return 'Nothing will be submitted'
  if (submitOff) return `Nothing will be submitted (test build: Fill and Submit runs as Review First)`
  const whole = setToSubmit - stepByStep
  const parts: string[] = []
  if (whole > 0) parts.push(`${plural(whole, 'task')} will be submitted for you`)
  if (stepByStep > 0) parts.push(`${plural(stepByStep, 'task')} will check each answer with the page's own submit`)
  return parts.join(' · ')
}

/** A mode that presses Submit (the whole hand-in, or a question's own submit) on the student's behalf: asked about at Start, enforced again by the main process. */
export const sendsOnRun = (mode: PortalMissionItem['completionMode']): boolean => mode === 'fill-and-submit' || mode === 'submit-steps'

/** The one confirmation at Start, when a run would send something for the student */
export function submitConfirmWords(
  tasks: Array<Pick<PortalMissionItem, 'title'> & { assessment?: PortalMissionItem['assessment']; completionMode?: PortalMissionItem['completionMode'] }>,
  submitOff: boolean
): { title: string; body: string; confirm: string } {
  const n = tasks.length
  const onlySteps = tasks.every((t) => t.completionMode === 'submit-steps')
  const someSteps = tasks.some((t) => t.completionMode === 'submit-steps')
  const quiz = tasks.some((t) => t.assessment) ? ' A graded quiz or test may use up its attempt.' : ''
  if (onlySteps) {
    return {
      title: n === 1 ? 'Check each answer with the page?' : `Check each answer on these ${n} tasks?`,
      body: submitOff
        ? "The app fills each question and presses that question's own Submit. This is a test build, so nothing is sent: they run as Review First."
        : `The app fills each question and presses that question's own Submit, which can use up an attempt. You hand in the whole task yourself.${quiz}`,
      confirm: n === 1 ? 'Start' : `Start ${n}`
    }
  }
  return {
    title: n === 1 ? 'Submit this task for you?' : `Submit these ${n} tasks for you?`,
    body: submitOff
      ? 'The app fills them in and presses Submit, without asking again. This is a test build, so nothing is sent: they run as Review First.'
      : `The app fills them in and presses Submit, without asking again.${someSteps ? " Step-by-Step tasks only press each question's own Submit." : ''} Your other tasks wait for you.${quiz}`,
    confirm: n === 1 ? 'Start and submit it' : `Start and submit ${n}`
  }
}
