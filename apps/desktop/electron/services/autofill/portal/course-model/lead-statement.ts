/**
 * What a document's own idea says when the rule distiller finds nothing else in it (no definition, claim, heading,
 * formula or example): the idea is named by the document, and says the document's first statement that reads as
 * one. It said the document's first 280 characters, and on a real course's documents (2026-12-20) those were a
 * running header ("WGSS/ECON 361 | University of Hawai'i | Prof. Lasky"), a citation printed on every page ("Barker,
 * Drucilla, and Feiner, Susan F.. Advances In…"), a link ("https://doi.org/…") or digits misread from a page's
 * picture ("CHAPTER 1 0800000000…"), and Study made practice cards that hid a word of them. A document with no
 * statement that reads as one gives no idea.
 *
 * Punctuation, letter case, digits and repetition only: no words of any language.
 */
import { EMAIL_RE, URL_RE } from '../study/knowledge-statements'
import { whyNotAStatement, withoutListMark, type NotAStatement } from './claim-statement'

/**
 * A lead says something whole: this many words at least (in writing with no spaces between words, this many
 * characters). Fewer is a line of an epigraph ("Se hace el camino al andar."), a copyright line or a slide's label.
 */
const LEAD_MIN_WORDS = 8
const LEAD_MIN_CHARS_UNSPACED = 20

/**
 * Opens on a quotation mark or a bracket, or holds a bracket it does not close or close one it does not open:
 * someone else's words (an epigraph) or a part of an aside ("(Searcher, there is no road. We make the road by
 * walking.)"), not the document's own.
 */
const QUOTED_RE = /^["'“”„«»‘’‹›「『([]/u
const bracketsBalance = (s: string): boolean => ['()', '[]'].every(([open, close]) => s.split(open).length === s.split(close).length)
/**
 * An address without its scheme ("sagepub.com/journals-permissions"), the path of one cut from its host
 * ("org/topic/child-protection/"), or a DOI ("10.1177/1473095218820460").
 */
const ADDRESS_RE = /[\p{L}\p{N}-]\.\p{L}{2,}\/\S|\p{L}\/[\p{L}\p{N}-]+\/|\b10\.\d{4,9}\/\S/u
/** Starts with a small letter: the sentence started on a page before it, or its first letters were lost. */
const MID_SENTENCE_RE = /^\p{Ll}/u
/**
 * At least this share of a statement's characters (spaces aside) are letters or digits, or it was misread from a
 * page's picture. On a real course's documents (2026-12-20) every statement of prose had 0.79 or more; the lines of
 * a misread page ("A: •,U ' Ar _u -- --tP U- di Vu") had 0.72 or less. Digits misread from a picture stand on lines
 * of their own ("0800000000 000000000000080006…"), which do not start as a statement does.
 */
const MIN_WORD_CHARACTERS = 0.75
/**
 * A statement standing this many times in its document is printed on its pages, not said by it: a running footer
 * ("Created from uhm on 2019-05-22 09:18:47." on every page of a real course's e-book chapter). Twice is not
 * enough: some documents were read with their whole text twice.
 */
const MIN_TIMES_REPEATED = 3
/** A list's next item glued to the end of a sentence ("…the economic developers constituencies.2. Practice with…"). */
const GLUED_ITEM_RE = /(?<=[\p{L}\p{N}][.!?…])(?=\d{1,3}[.)]\s+\p{L})/u

export type NotALead = NotAStatement | 'mid-sentence' | 'short' | 'quotation' | 'link' | 'repeated' | 'letter-spaced' | 'misread'

const wordsOf = (s: string): string[] => s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []
const squash = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * Why a statement is not a document's lead, or null when it is one. `onPointsPage`: it stands among a slide's or a
 * list's points (`isPointsPage`); `timesInDocument`: how many of the document's statements read the same, case and
 * spacing aside.
 */
export function whyNotALead(text: string, onPointsPage: boolean, timesInDocument: number): NotALead | null {
  const t = text.trim()
  const notAStatement = whyNotAStatement(t, onPointsPage)
  if (notAStatement) return notAStatement
  if (MID_SENTENCE_RE.test(t)) return 'mid-sentence'
  if (QUOTED_RE.test(t) || !bracketsBalance(t)) return 'quotation'
  const words = wordsOf(t)
  if (/\s/.test(t) ? words.length < LEAD_MIN_WORDS : [...t].length < LEAD_MIN_CHARS_UNSPACED) return 'short'
  if (URL_RE.test(t) || EMAIL_RE.test(t) || ADDRESS_RE.test(t)) return 'link'
  if (timesInDocument >= MIN_TIMES_REPEATED) return 'repeated'
  // Text read from a page whose letters are spaced apart ("S h o u l d P a r e n t s S t a y")
  if (words.filter((w) => [...w].length === 1).length * 2 > words.length) return 'letter-spaced'
  const characters = t.replace(/\s+/g, '')
  if ((characters.match(/[\p{L}\p{N}]/gu) ?? []).length < characters.length * MIN_WORD_CHARACTERS) return 'misread'
  return null
}

/** One page of a document as the rule distiller reads it. */
export interface StatementPage {
  page?: number
  /** As `placedStatementsOf` cuts them, list marks and all. */
  statements: readonly string[]
  /** Most of its statements end without a full stop (`isPointsPage`). */
  pointsPage: boolean
}

/** The document's first statement that reads as its own, and its page; null when none does. */
export function leadStatementOf(pages: readonly StatementPage[]): { text: string; page?: number } | null {
  const read = pages.map((p) => ({ ...p, statements: p.statements.flatMap((s) => s.split(GLUED_ITEM_RE)).map((s) => withoutListMark(s)) }))
  const times = new Map<string, number>()
  for (const p of read) for (const s of p.statements) times.set(squash(s), (times.get(squash(s)) ?? 0) + 1)
  for (const p of read) {
    const lead = p.statements.find((s) => !whyNotALead(s, p.pointsPage, times.get(squash(s)) ?? 0))
    if (lead) return { text: lead, ...(p.page !== undefined ? { page: p.page } : {}) }
  }
  return null
}
