import { createHash } from 'crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { Type, type Schema } from '@google/genai'
import type { PortalDeliverableSummary } from '@copilot/shared'
import { parseSolverJsonWithRepair } from '../../calc-engine'
import { generateStructuredJson, type LlmJsonRequest } from '../../llm-router'
import { isMockSolverEnabled } from '../../mock-solver'
import { withRateLimitPause } from '../../rate-limit'
import { loadStoredBlueprint, type DeliverableBlueprint } from './deliverable-engine'
import { checkDeliverableFormat, type FieldCheck, type FormatFileCheck } from './file-format-check'
import { extractStatedFormat, type StatedFormat } from './stated-format'

/**
 * Spec coverage (roadmap M2, scorecard stage "Write"): does the deliverable address every
 * requirement of the instructor's own instructions / rubric?
 *
 *  1. Find the spec — pure scoring over the course material grounding already read (instructions,
 *     guidelines, rubric, assignment sheet) plus the assignment page itself. Universal title/kind
 *     signals only; no per-site or per-course rules.
 *  2. Extract the requirement list — ONE structured model call, cached by a hash of the spec text.
 *     Logistics ("submit in the LMS", "email the instructor") become student steps, not content.
 *  3. Steer generation — the content/format items go into the deliverable prompt as a checklist.
 *  4. Check coverage after writing — deterministic key-term overlap (+ slide/word/source counts),
 *     then at most ONE batched model judge call for the items the deterministic pass can't decide.
 *  5. Surface it — `.coverage.json` beside the files, a log line, and a step for the student.
 *
 * Model budget per deliverable: 0–1 extraction call (0 on a cache hit) + 0–1 judge call. Every
 * model call pauses and resumes on rate limits; any failure degrades to "skipped", never fails the
 * task. No electron import: the caller passes the cache directory (app userData).
 */

// ── Types ───────────────────────────────────────────────────────────────────────────────────────

export type RequirementKind = 'content' | 'format' | 'logistics'

export interface SpecRequirement {
  id: string
  text: string
  kind: RequirementKind
}

export interface SpecSourceCandidate {
  title: string
  sourceKind: string
  excerpt: string
}

export interface SpecSource {
  title: string
  sourceKind: string
  text: string
  score: number
}

export interface SpecSelection {
  /** Instruction documents first, then the assignment page (if it has substance). */
  sources: SpecSource[]
  specText: string
  /** Cache key: hash of the normalized spec text + extraction prompt version. */
  hash: string
}

export interface SpecPlan {
  selection: SpecSelection
  /** All extracted requirements (content, format and logistics). */
  requirements: SpecRequirement[]
  /** `<assignment_requirements>` prompt block for the deliverable writer ('' if none). */
  checklistBlock: string
  fromCache: boolean
  /**
   * The typed format the list's format lines state (stated-format.ts), read only when the caller
   * asks (`readStatedFormat`) and the list has format lines. Absent/null = nothing stated.
   */
  statedFormat?: StatedFormat | null
}

export type CoverageStatus = 'covered' | 'partial' | 'missing'

export interface CoverageItem {
  id: string
  text: string
  kind: Exclude<RequirementKind, 'logistics'>
  status: CoverageStatus
  /** Where in the deliverable it is addressed (e.g. `Slide 4 "Policy options"`). */
  where?: string
  /**
   * 'rule' = deterministic decision, 'judge' = model judge decision, 'file' = a stated-format
   * requirement checked on the built file itself (file-format-check.ts).
   */
  decidedBy: 'rule' | 'judge' | 'file'
}

/** Shape consumed by the scorecard (`specCoverage`). */
export interface CoverageSummary {
  covered: number
  total: number
  missing: string[]
}

export interface CoverageReport {
  checkedAt: number
  specSources: string[]
  covered: number
  total: number
  items: CoverageItem[]
  /** Logistics requirements, surfaced as student steps instead of content. */
  studentSteps: string[]
  judgeUsed: boolean
  summary: CoverageSummary
  /** Every stated-format field checked on the built files (absent when nothing was stated). */
  formatChecks?: FieldCheck[]
  /** Steps a stated format leaves to the student (a file type the app does not build). */
  fileSteps?: PortalDeliverableSummary['studentSteps']
}

type EndpointOverride = LlmJsonRequest['endpointOverride']

// ── 1. Find the spec ────────────────────────────────────────────────────────────────────────────

const SPEC_TITLE_RE =
  /\b(instructions?|guidelines?|rubrics?|requirements?|directions|prompt|specifications?|expectations|handout|brief|assignment\s+(?:sheet|description|details|overview|outline)|project\s+(?:description|details|overview|outline)|grading\s+(?:criteria|guide|scheme)|scoring\s+guide|marking\s+(?:criteria|scheme|guide))\b/i
/** Course-wide or self-tracking material — never the spec of one assignment. */
const NOT_SPEC_TITLE_RE = /\b(syllabus|to-?do\s+list|checklist|calendar|announcements?|schedule)\b/i
const REQUIREMENT_LANGUAGE_RE =
  /\b(must|should|required|include|at least|no more than|minimum|maximum|points?|criteria|graded|due)\b/gi
const TITLE_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'your', 'due', 'assignment', 'submission', 'submit', 'part', 'doc', 'docs',
  'google', 'document', 'file', 'pdf', 'docx', 'link', 'view', 'open', 'page', 'video', 'lecture'
])

const SPEC_DOC_CHARS = 9_000
const SPEC_PAGE_CHARS = 6_000
const SPEC_TOTAL_CHARS = 18_000
const MIN_PAGE_SPEC_CHARS = 200
const MAX_SPEC_DOCS = 2

function titleTokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) || []).filter(
    (w) => (w.length >= 3 || /^\d+$/.test(w)) && !TITLE_STOPWORDS.has(w)
  )
}

