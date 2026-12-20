/**
 * Whether what the rule distiller read as a definition or a heading names something, or is a sentence's
 * first words, a quotation, a question, a cited work's title or a scrap of text. On a real course's readings
 * (2026-12-20) about three quarters of its definitions were not terms: "His wife agrees", "These countries
 * have several things in common", "As Tinker (1990", "Lessons from the past" (a title in a reference list).
 *
 * The "term: text" rule is read in any language, so its checks read punctuation, letter case and where the
 * statement sits, and refuse only English clause words besides. The "term is the / means / refers to text"
 * rule's cue words are English, so its subject is checked against more English words; that only narrows an
 * English rule and refuses nothing in another language.
 */
import { EMAIL_RE, isTitleCased, SENTENCE_END_RE } from '../study/knowledge-statements'

/** Auxiliaries, pronouns, demonstratives and joining words: a clause carries them, a name never does ("His wife agrees"). */
export const CLAUSE_WORDS: ReadonlySet<string> = new Set(['is', 'are', 'was', 'were', 'be', 'been', 'has', 'have', 'had', 'will', 'would', 'can', 'could', 'may', 'might', 'should', 'must', 'do', 'does', 'did', 'not', 'it', 'its', 'he', 'she', 'his', 'her', 'we', 'our', 'they', 'their', 'theirs', 'them', 'this', 'these', 'those', 'that', 'but', 'if', 'because', 'whether', 'which', 'who', 'what', 'when', 'where', 'there', 'here', 'so', 'then', 'than', 'you', 'your', 'i', 'my', 'me', 'us'])
/**
 * Words that qualify a sentence's subject ("Low fertility also means…", "One reason for this…"). A few names
 * carry one ("Most favored nation status: …" on a real course's slides), so a label is not refused for them.
 */
export const QUALIFIER_WORDS: ReadonlySet<string> = new Set(['one', 'some', 'many', 'more', 'most', 'also', 'only', 'just', 'still', 'about', 'every', 'each', 'all'])
/** A subject made only of these counts or points at something and names nothing ("Three is the number of…", "An example is the loss of…"). */
const ARTICLES: ReadonlySet<string> = new Set(['a', 'an', 'the'])
const COUNTING_WORDS: ReadonlySet<string> = new Set([...ARTICLES, 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'first', 'second', 'third', 'last', 'next', 'another', 'example', 'examples'])

/**
 * How the statement defines: "term: text" (any language); "term refers to / is defined as / denotes text",
 * which says it defines; "term is the / means text", which is also how many sentences that define nothing go.
 */
export type DefinitionForm = 'label' | 'defines' | 'is'

export interface DefinitionStatement {
  term: string
  body: string
  form: DefinitionForm
  /** The statement starts a line of the source: a label on a slide does, a paragraph's second sentence does not. */
  startsLine: boolean
  /** It starts its line, and the line before or after it is a definition too: a glossary or a slide's list. */
  inList: boolean
  /** The statements before it on its page, nearest first. */
  before: readonly string[]
}

export type NotATerm =
  | 'cut-off'
  | 'citation'
  | 'letter-spaced'
  | 'quotation'
  | 'question'
  | 'address'
  | 'reference'
  | 'mid-sentence'
  | 'clause'
  | 'named-once'

const wordsOf = (s: string): string[] => s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []

function bracketsBalance(s: string): boolean {
  return ['()', '[]', '{}'].every(([open, close]) => s.split(open).length === s.split(close).length)
}

