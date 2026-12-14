/**
 * Free outside research from open public databases (owner: "yes build the free research option").
 *
 * Google's search tool is refused on the app's free Gemini key (paid-only for Gemini 3.x), so when
 * the instructions ask for outside sources the app searches open databases itself — no key, no
 * account, no student data sent, only the assignment's topic words:
 *   - OpenAlex (scholarly works with abstracts, DOIs, authors, venues): api.openalex.org
 *   - Wikipedia (background summaries): en.wikipedia.org API (at most one source, background only)
 *
 * Two ordinary model calls on the app's free model: (1) turn the research asks into 2–3 short
 * queries; (2) pick the 3–5 most relevant results and extract facts ONLY from their retrieved text.
 * Every fact is then checked against that text (its numbers must appear there, and most of its
 * distinctive words), and unsupported facts are dropped. Citations are built from the database
 * record (authors, year, title, venue, DOI), never written by the model.
 *
 * Bounded: ≤3 queries × 2 databases, 8 s per request, ≤10 candidates shown. Never throws.
 */
import { Type, type Schema } from '@google/genai'
import { detectProviderFromKey, generateStructuredJson } from '../../llm-router'
import { MAX_RESEARCH_SOURCES, buildResearchBlock, type OutsideResearch, type ResearchSource } from './outside-research'
import {
  detectRequestedCitationStyle,
  formatCitationEntry,
  type CitationStyle
} from './citation-engine'

export const OPEN_RESEARCH_FETCH_TIMEOUT_MS = 8_000
const MAX_QUERIES = 3
const MAX_CANDIDATES = 10
const CANDIDATE_TEXT_CHARS = 1_200
const USER_AGENT = 'AutoFillDesk/1.0 (student study assistant; open-research)'

export interface OpenCandidate {
  id: string
  kind: 'scholarly' | 'encyclopedia'
  title: string
  year: string
  authors: string[]
  venue: string
  url: string
  /** Retrieved text the facts must come from (abstract or article summary). */
  text: string
}

export type JsonFetcher = (url: string, timeoutMs: number) => Promise<unknown | null>

export const fetchJsonPublic: JsonFetcher = async (url, timeoutMs) => {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

/** OpenAlex stores abstracts as word → positions; rebuild the text. */
export function abstractFromInvertedIndex(index: unknown): string {
  if (!index || typeof index !== 'object') return ''
  const slots: string[] = []
  for (const [word, positions] of Object.entries(index as Record<string, unknown>)) {
    if (!Array.isArray(positions)) continue
    for (const p of positions) if (typeof p === 'number' && p >= 0 && p < 5000) slots[p] = word
  }
  return slots.filter(Boolean).join(' ')
}

/** Strips anything that could identify a person from a query (emails, long digit runs). */
export function sanitizeQuery(q: string): string {
  return String(q || '')
    .replace(/\S+@\S+/g, ' ')
    .replace(/\d{5,}/g, ' ')
    .replace(/[^\p{L}\p{N}\s'’-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
}

export async function searchOpenAlex(query: string, fetchJson: JsonFetcher = fetchJsonPublic): Promise<OpenCandidate[]> {
  const q = sanitizeQuery(query)
  if (!q) return []
  const url =
    `https://api.openalex.org/works?search=${encodeURIComponent(q)}&per-page=5` +
    `&filter=has_abstract:true,from_publication_date:2005-01-01` +
    `&select=id,title,publication_year,doi,primary_location,authorships,abstract_inverted_index`
  const data = (await fetchJson(url, OPEN_RESEARCH_FETCH_TIMEOUT_MS)) as { results?: unknown[] } | null
  const out: OpenCandidate[] = []
  for (const raw of data?.results ?? []) {
    const w = raw as Record<string, any>
    const title = String(w?.title || '').trim()
    const text = abstractFromInvertedIndex(w?.abstract_inverted_index)
    if (!title || text.length < 200) continue
    const doi = String(w?.doi || '').trim()
    const landing = String(w?.primary_location?.landing_page_url || '').trim()
    out.push({
      id: `oa:${String(w?.id || title).split('/').pop()}`,
      kind: 'scholarly',
      title,
      year: w?.publication_year ? String(w.publication_year) : 'n.d.',
      authors: (Array.isArray(w?.authorships) ? w.authorships : [])
        .map((a: any) => String(a?.author?.display_name || '').trim())
        .filter(Boolean),
      venue: String(w?.primary_location?.source?.display_name || '').trim(),
      url: doi || landing || String(w?.id || ''),
      text: text.slice(0, 4_000)
    })
  }
  return out
}

export async function searchWikipedia(query: string, fetchJson: JsonFetcher = fetchJsonPublic): Promise<OpenCandidate[]> {
  const q = sanitizeQuery(query)
  if (!q) return []
  const list = (await fetchJson(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=2&format=json&origin=*`,
    OPEN_RESEARCH_FETCH_TIMEOUT_MS
  )) as { query?: { search?: Array<{ title?: string }> } } | null
  const out: OpenCandidate[] = []
  for (const hit of list?.query?.search ?? []) {
    const title = String(hit?.title || '').trim()
    if (!title) continue
    const page = (await fetchJson(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`,
      OPEN_RESEARCH_FETCH_TIMEOUT_MS
    )) as { extract?: string; content_urls?: { desktop?: { page?: string } }; type?: string } | null
    const text = String(page?.extract || '').trim()
    if (!page || page.type === 'disambiguation' || text.length < 200) continue
    out.push({
      id: `wp:${title}`,
      kind: 'encyclopedia',
      title,
      year: 'n.d.',
      authors: [],
      venue: 'Wikipedia',
      url: page.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
      text: text.slice(0, 4_000)
    })
  }
  return out
}

function surname(name: string): string {
  const parts = name.trim().split(/\s+/)
  return parts[parts.length - 1] || name
}

function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, -1)
    .map((p) => `${p[0]}.`)
    .join(' ')
}