/** "Essay 2", "Week 16", "Part 3" → word→number map, to reject the spec of a sibling assignment. */
function numberedUnits(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of text.toLowerCase().matchAll(/\b([a-z]{3,})\s*#?\s*(\d{1,3})\b/g)) {
    if (!out.has(m[1])) out.set(m[1], m[2])
  }
  return out
}

function normalizeForHash(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim()
}

/**
 * Picks the assignment's instructions / rubric / guidelines among the course material grounding
 * read, plus the assignment page itself. Pure and deterministic. Returns null when there is nothing
 * spec-like to extract requirements from.
 */
export function selectSpecSources(params: {
  assignmentTitle: string
  pageText: string
  snippets: SpecSourceCandidate[]
  /** Titles grounding pulled for THIS assignment (stronger evidence than the course cache). */
  groundedTitles?: string[]
  /** Shortest page text that counts as a spec (default 200; a short writing prompt may be less). */
  minPageChars?: number
}): SpecSelection | null {
  const { assignmentTitle, pageText, snippets } = params
  const grounded = new Set((params.groundedTitles || []).map((t) => t.trim().toLowerCase()))
  const assignTokens = new Set(titleTokens(assignmentTitle))
  const assignUnits = numberedUnits(assignmentTitle)
  const pageLower = normalizeForHash(pageText || '')

  const scored: SpecSource[] = []
  const seen = new Set<string>()
  for (const sn of snippets) {
    const title = (sn.title || '').trim()
    const excerpt = (sn.excerpt || '').trim()
    if (!title || excerpt.length < 120) continue
    const key = `${title.toLowerCase()}|${excerpt.length}`
    if (seen.has(key)) continue
    seen.add(key)
    if (sn.sourceKind === 'syllabus' || NOT_SPEC_TITLE_RE.test(title)) continue

    const titleSignal = SPEC_TITLE_RE.test(title)
    const isRubric = sn.sourceKind === 'rubric'
    if (!titleSignal && !isRubric) continue

    // The spec of a sibling assignment ("Essay 1 Instructions" for "Essay 2") is not this spec
    const units = numberedUnits(title)
    let sibling = false
    let sameUnit = 0
    for (const [word, num] of units) {
      const mine = assignUnits.get(word)
      if (mine && mine !== num) sibling = true
      if (mine === num) sameUnit++
    }
    if (sibling) continue

    // Bare numbers only count as part of a matching unit ("Brief 2" ↔ "Brief 2", not "Week 3" ↔ "Quiz 3")
    const overlap = titleTokens(title).filter((t) => !/^\d+$/.test(t) && assignTokens.has(t)).length + sameUnit
    const isGrounded = grounded.has(title.toLowerCase())
    // The assignment page names this document (e.g. a to-do entry or link "Project Instructions doc")
    const namedOnPage = title.length >= 8 && pageLower.includes(normalizeForHash(title))
    if (overlap === 0 && !isGrounded && !namedOnPage) continue

    const languageHits = Math.min((excerpt.match(REQUIREMENT_LANGUAGE_RE) || []).length, 10)
    const score =
      (titleSignal ? 4 : 0) + (isRubric ? 3 : 0) + overlap * 1.5 + (isGrounded ? 1 : 0) + (namedOnPage ? 3 : 0) + languageHits / 5
    scored.push({ title, sourceKind: sn.sourceKind, text: excerpt.slice(0, SPEC_DOC_CHARS), score })
  }

  const docs = scored.sort((a, b) => b.score - a.score).slice(0, MAX_SPEC_DOCS)
  const sources: SpecSource[] = [...docs]
  const page = (pageText || '').trim()
  if (page.length >= (params.minPageChars ?? MIN_PAGE_SPEC_CHARS)) {
    sources.push({ title: 'Assignment page', sourceKind: 'assignment-page', text: page.slice(0, SPEC_PAGE_CHARS), score: 0 })
  }
  if (sources.length === 0) return null

  let budget = SPEC_TOTAL_CHARS
  const parts: string[] = []
  for (const s of sources) {
    if (budget < 300) break
    const body = s.text.slice(0, budget)
    parts.push(`[${s.sourceKind}] ${s.title}\n${body}`)
    budget -= body.length
  }
  const specText = parts.join('\n\n')
  const hash = createHash('sha256')
    .update(`${EXTRACTION_PROMPT_VERSION}\n${normalizeForHash(assignmentTitle)}\n${normalizeForHash(specText)}`)
    .digest('hex')
    .slice(0, 32)
  return { sources, specText, hash }
}

// ── 2. Extract requirements (one cached model call) ─────────────────────────────────────────────

const EXTRACTION_PROMPT_VERSION = 'spec-v1'
const CACHE_FILE = 'spec-requirements-cache.json'
const MAX_CACHE_ENTRIES = 60
const MAX_REQUIREMENTS = 20

const REQUIREMENTS_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    requirements: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          text: { type: Type.STRING },
          kind: { type: Type.STRING, enum: ['content', 'format', 'logistics'] }
        },
        required: ['id', 'text', 'kind']
      }
    }
  },
  required: ['requirements']
}

export const EXTRACTION_SYSTEM = [
  "You turn an instructor's assignment instructions into a checklist of separately gradable requirements.",
  '- One atomic, checkable requirement per item (split "describe X and evaluate Y" into two items).',
  "- Keep the instructions' own key terms and names in each item so it can be matched against the finished work. Max ~25 words per item.",
  '- kind "content": what the work must discuss, analyze, argue, show or contain.',
  '- kind "format": length, slide/page/word count, required sections or structure, citation style or number of sources, file type, visuals, speaker notes.',
  '- kind "logistics": actions outside the work itself — submit/upload in the LMS, email or meet the instructor, present live, record, sign up, peer review, deadlines.',
  '- Only requirements for THIS assignment. Ignore navigation text, course-wide policies (late work, academic integrity, accessibility) and requirements of other assignments.',
  '- Never invent requirements. If the text contains no instructions for this assignment, return an empty list.',
  'Return strict JSON matching the schema.'
].join('\n')

