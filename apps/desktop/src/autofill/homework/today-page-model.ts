/**
 * What the Today page says: the greeting, the one Up next card, and the short list under it.
 * Up next goes in this order: work ready to check, then work due today, then overdue work, then
 * study. Plain functions of the tasks, the study overview and the clock.
 */
import type { PortalMissionItem, StudyOverview } from '@copilot/shared'
import { dueGroupOf, plainDue } from '../today-model'
import { sortByDueDateAsc } from '../constants'
import { studyPromptOf } from '../study-words'
import { courseCodeOf, homeworkRowOf, homeworkTabsOf, isStudentOnly, type RowButtonKind } from './homework-model'

export function greetingOf(now: Date, name: string): string {
  const hour = now.getHours()
  const part = hour < 5 ? 'Hello' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const first = (name || '').trim().split(/\s+/)[0]
  return first && first.toLowerCase() !== 'student' ? `${part}, ${first}` : part
}

export type UpNext =
  | { kind: 'check'; item: PortalMissionItem; title: string; meta: string; why: string; button: string }
  | { kind: 'today' | 'overdue'; item: PortalMissionItem; title: string; meta: string; why: string; button: string; action: RowButtonKind; disabled: boolean }
  | { kind: 'study'; examId: string; title: string; meta: string; why: string; button: string }

/** The one thing to do next, or null when nothing is waiting and nothing is near */
export function upNextOf(
  items: readonly PortalMissionItem[],
  now: Date,
  overview: StudyOverview | null,
  scheduleKinds?: ReadonlyMap<string, 'exam' | 'quiz'>
): UpNext | null {
  const { list, ready } = homeworkTabsOf(items)
  const byDue = (xs: PortalMissionItem[]): PortalMissionItem[] => sortByDueDateAsc([...xs])
  const meta = (i: PortalMissionItem): string => `${courseCodeOf(i.course)} · ${plainDue(i, now)}`
  const first = byDue(ready)[0]
  if (first) return { kind: 'check', item: first, title: first.title, meta: meta(first), why: 'The app did its part. Look it over before you hand it in.', button: 'Check' }
  const startable = (i: PortalMissionItem): boolean => !isStudentOnly(i, scheduleKinds?.get(i.id))
  // The button is the task's own row button, so Today and Homework never disagree about it
  const buttonOf = (i: PortalMissionItem): { button: string; action: RowButtonKind; disabled: boolean } => {
    const b = homeworkRowOf(i, now, scheduleKinds?.get(i.id)).button
    return { button: b.label === 'Practice' ? 'Practice' : 'Start', action: b.kind, disabled: b.disabled }
  }
  const due = byDue(list.filter((i) => dueGroupOf(i, now) === 'today'))
  const todayItem = due.find(startable) ?? due[0]
  if (todayItem) return { kind: 'today', item: todayItem, title: todayItem.title, meta: meta(todayItem), why: 'Due today.', ...buttonOf(todayItem) }
  const late = byDue(list.filter((i) => dueGroupOf(i, now) === 'overdue'))
  const lateItem = late.find(startable) ?? late[0]
  if (lateItem) return { kind: 'overdue', item: lateItem, title: lateItem.title, meta: meta(lateItem), why: 'This one is overdue. Hand it in as soon as you can.', ...buttonOf(lateItem) }
  const study = studyPromptOf(overview)
  if (study) return { kind: 'study', examId: study.examId, title: 'Study for your next test', meta: study.text, why: 'Nothing is due, so this is a good time to practise.', button: 'Practise' }
  return null
}

/** The short Homework list on Today: what to do first, never more than `max` */
export function todayListOf(items: readonly PortalMissionItem[], now: Date, skip: string | null, max = 4): PortalMissionItem[] {
  const { list, ready } = homeworkTabsOf(items)
  return sortByDueDateAsc([...ready, ...list]).filter((i) => i.id !== skip && dueGroupOf(i, now) !== 'later' && dueGroupOf(i, now) !== 'nodate').slice(0, max)
}

/** Announcements: messages and notes that are not tasks and not yet handled */
export const announcementsOf = (items: readonly PortalMissionItem[]): PortalMissionItem[] =>
  sortByDueDateAsc(items.filter((i) => i.bucket !== 'task' && i.status !== 'completed' && i.status !== 'skipped'))
