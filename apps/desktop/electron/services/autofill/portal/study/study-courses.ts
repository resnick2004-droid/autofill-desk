/**
 * The courses Study knows: every course the app read, not only the ones on the checklist.
 *
 * The checklist holds what the last sweep looked at, and a sweep can cover one site (a homework
 * platform) while the student's other courses were read earlier, when Automate worked on them.
 * Study reads those courses' saved trees (portal/course/course-snapshot-store.ts) and takes from
 * each course the checklist does not cover what a sweep would have listed from the same data: the
 * dated activities still ahead (`dueItemsFromTree` + `isListedOnChecklist`, the sweep's own rule).
 * The planner then picks the quizzes and exams out of them with its one exam rule.
 *
 * Pure and local: no portal, no model, no `electron` import.
 */
import type { CourseTree } from '../course/course-source'
import { dueItemsFromTree, isListedOnChecklist, itemTypeForKind } from '../course/course-due-list'
import { localDueAt } from '../mission/upcoming'
import { slug, type ExamChecklistItem } from './study-planner'

/** Course names compared the way the planner compares them. */
export const courseKeyOf = (name: string): string => slug(name)

/**
 * What the course data lists as still to hand in, as checklist items, for each read course that
 * no checklist item belongs to. A course the checklist covers is left to the checklist: its sweep
 * knew the student's state of each item (done, exempt) and the saved tree does not.
 */
export function courseDataItems(trees: readonly CourseTree[], checklist: readonly Pick<ExamChecklistItem, 'course'>[], nowMs: number): ExamChecklistItem[] {
  const covered = new Set(checklist.map((i) => courseKeyOf(i.course)).filter(Boolean))
  const out: ExamChecklistItem[] = []
  for (const tree of trees) {
    const key = courseKeyOf(tree.courseName)
    if (!key || covered.has(key)) continue
    covered.add(key) // one tree per course
    for (const item of dueItemsFromTree(tree)) {
      if (!isListedOnChecklist(item, nowMs)) continue
      out.push({
        id: `course:${key}:${item.id}`,
        title: item.title,
        course: tree.courseName,
        itemType: itemTypeForKind(item.kind),
        dueAt: localDueAt(item.dueAt),
        bucket: 'task',
        status: 'pending',
        courseDataId: item.id,
        ...(item.handIn?.length ? { handIn: [...item.handIn] } : {})
      })
    }
  }
  return out
}

/**
 * The titles of every dated piece of work in each read course's data, done or not, by course
 * name: a grading row ("Weekly quizzes 25%") is shared among all of them, not only the ones left.
 */
export function courseActivityTitles(trees: readonly CourseTree[]): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const tree of trees) out[tree.courseName] = dueItemsFromTree(tree).filter((i) => !i.hidden).map((i) => i.title)
  return out
}

/** Every course Study shows: the checklist's, the exams', and every course the app read. */
export function studyCourseNames(groups: ReadonlyArray<readonly string[]>): string[] {
  const byKey = new Map<string, string>()
  for (const group of groups) for (const name of group) if (name && courseKeyOf(name) && !byKey.has(courseKeyOf(name))) byKey.set(courseKeyOf(name), name)
  return [...byKey.values()].sort((a, b) => a.localeCompare(b))
}
