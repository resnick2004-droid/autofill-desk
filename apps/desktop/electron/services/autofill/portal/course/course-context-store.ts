import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { basename, join } from 'path'
import { app } from 'electron'
import { extractTextFromFile } from '../documents/document-extractor'
import { orderCourseSpanSnippets } from './course-span'
import { isPortalReminderAddress, isPortalStoredFile } from './connectors/portal-addresses'

export type CourseContextSourceKind =
  | 'rubric'
  | 'reading'
  | 'slides'
  | 'syllabus'
  | 'local-file'
  | 'transcript'

export interface CourseContextSnippet {
  id: string
  courseKey: string
  courseName: string
  title: string
  sourceKind: CourseContextSourceKind
  sourceUrl?: string
  localPath?: string
  excerpt: string
  keywords: string[]
  fetchedAt: number
}

/** LMS calendar / event / submission-folder URLs: reminders and dropboxes, never reading material. */
const STUB_SOURCE_URL_RE = /\/(?:calendar|events?)\b|[?&]event_?id=/i
// "Due Dec 12 …" / "Due: 12/15" entries are calendar/to-do widgets pointing at a due item, not material
const STUB_SOURCE_TITLE_RE =
  /\b(view\s*event|upcoming\s*event|due\s*date)\b|^\s*due\s*[:\-]?\s*(?:on\s+)?(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}|\d{1,2}\/\d{1,2}|today|tomorrow)\b/i
