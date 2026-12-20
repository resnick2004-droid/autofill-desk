import type { PortalMissionItem, StudyExamView } from '@copilot/shared'
import type { ScheduleEntry } from '../schedule-model'

/** The schedule found some tasks to be an exam or a quiz: a row's badge and button name them the same way */
export function scheduleKindsOf(entries: readonly ScheduleEntry[]): Map<string, 'exam' | 'quiz'> {
  const out = new Map<string, 'exam' | 'quiz'>()
  for (const e of entries) if (e.task && (e.kind === 'exam' || e.kind === 'quiz')) out.set(e.task.id, e.kind)
  return out
}

/** The test a task is, matched by the checklist task it was found as, else by course and title */
export function examOfTask(exams: readonly StudyExamView[], item: PortalMissionItem): StudyExamView | undefined {
  return exams.find((e) => e.itemId === item.id) ?? exams.find((e) => e.course === item.course && item.title.includes(e.title.slice(0, 20)))
}