/** Citation built from the database record (never from model text); supports APA/MLA/Chicago/Harvard/IEEE/Vancouver. */
export function openCitation(c: OpenCandidate, style?: CitationStyle): string {
  if (style && style !== 'apa') {
    const doiMatch = c.url.match(/doi\.org\/(10\.\d{4,9}\/\S+)/i)
    return formatCitationEntry(
      {
        id: c.id,
        title: c.title,
        authors: c.kind === 'encyclopedia' ? ['Wikipedia'] : c.authors,
        year: c.year,
        venue: c.venue,
        doi: doiMatch?.[1],
        url: c.url,
        kind: c.kind === 'encyclopedia' ? 'encyclopedia' : 'article-journal'
      },
      style
    )
  }
  if (c.kind === 'encyclopedia') return `Wikipedia. (n.d.). ${c.title}. ${c.url}`
  const names = c.authors.slice(0, 3).map((a) => `${surname(a)}, ${initials(a)}`.replace(/,\s*$/, ''))
  const authorText =
    names.length === 0 ? '' : c.authors.length > 3 ? `${names.join(', ')}, et al.` : names.length > 1 ? `${names.slice(0, -1).join(', ')}, & ${names[names.length - 1]}` : names[0]
  const head = authorText ? `${authorText} (${c.year}). ` : `${c.title}. (${c.year}). `
  const title = authorText ? `${c.title}. ` : ''
  return `${head}${title}${c.venue ? `${c.venue}. ` : ''}${c.url}`.trim()
}

const STOP = new Set(
  'the a an and or of in on for to with by from as at is are was were be been this that these those it its their there which who whom whose than then into over under about between during after before more most less least such also can could may might will would should has have had not no'.split(
    ' '
  )
)

function contentWords(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}][\p{L}'-]{2,}/gu) || []).filter((w) => !STOP.has(w))
}

/**
 * Is the fact supported by the retrieved text? Every number in it must appear in the text, and at
 * least 60% of its distinctive words (light stemming) must too. Rejects facts the model wrote from
 * memory instead of the source it was shown.
 */
