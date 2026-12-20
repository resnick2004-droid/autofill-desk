/**
 * What the Course Model knows about a course's teaching material: concepts (typed, source-cited
 * entries), the student's own notes, and the record of each source that was distilled.
 */

/** How much of a source the model is shown; the rules read what is past it. */
export const MODEL_READ_CHARS = 40_000

/**
 * Part of every source's hash, so a source distilled by an older distiller is distilled again.
 * 2: link lines are not knowledge; only teaching documents are read (2026-12-17).
 * 3: a model may write the entries; each is kept only where its anchor is found in the source.
 * 4: a definition names a term, not a sentence's first words or a scrap; a heading is not a page number, a running header or a misread word (2026-12-20).
 * 5: a reading's claim is listed by its own first words, not its reading's name and a cut sentence; a heading, a reference or a cut-off line is not a claim (2026-12-20).
 * 6: a source with nothing else found says its first statement that reads as one, not its first characters; a source with none gives nothing (2026-12-20).
 */
export const DISTILLER_VERSION = 6

export type KnowledgeItemKind =
  | 'concept'
  | 'formula'
  | 'definition'
  | 'argument'
  | 'exam-topic'
  | 'worked-example'

export interface KnowledgeCitation {
  sourceId: string
  sourceTitle: string
  page?: number
  unitId?: string
  unitTitle?: string
  /** Short verbatim anchor (<= 140 chars) from the source text for verification. */
  anchor?: string
}

export interface KnowledgeEntry {
  id: string
  kind: KnowledgeItemKind
  title: string
  summary: string
  detail?: string
  unitId?: string
  unitTitle?: string
  keywords: string[]
  citations: KnowledgeCitation[]
  starred?: boolean
  updatedAt: number
}

export interface StudentKnowledgeNote {
  id: string
  title: string
  body: string
  unitId?: string
  unitTitle?: string
  /** When true (default), included in Automate grounding alongside course sources. */
  pinnedToAutomation: boolean
  updatedAt: number
}

export interface KnowledgeSourceRecord {
  sourceId: string
  title: string
  unitId?: string
  unitTitle?: string
  contentHash: string
  charCount: number
  pageCount?: number
  indexedAt: number
  /** Who wrote the entries: a model whose every entry was checked against the source, or the rules. */
  distilledBy?: 'model' | 'rules'
  /** A model was asked for this source (at this hash) and its answer is kept: it is never asked twice. */
  modelAsked?: boolean
}

/** A unit of the course: a week, module or chapter, in the order the course lists them. */
export interface CourseUnit {
  id: string
  title: string
  order: number
  /** The saved tree's module this is, when the unit came from the tree. */
  nodeId?: string
}

/** What the course says a student will be able to do, from the syllabus or a unit's own page. */
export interface LearningObjective {
  id: string
  text: string
  unitId?: string
  sourceId: string
  page?: number
}

/** A dated item the school's calendar feed lists (iCal): due dates and exam days. */
export interface CourseEvent {
  id: string
  title: string
  /** ISO 8601, date or date and time. */
  startsAt: string
  description?: string
  feedId: string
}

export type AssignmentLinkKind = 'assignment' | 'quiz' | 'exam' | 'discussion' | 'other'

/** What one assignment or exam covers: its concepts, their units and the sources that hold them. */
export interface AssignmentLink {
  key: string
  title: string
  kind: AssignmentLinkKind
  nodeId?: string
  dueAt?: string
  unitIds: string[]
  objectiveIds: string[]
  conceptIds: string[]
  sourceIds: string[]
  /** What the task said, kept so the link can be made again when the course changes. */
  about?: string
  linkedAt: number
}

/** A grade the portal gave for one assignment, quiz or exam; `key` is its link's key. */
export interface GradedResult {
  key: string
  title: string
  earned: number
  possible: number
  /** ISO 8601; the portal's grading time, else when the app first read the grade. */
  gradedAt: string
  /** The instructor's comment on it, as the portal gave it (read only). */
  feedback?: string
}

export interface CourseKnowledgeIndex {
  version: 1 | 2
  courseKey: string
  courseName: string
  /** Lightweight subject-character signals (e.g. 'quantitative', 'reading-heavy', 'memorization'). */
  subjectSignals: string[]
  sources: Record<string, KnowledgeSourceRecord>
  entries: KnowledgeEntry[]
  studentNotes: StudentKnowledgeNote[]
  /** Version 2: absent on a record written before the Course Model. */
  units?: CourseUnit[]
  objectives?: LearningObjective[]
  links?: AssignmentLink[]
  events?: CourseEvent[]
  results?: GradedResult[]
  updatedAt: number
}

export interface KnowledgeSourceInput {
  sourceId: string
  title: string
  text: string
  unitId?: string
  unitTitle?: string
  /** The text of each link in the document: a line that only points at one teaches nothing. */
  linkTexts?: string[]
}

export interface KnowledgeQueryOptions {
  query: string
  unitId?: string
  unitTitle?: string
  kinds?: KnowledgeItemKind[]
  limit?: number
  minScore?: number
  includeStudentNotes?: boolean
}

export interface KnowledgeHit {
  entry: KnowledgeEntry
  score: number
  matchedTerms: string[]
}

export interface KnowledgeQueryResult {
  hits: KnowledgeHit[]
  studentNotes: StudentKnowledgeNote[]
}

export interface DistilledDraftEntry {
  kind: KnowledgeItemKind
  title: string
  summary: string
  detail?: string
  page?: number
  anchor?: string
  keywords?: string[]
}

/** Optional model-backed distiller injected by callers; must return null/[] on failure. */
export type ModelDistillerFn = (
  source: KnowledgeSourceInput
) => Promise<DistilledDraftEntry[] | null>
