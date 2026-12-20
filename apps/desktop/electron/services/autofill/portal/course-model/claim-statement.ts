/**
 * Whether a line the rule distiller read as a reading's claim (its cue words: "argues that", "in contrast to",
 * a critique) reads as a claim, and the words it is listed by. On a real course's readings (2026-12-20) a claim
 * was listed as its reading's name and the start of its sentence, cut mid-word ("Economics, She Wrote - Barker &
 * Feiner (18 pp): When economi…"), so Study's list of ideas showed one reading's name over and over and little
 * of what it claimed. The cue words also caught a section heading ("Feminist Critiques of Neoliberal
 * Policies"), a reference list's entry, a line led by a page number and sentences cut off where a page ended.
 *
 * Punctuation, letter case and the shape of the page only: no words of any language.
 */
import { hasDefinitionWords, isTitleCased, SENTENCE_END_RE } from '../study/knowledge-statements'

/** A claim is listed by its own first words, this many characters at most (whole words; "…" when shortened). */
export const CLAIM_TITLE_MAX = 72

/**
 * A page where fewer than this share of the statements end a sentence is a slide or a list: its points stand
 * without a full stop. On a real course's slides 0 to 7 in 100 did; on its readings' pages 47 to 82 in 100.
 */
const POINTS_PAGE_MAX_ENDED = 0.25

/** A bullet, arrow or dash before a point ("◼", "➔", "–"), or its number or letter ("1.", "b)"). */
const LIST_MARK_RE = /^(?:[\p{S}\p{Pd}•◦‣∙·*]+\s*|(?:\d{1,2}|\p{Ll})[.)]\s+)/u
/** Starts as a statement does: with a letter, or a quotation mark or bracket before one. */
const STATEMENT_START_RE = /^["'“‘«„(\[]?\p{L}/u
/** Ends on a mark that joins it to what comes next: a lead-in, or a reference list's entry before its volume. */
const JOINS_ON_RE = /[,;:([\-–—]$/u
/** Authors, then the year in brackets, at the start: "Wegner G, Pascual U (2011)", "Luria, Zella (1986),". */
const AUTHORS_AND_YEAR_RE = /^([^()]{2,80}?)\s*\(\s*\d{4}[a-z]?\s*\)/u

export type NotAStatement = 'not-a-statement' | 'few-words' | 'title' | 'reference' | 'cut-off'

/** A statement with the mark of its list taken off: a claim, or a slide's point a document's lead is read from. */
export function withoutListMark(statement: string): string {
  return statement.trim().replace(LIST_MARK_RE, '').trim()
}

/** Whether a page is a slide's or a list's points: most of its statements end without a full stop. */
export function isPointsPage(statements: readonly string[]): boolean {
  const said = statements.filter((s) => s.length >= 8)
  return said.length > 0 && said.filter((s) => SENTENCE_END_RE.test(s)).length < said.length * POINTS_PAGE_MAX_ENDED
}

const wordsOf = (s: string): string[] => s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []

/** Its authors are names: each word starts with a capital, and a comma parts the names or the name from its initials. */
function isReferenceEntry(text: string): boolean {
  const m = AUTHORS_AND_YEAR_RE.exec(text)
  return Boolean(m && m[1].includes(',') && wordsOf(m[1]).every((w) => /^\p{Lu}/u.test(w)))
}

/**
 * Why a statement does not read as one, or null when it does: a claim the cue words matched passes this, and so
 * does a document's lead statement (`lead-statement.ts`). `onPointsPage`: it stands among a slide's or a list's
 * points (`isPointsPage`), where a point says its claim without a full stop.
 */
export function whyNotAStatement(text: string, onPointsPage: boolean): NotAStatement | null {
  const t = text.trim()
  // A page number or a running header's number glued to the line ("201237 This critique…"), or a scrap ("\) argue that…")
  if (!STATEMENT_START_RE.test(t)) return 'not-a-statement'
  if (!hasDefinitionWords(t)) return 'few-words'
  // A section's heading or a work's title
  if (isTitleCased(t)) return 'title'
  if (isReferenceEntry(t)) return 'reference'
  // On a reading's page a sentence that does not end was cut where the page or the column ended
  if (!SENTENCE_END_RE.test(t) && (!onPointsPage || JOINS_ON_RE.test(t))) return 'cut-off'
  return null
}
