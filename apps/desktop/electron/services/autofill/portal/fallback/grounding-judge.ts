/**
 * FALLBACK ONLY (roadmap R2): part of the click-navigation course lookup
 * (portal/fallback/reactive-grounding.ts), used for portals with no course connector or when the course
 * tree had nothing for the task. A run whose course-first step handed over a package never calls
 * this; the eval fails a case that does (`fallback-helper`).
 */
import { Type, type Schema } from '@google/genai'
import { detectProviderFromKey, generateStructuredJson } from '../../llm-router'
import type { CourseContextSnippet } from '../course/course-context-store'
import { isAdministrativeSource, isThinLectureShell, unitNumberOf } from '../course/course-span'

/**
 * Grounding judge: "is what we collected enough for THIS prompt, what's still missing, and what
 * should the writer get?"
 *
 * Rule-based grounding answers those questions with patterns (numbered cues, word overlap, thin-page
 * and admin-page rules). Every new kind of assignment needed a new rule. The judge asks a small model
 * instead, after each lookup round, by reading the prompt and a preview of every saved source. The
 * rules stay as guard rails around its answer (applyJudgeGuardRails): the assignment's own page never
 * reaches the writer, material for a unit the prompt names is never dropped, a whole-course prompt keeps
 * more than one unit, and lookups stay bounded and read-only. Any failure (no key, timeout, rate limit,
 * unreadable answer) returns null and grounding keeps its rule-based result.
 */

export interface JudgeSource {
  id: string
  title: string
  kind: string
  chars: number
  preview: string
}

export interface JudgeRequest {
  assignmentTitle: string
  /** The assignment prompt / page text */
  prompt: string
  courseWide: boolean
  /** A project, paper or presentation (not a short post or a quiz) */
  isDeliverable?: boolean
  /** Week-by-week schedule from the syllabus, when saved (relevance-ranker.ts courseOutlineFrom) */
  courseOutline?: string
  sources: JudgeSource[]
  signal: AbortSignal
}

export interface JudgeVerdict {
  /** The writer can do a good, course-specific job with `use` */
  enough: boolean
  /** Source ids for the writer, most useful first */
  use: string[]
  /** What is still needed, phrased as it would appear as a link title on the course site */
  lookFor: string[]
  reason: string
}

export type GroundingJudge = (req: JudgeRequest) => Promise<JudgeVerdict>

/** Judge calls per grounding run: initial check + after each of up to 2 lookup rounds. */
export const MAX_JUDGE_CALLS_PER_RUN = 3
export const JUDGE_TIMEOUT_MS = 25_000
const MAX_SOURCES_SHOWN = 16
const PROMPT_CHARS = 3000
const PREVIEW_CHARS = 420
const MAX_USE = 6

const clean = (s: string): string => (s || '').replace(/\s+/g, ' ').trim()

export function judgeSourcesFrom(snippets: CourseContextSnippet[]): JudgeSource[] {
  return [...snippets]
    .sort((a, b) => b.fetchedAt - a.fetchedAt)
    .slice(0, MAX_SOURCES_SHOWN)
    .map((s) => ({ id: s.id, title: s.title, kind: s.sourceKind, chars: s.excerpt.length, preview: s.excerpt }))
}

export const JUDGE_SYSTEM_INSTRUCTION = [
  "You check the course materials collected for one student assignment before a writer drafts it.",
  'Decide three things:',
  '1. "use": which collected sources the writer should get, most useful first (at most 6). Include the assignment\'s own instructions, guidelines or rubric document when one was collected, AND the course lectures, slides or readings whose content the work should apply. Judge by meaning, not shared words.',
  '2. "lookFor": course material that is clearly needed but NOT among the sources, as short link titles a student would see on the course site (e.g. "Week 6 lecture slides", "Chapter 4 reading", "Final project guidelines"). Empty when nothing important is missing.',
  '3. "enough": true when the writer can do a good, course-specific job with the sources in "use".',
  'Instructions, guidelines, rubrics and the syllabus say WHAT to do; they are not course content. "enough" also needs course content (lecture slides, lecture notes, readings, transcripts) whose concepts the work should apply. If there is none, "enough" is false and "lookFor" names the lectures or readings the work should draw on, using the course outline when given (e.g. "Week 7 lecture slides").',
  'A project, paper or presentation needs content from the units it relates to, not only its instructions.',
  'Not course material (never put in "use"): the assignment\'s own prompt page; prompts of OTHER assignments or discussions; to-do lists, announcements, calendars, grade pages; overview pages that only list items without their content.',
  'If the prompt names specific material (a week, unit, lecture, chapter, reading), that material\'s actual content must be in "use"; otherwise it belongs in "lookFor".',
  'If the prompt is about the whole course, "use" should cover several different parts of the term.',
  'Reply with JSON only: {"enough": true|false, "use": [source numbers], "lookFor": ["..."], "reason": "one short sentence"}.'
].join('\n')

