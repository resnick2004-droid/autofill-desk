/**
 * One unit's practice: ask the model once for questions, check each (`question-check.ts`), count what was
 * dropped for a missing anchor, and when too few survive fill in with cards the rules make from the unit's
 * own concepts, saying so in a short note. The quote rule is never loosened to keep a question: a
 * question without a real anchor is gone, and the rule-made cards quote the course as the concepts do.
 * No `electron` import.
 */
import { sha1 } from '../../course-model/concept-distill'
import type { CourseKnowledgeIndex, KnowledgeEntry, KnowledgeSourceInput } from '../../course-model/concept-types'
import { entriesOfTopic, gapOf, namedByOwnWords } from '../study-engine'
import { checkDrafts } from './question-check'
import { QUESTIONS_PER_UNIT, WRITER_VERSION, type PracticeWriterFn } from './question-writer'
import type { PracticeItem, UnitPractice } from './practice-types'

/** Fewer checked questions than this in a unit and rule-made cards fill in. */
export const MIN_CHECKED_QUESTIONS = 4
/** Rule-made cards never take a unit past this many items. */
export const FILL_TO = 8
/** At most this many sources are shown to the model for one unit. */
export const MAX_SOURCES_PER_UNIT = 6

export interface UnitInput {
  index: CourseKnowledgeIndex
  unitKey: string
  unitTitle: string
  /** The text of every source the course has, by source id. */
  sourceTexts: ReadonlyMap<string, KnowledgeSourceInput>
  /** The portal's own words about the test this practice is for; empty for a unit studied on its own. */
  testAbout: string
}

export const NOTE_FEW_CHECKED = 'Only a few questions could be tied to a quote from your course pages, so quick cards made straight from the pages fill in.'
export const NOTE_NO_MODEL = 'Questions written for the test are not available yet, so these quick cards are made straight from your course pages.'

/** A run of one mark ("????") or of one letter ("xxxx") is a scan's stand-in for words it could not read. */
const UNREAD_RUN_RE = /([?!#*~^<>|])\1+|(\p{L})\2{3,}/u
export const hasUnreadRun = (text: string): boolean => UNREAD_RUN_RE.test(text)

/** The entries of a unit that can ground a question: they say something, and cite a source we hold. */
function groundedEntries(u: UnitInput): KnowledgeEntry[] {
  return entriesOfTopic(u.index, u.unitKey).filter((e) => e.citations.some((c) => u.sourceTexts.has(c.sourceId)))
}

/** The unit's sources: those its concepts cite, most cited first. */
function sourcesOf(u: UnitInput, entries: readonly KnowledgeEntry[]): KnowledgeSourceInput[] {
  const count = new Map<string, number>()
  for (const e of entries) for (const c of e.citations) if (u.sourceTexts.has(c.sourceId)) count.set(c.sourceId, (count.get(c.sourceId) ?? 0) + 1)
  return [...count.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_SOURCES_PER_UNIT)
    .map(([id]) => u.sourceTexts.get(id)!)
}

export function unitHash(u: UnitInput): string {
  const entries = groundedEntries(u)
  const sources = sourcesOf(u, entries)
  return sha1([WRITER_VERSION, u.testAbout.trim(), ...entries.map((e) => e.id).sort(), ...sources.map((s) => `${s.sourceId}:${sha1(s.text)}`)].join('|'))
}

/**
 * Cards made by the rules from a unit's concepts: a gap in the concept's own words, or its title for a prompt. A
 * practice card shows the concept's title above the question (StudyPractice.tsx), so the word hidden is never one
 * the title shows, and a concept named by its own first words with no other word to hide gets no card: its
 * question would only say again the title above it.
 */
export function ruleItems(u: UnitInput, skip: ReadonlySet<string>, limit: number): PracticeItem[] {
  const out: PracticeItem[] = []
  for (const e of groundedEntries(u)) {
    if (out.length >= limit) break
    if (skip.has(e.id) || hasUnreadRun(e.summary)) continue
    const cite = e.citations.find((c) => c.anchor && u.sourceTexts.has(c.sourceId))
    if (!cite?.anchor) continue
    const card = gapOf(e, e.title) ?? (namedByOwnWords(e.title, e.summary) ? null : { front: e.title, back: e.summary })
    if (!card?.back) continue
    out.push({
      id: `r:${sha1(`${u.index.courseKey}|${e.id}`).slice(0, 12)}`,
      unitKey: u.unitKey,
      conceptId: e.id,
      format: 'recall',
      stem: card.front,
      answer: card.back,
      explanation: e.summary,
      sourceId: cite.sourceId,
      sourceTitle: cite.sourceTitle,
      ...(cite.page ? { page: cite.page } : {}),
      anchor: cite.anchor,
      madeBy: 'rules'
    })
  }
  return out
}

/** What a unit has for the student right now, without asking the model: rule-made cards. */
export function unitWithoutModel(u: UnitInput, now: number): UnitPractice {
  return { unitKey: u.unitKey, unitTitle: u.unitTitle, hash: unitHash(u), asked: false, items: ruleItems(u, new Set(), FILL_TO), written: 0, droppedNoAnchor: 0, droppedOther: 0, note: NOTE_NO_MODEL, madeAt: now }
}

/**
 * Asks the model for the unit's questions (unless `kept` is the answer to this same text and test) and checks
 * them. Throws when the model could not be reached: nothing is kept, so the unit is asked again later.
 */
export async function practiceForUnit(u: UnitInput, write: PracticeWriterFn, kept: UnitPractice | undefined, now: number): Promise<UnitPractice> {
  const hash = unitHash(u)
  if (kept?.asked && kept.hash === hash) return kept
  const entries = groundedEntries(u)
  if (entries.length === 0) return { unitKey: u.unitKey, unitTitle: u.unitTitle, hash, asked: false, items: [], written: 0, droppedNoAnchor: 0, droppedOther: 0, madeAt: now }
  const sources = sourcesOf(u, entries)
  const drafts = await write({
    unitTitle: u.unitTitle,
    sources: sources.map((s) => ({ id: s.sourceId, title: s.title, text: s.text })),
    concepts: entries.slice(0, 40).map((e) => ({ id: e.id, title: e.title })),
    testAbout: u.testAbout
  })
  // No list at all is a failed ask, so it is tried again; a list of nothing usable is an answer
  if (drafts === null) throw new Error('The model gave no questions')
  const checked = checkDrafts(drafts.slice(0, QUESTIONS_PER_UNIT * 2), {
    courseKey: u.index.courseKey,
    unitKey: u.unitKey,
    sources: new Map(sources.map((s) => [s.sourceId, { title: s.title, text: s.text }])),
    conceptIds: new Set(entries.map((e) => e.id))
  })
  const items = checked.items.slice(0, QUESTIONS_PER_UNIT)
  const thin = items.length < MIN_CHECKED_QUESTIONS
  const filled = thin ? [...items, ...ruleItems(u, new Set(items.map((i) => i.conceptId)), FILL_TO - items.length)] : items
  return {
    unitKey: u.unitKey,
    unitTitle: u.unitTitle,
    hash,
    asked: true,
    items: filled,
    written: checked.written,
    droppedNoAnchor: checked.droppedNoAnchor,
    droppedOther: checked.droppedOther,
    ...(drafts.testQuestions ? { testQuestions: drafts.testQuestions } : {}),
    ...(thin ? { note: NOTE_FEW_CHECKED } : {}),
    madeAt: now
  }
}
