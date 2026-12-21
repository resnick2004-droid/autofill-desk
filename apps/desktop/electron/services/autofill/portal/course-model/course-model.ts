/**
 * The Course Model: the one store of what the app knows about a student's courses, read by Automate
 * (which sources does this task need?) and by Study (what is on the test?) alike.
 *
 * It replaces four stores that each knew part of a course and none of them the same course: the saved
 * tree and its items, the 25-source word-matched context file, the Course Brain, and the course map
 * with campus memory. What it holds per course:
 *
 *   units          the course's weeks or modules, in order (from the tree)
 *   objectives     what the syllabus and unit pages say a student will be able to do
 *   concepts       typed, source-cited entries (what Study teaches and Automate reads coverage from)
 *   sources        the tree's documents and the pages, emails, calendar feeds and student files
 *                  read outside it, each with its origin, so a change of stance on one origin of
 *                  access needs no rebuild; page anchors are on every concept's citation
 *   links          for each assignment, quiz and exam: the units, objectives, concepts and sources it covers
 *
 * Reactive: a course is read when it is worked on and saved here; nothing crawls ahead. All parts share
 * one folder (`course-files.ts`), one course key and one atomic write. No `electron` import.
 */
import { createHash } from 'crypto'
import { RUBRIC_TITLE_RE, SYLLABUS_TITLE_RE } from '../course/course-select'
import type { CourseNode, CourseTree } from '../course/course-source'
import { ConceptStore } from './concept-store'
import type {
  AssignmentLink,
  AssignmentLinkKind,
  CourseEvent,
  GradedResult,
  CourseKnowledgeIndex,
  KnowledgeSourceInput,
  LearningObjective,
  ModelDistillerFn
} from './concept-types'
import { createCourseFiles, type CourseFiles } from './course-files'
import { parseIcal } from './ical'
import { migrateLegacyCourseFiles, type LegacyMigrationReport } from './migrate-legacy'
import { PortalMemory } from './portal-memory'
import { RouteStore } from './route-store'
import { SourceStore, type CourseContextSnippet, type CourseSourceOrigin } from './source-store'
import { coverageOf, coveredNodeIds, objectivesIn, unitsFromTree, type Coverage, type TaskAbout } from './structure'
import { courseKeyOf, TreeStore } from './tree-store'

export type CourseModelSourceOrigin = CourseSourceOrigin | 'calendar'

/** One source of a course, wherever it is kept. */
export interface CourseSourceInfo {
  id: string
  title: string
  origin: CourseModelSourceOrigin
  /** Where the student would open it, when there is an address. */
  url?: string
  unitId?: string
  /** Pages (or slides) the text is split into, when it has more than one. */
  pageCount?: number
  /** Concepts that cite it. */
  concepts: number
}

export interface RefreshResult {
  sourcesIndexed: number
  addedConcepts: number
  units: number
  objectives: number
  links: number
}

export interface TaskToLink extends TaskAbout {
  /** A key that stays the same for the task: the tree node, or the checklist item. */
  key: string
  kind: AssignmentLinkKind
  nodeId?: string
  dueAt?: string
}

