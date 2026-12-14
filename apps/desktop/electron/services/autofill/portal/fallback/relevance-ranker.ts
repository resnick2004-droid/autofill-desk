/**
 * FALLBACK ONLY (roadmap R2): part of the click-navigation course lookup
 * (portal/fallback/reactive-grounding.ts), used for portals with no course connector or when the course
 * tree had nothing for the task. A run whose course-first step handed over a package never calls
 * this; the eval fails a case that does (`fallback-helper`).
 */
import { Type, type Schema } from '@google/genai'
import { detectProviderFromKey, generateStructuredJson } from '../../llm-router'
import { rankCandidatesBm25 } from '../course/local-search'
import type { CourseContextSnippet } from '../course/course-context-store'
import { isAdministrativeSource, isThinLectureShell, unitNumberOf } from '../course/course-span'
import { isUnsafeNavLabel } from './ai-course-navigator'

/**
 * Relevance by meaning, not shared words.
 *
 * Rule-based grounding decides what course material is relevant by word overlap ("pollution" in the
 * prompt ↔ "pollution" in a page title). That misses material that is clearly relevant but worded
 * differently ("Week 7: Externalities"), and for whole-course prompts it can only spread blindly
 * across the term. This module asks a small, cheap model to make two decisions instead:
 *
 *  - **open**: which unread course pages / table-of-contents sections to open, and
 *  - **package**: which saved course sources go to the writer.
 *
 * The rules stay as filters: only candidates that already passed them (no admin/to-do pages, no
 * controls that save, no stubs, nothing already read) are shown. The model only re-orders and
 * narrows that list. Any failure — no key, timeout, rate limit, unparseable answer — returns null
 * and the caller keeps the rule order: ranking is optional and never stalls or cancels the task.
 */

export type RelevancePurpose = 'open' | 'package'

export interface RelevanceCandidate {
  id: string
  label: string
  /** Short extra context: a link's surrounding text or the first lines of a saved source */
  detail?: string
}

export interface RelevanceRequest {
  purpose: RelevancePurpose
  assignmentTitle: string
  /** The assignment prompt / page text (trimmed here) */
  prompt: string
  courseWide: boolean
  /** Week-by-week schedule and learning objectives from the syllabus, when saved */
  courseOutline?: string
  candidates: RelevanceCandidate[]
  want: number
  signal: AbortSignal
}

export interface RelevanceChoice {
  /** Candidate ids, most useful first */
  ids: string[]
  reason: string
}

export type RelevanceRanker = (req: RelevanceRequest) => Promise<RelevanceChoice>

/** One call to decide what to open, one to decide what to send: bounded per grounding run. */
export const MAX_RANKING_CALLS_PER_RUN = 2
export const RANKING_TIMEOUT_MS = 20_000
const MAX_CANDIDATES = 40
const PROMPT_CHARS = 1500
const OUTLINE_CHARS = 800
const DETAIL_CHARS = 220

const clean = (s: string): string => (s || '').replace(/\s+/g, ' ').trim()

export function buildRelevancePrompt(req: RelevanceRequest): {
  systemInstruction: string
  promptText: string
  shown: RelevanceCandidate[]
} {
  const shown = req.candidates.slice(0, MAX_CANDIDATES)
  const want = Math.max(1, Math.min(req.want, shown.length))
  const task =
    req.purpose === 'open'
      ? 'The items are pages or sections of the course site that have not been read yet. Choose which to open.'
      : 'The items are course materials already saved. Choose which to give the writer as reference.'
  const scope = req.courseWide
    ? 'This prompt is about the whole course. Choose the items that best let the student answer it, from different parts of the term. Prefer substantive topic lectures and readings over introduction, review, exam or administration items.'
    : "Choose the items whose content would directly help complete this assignment: its own instructions or rubric if present, AND the course lectures/readings whose concepts the work should apply (course concepts make the work specific and citable)."
  const systemInstruction = [
    'You choose which course materials a student needs for one assignment.',
    'Judge by meaning, not by shared words: a lecture titled "Externalities" is relevant to a prompt about pollution even though no word matches.',
    task,
    scope,
    `Pick at most ${want}, most useful first. Picking fewer is fine when the rest would not help.`,
    'Reply with JSON only: {"picks": [item numbers], "reason": "one short sentence"}.'
  ].join('\n')

  const lines = shown.map((c, i) => {
    const detail = clean(c.detail || '').slice(0, DETAIL_CHARS)
    return `${i + 1}. ${clean(c.label).slice(0, 160)}${detail ? ` — ${detail}` : ''}`
  })
  const outline = clean(req.courseOutline || '').slice(0, OUTLINE_CHARS)
  const head = [
    `Assignment: ${clean(req.assignmentTitle).slice(0, 200)}`,
    `Prompt: ${clean(req.prompt).slice(0, PROMPT_CHARS)}`
  ]
  if (outline) head.push(`Course outline (from the syllabus): ${outline}`)
  const promptText = [...head, '', 'Items:', ...lines].join('\n')
  return { systemInstruction, promptText, shown }
}

