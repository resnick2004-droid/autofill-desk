/**
 * What Courses shows for one course (Overview and Grades and feedback), joined from what the Course
 * Model already saved: units with their files and work from the tree, mastery per unit from practice,
 * the next test's readiness, the course's AI rule, and each graded item with the instructor's comment.
 * Pure: nothing here reads the portal, a model or the network.
 */
import type { CoursePageGrade, CoursePageNextTest, CoursePageUnit, CoursePageView, StudyMasteryLevel } from '@copilot/shared'
import type { CourseNode, CourseTree } from '../course/course-source'
import type { CourseKnowledgeIndex } from './concept-types'
import { findAiRule, type RuleSourceText } from './course-rule'

const LEVEL_WEIGHT: Record<StudyMasteryLevel, number> = { solid: 1, shaky: 0.5, unseen: 0 }

/** Solid counts one, shaky half, unseen nothing; null when there is nothing to practise. */
export function masteryProgress(levels: readonly StudyMasteryLevel[]): number | null {
  if (levels.length === 0) return null
  return Math.round((levels.reduce((a, l) => a + LEVEL_WEIGHT[l], 0) / levels.length) * 100) / 100
}

// A leading course code: letters then digits ("ECON 210", "HIST152", "BIO 110L"), then a dash or colon
const CODE_RE = /^\s*([\p{L}]{2,6}\s?\d{2,4}[\p{L}]?)\s*[—–:\-]\s*(.+)$/u

export function splitCourseName(full: string): { code: string; name: string } {
  const m = CODE_RE.exec(full)
  if (m) return { code: m[1].replace(/\s+/g, ' ').trim(), name: m[2].trim() }
  return { code: '', name: full.trim() }
}

function hostOf(url: string | undefined): string {
  try {
    return url ? new URL(url).hostname : ''
  } catch {
    return ''
  }
}

const WORK_KINDS = new Set(['assignment', 'quiz', 'discussion'])

/** Each node's module (the unit it sits in, however deep), by walking its parents. */
function unitOfNode(byId: ReadonlyMap<string, CourseNode>, n: CourseNode): string | null {
  const seen = new Set<string>()
  let cur: CourseNode | undefined = n
  let top: string | null = null
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    if (cur.kind === 'module') top = cur.id
    cur = cur.parentId ? byId.get(cur.parentId) : undefined
  }
  return top
}

export interface CoursePageInputs {
  course: string
  tree: CourseTree | null
  index: CourseKnowledgeIndex | null
  /** Mastery of every concept the practice knows, by concept id (a missing one is unseen). */
  levelOf: (conceptId: string) => StudyMasteryLevel
  /** Tree nodes whose content the app has saved (read). */
  readNodeIds: ReadonlySet<string>
  /** Result keys whose grade moved mastery. */
  fedResultKeys: ReadonlySet<string>
  /** Which topic (unit) a concept belongs to. */
  topicOf: (entry: { unitId?: string; unitTitle?: string }) => string
  nextTest: { examId: string; title: string; at: string; daysLeft: number; topicIds: readonly string[] } | null
  /** The syllabus and other texts that may state the AI rule, syllabus first. */
  ruleSources: readonly RuleSourceText[]
  /** The unit titles the topic ids name (for the next test's card). */
  topicTitle: (topicId: string) => string
}

export function buildCoursePage(p: CoursePageInputs): CoursePageView {
  const { tree, index } = p
  const { code, name } = splitCourseName(tree?.courseName || index?.courseName || p.course)
  const byId = new Map((tree?.nodes ?? []).map((n) => [n.id, n]))
  const readIds = new Set([...Object.keys(index?.sources ?? {}), ...p.readNodeIds])
  const results = new Map((index?.results ?? []).map((r) => [r.key, r]))

  const unitList = index?.units?.length
    ? index.units
    : (tree?.nodes ?? []).filter((n) => n.kind === 'module' && !n.hidden).map((n, order) => ({ id: n.id, title: n.title, order, nodeId: n.id }))
  const unitIds = new Set(unitList.map((u) => u.id))
  const filesOf = new Map<string, CoursePageUnit['files']>()
  const workOf = new Map<string, CoursePageUnit['work']>()
  for (const n of tree?.nodes ?? []) {
    if (n.hidden || n.kind === 'module') continue
    const unit = unitOfNode(byId, n)
    if (!unit || !unitIds.has(unit)) continue
    if (WORK_KINDS.has(n.kind)) {
      const key = `node:${n.id}`
      const r = results.get(key)
      const dueAt = n.dueAt ?? index?.links?.find((l) => l.key === key)?.dueAt
      workOf.set(unit, [...(workOf.get(unit) ?? []), { key, title: n.title, kind: n.kind as 'assignment' | 'quiz' | 'discussion', ...(dueAt ? { dueAt } : {}), ...(r ? { score: { earned: r.earned, possible: r.possible } } : {}) }])
    } else if (n.readable) {
      filesOf.set(unit, [...(filesOf.get(unit) ?? []), { id: n.id, title: n.title, ...(n.url ? { url: n.url } : {}), read: readIds.has(n.id) }])
    }
  }

  const conceptsByTopic = new Map<string, string[]>()
  for (const e of index?.entries ?? []) {
    const t = p.topicOf(e)
    conceptsByTopic.set(t, [...(conceptsByTopic.get(t) ?? []), e.id])
  }
  const units: CoursePageUnit[] = unitList.map((u) => {
    const concepts = conceptsByTopic.get(u.id) ?? []
    const mastery: CoursePageUnit['mastery'] = { solid: 0, shaky: 0, unseen: 0 }
    const levels = concepts.map((id) => p.levelOf(id))
    for (const l of levels) mastery[l]++
    return { id: u.id, title: u.title, files: filesOf.get(u.id) ?? [], work: workOf.get(u.id) ?? [], concepts: concepts.length, mastery, progress: masteryProgress(levels) ?? 0 }
  })

  let nextTest: CoursePageNextTest | null = null
  if (p.nextTest) {
    const ids = p.nextTest.topicIds.flatMap((t) => conceptsByTopic.get(t) ?? [])
    nextTest = { examId: p.nextTest.examId, title: p.nextTest.title, at: p.nextTest.at, daysLeft: p.nextTest.daysLeft, readiness: masteryProgress(ids.map((id) => p.levelOf(id))), units: p.nextTest.topicIds.map(p.topicTitle).filter(Boolean) }
  }

  const grades: CoursePageGrade[] = [...(index?.results ?? [])]
    .sort((a, b) => b.gradedAt.localeCompare(a.gradedAt))
    .map((r) => ({ key: r.key, title: r.title, earned: r.earned, possible: r.possible, gradedAt: r.gradedAt, ...(r.feedback ? { feedback: r.feedback } : {}), fedPractice: p.fedResultKeys.has(r.key) }))

  return {
    course: p.course,
    code,
    name,
    portal: hostOf(tree?.courseUrl),
    filesRead: readIds.size,
    ready: Boolean(index && index.entries.length > 0),
    units,
    nextTest,
    rule: findAiRule(p.ruleSources),
    grades
  }
}
