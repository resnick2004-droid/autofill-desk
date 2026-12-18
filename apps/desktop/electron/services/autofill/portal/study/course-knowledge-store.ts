/**
 * Shared Course Brain (PLAN.md S1) — structured, source-cited local knowledge index per course.
 *
 * Distills cached course readings, slides, and syllabi into typed knowledge entries
 * (concepts, formulas, definitions, key arguments, exam topics, worked examples) plus
 * student-authored notes, persisted atomically under:
 *
 *   <baseDir>/course-knowledge/<courseKey>.json
 *
 * Serves BOTH halves of AutoFill Desk:
 *  - Study side: powers adaptive study timelines, active-recall drills, and weak-spot cheat sheets.
 *  - Automate side (flywheel): provides fast, local BM25 retrieval of clean, cited unit knowledge
 *    and student notes inside tight token budgets—with zero external vector DB or runtime deps.
 *
 * No `electron` import: callers pass `baseDir` so unit tests and offline evals run standalone.
 */
import { createHash } from 'crypto'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { courseSnapshotKey, type CourseSnapshotStore } from '../course/course-snapshot-store'
import { activityHandoutOf, RUBRIC_TITLE_RE, SYLLABUS_TITLE_RE } from '../course/course-select'
import type { CourseNode } from '../course/course-source'
import { writeJsonAtomic } from '../../storage/json-file'
import { hasDefinitionWords, isLinkLine, isTitleCased, linkKeyOf, SENTENCE_END_RE, statementsOf, URL_RE } from './knowledge-statements'

export { statementsOf }

const KNOWLEDGE_DIR = 'course-knowledge'
/**
 * Part of every source's hash, so a source distilled by an older distiller is distilled again.
 * 2: link lines are not knowledge; only teaching documents are read (2026-12-17).
 */
const DISTILLER_VERSION = 2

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
}

