/**
 * The study eval (NOT-2 part proof-metrics; docs/quality/process.md §0). Same idea as the assignment eval,
 * for practice: with the model's answers replayed from a saved cassette, are the questions a student would
 * be given sound?
 *
 *   Anchors     every question's quoted words are found in the source it names (100%).
 *   Answer key  every question the sheet keys has the answer the sheet says (100%), and every model question is keyed.
 *   Coverage    every concept the sheet expects for the test has a question in its practice quiz (100%).
 *   Drop rate   the share of the model's questions dropped for a missing anchor (reported, not gated).
 *   Offline     no model call leaves the process: a request the cassette lacks is a miss, never a call.
 *
 * Private layout, next to the assignment cases (case loader skips folders that start with "_"):
 *   <eval-set>/_study/<case-id>/study-case.json   StudyEvalCase (the course's text and the sheet)
 *   <eval-set>/_study/<case-id>/cassette.json     StudyCassette (the writer's answers)
 *
 * Pure: no electron, no model, no file writes outside `loadStudyCases` reading. Output carries ids, counts
 * and labels of at most EVAL_MAX_LABEL characters, never source or student text.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeForMatch } from './context-score'
import { EVAL_MAX_LABEL } from './types'

export const STUDY_CASES_DIR = '_study'

export interface StudyEvalSource {
  title: string
  text: string
}

export interface StudyEvalUnit {
  title: string
  sources: StudyEvalSource[]
}

export interface StudyAnswerKeyEntry {
  /** Words of the question's anchor, enough to tell which fact it is about (matched after normalising). */
  anchor: string
  /** The question's opening words, when several questions are about one fact and have different answers. */
  stem?: string
  /** What is right for a question on that fact: a choice, "true"/"false", a number, or the model answer's key words. */
  answer: string
}

export interface StudyEvalCase {
  id: string
  course: string
  units: StudyEvalUnit[]
  exam: {
    title: string
    /** Titles (or parts of titles) of the concepts the test covers; each needs a question in the quiz. */
    expectedConcepts: string[]
    /** The portal's own words about the test (its format, length, chapters), as its quiz page says them. */
    about?: string
  }
  answerKey: StudyAnswerKeyEntry[]
  notes?: string
}

/**
 * The writer's answers. `entries` are keyed by `studyRequestHash`; `fixed` answers any request the entries
 * do not hold (the synthetic case, whose requests are built from invented text).
 */
export interface StudyCassette {
  version: 1
  entries: Record<string, { responseText: string; recordedAt: string }>
  fixed?: string
}

export type StudyFailureCode = 'anchor-missing' | 'answer-wrong' | 'answer-unkeyed' | 'topic-uncovered' | 'no-model-questions' | 'cassette-miss' | 'live-model-call' | 'run-error'

export interface StudyQuestionFact {
  id: string
  madeBy: 'model' | 'rules'
  format: string
  anchor: string
  /** The text of the source the question names; empty when the source is gone. */
  sourceText: string
  answer: string
  /** What a student reads, kept for the blind answer check and for reading a recording; never printed. */
  stem?: string
  choices?: string[]
  explanation?: string
  sourceTitle?: string
  /** The concept title a student sees above the question. */
  conceptTitle?: string
}

/** What one run of a case leaves for the scorer: the facts of every question kept, and what was asked of the model. */
export interface StudyRunFacts {
  questions: StudyQuestionFact[]
  /** Concept titles of the questions in the exam's practice quiz. */
  quizConcepts: string[]
  /** Ids of the questions of the 30-question practice set for the test, which its topics are measured against (a subset of `questions`). */
  quizIds?: string[]
  /** Ids of the questions of the quiz as long as the test says it is (a subset of `quizIds`). */
  handedIds?: string[]
  written: number
  droppedNoAnchor: number
  droppedOther: number
  /** Requests the writer made, how many the cassette answered, and how many it could not. */
  writerRequests: number
  cassetteMisses: number
  /** Calls that were not answered from the cassette (always 0 in replay). */
  liveCalls: number
}

export interface StudyCaseResult {
  id: string
  course: string
  pass: boolean
  failures: StudyFailureCode[]
  questions: number
  modelQuestions: number
  anchorsFound: number
  keyed: number
  keyedRight: number
  unkeyed: number
  conceptsExpected: number
  conceptsCovered: number
  uncovered: string[]
  written: number
  droppedNoAnchor: number
  droppedOther: number
  /** droppedNoAnchor / written; null when the model wrote nothing. */
  dropRate: number | null
  writerRequests: number
  cassetteMisses: number
  liveCalls: number
  /** Short note of a run that stopped early. */
  error?: string
}

export interface StudyEvalSummary {
  cases: number
  pass: number
  anchorsFound: number
  anchorsChecked: number
  keyedRight: number
  keyed: number
  conceptsCovered: number
  conceptsExpected: number
  written: number
  droppedNoAnchor: number
  dropRate: number | null
  liveCalls: number
  cassetteMisses: number
  results: StudyCaseResult[]
}

