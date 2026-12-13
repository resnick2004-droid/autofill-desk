import { isTaskFinished, type PortalMissionItem, type PortalMissionPlan, type PortalWorkLane } from '@copilot/shared'
import { parseDueTsClient } from './constants'

/** How the Today list reads each task, derived only from the task's own data. */

export type DueGroupKey = 'overdue' | 'today' | 'week' | 'later' | 'nodate'

export const DUE_GROUP_LABELS: Record<DueGroupKey, string> = {
  overdue: 'Overdue',
  today: 'Today',
  week: 'This week',
  later: 'Later',
  nodate: 'No date'
}

export const DUE_GROUP_ORDER: DueGroupKey[] = ['overdue', 'today', 'week', 'later', 'nodate']

const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
const DAY = 86_400_000

export function dueGroupOf(item: PortalMissionItem, now: Date): DueGroupKey {
  const ts = parseDueTsClient(item)
  if (!Number.isFinite(ts)) return 'nodate'
  if (ts < now.getTime()) return 'overdue'
  const today = startOfDay(now)
  if (ts < today + DAY) return 'today'
  if (ts < today + 7 * DAY) return 'week'
  return 'later'
}

const timeOf = (d: Date): string =>
  d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(':00', '')

/** "Today, 11:59 PM" · "Tomorrow, 11:59 PM" · "Wed, Dec 16" · "Overdue · Dec 9" · the portal's own words */
export function plainDue(item: PortalMissionItem, now: Date): string {
  const ts = parseDueTsClient(item)
  if (!Number.isFinite(ts)) return item.dueLabel ? item.dueLabel : 'No date'
  const d = new Date(ts)
  const day = startOfDay(d)
  const today = startOfDay(now)
  const date = d.toLocaleDateString([], { month: 'short', day: 'numeric' })
  if (ts < now.getTime()) return day === today ? `Overdue · ${timeOf(d)}` : `Overdue · ${date}`
  if (day === today) return `Today, ${timeOf(d)}`
  if (day === today + DAY) return `Tomorrow, ${timeOf(d)}`
  if (day < today + 7 * DAY) return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
  return d.getFullYear() === now.getFullYear()
    ? date
    : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
}

/** Universal lane: the item's own, else read from its kind (kept from the earlier checklist) */
export function laneOf(item: PortalMissionItem): PortalWorkLane {
  if (item.workLane) return item.workLane
  if (item.deliverable || /project|presentation|paper|video|essay|report/i.test(item.itemType)) {
    return 'copilot-prep'
  }
  if (/proctor|in-person|oral|lockdown/i.test(`${item.itemType} ${item.title}`)) return 'student-only'
  return 'fillable'
}

/** What the app will do with this task, in a short phrase */
export function whatAppDoes(item: PortalMissionItem): string {
  const lane = laneOf(item)
  const canRun = Boolean(item.url)
  if (lane === 'student-only') {
    return canRun ? 'Only you can do this · prepares a study sheet' : 'Only you can do this'
  }
  if (!canRun) return 'No link found · open it on your portal'
  if (lane === 'copilot-prep') {
    const kinds = new Set((item.deliverable?.files ?? []).map((f) => f.kind))
    if (kinds.has('pptx') && kinds.has('docx')) return 'Prepares slides and a Word file'
    if (kinds.has('pptx')) return 'Prepares a slide deck'
    if (kinds.has('docx')) return 'Prepares a Word file'
    if (kinds.has('script')) return 'Prepares your script'
    if (item.appPartHint) return item.appPartHint
    return 'Prepares the files for you'
  }
  switch (item.completionMode) {
    case 'prepare-only':
      return 'Works out the answers into a file'
    case 'submit-steps':
      return 'Fills and checks each question, then waits for you'
    case 'fill-and-submit':
      return 'Fills it and submits it'
    default:
      return 'Fills it and waits for you'
  }
}

export type ChipTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger'

/** The status chip on a row (none while a task simply waits its turn) */
export function statusOf(
  item: PortalMissionItem,
  missionStatus: PortalMissionPlan['status'] | undefined
): { label: string; tone: ChipTone } | null {
  switch (item.status) {
    case 'running':
      if (missionStatus === 'paused') return { label: 'Paused', tone: 'warn' }
      return {
        label: item.totalFields > 0 ? `Working · ${item.filledCount} of ${item.totalFields}` : 'Working',
        tone: 'accent'
      }
    case 'ready-review':
      if (item.deliverable) {
        const n = item.deliverable.files.length
        return { label: `${n} file${n === 1 ? '' : 's'} ready`, tone: 'ok' }
      }
      return { label: 'Filled · ready for you', tone: 'ok' }
    case 'flagged':
      return { label: item.questionNeeded ? 'Needs the question' : 'Needs you', tone: 'warn' }
    case 'error':
      return { label: 'Didn’t finish', tone: 'danger' }
    case 'completed':
      return { label: 'Done', tone: 'ok' }
    case 'skipped':
      return { label: 'Skipped', tone: 'neutral' }
    default:
      return null
  }
}

