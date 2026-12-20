/**
 * What the Homework page and the Today page read off a task: its tab, its group, the words and the
 * one button of its row, and the three steps its side panel tells. Plain functions of a task and
 * the clock, so the tests call them directly. Nothing here changes what the app may do: which
 * modes exist and what each allows is the action gate's (portal/safety/action-gate.ts); these
 * functions only say it in student words.
 */
import { isTaskFinished, PORTAL_COMPLETION_MODES, type PortalCompletionMode, type PortalMissionItem } from '@copilot/shared'
import {
  DUE_GROUP_LABELS,
  DUE_GROUP_ORDER,
  dueGroupOf,
  isItemDone,
  laneOf,
  plainDue,
  rowChipsOf,
  statusOf,
  type ChipTone,
  type DueGroupKey
} from '../today-model'
import { sortByDueDateAsc, type TodayView } from '../constants'
import { sendsOnRun } from '../task-view-model'

/** The Homework page's three tabs, as the `TodayView` the app keeps ('list' is To do) */
export const HOMEWORK_TABS: ReadonlyArray<{ value: TodayView; label: string }> = [
  { value: 'list', label: 'To do' },
  { value: 'ready', label: 'Ready to check' },
  { value: 'done', label: 'Done' }
]

/** "ECON 210 — Principles of Microeconomics (Section 351)" → "ECON 210"; a course with no code keeps its first words */
export function courseCodeOf(course: string): string {
  const name = (course || '').trim()
  if (!name) return 'General'
  const code = /^([A-Za-z]{2,6})[\s-]?(\d{2,4}[A-Za-z]?)/.exec(name)
  if (code) return `${code[1].toUpperCase()} ${code[2]}`
  const head = name.split(/\s[—–-]\s/)[0].trim()
  return head.length > 16 ? `${head.slice(0, 15).trimEnd()}…` : head
}

/** A task the app did its part on and the student checks (or hands in): Ready to check */
export const isReadyToCheck = (item: PortalMissionItem): boolean =>
  item.bucket === 'task' && !isItemDone(item) && item.status !== 'running' && (item.status === 'ready-review' || isTaskFinished(item))

/** The tasks of each tab; announcements (any other bucket) belong to Today, not here */
export function homeworkTabsOf(items: readonly PortalMissionItem[]): Record<TodayView, PortalMissionItem[]> {
  const tasks = items.filter((i) => i.bucket === 'task')
  return {
    list: tasks.filter((i) => !isItemDone(i) && !isReadyToCheck(i)),
    ready: tasks.filter(isReadyToCheck),
    done: tasks.filter(isItemDone)
  }
}

export interface HomeworkGroup {
  key: DueGroupKey
  label: string
  items: PortalMissionItem[]
}

/** Overdue, Today, This week, then Later and No date so nothing drops out of sight; soonest first inside a group */
export function homeworkGroupsOf(items: readonly PortalMissionItem[], now: Date): HomeworkGroup[] {
  const sorted = sortByDueDateAsc([...items])
  return DUE_GROUP_ORDER.map((key) => ({ key, label: DUE_GROUP_LABELS[key], items: sorted.filter((i) => dueGroupOf(i, now) === key) })).filter((g) => g.items.length > 0)
}

export type RowButtonKind = 'start' | 'check' | 'practice'

export interface HomeworkRow {
  id: string
  badge: string
  title: string
  code: string
  due: string
  dueTone: 'late' | 'soon' | ''
  pill: { label: string; tone: ChipTone }
  button: { kind: RowButtonKind; label: string; disabled: boolean }
}

/**
 * Work only the student can do (anything proctored or in person; an exam the schedule found that
 * the app cannot fill): its button opens practice, never Start. A fillable task keeps its Start
 * even when the schedule calls it an exam, because the student may choose to run it.
 */
export const isStudentOnly = (item: PortalMissionItem, scheduleKind?: 'exam' | 'quiz'): boolean =>
  laneOf(item) === 'student-only' || (scheduleKind === 'exam' && laneOf(item) !== 'fillable')

/**
 * One row: a type badge, the title, the course code and the due time, one pill and one button.
 * The button is Check once there is something to check, Practice for work only the student can do,
 * and Start for the rest; every other action is in the side panel.
 */