const QUOTE_OPEN_RE = /^["“”„«»‘’'‹›「『]/u
const QUESTION_END_RE = /[?？]["'”’»)\]]*$/u
/**
 * How a reference list's entry ends its authors: "Knodel, John, and Etienne Van de Walle (1986)." or a year
 * standing alone. The statement after it is the work's title ("Lessons from the past: policy implications…").
 * A year at the end of a sentence of prose ("…began in 2005.") is not in brackets and is not read as one.
 */
const REFERENCE_YEAR_END_RE = /(?:^|\()\d{4}[a-z]?\)?\.$/u
/** A citation's bracket: "Light A (2006) Ecological citizenship". */
const CITATION_BRACKET_RE = /[([]\s*\d/u

/** Why a definition the rules found does not name a term, or null when it does. */
export function whyNotATerm(d: DefinitionStatement, namedAgain: (term: string) => boolean): NotATerm | null {
  const term = d.term.trim()
  const body = d.body.trim()
  const words = wordsOf(term).map((w) => w.toLowerCase())
  // A sentence's first words cut at a bracket the rule's letters do not take: "As Tinker (1990"
  if (!bracketsBalance(term)) return 'cut-off'
  if (CITATION_BRACKET_RE.test(term)) return 'citation'
  // Text read from a page whose letters are spaced apart ("R e a d : A m e r i c a")
  if (words.filter((w) => [...w].length === 1).length * 2 > words.length) return 'letter-spaced'
  if (QUOTE_OPEN_RE.test(body)) return 'quotation'
  if (QUESTION_END_RE.test(body)) return 'question'
  if (EMAIL_RE.test(body)) return 'address'
  if (d.before.slice(0, 2).some((s) => REFERENCE_YEAR_END_RE.test(s.trim()))) return 'reference'
  if (d.form === 'label') {
    // A label starts its line; a colon after the first words of a paragraph's sentence leads into the rest of it
    if (!d.startsLine) return 'mid-sentence'
    if (words.some((w) => CLAUSE_WORDS.has(w))) return 'clause'
    // After a sentence of prose, a line can start with a sentence too ("India deserves special mention: although…").
    // A slide's label follows a heading or another label, or is written as a name ("Price Elasticity of Demand: …"
    // after a slide's opening sentence); one alone among sentences in sentence case is a term the source names again
    const afterSentence = d.before.length > 0 && SENTENCE_END_RE.test(d.before[0].trim())
    return afterSentence && !d.inList && words.length >= 2 && !isTitleCased(term) && !namedAgain(term) ? 'named-once' : null
  }
  if (words.some((w) => CLAUSE_WORDS.has(w) || QUALIFIER_WORDS.has(w)) || words.every((w) => COUNTING_WORDS.has(w))) return 'clause'
  // "…provide the means for…": the cue word is a noun there and the subject ends on an article
  if (ARTICLES.has(words[words.length - 1])) return 'clause'
  // "X is the …" is how most sentences go: outside a list of definitions, X is a term when the source names it again
  if (d.form === 'is' && !d.inList && words.length >= 2 && !namedAgain(term)) return 'named-once'
  return null
}

export type NotAHeading = 'lead-in' | 'sentence' | 'page-or-address' | 'running-header' | 'named-once'

/** What the heading checks read in the whole source. */
export interface SourceReading {
  namedAgain: (term: string) => boolean
  /** The text stands alone on two or more lines with a different number beside it each time. */
  onNumberedPages: (text: string) => boolean
}

/**
 * Why a numbered line the rules read as a section heading names nothing: it leads into what follows
 * ("18 CORK Piovey Fhest TE Lo 3 :"), it is a footnote's sentence cut where its line wrapped ("3 For statistical
 * purposes, the data for China do not include Hong Kong and"), its number is a page's or a street's and not a
 * section's ("160 Handbook of economics and ethics", "605 Third Avenue"), it is a book's running header beside
 * each page's number ("64 Handbook of economics and ethics", "Feminism 161"), or it is one word the source never
 * uses again, which on a page read from a picture is a misread ("1 WOITICH").
 */
export function whyNotAHeading(heading: string, sectionNumber: string | undefined, source: SourceReading): NotAHeading | null {
  const h = heading.trim()
  const words = wordsOf(h)
  if (/[:：]$/u.test(h)) return 'lead-in'
  if (words.length > 6 && /,\s+\p{Ll}/u.test(h)) return 'sentence'
  if (sectionNumber && Number(sectionNumber.split('.')[0]) >= 100) return 'page-or-address'
  if (source.onNumberedPages(h)) return 'running-header'
  if (words.length === 1 && !source.namedAgain(h)) return 'named-once'
  return null
}

const squash = (t: string): string => t.toLowerCase().replace(/\s+/g, ' ')
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Whether a source names a term more than once: as written, without a bracketed part ("The gender parity index
 * (GPI)"), without a short first word such as an article ("A demographic dividend"), or by its bracketed short
 * form ("GPI"). Whole words only, case and spacing aside.
 */
export function namedAgainIn(sourceText: string): (term: string) => boolean {
  let text: string | null = null
  const count = (phrase: string): number => {
    text ??= squash(sourceText)
    if (wordsOf(phrase).length === 0) return 0
    return (text.match(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(phrase)}(?![\\p{L}\\p{N}])`, 'gu')) ?? []).length
  }
  return (term) => {
    const whole = squash(term).trim()
    const unbracketed = whole.replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ').trim()
    const words = unbracketed.split(' ')
    const variants = new Set([whole, unbracketed])
    if (words.length >= 2 && [...words[0]].length <= 3) variants.add(words.slice(1).join(' '))
    for (const m of whole.matchAll(/[([]([^)\]\s]{2,})[)\]]/g)) variants.add(m[1])
    return [...variants].some((v) => count(v) >= 2)
  }
}

/**
 * Whether a text stands alone on two or more of a source's lines, each time with one number before or after it
 * and a different number each time: a running header beside its page's number. A contents line and the section
 * it lists carry the same number, so a section heading is not one.
 */
export function onNumberedPagesIn(sourceText: string): (text: string) => boolean {
  let numbersOf: Map<string, Set<string>> | null = null
  return (text) => {
    if (!numbersOf) {
      const found = new Map<string, Set<string>>()
      for (const line of sourceText.split('\n')) {
        const m = line.trim().match(/^(\d{1,4})\s+(\D.*?)$|^(\D.*?)\s+(\d{1,4})$/u)
        if (!m) continue
        const key = squash(m[2] ?? m[3]).trim()
        found.set(key, (found.get(key) ?? new Set()).add(m[1] ?? m[4]))
      }
      numbersOf = found
    }
    return (numbersOf.get(squash(text).trim())?.size ?? 0) >= 2
  }
}
