/**
 * Outside research for deliverables whose instructions ask for it (benchmark D1, 2026-12-10).
 *
 * A normal model call can't look anything up: asked for "articles", it can only produce citations
 * from memory, often invented. The reference check rightly removes those, which left the app's
 * References thin, and a copy-paste chatbot answer with plausible fake references graded better.
 *
 * When the instructions ask for outside sources, ONE Gemini call with the built-in Google Search
 * tool finds a few credible pages and their key facts. A source is kept only if it was ACTUALLY
 * RETRIEVED by the search (its site is among the pages Google returned, after following Google's
 * redirect to the real URL); anything the model lists from memory is dropped. The kept sources go
 * to the writer as citable material, so the reference check accepts them and still drops the rest.
 *
 * Bounded: at most one search call per deliverable, ≤6 page fetches (8 s each, public pages only,
 * no student data sent). Never throws: no key / non-Gemini provider / daily search cap / timeout →
 * null, and the caller tells the student outside sources weren't added.
 */
import { detectProviderFromKey, generateStructuredJson, type LlmWebSource } from '../../llm-router'
import { researchOpenSources } from './open-research'

export const MAX_RESEARCH_SOURCES = 5
/**
 * Google's search tool is "Not available" on the free tier for Gemini 3.x (pricing page, checked
 * 2026-12-10), and Gemini 2.5 Flash-Lite, the one free-tier model with a search allowance, is "no
 * longer available to new users". So on a free key the search is refused: after one refusal the
 * app stops asking for a while, so it doesn't spend calls on a refusal every run.
 */
export const SEARCH_REFUSAL_BACKOFF_MS = 12 * 60 * 60 * 1000
const searchRefusedUntil = new Map<string, number>()

function keyTag(apiKey: string): string {
  const k = apiKey.trim()
  return `${k.length}:${k.slice(-6)}`
}

/** Tests only. */
export function resetSearchRefusals(): void {
  searchRefusedUntil.clear()
}
const MAX_PAGES_TO_RESOLVE = 6
export const RESEARCH_FETCH_TIMEOUT_MS = 8_000
const RESEARCH_CALL_TIMEOUT_MS = 90_000

/** Course-internal material, not outside research ("use the assigned articles in Module 3"). */
const COURSE_INTERNAL_RE = /\b(?:assigned|course|class|module|textbook|lecture|syllabus|week\s*\d+|chapter\s*\d+|provided|posted)\b/i

const RESEARCH_ASK_RES = [
  /\b(?:use|using|find|finding|cite|citing|include|including|draw\s+on|support\w*|back\w*\s+up|reference|research(?:ing)?)\b[^.\n]{0,40}?\b(?:articles?|news(?:\s+stories)?|outside\s+sources?|external\s+sources?|credible\s+sources?|scholarly\s+sources?|peer[- ]reviewed|reports?|statistics|studies|blogs?|websites?)\b/i,
  /\b(?:outside|external|additional|credible|reputable|scholarly|peer[- ]reviewed|academic|online)\s+(?:sources?|research|articles?|literature|data)\b/i,
  /\b(?:do|conduct|perform)\s+(?:some\s+|your\s+own\s+)?research\b/i
]

/** True when the instructions ask the student to bring in outside sources (articles, data, reports). */
export function asksForOutsideResearch(text: string): boolean {
  for (const re of RESEARCH_ASK_RES) {
    const global = new RegExp(re.source, 'gi')
    for (const m of (text || '').matchAll(global)) {
      const around = (text || '').slice(m.index ?? 0, (m.index ?? 0) + m[0].length + 40).split(/[.\n]/)[0]
      if (!COURSE_INTERNAL_RE.test(around)) return true
    }
  }
  return false
}