const FILE_SOURCE_URL_RE = /\.(pdf|docx|pptx|txt|md|rtf|csv)(?:$|[?#])|\/(?:files\/\d+|attachments?\/|download\b)/i

/**
 * True for cached snippets too thin to count as course material: calendar/event/dropbox stubs
 * and fragments under the substance floors (HTML pages < 260 chars, files < 100, transcripts < 120).
 * Older builds cached such stubs; they must never satisfy grounding or reach the prompt.
 * Student-provided local files are always kept.
 */
const FUNCTION_WORDS = new Set([
  'the', 'and', 'of', 'to', 'in', 'a', 'is', 'for', 'on', 'that', 'with', 'as', 'by', 'are', 'be', 'this',
  'it', 'or', 'from', 'at', 'an', 'was', 'not', 'their', 'which', 'have', 'will', 'you', 'your',
  // a few common Romance/Germanic function words so non-English readings are not flagged
  'de', 'la', 'el', 'en', 'y', 'que', 'los', 'las', 'le', 'les', 'et', 'des', 'du', 'der', 'die', 'und', 'das'
])

/**
 * True when extracted text is glyph-code noise rather than language — e.g. a PDF whose fonts lack a
 * Unicode map, so "the" comes out as "F>A". Language-level statistics, no site knowledge. Requires
 * 2 of 3 signals so formula-heavy or unusual (but real) text isn't flagged:
 *  - function words (2+ letters) are < 4% of words   (real prose: ~10-45%)
 *  - vowels are < 28% of letters                     (EN/ES/FR/DE prose: ~35-47%)
 *  - punctuation/symbols are > 15% of characters     (prose: ~3-8%)
 */
export function looksLikeGarbledText(text: string): boolean {
  const sample = (text || '').slice(0, 20000)
  const tokens = (sample.toLowerCase().match(/[a-z\u00e0-\u00ff]+/g) || []).filter((t) => t.length >= 2)
  if (tokens.length < 150) return false
  let fw = 0
  for (const t of tokens) if (FUNCTION_WORDS.has(t)) fw++
  const letters = sample.match(/[a-z\u00e0-\u00ff]/gi) || []
  const vowels = sample.match(/[aeiou\u00e0-\u00e6\u00e8-\u00ef\u00f2-\u00f6\u00f9-\u00fc]/gi) || []
  const symbols = sample.match(/[!"#$%&'()*+,\-./:;<=>?@[\]^_`{|}~\\]/g) || []
  const signals = [
    fw / tokens.length < 0.04,
    letters.length > 0 && vowels.length / letters.length < 0.28,
    symbols.length / Math.max(1, sample.length) > 0.15
  ].filter(Boolean).length
  return signals >= 2
}

/** Toolbar text of a PDF viewer shell (pdf.js etc.), which is never the document's content. */
const PDF_VIEWER_CHROME_REGEX =
  /pdf\.js viewer|\bthumbnails\b[\s\S]{0,80}\bdocument outline\b|\bhighlight all\b[\s\S]{0,80}\bmatch case\b/i

export function looksLikeViewerChrome(text: string): boolean {
  return PDF_VIEWER_CHROME_REGEX.test(text.slice(0, 1500)) && text.length < 4000
}

export function isLowSubstanceSnippet(
  s: Pick<CourseContextSnippet, 'title' | 'sourceKind' | 'sourceUrl' | 'excerpt'>
): boolean {
  if (s.sourceKind === 'local-file') return false
  const url = s.sourceUrl || ''
  const len = (s.excerpt || '').trim().length
  if (looksLikeGarbledText(s.excerpt || '') || looksLikeViewerChrome(s.excerpt || '')) return true
  if (url && (FILE_SOURCE_URL_RE.test(url) || isPortalStoredFile(url))) return len < 100
  if (url && (STUB_SOURCE_URL_RE.test(url) || isPortalReminderAddress(url))) return true
  if (STUB_SOURCE_TITLE_RE.test(s.title || '')) return true
  if (s.sourceKind === 'transcript') return len < 120
  return len < 260
}

export interface UpsertCourseSnippetInput {
  id?: string
  courseName: string
  title: string
  sourceKind: CourseContextSourceKind
  sourceUrl?: string
  localPath?: string
  excerpt: string
  keywords?: string[]
  fetchedAt?: number
}

export interface RetrieveContextOptions {
  /** Minimum score threshold required to include a snippet */
  minScore?: number
  /** When true, require actual lexical/keyword overlap (prevents rubric/file bonus alone from matching unrelated tasks) */
  requireLexicalMatch?: boolean
  /** Saved sources that are not offered at all (e.g. material of a unit other than the one the assignment names) */
  skip?: (snippet: CourseContextSnippet) => boolean
}

export interface RetrievedCourseContext {
  block: string
  sources: Array<{ title: string; sourceKind: string }>
}

interface CourseContextFile {
  version: 1
  snippets: CourseContextSnippet[]
}

const MAX_SNIPPETS_PER_COURSE = 25
/**
 * The most of one source that is saved: the document readers' own limit (reactive-grounding.ts reads
 * up to 60,000 characters of a document), so a deck or reading is saved as it was read, not cut a
 * second time. It was 14,000 when the writer's whole course block was 8,500.
 */
const MAX_EXCERPT_CHARS = 60_000
const MAX_KEYWORDS_PER_SNIPPET = 40

const VALID_SOURCE_KINDS = new Set<CourseContextSourceKind>([
  'rubric',
  'reading',
  'slides',
  'syllabus',
  'local-file',
  'transcript'
])

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'that',
  'this',
  'with',
  'from',
  'your',
  'have',
  'will',
  'are',
  'was',
  'were',
  'been',
  'being',
  'has',
  'had',
  'not',
  'but',
  'you',
  'all',
  'can',
  'her',
  'his',
  'she',
  'our',
  'out',
  'use',
  'using',
  'used',
  'one',
  'two',
  'also',
  'into',
  'more',
  'than',
  'then',
  'them',
  'they',
  'their',
  'there',
  'these',
  'those',
  'what',
  'when',
  'where',
  'which',
  'while',
  'who',
  'why',
  'how',
  'each',
  'other',
  'some',
  'such',
  'only',
  'about',
  'after',
  'before',
  'between',
  'through',
  'during',
  'above',
  'below',
  'under',
  'over',
  'again',
  'further',
  'once',
  'here',
  'both',
  'most',
  'very',
  'just',
  'should',
  'would',
  'could',
  'must',
  'may',
  'might',
  'does',
  'did',
  'doing',
  'done',
  'make',
  'made',
  'many',
  'much',
  'well',
  'like',
  'same',
  'different',
  'new',
  'first',
  'second',
  'third',
  'last',
  'next',
  'please',
  'submit',
  'submission',
  'assignment',
  'course',
  'class',
  'student',
  'students',
  'points',
  'grade',
  'due',
  'date',
  'page',
  'file',
  'click',
  'link',
  'open',
  'view',
  'download',
  'complete',
  'answer',
  'question',
  'questions',
  'write',
  'response'
])

export function normalizeCourseKey(courseName: string): string {
  return (courseName || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function courseKeysMatch(a: string, b: string): boolean {
  if (!a || !b) return false
  if (a === b) return true
  if (a.length >= 5 && b.startsWith(`${a} `)) return true
  if (b.length >= 5 && a.startsWith(`${b} `)) return true
  return false
}

function normalizeDedupUrl(url: string): string {
  return url.trim().split('#')[0].replace(/\/+$/, '').toLowerCase()
}

function normalizeDedupTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractUnitPhrases(text: string): string[] {
  const out = new Set<string>()
  const regex = /\b(week|module|unit|lesson|chapter|ch\.?|section|session|part)\s*#?\s*(\d{1,2})\b/gi
  let m: RegExpExecArray | null
  while ((m = regex.exec(text)) !== null) {
    const label = m[1].toLowerCase().startsWith('ch') ? 'chapter' : m[1].toLowerCase()
    out.add(`${label} ${m[2]}`)
  }
  return [...out]
}

function tokenizeText(text: string): string[] {
  const lower = (text || '').toLowerCase()
  const words = lower.split(/[^a-z0-9]+/).filter((w) => {
    if (w.length < 3) return false
    if (/^\d+$/.test(w)) return false
    return !STOPWORDS.has(w)
  })
  return words
}

function extractTopKeywords(title: string, excerpt: string, extra?: string[]): string[] {
  const freq = new Map<string, number>()

  for (const phrase of extractUnitPhrases(`${title} ${excerpt.slice(0, 4000)}`)) {
    freq.set(phrase, (freq.get(phrase) ?? 0) + 6)
  }

  for (const w of tokenizeText(title)) {
    freq.set(w, (freq.get(w) ?? 0) + 5)
  }

  if (extra) {
    for (const raw of extra) {
      const clean = raw.trim().toLowerCase()
      if (clean.length >= 2) {
        freq.set(clean, (freq.get(clean) ?? 0) + 4)
      }
    }
  }

  // Scan excerpt for high-signal recurring terms (capped to first 10k chars for speed)
  for (const w of tokenizeText(excerpt.slice(0, 10_000))) {
    freq.set(w, (freq.get(w) ?? 0) + 1)
  }

  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_KEYWORDS_PER_SNIPPET)
    .map(([term]) => term)
}

function sanitizePromptExcerpt(text: string): string {
  return text.replace(/<\/?course_materials\b[^>]*>/gi, '').trim()
}

function truncateCleanly(text: string, limit: number): string {
  if (text.length <= limit) return text
  const slice = text.slice(0, limit)
  const lastBreak = Math.max(slice.lastIndexOf('\n\n'), slice.lastIndexOf('. '))
  if (lastBreak > limit * 0.65) {
    return `${slice.slice(0, lastBreak + 1).trimEnd()}\n[...]`
  }
  return `${slice.trimEnd()} [...]`
}

/**
 * Lazy per-course local grounding store (`course-context.json`).
 * Persists only materials pulled on-demand for specific assignments (rubrics, readings,
 * slides, transcripts, or user-dropped local files) — never populated by bulk crawling.
 */
export class CourseContextStore {
  private data: CourseContextFile | null = null

  /**
   * `filePath: null` keeps everything in memory (benchmark replays must never touch the student's
   * saved course material); omitted = the app's `course-context.json`.
   */
  constructor(private readonly options: { filePath?: string | null } = {}) {}

  private getFilePath(): string | null {
    if (this.options.filePath !== undefined) return this.options.filePath
    return join(app.getPath('userData'), 'course-context.json')
  }

  private load(): CourseContextFile {
    if (this.data) return this.data
    try {
      const filePath = this.getFilePath()
      if (!filePath) {
        this.data = { version: 1, snippets: [] }
        return this.data
      }
      if (existsSync(filePath)) {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<CourseContextFile>
        if (parsed && Array.isArray(parsed.snippets)) {
          this.data = {
            version: 1,
            snippets: parsed.snippets.filter(
              (s) =>
                s &&
                typeof s.id === 'string' &&
                typeof s.courseKey === 'string' &&
                typeof s.title === 'string' &&
                typeof s.excerpt === 'string'
            )
          }
          return this.data
        }
      }
    } catch (error) {
      console.warn('[CourseContext] Unreadable course-context.json, starting fresh:', error)
    }
    this.data = { version: 1, snippets: [] }
    return this.data
  }

  private persist(): void {
    if (!this.data) return
    const filePath = this.getFilePath()
    if (!filePath) return
    const tmpPath = `${filePath}.tmp`
    try {
      writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 })
      renameSync(tmpPath, filePath)
    } catch (error) {
      console.error('[CourseContext] Failed to persist course-context.json:', error)
    }
  }

  normalizeCourseKey(courseName: string): string {
    return normalizeCourseKey(courseName)
  }

  upsertSnippet(input: UpsertCourseSnippetInput): CourseContextSnippet {
    const file = this.load()
    const courseName = (input.courseName || 'General').trim().slice(0, 80) || 'General'
    const courseKey = normalizeCourseKey(courseName) || 'general'
    const title = (input.title || 'Course Material').trim().slice(0, 140) || 'Course Material'
    const sourceKind: CourseContextSourceKind = VALID_SOURCE_KINDS.has(input.sourceKind)
      ? input.sourceKind
      : 'reading'
    const sourceUrl = input.sourceUrl?.trim() || undefined
    const localPath = input.localPath?.trim() || undefined
    const excerpt = input.excerpt.trim().slice(0, MAX_EXCERPT_CHARS)
    const fetchedAt = typeof input.fetchedAt === 'number' ? input.fetchedAt : Date.now()
    const keywords = extractTopKeywords(title, excerpt, input.keywords)

    const targetIdentity = sourceUrl
      ? `url:${normalizeDedupUrl(sourceUrl)}`
      : localPath
        ? `path:${localPath}`
        : `title:${normalizeDedupTitle(title)}`

    const existing = file.snippets.find((s) => {
      if (s.courseKey !== courseKey) return false
      const existingIdentity = s.sourceUrl
        ? `url:${normalizeDedupUrl(s.sourceUrl)}`
        : s.localPath
          ? `path:${s.localPath}`
          : `title:${normalizeDedupTitle(s.title)}`
      return existingIdentity === targetIdentity
    })

    if (existing) {
      existing.courseName = courseName
      existing.title = title
      existing.sourceKind = sourceKind
      existing.sourceUrl = sourceUrl
      existing.localPath = localPath
      existing.excerpt = excerpt
      existing.keywords = keywords
      existing.fetchedAt = fetchedAt
      this.persist()
      return { ...existing, keywords: [...existing.keywords] }
    }

    const created: CourseContextSnippet = {
      id: input.id || `ctx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      courseKey,
      courseName,
      title,
      sourceKind,
      sourceUrl,
      localPath,
      excerpt,
      keywords,
      fetchedAt
    }

    file.snippets.push(created)

    // Enforce per-course cap (25 snippets): evict oldest non-rubric/non-local-file entries first
    const courseSnippets = file.snippets.filter((s) => s.courseKey === courseKey)
    if (courseSnippets.length > MAX_SNIPPETS_PER_COURSE) {
      const sortedForEviction = [...courseSnippets].sort((a, b) => {
        const aProtected = a.sourceKind === 'rubric' || a.sourceKind === 'local-file' ? 1 : 0
        const bProtected = b.sourceKind === 'rubric' || b.sourceKind === 'local-file' ? 1 : 0
        if (aProtected !== bProtected) return aProtected - bProtected
        return a.fetchedAt - b.fetchedAt
      })
      const removeCount = courseSnippets.length - MAX_SNIPPETS_PER_COURSE
      const evictIds = new Set(sortedForEviction.slice(0, removeCount).map((s) => s.id))
      file.snippets = file.snippets.filter((s) => !evictIds.has(s.id))
    }

    this.persist()
    return { ...created, keywords: [...created.keywords] }
  }

  ingestLocalFile(
    courseName: string,
    filePath: string,
    titleOverride?: string
  ): CourseContextSnippet | null {
    const extracted = extractTextFromFile(filePath)
    if (!extracted.text || extracted.text.trim().length < 20) {
      return null
    }
    const title = titleOverride?.trim() || basename(filePath) || 'Local Course File'
    return this.upsertSnippet({
      courseName,
      title,
      sourceKind: 'local-file',
      localPath: filePath,
      excerpt: extracted.text
    })
  }

  listForCourse(courseName: string): CourseContextSnippet[] {
    const key = normalizeCourseKey(courseName)
    if (!key) return []
    return this.load()
      .snippets.filter((s) => courseKeysMatch(s.courseKey, key))
      .sort((a, b) => b.fetchedAt - a.fetchedAt)
      .map((s) => ({ ...s, keywords: [...s.keywords] }))
  }

  findBySourceUrl(courseName: string, sourceUrl: string): CourseContextSnippet | undefined {
    const key = normalizeCourseKey(courseName)
    const normUrl = normalizeDedupUrl(sourceUrl)
    if (!key || !normUrl) return undefined
    const found = this.load().snippets.find(
      (s) =>
        courseKeysMatch(s.courseKey, key) &&
        s.sourceUrl &&
        normalizeDedupUrl(s.sourceUrl) === normUrl
    )
    return found ? { ...found, keywords: [...found.keywords] } : undefined
  }

  /** Deletes this course's calendar stubs / sub-floor fragments (e.g. cached by older builds). Returns count removed. */
  pruneLowSubstanceSnippets(courseName: string): number {
    const key = normalizeCourseKey(courseName)
    if (!key) return 0
    const file = this.load()
    const before = file.snippets.length
    file.snippets = file.snippets.filter(
      (s) => !(courseKeysMatch(s.courseKey, key) && isLowSubstanceSnippet(s))
    )
    const removed = before - file.snippets.length
    if (removed > 0) this.persist()
    return removed
  }

  removeSnippet(id: string): boolean {
    const file = this.load()
    const before = file.snippets.length
    file.snippets = file.snippets.filter((s) => s.id !== id)
    if (file.snippets.length === before) return false
    this.persist()
    return true
  }

  clear(): void {
    this.data = { version: 1, snippets: [] }
    this.persist()
  }

  retrieveRelevantContext(
    courseName: string,
    queryText: string,
    maxChars = 7500,
    options?: RetrieveContextOptions
  ): RetrievedCourseContext {
    const candidates = this.listForCourse(courseName).filter((s) => !isLowSubstanceSnippet(s) && !options?.skip?.(s))
    if (candidates.length === 0) {
      return { block: '', sources: [] }
    }

    const queryTokens = tokenizeText(queryText)
    const queryTermWeights = new Map<string, number>()
    for (const token of queryTokens) {
      queryTermWeights.set(token, Math.min(3, (queryTermWeights.get(token) ?? 0) + 1))
    }
    const queryUnitPhrases = extractUnitPhrases(queryText)

    const scored = candidates.map((snippet) => {
      const titleLower = snippet.title.toLowerCase()
      const excerptLower = snippet.excerpt.toLowerCase()
      const keywordSet = new Set(snippet.keywords.map((k) => k.toLowerCase()))

      let lexicalScore = 0

      // High-signal structural unit match (e.g., "week 4", "module 3", "chapter 5")
      for (const phrase of queryUnitPhrases) {
        if (titleLower.includes(phrase) || keywordSet.has(phrase)) {
          lexicalScore += 6
        } else if (excerptLower.includes(phrase)) {
          lexicalScore += 3
        }
      }

      // Keyword & TF overlap
      const excerptWordFreq = new Map<string, number>()
      if (queryTermWeights.size > 0) {
        for (const w of tokenizeText(excerptLower.slice(0, 8000))) {
          if (queryTermWeights.has(w)) {
            excerptWordFreq.set(w, (excerptWordFreq.get(w) ?? 0) + 1)
          }
        }
      }

      for (const [term, qWeight] of queryTermWeights.entries()) {
        if (titleLower.includes(term)) {
          lexicalScore += 2.5 * qWeight
        }
        if (keywordSet.has(term)) {
          lexicalScore += 1.8 * Math.min(qWeight, 2)
        }
        const tf = excerptWordFreq.get(term) ?? 0
        if (tf > 0) {
          lexicalScore += Math.min(tf, 4) * 0.55 * Math.min(qWeight, 2)
        }
      }

      // Source-kind priority bonus: rubrics and student-provided local files are highest value
      const kindBonus =
        snippet.sourceKind === 'rubric'
          ? 4.0
          : snippet.sourceKind === 'local-file'
            ? 2.5
            : snippet.sourceKind === 'syllabus'
              ? 1.0
              : 0

      const totalScore = lexicalScore + kindBonus
      return { snippet, lexicalScore, totalScore }
    })

    const minScore = options?.minScore ?? 1.0
    const requireLexical = options?.requireLexicalMatch ?? false

    const eligible = scored
      .filter((entry) => {
        if (requireLexical && entry.lexicalScore <= 0) return false
        return entry.totalScore >= minScore
      })
      .sort((a, b) => b.totalScore - a.totalScore || b.snippet.fetchedAt - a.snippet.fetchedAt)

    if (eligible.length === 0) {
      return { block: '', sources: [] }
    }

    // Pick up to 4 highest-scoring snippets, allocating fair budget slices
    return this.formatContextBlock(
      courseName,
      eligible.slice(0, 4).map((e) => e.snippet),
      maxChars
    )
  }

  /**
   * Reference context for a prompt about the whole course: lecture/reading sources spread across the
   * term first, then the syllabus; to-do lists and instructions left out (portal/course/course-span.ts).
   */
  retrieveCourseSpanContext(courseName: string, maxChars = 8500, maxSources = 6): RetrievedCourseContext {
    const candidates = this.listForCourse(courseName).filter((s) => !isLowSubstanceSnippet(s))
    // Even budget per source: a long slide deck must not crowd out the other weeks
    return this.formatContextBlock(courseName, orderCourseSpanSnippets(candidates, maxSources), maxChars, true)
  }

  /** Formats sources chosen elsewhere (relevance-ranker.ts) in the given order. */
  contextFromSnippets(
    courseName: string,
    selected: CourseContextSnippet[],
    maxChars = 8500,
    evenSplit = false
  ): RetrievedCourseContext {
    return this.formatContextBlock(courseName, selected, maxChars, evenSplit)
  }

  private formatContextBlock(
    courseName: string,
    selected: CourseContextSnippet[],
    maxChars: number,
    evenSplit = false
  ): RetrievedCourseContext {
    if (selected.length === 0) return { block: '', sources: [] }
    const header = `<course_materials course="${courseName.replace(/"/g, "'")}">\n`
    const footer = `\n</course_materials>`
    const availableChars = Math.max(400, maxChars - header.length - footer.length)
    const parts: string[] = []
    const sources: Array<{ title: string; sourceKind: string }> = []
    let remaining = availableChars

    for (let i = 0; i < selected.length; i++) {
      if (remaining < 180) break
      const snippet = selected[i]
      const cleanBody = sanitizePromptExcerpt(snippet.excerpt)
      if (!cleanBody) continue

      const sectionHeader = `[Source ${parts.length + 1} | ${snippet.sourceKind}] ${snippet.title}\n`
      const slotsLeft = selected.length - i
      const fairShare = Math.floor((remaining - sectionHeader.length - 8) / slotsLeft)
      // Give the #1 snippet a generous share if others are shorter, capped at remaining budget
      const budgetForThis =
        slotsLeft === 1
          ? remaining - sectionHeader.length
          : evenSplit
            ? fairShare
            : Math.min(remaining - sectionHeader.length - 200, Math.max(fairShare, Math.floor(availableChars * 0.45)))

      if (budgetForThis < 120) break
      const body = truncateCleanly(cleanBody, budgetForThis)
      const chunk = `${sectionHeader}${body}`
      parts.push(chunk)
      sources.push({ title: snippet.title, sourceKind: snippet.sourceKind })
      remaining -= chunk.length + 2
    }

    if (parts.length === 0) {
      return { block: '', sources: [] }
    }

    return {
      block: `${header}${parts.join('\n\n')}${footer}`,
      sources
    }
  }
}