/** "just now" · "10 minutes ago" · "3 hours ago" · "yesterday" · "on Dec 9" */
export function relativeTime(ts: number, now: number): string {
  const diff = Math.max(0, now - ts)
  const min = Math.round(diff / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  if (h < 48) return 'yesterday'
  return `on ${new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' })}`
}

export const isItemDone = (i: PortalMissionItem): boolean => i.status === 'completed' || i.status === 'skipped'

// ---------------------------------------------------------------- what Start runs

/**
 * The tasks Start would run: checked, with an address, not running, and not finished by the last
 * run (ready for review, done, or prepared for the student). The main process selects the same way
 * (`selectRunQueue` in portal/mission/task-outcome.ts), so the count and the run agree.
 */
export function tasksToStart(items: PortalMissionItem[]): PortalMissionItem[] {
  return items.filter((i) => i.bucket === 'task' && i.selected && Boolean(i.url) && i.status !== 'running' && !isTaskFinished(i))
}

/**
 * Today's main button. Something checked to start: the primary "Start N tasks". Tasks left but none
 * checked: Start, not clickable. Nothing left to start (everything finished): plain words, no button.
 */
export function startButtonOf(toStart: number, stillToDo: number): { label: string; primary: boolean; disabled: boolean } {
  if (toStart > 0) return { label: `Start ${toStart} task${toStart === 1 ? '' : 's'}`, primary: true, disabled: false }
  if (stillToDo > 0) return { label: 'Start', primary: true, disabled: true }
  return { label: 'Nothing left to start', primary: false, disabled: true }
}

// ---------------------------------------------------------------- what is to do (one meaning everywhere)

/**
 * "To do" means one thing on every surface (Today's header, the To do tab, the sidebar badge, the
 * footer, the line after a run): the tasks the student still has to act on — every task not done
 * or skipped. They split in two: **waiting for you** (the app did its part — ready to check, or
 * prepared into a file — and the student checks, uploads or submits) and **still to start** (the
 * app has not done its part: not run yet, stopped, or left to the student without a result).
 */
export interface ToDoCounts {
  toDo: number
  waiting: number
  stillToStart: number
  /** Of the to-do tasks, by how the last run left them */
  ready: number
  needsYou: number
  failed: number
}

export function toDoTasksOf(items: PortalMissionItem[]): PortalMissionItem[] {
  return items.filter((i) => i.bucket === 'task' && !isItemDone(i))
}

export function toDoCountsOf(items: PortalMissionItem[]): ToDoCounts {
  const tasks = toDoTasksOf(items)
  const waiting = tasks.filter(isTaskFinished).length
  const count = (s: PortalMissionItem['status']): number => tasks.filter((i) => i.status === s).length
  return {
    toDo: tasks.length,
    waiting,
    stillToStart: tasks.length - waiting,
    ready: count('ready-review'),
    needsYou: count('flagged'),
    failed: count('error')
  }
}

/** "3 to do: 1 waiting for you, 2 still to start" — the header's and the after-run line's head */
export function toDoWords(c: ToDoCounts): string {
  if (c.toDo === 0) return 'Nothing to do'
  if (c.waiting === 0) return `${c.toDo} to do`
  if (c.stillToStart === 0) return `${c.toDo} to do, ${c.toDo === 1 ? 'waiting' : 'all waiting'} for you`
  return `${c.toDo} to do: ${c.waiting} waiting for you, ${c.stillToStart} still to start`
}

/**
 * The line after a run: the to-do count in the same words as the header, then how the run left
 * them ("2 to do, all waiting for you — 2 ready for you to check"). Empty when the run left nothing.
 */
export function lastRunWords(c: ToDoCounts): string {
  const parts = [
    c.ready > 0 ? `${c.ready} ready for you to check` : '',
    c.needsYou > 0 ? `${c.needsYou} need${c.needsYou === 1 ? 's' : ''} you` : '',
    c.failed > 0 ? `${c.failed} didn’t finish` : ''
  ].filter(Boolean)
  if (parts.length === 0) return ''
  return `${toDoWords(c)} — ${parts.join(' · ')}`
}

/** The footer's count: how many of the tasks still to start are checked, and how many wait for you. */
export function startCountWords(toStart: number, stillToStart: number, waiting: number): string {
  const wait = waiting > 0 ? `${waiting} waiting for you` : ''
  if (stillToStart === 0) return wait || 'Nothing left to start'
  const head = `${stillToStart} still to start, ${toStart} checked`
  return wait ? `${head} · ${wait}` : head
}

// ---------------------------------------------------------------- the row's chips

/** The kind of work a task is, read from the item's own structure (course data, lane, what was made). */
export type WorkKind = 'discussion' | 'quiz' | 'written' | 'file' | 'paper' | 'presentation' | 'video' | 'exam' | 'outside-tool'

export const WORK_KIND_WORDS: Record<WorkKind, string> = {
  discussion: 'Discussion post',
  quiz: 'Quiz',
  written: 'Written answer',
  file: 'File to hand in',
  paper: 'Paper',
  presentation: 'Presentation',
  video: 'Video',
  exam: 'Exam',
  'outside-tool': 'Outside tool'
}

/**
 * The kind of work, from the item's own kind: the course data's activity kind (`courseDataId` is
 * `<kind>:<id>`) and how it is handed in (`handIn`), else the deliverable the app made for it, else
 * its lane. Never from its words.
 */
export function workKindOf(item: PortalMissionItem): WorkKind | null {
  const dataKind = (item.courseDataId || '').split(':')[0]
  const handIn = item.handIn ?? []
  if (dataKind === 'discussion' || handIn.includes('post')) return 'discussion'
  if (dataKind === 'quiz' || handIn.includes('quiz')) return 'quiz'
  if (dataKind === 'tool') return 'outside-tool'
  // Typed on the portal (no file allowed): a written answer, not a file
  if (handIn.includes('text') && !handIn.includes('file')) return 'written'
  const lane = laneOf(item)
  if (lane === 'copilot-prep') {
    switch (item.result?.fileKind ?? item.deliverable?.kind) {
      case 'paper':
        return 'paper'
      case 'presentation':
      case 'mixed':
        return 'presentation'
      case 'video-script':
        return 'video'
      case 'study-guide':
        return 'exam'
      default:
        return 'file'
    }
  }
  if (dataKind === 'assignment') return 'file'
  if (lane === 'student-only') return 'exam'
  return null
}

/** True when `text` says nothing the title does not: equal to it, or contained in it (case aside). */
function repeatsTitle(text: string, title: string): boolean {
  const t = text.trim().toLowerCase()
  const head = title.trim().toLowerCase()
  return !t || t === head || head.includes(t)
}

/**
 * The type chip. When the course's own data says how the work is handed in, the kind of work it
 * gives comes first ("Written answer" says more than the portal's "Assignment"); else the item's
 * own type, unless it repeats the title ("Final Project" on a row titled "Final Project"), then the
 * kind of work; none when everything repeats the title.
 */
export function typeChipOf(item: PortalMissionItem): string | null {
  const kind = workKindOf(item)
  const words = kind ? WORK_KIND_WORDS[kind] : ''
  const kindSaysMore = Boolean(words) && !repeatsTitle(words, item.title)
  if (kindSaysMore && (item.handIn?.length ?? 0) > 0) return words
  const own = String(item.itemType || '').trim()
  if (own && !repeatsTitle(own, item.title)) return own
  return kindSaysMore ? words : null
}

/**
 * The importance chip, in its own slot: shown for high and critical work. Its words are the reason
 * when the reason is short and says something the title and the type chip do not; else the level.
 */
export function importanceChipOf(
  item: PortalMissionItem,
  typeChip: string | null
): { label: string; tone: 'danger' | 'warn' } | null {
  if (item.importance !== 'critical' && item.importance !== 'high') return null
  const tone = item.importance === 'critical' ? 'danger' : 'warn'
  const level = item.importance === 'critical' ? 'Major' : 'Important'
  const reason = (item.importanceReason || '')
    .split('·')
    .map((s) => s.trim())
    .find((s) => s && !/^(due\b|in \d|today|tonight|tomorrow|overdue)/i.test(s))
  if (!reason || reason.length > 32 || repeatsTitle(reason, item.title)) return { label: level, tone }
  if (typeChip && reason.toLowerCase() === typeChip.toLowerCase()) return { label: level, tone }
  return { label: reason, tone }
}
