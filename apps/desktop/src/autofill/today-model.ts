import type { PortalMissionItem, PortalMissionPlan, PortalWorkLane } from '@copilot/shared'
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