interface CacheEntry {
  requirements: SpecRequirement[]
  sourceTitles: string[]
  createdAt: number
}

interface CacheFile {
  version: 1
  entries: Record<string, CacheEntry>
}

function readCache(cacheDir: string): CacheFile {
  try {
    const p = join(cacheDir, CACHE_FILE)
    if (!existsSync(p)) return { version: 1, entries: {} }
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as Partial<CacheFile>
    if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
      return { version: 1, entries: parsed.entries }
    }
  } catch {
    // Corrupt cache → start over
  }
  return { version: 1, entries: {} }
}

function writeCache(cacheDir: string, cache: CacheFile): void {
  try {
    mkdirSync(cacheDir, { recursive: true })
    const keys = Object.keys(cache.entries).sort((a, b) => cache.entries[b].createdAt - cache.entries[a].createdAt)
    for (const k of keys.slice(MAX_CACHE_ENTRIES)) delete cache.entries[k]
    const p = join(cacheDir, CACHE_FILE)
    const tmp = `${p}.tmp`
    writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8')
    renameSync(tmp, p)
  } catch {
    // Cache is an optimization only
  }
}

/** Cleans model output into R1..Rn: trimmed, deduped, valid kinds, capped. */
export function normalizeRequirements(raw: unknown): SpecRequirement[] {
  const list = raw && typeof raw === 'object' ? (raw as { requirements?: unknown }).requirements : null
  if (!Array.isArray(list)) return []
  const out: SpecRequirement[] = []
  const seen = new Set<string>()
  for (const r of list) {
    if (!r || typeof r !== 'object') continue
    const text = String((r as { text?: unknown }).text || '').replace(/\s+/g, ' ').trim().slice(0, 240)
    const kindRaw = String((r as { kind?: unknown }).kind || '').toLowerCase().trim()
    const kind: RequirementKind = kindRaw === 'format' || kindRaw === 'logistics' ? kindRaw : 'content'
    const key = normalizeForHash(text)
    if (text.length < 4 || seen.has(key)) continue
    seen.add(key)
    out.push({ id: `R${out.length + 1}`, text, kind })
    if (out.length >= MAX_REQUIREMENTS) break
  }
  return out
}

interface ModelCallDeps {
  apiKey: string
  backupApiKey?: string
  signal: AbortSignal
  onLog?: (level: 'info' | 'warn', msg: string) => void
  onRateLimitWait?: (remainingSec: number) => void
  /** Local fake model endpoint (tests only). */
  endpointOverride?: EndpointOverride
}

async function callModelJson(
  deps: ModelCallDeps,
  systemInstruction: string,
  promptText: string,
  geminiSchema: Schema,
  thinkingLevel: 'LOW' | 'MEDIUM'
): Promise<unknown> {
  const res = await withRateLimitPause(
    () =>
      generateStructuredJson({
        apiKey: deps.apiKey,
        backupApiKey: deps.backupApiKey,
        tier: 'turbo',
        taskRole: 'scan',
        systemInstruction,
        promptText,
        geminiSchema,
        thinkingLevel,
        maxOutputTokens: 4096,
        signal: deps.signal,
        endpointOverride: deps.endpointOverride
      }),
    deps.signal,
    { onWait: (sec) => deps.onRateLimitWait?.(sec) }
  )
  const { parsed } = parseSolverJsonWithRepair(res.text)
  return parsed
}

/** `<assignment_requirements>` block for the deliverable prompt (steers generation). */
export function buildRequirementsChecklistBlock(requirements: SpecRequirement[], sourceTitles: string[] = []): string {
  const work = requirements.filter((r) => r.kind !== 'logistics')
  if (work.length === 0) return ''
  const student = requirements.filter((r) => r.kind === 'logistics')
  const from = sourceTitles.length > 0 ? ` source="${sourceTitles.join('; ').replace(/"/g, "'")}"` : ''
  return [
    `<assignment_requirements${from}>`,
    "The instructor's requirements for this assignment. The deliverable MUST address EVERY item below explicitly and substantively — give each its own slide/section or a clearly labelled part, and use the item's own key terms so the student can see it is covered. Where an item conflicts with the default length/structure guidance, the instructor's item wins.",
    ...work.map((r) => `${r.id}. [${r.kind}] ${r.text}`),
    ...(student.length > 0
      ? [
          'Student-only steps (NOT deliverable content — list them in "humanStepsRemaining" instead):',
          ...student.map((r) => `- ${r.text}`)
        ]
      : []),
    '</assignment_requirements>'
  ].join('\n')
}

/**
 * Finds the spec and extracts its requirement list (one model call, cached by spec hash).
 * Never throws: returns null (with a log line) when there is no spec, the model fails, or the run
 * is cancelled.
 */