export interface CourseKnowledgeIndex {
  version: 1
  courseKey: string
  courseName: string
  /** Lightweight subject-character signals (e.g. 'quantitative', 'reading-heavy', 'memorization'). */
  subjectSignals: string[]
  sources: Record<string, KnowledgeSourceRecord>
  entries: KnowledgeEntry[]
  studentNotes: StudentKnowledgeNote[]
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

function sha1(value: string): string {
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

function uniqueKeywords(text: string, max = 14): string[] {
  const freq = new Map<string, number>()
  for (const t of tokenizeForKnowledge(text)) {
    freq.set(t, (freq.get(t) || 0) + 1)
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([tok]) => tok)
}

function normalizeTitleKey(title: string): string {
  return (title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function entryIdFor(courseKey: string, kind: KnowledgeItemKind, title: string): string {
  return `${kind}:${sha1(`${courseKey}|${kind}|${normalizeTitleKey(title)}`).slice(0, 12)}`
}

function cleanText(s: string, maxLen: number): string {
  const collapsed = (s || '').replace(/\s+/g, ' ').trim()
  if (collapsed.length <= maxLen) return collapsed
  return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`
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
const DEFINITION_VERB_RE = /^([A-Z][A-Za-z0-9\s\-/()]{2,48})\s+(?:is defined as|refers to|means|denotes|is the)\s+(.{18,280})$/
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
  for (const p of pages) {
    const lines = statementsOf(
      p.text
        .split('\n')
        .map((l) => l.replace(/^\s*[•▪▸\-*]\s*/, '').trim())
        .filter((l) => l && !isLinkLine(l, linkKeys))
    )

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
      const def = defColon || defVerb
      if (def && !EXAM_CUE_RE.test(def[1]) && !/^(note|figure|table|slide|page|step|source|http)/i.test(def[1])) {
        const term = def[1].trim()
        const body = def[2].trim()
        // A definition says something: a few words at least, not an address, not a title ("If
        // You're So Smart: The Narrative of Economic Expertise." is a book in a reading's notes)
        if (term.split(/\s+/).length <= 7 && body.length >= 18 && hasDefinitionWords(body) && !URL_RE.test(body) && !isTitleCased(body)) {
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

      // 5. Core arguments / reading claims (humanities & social science)
      if (ARGUMENT_CUE_RE.test(line) && line.length >= 35) {
        pushDraft({
          kind: 'argument',
          title: cleanText(`${source.title}: ${line.slice(0, 54)}`, 76),
          summary: cleanText(line, 260),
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
        if (heading.length >= 4 && body.length >= 30) {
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

  // Fallback: if the source has real prose but no headings/definitions matched, record a concise source-level concept
  const withoutLinkLines = (text: string): string =>
    text
      .split('\n')
      .filter((l) => !isLinkLine(l.trim(), linkKeys))
      .join('\n')
  if (drafts.length === 0 && withoutLinkLines(source.text).trim().length >= 120) {
    const firstPage = { page: pages[0].page, text: withoutLinkLines(pages[0].text) }
    const snippet = cleanText(firstPage.text, 280)
    pushDraft({
      kind: 'concept',
      title: cleanText(source.title, 76),
      summary: snippet,
      page: firstPage.page,
      anchor: cleanText(firstPage.text, 130)
    })
  }

  return drafts
}

/**
 * Verifies model-produced drafts against the real source text so hallucinated entries or fabricated
 * anchors never enter the Course Brain.
 */
export function verifyDistilledDrafts(
  source: KnowledgeSourceInput,
  drafts: DistilledDraftEntry[]
): DistilledDraftEntry[] {
  const sourceTokens = new Set(tokenizeForKnowledge(`${source.title} ${source.text}`))
  const normalizedSource = source.text.toLowerCase().replace(/\s+/g, ' ')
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
    if (!anchorOk && overlap / probeTokens.length < 0.45) continue

    out.push({
      kind: d.kind,
      title,
      summary,
      detail: d.detail ? cleanText(d.detail, 240) : undefined,
      page: typeof d.page === 'number' && Number.isFinite(d.page) && d.page > 0 ? Math.floor(d.page) : undefined,
      anchor: d.anchor ? cleanText(d.anchor, 140) : undefined,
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

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Local BM25 retrieval (zero vector DB, deterministic, fast)
// ─────────────────────────────────────────────────────────────────────────────────────────────

const BM25_K1 = 1.5
const BM25_B = 0.75

/**
 * Ranks Course Brain entries for a query using field-weighted BM25 + optional unit match and
 * student-starred boost. Also surfaces matching or unit-scoped student notes.
 */
export function queryCourseKnowledge(
  index: CourseKnowledgeIndex,
  options: KnowledgeQueryOptions
): KnowledgeQueryResult {
  const limit = Math.max(1, options.limit ?? 8)
  const minScore = options.minScore ?? 0.15
  const qTokens = [...new Set(tokenizeForKnowledge(options.query))]
  const kindFilter = options.kinds && options.kinds.length > 0 ? new Set(options.kinds) : null
  const wantUnitNorm = options.unitTitle ? normalizeTitleKey(options.unitTitle) : ''

  const candidates = index.entries.filter((e) => !kindFilter || kindFilter.has(e.kind))

  // Build weighted token bags per document
  const docs = candidates.map((entry) => {
    const titleToks = tokenizeForKnowledge(entry.title)
    const kwToks = entry.keywords.flatMap((k) => tokenizeForKnowledge(k))
    const bodyToks = tokenizeForKnowledge(`${entry.summary} ${entry.detail || ''} ${entry.unitTitle || ''}`)
    const tf = new Map<string, number>()
    for (const t of titleToks) tf.set(t, (tf.get(t) || 0) + 3)
    for (const t of kwToks) tf.set(t, (tf.get(t) || 0) + 2)
    for (const t of bodyToks) tf.set(t, (tf.get(t) || 0) + 1)
    let len = 0
    for (const v of tf.values()) len += v
    return { entry, tf, len }
  })

  const N = docs.length
  const avgLen = N > 0 ? docs.reduce((acc, d) => acc + d.len, 0) / N : 1

  // Document frequency per query term
  const df = new Map<string, number>()
  for (const term of qTokens) {
    let count = 0
    for (const d of docs) if (d.tf.has(term)) count++
    df.set(term, count)
  }

  const hits: KnowledgeHit[] = []
  for (const d of docs) {
    let score = 0
    const matchedTerms: string[] = []
    for (const term of qTokens) {
      const f = d.tf.get(term) || 0
      if (f <= 0) continue
      matchedTerms.push(term)
      const n = df.get(term) || 0
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5))
      const denom = f + BM25_K1 * (1 - BM25_B + BM25_B * (d.len / Math.max(1, avgLen)))
      score += idf * ((f * (BM25_K1 + 1)) / denom)
    }

    // Unit-affinity boost (crucial when grounding an assignment or exam inside a specific week/module)
    const unitMatch =
      (Boolean(options.unitId) && d.entry.unitId === options.unitId) ||
      (Boolean(wantUnitNorm) && normalizeTitleKey(d.entry.unitTitle || '') === wantUnitNorm)
    if (unitMatch) {
      score += qTokens.length === 0 ? 1.5 : 0.75
    }
    if (d.entry.starred && score > 0) {
      score *= 1.25
    }

    if (score >= minScore) {
      hits.push({ entry: d.entry, score: Number(score.toFixed(4)), matchedTerms })
    }
  }

  hits.sort((a, b) => b.score - a.score || b.entry.updatedAt - a.entry.updatedAt)

  // Match student notes (always prioritize pinned notes matching the unit or query terms)
  const studentNotes =
    options.includeStudentNotes === false
      ? []
      : index.studentNotes
          .filter((n) => {
            if (options.unitId && n.unitId === options.unitId) return true
            if (wantUnitNorm && normalizeTitleKey(n.unitTitle || '') === wantUnitNorm) return true
            if (qTokens.length === 0) return n.pinnedToAutomation
            const nToks = new Set(tokenizeForKnowledge(`${n.title} ${n.body}`))
            return qTokens.some((t) => nToks.has(t))
          })
          .sort((a, b) => Number(b.pinnedToAutomation) - Number(a.pinnedToAutomation) || b.updatedAt - a.updatedAt)

  return {
    hits: hits.slice(0, limit),
    studentNotes: studentNotes.slice(0, 6)
  }
}

/**
 * Formats retrieved Course Brain results into a clean, citation-preserving prompt block for either
 * Study sessions or Automate grounding, strictly respecting `maxChars`.
 */
export function formatKnowledgeContextBlock(result: KnowledgeQueryResult, maxChars = 6000): string {
  const sections: string[] = []
  let used = 0

  const appendBlock = (block: string): boolean => {
    const needed = block.length + (sections.length > 0 ? 2 : 0)
    if (used + needed > maxChars) return false
    sections.push(block)
    used += needed
    return true
  }

  if (result.studentNotes.length > 0) {
    appendBlock('### Student Course Notes (high priority)')
    for (const note of result.studentNotes) {
      const unitTag = note.unitTitle ? ` (${note.unitTitle})` : ''
      if (!appendBlock(`- **${note.title}**${unitTag}: ${note.body}`)) break
    }
  }

  if (result.hits.length > 0) {
    appendBlock('### Distilled Course Knowledge (source-cited)')
    for (const hit of result.hits) {
      const e = hit.entry
      const cites = e.citations
        .slice(0, 2)
        .map((c) => `${c.sourceTitle}${c.page ? ` p.${c.page}` : ''}`)
        .join('; ')
      const detail = e.detail && !e.summary.includes(e.detail) ? ` | ${e.detail}` : ''
      const line = `- [${e.kind}] **${e.title}**: ${e.summary}${detail}${cites ? ` [Source: ${cites}]` : ''}`
      if (!appendBlock(line)) break
    }
  }

  return sections.join('\n\n')
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Atomic disk store
// ─────────────────────────────────────────────────────────────────────────────────────────────

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function validIndex(v: unknown): v is CourseKnowledgeIndex {
  return (
    isObject(v) &&
    v.version === 1 &&
    typeof v.courseKey === 'string' &&
    typeof v.courseName === 'string' &&
    isObject(v.sources) &&
    Array.isArray(v.entries) &&
    Array.isArray(v.studentNotes)
  )
}

/** Node kinds that carry the course's own text to learn from: its documents and outside readings. */
const DOCUMENT_KINDS: ReadonlySet<string> = new Set(['file', 'link', 'other'])

/**
 * Whether a node of the course is something to study from: a document of the course (not a unit,
 * not an activity) that is not the syllabus, a rubric, or the handout of one of the course's
 * activities (portal/course/course-select.ts `activityHandoutOf`: "Final Project Instructions" is
 * the Final Project's, instructions for work, not teaching). The same lines Automate draws.
 */
export function isTeachingDocument(node: CourseNode, nodes: readonly CourseNode[]): boolean {
  if (node.hidden || !DOCUMENT_KINDS.has(node.kind)) return false
  const names = [node.title, node.fileName || ''].filter(Boolean)
  if (names.some((n) => SYLLABUS_TITLE_RE.test(n) || RUBRIC_TITLE_RE.test(n))) return false
  return !names.some((n) => activityHandoutOf(n, nodes))
}

export class CourseKnowledgeStore {
  private readonly root: string

  constructor(baseDir: string) {
    this.root = join(baseDir, KNOWLEDGE_DIR)
  }

  filePath(courseName: string): string {
    return join(this.root, `${courseSnapshotKey(courseName)}.json`)
  }

  load(courseName: string): CourseKnowledgeIndex | null {
    const file = this.filePath(courseName)
    try {
      if (!existsSync(file)) return null
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      return validIndex(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  loadOrCreate(courseName: string): CourseKnowledgeIndex {
    const existing = this.load(courseName)
    if (existing) return existing
    return {
      version: 1,
      courseKey: courseSnapshotKey(courseName),
      courseName: courseName.trim() || 'Course',
      subjectSignals: [],
      sources: {},
      entries: [],
      studentNotes: [],
      updatedAt: Date.now()
    }
  }

  save(index: CourseKnowledgeIndex): boolean {
    index.subjectSignals = inferSubjectSignals(index.entries)
    index.updatedAt = Date.now()
    return writeJsonAtomic(this.filePath(index.courseName), index, { pretty: true, dir: this.root })
  }

  listCourseFiles(): string[] {
    try {
      if (!existsSync(this.root)) return []
      return readdirSync(this.root)
        .filter((f) => f.endsWith('.json'))
        .map((f) => join(this.root, f))
    } catch {
      return []
    }
  }

  /**
   * Distills and indexes one source into the course's Knowledge Index.
   * Skips re-work when `contentHash` matches the already-indexed version (unless `force` is true).
   */
  async indexSource(
    courseName: string,
    source: KnowledgeSourceInput,
    opts?: { modelDistiller?: ModelDistillerFn; force?: boolean }
  ): Promise<{ indexed: boolean; addedEntries: number; index: CourseKnowledgeIndex }> {
    const index = this.loadOrCreate(courseName)
    const normalizedText = (source.text || '').trim()
    if (normalizedText.length < 40) {
      return { indexed: false, addedEntries: 0, index }
    }

    const contentHash = sha1(`${DISTILLER_VERSION}|${(source.linkTexts || []).join('\n')}|${normalizedText}`)
    const prev = index.sources[source.sourceId]
    if (!opts?.force && prev && prev.contentHash === contentHash) {
      return { indexed: false, addedEntries: 0, index }
    }

    // Remove stale citations from an older version of this same sourceId
    this.removeSourceCitations(index, source.sourceId)

    let drafts: DistilledDraftEntry[] = []
    if (opts?.modelDistiller) {
      try {
        const modelDrafts = await opts.modelDistiller(source)
        if (Array.isArray(modelDrafts) && modelDrafts.length > 0) {
          drafts = verifyDistilledDrafts(source, modelDrafts)
        }
      } catch {
        drafts = []
      }
    }
    if (drafts.length === 0) {
      drafts = distillSourceDeterministic(source)
    }

    const now = Date.now()
    let added = 0
    for (const d of drafts) {
      const id = entryIdFor(index.courseKey, d.kind, d.title)
      const citation: KnowledgeCitation = {
        sourceId: source.sourceId,
        sourceTitle: source.title,
        page: d.page,
        unitId: source.unitId,
        unitTitle: source.unitTitle,
        anchor: d.anchor
      }
      const existing = index.entries.find((e) => e.id === id)
      if (existing) {
        if (!existing.citations.some((c) => c.sourceId === citation.sourceId && c.page === citation.page)) {
          existing.citations.push(citation)
        }
        if (d.summary.length > existing.summary.length) existing.summary = d.summary
        if (d.detail && !existing.detail) existing.detail = d.detail
        existing.updatedAt = now
      } else {
        const kws =
          d.keywords && d.keywords.length > 0
            ? [...new Set(d.keywords.map((k) => k.toLowerCase().trim()).filter(Boolean))]
            : uniqueKeywords(`${d.title} ${d.summary} ${d.detail || ''}`)
        index.entries.push({
          id,
          kind: d.kind,
          title: d.title,
          summary: d.summary,
          detail: d.detail,
          unitId: source.unitId,
          unitTitle: source.unitTitle,
          keywords: kws,
          citations: [citation],
          updatedAt: now
        })
        added++
      }
    }

    const pages = splitIntoPages(normalizedText)
    index.sources[source.sourceId] = {
      sourceId: source.sourceId,
      title: source.title,
      unitId: source.unitId,
      unitTitle: source.unitTitle,
      contentHash,
      charCount: normalizedText.length,
      pageCount: pages.length > 1 ? pages.length : undefined,
      indexedAt: now
    }

    this.save(index)
    return { indexed: true, addedEntries: added, index }
  }

  /**
   * Hydrates the Course Brain directly from an already-cached `CourseSnapshotStore` tree & items
   * (zero network calls, zero extra scraping). Only the course's teaching documents are read
   * (`isTeachingDocument`); descriptions are not: a unit's description is its welcome and its
   * instructions, an activity's is its prompt.
   */
  async ingestFromCourseSnapshot(
    snapshotStore: CourseSnapshotStore,
    courseName: string,
    opts?: { modelDistiller?: ModelDistillerFn; force?: boolean }
  ): Promise<{ sourcesIndexed: number; addedEntries: number; index: CourseKnowledgeIndex | null }> {
    const tree = snapshotStore.loadTree(courseName)
    if (!tree) return { sourcesIndexed: 0, addedEntries: 0, index: this.load(courseName) }

    const byId = new Map<string, CourseNode>(tree.nodes.map((n) => [n.id, n]))
    const parentModuleOf = (node: CourseNode): CourseNode | null => {
      let cur: CourseNode | undefined = node
      const guard = new Set<string>()
      while (cur && cur.parentId && !guard.has(cur.id)) {
        guard.add(cur.id)
        const parent = byId.get(cur.parentId)
        if (!parent) break
        if (parent.kind === 'module') return parent
        cur = parent
      }
      return null
    }

    let sourcesIndexed = 0
    let addedEntries = 0
    let latest: CourseKnowledgeIndex = this.loadOrCreate(tree.courseName || courseName)

    const teaching = new Set<string>()
    for (const node of tree.nodes) {
      if (!isTeachingDocument(node, tree.nodes)) continue
      teaching.add(node.id)
      const saved = snapshotStore.loadItem(courseName, node.id)
      if (!saved || (saved.doc.quality !== 'text' && saved.doc.quality !== 'scanned') || saved.doc.text.trim().length < 40) continue
      const unit = parentModuleOf(node)
      const res = await this.indexSource(
        tree.courseName || courseName,
        {
          sourceId: node.id,
          title: node.title,
          text: saved.doc.text.trim(),
          unitId: unit?.id,
          unitTitle: unit?.title,
          ...(saved.doc.links?.length ? { linkTexts: saved.doc.links.map((l) => l.text) } : {})
        },
        opts
      )
      latest = res.index
      if (res.indexed) {
        sourcesIndexed++
        addedEntries += res.addedEntries
      }
    }

    // What is not one of the course's teaching documents (any more) leaves the index: what an older
    // read counted as material (a discussion's prompt, a unit's welcome), or what the course dropped
    const stale = Object.keys(latest.sources).filter((id) => !teaching.has(id))
    if (stale.length > 0) {
      for (const id of stale) {
        this.removeSourceCitations(latest, id)
        delete latest.sources[id]
      }
      this.save(latest)
    }

    return { sourcesIndexed, addedEntries, index: latest }
  }

  /** Adds or updates a student-authored note (used by Study UI and fed back into Automate). */
  upsertStudentNote(
    courseName: string,
    note: { id?: string; title: string; body: string; unitId?: string; unitTitle?: string; pinnedToAutomation?: boolean }
  ): StudentKnowledgeNote {
    const index = this.loadOrCreate(courseName)
    const now = Date.now()
    const id = note.id || `note:${sha1(`${index.courseKey}|${note.title}|${now}`).slice(0, 12)}`
    const record: StudentKnowledgeNote = {
      id,
      title: cleanText(note.title || 'Study Note', 90),
      body: (note.body || '').trim().slice(0, 2000),
      unitId: note.unitId,
      unitTitle: note.unitTitle,
      pinnedToAutomation: note.pinnedToAutomation !== false,
      updatedAt: now
    }
    const existingIdx = index.studentNotes.findIndex((n) => n.id === id)
    if (existingIdx >= 0) index.studentNotes[existingIdx] = record
    else index.studentNotes.push(record)
    this.save(index)
    return record
  }

  deleteStudentNote(courseName: string, noteId: string): boolean {
    const index = this.load(courseName)
    if (!index) return false
    const before = index.studentNotes.length
    index.studentNotes = index.studentNotes.filter((n) => n.id !== noteId)
    if (index.studentNotes.length === before) return false
    this.save(index)
    return true
  }

  toggleStar(courseName: string, entryId: string, starred?: boolean): KnowledgeEntry | null {
    const index = this.load(courseName)
    if (!index) return null
    const entry = index.entries.find((e) => e.id === entryId)
    if (!entry) return null
    entry.starred = starred === undefined ? !entry.starred : starred
    entry.updatedAt = Date.now()
    this.save(index)
    return entry
  }

  query(courseName: string, options: KnowledgeQueryOptions): KnowledgeQueryResult {
    const index = this.load(courseName)
    if (!index) return { hits: [], studentNotes: [] }
    return queryCourseKnowledge(index, options)
  }

  /**
   * Takes a source's citations out, and the entries left with none. An entry the student starred is
   * the student's and stays as it is, citations and all: a source read again or dropped from the
   * index (a newer distiller, no longer a teaching document) never takes a star away. Read again, a
   * source's same entry is found by its id and the star stays on it.
   */
  private removeSourceCitations(index: CourseKnowledgeIndex, sourceId: string): void {
    const kept: KnowledgeEntry[] = []
    for (const e of index.entries) {
      if (e.starred) {
        kept.push(e)
        continue
      }
      e.citations = e.citations.filter((c) => c.sourceId !== sourceId)
      if (e.citations.length > 0) kept.push(e)
    }
    index.entries = kept
  }
}

