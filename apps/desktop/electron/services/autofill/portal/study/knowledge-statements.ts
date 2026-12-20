/**
 * How the Course Brain's rule distiller (course-model/concept-distill.ts) reads a document's text: as
 * statements, not as the lines a PDF happens to break it into, leaving out lines that only point
 * at a link, and telling a statement from a title. Punctuation and letter case only: no words of
 * any language (found on a real course's readings, 2026-12-17).
 */

export const URL_RE = /\b(?:https?:\/\/|www\.)\S/i
export const EMAIL_RE = /[^\s@]+@[^\s@]+\.[\p{L}]{2,}/u
/** Words a definition's body has at least (in writing with no spaces between words: characters). */
const DEFINITION_MIN_WORDS = 5
const DEFINITION_MIN_CHARS_UNSPACED = 10

/** Says something: five words or more, or, in writing with no spaces between words, ten characters. */
export function hasDefinitionWords(body: string): boolean {
  const t = body.trim()
  if (!/\s/.test(t)) return [...t].length >= DEFINITION_MIN_CHARS_UNSPACED
  return (t.match(/[\p{L}\p{N}]+/gu) || []).length >= DEFINITION_MIN_WORDS
}

/** Ends a sentence. */
export const SENTENCE_END_RE = /[.!?…。！？]["'”’)\]]*$/u
/** Most of its words start with a capital: a title or a name, not a statement. */
export function isTitleCased(s: string): boolean {
  const words = s.match(/\p{L}[\p{L}\p{M}'’-]*/gu) || []
  return words.length > 0 && words.filter((w) => /^\p{Lu}/u.test(w)).length / words.length > 0.5
}
/** Ends a sentence or a clause: the line after it starts something new. */
const STATEMENT_END_RE = /[.!?…:;。！？]["'”’)\]]*$/u
/** Starts with a small letter: the line goes on with the sentence before it. */
const RUNS_ON_RE = /^["'“‘(]?\p{Ll}/u
// Not after a one-letter initial ("George F. DeMartino")
const SENTENCE_BREAK_RE = /(?<=(?:[\p{L}\p{N}]{2}|[^\p{L}\p{N}\s])[.!?…。！？]["'”’)\]]*)\s+(?=["'“‘(]?[\p{Lu}\p{N}])/u

/** A statement, and whether it starts a line of the source or follows another statement on its line. */
export interface PlacedStatement {
  text: string
  startsLine: boolean
}

/**
 * A page's statements: lines joined where a sentence runs on into the next line (a PDF breaks its
 * lines where the page is full, not where a sentence ends: one word broken over two lines is made
 * whole again), then cut at sentence ends. The rules read statements, never the fragments a wrapped
 * line leaves ("This equation: real ideological-political hegemony that over-", a real course's
 * readings, 2026-12-17). Punctuation and letter case only: no words of any language.
 */
export function placedStatementsOf(lines: readonly string[]): PlacedStatement[] {
  const joined: string[] = []
  for (const line of lines) {
    const prev = joined[joined.length - 1]
    if (prev !== undefined && !STATEMENT_END_RE.test(prev) && RUNS_ON_RE.test(line)) {
      joined[joined.length - 1] = /\p{L}-$/u.test(prev) ? `${prev.slice(0, -1)}${line}` : `${prev} ${line}`
    } else joined.push(line)
  }
  return joined.flatMap((l) =>
    l
      .split(SENTENCE_BREAK_RE)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((text, i) => ({ text, startsLine: i === 0 }))
  )
}

export function statementsOf(lines: readonly string[]): string[] {
  return placedStatementsOf(lines).map((s) => s.text)
}

export const linkKeyOf = (s: string): string =>
  (s || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '')

/**
 * A line that only points somewhere: it is one of the document's links, or a label and a colon
 * before one ("…: <the link's own text>"). Read as a "term: definition" it made cards out of
 * "Access the lecture video here" (a real course's lesson pages, 2026-12-17).
 */
export function isLinkLine(line: string, linkKeys: ReadonlySet<string>): boolean {
  if (linkKeys.size === 0) return false
  if (linkKeys.has(linkKeyOf(line))) return true
  for (let at = line.indexOf(':'); at > 0; at = line.indexOf(':', at + 1)) if (linkKeys.has(linkKeyOf(line.slice(at + 1)))) return true
  return false
}