export async function prepareSpecPlan(
  params: ModelCallDeps & {
    assignmentTitle: string
    pageText: string
    snippets: SpecSourceCandidate[]
    groundedTitles?: string[]
    /** Directory for the requirement cache (the app's userData folder). */
    cacheDir: string
    minPageChars?: number
    /**
     * Also read the typed format the list's format lines state (one more small call, only when the
     * list has format lines): a file the app builds is laid out and checked by it. Off for posts.
     */
    readStatedFormat?: boolean
  }
): Promise<SpecPlan | null> {
  const { assignmentTitle, pageText, snippets, groundedTitles, cacheDir, signal, onLog, minPageChars } = params
  const withFormat = async (plan: SpecPlan): Promise<SpecPlan> => {
    if (!params.readStatedFormat || plan.requirements.length === 0) return plan
    const statedFormat = await extractStatedFormat(params, plan.requirements)
    return statedFormat ? { ...plan, statedFormat } : plan
  }
  try {
    const selection = selectSpecSources({ assignmentTitle, pageText, snippets, groundedTitles, minPageChars })
    if (!selection) {
      onLog?.('info', '[Coverage] No assignment instructions found to check against — skipping the requirement check')
      return null
    }
    const sourceTitles = selection.sources.map((s) => s.title)
    const cache = readCache(cacheDir)
    const hit = cache.entries[selection.hash]
    if (hit) {
      onLog?.('info', `[Coverage] Using saved requirement list (${hit.requirements.length} items) from ${sourceTitles.join(' + ')}`)
      return withFormat({
        selection,
        requirements: hit.requirements,
        checklistBlock: buildRequirementsChecklistBlock(hit.requirements, sourceTitles),
        fromCache: true
      })
    }
    if (isMockSolverEnabled()) {
      onLog?.('info', '[Coverage] Mock AI mode — requirement extraction skipped')
      return null
    }
    if (!params.apiKey.trim() || signal.aborted) return null

    onLog?.('info', `[Coverage] Reading the requirements from ${sourceTitles.join(' + ')}…`)
    const parsed = await callModelJson(
      params,
      EXTRACTION_SYSTEM,
      `Assignment: ${assignmentTitle}\n\n<instructions>\n${selection.specText}\n</instructions>\n\nList this assignment's requirements now.`,
      REQUIREMENTS_SCHEMA,
      'MEDIUM'
    )
    if (!parsed || typeof parsed !== 'object') {
      onLog?.('warn', '[Coverage] Requirement list could not be read from the model reply — skipping the requirement check')
      return null
    }
    const requirements = normalizeRequirements(parsed)
    cache.entries[selection.hash] = { requirements, sourceTitles, createdAt: Date.now() }
    writeCache(cacheDir, cache)
    if (requirements.length === 0) {
      onLog?.('info', '[Coverage] The instructions list no checkable requirements — skipping the requirement check')
    } else {
      const counts = (k: RequirementKind): number => requirements.filter((r) => r.kind === k).length
      onLog?.(
        'info',
        `[Coverage] ${requirements.length} requirement(s): ${counts('content')} content, ${counts('format')} format, ${counts('logistics')} student step(s)`
      )
    }
    return withFormat({
      selection,
      requirements,
      checklistBlock: buildRequirementsChecklistBlock(requirements, sourceTitles),
      fromCache: false
    })
  } catch (err) {
    if (!signal.aborted) {
      onLog?.('warn', `[Coverage] Requirement extraction failed (${err instanceof Error ? err.message.slice(0, 140) : String(err).slice(0, 140)}) — continuing without the check`)
    }
    return null
  }
}

// ── 4. Check coverage ───────────────────────────────────────────────────────────────────────────

const STOPWORDS = new Set(
  (
    'the and for that this with from your have will are was were been being has had not but you all can its ' +
    'our out use using used one two also into more than then them they their there these those what when where ' +
    'which while who why how each other some such only about after before between through during above below ' +
    'under over both most very just should would could must may might does did doing done make made many much ' +
    'well like same new any per own way ways least minimum maximum include includes including included need needs ' +
    'required require requires requirement requirements discuss explain describe provide identify present presentation ' +
    'presentations slide slides deck paper essay project final student students assignment course class clearly ' +
    'please submit submission due points grade graded rubric section sections part parts briefly detail details ' +
    'detailed specific specifically example examples least based relevant appropriate address addresses following ' +
    'create write written give given show shows answer answers question questions respond'
  ).split(/\s+/)
)

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20
}

function stem(token: string): string {
  let t = token.replace(/'s$/, '')
  if (t.length > 4 && t.endsWith('ies')) t = `${t.slice(0, -3)}y`
  else if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) t = t.slice(0, -1)
  return t.length > 6 ? t.slice(0, 6) : t
}

/** Distinctive key terms of a text (stopwords and 1-digit numbers dropped, light stemming). */
export function keyTerms(text: string): Set<string> {
  const out = new Set<string>()
  for (const raw of text.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) || []) {
    for (const part of raw.split('-')) {
      const w = part.replace(/'+$/, '')
      if (!w || STOPWORDS.has(w)) continue
      if (/^\d+$/.test(w) ? w.length < 2 : w.length < 3) continue
      out.add(stem(w))
    }
  }
  return out
}

interface OutputUnit {
  where: string
  text: string
}

function slideText(s: DeliverableBlueprint['slides'][number]): string {
  return [
    s.heading, s.kicker, s.leftHeading, s.rightHeading, s.calloutHeading, s.callout,
    ...(s.bullets || []), ...(s.rightColumn || []), ...(s.tableRows || []).flat(),
    ...(s.metrics || []).flatMap((m) => [m.value, m.label, m.detail]),
    ...(s.steps || []).flatMap((st) => [st.stepTitle, st.detail]),
    s.speakerNotes
  ]
    .filter(Boolean)
    .join(' \n')
}

function outputUnits(bp: DeliverableBlueprint): OutputUnit[] {
  const units: OutputUnit[] = []
  if (bp.title || bp.subtitle) units.push({ where: 'Title', text: `${bp.title} ${bp.subtitle}` })
  bp.slides.forEach((s, i) => units.push({ where: `Slide ${i + 2} "${s.heading.slice(0, 60)}"`, text: slideText(s) }))
  bp.sections.forEach((s) =>
    units.push({ where: `Section "${s.heading.slice(0, 60)}"`, text: `${s.heading}\n${s.paragraphs.join('\n')}` })
  )
  if (bp.citations.length > 0) units.push({ where: 'References', text: bp.citations.join('\n') })
  return units
}

function parseCount(token: string): number | null {
  const t = token.toLowerCase().replace(/,/g, '')
  if (/^\d+$/.test(t)) return Number(t)
  return NUMBER_WORDS[t] ?? null
}

