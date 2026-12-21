/**
 * Distilling a source's text into concepts: the rule-based distiller (no model), the check every
 * model-written entry passes (its anchor must be found in the source), and the text helpers both use.
 */
import { createHash } from 'crypto'
import type { DistilledDraftEntry, KnowledgeEntry, KnowledgeItemKind, KnowledgeSourceInput } from './concept-types'
import { hasDefinitionWords, isLinkLine, isTitleCased, linkKeyOf, placedStatementsOf, SENTENCE_END_RE, statementsOf, URL_RE } from '../study/knowledge-statements'
import { namedAgainIn, onNumberedPagesIn, whyNotAHeading, whyNotATerm, type DefinitionStatement } from './definition-term'
import { CLAIM_TITLE_MAX, isPointsPage, whyNotAStatement, withoutListMark } from './claim-statement'
import { leadStatementOf, type StatementPage } from './lead-statement'

export { statementsOf }

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Tokenization & hashing helpers
// ─────────────────────────────────────────────────────────────────────────────────────────────

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'are', 'was', 'were', 'have', 'has', 'had',
  'not', 'but', 'you', 'your', 'our', 'their', 'they', 'them', 'can', 'will', 'would', 'should',
  'could', 'into', 'onto', 'over', 'under', 'about', 'after', 'before', 'between', 'through',
  'during', 'while', 'where', 'when', 'which', 'what', 'who', 'whom', 'whose', 'why', 'how',
  'all', 'any', 'both', 'each', 'few', 'more', 'most', 'other', 'some', 'such', 'only', 'own',
  'same', 'than', 'too', 'very', 'just', 'also', 'then', 'there', 'here', 'these', 'those',
  'its', 'been', 'being', 'does', 'did', 'doing', 'make', 'made', 'using', 'used', 'use', 'one',
  'two', 'three', 'first', 'second', 'third', 'may', 'might', 'must', 'per', 'via', 'etc'
])

export function sha1(value: string): string {
  return createHash('sha1').update(value, 'utf8').digest('hex')
}

export function tokenizeForKnowledge(text: string): string[] {
  const raw = (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f]+/g, ' ')
    .trim()
  if (!raw) return []
  const out: string[] = []
  for (const tok of raw.split(/\s+/)) {
    if (tok.length < 2) continue
    if (STOP_WORDS.has(tok)) continue
    out.push(tok)
  }
  return out
}

export function uniqueKeywords(text: string, max = 14): string[] {
  const freq = new Map<string, number>()
  for (const t of tokenizeForKnowledge(text)) {
    freq.set(t, (freq.get(t) || 0) + 1)
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([tok]) => tok)
}