export function buildJudgePrompt(req: Omit<JudgeRequest, 'signal'>): { systemInstruction: string; promptText: string; shown: JudgeSource[] } {
  const shown = req.sources.slice(0, MAX_SOURCES_SHOWN)
  const lines = shown.map(
    (s, i) => `${i + 1}. "${clean(s.title).slice(0, 140)}" (${s.kind}, ${s.chars} chars): ${clean(s.preview).slice(0, PREVIEW_CHARS)}`
  )
  const promptText = [
    `Assignment: ${clean(req.assignmentTitle).slice(0, 200)}`,
    req.courseWide ? 'Scope: this prompt is about the whole course.' : '',
    req.isDeliverable ? 'Type: a project, paper or presentation.' : '',
    req.courseOutline ? `Course outline (from the syllabus): ${clean(req.courseOutline).slice(0, 900)}` : '',
    `Prompt: ${clean(req.prompt).slice(0, PROMPT_CHARS)}`,
    '',
    shown.length ? 'Collected sources:' : 'Collected sources: none yet.',
    ...lines
  ]
    .filter((l, i) => l !== '' || i > 0)
    .join('\n')
  return { systemInstruction: JUDGE_SYSTEM_INSTRUCTION, promptText, shown }
}

/** Reads the model's answer. Null when unusable. Pure. */
export function parseJudgeVerdict(text: string, shown: JudgeSource[]): JudgeVerdict | null {
  const raw = (text || '').replace(/```(?:json)?/gi, '')
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: { enough?: unknown; use?: unknown; lookFor?: unknown; reason?: unknown }
  try {
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return null
  }
  if (typeof parsed.enough !== 'boolean' || !Array.isArray(parsed.use)) return null
  const use: string[] = []
  for (const p of parsed.use) {
    const n = typeof p === 'number' ? p : Number.parseInt(String(p), 10)
    if (!Number.isInteger(n) || n < 1 || n > shown.length) continue
    const id = shown[n - 1].id
    if (!use.includes(id)) use.push(id)
  }
  const lookFor = (Array.isArray(parsed.lookFor) ? parsed.lookFor : [])
    .map((x) => clean(String(x)).slice(0, 80))
    .filter((x) => x.length >= 3)
    .slice(0, 4)
  return {
    enough: parsed.enough,
    use: use.slice(0, MAX_USE),
    lookFor,
    reason: clean(typeof parsed.reason === 'string' ? parsed.reason : '').slice(0, 200)
  }
}

const VERDICT_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    enough: { type: Type.BOOLEAN },
    use: { type: Type.ARRAY, items: { type: Type.INTEGER } },
    lookFor: { type: Type.ARRAY, items: { type: Type.STRING } },
    reason: { type: Type.STRING }
  },
  required: ['enough', 'use', 'lookFor', 'reason']
}

/** The production judge: the cheap "scan" model through llm-router (429 rotation + failover). */
export function createGroundingJudge(apiKey: string | undefined, backupApiKey?: string): GroundingJudge | undefined {
  const key = (apiKey || '').trim()
  if (!key) return undefined
  return async (req) => {
    const { systemInstruction, promptText, shown } = buildJudgePrompt(req)
    const res = await generateStructuredJson({
      apiKey: key,
      backupApiKey: backupApiKey && backupApiKey.trim() ? backupApiKey : undefined,
      tier: 'turbo',
      taskRole: 'scan',
      systemInstruction,
      promptText,
      geminiSchema: detectProviderFromKey(key) === 'gemini' ? VERDICT_SCHEMA : undefined,
      thinkingLevel: 'LOW',
      maxOutputTokens: 512,
      signal: req.signal
    })
    const verdict = parseJudgeVerdict(res.text, shown)
    if (!verdict) throw new Error('unreadable judge answer')
    return verdict
  }
}

export interface JudgeBudget {
  remaining: number
}

/** Asks the judge once, bounded by budget and a timeout. Never throws: null = keep the rule result. */
export async function askGroundingJudge(
  judge: GroundingJudge | undefined,
  req: JudgeRequest,
  budget: JudgeBudget,
  onLog?: (level: 'info' | 'warn', msg: string) => void,
  timeoutMs = JUDGE_TIMEOUT_MS
): Promise<JudgeVerdict | null> {
  if (!judge || budget.remaining <= 0 || req.signal.aborted) return null
  budget.remaining--
  const timeout = new AbortController()
  const onAbort = (): void => timeout.abort()
  req.signal.addEventListener('abort', onAbort, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      judge({ ...req, signal: timeout.signal }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timeout.abort()
          reject(new Error(`no answer within ${Math.round(timeoutMs / 1000)} s`))
        }, timeoutMs)
      })
    ])
  } catch (err) {
    if (!req.signal.aborted) {
      onLog?.('warn', `[Judge] Unavailable (${(err instanceof Error ? err.message : String(err)).slice(0, 120)}) — keeping the rule-based choice`)
    }
    return null
  } finally {
    if (timer) clearTimeout(timer)
    req.signal.removeEventListener('abort', onAbort)
  }
}

/**
 * The judge's "use" list with the rules as guard rails. Pure.
 *  - the assignment's own page never reaches the writer (`isSelf`)
 *  - a saved source covering a unit the prompt names is kept even if the judge left it out
 *  - a whole-course prompt keeps content from at least 2 units when saved content has them
 *  - a thin lecture page is dropped when real content for the same unit is already chosen
 * Returns null when nothing usable is left (caller keeps the rule package).
 */
export function applyJudgeGuardRails(p: {
  useIds: string[]
  saved: CourseContextSnippet[]
  isSelf: (s: CourseContextSnippet) => boolean
  /** Saved sources that cover a unit the prompt names (from the rule-side coverage check) */
  namedUnitSources: CourseContextSnippet[]
  courseWide: boolean
}): CourseContextSnippet[] | null {
  const byId = new Map(p.saved.map((s) => [s.id, s] as const))
  const out: CourseContextSnippet[] = []
  const add = (s: CourseContextSnippet | undefined): void => {
    if (s && !p.isSelf(s) && !out.includes(s)) out.push(s)
  }
  for (const id of p.useIds) add(byId.get(id))
  for (const s of p.namedUnitSources) add(s)
  // A thin lecture page next to the real deck/reading for the same unit adds nothing (ECON 320 judged
  // replay: "Week 14: Lecture Video and Slides" sent beside the Week 14 deck)
  const unitHasContent = (u: number | null, self: CourseContextSnippet): boolean =>
    u !== null && out.some((o) => o !== self && unitNumberOf(o.title) === u && !isThinLectureShell(o) && !isAdministrativeSource(o))
  for (let i = out.length - 1; i >= 0; i--) {
    if (isThinLectureShell(out[i]) && unitHasContent(unitNumberOf(out[i].title), out[i])) out.splice(i, 1)
  }
  if (p.courseWide) {
    const content = (s: CourseContextSnippet): boolean => !isAdministrativeSource(s) && !isThinLectureShell(s)
    const units = (): Set<number> => new Set(out.filter(content).map((s) => unitNumberOf(s.title)).filter((u): u is number => u !== null))
    const others = p.saved
      .filter((s) => content(s) && !out.includes(s) && !p.isSelf(s) && unitNumberOf(s.title) !== null)
      .sort((a, b) => b.excerpt.length - a.excerpt.length)
    for (const s of others) {
      if (units().size >= 2) break
      if (!units().has(unitNumberOf(s.title) as number)) out.push(s)
    }
  }
  return out.length ? out.slice(0, MAX_USE + 2) : null
}