const SOURCE_KINDS_TO_LEARN_FROM: ReadonlySet<string> = new Set(['local-file', 'reading', 'slides', 'transcript'])
const sha = (s: string): string => createHash('sha1').update(s, 'utf8').digest('hex')
const titleKey = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export class CourseModel {
  readonly files: CourseFiles
  readonly tree: TreeStore
  readonly sources: SourceStore
  readonly concepts: ConceptStore
  /** Where each class's work lives (the course map). */
  readonly routes: RouteStore
  /** What is learned per school site (campus memory). */
  readonly portals: PortalMemory
  /** What opening the model found and brought over from the four older stores, when it did. */
  readonly migration: LegacyMigrationReport | null
  /** The pass of each course that is being made now. */
  private readonly flights = new Map<string, { running: Promise<RefreshResult>; queued?: Promise<RefreshResult> }>()

  /** `null` keeps everything in memory (benchmark replays never touch the student's saved material). */
  constructor(baseDir: string | null) {
    this.migration = baseDir === null ? null : migrateLegacyCourseFiles(baseDir)
    this.files = createCourseFiles(baseDir)
    this.tree = new TreeStore(this.files)
    this.sources = new SourceStore(this.files)
    this.concepts = new ConceptStore(this.files, this.tree)
    this.routes = new RouteStore(this.files)
    this.portals = new PortalMemory(this.files)
  }

  /**
   * Keeps the grades the portal's course data gave (`CourseDueItem.result`), by the key of the task's link.
   * Returns the ones not seen before: those are what Study moves mastery with, once each.
   */
  recordResults(courseName: string, items: ReadonlyArray<{ id: string; title: string; result?: { earned: number; possible: number; gradedAt?: string; feedback?: string } }>): GradedResult[] {
    const graded = items.filter((i) => i.result && i.result.possible > 0)
    if (graded.length === 0) return []
    const index = this.concepts.loadOrCreate(courseName)
    const have = new Map((index.results ?? []).map((r) => [r.key, r]))
    const fresh: GradedResult[] = []
    let commented = false
    for (const i of graded) {
      const r = i.result!
      const key = `node:${i.id}`
      const prior = have.get(key)
      // The same grade read again is not news; a changed one (a regrade) is
      if (prior && prior.earned === r.earned && prior.possible === r.possible) {
        // A comment that came later belongs on the grade already kept; the grade itself is not news
        if (r.feedback && r.feedback !== prior.feedback) {
          have.set(key, { ...prior, feedback: r.feedback })
          commented = true
        }
        continue
      }
      const next: GradedResult = { key, title: i.title, earned: r.earned, possible: r.possible, gradedAt: r.gradedAt ?? new Date().toISOString(), ...(r.feedback ? { feedback: r.feedback } : {}) }
      have.set(key, next)
      fresh.push(next)
    }
    if (fresh.length > 0 || commented) {
      index.results = [...have.values()]
      this.concepts.save(index)
    }
    return fresh
  }

  /** Whether the model has anything to say about the course. */
  knows(courseName: string): boolean {
    return Boolean(this.concepts.load(courseName)?.entries.length)
  }

  /** What a task covers, by the course's concepts and the units it names. `how: 'none'` when the model has nothing on it. */
  coverageOf(courseName: string, task: TaskAbout): Coverage {
    return coverageOf(this.concepts.load(courseName), this.tree.loadTree(courseName), task)
  }

  /**
   * The documents of the saved tree that hold the concepts a task covers, best first: the hint
   * Automate's selection takes (`AssignmentRef.coveredNodeIds`). Empty when the model knows nothing of
   * the task, so selection is then as it was.
   */
  coveredNodeIds(courseName: string, task: TaskAbout): string[] {
    const tree = this.tree.loadTree(courseName)
    if (!tree) return []
    return coveredNodeIds(this.coverageOf(courseName, task), tree.nodes)
  }

  /**
   * Reads what is saved of the course into its units, objectives, concepts and links. Local only: no
   * portal, no network; the model is asked (once per source, `modelDistiller`) only when the caller has
   * one. Called after a course was read for work, and when Study opens it.
   */
  async refresh(courseName: string, opts: { modelDistiller?: ModelDistillerFn; force?: boolean } = {}): Promise<RefreshResult> {
    const name = this.tree.loadTree(courseName)?.courseName || courseName
    // A pass with the model and a pass without it never wait for each other: the rules-only pass is what
    // Study and Automate wait on, and the model's pass can wait on the network. Both save only after a fresh read
    const lane = `${courseKeyOf(name)}|${opts.modelDistiller ? 'model' : 'rules'}`
    const flight = this.flights.get(lane)
    if (!flight) return this.fly(lane, this.refreshNow(name, opts)).running
    // One pass at a time per lane, and one more queued behind it: what an asker saved before asking may have
    // come after the running pass looked, so the asker takes the next pass, not the running one
    flight.queued ??= flight.running.catch(() => undefined).then(() => this.refreshNow(name, opts))
    return flight.queued
  }

  private fly(lane: string, running: Promise<RefreshResult>): { running: Promise<RefreshResult>; queued?: Promise<RefreshResult> } {
    const flight: { running: Promise<RefreshResult>; queued?: Promise<RefreshResult> } = { running }
    this.flights.set(lane, flight)
    const landed = (): void => {
      if (this.flights.get(lane) !== flight) return
      if (flight.queued) this.fly(lane, flight.queued)
      else this.flights.delete(lane)
    }
    running.then(landed, landed)
    return flight
  }

  private async refreshNow(name: string, opts: { modelDistiller?: ModelDistillerFn; force?: boolean }): Promise<RefreshResult> {
    const tree = this.tree.loadTree(name)
    const inputs = this.learnableSources(name)
    const ingested = await this.concepts.ingestSources(name, inputs, { ...opts, keep: this.concepts.teachingNodeIds(name) })
    // The model was waited on: what the student saved meanwhile (a note, a star, a link) is read again here
    const index = this.concepts.loadOrCreate(name)
    index.units = unitsFromTree(tree)
    index.objectives = this.objectivesOf(name, tree, inputs)
    index.links = this.relink(index, tree)
    this.concepts.save(index)
    return {
      sourcesIndexed: ingested.sourcesIndexed,
      addedConcepts: ingested.addedEntries,
      units: index.units.length,
      objectives: index.objectives.length,
      links: index.links.length
    }
  }

  /** The text of every source Study and the distiller learn from: the tree's teaching documents and the outside readings. */
  learnableSources(courseName: string): KnowledgeSourceInput[] {
    const snippets = this.sources.listForCourse(courseName).filter((s) => SOURCE_KINDS_TO_LEARN_FROM.has(s.sourceKind) && s.excerpt.trim().length >= 40)
    return [...this.concepts.sourceInputsFromTree(courseName), ...snippets.map((s) => ({ sourceId: s.id, title: s.title, text: s.excerpt.trim() }))]
  }

  private objectivesOf(courseName: string, tree: CourseTree | null, inputs: readonly KnowledgeSourceInput[]): LearningObjective[] {
    const out: LearningObjective[] = []
    const seen = new Set<string>()
    const take = (list: LearningObjective[]): void => {
      for (const o of list) if (!seen.has(o.id)) (seen.add(o.id), out.push(o))
    }
    for (const i of inputs) take(objectivesIn(i.text, { sourceId: i.sourceId, unitId: i.unitId }))
    for (const n of tree?.nodes ?? []) {
      if (n.hidden) continue
      if (n.kind === 'module' && n.description) take(objectivesIn(n.description, { sourceId: n.id, unitId: n.id }))
      const isSyllabus = [n.title, n.fileName || ''].some((t) => SYLLABUS_TITLE_RE.test(t))
      if (isSyllabus && n.readable && !RUBRIC_TITLE_RE.test(n.title)) {
        const item = this.tree.loadItem(courseName, n.id)
        if (item?.doc.text) take(objectivesIn(item.doc.text, { sourceId: n.id }))
      }
    }
    for (const s of this.sources.listForCourse(courseName)) if (s.sourceKind === 'syllabus') take(objectivesIn(s.excerpt, { sourceId: s.id }))
    return out
  }

  /** Links for every activity of the tree, and the ones made for tasks the tree does not list. */
  private relink(index: CourseKnowledgeIndex, tree: CourseTree | null): AssignmentLink[] {
    const now = Date.now()
    const kept = (index.links ?? []).filter((l) => !l.key.startsWith('node:'))
    const links: AssignmentLink[] = []
    const kinds: Record<string, AssignmentLinkKind | undefined> = { assignment: 'assignment', quiz: 'quiz', discussion: 'discussion' }
    for (const n of tree?.nodes ?? []) {
      const kind = kinds[n.kind]
      if (!kind || n.hidden) continue
      links.push(this.linkOf(index, tree, { key: `node:${n.id}`, title: n.title, instructions: n.description, kind, nodeId: n.id, dueAt: n.dueAt }, now))
    }
    return [...links, ...kept.map((l) => this.refreshLink(index, tree, l, now))]
  }

  private refreshLink(index: CourseKnowledgeIndex, tree: CourseTree | null, l: AssignmentLink, now: number): AssignmentLink {
    return this.linkOf(index, tree, { key: l.key, title: l.title, instructions: l.about, kind: l.kind, nodeId: l.nodeId, dueAt: l.dueAt }, now)
  }

  private linkOf(index: CourseKnowledgeIndex, tree: CourseTree | null, t: TaskToLink, now: number): AssignmentLink {
    // A test the timeline found carries only its title; the portal's own words about it (its length, format, scope)
    // are on the quiz page of the same name, and are what the practice writer is told the test is like
    if (t.kind === 'exam' && !t.instructions) {
      const want = titleKey(t.title)
      const page = (tree?.nodes ?? []).find((n) => n.kind === 'quiz' && !n.hidden && n.description && titleKey(n.title) === want)
      if (page) t = { ...t, instructions: page.description }
    }
    const cov = coverageOf(index, tree, t)
    return {
      key: t.key,
      title: t.title,
      kind: t.kind,
      nodeId: t.nodeId,
      dueAt: t.dueAt ?? this.dueFromCalendar(index.events ?? [], t.title),
      unitIds: cov.unitIds,
      objectiveIds: cov.objectiveIds,
      conceptIds: cov.conceptIds,
      sourceIds: cov.sourceIds,
      about: t.instructions?.slice(0, 600) || undefined,
      linkedAt: now
    }
  }

  /** The calendar's date for a task of the same title (the feed names the same work the portal does). */
  private dueFromCalendar(events: readonly CourseEvent[], title: string): string | undefined {
    const want = titleKey(title)
    if (!want) return undefined
    return events.find((e) => titleKey(e.title) === want)?.startsAt
  }

  /**
   * Links a task the saved tree does not list (an item of the checklist, an exam from the syllabus) to
   * the concepts it covers, and keeps the link. Study's exams use this.
   */
  linkTask(courseName: string, task: Omit<TaskToLink, 'key'> & { key?: string }): AssignmentLink {
    const index = this.concepts.loadOrCreate(courseName)
    const key = task.key ?? `task:${sha(`${courseKeyOf(courseName)}|${titleKey(task.title)}`).slice(0, 12)}`
    const link = this.linkOf(index, this.tree.loadTree(courseName), { ...task, key }, Date.now())
    index.links = [...(index.links ?? []).filter((l) => l.key !== key), link]
    this.concepts.save(index)
    return link
  }

  linkFor(courseName: string, key: string): AssignmentLink | null {
    return this.concepts.load(courseName)?.links?.find((l) => l.key === key) ?? null
  }

  /**
   * Adds a school calendar feed (iCal text the student saved or pasted) to the course: dated items,
   * matched to tasks of the same title. Returns null, changing nothing, when the text is not a calendar.
   */
  addCalendarFeed(courseName: string, feedId: string, icsText: string): { events: number; skipped: number } | null {
    const parsed = parseIcal(icsText, feedId)
    if (!parsed) return null
    const index = this.concepts.loadOrCreate(courseName)
    index.events = [...(index.events ?? []).filter((e) => e.feedId !== feedId), ...parsed.events]
    index.links = (index.links ?? []).map((l) => (l.dueAt ? l : { ...l, dueAt: this.dueFromCalendar(index.events ?? [], l.title) }))
    this.concepts.save(index)
    return { events: parsed.events.length, skipped: parsed.skipped }
  }

  /** Adds a file the student chose to the course; it is a source of its own origin and learned from at the next refresh. */
  addStudentFile(courseName: string, filePath: string, title?: string): CourseContextSnippet | null {
    return this.sources.ingestLocalFile(courseName, filePath, title)
  }

  /** Every source of a course, whatever kept it, with the concepts that cite it. */
  sourcesOf(courseName: string): CourseSourceInfo[] {
    const index = this.concepts.load(courseName)
    const cited = new Map<string, number>()
    for (const e of index?.entries ?? []) for (const c of e.citations) cited.set(c.sourceId, (cited.get(c.sourceId) ?? 0) + 1)
    const out: CourseSourceInfo[] = []
    const tree = this.tree.loadTree(courseName)
    for (const n of tree?.nodes ?? []) {
      if (!n.readable || n.hidden || n.kind === 'module') continue
      out.push(this.infoOfNode(n, index, cited))
    }
    for (const s of this.sources.listForCourse(courseName)) {
      out.push({
        id: s.id,
        title: s.title,
        origin: s.origin ?? (s.sourceKind === 'local-file' ? 'student-file' : 'session'),
        url: s.sourceUrl,
        pageCount: index?.sources[s.id]?.pageCount,
        concepts: cited.get(s.id) ?? 0
      })
    }
    for (const feed of new Set((index?.events ?? []).map((e) => e.feedId))) {
      out.push({ id: `feed:${feed}`, title: `Calendar feed ${feed}`, origin: 'calendar', concepts: 0 })
    }
    return out
  }

  private infoOfNode(n: CourseNode, index: CourseKnowledgeIndex | null, cited: Map<string, number>): CourseSourceInfo {
    return {
      id: n.id,
      title: n.title,
      origin: 'session',
      url: n.url,
      unitId: index?.sources[n.id]?.unitId,
      pageCount: index?.sources[n.id]?.pageCount,
      concepts: cited.get(n.id) ?? 0
    }
  }
}