const NUM = '(\\d[\\d,]*|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)'

/**
 * Range a count requirement asks for ("10-12 slides", "at least 5 sources", "a 10-slide deck"), or
 * null. `exact` marks a bare number ("one slide on X" may be structure, not deck size).
 */
export function parseCountRequirement(
  text: string,
  noun: string
): { min: number; max: number; exact?: boolean } | null {
  const t = text.toLowerCase()
  const range = t.match(new RegExp(`${NUM}\\s*(?:-|–|—|to|and)\\s*${NUM}[\\s-]+(?:[a-z-]+\\s+){0,2}${noun}`))
  if (range) {
    const a = parseCount(range[1])
    const b = parseCount(range[2])
    if (a !== null && b !== null) return { min: Math.min(a, b), max: Math.max(a, b) }
  }
  const atLeast = t.match(new RegExp(`(?:at least|minimum of|no fewer than|a minimum of)\\s+${NUM}[\\s-]+(?:[a-z-]+\\s+){0,2}${noun}`))
  if (atLeast) {
    const n = parseCount(atLeast[1])
    if (n !== null) return { min: n, max: Number.POSITIVE_INFINITY }
  }
  const atMost = t.match(new RegExp(`(?:no more than|at most|maximum of|up to|a maximum of)\\s+${NUM}[\\s-]+(?:[a-z-]+\\s+){0,2}${noun}`))
  if (atMost) {
    const n = parseCount(atMost[1])
    if (n !== null) return { min: 0, max: n }
  }
  const exact = t.match(new RegExp(`\\b${NUM}[\\s-]+(?:[a-z-]+\\s+){0,1}${noun}`))
  if (exact) {
    const n = parseCount(exact[1])
    if (n !== null) return { min: n, max: n, exact: true }
  }
  return null
}

function wordCount(text: string): number {
  return (text.match(/\S+/g) || []).length
}

/** Sentences in a paragraph: terminal punctuation followed by space/end (abbreviations rarely matter here). */
function sentenceCount(text: string): number {
  const t = text.trim()
  if (!t) return 0
  return Math.max(1, (t.match(/[.!?]+(?=\s|$)/g) || []).length)
}

/** Deterministic count checks for format requirements (slides, words, minutes, sources). */
function checkCountRequirement(
  req: SpecRequirement,
  bp: DeliverableBlueprint
): { status: CoverageStatus; where: string } | null {
  const slides = parseCountRequirement(req.text, 'slides?')
  // "One slide on X" is structure, not deck size; "a 10-slide deck" allows ±1 (cover/references)
  if (slides && !(slides.exact && slides.min < 3)) {
    if (slides.exact) {
      slides.min -= 1
      slides.max += 1
    }
    const content = bp.slides.length
    const total = content + 1 + (bp.citations.length > 0 ? 1 : 0)
    if (content === 0) return { status: 'missing', where: 'no slides were built' }
    const ok = [content, total].some((n) => n >= slides.min && n <= slides.max)
    return { status: ok ? 'covered' : 'partial', where: `deck has ${total} slides (${content} content)` }
  }
  const sources = parseCountRequirement(req.text, '(?:sources?|references?|citations?|articles?|readings?)')
  if (sources && sources.min > 0) {
    // A bare "cite 3 sources" is a minimum
    const n = bp.citations.length
    return { status: n >= sources.min ? 'covered' : 'partial', where: `${n} source(s) cited` }
  }
  const words = parseCountRequirement(req.text, 'words?')
  if (words && bp.sections.length > 0) {
    const n = bp.sections.reduce((acc, s) => acc + wordCount(s.paragraphs.join(' ')), 0)
    const ok = n >= words.min * 0.9 && n <= words.max * 1.1
    return { status: ok ? 'covered' : 'partial', where: `paper is ~${n} words` }
  }
  // Prose structure (papers and text-box writing): paragraphs and sentences
  if (bp.sections.length > 0 && bp.slides.length === 0) {
    const paragraphs = bp.sections.flatMap((s) => s.paragraphs).filter((p) => p.trim())
    const paras = parseCountRequirement(req.text, 'paragraphs?')
    if (paras) {
      const n = paragraphs.length
      return { status: n >= paras.min && n <= paras.max ? 'covered' : 'partial', where: `${n} paragraph(s)` }
    }
    const sentences = parseCountRequirement(req.text, 'sentences?')
    if (sentences) {
      const n = paragraphs.reduce((acc, p) => acc + sentenceCount(p), 0)
      // "Answer in 3 sentences" tolerates one either way
      const slack = sentences.exact ? 1 : 0
      return { status: n >= sentences.min - slack && n <= sentences.max + slack ? 'covered' : 'partial', where: `${n} sentence(s)` }
    }
  }
  const minutes = parseCountRequirement(req.text, 'minutes?')
  if (minutes && bp.slides.length > 0) {
    // ~130 spoken words per minute
    const spoken = bp.slides.reduce((acc, s) => acc + wordCount(s.speakerNotes || ''), 0)
    const est = spoken / 130
    const ok = est >= minutes.min * 0.8 && est <= minutes.max * 1.25
    return { status: ok ? 'covered' : 'partial', where: `script runs ~${Math.round(est)} min` }
  }
  return null
}

/**
 * Thresholds on WEIGHTED key-term overlap. A term's weight is 1 / (number of requirements that use
 * it), so the assignment's topic words ("carbon tax" in every item) count little and each item's
 * distinctive terms ("cap-and-trade") decide it.
 * Covered: one slide/section carries ≥60% of the weight. Missing: <34% appears anywhere.
 */
const COVERED_UNIT_FRACTION = 0.6
const MISSING_DOC_FRACTION = 0.34

