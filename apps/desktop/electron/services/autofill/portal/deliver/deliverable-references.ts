import { isAdministrativeSource, unitNumberOf } from '../course/course-span'
import { STUDENT_NOTES_SOURCE_KIND } from '../course/course-source'
import { decodeHtmlEntities } from './text-entities'
import { DeliverableBlueprint } from './deliverable-types'

/** Generic, fabricated placeholder "citations" that models invent when they lack real sources. */
export const FABRICATED_CITATION_RE =
  /\b(course\s+readings?|lecture\s+notes?|class\s+(?:lecture\s+)?notes?|course\s+materials?|lecture\s+slides?|course\s+lecture|assigned\s+readings?|readings?\s+and\s+lecture|course\s+pack|class\s+handouts?|course\s+slides?)\b/i

/**
 * Builds a normalized dedup key from a citation using author-surname + year when both are present
 * (so "Sen, A. (1999)" and "Sen 1999. Development as Freedom." collapse to one), else a title prefix.
 */
export function citationSurname(raw: string): string {
  const head = raw.toLowerCase().split(/[,(]/)[0] || ''
  return (head.match(/[a-z][a-z'’-]{2,}/g) || [])[0] || ''
}

export function normalizeCitationKey(raw: string): string {
  const text = raw.toLowerCase()
  const yearMatch = text.match(/\b(?:19|20)\d{2}[a-z]?\b/)
  const year = yearMatch ? yearMatch[0].replace(/[a-z]$/, '') : ''
  const surnameToken = citationSurname(raw)
  const titlePrefix = text.replace(/[^a-z0-9]+/g, ' ').trim().split(' ').slice(0, 6).join(' ')
  if (surnameToken && year) return `${surnameToken}|${year}`
  return titlePrefix
}

export const CITATION_TITLE_STOPWORDS = new Set([
  'the', 'of', 'and', 'an', 'on', 'in', 'for', 'to', 'with', 'from', 'by', 'at', 'as'
])

/** Best-effort title words (APA "Author. (Year). Title." / MLA "Author. 'Title.'" / "Author. Title."). */
export function citationTitleTokens(raw: string): Set<string> {
  let title = ''
  const apa = raw.match(/\((?:19|20)\d{2}[a-z]?\)\.?\s*(.+)/)
  // "Author. 2013. Title. Publisher." puts the year between two full stops, not in brackets
  const dotted = raw.match(/\.\s+(?:19|20)\d{2}[a-z]?\.\s*(.+)/)
  if (apa || dotted) {
    title = ((apa || dotted)![1]).split(/\.\s|\s\[/)[0]
  } else {
    const quoted = raw.match(/[“"‘]([^“”"’]{4,})[”"’]|\s'([^']{4,})'/)
    title = quoted ? quoted[1] || quoted[2] || '' : raw.split(/\.\s/).slice(1, 2).join(' ')
  }
  return new Set(
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter((w) => w.length >= 3 && !CITATION_TITLE_STOPWORDS.has(w))
  )
}

/**
 * Same author + near-identical title = same work, even when the model gives two different years or
 * styles ("Hernandez (2021) Ecofeminism Explained" vs "Hernandez (2020) Ecofeminism Explained").
 * Overlap coefficient >= 0.85 keeps genuinely different works by one author apart
 * (e.g. Nussbaum 2000 vs Nussbaum 2011 share 4/5 title words = 0.8).
 */
export function isSameWork(
  a: { surname: string; tokens: Set<string> },
  b: { surname: string; tokens: Set<string> }
): boolean {
  if (!a.surname || a.surname !== b.surname) return false
  if (a.tokens.size < 2 || b.tokens.size < 2) return false
  let shared = 0
  for (const t of a.tokens) if (b.tokens.has(t)) shared++
  return shared / Math.min(a.tokens.size, b.tokens.size) >= 0.85
}

/**
 * Cleans and strictly deduplicates citations across all generation stages:
 * - strips leading bullet markers,
 * - drops fabricated generic placeholders ("Course Readings and Lecture Notes", etc.)
 *   UNLESS they actually match a real fetched course-source title,
 * - collapses the same source cited twice (normalized author+year, then title prefix).
 */
export function cleanAndDedupeCitations(
  lists: string[][],
  courseSources?: Array<{ title: string; sourceKind: string }>
): string[] {
  const sourceTitles = (courseSources || [])
    .map((s) =>
      String(s.title || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
    )
    .filter((t) => t.length >= 6)
  const seen = new Set<string>()
  const keptWorks: Array<{ surname: string; tokens: Set<string> }> = []
  const out: string[] = []
  for (const list of lists) {
    for (const raw of list) {
      const cite = decodeHtmlEntities(String(raw || '')).replace(/^[•▪▸\-–—*\s]+/, '').trim()
      if (!cite) continue
      const normalized = cite.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
      if (FABRICATED_CITATION_RE.test(cite)) {
        const matchesRealSource = sourceTitles.some(
          (t) => normalized.includes(t) || t.includes(normalized)
        )
        if (!matchesRealSource) continue
      }
      const key = normalizeCitationKey(cite)
      if (!key || seen.has(key)) continue
      const work = { surname: citationSurname(cite), tokens: citationTitleTokens(cite) }
      if (keptWorks.some((k) => isSameWork(k, work))) continue
      seen.add(key)
      keptWorks.push(work)
      out.push(cite)
    }
  }
  return out
}

// ── Reference check: every reference must match a source that was sent to the writer ────────

export const REFERENCE_NAME_STOPWORDS = new Set([
  ...CITATION_TITLE_STOPWORDS,
  'eds', 'ed', 'et', 'al', 'inc', 'ltd', 'llc', 'press', 'university', 'publishing', 'publishers'
])
/** Words in a file/page title that never identify a work (terms, years, file noise). */
export const SOURCE_TITLE_NOISE = new Set(['fall', 'spring', 'summer', 'winter', 'pdf', 'docx', 'pptx', 'final', 'draft', 'copy', 'version'])

export function referenceTokens(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
}

/** Distinctive author words: the segment before "(Year)" (APA) or the first sentence, minus initials. */
export function citationAuthorSegment(cite: string): string {
  const yearIdx = cite.search(/\((?:19|20)\d{2}[a-z]?[^)]*\)|\(n\.d\.\)/i)
  return yearIdx > 0 ? cite.slice(0, yearIdx) : cite.split(/\.\s/)[0] || ''
}
export function citationAuthorTokens(cite: string): string[] {
  const segment = citationAuthorSegment(cite)
  return [...new Set(referenceTokens(segment).filter((w) => w.length >= 3 && !REFERENCE_NAME_STOPWORDS.has(w) && !/^\d+$/.test(w)))]
}

/**
 * A source that was SENT to the writer, known by its own identity (applyReferenceCheck):
 *  - `title`: its title as the course lists it, or the retrieved research record's title;
 *  - `head`: the start of its own text (SOURCE_HEAD_CHARS), where a paper, chapter, slide deck or
 *    article prints its own title and authors. Only material documents have one (readings, slides,
 *    transcripts, the student's own files). An instruction-type source (instructions, rubric,
 *    syllabus) or a post board is known by its title alone: the works named in its body (a
 *    syllabus's reading list, a post mentioning a book) are other works, not that source;
 *  - `authors` / `year` / `doi`: what a retrieved research record carries (its "Cite as" line).
 */
export interface SentSource {
  title: string
  kind: string
  origin: 'course' | 'research'
  head?: string
  authors?: string
  year?: string
  doi?: string
}

/** Source kinds whose own text opens with the work's title and authors. */
export const HEAD_IDENTITY_KINDS = new Set(['reading', 'slides', 'transcript', 'lecture', 'local-file'])

/**
 * How much of a material source's own text counts as its head: 800 characters, about 120–140
 * words. A paper's or chapter's first page prints a journal or running-head line, the title, a
 * subtitle and the authors with their affiliations within roughly its first 100 words; a slide
 * deck's title slide and a web article's headline and byline are shorter. Past that window is the
 * work's body, where it names OTHER works (its literature review, its bibliography at the end),
 * and those must not stand for the source itself.
 */
export const SOURCE_HEAD_CHARS = 800

export const SOURCE_HEAD_LINE_RE = /^\[Source \d+ \| ([^\]]+)\] (.*)$/
export const RESEARCH_HEAD_LINE_RE = /^\[W\d+\] (.+)$/
export const DOI_RE = /\b10\.\d{4,9}\/[^\s"<>]+/i
export const YEAR_PAREN_RE = /\((?:19|20)\d{2}[a-z]?[^)]*\)|\(n\.d\.\)/i

export function doiOf(text: string): string | undefined {
  const m = DOI_RE.exec(text || '')
  return m ? m[0].replace(/[.,;:)\]]+$/, '').toLowerCase() : undefined
}

export function sourceHead(bodyLines: string[]): string {
  return bodyLines
    .filter((l) => !/^\[\[page \d+\]\]$/.test(l.trim()))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SOURCE_HEAD_CHARS)
}

export function titleKey(t: string): string {
  return referenceTokens(t).join(' ')
}

/**
 * The sources a writer was sent, read back from the material block it was given: course sources
 * by their `[Source N | kind] Title` head lines (course-first package and the click-navigation
 * lookup use the same shape) and retrieved research records by their `[W1] Title — Publisher,
 * Year` + `Cite as:` lines (portal/writing/outside-research.ts buildResearchBlock). Sources listed in
 * `listed` (the manifest) but not found in the block are added by title only. Pure.
 */
export function sentSourcesFromBlock(block: string, listed: Array<{ title: string; sourceKind: string }> = []): SentSource[] {
  const out: SentSource[] = []
  let course: { title: string; kind: string; body: string[] } | null = null
  let record: SentSource | null = null
  const closeCourse = (c: { title: string; kind: string; body: string[] } | null): void => {
    // The student's own study notes are not a course source a reference can be checked against
    if (!c || c.kind === STUDENT_NOTES_SOURCE_KIND) return
    out.push({ title: c.title, kind: c.kind, origin: 'course', ...(HEAD_IDENTITY_KINDS.has(c.kind) ? { head: sourceHead(c.body) } : {}) })
  }
  for (const raw of (block || '').split('\n')) {
    const line = raw.trimEnd()
    const s = SOURCE_HEAD_LINE_RE.exec(line)
    if (s) {
      closeCourse(course)
      record = null
      course = { kind: s[1].trim().toLowerCase(), title: s[2].trim(), body: [] }
      continue
    }
    const w = course ? null : RESEARCH_HEAD_LINE_RE.exec(line)
    if (w) {
      // "[W1] Title — Publisher, Year": the title is what comes before the last " — "
      const at = w[1].lastIndexOf(' — ')
      const tail = at > 0 ? w[1].slice(at + 3) : ''
      const year = /,\s*((?:19|20)\d{2}|n\.d\.)\s*$/.exec(tail)
      record = {
        title: (at > 0 ? w[1].slice(0, at) : w[1]).trim(),
        kind: 'research',
        origin: 'research',
        authors: (year ? tail.slice(0, year.index) : tail).trim(),
        ...(year ? { year: year[1] } : {})
      }
      out.push(record)
      continue
    }
    if (/^<\/?course_materials\b/i.test(line.trim())) {
      closeCourse(course)
      course = null
      record = null
      continue
    }
    if (record && /^Cite as:\s*/i.test(line)) {
      const citation = line.replace(/^Cite as:\s*/i, '')
      const at = citation.search(YEAR_PAREN_RE)
      if (at > 0) record.authors = `${record.authors || ''} ${citation.slice(0, at)}`.trim()
      const doi = doiOf(citation)
      if (doi) record.doi = doi
      continue
    }
    if (course) course.body.push(line)
  }
  closeCourse(course)
  const seen = new Set(out.map((x) => titleKey(x.title)))
  for (const l of listed) {
    const key = titleKey(l.title || '')
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({ title: l.title, kind: (l.sourceKind || '').toLowerCase(), origin: l.sourceKind === 'web-article' ? 'research' : 'course' })
  }
  return out
}

/** Significant words of a reference's title (APA "Author (Year). Title.", MLA quoted, "Author. Title."). */
export function referenceTitleWords(cite: string, authors: string[]): string[] {
  let segment = ''
  const apa = cite.match(/\((?:19|20)\d{2}[a-z]?\)\.?\s*(.+)/)
  if (apa) {
    segment = apa[1].split(/\.\s|\s\[/)[0]
  } else {
    const quoted = cite.match(/[“"‘]([^“”"’]{4,})[”"’]|\s'([^']{4,})'/)
    segment = quoted ? quoted[1] || quoted[2] || '' : cite.split(/\.\s/).slice(1, 2).join(' ')
  }
  const significant = (w: string): boolean => w.length >= 3 && !CITATION_TITLE_STOPWORDS.has(w) && !/^(?:19|20)\d{2}$/.test(w)
  let words = [...new Set(referenceTokens(segment).filter(significant))]
  if (words.length < 2) {
    const authorSet = new Set(authors)
    words = [...new Set(referenceTokens(cite).filter((w) => significant(w) && !authorSet.has(w) && !REFERENCE_NAME_STOPWORDS.has(w) && !/^\d+$/.test(w)))]
  }
  return words
}

/** Most distinct `words` found inside any run of `span` consecutive `tokens` (a title is printed as a phrase). */
export function phraseHits(words: string[], tokens: string[], span: number): number {
  const want = new Set(words)
  const hits: Array<{ idx: number; word: string }> = []
  tokens.forEach((w, idx) => {
    if (want.has(w)) hits.push({ idx, word: w })
  })
  const counts = new Map<string, number>()
  let best = 0
  let left = 0
  for (let right = 0; right < hits.length; right++) {
    counts.set(hits[right].word, (counts.get(hits[right].word) || 0) + 1)
    while (hits[right].idx - hits[left].idx + 1 > span) {
      const c = (counts.get(hits[left].word) || 0) - 1
      if (c <= 0) counts.delete(hits[left].word)
      else counts.set(hits[left].word, c)
      left++
    }
    best = Math.max(best, counts.size)
  }
  return best
}

export type ReferenceOutcome = 'verified' | 'title-mismatch' | 'no-sent-source'

export interface ReferenceVerdict {
  citation: string
  outcome: ReferenceOutcome
  /** The sent source it matched (verified) or seems to cite (title-mismatch). */
  source?: string
}

/** Share of a reference's title words that must be a sent source's own when its author is too. */
export const REFERENCE_TITLE_SHARE_WITH_AUTHOR = 0.6
/** Share needed when the reference names no author: the title alone carries the identity. */
export const REFERENCE_TITLE_SHARE_NO_AUTHOR = 0.8
/** Share of a source's own listed title a reference must carry to cite that course document by name. */
export const REFERENCE_OWN_TITLE_SHARE = 0.85

/**
 * One reference against one sent source. The rule, in order:
 *  1. DOI: the reference carries the DOI of a retrieved record → verified.
 *  2. The source's own listed title: it has 3+ distinctive words and 85%+ of them are in the
 *     reference, and none of the reference's author words is in that title → verified (a course
 *     document cited by its own name: "Course Syllabus, HIST 210"; a record cited by its exact
 *     title). When the listing itself carries the reference's author ("Title – Author"), rule 3
 *     decides instead, so a partial title plus the author's name cannot pass on the listing alone —
 *     unless the reference has no author and puts the title in the author's place.
 *  2b. Nothing stands in the title's place at all ("ECON 210 Syllabus. (2026)."): the words before
 *     the year are the title; 3+ of them and 80%+ as a phrase in the source's listed title → verified.
 *  3. The reference's author occurs in the source's identity (its title, its head, the record's
 *     authors/publisher): at least half of its author words, and at least one (the surnames of the
 *     persons, the words of an organisation's name; initials and "et al." are not author words)
 *     AND at least max(min(2, n), ⌈60% of n⌉) of the reference's n
 *     significant title words occur as a phrase — within n + 3 consecutive words — in the source's
 *     title or in its head → verified.
 *  4. The reference names no author, has 2+ title words, and at least max(2, ⌈80% of n⌉) of them
 *     occur as such a phrase in the source's title or head → verified.
 * Otherwise, when rule 3's author condition held but its title condition did not, the outcome is
 * `title-mismatch` (the title does not match the source it seems to cite); else no match.
 */
export function matchReference(
  ref: { authors: string[]; authorSlot: Set<string>; title: string[]; doi?: string; tokens: Set<string> },
  src: SentSource
): ReferenceOutcome | null {
  if (ref.doi && src.doi && ref.doi === src.doi) return 'verified'
  const titleTokens = referenceTokens(src.title)
  const headTokens = src.head && HEAD_IDENTITY_KINDS.has(src.kind) ? referenceTokens(src.head) : []
  const recordTokens = src.authors ? referenceTokens(src.authors) : []
  const identity = new Set([...titleTokens, ...headTokens, ...recordTokens])
  const ownTitle = [
    ...new Set(titleTokens.filter((w) => w.length >= 2 && !SOURCE_TITLE_NOISE.has(w) && !/^(?:19|20)\d{2}$/.test(w) && !REFERENCE_NAME_STOPWORDS.has(w)))
  ]
  const ownShare = (words: Set<string>): number => ownTitle.filter((w) => words.has(w)).length / ownTitle.length
  const authorInListing = ref.authors.some((a) => ownTitle.includes(a))
  // A reference with no author puts the title where the author goes ("Title. (2023). Publisher.")
  // Every word written there counts, numbers too: a course document's name is often mostly numbers
  // ("ECON 210 Syllabus 2026", "Module 4 Slides")
  const titleInAuthorSlot = ownTitle.length > 0 && ownShare(ref.authorSlot) >= REFERENCE_OWN_TITLE_SHARE
  if (ownTitle.length >= 3 && (!authorInListing || titleInAuthorSlot) && ownShare(ref.tokens) >= REFERENCE_OWN_TITLE_SHARE) {
    return 'verified'
  }
  const n = ref.title.length
  // A person is one surname; an organisation as author is several words ("Self-Employed Women's
  // Association"), half of which must be there so one common word ("women") is not an author match
  const authorHit = ref.authors.length > 0 && ref.authors.filter((a) => identity.has(a)).length >= Math.max(1, Math.ceil(ref.authors.length * 0.5))
  if (n > 0) {
    const span = n + 3
    const hits = Math.max(phraseHits(ref.title, titleTokens, span), phraseHits(ref.title, headTokens, span))
    if (authorHit && hits >= Math.max(Math.min(2, n), Math.ceil(n * REFERENCE_TITLE_SHARE_WITH_AUTHOR))) return 'verified'
    if (ref.authors.length === 0 && n >= 2 && hits >= Math.max(2, Math.ceil(n * REFERENCE_TITLE_SHARE_NO_AUTHOR))) return 'verified'
  } else {
    // Nothing stands in the title's place: the words before the year are the title ("ECON 210
    // Syllabus. (2026)."), held to rule 4 against the source's listed title only
    const slot = [...ref.authorSlot].filter((w) => w.length >= 2 && !REFERENCE_NAME_STOPWORDS.has(w) && !/^(?:19|20)\d{2}$/.test(w))
    if (slot.length >= 3 && phraseHits(slot, titleTokens, slot.length + 3) >= Math.max(2, Math.ceil(slot.length * REFERENCE_TITLE_SHARE_NO_AUTHOR))) {
      return 'verified'
    }
  }
  // No title apart from the author's place: nothing to call a mismatch
  return authorHit && n > 0 ? 'title-mismatch' : null
}

/**
 * Each reference's outcome against the sources that were actually sent to the writer (pure):
 * `verified` when it matches one (matchReference), `title-mismatch` when its author matches a sent
 * source but its title does not, `no-sent-source` otherwise. A name or title found only inside a
 * source's body never counts.
 */
export function checkReferences(citations: string[], sources: SentSource[]): ReferenceVerdict[] {
  return citations.map((citation) => {
    const authors = citationAuthorTokens(citation)
    const ref = {
      authors,
      authorSlot: new Set(referenceTokens(citationAuthorSegment(citation))),
      title: referenceTitleWords(citation, authors),
      doi: doiOf(citation),
      tokens: new Set(referenceTokens(citation))
    }
    let mismatch: string | undefined
    for (const src of sources) {
      const outcome = matchReference(ref, src)
      if (outcome === 'verified') return { citation, outcome, source: src.title }
      if (outcome === 'title-mismatch' && mismatch === undefined) mismatch = src.title
    }
    return mismatch !== undefined ? { citation, outcome: 'title-mismatch', source: mismatch } : { citation, outcome: 'no-sent-source' }
  })
}

/** What the writer was sent, for the reference check. */
export interface ReferenceEvidence {
  /** Instructions and other text; used only to tell whether references are required. */
  texts: string[]
  /** Titles of the course sources the writer was given (the manifest). */
  sourceTitles: string[]
  /** Course material the writer was given; cited when the work requires references but none remain */
  courseSources?: Array<{ title: string; sourceKind: string }>
  courseName?: string
  /** The material block the writer was given (course sources and retrieved research records). */
  courseContextBlock?: string
  /** Sent sources given directly (tests); otherwise read from `courseContextBlock`. */
  sentSources?: SentSource[]
  /**
   * References an earlier check already matched to a sent source (a Refine of a finished
   * deliverable, where the material may not be given again): kept as verified, not judged anew.
   */
  alreadyVerified?: string[]
}

export function sentSourcesOf(evidence: ReferenceEvidence): SentSource[] {
  if (evidence.sentSources) return evidence.sentSources
  return sentSourcesFromBlock(evidence.courseContextBlock || '', [
    ...(evidence.courseSources || []),
    ...(evidence.sourceTitles || []).map((title) => ({ title, sourceKind: '' }))
  ])
}

/**
 * Splits references into those that match a source sent to the writer and those that do not
 * (`unverified` = title mismatches + no sent source, in input order). Universal: any citation
 * style, any platform, because it compares a reference with each sent source's own identity.
 */
export function verifyCitationsAgainstEvidence(
  citations: string[],
  evidence: ReferenceEvidence
): {
  verified: string[]
  unverified: string[]
  titleMismatch: Array<{ citation: string; source: string }>
  noSentSource: string[]
  verdicts: ReferenceVerdict[]
} {
  const kept = new Set(evidence.alreadyVerified || [])
  const fresh = citations.filter((c) => !kept.has(c))
  const judged = new Map(checkReferences(fresh, fresh.length > 0 ? sentSourcesOf(evidence) : []).map((v) => [v.citation, v]))
  const verdicts = citations.map((c): ReferenceVerdict => judged.get(c) ?? { citation: c, outcome: 'verified' })
  return {
    verified: verdicts.filter((v) => v.outcome === 'verified').map((v) => v.citation),
    unverified: verdicts.filter((v) => v.outcome !== 'verified').map((v) => v.citation),
    titleMismatch: verdicts.filter((v) => v.outcome === 'title-mismatch').map((v) => ({ citation: v.citation, source: v.source || '' })),
    noSentSource: verdicts.filter((v) => v.outcome === 'no-sent-source').map((v) => v.citation),
    verdicts
  }
}

export const UNVERIFIED_SOURCES_STEP_PREFIX = 'Look up and confirm these outside sources before citing them'
export const TITLE_MISMATCH_STEP_PREFIX = 'Fix these references before you use them'

export const quoteCitation = (c: string): string => `“${c.length > 160 ? `${c.slice(0, 157)}…` : c}”`

/**
 * Applies the reference check to a finished blueprint: only references that match a sent source
 * stay in the References slide/section; the rest move to the student's review steps (one step for
 * references that match no sent source, one for references whose title is not the one the course
 * gives for that author), so nothing unconfirmed is submitted as if it were real. What was moved
 * is kept on the blueprint (`referenceCheck`) so a later re-check (Refine, coverage repair) still
 * lists and counts it.
 */
export function applyReferenceCheck(blueprint: DeliverableBlueprint, evidence: ReferenceEvidence): DeliverableBlueprint {
  let checked = blueprint
  const prior = blueprint.referenceCheck
  const titleMismatch = [...(prior?.titleMismatch ?? [])]
  const noSentSource = [...(prior?.noSentSource ?? [])]
  if (blueprint.citations.length > 0) {
    const r = verifyCitationsAgainstEvidence(blueprint.citations, evidence)
    for (const m of r.titleMismatch) if (!titleMismatch.some((x) => x.citation === m.citation)) titleMismatch.push(m)
    for (const c of r.noSentSource) if (!noSentSource.includes(c)) noSentSource.push(c)
    checked = { ...blueprint, citations: r.verified }
  }
  if (titleMismatch.length > 0 || noSentSource.length > 0) {
    const steps = checked.humanStepsRemaining.filter((s) => !s.startsWith(UNVERIFIED_SOURCES_STEP_PREFIX) && !s.startsWith(TITLE_MISMATCH_STEP_PREFIX))
    const added: string[] = []
    if (noSentSource.length > 0) {
      added.push(`${UNVERIFIED_SOURCES_STEP_PREFIX} — they weren't in your course materials, so they were left off the References: ${noSentSource.map(quoteCitation).join('; ')}`)
    }
    if (titleMismatch.length > 0) {
      added.push(
        `${TITLE_MISMATCH_STEP_PREFIX} — the author is in your course materials but the title is not the one given there, so they were left off the References: ${titleMismatch
          .map((m) => `${quoteCitation(m.citation)}${m.source ? ` (your course has “${m.source.length > 100 ? `${m.source.slice(0, 97)}…` : m.source}”)` : ''}`)
          .join('; ')}`
      )
    }
    checked = { ...checked, humanStepsRemaining: [...added, ...steps] }
  }
  if (checked.citations.length === 0 && evidence.courseSources?.length && referencesRequired(evidence.texts.join('\n'))) {
    const fromCourse = courseMaterialCitations(checked, evidence.courseSources, evidence.courseName || '')
    if (fromCourse.length > 0) checked = { ...checked, citations: fromCourse }
  }
  return { ...checked, referenceCheck: { verified: checked.citations.length, titleMismatch, noSentSource } }
}

/** The instructions ask for a reference list / citations (any common wording). Pure. */
export const REFERENCES_REQUIRED_RE =
  /\breferences?\s+(?:slide|page|list|section)\b|\bworks\s+cited\b|\bbibliograph|\b(?:cite|citing|citations?)\b[^.\n]{0,80}\b(?:sources?|apa|mla|chicago|format|style)\b|\blist(?:ing)?\s+(?:all\s+)?(?:of\s+)?(?:your\s+|the\s+)?sources\b|\b(?:apa|mla)\s+(?:format|style|citations?)\b/i
export function referencesRequired(text: string): boolean {
  return REFERENCES_REQUIRED_RE.test(text || '')
}

export const COURSE_SOURCE_LABEL: Record<string, string> = {
  slides: 'Lecture slides',
  lecture: 'Lecture',
  transcript: 'Lecture video transcript',
  reading: 'Course reading',
  page: 'Course page',
  'local-file': 'Course file'
}

/**
 * Reference entries for course material the work visibly draws on: lecture/reading sources (not
 * instructions, rubrics or to-do lists) at least two of whose distinctive title words, or whose
 * week/unit, appear in the deliverable's text. Never a source the work doesn't use. Pure.
 */
export function courseMaterialCitations(
  bp: Pick<DeliverableBlueprint, 'slides' | 'sections' | 'title' | 'subtitle'>,
  courseSources: Array<{ title: string; sourceKind: string }>,
  courseName: string
): string[] {
  const body = JSON.stringify({ t: bp.title, s: bp.subtitle, slides: bp.slides, sections: bp.sections }).toLowerCase()
  const out: string[] = []
  for (const src of courseSources) {
    if (out.length >= 6) break
    if (!COURSE_SOURCE_LABEL[src.sourceKind] || isAdministrativeSource(src)) continue
    const title = src.title.replace(/\s+/g, ' ').trim()
    const words = [...new Set(title.toLowerCase().match(/[a-z]{5,}/g) || [])].filter(
      (w) => !/^(lecture|slides?|video|reading|chapter|module|notes|introduction|course)$/.test(w)
    )
    const hits = words.filter((w) => body.includes(w)).length
    const unit = unitNumberOf(title)
    const unitNamed = unit !== null && new RegExp(`\\b(?:week|unit|module|chapter|lecture)\\s*${unit}\\b`).test(body)
    if (hits >= Math.min(2, words.length) && (hits > 0 || unitNamed)) {
      out.push(`${title}. ${COURSE_SOURCE_LABEL[src.sourceKind]}${courseName ? `, ${courseName}` : ''}.`)
    }
  }
  return out
}