export function buildResearchPrompt(params: { assignmentTitle: string; courseName: string; instructions: string }): {
  system: string
  prompt: string
} {
  const system = [
    "You research outside sources for a university student's assignment, using Google Search.",
    'Find 3-5 credible, public sources (government agencies, universities and research centres, established news outlets, industry or statistics bodies) that answer the parts of the assignment that call for outside research — recent where it matters.',
    'Use ONLY pages your searches return. For each source write exactly:',
    'SOURCE: <page or article title> | <publisher or organization> | <year published, or n.d.> | <website domain, e.g. example.gov>',
    '- <a key fact, finding or figure stated on that page, with its number and date if any>',
    '- <another key fact>',
    'Give 2-4 facts per source, each stated as the source states it. No introduction, no conclusion, no advice — only SOURCE blocks.'
  ].join('\n')
  const prompt = [
    params.courseName ? `Course: ${params.courseName}` : '',
    `Assignment: ${params.assignmentTitle}`,
    '<instructions>',
    params.instructions.slice(0, 6_000),
    '</instructions>',
    'Search now and return the SOURCE blocks.'
  ]
    .filter(Boolean)
    .join('\n')
  return { system, prompt }
}

export interface ResearchNote {
  title: string
  publisher: string
  year: string
  domain: string
  facts: string[]
}

export function parseResearchNotes(text: string): ResearchNote[] {
  const notes: ResearchNote[] = []
  let current: ResearchNote | null = null
  for (const raw of (text || '').split('\n')) {
    const line = raw.trim()
    const head = line.match(/^\**\s*SOURCE\s*:?\**\s*:?\s*(.+)$/i)
    if (head) {
      const [title = '', publisher = '', year = '', domain = ''] = head[1].split('|').map((p) => p.replace(/\*+/g, '').trim())
      current = { title, publisher, year: /^\d{4}$/.test(year) ? year : 'n.d.', domain: domainOf(domain), facts: [] }
      if (current.title) notes.push(current)
      continue
    }
    const fact = line.match(/^[-*•]\s+(.+)$/)
    if (fact && current) current.facts.push(fact[1].trim())
  }
  return notes.filter((n) => n.facts.length > 0)
}

/** Bare host of a URL or domain string ("https://www.example.gov/x" → "example.gov"). */
export function domainOf(value: string): string {
  const v = String(value || '').trim().toLowerCase()
  if (!v) return ''
  try {
    return new URL(/^[a-z]+:\/\//.test(v) ? v : `https://${v}`).hostname.replace(/^www\./, '')
  } catch {
    return v.replace(/^www\./, '').replace(/\/.*$/, '')
  }
}

function sameSite(a: string, b: string): boolean {
  if (!a || !b) return false
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)
}

export interface ResolvedPage {
  url: string
  domain: string
  pageTitle?: string
}

export type PageFetcher = (uri: string, timeoutMs: number) => Promise<{ finalUrl: string; html: string } | null>