/** Contrast pairs an instructor asks for together: each side must be answered, not just one. */
const CONTRAST_PAIRS: Array<[RegExp, string[]]> = [
  [/\bpositive\b[^.]{0,40}\bnegative\b|\bnegative\b[^.]{0,40}\bpositive\b/i, ['positive', 'negative']],
  [/\badvantages?\b[^.]{0,40}\bdisadvantages?\b/i, ['advantage', 'disadvantage']],
  [/\bpros\b[^.]{0,20}\bcons\b/i, ['pro', 'con']],
  [/\bstrengths?\b[^.]{0,40}\bweakness/i, ['strength', 'weakness']],
  [/\bsimilarit(?:y|ies)\b[^.]{0,40}\bdifferences?\b/i, ['similarity', 'difference']],
  [/\bbenefits?\b[^.]{0,30}\b(?:drawbacks?|risks?|costs?|harms?)\b/i, ['benefit', '$2']],
  [/\bshort[- ](?:run|term)\b[^.]{0,40}\blong[- ](?:run|term)\b/i, ['short', 'long']]
]

/** "direct, indirect, and induced effects", "economic and social impacts": every listed kind counts. */
const LISTED_KINDS_RE =
  /\b([a-z][a-z-]{2,}),\s+([a-z][a-z-]{2,}),?\s+and\s+([a-z][a-z-]{2,})\s+(?:effects?|impacts?|consequences?|outcomes?|costs?|benefits?|factors?|risks?|implications?|perspectives?|dimensions?)\b|\b([a-z][a-z-]{2,})\s+and\s+([a-z][a-z-]{2,})\s+(?:effects?|impacts?|consequences?|outcomes?|implications?|perspectives?|dimensions?)\b/i

/**
 * The parts a multi-part requirement asks for, as key terms that must ALL appear where it is
 * answered ("positive and negative effects" → positive, negative). Empty for single-part items.
 */
export function requirementParts(text: string): string[] {
  const parts = new Set<string>()
  for (const [re, words] of CONTRAST_PAIRS) {
    const m = text.match(re)
    if (!m) continue
    for (const w of words) {
      const word = w === '$2' ? (m[0].match(/\b(drawbacks?|risks?|costs?|harms?)\b/i)?.[1] ?? '') : w
      if (word) parts.add(stem(word.toLowerCase()))
    }
  }
  const listed = text.match(LISTED_KINDS_RE)
  if (listed) {
    for (const w of listed.slice(1)) {
      if (w && !STOPWORDS.has(w.toLowerCase())) parts.add(stem(w.toLowerCase()))
    }
  }
  return [...parts]
}

/** Asks for a judgement (an overall verdict, a recommendation): word overlap can't confirm one. */
export function asksForVerdict(text: string): boolean {
  return /\b(?:overall\s+(?:assessment|evaluation|judg(?:e)?ment|verdict|conclusion)|verdict|whether\b[^.]{0,80}\bor\b|more\s+(?:beneficial|harmful|effective|important)\b)/i.test(
    text
  )
}

interface RuleDecision {
  req: SpecRequirement
  status: CoverageStatus | 'uncertain'
  where?: string
  /** Decided by an exact count check (slides, words, minutes, sources): not sent to the judge. */
  counted?: boolean
}

/** Deterministic pass over every content/format requirement. Zero API calls. */
export function checkCoverageDeterministic(
  requirements: SpecRequirement[],
  bp: DeliverableBlueprint
): RuleDecision[] {
  const units = outputUnits(bp).map((u) => ({ where: u.where, terms: keyTerms(u.text) }))
  const all = new Set<string>()
  for (const u of units) for (const t of u.terms) all.add(t)
  const work = requirements.filter((r) => r.kind !== 'logistics')
  const termSets = new Map(work.map((r) => [r.id, keyTerms(r.text)]))
  const usage = new Map<string, number>()
  for (const set of termSets.values()) for (const t of set) usage.set(t, (usage.get(t) ?? 0) + 1)
  const weight = (t: string): number => 1 / (usage.get(t) ?? 1)

  return work.map((req): RuleDecision => {
    if (req.kind === 'format') {
      const counted = checkCountRequirement(req, bp)
      if (counted) return { req, ...counted, counted: true }
    }
    const terms = [...(termSets.get(req.id) ?? [])]
    if (terms.length === 0) return { req, status: 'uncertain' }
    const totalWeight = terms.reduce((acc, t) => acc + weight(t), 0)
    let best = { where: '', hits: 0, weight: 0, terms: new Set<string>() }
    for (const u of units) {
      const hit = terms.filter((t) => u.terms.has(t))
      const w = hit.reduce((acc, t) => acc + weight(t), 0)
      if (w > best.weight) best = { where: u.where, hits: hit.length, weight: w, terms: u.terms }
    }
    const unitFraction = best.weight / totalWeight
    const docFraction = terms.filter((t) => all.has(t)).reduce((acc, t) => acc + weight(t), 0) / totalWeight
    if (unitFraction >= COVERED_UNIT_FRACTION && best.hits >= Math.min(2, terms.length)) {
      // Topic words match, but a multi-part item needs every part and a verdict needs a judgement:
      // word overlap can't confirm either, so the judge decides.
      const parts = requirementParts(req.text)
      if (parts.some((p) => !best.terms.has(p)) || asksForVerdict(req.text)) {
        return { req, status: 'uncertain', where: best.where }
      }
      return { req, status: 'covered', where: best.where }
    }
    if (docFraction < MISSING_DOC_FRACTION) return { req, status: 'missing' }
    return { req, status: 'uncertain', where: best.where || undefined }
  })
}

const JUDGE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    results: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          status: { type: Type.STRING, enum: ['covered', 'partial', 'missing'] },
          where: { type: Type.STRING }
        },
        required: ['id', 'status']
      }
    }
  },
  required: ['results']
}

