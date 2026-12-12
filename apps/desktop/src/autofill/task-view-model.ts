import {
  PORTAL_COMPLETION_MODES,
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

/** What is left for the student, in one sentence */
export function leftForYou(item: PortalMissionItem): string {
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

/** When the test-build floor held a task below the student's choice: what happened instead */
export function heldBackLine(item: PortalMissionItem): string | null {
  const r = item.result
  if (!r?.heldBack) return null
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
 * The tasks a Start would submit: checked, fill-in, set to Fill and Submit. In a test build none
 * really is (`submitOff`); the list still names them, so the sentence can say so.
 */
export function tasksSetToSubmit(items: PortalMissionItem[], lane: (i: PortalMissionItem) => string): PortalMissionItem[] {
  return items.filter((i) => i.selected && Boolean(i.url) && i.completionMode === 'fill-and-submit' && lane(i) === 'fillable')
}

/** Today's footer: whether anything will be sent, in plain words */
export function sendSentence(setToSubmit: number, submitOff: boolean): string {
  if (setToSubmit === 0) return 'Nothing will be submitted'
  if (submitOff) return `Nothing will be submitted (test build: Fill and Submit runs as Review First)`
  return `${plural(setToSubmit, 'task')} will be submitted for you`
}

/** The one confirmation at Start, when a run would submit */
export function submitConfirmWords(tasks: Array<Pick<PortalMissionItem, 'title'>>, submitOff: boolean): { title: string; body: string; confirm: string } {
  const n = tasks.length
  return {
    title: n === 1 ? 'Submit this task for you?' : `Submit these ${n} tasks for you?`,
    body: submitOff
      ? 'The app fills them in and presses Submit, without asking again. This is a test build, so nothing is sent: they run as Review First.'
      : 'The app fills them in and presses Submit, without asking again. Your other tasks wait for you.',
    confirm: n === 1 ? 'Start and submit it' : `Start and submit ${n}`
  }
}