export function factSupported(fact: string, sourceText: string): boolean {
  const src = sourceText.toLowerCase()
  const numbers = fact.match(/\d+(?:[.,]\d+)?/g) || []
  for (const n of numbers) {
    if (!src.includes(n.toLowerCase())) return false
  }
  const words = [...new Set(contentWords(fact))]
  if (words.length === 0) return false
  const srcStems = new Set(contentWords(sourceText).map((w) => w.slice(0, 6)))
  const hits = words.filter((w) => srcStems.has(w.slice(0, 6))).length
  return hits / words.length >= 0.6
}

const QUERY_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: { queries: { type: Type.ARRAY, items: { type: Type.STRING } } },
  required: ['queries']
}

const PICK_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    picks: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: { id: { type: Type.STRING }, facts: { type: Type.ARRAY, items: { type: Type.STRING } } },
        required: ['id', 'facts']
      }
    }
  },
  required: ['picks']
}

export type ModelJsonCall = (req: { system: string; prompt: string; schema: Schema; maxTokens: number; signal: AbortSignal }) => Promise<string>

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    return JSON.parse(text)
  } catch {
    const m = text.match(/\{[\s\S]*\}/)
    if (!m) return null
    try {
      return JSON.parse(m[0])
    } catch {
      return null
    }
  }
}