export const JUDGE_SYSTEM = [
  "You are a strict teaching assistant checking a student's draft against the instructor's requirements.",
  '- "covered": the draft explicitly and substantively addresses the requirement.',
  '- "partial": it is touched on only in passing, or only part of it is done.',
  '- "missing": the draft does not address it.',
  '- A requirement with several parts (e.g. positive AND negative effects; direct, indirect AND induced effects) is "covered" only if EVERY part is explicitly answered; if any part is absent it is "partial". Softening or mitigating a downside does not count as an upside.',
  '- A requirement asking for an overall assessment, verdict or recommendation is "covered" only if the draft states the verdict explicitly (e.g. "on balance, more harmful than beneficial because…").',
  '- "where": the slide number or section heading that addresses it (empty if missing).',
  'Judge only the listed requirement ids. Return strict JSON matching the schema.'
].join('\n')

const JUDGE_OUTLINE_CHARS = 22_000

function buildJudgeOutline(bp: DeliverableBlueprint): string {
  const lines: string[] = [`Title: ${bp.title} — ${bp.subtitle}`]
  bp.slides.forEach((s, i) => {
    lines.push(`Slide ${i + 2}: ${slideText({ ...s, speakerNotes: '' }).replace(/\s*\n/g, ' | ')}`)
    if (s.speakerNotes) lines.push(`  Notes: ${s.speakerNotes.slice(0, 600)}`)
  })
  for (const s of bp.sections) lines.push(`Section "${s.heading}": ${s.paragraphs.join(' ').slice(0, 900)}`)
  if (bp.citations.length > 0) lines.push(`References: ${bp.citations.join(' ; ').slice(0, 1200)}`)
  return lines.join('\n').slice(0, JUDGE_OUTLINE_CHARS)
}

function coverageLine(summary: CoverageSummary): string {
  const missing = summary.missing.slice(0, 3).map((m) => (m.length > 80 ? `${m.slice(0, 77)}…` : m))
  const more = summary.missing.length > 3 ? ` (+${summary.missing.length - 3} more)` : ''
  return summary.missing.length === 0
    ? `Covers ${summary.covered}/${summary.total} of the assignment's requirements.`
    : `Covers ${summary.covered}/${summary.total} of the assignment's requirements — missing: ${missing.join('; ')}${more}. Add these before you submit.`
}

/** Sentence for the checklist item's status note, e.g. "Covers 11/12 requirements — 1 missing (see steps)." */
export function coverageNotePhrase(summary: CoverageSummary): string {
  const gap = summary.missing.length
  return `Covers ${summary.covered}/${summary.total} requirements${gap > 0 ? ` — ${gap} missing (see steps)` : ''}.`
}

/**
 * Checks the finished deliverable against the requirement list: deterministic pass first, then at
 * most ONE batched judge call for undecided items (skipped when the rules decided everything).
 */
export async function checkSpecCoverage(
  params: ModelCallDeps & {
    requirements: SpecRequirement[]
    blueprint: DeliverableBlueprint
    specSources?: string[]
    /**
     * The built files checked against the stated format (file-format-check.ts): it decides the
     * format requirements whose typed fields a file shows, and takes a requirement that asks only
     * for a file type the app does not build out of the items (it becomes a student step).
     */
    fileCheck?: FormatFileCheck | null
  }
): Promise<CoverageReport> {
  const { requirements, blueprint, signal, onLog } = params
  const fileCheck = params.fileCheck ?? null
  const stepOnly = new Set(fileCheck?.stepOnly ?? [])
  const decisions = checkCoverageDeterministic(
    requirements.filter((r) => !stepOnly.has(r.id)),
    blueprint
  ).map((d): RuleDecision & { byFile?: boolean } => {
    const f = d.req.kind === 'format' ? fileCheck?.byRequirement[d.req.id] : undefined
    return f ? { req: d.req, status: f.status, where: f.where, counted: true, byFile: true } : d
  })
  // Items the rules could not confirm as covered go to the judge (a lexical miss may be a synonym)
  const toJudge = decisions.filter((d) => d.status !== 'covered' && !d.counted)
  const judged = new Map<string, { status: CoverageStatus; where?: string }>()
  let judgeUsed = false
  if (toJudge.length > 0 && params.apiKey.trim() && !isMockSolverEnabled() && !signal.aborted) {
    try {
      judgeUsed = true
      const parsed = await callModelJson(
        params,
        JUDGE_SYSTEM,
        [
          '<requirements>',
          ...toJudge.map((d) => `${d.req.id}. ${d.req.text}`),
          '</requirements>',
          '',
          '<draft>',
          buildJudgeOutline(blueprint),
          '</draft>',
          '',
          'Judge each requirement now.'
        ].join('\n'),
        JUDGE_SCHEMA,
        'LOW'
      )
      const results = parsed && typeof parsed === 'object' ? (parsed as { results?: unknown }).results : null
      if (Array.isArray(results)) {
        for (const r of results) {
          if (!r || typeof r !== 'object') continue
          const id = String((r as { id?: unknown }).id || '').trim()
          const status = String((r as { status?: unknown }).status || '').trim() as CoverageStatus
          if (!['covered', 'partial', 'missing'].includes(status)) continue
          const where = String((r as { where?: unknown }).where || '').trim().slice(0, 80) || undefined
          judged.set(id, { status, where })
        }
      }
    } catch (err) {
      if (signal.aborted) throw err
      onLog?.('warn', `[Coverage] Requirement judge unavailable (${err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120)}) — using the word-match check only`)
    }
  }

  const items: CoverageItem[] = decisions.map((d) => {
    const j = judged.get(d.req.id)
    const kind = d.req.kind === 'format' ? 'format' : 'content'
    if (j) return { id: d.req.id, text: d.req.text, kind, status: j.status, where: j.where || d.where, decidedBy: 'judge' }
    // Undecided without a judge: honest middle ground, never a silent "covered"
    const status: CoverageStatus = d.status === 'uncertain' ? 'partial' : d.status
    return { id: d.req.id, text: d.req.text, kind, status, where: d.where, decidedBy: d.byFile ? 'file' : 'rule' }
  })
  const covered = items.filter((i) => i.status === 'covered').length
  const missing = items
    .filter((i) => i.status !== 'covered')
    // A file-checked item says what the file has, so a revision (and the student) knows what to change
    .map((i) => (i.decidedBy === 'file' && i.where ? `${i.text} (the file: ${i.where})` : i.status === 'partial' ? `${i.text} (partly)` : i.text))
  const summary: CoverageSummary = { covered, total: items.length, missing }
  return {
    checkedAt: Date.now(),
    specSources: params.specSources || [],
    covered,
    total: items.length,
    items,
    studentSteps: requirements.filter((r) => r.kind === 'logistics').map((r) => r.text),
    judgeUsed,
    summary,
    ...(fileCheck ? { formatChecks: fileCheck.fields, fileSteps: fileCheck.studentSteps } : {})
  }
}

