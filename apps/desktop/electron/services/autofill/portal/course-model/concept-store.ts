/**
 * The Course Model's concepts (formerly the Course Brain, PLAN.md S1): structured, source-cited local
 * knowledge per course, kept in `<courseKey>/model.json` with the course's units, learning objectives,
 * the links from each assignment and exam to the concepts it covers, the calendar's dated items, and
 * the student's own notes.
 *
 * Serves BOTH halves of AutoFill Desk:
 *  - Study side: powers adaptive study timelines, active-recall drills, and weak-spot cheat sheets.
 *  - Automate side: says which of the course's sources an assignment is about (course-model.ts
 *    `coverageOf`). Distilled text is never sent beside the sources it came from (docs/decisions.md S4).
 *
 * No `electron` import: the caller passes the model's files, so unit tests and offline evals run standalone.
 */
import type { CourseFiles } from './course-files'
import { courseKeyOf, type TreeStore } from './tree-store'
import { activityHandoutOf, RUBRIC_TITLE_RE, SYLLABUS_TITLE_RE } from '../course/course-select'
import type { CourseNode } from '../course/course-source'
import { cleanText, distillSourceDeterministic, entryIdFor, inferSubjectSignals, sha1, uniqueKeywords, verifyDistilledDrafts } from './concept-distill'
import { queryCourseKnowledge } from './concept-query'
import {
  MODEL_READ_CHARS,
  DISTILLER_VERSION,
  type CourseKnowledgeIndex,
  type DistilledDraftEntry,
  type KnowledgeCitation,
  type KnowledgeEntry,
  type KnowledgeQueryOptions,
  type KnowledgeQueryResult,
  type KnowledgeSourceInput,
  type ModelDistillerFn,
  type StudentKnowledgeNote
} from './concept-types'
import { splitIntoPages } from './concept-distill'

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function validIndex(v: unknown): v is CourseKnowledgeIndex {
  return (
    isObject(v) &&
    (v.version === 1 || v.version === 2) &&
    typeof v.courseKey === 'string' &&
    typeof v.courseName === 'string' &&
    isObject(v.sources) &&
    Array.isArray(v.entries) &&
    Array.isArray(v.studentNotes)
  )
}

/** Node kinds that carry the course's own text to learn from: its documents and outside readings. */
const DOCUMENT_KINDS: ReadonlySet<string> = new Set(['file', 'link', 'other'])

/**
 * Whether a node of the course is something to study from: a document of the course (not a unit,
 * not an activity) that is not the syllabus, a rubric, or the handout of one of the course's
 * activities (portal/course/course-select.ts `activityHandoutOf`: "Final Project Instructions" is
 * the Final Project's, instructions for work, not teaching). The same lines Automate draws.
 */
export function isTeachingDocument(node: CourseNode, nodes: readonly CourseNode[]): boolean {
  if (node.hidden || !DOCUMENT_KINDS.has(node.kind)) return false
  const names = [node.title, node.fileName || ''].filter(Boolean)
  if (names.some((n) => SYLLABUS_TITLE_RE.test(n) || RUBRIC_TITLE_RE.test(n))) return false
  return !names.some((n) => activityHandoutOf(n, nodes))
}

export class ConceptStore {
  constructor(
    private readonly files: CourseFiles,
    private readonly tree: TreeStore
  ) {}

  private fileOf(courseName: string): string {
    return `${courseKeyOf(courseName)}/model.json`
  }

  load(courseName: string): CourseKnowledgeIndex | null {
    const parsed = this.files.read(this.fileOf(courseName))
    return validIndex(parsed) ? parsed : null
  }

  loadOrCreate(courseName: string): CourseKnowledgeIndex {
    const existing = this.load(courseName)
    if (existing) return existing
    return {
      version: 1,
      courseKey: courseKeyOf(courseName),
      courseName: courseName.trim() || 'Course',
      subjectSignals: [],
      sources: {},
      entries: [],
      studentNotes: [],
      updatedAt: Date.now()
    }
  }