const label = (s: string): string => (s.length > EVAL_MAX_LABEL ? `${s.slice(0, EVAL_MAX_LABEL - 1)}…` : s)
const norm = normalizeForMatch

/** sha256 of what the model is shown: its instruction, the documents, the prompt and the schema. */
export function studyRequestHash(req: { systemInstruction?: string; cacheableContext?: string; promptText: string; geminiSchema?: unknown }): string {
  return createHash('sha256')
    .update(req.systemInstruction || '')
    .update('\u0000')
    .update(req.cacheableContext || '')
    .update('\u0000')
    .update(req.promptText || '')
    .update('\u0000')
    .update(JSON.stringify(req.geminiSchema ?? null))
    .digest('hex')
}

/** The same fact, said as a number: "80", "80.0" and "1,200" compare as numbers. */
function sameAnswer(got: string, want: string): boolean {
  const g = norm(got)
  const w = norm(want)
  if (g === w) return true
  const gn = Number(g.replace(/[,\s]/g, ''))
  const wn = Number(w.replace(/[,\s]/g, ''))
  return Number.isFinite(gn) && Number.isFinite(wn) && g !== '' && w !== '' && Math.abs(gn - wn) <= Math.max(1e-9, Math.abs(wn) * 1e-9)
}

const writtenAnswer = (q: StudyQuestionFact): boolean => q.format === 'short-answer' || q.format === 'recall'

/** A written answer is right when it says the key's words; every other format must match the key exactly. */
function answerMatches(q: StudyQuestionFact, want: string): boolean {
  if (!writtenAnswer(q)) return sameAnswer(q.answer, want)
  return norm(q.answer).includes(norm(want))
}

export function scoreStudyCase(c: StudyEvalCase, f: StudyRunFacts): StudyCaseResult {
  const questions = f.questions
  // The quote rule, read here with the harness's own normaliser and not the app's check
  const anchorsFound = questions.filter((q) => q.sourceText && norm(q.anchor).length > 0 && norm(q.sourceText).includes(norm(q.anchor))).length
  const keyAt = (q: StudyQuestionFact): StudyAnswerKeyEntry | undefined => {
    const a = norm(q.anchor)
    const onFact = c.answerKey.filter((k) => {
      const ka = norm(k.anchor)
      return ka.length > 0 && (a.includes(ka) || ka.includes(a))
    })
    return onFact.find((k) => k.stem && norm(q.stem ?? '').startsWith(norm(k.stem))) ?? onFact.find((k) => !k.stem)
  }
  let keyed = 0
  let keyedRight = 0
  for (const q of questions) {
    const k = keyAt(q)
    if (!k) continue
    keyed++
    if (answerMatches(q, k.answer)) keyedRight++
  }
  // A topic is covered when a question the quiz shows is about it: its title above the question, or its words. A written
  // answer counts as a right choice does, since a question that asks for a term ("what step…?") names it only there
  const shown = f.quizIds ? questions.filter((q) => f.quizIds!.includes(q.id)) : questions
  const have = [...f.quizConcepts, ...shown.map((q) => [q.conceptTitle, q.stem, ...(q.choices ?? []), q.explanation, writtenAnswer(q) ? q.answer : ''].filter(Boolean).join(' '))].map(norm)
  const uncovered = c.exam.expectedConcepts.filter((e) => !have.some((h) => h.includes(norm(e))))
  const modelQuestions = questions.filter((q) => q.madeBy === 'model').length

  // A model question the sheet does not key proves nothing: after a re-recording the old key fits almost none of the new questions
  const unkeyed = modelQuestions - questions.filter((q) => q.madeBy === 'model' && keyAt(q)).length
  const failures: StudyFailureCode[] = []
  if (anchorsFound < questions.length) failures.push('anchor-missing')
  if (keyedRight < keyed) failures.push('answer-wrong')
  if (unkeyed > 0) failures.push('answer-unkeyed')
  if (uncovered.length > 0) failures.push('topic-uncovered')
  if (modelQuestions === 0) failures.push('no-model-questions')
  if (f.cassetteMisses > 0) failures.push('cassette-miss')
  if (f.liveCalls > 0) failures.push('live-model-call')
  return {
    id: c.id,
    course: label(c.course),
    pass: failures.length === 0,
    failures,
    questions: questions.length,
    modelQuestions,
    anchorsFound,
    keyed,
    keyedRight,
    unkeyed,
    conceptsExpected: c.exam.expectedConcepts.length,
    conceptsCovered: c.exam.expectedConcepts.length - uncovered.length,
    uncovered: uncovered.map(label),
    written: f.written,
    droppedNoAnchor: f.droppedNoAnchor,
    droppedOther: f.droppedOther,
    dropRate: f.written > 0 ? f.droppedNoAnchor / f.written : null,
    writerRequests: f.writerRequests,
    cassetteMisses: f.cassetteMisses,
    liveCalls: f.liveCalls
  }
}