// ── 5. Surface it ───────────────────────────────────────────────────────────────────────────────

const COVERAGE_FILE = '.coverage.json'

/** The coverage report saved beside a deliverable (null if missing). */
export function readCoverageReport(folderPath: string): CoverageReport | null {
  try {
    const p = join(folderPath, COVERAGE_FILE)
    if (!existsSync(p)) return null
    return JSON.parse(readFileSync(p, 'utf8')) as CoverageReport
  } catch {
    return null
  }
}

/** Scorecard input (`specCoverage`) for a deliverable folder (null if never checked). */
export function readCoverageSummary(folderPath: string): CoverageSummary | null {
  return readCoverageReport(folderPath)?.summary ?? null
}

function similar(a: string, b: string): boolean {
  const ta = keyTerms(a)
  const tb = keyTerms(b)
  if (ta.size === 0 || tb.size === 0) return false
  const shared = [...ta].filter((t) => tb.has(t)).length
  return shared / Math.min(ta.size, tb.size) >= 0.6
}

/**
 * After the files are written: check coverage, save `.coverage.json`, log it and put a plain line
 * (plus any logistics steps from the instructions) at the top of the student's steps. Mutates
 * `summary.humanSteps`. Never throws (except on cancel); returns null when skipped.
 */
export async function applySpecCoverage(
  params: ModelCallDeps & {
    plan: SpecPlan | null
    summary: PortalDeliverableSummary
    /** Defaults to the `.blueprint.json` saved in `summary.folderPath`. */
    blueprint?: DeliverableBlueprint
  }
): Promise<CoverageSummary | null> {
  const { plan, summary, signal, onLog } = params
  if (!plan || plan.requirements.length === 0 || signal.aborted) return null
  try {
    const blueprint = params.blueprint ?? loadStoredBlueprint(summary.folderPath)?.blueprint
    if (!blueprint) {
      onLog?.('warn', '[Coverage] Deliverable blueprint not found — skipping the requirement check')
      return null
    }
    // A stated format is checked on the files themselves, not on the text
    let fileCheck: FormatFileCheck | null = null
    if (plan.statedFormat) {
      try {
        fileCheck = checkDeliverableFormat(plan.statedFormat, summary, Object.fromEntries(plan.requirements.map((r) => [r.id, r.text])))
      } catch {
        fileCheck = null
      }
    }
    const report = await checkSpecCoverage({
      ...params,
      requirements: plan.requirements,
      blueprint,
      specSources: plan.selection.sources.map((s) => s.title),
      fileCheck
    })
    if (fileCheck) {
      const failed = fileCheck.fields.filter((c) => !c.ok)
      onLog?.(
        failed.length > 0 ? 'warn' : 'info',
        `[Format] File check: ${fileCheck.fields.length - failed.length}/${fileCheck.fields.length} stated field(s) met${failed.length > 0 ? ` — not met: ${failed.map((c) => `${c.field} (${c.observed}; asked ${c.expected})`).join('; ').slice(0, 300)}` : ''}${fileCheck.studentSteps.length > 0 ? ` · left for the student: ${fileCheck.studentSteps.map((s) => `${s.from} → ${s.to}`).join(', ')}` : ''}`
      )
      // Structured, for the result block's "left for you" (the screens choose the words)
      if (fileCheck.studentSteps.length > 0) summary.studentSteps = fileCheck.studentSteps
      else delete summary.studentSteps
    }
    try {
      writeFileSync(join(summary.folderPath, COVERAGE_FILE), JSON.stringify(report, null, 2), 'utf8')
    } catch {
      // Diagnostic file only
    }

    const steps: string[] = []
    if (report.total > 0) steps.push(coverageLine(report.summary))
    for (const s of report.studentSteps.slice(0, 3)) {
      if (!summary.humanSteps.some((h) => similar(h, s))) steps.push(`From the instructions: ${s}`)
    }
    summary.humanSteps = [...steps, ...summary.humanSteps]

    if (report.total === 0) {
      onLog?.('info', '[Coverage] Instructions list only student steps — nothing to check in the files')
      return null
    }
    const missingText = report.summary.missing.length > 0 ? ` — missing: ${report.summary.missing.join('; ').slice(0, 300)}` : ''
    onLog?.(
      report.summary.missing.length > 0 ? 'warn' : 'info',
      `[Coverage] covers ${report.covered}/${report.total}${missingText}${report.judgeUsed ? '' : ' (word-match check)'}`
    )
    return report.summary
  } catch (err) {
    if (signal.aborted) return null
    onLog?.('warn', `[Coverage] Requirement check failed (${err instanceof Error ? err.message.slice(0, 140) : String(err).slice(0, 140)})`)
    return null
  }
}