  save(index: CourseKnowledgeIndex): boolean {
    index.version = 2
    index.subjectSignals = inferSubjectSignals(index.entries)
    index.updatedAt = Date.now()
    return this.files.write(this.fileOf(index.courseName), index, { pretty: true })
  }

  /** Every course that has a record: name and folder key. */
  listCourses(): Array<{ courseName: string; courseKey: string }> {
    return this.files
      .list('')
      .map((key) => this.files.read(`${key}/model.json`))
      .filter(validIndex)
      .map((i) => ({ courseName: i.courseName, courseKey: i.courseKey }))
  }

  /** Forgets everything learned about every course (the eval starts each case from none). */
  clearAll(): void {
    for (const key of this.files.list('')) this.files.remove(`${key}/model.json`)
  }

  /**
   * Distills and indexes one source into the course's Knowledge Index.
   * Skips re-work when `contentHash` matches the already-indexed version (unless `force` is true).
   * The model is waited on with nothing held: the index is read again just before it is changed and
   * saved, so a note, star or link the student saved meanwhile is never written over.
   */
  async indexSource(
    courseName: string,
    source: KnowledgeSourceInput,
    opts?: { modelDistiller?: ModelDistillerFn; force?: boolean }
  ): Promise<{ indexed: boolean; addedEntries: number; index: CourseKnowledgeIndex; modelFailed?: boolean }> {
    const before = this.loadOrCreate(courseName)
    const normalizedText = (source.text || '').trim()
    if (normalizedText.length < 40) {
      return { indexed: false, addedEntries: 0, index: before }
    }

    const contentHash = sha1(`${DISTILLER_VERSION}|${(source.linkTexts || []).join('\n')}|${normalizedText}`)
    const prev = before.sources[source.sourceId]
    // A source is distilled once per version of its text. A model that answered is not asked again; a
    // source distilled by rules while no model was available (or while it failed) is distilled again once one is
    const settled = prev && prev.contentHash === contentHash && (!opts?.modelDistiller || prev.modelAsked || prev.distilledBy === 'model')
    if (!opts?.force && settled) {
      return { indexed: false, addedEntries: 0, index: before }
    }

    let drafts: DistilledDraftEntry[] = []
    let distilledBy: 'model' | 'rules' = 'rules'
    let modelAnswered = false
    let modelFailed = false
    if (opts?.modelDistiller) {
      try {
        const modelDrafts = await opts.modelDistiller(source)
        modelAnswered = Array.isArray(modelDrafts)
        if (Array.isArray(modelDrafts) && modelDrafts.length > 0) {
          drafts = verifyDistilledDrafts(source, modelDrafts, { requireAnchor: true })
          if (drafts.length > 0) distilledBy = 'model'
        }
      } catch {
        // Stopped (the app closed), rate-limited or offline: not an answer, so the source is asked again later
        modelFailed = true
      }
    }
    if (drafts.length === 0) {
      drafts = distillSourceDeterministic(source)
    } else if (normalizedText.length > MODEL_READ_CHARS) {
      // The model read only the start of a long document: the rules read the rest
      drafts = [...drafts, ...distillSourceDeterministic({ ...source, text: normalizedText.slice(MODEL_READ_CHARS) })]
    }

    const index = this.loadOrCreate(courseName)
    if (opts?.modelDistiller) {
      // A pass without the model runs at the same time as this one: when it saved another text of this
      // source meanwhile (neither the one this pass read nor the one it was asked about), this answer is
      // about older text and is left out; the next pass asks again
      const saved = index.sources[source.sourceId]
      if (saved && saved.contentHash !== prev?.contentHash && saved.contentHash !== contentHash) {
        return { indexed: false, addedEntries: 0, index }
      }
    }
    // Remove stale citations from an older version of this same sourceId
    this.removeSourceCitations(index, source.sourceId)
    const now = Date.now()
    let added = 0
    for (const d of drafts) {
      const id = entryIdFor(index.courseKey, d.kind, d.title)
      const citation: KnowledgeCitation = {
        sourceId: source.sourceId,
        sourceTitle: source.title,
        page: d.page,
        unitId: source.unitId,
        unitTitle: source.unitTitle,
        anchor: d.anchor
      }
      const existing = index.entries.find((e) => e.id === id)
      if (existing) {
        if (!existing.citations.some((c) => c.sourceId === citation.sourceId && c.page === citation.page)) {
          existing.citations.push(citation)
        }
        if (d.summary.length > existing.summary.length) existing.summary = d.summary
        if (d.detail && !existing.detail) existing.detail = d.detail
        existing.updatedAt = now
      } else {
        const kws =
          d.keywords && d.keywords.length > 0
            ? [...new Set(d.keywords.map((k) => k.toLowerCase().trim()).filter(Boolean))]
            : uniqueKeywords(`${d.title} ${d.summary} ${d.detail || ''}`)
        index.entries.push({
          id,
          kind: d.kind,
          title: d.title,
          summary: d.summary,
          detail: d.detail,
          unitId: source.unitId,
          unitTitle: source.unitTitle,
          keywords: kws,
          citations: [citation],
          updatedAt: now
        })
        added++
      }
    }

    const pages = splitIntoPages(normalizedText)
    index.sources[source.sourceId] = {
      sourceId: source.sourceId,
      title: source.title,
      unitId: source.unitId,
      unitTitle: source.unitTitle,
      contentHash,
      distilledBy,
      modelAsked: modelAnswered || undefined,
      charCount: normalizedText.length,
      pageCount: pages.length > 1 ? pages.length : undefined,
      indexedAt: now
    }

    this.save(index)
    return { indexed: true, addedEntries: added, index, modelFailed }
  }