/** Follows Google's redirect link to the real page and reads its <title> (first 200 KB only). */
export const fetchPublicPage: PageFetcher = async (uri, timeoutMs) => {
  try {
    const res = await fetch(uri, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return { finalUrl: res.url || uri, html: '' }
    const reader = res.body?.getReader()
    let html = ''
    if (reader) {
      const decoder = new TextDecoder()
      while (html.length < 200_000) {
        const { done, value } = await reader.read()
        if (done) break
        html += decoder.decode(value, { stream: true })
        if (/<\/title>/i.test(html)) break
      }
      await reader.cancel().catch(() => undefined)
    }
    return { finalUrl: res.url || uri, html }
  } catch {
    return null
  }
}

function pageTitleFrom(html: string): string | undefined {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  if (!m) return undefined
  const t = m[1]
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length >= 8 ? t : undefined
}

export async function resolveWebSources(webSources: LlmWebSource[], fetchPage: PageFetcher = fetchPublicPage): Promise<ResolvedPage[]> {
  const pages = await Promise.all(
    webSources.slice(0, MAX_PAGES_TO_RESOLVE).map(async (s): Promise<ResolvedPage | null> => {
      const got = await fetchPage(s.uri, RESEARCH_FETCH_TIMEOUT_MS)
      const url = got?.finalUrl && !/vertexaisearch|grounding-api-redirect/.test(got.finalUrl) ? got.finalUrl : ''
      // Without the real URL we only know the site Google named; that still proves retrieval
      const domain = domainOf(url) || domainOf(s.title)
      if (!domain) return null
      return { url, domain, pageTitle: got?.html ? pageTitleFrom(got.html) : undefined }
    })
  )
  return pages.filter((p): p is ResolvedPage => Boolean(p))
}

export interface ResearchSource {
  title: string
  publisher: string
  year: string
  url: string
  facts: string[]
  citation: string
}

/** Keeps only notes whose site the search actually retrieved; the real URL/title come from the page. */
export function matchResearchSources(notes: ResearchNote[], pages: ResolvedPage[]): ResearchSource[] {
  const out: ResearchSource[] = []
  const usedUrls = new Set<string>()
  for (const note of notes) {
    if (out.length >= MAX_RESEARCH_SOURCES) break
    const candidates = pages.filter((p) => sameSite(p.domain, note.domain))
    if (candidates.length === 0) continue
    const page = candidates.find((p) => p.url && !usedUrls.has(p.url)) ?? candidates[0]
    if (page.url && usedUrls.has(page.url)) continue
    if (page.url) usedUrls.add(page.url)
    const title = (page.pageTitle || note.title).replace(/\s+[|–—-]\s+[^|–—-]{2,40}$/, '').trim() || note.title
    const publisher = note.publisher || page.domain
    const url = page.url || `https://${page.domain}`
    out.push({
      title,
      publisher,
      year: note.year,
      url,
      facts: note.facts.slice(0, 4),
      citation: `${publisher}. (${note.year}). ${title}. ${url}`
    })
  }
  return out
}

export function buildResearchBlock(sources: ResearchSource[], origin: 'web' | 'open' = 'web'): string {
  if (sources.length === 0) return ''
  return [
    origin === 'open'
      ? "OUTSIDE RESEARCH (found in open research databases for this assignment's research questions; real records that were retrieved, facts taken from their abstracts/summaries)."
      : "OUTSIDE RESEARCH (found by web search for this assignment's research questions; real pages that were retrieved).",
    'Use these where the instructions ask for articles/sources/data. Cite each source you use EXACTLY as its "Cite as" line, and state only the facts listed for it.',
    ...sources.flatMap((s, i) => [
      `[W${i + 1}] ${s.title} — ${s.publisher}, ${s.year}`,
      `Cite as: ${s.citation}`,
      ...s.facts.map((f) => `- ${f}`)
    ])
  ].join('\n')
}

export interface OutsideResearch {
  block: string
  sources: ResearchSource[]
  queries: string[]
}

export type WebSearchCall = (req: { system: string; prompt: string; signal: AbortSignal }) => Promise<{
  text: string
  webSources?: LlmWebSource[]
  searchQueries?: string[]
}>

export async function researchWithGoogleSearch(params: {
  apiKey: string
  backupApiKey?: string
  assignmentTitle: string
  courseName: string
  instructions: string
  signal: AbortSignal
  onLog?: (level: 'info' | 'warn' | 'success', message: string) => void
  /** Injected for tests; defaults to the router with Google Search on. */
  search?: WebSearchCall
  fetchPage?: PageFetcher
}): Promise<OutsideResearch | null> {
  const { apiKey, backupApiKey, signal, onLog } = params
  if (!params.search && (!apiKey.trim() || detectProviderFromKey(apiKey) !== 'gemini')) {
    onLog?.('info', '[Research] Google search needs a Gemini key — using open research databases')
    return null
  }
  const refusedUntil = searchRefusedUntil.get(keyTag(apiKey)) ?? 0
  if (refusedUntil > Date.now()) {
    onLog?.('info', '[Research] Google search was refused on this key earlier — not asking again yet; using open research databases')
    return null
  }
  const { system, prompt } = buildResearchPrompt(params)
  const search: WebSearchCall =
    params.search ??
    (async (req) =>
      generateStructuredJson({
        apiKey,
        backupApiKey,
        tier: 'turbo',
        taskRole: 'scan',
        webSearch: true,
        systemInstruction: req.system,
        promptText: req.prompt,
        thinkingLevel: 'LOW',
        maxOutputTokens: 4_000,
        signal: req.signal
      }))
  const timeout = AbortSignal.timeout(RESEARCH_CALL_TIMEOUT_MS)
  const combined = AbortSignal.any([signal, timeout])
  try {
    onLog?.('info', '[Research] Instructions ask for outside sources — trying Google search once')
    const res = await search({ system, prompt, signal: combined })
    const retrieved = res.webSources ?? []
    if (retrieved.length === 0) {
      onLog?.('warn', '[Research] Google search returned no pages — trying open research databases')
      return null
    }
    const notes = parseResearchNotes(res.text)
    const pages = await resolveWebSources(retrieved, params.fetchPage)
    const sources = matchResearchSources(notes, pages)
    const dropped = notes.length - sources.length
    if (sources.length === 0) {
      onLog?.('warn', `[Research] None of the ${notes.length} listed source(s) matched a retrieved page — trying open research databases`)
      return null
    }
    onLog?.(
      'success',
      `[Research] ${sources.length} retrieved source(s): ${sources.map((s) => s.publisher).join('; ').slice(0, 200)}${dropped > 0 ? ` (${dropped} not retrieved, dropped)` : ''}`
    )
    return { block: buildResearchBlock(sources), sources, queries: res.searchQueries ?? [] }
  } catch (err) {
    if (signal.aborted) throw err
    const msg = err instanceof Error ? err.message : String(err)
    // Name the quota that refused (e.g. a search-specific free-tier limit) — the head of the message is generic
    // The message may be raw or JSON-escaped JSON ("quotaId": "…" or \"quotaId\": \"…\")
    const quota = [...msg.matchAll(/quota(?:Metric|Id)\\*"\s*:\s*\\*"([^"\\]+)/g)].map((m) => m[1].split('/').pop()).filter(Boolean)
    const why = timeout.aborted
      ? 'timed out'
      : quota.length > 0
        ? `${/\b429\b|RESOURCE_EXHAUSTED/.test(msg) ? '429 ' : ''}quota: ${[...new Set(quota)].join(', ').slice(0, 160)}`
        : msg.slice(0, 140)
    // Quota (429) or model refusal (403/404): the key can't search — stop asking for a while
    if (/\b(?:429|403|404)\b|RESOURCE_EXHAUSTED|PERMISSION_DENIED|NOT_FOUND|not available/i.test(msg)) {
      searchRefusedUntil.set(keyTag(apiKey), Date.now() + SEARCH_REFUSAL_BACKOFF_MS)
    }
    onLog?.('warn', `[Research] Google search unavailable (${why}) — trying open research databases`)
    if (quota.length === 0 && !timeout.aborted) {
      // Diagnostic: which limit refused (key-like strings redacted)
      const detail = msg.replace(/AIza[\w-]{8,}/g, '[key]').replace(/\s+/g, ' ')
      const at = detail.search(/violations|quota_?(?:metric|id)|QuotaFailure|details/i)
      if (at >= 0) onLog?.('info', `[Research] Refusal detail: ${detail.slice(at, at + 500)}`)
    }
    return null
  }
}

/** Step shown to the student when the instructions ask for outside sources and none could be added. */
export const RESEARCH_MISSING_STEP =
  'The instructions ask for outside sources (articles, data or reports), and none could be searched for this draft. Add 2–3 credible sources to the slides and the References.'

/**
 * Outside research: Google search first (keys that allow it), then the free open databases
 * (OpenAlex, Wikipedia) — which is what runs on the app's free key. Never throws except on cancel.
 */
export async function researchOutsideSources(
  params: Parameters<typeof researchWithGoogleSearch>[0] & {
    /** Injected for tests; defaults to the open-database search. */
    openResearch?: (p: Parameters<typeof researchWithGoogleSearch>[0]) => Promise<OutsideResearch | null>
  }
): Promise<OutsideResearch | null> {
  const viaGoogle = await researchWithGoogleSearch(params)
  if (viaGoogle) return viaGoogle
  if (params.signal.aborted) return null
  return (params.openResearch ?? researchOpenSources)(params)
}
