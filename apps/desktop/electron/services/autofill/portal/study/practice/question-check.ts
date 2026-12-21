/**
 * The checks every model-written question passes before a student sees it (owner choice "model-checked
 * practice"). A question is dropped, never repaired, when:
 *  - its anchor is not found word for word in the source it names (`anchorPlace`, the same rule as concepts);
 *  - its answer does not follow from the passage around that anchor (words for a choice or short answer, the
 *    calculator for a numeric one);
 *  - it is malformed (a multiple choice whose answer is not exactly one choice, a stem that is empty).
 * Drops are counted by reason: the count of questions lost for a missing anchor is what the student's
 * note and the quality scorecard read.
 */
import { evaluateSafeCalcExpr } from '../../../calc-engine'
import { anchorPlace, cleanText, passageAround, sha1, tokenizeForKnowledge, verbatimAnchor } from '../../course-model/concept-distill'
import { PRACTICE_FORMATS, type PracticeDraft, type PracticeFormat, type PracticeItem } from './practice-types'

export type DropReason = 'no-anchor' | 'answer-unsupported' | 'malformed' | 'duplicate'

/** Share of an answer's words that must stand in the passage around its anchor. */
export const ANSWER_SUPPORT_MIN = 0.6
/** The same for a true/false statement: a false one is a true one bent, so it only needs most of its words. */
export const STATEMENT_SUPPORT_MIN = 0.5
export const MC_MIN_CHOICES = 3
export const MC_MAX_CHOICES = 5
/** A numeric answer is right within this share of itself. */
export const NUMERIC_TOLERANCE = 0.01

export interface SourceText {
  title: string
  text: string
}

const squash = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, ' ').trim()

function support(claim: string, passage: string): number {
  const words = tokenizeForKnowledge(claim)
  if (words.length === 0) return 0
  const there = new Set(tokenizeForKnowledge(passage))
  return words.filter((w) => there.has(w)).length / words.length
}

export interface CheckContext {
  courseKey: string
  unitKey: string
  sources: ReadonlyMap<string, SourceText>
  /** Concepts of the unit, by id. */
  conceptIds: ReadonlySet<string>
  /** Stems already kept (squashed): a repeated question is dropped. */
  seen: Set<string>
}

export type CheckResult = { ok: true; item: PracticeItem } | { ok: false; reason: DropReason }

export function checkDraft(d: PracticeDraft, ctx: CheckContext): CheckResult {
  const bad = (reason: DropReason): CheckResult => ({ ok: false, reason })
  const format = PRACTICE_FORMATS.find((f) => f === d.format && f !== 'recall') as PracticeFormat | undefined
  const stem = cleanText(d.stem || '', 400)
  const answer = cleanText(d.answer || '', 300)
  if (!format || stem.length < 8 || !answer) return bad('malformed')

  // The quote rule first: a question with no real anchor is the one the student's note counts
  const source = d.sourceId ? ctx.sources.get(d.sourceId) : undefined
  if (!source || !d.anchor) return bad('no-anchor')
  const place = anchorPlace(source.text, d.anchor)
  if (!place.found) return bad('no-anchor')
  const conceptId = d.conceptId && ctx.conceptIds.has(d.conceptId) ? d.conceptId : ''
  if (!conceptId) return bad('malformed')

  const passage = passageAround(source.text, d.anchor)
  let finalAnswer = answer
  let choices: string[] | undefined
  let expression: string | undefined

  if (format === 'multiple-choice') {
    const list = (d.choices ?? []).map((c) => cleanText(String(c), 200)).filter(Boolean)
    const keys = new Set(list.map(squash))
    if (list.length < MC_MIN_CHOICES || list.length > MC_MAX_CHOICES || keys.size !== list.length) return bad('malformed')
    const right = list.filter((c) => squash(c) === squash(answer))
    if (right.length !== 1) return bad('malformed')
    finalAnswer = right[0]
    choices = list
    if (support(finalAnswer, passage) < ANSWER_SUPPORT_MIN) return bad('answer-unsupported')
  } else if (format === 'true-false') {
    const truth = squash(answer)
    if (truth !== 'true' && truth !== 'false') return bad('malformed')
    // A statement to judge: "Did X happen?" has no true or false to give
    if (/[?？]\s*$/u.test(stem)) return bad('malformed')
    finalAnswer = truth
    if (support(stem, passage) < STATEMENT_SUPPORT_MIN) return bad('answer-unsupported')
  } else if (format === 'numeric') {
    const expr = (d.expression || '').trim()
    const given = Number(answer.replace(/[,\s]/g, ''))
    const calc = expr ? evaluateSafeCalcExpr(expr) : null
    const got = calc === null ? NaN : Number(calc)
    if (!Number.isFinite(given) || !Number.isFinite(got)) return bad('malformed')
    if (Math.abs(got - given) > Math.max(1e-9, Math.abs(given) * NUMERIC_TOLERANCE)) return bad('answer-unsupported')
    finalAnswer = String(given)
    expression = expr
  } else if (support(answer, passage) < ANSWER_SUPPORT_MIN) {
    return bad('answer-unsupported')
  }

  const key = squash(stem)
  if (ctx.seen.has(key)) return bad('duplicate')
  ctx.seen.add(key)
  return {
    ok: true,
    item: {
      id: `q:${sha1(`${ctx.courseKey}|${ctx.unitKey}|${key}`).slice(0, 12)}`,
      unitKey: ctx.unitKey,
      conceptId,
      format,
      stem,
      ...(choices ? { choices } : {}),
      answer: finalAnswer,
      ...(expression ? { expression } : {}),
      explanation: cleanText(d.explanation || '', 400),
      sourceId: d.sourceId!,
      sourceTitle: source.title,
      ...(place.page ? { page: place.page } : {}),
      // Shortened to a quote of the source, never cut with "…": what the student is shown stands in the source
      anchor: verbatimAnchor(source.text.toLowerCase().replace(/\s+/g, ' '), d.anchor, 140) ?? d.anchor,
      madeBy: 'model'
    }
  }
}

export interface CheckedDrafts {
  items: PracticeItem[]
  written: number
  droppedNoAnchor: number
  droppedOther: number
}

export function checkDrafts(drafts: readonly PracticeDraft[], ctx: Omit<CheckContext, 'seen'>): CheckedDrafts {
  const seen = new Set<string>()
  const out: CheckedDrafts = { items: [], written: drafts.length, droppedNoAnchor: 0, droppedOther: 0 }
  for (const d of drafts) {
    const r = checkDraft(d, { ...ctx, seen })
    if (r.ok) out.items.push(r.item)
    else if (r.reason === 'no-anchor') out.droppedNoAnchor++
    else out.droppedOther++
  }
  return out
}