  /**
   * The sources of a course's saved tree to learn from (zero network calls, zero extra scraping): its
   * teaching documents (`isTeachingDocument`), each placed in its unit. Descriptions are not: a unit's
   * description is its welcome and its instructions, an activity's is its prompt.
   */
  sourceInputsFromTree(courseName: string): KnowledgeSourceInput[] {
    const tree = this.tree.loadTree(courseName)
    if (!tree) return []

    const byId = new Map<string, CourseNode>(tree.nodes.map((n) => [n.id, n]))
    const parentModuleOf = (node: CourseNode): CourseNode | null => {
      let cur: CourseNode | undefined = node
      const guard = new Set<string>()
      while (cur && cur.parentId && !guard.has(cur.id)) {
        guard.add(cur.id)
        const parent = byId.get(cur.parentId)
        if (!parent) break
        if (parent.kind === 'module') return parent
        cur = parent
      }
      return null
    }

    const inputs: KnowledgeSourceInput[] = []
    for (const node of tree.nodes) {
      if (!isTeachingDocument(node, tree.nodes)) continue
      const saved = this.tree.loadItem(courseName, node.id)
      if (!saved || (saved.doc.quality !== 'text' && saved.doc.quality !== 'scanned') || saved.doc.text.trim().length < 40) continue
      const unit = parentModuleOf(node)
      inputs.push({
        sourceId: node.id,
        title: node.title,
        text: saved.doc.text.trim(),
        unitId: unit?.id,
        unitTitle: unit?.title,
        ...(saved.doc.links?.length ? { linkTexts: saved.doc.links.map((l) => l.text) } : {})
      })
    }
    return inputs
  }

  /**
   * The ids of the tree's teaching documents, saved or not: a document whose saved text was cleared by a
   * newer read of the course is still a source of the course and keeps its concepts.
   */
  teachingNodeIds(courseName: string): Set<string> {
    const tree = this.tree.loadTree(courseName)
    return new Set((tree?.nodes ?? []).filter((n) => isTeachingDocument(n, tree!.nodes)).map((n) => n.id))
  }