export function failedStudyCase(c: Pick<StudyEvalCase, 'id' | 'course'>, err: unknown): StudyCaseResult {
  return {
    id: c.id,
    course: label(c.course),
    pass: false,
    failures: ['run-error'],
    questions: 0,
    modelQuestions: 0,
    anchorsFound: 0,
    keyed: 0,
    keyedRight: 0,
    unkeyed: 0,
    conceptsExpected: 0,
    conceptsCovered: 0,
    uncovered: [],
    written: 0,
    droppedNoAnchor: 0,
    droppedOther: 0,
    dropRate: null,
    writerRequests: 0,
    cassetteMisses: 0,
    liveCalls: 0,
    error: label(err instanceof Error ? err.message : String(err))
  }
}

export function summarizeStudy(results: StudyCaseResult[]): StudyEvalSummary {
  const sum = (pick: (r: StudyCaseResult) => number): number => results.reduce((n, r) => n + pick(r), 0)
  const written = sum((r) => r.written)
  const dropped = sum((r) => r.droppedNoAnchor)
  return {
    cases: results.length,
    pass: results.filter((r) => r.pass).length,
    anchorsFound: sum((r) => r.anchorsFound),
    anchorsChecked: sum((r) => r.questions),
    keyedRight: sum((r) => r.keyedRight),
    keyed: sum((r) => r.keyed),
    conceptsCovered: sum((r) => r.conceptsCovered),
    conceptsExpected: sum((r) => r.conceptsExpected),
    written,
    droppedNoAnchor: dropped,
    dropRate: written > 0 ? dropped / written : null,
    liveCalls: sum((r) => r.liveCalls),
    cassetteMisses: sum((r) => r.cassetteMisses),
    results
  }
}

const pct = (n: number, d: number): string => (d === 0 ? 'n/a' : `${((100 * n) / d).toFixed(1)}%`)

export function formatStudyReport(s: StudyEvalSummary): string {
  const lines = [
    `Study eval: ${s.pass}/${s.cases} case(s) pass`,
    `  anchors found in their source   ${s.anchorsFound}/${s.anchorsChecked}  ${pct(s.anchorsFound, s.anchorsChecked)}  (must be 100%)`,
    `  answer key correct              ${s.keyedRight}/${s.keyed}  ${pct(s.keyedRight, s.keyed)}  (must be 100%)`,
    `  exam concepts covered           ${s.conceptsCovered}/${s.conceptsExpected}  ${pct(s.conceptsCovered, s.conceptsExpected)}  (must be 100%)`,
    `  dropped for a missing anchor    ${s.droppedNoAnchor}/${s.written}  ${pct(s.droppedNoAnchor, s.written)}  (reported, not gated)`,
    `  model calls that left the run   ${s.liveCalls}  (must be 0); cassette misses ${s.cassetteMisses} (must be 0)`
  ]
  for (const r of s.results) {
    lines.push(`  ${r.pass ? 'PASS' : 'FAIL'} ${label(r.id)}: ${r.questions} question(s), ${r.modelQuestions} by the model, drop ${r.dropRate === null ? 'n/a' : pct(r.droppedNoAnchor, r.written)}${r.failures.length ? ` — ${r.failures.join(', ')}` : ''}${r.error ? ` (${r.error})` : ''}`)
    if (r.uncovered.length) lines.push(`      uncovered: ${r.uncovered.join('; ')}`)
  }
  return lines.join('\n')
}

/** Cases of `<root>/_study`, those whose id contains one of `ids` (all when none), and what is wrong with the set. */
export function loadStudyCases(root: string, ids: readonly string[] = [], opts: { recording?: boolean } = {}): { cases: Array<{ case: StudyEvalCase; cassette: StudyCassette }>; problems: string[] } {
  const dir = join(root, STUDY_CASES_DIR)
  const out: Array<{ case: StudyEvalCase; cassette: StudyCassette }> = []
  const problems: string[] = []
  if (!existsSync(dir)) return { cases: out, problems }
  for (const name of readdirSync(dir).filter((n) => !n.startsWith('.')).sort()) {
    if (ids.length && !ids.some((i) => name.includes(i))) continue
    try {
      const c = JSON.parse(readFileSync(join(dir, name, 'study-case.json'), 'utf8')) as StudyEvalCase
      const cassettePath = join(dir, name, 'cassette.json')
      const cassette: StudyCassette = existsSync(cassettePath) ? (JSON.parse(readFileSync(cassettePath, 'utf8')) as StudyCassette) : { version: 1, entries: {} }
      if (c.id !== name) problems.push(`${label(name)}: id does not match its folder`)
      else if (!c.units?.some((u) => u.sources?.length)) problems.push(`${label(name)}: no course text`)
      else if (!opts.recording && !c.exam?.expectedConcepts?.length) problems.push(`${label(name)}: no expected concepts, so coverage proves nothing`)
      else if (!opts.recording && !c.answerKey?.length) problems.push(`${label(name)}: no answer key, so answers are unchecked`)
      else out.push({ case: c, cassette })
    } catch {
      problems.push(`${label(name)}: study-case.json is missing or not valid`)
    }
  }
  return { cases: out, problems }
}