export function homeworkRowOf(item: PortalMissionItem, now: Date, scheduleKind?: 'exam' | 'quiz'): HomeworkRow {
  const group = dueGroupOf(item, now)
  const type = rowChipsOf(item, now, scheduleKind).find((c) => c.kind === 'type')
  const status = statusOf(item, undefined)
  const done = isItemDone(item)
  let pill: HomeworkRow['pill']
  if (done) pill = { label: item.status === 'skipped' ? 'Skipped' : 'Done', tone: item.status === 'skipped' ? 'neutral' : 'ok' }
  else if (item.status === 'running') pill = { label: 'Working', tone: 'accent' }
  else if (isReadyToCheck(item)) pill = { label: 'Ready to check', tone: 'ok' }
  else if (status && (item.status === 'flagged' || item.status === 'error')) pill = { label: status.label, tone: status.tone }
  else if (group === 'overdue') pill = { label: 'Overdue', tone: 'danger' }
  else if (group === 'today') pill = { label: 'Due today', tone: 'warn' }
  else pill = { label: 'Not started', tone: 'neutral' }

  let button: HomeworkRow['button']
  if (done || isReadyToCheck(item)) button = { kind: 'check', label: 'Check', disabled: false }
  else if (isStudentOnly(item, scheduleKind)) button = { kind: 'practice', label: 'Practice', disabled: false }
  else if (item.status === 'running') button = { kind: 'start', label: 'Working…', disabled: true }
  else button = { kind: 'start', label: 'Start', disabled: !item.url }
  return {
    id: item.id,
    badge: type?.label || (item.itemType || '').trim() || 'Assignment',
    title: item.title,
    code: courseCodeOf(item.course),
    due: plainDue(item, now),
    dueTone: group === 'overdue' ? 'late' : group === 'today' ? 'soon' : '',
    pill,
    button
  }
}

// ---------------------------------------------------------------- the side panel

/** A task set to a mode that sends something on the page: the student confirms it once at Start */
export const handsInOnRun = (item: PortalMissionItem): boolean => sendsOnRun(item.completionMode) && laneOf(item) === 'fillable'

/**
 * Three steps, in the words of what this task will do in the mode it is set to. Work the app
 * cannot run says so in the same three lines.
 */
export function panelStepsOf(item: PortalMissionItem): [string, string, string] {
  const lane = laneOf(item)
  if (lane === 'student-only') return ['The app cannot do this one for you.', 'It builds practice and a cheat sheet from your course material.', 'You take it yourself.']
  if (lane === 'copilot-prep') return ['Reads the assignment and your course material.', 'Writes the files for it (a document, slides or a script).', 'You check the files and hand them in.']
  const read = 'Reads the assignment and your course material.'
  switch (item.completionMode as PortalCompletionMode) {
    case 'fill-and-submit':
      return [read, 'Fills in your answers on the page.', 'Hands it in for you.']
    case 'submit-steps':
      return [read, 'Fills in and checks one question at a time.', 'Stops before the last hand-in, which stays yours.']
    case 'prepare-only':
      return [read, 'Works out your answers and saves them in a file.', 'Touches nothing on the page; you type or paste them.']
    default:
      return [read, 'Fills in your answers on the page.', 'Stops there so you can check them, then you hand it in.']
  }
}

/** The two choices up front, and the two under More ways */
export const MAIN_MODES: readonly PortalCompletionMode[] = ['fill-and-review', 'fill-and-submit']
export const MORE_MODES: readonly PortalCompletionMode[] = ['prepare-only', 'submit-steps']
export const modeMeta = (mode: PortalCompletionMode): { label: string; description: string } =>
  PORTAL_COMPLETION_MODES.find((m) => m.value === mode) ?? { label: mode, description: '' }

/** Graded-quiz line of a task, in plain words; it informs and never blocks (portal/mission/graded-assessment.ts) */
export function assessmentLine(item: PortalMissionItem): string | null {
  const a = item.assessment
  if (!a) return null
  const base = a.proctored ? 'A proctored quiz or test: the app does not run these.' : 'A graded quiz or test: it may use up your attempt.'
  return `${base} You choose how far the app goes.`
}

// ---------------------------------------------------------------- Start all

/** What Start all would run: the to-do tasks the app can start now (a link, not only yours, not running or finished) */
export function startAllOf(todo: readonly PortalMissionItem[]): PortalMissionItem[] {
  return todo.filter((i) => Boolean(i.url) && laneOf(i) !== 'student-only' && i.status !== 'running' && !isTaskFinished(i) && !i.assessment?.proctored)
}

/** What a run of these tasks hands in: the ones the student must confirm, named in the one question */
export const handInTasksOf = (tasks: readonly PortalMissionItem[]): PortalMissionItem[] => tasks.filter(handsInOnRun)

/** The Homework page's subtitle: how many are to do and how many wait for a check */
export function homeworkSummary(counts: { todo: number; ready: number; overdue: number }): string {
  const parts = [`${counts.todo} to do`]
  if (counts.overdue > 0) parts.push(`${counts.overdue} overdue`)
  if (counts.ready > 0) parts.push(`${counts.ready} ready to check`)
  return parts.join(' · ')
}