export function normalizeTitleKey(title: string): string {
  return (title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

export function entryIdFor(courseKey: string, kind: KnowledgeItemKind, title: string): string {
  return `${kind}:${sha1(`${courseKey}|${kind}|${normalizeTitleKey(title)}`).slice(0, 12)}`
}

export function cleanText(s: string, maxLen: number): string {
  const collapsed = (s || '').replace(/\s+/g, ' ').trim()
  if (collapsed.length <= maxLen) return collapsed
  return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`
}

/** Shortened at a space, not inside a word ("…" when shortened); a run with no space near the end is cut where it reaches `max`. */
export function clipAtWord(text: string, max: number): string {
  const t = (text || '').replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max - 1)
  const at = cut.lastIndexOf(' ')
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.\-–—]+$/u, '')}…`
}

const squashed = (t: string): string => t.toLowerCase().replace(/\s+/g, ' ')
/** The shortest anchor the quote rule accepts (`anchorPlace`). */
const MIN_ANCHOR_CHARS = 12

/**
 * An anchor is a quote: its words stand word for word in the source (case and spacing aside), so it is never
 * cut with "…" and never joins words the source keeps apart (a heading and the line a figure's caption
 * separates it from, a word the source breaks across lines with a hyphen). The statement's own words are kept
 * as far as they are the source's, cut at a word to at most `max` characters; undefined when no 12 characters of
 * it are. `squashedSource` is the source's text, lower-cased with spaces collapsed.
 */
export function verbatimAnchor(squashedSource: string, anchor: string | undefined, max: number): string | undefined {
  const words = (anchor || '').replace(/…\s*$/u, '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
  let line = words.join(' ')
  if (line.length > max) line = line.slice(0, max + 1).replace(/\s+\S*$/, '')
  let w = line.split(' ').filter(Boolean)
  while (w.length > 0) {
    const q = w.join(' ')
    if (q.length < MIN_ANCHOR_CHARS) return undefined
    if (squashedSource.includes(q.toLowerCase())) return q
    w = w.slice(0, -1)
  }
  return undefined
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Page splitting & deterministic distillation (zero API calls, 100% local)
// ─────────────────────────────────────────────────────────────────────────────────────────────

interface TextPage {
  page?: number
  text: string
}

// The first is the app's own (portal/course/course-source.ts `pageMark`): every document it reads is paged so
const PAGE_MARKER_RE = /(?:^|\n)\s*(?:\[\[page\s+(\d+)\]\]|---\s*Page\s+(\d+)\s*---|\[Page\s+(\d+)\]|Page\s+(\d+)\s+of\s+\d+|Slide\s+(\d+)\b[:\-]?)\s*(?:\n|$)/gi

/** Splits document text on page/slide markers so every extracted entry keeps its page number. */
export function splitIntoPages(text: string): TextPage[] {
  const raw = (text || '').replace(/\r\n/g, '\n').trim()
  if (!raw) return []
  const matches = [...raw.matchAll(PAGE_MARKER_RE)]
  if (matches.length === 0) return [{ text: raw }]

  const pages: TextPage[] = []
  const firstIdx = matches[0].index ?? 0
  if (firstIdx > 40) {
    pages.push({ page: 1, text: raw.slice(0, firstIdx).trim() })
  }
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]
    const pageNum = Number(m[1] || m[2] || m[3] || m[4] || m[5])
    const start = (m.index ?? 0) + m[0].length
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? raw.length) : raw.length
    const body = raw.slice(start, end).trim()
    if (body) pages.push({ page: Number.isFinite(pageNum) ? pageNum : i + 1, text: body })
  }
  return pages.length > 0 ? pages : [{ text: raw }]
}

const FORMULA_LINE_RE =
  /^(?:formula|equation|identity|rule)?\s*[:\-]?\s*([A-Za-z][A-Za-z0-9_ ()/ΔΣλμσβαρ%]{0,36})\s*=\s*([^\n]{3,140})$/
const MATH_OP_RE = /[+\-*/^×÷∑√∫]|(?:\b(?:sin|cos|tan|log|ln|exp|sum|var|cov|std|avg|d\/dx|mc|mr|atc|avc|gdp|npv|irr|pv|fv)\b)/i
const DEFINITION_COLON_RE = /^([A-Z][A-Za-z0-9\s\-/()]{2,56}):\s+(.{20,320})$/
const DEFINITION_VERB_RE = /^([A-Z][A-Za-z0-9\s\-/()]{2,48})\s+(is defined as|refers to|means|denotes|is the)\s+(.{18,280})$/
// A bare "final" is prose ("the final status of…"): a final exam is still "exam"
const EXAM_CUE_RE = /\b(exam|midterm|quiz|learning objective|key takeaway|must know|will be tested|core question)\b/i
const ARGUMENT_CUE_RE = /\b(argues? that|thesis|central claim|contends? that|critiques?|demonstrates? that|in contrast to)\b/i
const EXAMPLE_CUE_RE = /^(?:worked\s+example|example\s*\d*|sample\s+problem|practice\s+problem)\b\s*[:\-–]?\s*(.*)$/i
const HEADING_RE = /^(?:#{1,4}\s+(.{3,90})|(\d+(?:\.\d+)?)\s+([A-Z][^\n]{3,80}))$/

function isFormulaCandidate(line: string): { title: string; expr: string } | null {
  const m = line.match(FORMULA_LINE_RE)
  if (!m) return null
  const lhs = m[1].trim()
  const rhs = m[2].trim()
  if (!MATH_OP_RE.test(rhs) && !/[0-9]/.test(rhs)) return null
  if (lhs.split(/\s+/).length > 6) return null
  if (/https?:\/\//i.test(line)) return null
  return { title: lhs, expr: `${lhs} = ${rhs}` }
}

/**
 * Deterministic, zero-API extractor: turns raw course text into structured, page-cited knowledge
 * entries. Always produces verifiable anchors grounded in the source text.
 */
export function distillSourceDeterministic(source: KnowledgeSourceInput, maxEntries = 32): DistilledDraftEntry[] {
  const pages = splitIntoPages(source.text)
  if (pages.length === 0) return []

  const drafts: DistilledDraftEntry[] = []
  const seen = new Set<string>()
  const pushDraft = (entry: DistilledDraftEntry): void => {
    if (drafts.length >= maxEntries) return
    const key = `${entry.kind}|${normalizeTitleKey(entry.title)}`
    if (!normalizeTitleKey(entry.title) || seen.has(key)) return
    seen.add(key)
    drafts.push(entry)
  }

  const linkKeys = new Set((source.linkTexts || []).map(linkKeyOf).filter((k) => k.length >= 3))
  const namedAgain = namedAgainIn(source.text)
  const onNumberedPages = onNumberedPagesIn(source.text)
  const read: StatementPage[] = []
  for (const p of pages) {
    const placed = placedStatementsOf(
      p.text
        .split('\n')
        .map((l) => l.replace(/^\s*[•▪▸\-*]\s*/, '').trim())
        .filter((l) => l && !isLinkLine(l, linkKeys))
    )
    const lines = placed.map((s) => s.text)
    const pointsPage = isPointsPage(lines)
    read.push({ page: p.page, statements: lines, pointsPage })
    // Whether the source line before or after statement i (from the statement that starts it) is a definition
    const lineNextToIsDefinition = (i: number): boolean =>
      [-1, 1].some((step) => {
        let j = i + step
        while (j >= 0 && j < placed.length && !placed[j].startsLine) j += step
        return j >= 0 && j < placed.length && (DEFINITION_COLON_RE.test(lines[j]) || DEFINITION_VERB_RE.test(lines[j]))
      })

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (line.length < 8) continue

      // 1. Formulas
      const formula = isFormulaCandidate(line)
      if (formula) {
        const nextHint = lines[i + 1] && lines[i + 1].length > 15 && !isFormulaCandidate(lines[i + 1]) ? lines[i + 1] : ''
        pushDraft({
          kind: 'formula',
          title: cleanText(formula.title, 70),
          summary: cleanText(nextHint ? `${formula.expr} — ${nextHint}` : formula.expr, 220),
          detail: cleanText(formula.expr, 180),
          page: p.page,
          anchor: cleanText(line, 130)
        })
        continue
      }

      // 2. Worked examples
      const exMatch = line.match(EXAMPLE_CUE_RE)
      if (exMatch) {
        const rest = [exMatch[1], lines[i + 1], lines[i + 2]].filter(Boolean).join(' ')
        if (rest.length >= 25) {
          pushDraft({
            kind: 'worked-example',
            title: cleanText(exMatch[1] || `${source.title} Example`, 76),
            summary: cleanText(rest, 240),
            page: p.page,
            anchor: cleanText(line, 130)
          })
          continue
        }
      }

      // 3. Explicit definitions
      const defColon = line.match(DEFINITION_COLON_RE)
      const defVerb = !defColon ? line.match(DEFINITION_VERB_RE) : null
      const def: Pick<DefinitionStatement, 'term' | 'body' | 'form'> | null = defColon
        ? { term: defColon[1].trim(), body: defColon[2].trim(), form: 'label' }
        : defVerb
          ? { term: defVerb[1].trim(), body: defVerb[3].trim(), form: defVerb[2] === 'is the' || defVerb[2] === 'means' ? 'is' : 'defines' }
          : null
      if (def && !EXAM_CUE_RE.test(def.term) && !/^(note|figure|table|slide|page|step|source|http)/i.test(def.term)) {
        const { term, body } = def
        // A definition says something: a few words at least, not an address, not a title ("If
        // You're So Smart: The Narrative of Economic Expertise." is a book in a reading's notes),
        // and what it defines is a term, not a sentence's first words or a scrap
        if (
          term.split(/\s+/).length <= 7 &&
          body.length >= 18 &&
          hasDefinitionWords(body) &&
          !URL_RE.test(body) &&
          !isTitleCased(body) &&
          !whyNotATerm(
            {
              ...def,
              startsLine: placed[i].startsLine,
              inList: placed[i].startsLine && lineNextToIsDefinition(i),
              before: [lines[i - 1], lines[i - 2]].filter((s): s is string => Boolean(s))
            },
            namedAgain
          )
        ) {
          pushDraft({
            kind: 'definition',
            title: cleanText(term, 72),
            summary: cleanText(body, 240),
            page: p.page,
            anchor: cleanText(line, 130)
          })
          continue
        }
      }

      // 4. Exam / syllabus priority cues
      if (EXAM_CUE_RE.test(line) && line.length >= 20) {
        const ctx = [line, lines[i + 1] && lines[i + 1].length > 20 ? lines[i + 1] : ''].filter(Boolean).join(' ')
        pushDraft({
          kind: 'exam-topic',
          title: cleanText(line.replace(/^(?:learning objectives?|key takeaways?|exam topics?)\s*[:\-–]?\s*/i, '') || source.title, 76),
          summary: cleanText(ctx, 240),
          page: p.page,
          anchor: cleanText(line, 130)
        })
        continue
      }

      // 5. Core arguments / reading claims (humanities & social science), listed by their own first words: the
      // citation names the reading. A line the cues match that is no claim (a heading, a reference) is read on
      const claim = ARGUMENT_CUE_RE.test(line) && line.length >= 35 ? withoutListMark(line) : ''
      if (claim && !whyNotAStatement(claim, pointsPage)) {
        pushDraft({
          kind: 'argument',
          title: clipAtWord(claim, CLAIM_TITLE_MAX),
          summary: clipAtWord(claim, 260),
          page: p.page,
          anchor: cleanText(line, 130)
        })
        continue
      }

      // 6. Headed concept sections. A heading is not a sentence: a numbered line that ends like one
      // is a footnote ("5 One possible defense is …")
      const hMatch = line.match(HEADING_RE)
      if (hMatch && !SENTENCE_END_RE.test(line)) {
        const heading = (hMatch[1] || hMatch[3] || '').trim()
        const body = [lines[i + 1], lines[i + 2]].filter((x) => x && !HEADING_RE.test(x)).join(' ')
        if (heading.length >= 4 && body.length >= 30 && !whyNotAHeading(heading, hMatch[2], { namedAgain, onNumberedPages })) {
          pushDraft({
            kind: 'concept',
            title: cleanText(heading, 76),
            summary: cleanText(body, 260),
            page: p.page,
            anchor: cleanText(`${heading} ${lines[i + 1] || ''}`, 130)
          })
        }
      }
    }
  }

  // Nothing else found in a source of some length: the source's own idea, named by the source and saying its lead
  // statement (`lead-statement.ts`)
  const lead = drafts.length === 0 && read.reduce((n, p) => n + p.statements.join(' ').length, 0) >= 120 ? leadStatementOf(read) : null
  if (lead) {
    pushDraft({
      kind: 'concept',
      title: cleanText(source.title, 76),
      summary: clipAtWord(lead.text, 280),
      page: lead.page,
      anchor: cleanText(lead.text, 130)
    })
  }

  // Every anchor is a quote of the source: the cut and joined statements above are trimmed to the words it holds
  const sourceSquashed = squashed(source.text)
  return drafts.map((d) => ({ ...d, anchor: verbatimAnchor(sourceSquashed, d.anchor, 130) }))
}

const squash = (t: string): string => t.toLowerCase().replace(/\s+/g, ' ')

/**
 * The quote rule, for every model-written entry and question: an anchor counts only when its words
 * (12 characters or more, case and spacing aside) stand word for word in the source. `page` is the page it
 * is on when the source is paged, `at` its place in the source's squashed text.
 */
export function anchorPlace(sourceText: string, anchor: string | undefined): { found: boolean; page?: number; at: number } {
  const a = squash((anchor || '').trim())
  if (a.length < 12) return { found: false, at: -1 }
  const at = squash(sourceText).indexOf(a)
  if (at < 0) return { found: false, at: -1 }
  const pages = splitIntoPages(sourceText)
  return { found: true, at, ...(pages.length > 1 ? { page: pages.find((p) => squash(p.text).includes(a))?.page } : {}) }
}

/** The words of the source around an anchor: the passage a claim about the anchor is read against. */
export function passageAround(sourceText: string, anchor: string, radius = 320): string {
  const t = squash(sourceText)
  const at = t.indexOf(squash(anchor.trim()))
  return at < 0 ? '' : t.slice(Math.max(0, at - radius), at + anchor.length + radius)
}

/**
 * Verifies model-produced drafts against the real source text so hallucinated entries or fabricated
 * anchors never enter the Course Brain.
 */
export function verifyDistilledDrafts(
  source: KnowledgeSourceInput,
  drafts: DistilledDraftEntry[],
  o: { requireAnchor?: boolean } = {}
): DistilledDraftEntry[] {
  const sourceTokens = new Set(tokenizeForKnowledge(`${source.title} ${source.text}`))
  const normalizedSource = source.text.toLowerCase().replace(/\s+/g, ' ')
  const pages = o.requireAnchor ? splitIntoPages(source.text).map((p) => ({ page: p.page, text: p.text.toLowerCase().replace(/\s+/g, ' ') })) : []
  const out: DistilledDraftEntry[] = []

  for (const d of drafts) {
    if (!d || typeof d.title !== 'string' || typeof d.summary !== 'string') continue
    const title = cleanText(d.title, 84)
    const summary = cleanText(d.summary, 320)
    if (title.length < 3 || summary.length < 12) continue

    // If an anchor is supplied, verify at least a meaningful slice exists or shares >50% tokens with source
    const probeTokens = tokenizeForKnowledge(`${title} ${summary} ${d.anchor || ''}`)
    if (probeTokens.length === 0) continue
    let overlap = 0
    for (const t of probeTokens) if (sourceTokens.has(t)) overlap++
    const anchorOk =
      Boolean(d.anchor && d.anchor.trim().length >= 12 && normalizedSource.includes(d.anchor.trim().toLowerCase().replace(/\s+/g, ' ')))
    // A model's entry stays only when its anchor is a real passage of the source: shared words alone do not
    // make a model's statement true of the source, a rule-made one is cut from the source itself
    if (o.requireAnchor ? !anchorOk : !anchorOk && overlap / probeTokens.length < 0.45) continue

    out.push({
      kind: d.kind,
      title,
      summary,
      detail: d.detail ? cleanText(d.detail, 240) : undefined,
      // Where a model's anchor really is, not the page it says: the page is part of what a citation promises
      page: o.requireAnchor
        ? pages.length > 1
          ? pages.find((p) => p.text.includes(d.anchor!.trim().toLowerCase().replace(/\s+/g, ' ')))?.page
          : undefined
        : typeof d.page === 'number' && Number.isFinite(d.page) && d.page > 0 ? Math.floor(d.page) : undefined,
      anchor: verbatimAnchor(normalizedSource, d.anchor, 140),
      keywords: Array.isArray(d.keywords) ? d.keywords.slice(0, 12) : undefined
    })
  }
  return out
}

/** Infers high-level course DNA signals from the distilled knowledge entries (used by S3 Learner Profile). */
export function inferSubjectSignals(entries: KnowledgeEntry[]): string[] {
  if (entries.length === 0) return []
  const counts: Record<KnowledgeItemKind, number> = {
    concept: 0,
    formula: 0,
    definition: 0,
    argument: 0,
    'exam-topic': 0,
    'worked-example': 0
  }
  for (const e of entries) counts[e.kind] = (counts[e.kind] || 0) + 1

  const signals: string[] = []
  if (counts.formula + counts['worked-example'] >= Math.max(2, Math.floor(entries.length * 0.2))) {
    signals.push('quantitative')
  }
  if (counts.argument >= Math.max(2, Math.floor(entries.length * 0.15))) {
    signals.push('reading-heavy')
  }
  if (counts.definition >= Math.max(3, Math.floor(entries.length * 0.25))) {
    signals.push('terminology-heavy')
  }
  if (counts['exam-topic'] >= 2) {
    signals.push('exam-driven')
  }
  return signals
}

