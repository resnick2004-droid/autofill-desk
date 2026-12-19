/**
 * The course's shape, read from what is already saved (no network, no model): its units from the
 * tree's modules, its learning objectives from the syllabus and the unit pages, and which units,
 * objectives, concepts and sources a task (an assignment, a quiz, an exam) covers.
 */
import { createHash } from 'crypto'
import { namedUnitsIn, unitRefsIn } from '../course/course-select'
import type { CourseNode, CourseTree } from '../course/course-source'
import { queryCourseKnowledge } from './concept-query'
import { splitIntoPages } from './concept-distill'
import type { CourseKnowledgeIndex, CourseUnit, KnowledgeEntry, LearningObjective } from './concept-types'

const sha = (s: string): string => createHash('sha1').update(s, 'utf8').digest('hex')

/** Modules of the tree, in the order the course lists them: the course's units. */
export function unitsFromTree(tree: CourseTree | null): CourseUnit[] {
  if (!tree) return []
  const out: CourseUnit[] = []
  for (const n of tree.nodes) {
    if (n.kind !== 'module' || n.hidden) continue
    out.push({ id: n.id, nodeId: n.id, title: n.title, order: out.length })
  }
  return out
}

// A heading that introduces the objectives, in the languages courses are commonly taught in. The cue
// is the one place wording is matched; the objectives themselves are the list that follows it.
const OBJECTIVES_HEADING_RE =
  /^\s*(?:[#>*\-\d.\s]*)(?:(?:course|unit|module|week|chapter|learning)\s+)?(?:learning\s+)?(?:objectives?|outcomes?|goals?|objetivos|resultados\s+de\s+aprendizaje|objectifs|lernziele)\b[^\n]{0,60}:?\s*$/i
const ABLE_TO_RE = /(?:students?|you|learners?)\s+(?:will|should)\s+(?:be\s+able\s+to|learn\s+to)\s*:?\s*(.{12,220})/i
const LIST_ITEM_RE = /^\s*(?:[-*•▪◦–]|\(?\d{1,2}[.)]|\(?[a-z][.)])\s+(.{12,260})$/
const MAX_OBJECTIVES_PER_SOURCE = 12

function cleanLine(s: string): string {
  return s.replace(/\s+/g, ' ').replace(/[.;]\s*$/, '').trim()
}

/** The objectives one document states: the list under an objectives heading, and "students will be able to" lines. */
export function objectivesIn(text: string, where: { sourceId: string; unitId?: string }): LearningObjective[] {
  const found: LearningObjective[] = []
  const seen = new Set<string>()
  const push = (raw: string, page?: number): void => {
    const t = cleanLine(raw)
    if (t.length < 12 || found.length >= MAX_OBJECTIVES_PER_SOURCE) return
    const key = t.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    found.push({ id: `obj:${sha(`${where.sourceId}|${key}`).slice(0, 12)}`, text: t, unitId: where.unitId, sourceId: where.sourceId, page })
  }
  const pages = splitIntoPages(text)
  for (const pg of pages) {
    const lines = pg.text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const able = ABLE_TO_RE.exec(lines[i])
      if (able) {
        push(able[1], pg.page)
        // "Students will be able to:" followed by a list
        if (/:\s*$/.test(lines[i]) || able[1].trim().length < 3) continue
      }
      if (!OBJECTIVES_HEADING_RE.test(lines[i])) continue
      for (let j = i + 1; j < lines.length && j <= i + 24; j++) {
        const line = lines[j]
        if (!line.trim()) {
          if (found.length > 0 || j > i + 2) break
          continue
        }
        const item = LIST_ITEM_RE.exec(line)
        if (item) push(item[1], pg.page)
        else if (OBJECTIVES_HEADING_RE.test(line) || /^\s*#/.test(line)) break
        else if (!ABLE_TO_RE.test(line) && line.trim().length > 90) break
      }
    }
  }
  return found
}

export interface TaskAbout {
  title: string
  instructions?: string
}

export interface Coverage {
  /** Why these: the task names units, only concepts share its words, or the model knows nothing of it. */
  how: 'named-units' | 'concepts' | 'none'
  unitIds: string[]
  objectiveIds: string[]
  conceptIds: string[]
  /** Sources that hold the concepts (a tree node id, or a saved source's id), best first. */
  sourceIds: string[]
}

const NONE: Coverage = { how: 'none', unitIds: [], objectiveIds: [], conceptIds: [], sourceIds: [] }
const MAX_CONCEPTS_COVERED = 60
const MAX_QUERY_CHARS = 4_000

function unitsNamedBy(text: string, units: readonly CourseUnit[], tree: CourseTree | null): string[] {
  const refs = namedUnitsIn(text)
  const ids = new Set<string>()
  if (refs.length > 0) {
    const sameCounting = (a: string, b: string): boolean => a === b || (['module', 'unit', 'lesson', 'session', 'topic'].includes(a) && ['module', 'unit', 'lesson', 'session', 'topic'].includes(b))
    for (const u of units) {
      const own = unitRefsIn(u.title)
      const lead = /^\s*0*(\d{1,3})(?:\b|[.:)\-–—])/.exec(u.title)
      for (const r of refs) {
        if (own.some((o) => o.n === r.n && sameCounting(o.label, r.label)) || (own.length === 0 && lead && Number(lead[1]) === r.n)) ids.add(u.id)
      }
    }
  }
  // A unit named by its own title ("Supply and Demand") is named as well
  const lower = text.toLowerCase()
  for (const u of units) {
    const t = u.title.toLowerCase().replace(/^\s*(?:week|module|unit|chapter|lesson)\s*\d+\s*[:.\-–—]?\s*/, '').trim()
    if (t.length >= 8 && lower.includes(t)) ids.add(u.id)
  }
  void tree
  return [...ids]
}

/**
 * What a task covers: the units it names (a quiz on "Modules 2–4"), then the concepts whose words it
 * shares, each with the sources that hold it. A task that names no unit and shares no concept covers
 * nothing: the answer is `how: 'none'`, never a guess.
 */
export function coverageOf(index: CourseKnowledgeIndex | null, tree: CourseTree | null, task: TaskAbout): Coverage {
  if (!index || index.entries.length === 0) return NONE
  const text = `${task.title}\n${task.instructions || ''}`.slice(0, MAX_QUERY_CHARS)
  const units = index.units?.length ? index.units : unitsFromTree(tree)
  const unitIds = unitsNamedBy(text, units, tree)

  const hits = queryCourseKnowledge(index, { query: text, limit: 16 }).hits
  const byId = new Map<string, KnowledgeEntry>(index.entries.map((e) => [e.id, e]))
  const concepts: string[] = []
  const add = (id: string): void => {
    if (!concepts.includes(id) && concepts.length < MAX_CONCEPTS_COVERED) concepts.push(id)
  }
  for (const h of hits) add(h.entry.id)
  if (unitIds.length > 0) {
    const inUnits = index.entries.filter((e) => e.unitId && unitIds.includes(e.unitId))
    for (const e of inUnits) add(e.id)
  }
  if (concepts.length === 0) return NONE

  const weight = new Map<string, number>()
  concepts.forEach((id, i) => {
    const e = byId.get(id)
    if (!e) return
    // Earlier (better matched) concepts count more; every citation of a concept supports its source
    for (const c of e.citations) weight.set(c.sourceId, (weight.get(c.sourceId) ?? 0) + 1 / (1 + i))
  })
  const sourceIds = [...weight.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id)

  const unitsOfConcepts = new Set<string>(unitIds)
  for (const id of concepts.slice(0, 8)) {
    const u = byId.get(id)?.unitId
    if (u) unitsOfConcepts.add(u)
  }
  const objectiveIds = (index.objectives ?? [])
    .filter((o) => (o.unitId && unitsOfConcepts.has(o.unitId)) || shares(o.text, text))
    .map((o) => o.id)
  return { how: unitIds.length > 0 ? 'named-units' : 'concepts', unitIds: [...unitsOfConcepts], objectiveIds, conceptIds: concepts, sourceIds }
}

function shares(objective: string, text: string): boolean {
  const words = new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 5))
  let n = 0
  for (const w of objective.toLowerCase().split(/[^a-z0-9]+/)) if (w.length > 5 && words.has(w)) n++
  return n >= 2
}

/** The tree nodes a coverage's sources are, in the order the coverage ranks them (a saved source that is not a tree node is skipped). */
export function coveredNodeIds(cov: Coverage, nodes: readonly CourseNode[]): string[] {
  const ids = new Set(nodes.map((n) => n.id))
  return cov.sourceIds.filter((id) => ids.has(id))
}