/** Reads the model's answer: valid, unique item numbers only, capped at `want`. Null when unusable. */
export function parseRelevanceChoice(
  text: string,
  shown: RelevanceCandidate[],
  want: number
): RelevanceChoice | null {
  const raw = (text || '').replace(/```(?:json)?/gi, '')
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: { picks?: unknown; reason?: unknown }
  try {
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return null
  }
  if (!Array.isArray(parsed.picks)) return null
  const ids: string[] = []
  for (const p of parsed.picks) {
    const n = typeof p === 'number' ? p : Number.parseInt(String(p), 10)
    if (!Number.isInteger(n) || n < 1 || n > shown.length) continue
    const id = shown[n - 1].id
    if (!ids.includes(id)) ids.push(id)
    if (ids.length >= want) break
  }
  return { ids, reason: clean(typeof parsed.reason === 'string' ? parsed.reason : '').slice(0, 200) }
}

const CHOICE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    picks: { type: Type.ARRAY, items: { type: Type.INTEGER } },
    reason: { type: Type.STRING }
  },
  required: ['picks', 'reason']
}

/** The production ranker: the cheap "scan" model through llm-router (429 rotation + failover). */
export function createRelevanceRanker(apiKey: string | undefined, backupApiKey?: string): RelevanceRanker | undefined {
  const key = (apiKey || '').trim()
  if (!key) return undefined
  return async (req) => {
    const { systemInstruction, promptText, shown } = buildRelevancePrompt(req)
    const res = await generateStructuredJson({
      apiKey: key,
      backupApiKey: backupApiKey && backupApiKey.trim() ? backupApiKey : undefined,
      tier: 'turbo',
      taskRole: 'scan',
      systemInstruction,
      promptText,
      geminiSchema: detectProviderFromKey(key) === 'gemini' ? CHOICE_SCHEMA : undefined,
      thinkingLevel: 'LOW',
      maxOutputTokens: 256,
      signal: req.signal
    })
    const choice = parseRelevanceChoice(res.text, shown, Math.max(1, req.want))
    if (!choice) throw new Error('unreadable ranking answer')
    return choice
  }
}

export interface RankingBudget {
  remaining: number
}

/**
 * Asks the ranker once, bounded by the per-run budget and a timeout. Returns chosen ids (best first)
 * or null — the caller then keeps the rule order. Never throws.
 */
export async function askRelevanceRanker(
  ranker: RelevanceRanker | undefined,
  req: Omit<RelevanceRequest, 'signal'> & { signal: AbortSignal },
  budget: RankingBudget,
  onLog?: (level: 'info' | 'warn', msg: string) => void,
  timeoutMs = RANKING_TIMEOUT_MS
): Promise<RelevanceChoice | null> {
  if (req.signal.aborted || req.candidates.length === 0) return null
  // Fast zero-token local BM25 short-circuit (Wave 1 T3): when lexical relevance clearly separates
  // the top candidates, skip the extra LLM ranking call entirely (saves RPM & latency).
  if (req.candidates.length > req.want && !req.courseWide) {
    const bm25 = rankCandidatesBm25(
      `${req.assignmentTitle} ${req.prompt.slice(0, 1200)}`,
      req.candidates.map((c) => ({ id: c.id, title: c.label, hint: c.detail })),
      req.want
    )
    if (bm25.highConfidence && bm25.ids.length > 0) {
      onLog?.('info', `[Ranker] Local BM25 selected ${bm25.ids.length} source(s) in <5ms (0 API calls, score ${bm25.topScore}).`)
      return { ids: bm25.ids, reason: 'high-confidence local BM25 match' }
    }
  }
  if (!ranker || budget.remaining <= 0) return null
  budget.remaining--
  const timeout = new AbortController()
  const onAbort = (): void => timeout.abort()
  req.signal.addEventListener('abort', onAbort, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const choice = await Promise.race([
      ranker({ ...req, signal: timeout.signal }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timeout.abort()
          reject(new Error(`no answer within ${Math.round(timeoutMs / 1000)} s`))
        }, timeoutMs)
      })
    ])
    const known = new Set(req.candidates.map((c) => c.id))
    const ids = choice.ids.filter((id) => known.has(id))
    if (ids.length === 0) {
      onLog?.('warn', '[Relevance] The ranking picked nothing usable — keeping the word-match order')
      return null
    }
    return { ids, reason: choice.reason }
  } catch (err) {
    if (!req.signal.aborted) {
      const msg = err instanceof Error ? err.message : String(err)
      onLog?.('warn', `[Relevance] Ranking unavailable (${msg.slice(0, 120)}) — keeping the word-match order`)
    }
    return null
  } finally {
    if (timer) clearTimeout(timer)
    req.signal.removeEventListener('abort', onAbort)
  }
}

/**
 * The AI's picks first, then (when `fill`) the rule picks until `want` is reached. Items the AI
 * didn't see are never dropped from the rule list by accident: `fill` restores them in rule order.
 */
export function mergeRanked<T>(
  ruleOrder: T[],
  byId: Map<string, T>,
  aiIds: string[] | null,
  want: number,
  fill: boolean
): T[] {
  if (!aiIds || aiIds.length === 0) return ruleOrder.slice(0, want)
  const out: T[] = []
  for (const id of aiIds) {
    const item = byId.get(id)
    if (item && !out.includes(item)) out.push(item)
    if (out.length >= want) return out
  }
  if (fill) {
    for (const item of ruleOrder) {
      if (out.length >= want) break
      if (!out.includes(item)) out.push(item)
    }
  }
  return out
}

// ── Spread across the term ──────────────────────────────────────────────────────────────────────

/** How many candidates a whole-course ranking orders, so each part of the term has ranked options. */
export const COURSE_WIDE_RANK_DEPTH = 10

/**
 * For a whole-course prompt: the best-ranked item from each third of the term (early / middle /
 * late), then the rest in rank order. Live run 11 (2026-12-10): asked to spread, the model still
 * picked Weeks 3–7 of a 16-week course. A third the model ranked nothing from gets its most
 * substantial item (`weight`). Courses without numbered units keep the rank order. Pure.
 */
export function spreadAcrossTerm<T>(
  ranked: T[],
  pool: T[],
  unitOf: (item: T) => number | null,
  want: number,
  weight: (item: T) => number = () => 0
): T[] {
  const units = pool.map(unitOf).filter((u): u is number => u !== null)
  if (want < 3 || units.length < 3) return ranked.slice(0, want)
  const lo = Math.min(...units)
  const hi = Math.max(...units)
  if (hi - lo < 2) return ranked.slice(0, want)
  const thirdOf = (u: number): number => Math.min(2, Math.floor(((u - lo) / (hi - lo + 1)) * 3))
  const out: T[] = []
  for (let third = 0; third < 3; third++) {
    const inThird = (x: T): boolean => {
      const u = unitOf(x)
      return u !== null && thirdOf(u) === third
    }
    const pick = ranked.find(inThird) ?? pool.filter(inThird).sort((a, b) => weight(b) - weight(a))[0]
    if (pick !== undefined && !out.includes(pick)) out.push(pick)
  }
  for (const x of ranked) {
    if (out.length >= want) break
    if (!out.includes(x)) out.push(x)
  }
  return out.slice(0, want)
}

// ── Single-assignment package ───────────────────────────────────────────────────────────────────

/**
 * Package for one assignment: at most 2 framing sources (instructions, rubric, syllabus, to-do) and at
 * least 2 course-content sources when the course has them. Live 2026-12-10 (ECON 320 final project):
 * the ranking sent only the three instruction sources, so the deck applied no course concepts, cited
 * outside sources the reference check then removed, and lost its required References slide.
 * `ranked` is the model's order; `weight` fills content the model didn't rank. Pure.
 */
export function composeAssignmentPackage<T>(
  ranked: T[],
  pool: T[],
  want: number,
  isFrame: (item: T) => boolean,
  weight: (item: T) => number
): T[] {
  const frame = ranked.filter(isFrame).slice(0, 2)
  const contentPool = pool.filter((x) => !isFrame(x))
  const minContent = Math.min(2, contentPool.length)
  const content = ranked.filter((x) => !isFrame(x)).slice(0, Math.max(minContent, want - frame.length))
  if (content.length < minContent) {
    for (const x of [...contentPool].sort((a, b) => weight(b) - weight(a))) {
      if (content.length >= minContent) break
      if (!content.includes(x)) content.push(x)
    }
  }
  return [...frame.slice(0, Math.max(0, want - content.length)), ...content].slice(0, Math.max(want, minContent))
}

// ── Course outline ──────────────────────────────────────────────────────────────────────────────

const OUTLINE_LINE_RE =
  /\b(?:week|unit|module|chapter|lecture|topic|session)\s*\d{1,2}\b|\b(?:learning\s+)?(?:objectives?|outcomes?)\b|\bstudents\s+will\b/i

/**
 * The syllabus lines that say what each week covers and what the course is for — the context a
 * ranker needs when unit labels are bare ("Week 7"). Pure.
 */
export function courseOutlineFrom(snippets: Array<Pick<CourseContextSnippet, 'sourceKind' | 'excerpt' | 'title'>>): string {
  const syllabus = snippets.find((s) => s.sourceKind === 'syllabus') || snippets.find((s) => /\bsyllabus\b/i.test(s.title))
  if (!syllabus) return ''
  const lines = syllabus.excerpt
    .split(/\n+|(?<=\.)\s+(?=(?:Week|Unit|Module|Chapter)\s*\d)/)
    .map(clean)
    .filter((l) => l.length >= 8 && l.length <= 240 && OUTLINE_LINE_RE.test(l))
  const out: string[] = []
  let used = 0
  for (const l of lines) {
    if (used + l.length + 2 > OUTLINE_CHARS) break
    out.push(l)
    used += l.length + 2
  }
  return out.join('; ')
}

// ── Candidates ──────────────────────────────────────────────────────────────────────────────────

/** Table-of-contents entries a ranker may choose to expand: safe to click, not admin, unique. */
export function navEntryCandidates(entries: Array<{ text: string }>, courseWide: boolean): RelevanceCandidate[] {
  const seen = new Set<string>()
  const out: RelevanceCandidate[] = []
  for (const e of entries) {
    const label = clean(e.text)
    const key = label.toLowerCase()
    if (!label || label.length > 160 || seen.has(key)) continue
    if (isUnsafeNavLabel(label)) continue
    if (courseWide && isAdministrativeSource({ title: label })) continue
    seen.add(key)
    out.push({ id: key, label })
  }
  return out
}

/**
 * The saved sources a ranker may send to the writer. Whole-course prompts leave admin pages and the
 * syllabus out of the choice (the syllabus is appended as background either way).
 */
export function packageCandidates<T extends Pick<CourseContextSnippet, 'id' | 'title' | 'sourceKind' | 'excerpt' | 'fetchedAt'>>(
  saved: T[],
  courseWide: boolean
): T[] {
  if (!courseWide) {
    // A short lecture page around a deck isn't material once real sources exist (live: the Week 1
    // page shell went to the deck writer next to the Week 1 deck itself)
    const recent = [...saved].sort((a, b) => b.fetchedAt - a.fetchedAt)
    const substantive = recent.filter((s) => isAdministrativeSource(s) || !isThinLectureShell(s))
    const contentLeft = substantive.filter((s) => !isAdministrativeSource(s)).length
    return (contentLeft >= 3 ? substantive : recent).slice(0, MAX_CANDIDATES)
  }
  // Whole-course: one source per week (the most substantial — a deck over the page that links it)
  const content = saved.filter((s) => s.sourceKind !== 'syllabus' && !isAdministrativeSource(s))
  const perUnit = new Map<number, T>()
  const unnumbered: T[] = []
  for (const s of content) {
    const u = unitNumberOf(s.title)
    if (u === null) {
      unnumbered.push(s)
      continue
    }
    const prev = perUnit.get(u)
    if (!prev || s.excerpt.length > prev.excerpt.length) perUnit.set(u, s)
  }
  const all = [...[...perUnit.entries()].sort((a, b) => a[0] - b[0]).map(([, s]) => s), ...unnumbered]
  // A short lecture page around a deck is not material to cite: once enough real sources exist, leave
  // such pages out (live run 12: the Week 5 page shell went to the writer, the Week 12 deck didn't)
  const substantive = all.filter((s) => !isThinLectureShell(s))
  return (substantive.length >= 3 ? substantive : all).slice(0, MAX_CANDIDATES)
}

export function packageCandidateView(s: Pick<CourseContextSnippet, 'id' | 'title' | 'sourceKind' | 'excerpt'>): RelevanceCandidate {
  return { id: s.id, label: `${s.title} (${s.sourceKind})`, detail: s.excerpt.slice(0, DETAIL_CHARS * 2) }
}

/**
 * Final order for an AI-chosen package. Whole-course: content in unit order (unnumbered after), then
 * the syllabus as background. Otherwise the AI's order (most useful first gets the larger share).
 */
export function orderChosenPackage<T extends Pick<CourseContextSnippet, 'title' | 'sourceKind' | 'excerpt'>>(
  chosen: T[],
  saved: T[],
  courseWide: boolean
): T[] {
  if (!courseWide) return chosen
  const unitOf = (s: T): number => unitNumberOf(s.title) ?? Number.MAX_SAFE_INTEGER
  const ordered = [...chosen].sort((a, b) => unitOf(a) - unitOf(b))
  const syllabus = saved.find((s) => s.sourceKind === 'syllabus')
  if (syllabus && !ordered.includes(syllabus)) ordered.push(syllabus)
  return ordered
}