export async function researchOpenSources(params: {
  apiKey: string
  backupApiKey?: string
  assignmentTitle: string
  courseName: string
  instructions: string
  signal: AbortSignal
  onLog?: (level: 'info' | 'warn' | 'success', message: string) => void
  /** Injected for tests. */
  callModel?: ModelJsonCall
  fetchJson?: JsonFetcher
}): Promise<OutsideResearch | null> {
  const { apiKey, backupApiKey, signal, onLog } = params
  const fetchJson = params.fetchJson ?? fetchJsonPublic
  const callModel: ModelJsonCall =
    params.callModel ??
    (async (req) => {
      const res = await generateStructuredJson({
        apiKey,
        backupApiKey,
        tier: 'turbo',
        taskRole: 'scan',
        systemInstruction: req.system,
        promptText: req.prompt,
        geminiSchema: detectProviderFromKey(apiKey) === 'gemini' ? req.schema : undefined,
        thinkingLevel: 'LOW',
        maxOutputTokens: req.maxTokens,
        signal: req.signal
      })
      return res.text
    })
  if (!params.callModel && !apiKey.trim()) return null
  try {
    onLog?.('info', '[Research] Searching open research databases (OpenAlex, Wikipedia)')
    // 1. Queries
    const planned = parseJsonObject(
      await callModel({
        system: [
          "You plan searches for a university student's assignment that asks for outside sources.",
          `Write ${MAX_QUERIES} short keyword search queries (3-7 words each, no quotes or operators) that would find scholarly articles and background on the topics the instructions ask the student to research. Use the subject's real terms; include the place or group if the assignment names one.`,
          'Return JSON {"queries": [...]}.'
        ].join('\n'),
        prompt: [params.courseName ? `Course: ${params.courseName}` : '', `Assignment: ${params.assignmentTitle}`, '<instructions>', params.instructions.slice(0, 5_000), '</instructions>']
          .filter(Boolean)
          .join('\n'),
        schema: QUERY_SCHEMA,
        maxTokens: 300,
        signal
      })
    )
    const queries = (Array.isArray(planned?.queries) ? planned!.queries : [])
      .map((q) => sanitizeQuery(String(q || '')))
      .filter(Boolean)
      .slice(0, MAX_QUERIES)
    if (queries.length === 0) {
      onLog?.('warn', '[Research] Could not plan search queries — writing from course material only')
      return null
    }

    // 2. Search (scholarly first; at most one encyclopedia query)
    const found: OpenCandidate[] = []
    const seen = new Set<string>()
    const add = (list: OpenCandidate[]) => {
      for (const c of list) {
        const key = c.title.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        found.push(c)
      }
    }
    const scholarly = await Promise.all(queries.map((q) => searchOpenAlex(q, fetchJson)))
    // Interleave so each query contributes its best results first
    for (let i = 0; i < 5; i++) for (const list of scholarly) if (list[i]) add([list[i]])
    add(await searchWikipedia(queries[0], fetchJson))
    if (signal.aborted) throw new Error('Aborted')
    const candidates = found.slice(0, MAX_CANDIDATES)
    if (candidates.length === 0) {
      onLog?.('warn', `[Research] Open databases returned nothing for: ${queries.join(' · ').slice(0, 160)} — writing from course material only`)
      return null
    }

    // 3. Pick + extract facts from the retrieved text only
    const shown = candidates.map((c, i) => ({ ...c, ref: `S${i + 1}` }))
    const picked = parseJsonObject(
      await callModel({
        system: [
          "You choose sources for a university student's assignment and take notes from them.",
          `Pick the ${MAX_RESEARCH_SOURCES} or fewer sources below that best answer what the instructions ask the student to research (relevance matters more than count; skip off-topic ones; prefer scholarly sources, use an encyclopedia entry only for background).`,
          'For each pick give 2-3 facts or findings stated IN THAT SOURCE\'S TEXT below — reuse its own wording and numbers; never add anything from memory.',
          'Return JSON {"picks": [{"id": "S1", "facts": ["..."]}]}.'
        ].join('\n'),
        prompt: [
          `Assignment: ${params.assignmentTitle}`,
          '<instructions>',
          params.instructions.slice(0, 3_000),
          '</instructions>',
          '<sources>',
          ...shown.map((c) => `${c.ref} [${c.kind}] ${c.title} (${c.year}${c.venue ? `, ${c.venue}` : ''})\n${c.text.slice(0, CANDIDATE_TEXT_CHARS)}`),
          '</sources>'
        ].join('\n'),
        schema: PICK_SCHEMA,
        maxTokens: 1_500,
        signal
      })
    )
    const picks = Array.isArray(picked?.picks) ? (picked!.picks as Array<{ id?: unknown; facts?: unknown }>) : []
    const requestedStyle = detectRequestedCitationStyle(params.instructions)
    const sources: ResearchSource[] = []
    let droppedFacts = 0
    let encyclopedias = 0
    for (const p of picks) {
      if (sources.length >= MAX_RESEARCH_SOURCES) break
      const c = shown.find((s) => s.ref === String(p?.id || '').trim())
      if (!c || sources.some((s) => s.url === c.url)) continue
      if (c.kind === 'encyclopedia' && encyclopedias >= 1) continue
      const facts = (Array.isArray(p.facts) ? p.facts : []).map((f) => String(f || '').trim()).filter(Boolean)
      const supported = facts.filter((f) => factSupported(f, c.text))
      droppedFacts += facts.length - supported.length
      if (supported.length === 0) continue
      if (c.kind === 'encyclopedia') encyclopedias++
      sources.push({
        title: c.title,
        publisher: c.kind === 'encyclopedia' ? 'Wikipedia' : c.venue || (c.authors[0] ? surname(c.authors[0]) : 'OpenAlex'),
        year: c.year,
        url: c.url,
        facts: supported.slice(0, 3),
        citation: openCitation(c, requestedStyle)
      })
    }
    if (sources.length === 0) {
      onLog?.('warn', `[Research] No retrieved source had supported facts (${droppedFacts} unsupported dropped) — writing from course material only`)
      return null
    }
    onLog?.(
      'success',
      `[Research] ${sources.length} open source(s): ${sources.map((s) => `${s.publisher} ${s.year}`).join('; ').slice(0, 200)}${droppedFacts > 0 ? ` (${droppedFacts} unsupported fact(s) dropped)` : ''}`
    )
    return {
      block: buildResearchBlock(sources, 'open'),
      sources,
      queries
    }
  } catch (err) {
    if (signal.aborted) throw err
    onLog?.('warn', `[Research] Open-database research failed (${err instanceof Error ? err.message.slice(0, 140) : String(err).slice(0, 140)}) — writing from course material only`)
    return null
  }
}