  /**
   * Distills each source (skipping what is already distilled at its hash), then drops from the index
   * the sources that are neither in the list nor in `keep`: what an older read counted as material (a
   * discussion's prompt, a unit's welcome), or what the course dropped. After the model fails once the
   * rest of the pass is read by rules, so one busy minute does not cost a call per source.
   */
  async ingestSources(
    courseName: string,
    inputs: KnowledgeSourceInput[],
    opts?: { modelDistiller?: ModelDistillerFn; force?: boolean; keep?: ReadonlySet<string> }
  ): Promise<{ sourcesIndexed: number; addedEntries: number; index: CourseKnowledgeIndex }> {
    let sourcesIndexed = 0
    let addedEntries = 0
    let modelDistiller = opts?.modelDistiller
    for (const input of inputs) {
      const res = await this.indexSource(courseName, input, { modelDistiller, force: opts?.force })
      if (res.modelFailed) modelDistiller = undefined
      if (res.indexed) {
        sourcesIndexed++
        addedEntries += res.addedEntries
      }
    }
    const keep = new Set([...inputs.map((i) => i.sourceId), ...(opts?.keep ?? [])])
    const latest = this.loadOrCreate(courseName)
    // Only a pass without the model forgets sources: the model's pass is long and may hold an input list
    // older than what a pass running beside it just added
    const stale = opts?.modelDistiller ? [] : Object.keys(latest.sources).filter((id) => !keep.has(id))
    if (stale.length > 0) {
      for (const id of stale) {
        this.removeSourceCitations(latest, id)
        delete latest.sources[id]
      }
      this.save(latest)
    }
    return { sourcesIndexed, addedEntries, index: latest }
  }

  /** Adds or updates a student-authored note (used by Study UI and fed back into Automate). */
  upsertStudentNote(
    courseName: string,
    note: { id?: string; title: string; body: string; unitId?: string; unitTitle?: string; pinnedToAutomation?: boolean }
  ): StudentKnowledgeNote {
    const index = this.loadOrCreate(courseName)
    const now = Date.now()
    const id = note.id || `note:${sha1(`${index.courseKey}|${note.title}|${now}`).slice(0, 12)}`
    const record: StudentKnowledgeNote = {
      id,
      title: cleanText(note.title || 'Study Note', 90),
      body: (note.body || '').trim().slice(0, 2000),
      unitId: note.unitId,
      unitTitle: note.unitTitle,
      pinnedToAutomation: note.pinnedToAutomation !== false,
      updatedAt: now
    }
    const existingIdx = index.studentNotes.findIndex((n) => n.id === id)
    if (existingIdx >= 0) index.studentNotes[existingIdx] = record
    else index.studentNotes.push(record)
    this.save(index)
    return record
  }

  deleteStudentNote(courseName: string, noteId: string): boolean {
    const index = this.load(courseName)
    if (!index) return false
    const before = index.studentNotes.length
    index.studentNotes = index.studentNotes.filter((n) => n.id !== noteId)
    if (index.studentNotes.length === before) return false
    this.save(index)
    return true
  }

  toggleStar(courseName: string, entryId: string, starred?: boolean): KnowledgeEntry | null {
    const index = this.load(courseName)
    if (!index) return null
    const entry = index.entries.find((e) => e.id === entryId)
    if (!entry) return null
    entry.starred = starred === undefined ? !entry.starred : starred
    entry.updatedAt = Date.now()
    this.save(index)
    return entry
  }

  query(courseName: string, options: KnowledgeQueryOptions): KnowledgeQueryResult {
    const index = this.load(courseName)
    if (!index) return { hits: [], studentNotes: [] }
    return queryCourseKnowledge(index, options)
  }

  /**
   * Takes a source's citations out, and the entries left with none. An entry the student starred is
   * the student's and stays as it is, citations and all: a source read again or dropped from the
   * index (a newer distiller, no longer a teaching document) never takes a star away. Read again, a
   * source's same entry is found by its id and the star stays on it.
   */
  private removeSourceCitations(index: CourseKnowledgeIndex, sourceId: string): void {
    const kept: KnowledgeEntry[] = []
    for (const e of index.entries) {
      if (e.starred) {
        kept.push(e)
        continue
      }
      e.citations = e.citations.filter((c) => c.sourceId !== sourceId)
      if (e.citations.length > 0) kept.push(e)
    }
    index.entries = kept
  }
}

