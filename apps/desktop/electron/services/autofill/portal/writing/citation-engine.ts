/**
 * Deterministic Citation Engine powered by @citation-js/core + @citation-js/plugin-csl.
 *
 * Formats exact APA 7, MLA 9, Chicago 17, Harvard, IEEE, and Vancouver citations & bibliographies
 * with 0 LLM tokens, resolves `[cite:N]` tags deterministically, and offers keyless Crossref DOI
 * verification and Semantic Scholar scholarly lookup (graceful null/[] fallback when offline).
 */
import { Cite } from '@citation-js/core'
import '@citation-js/plugin-csl'

export type CitationStyle = 'apa' | 'mla' | 'chicago' | 'harvard' | 'ieee' | 'vancouver'

export interface CitationSource {
  id: string
  title: string
  authors: string[]
  year?: string
  venue?: string
  volume?: string
  issue?: string
  pages?: string
  doi?: string
  url?: string
  kind?: 'article-journal' | 'book' | 'webpage' | 'report' | 'encyclopedia'
}

export type CitationJsonFetcher = (url: string, timeoutMs: number) => Promise<unknown | null>

const USER_AGENT = 'AutoFillDesk/1.0 (student study assistant; citation-engine)'
const LOOKUP_TIMEOUT_MS = 6_000

const defaultFetchJson: CitationJsonFetcher = async (url, timeoutMs) => {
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

/** Detect requested citation style from assignment instructions; defaults to APA 7. */
export function detectRequestedCitationStyle(instructions: string): CitationStyle {
  const s = String(instructions || '')
  if (/\bmla(?:\s*(?:8|9|style|format|citations?))?\b/i.test(s)) return 'mla'
  if (/\bchicago(?:\s*(?:16|17|style|format|manual|author-date|notes))?\b|\bturabian\b/i.test(s)) return 'chicago'
  if (/\bieee(?:\s*(?:style|format|citations?))?\b/i.test(s)) return 'ieee'
  if (/\bharvard(?:\s*(?:style|format|referencing|citations?))?\b/i.test(s)) return 'harvard'
  if (/\bvancouver(?:\s*(?:style|format|citations?))?\b|\bama(?:\s*(?:style|format))\b/i.test(s)) return 'vancouver'
  return 'apa'
}

interface ParsedName {
  family: string
  given: string
}

function parseAuthorName(raw: string): ParsedName {
  const cleaned = String(raw || '').trim()
  if (!cleaned) return { family: '', given: '' }
  if (cleaned.includes(',')) {
    const [family, ...rest] = cleaned.split(',')
    return { family: family.trim(), given: rest.join(' ').trim() }
  }
  const parts = cleaned.split(/\s+/).filter(Boolean)
  if (parts.length === 1) return { family: parts[0], given: '' }
  return { family: parts[parts.length - 1], given: parts.slice(0, -1).join(' ') }
}

function givenInitials(given: string, dotted = true): string {
  return given
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((p) => (dotted ? `${p[0].toUpperCase()}.` : p[0].toUpperCase()))
    .join(dotted ? ' ' : '')
}

function parseYear(year?: string): number | null {
  const m = String(year || '').match(/\b(1[89]\d{2}|20\d{2})\b/)
  return m ? Number(m[1]) : null
}

function normalizeDoi(raw?: string): string {
  const s = String(raw || '').trim()
  if (!s) return ''
  return s.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').trim()
}

function toCslItem(source: CitationSource): Record<string, unknown> {
  const authors = source.authors.map(parseAuthorName).filter((a) => a.family)
  const yearNum = parseYear(source.year)
  const doi = normalizeDoi(source.doi)
  const type =
    source.kind === 'book'
      ? 'book'
      : source.kind === 'webpage' || source.kind === 'encyclopedia'
        ? 'webpage'
        : source.kind === 'report'
          ? 'report'
          : 'article-journal'

  const item: Record<string, unknown> = {
    id: source.id || 'ref-1',
    type,
    title: source.title.trim()
  }
  if (authors.length > 0) item.author = authors
  if (yearNum) item.issued = { 'date-parts': [[yearNum]] }
  if (source.venue) item['container-title'] = source.venue.trim()
  if (source.volume) item.volume = source.volume.trim()
  if (source.issue) item.issue = source.issue.trim()
  if (source.pages) item.page = source.pages.trim()
  if (doi) item.DOI = doi
  if (source.url && !doi) item.URL = source.url.trim()
  return item
}

function formatMlaEntry(source: CitationSource): string {
  const authors = source.authors.map(parseAuthorName).filter((a) => a.family)
  let authorPart = ''
  if (authors.length === 1) {
    authorPart = authors[0].given ? `${authors[0].family}, ${authors[0].given}. ` : `${authors[0].family}. `
  } else if (authors.length === 2) {
    const first = authors[0].given ? `${authors[0].family}, ${authors[0].given}` : authors[0].family
    const second = authors[1].given ? `${authors[1].given} ${authors[1].family}` : authors[1].family
    authorPart = `${first}, and ${second}. `
  } else if (authors.length >= 3) {
    const first = authors[0].given ? `${authors[0].family}, ${authors[0].given}` : authors[0].family
    authorPart = `${first}, et al. `
  }
  const titlePart = source.kind === 'book' ? `${source.title.trim()}. ` : `"${source.title.trim()}." `
  const venueParts: string[] = []
  if (source.venue) venueParts.push(source.venue.trim())
  if (source.volume) venueParts.push(`vol. ${source.volume.trim()}`)
  if (source.issue) venueParts.push(`no. ${source.issue.trim()}`)
  const year = parseYear(source.year)
  if (year) venueParts.push(String(year))
  if (source.pages) venueParts.push(`pp. ${source.pages.trim()}`)
  const doi = normalizeDoi(source.doi)
  const loc = doi ? `https://doi.org/${doi}` : source.url?.trim() || ''
  if (loc) venueParts.push(loc)
  return `${authorPart}${titlePart}${venueParts.join(', ')}.`.replace(/\.\.$/, '.').trim()
}

function formatChicagoEntry(source: CitationSource): string {
  const authors = source.authors.map(parseAuthorName).filter((a) => a.family)
  let authorPart = ''
  if (authors.length === 1) {
    authorPart = authors[0].given ? `${authors[0].family}, ${authors[0].given}. ` : `${authors[0].family}. `
  } else if (authors.length === 2) {
    const first = authors[0].given ? `${authors[0].family}, ${authors[0].given}` : authors[0].family
    const second = authors[1].given ? `${authors[1].given} ${authors[1].family}` : authors[1].family
    authorPart = `${first}, and ${second}. `
  } else if (authors.length >= 3) {
    const first = authors[0].given ? `${authors[0].family}, ${authors[0].given}` : authors[0].family
    authorPart = `${first}, et al. `
  }
  const year = parseYear(source.year) ? `${parseYear(source.year)}. ` : 'n.d. '
  const titlePart = source.kind === 'book' ? `${source.title.trim()}. ` : `"${source.title.trim()}." `
  const volIssue = source.volume
    ? source.issue
      ? ` ${source.volume}, no. ${source.issue}`
      : ` ${source.volume}`
    : ''
  const pages = source.pages ? `: ${source.pages}` : ''
  const venuePart = source.venue ? `${source.venue.trim()}${volIssue}${pages}. ` : ''
  const doi = normalizeDoi(source.doi)
  const loc = doi ? `https://doi.org/${doi}.` : source.url?.trim() ? `${source.url.trim()}.` : ''
  return `${authorPart}${year}${titlePart}${venuePart}${loc}`.replace(/\s+/g, ' ').trim()
}

function formatIeeeEntry(source: CitationSource, index: number): string {
  const authors = source.authors.map(parseAuthorName).filter((a) => a.family)
  const formattedAuthors = authors
    .slice(0, 3)
    .map((a) => (a.given ? `${givenInitials(a.given)} ${a.family}` : a.family))
  const authorPart =
    formattedAuthors.length === 0
      ? ''
      : authors.length > 3
        ? `${formattedAuthors[0]} et al., `
        : formattedAuthors.length === 2
          ? `${formattedAuthors[0]} and ${formattedAuthors[1]}, `
          : formattedAuthors.length === 3
            ? `${formattedAuthors[0]}, ${formattedAuthors[1]}, and ${formattedAuthors[2]}, `
            : `${formattedAuthors[0]}, `
  const bits: string[] = [`"${source.title.trim()},"`]
  if (source.venue) bits.push(source.venue.trim())
  if (source.volume) bits.push(`vol. ${source.volume.trim()}`)
  if (source.issue) bits.push(`no. ${source.issue.trim()}`)
  if (source.pages) bits.push(`pp. ${source.pages.trim()}`)
  const year = parseYear(source.year)
  if (year) bits.push(String(year))
  const doi = normalizeDoi(source.doi)
  const suffix = doi ? ` doi: ${doi}.` : source.url?.trim() ? ` [Online]. Available: ${source.url.trim()}` : '.'
  return `[${index}] ${authorPart}${bits.join(', ').replace(/,"\,/, ',"')}${suffix}`.replace(/\.\.$/, '.').trim()
}

/**
 * Format a single bibliography entry deterministically with 0 LLM tokens.
 * Uses @citation-js/core + @citation-js/plugin-csl for APA, Harvard, and Vancouver,
 * and exact offline CSL-JSON formatters for MLA 9, Chicago 17, and IEEE.
 */
export function formatCitationEntry(
  source: CitationSource,
  style: CitationStyle = 'apa',
  index = 1
): string {
  if (style === 'mla') return formatMlaEntry(source)
  if (style === 'chicago') return formatChicagoEntry(source)
  if (style === 'ieee') return formatIeeeEntry(source, index)

  const template = style === 'harvard' ? 'harvard1' : style === 'vancouver' ? 'vancouver' : 'apa'
  try {
    const cite = new Cite([toCslItem(source)])
    const formatted = String(
      cite.format('bibliography', { format: 'text', template, lang: 'en-US' }) || ''
    )
      .replace(/\s+/g, ' ')
      .trim()
    if (formatted) return formatted
  } catch {
    // Fall through to deterministic APA fallback below
  }

  const authors = source.authors.map(parseAuthorName).filter((a) => a.family)
  const names = authors.slice(0, 3).map((a) => (a.given ? `${a.family}, ${givenInitials(a.given)}` : a.family))
  const authorText =
    names.length === 0
      ? ''
      : authors.length > 3
        ? `${names[0]} et al.`
        : names.length > 1
          ? `${names.slice(0, -1).join(', ')}, & ${names[names.length - 1]}`
          : names[0]
  const year = source.year || 'n.d.'
  const doi = normalizeDoi(source.doi)
  const loc = doi ? `https://doi.org/${doi}` : source.url?.trim() || ''
  return `${authorText ? `${authorText} ` : ''}(${year}). ${source.title.trim()}.${source.venue ? ` ${source.venue.trim()}.` : ''}${loc ? ` ${loc}` : ''}`.trim()
}

/** Format an exact in-text citation (e.g., `(Smith, 2023)`, `(Smith 2023)`, `[1]`). */
export function formatInTextCitation(
  source: CitationSource,
  style: CitationStyle = 'apa',
  index = 1
): string {
  if (style === 'ieee') return `[${index}]`
  if (style === 'vancouver') return `(${index})`

  const authors = source.authors.map(parseAuthorName).filter((a) => a.family)
  const year = parseYear(source.year) ? String(parseYear(source.year)) : 'n.d.'
  const shortTitle = `"${source.title.trim().split(/\s+/).slice(0, 4).join(' ')}"`

  let authorLabel = shortTitle
  if (authors.length === 1) authorLabel = authors[0].family
  else if (authors.length === 2) {
    const conj = style === 'apa' ? ' & ' : ' and '
    authorLabel = `${authors[0].family}${conj}${authors[1].family}`
  } else if (authors.length >= 3) {
    authorLabel = `${authors[0].family} et al.`
  }

  if (style === 'mla') return `(${authorLabel})`
  if (style === 'chicago') return `(${authorLabel} ${year})`
  return `(${authorLabel}, ${year})`
}

/** Format a complete deduplicated bibliography in the requested style. */
export function formatBibliography(sources: CitationSource[], style: CitationStyle = 'apa'): string[] {
  const seen = new Set<string>()
  const deduped: CitationSource[] = []
  for (const s of sources) {
    const key = (normalizeDoi(s.doi) || `${s.title.toLowerCase().trim()}::${s.year || ''}`).trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    deduped.push(s)
  }
  return deduped.map((src, idx) => formatCitationEntry(src, style, idx + 1))
}

/**
 * Resolve `[cite:1]` or `[cite:sourceId]` placeholders in prose into exact in-text citations
 * with 0 LLM tokens, returning both the resolved text and the 1-based indices actually cited.
 */
export function resolveCiteTags(
  text: string,
  sources: CitationSource[],
  style: CitationStyle = 'apa'
): { text: string; citedIndices: number[] } {
  const cited = new Set<number>()
  const byId = new Map<string, number>()
  sources.forEach((s, idx) => byId.set(s.id.toLowerCase(), idx + 1))

  const resolved = text.replace(/\[cite:([^\]]+)\]/gi, (match, rawRef: string) => {
    const ref = rawRef.trim()
    const num = Number(ref)
    let oneBased: number | undefined
    if (Number.isInteger(num) && num >= 1 && num <= sources.length) {
      oneBased = num
    } else {
      oneBased = byId.get(ref.toLowerCase())
    }
    if (!oneBased) return match
    cited.add(oneBased)
    return formatInTextCitation(sources[oneBased - 1], style, oneBased)
  })

  return { text: resolved, citedIndices: [...cited].sort((a, b) => a - b) }
}

/**
 * Keyless Crossref REST API DOI verifier (`api.crossref.org/works/<doi>`).
 * Returns verified bibliographic metadata or null if offline / not found.
 */
export async function verifyDoiViaCrossref(
  doi: string,
  fetchJson: CitationJsonFetcher = defaultFetchJson
): Promise<CitationSource | null> {
  const clean = normalizeDoi(doi)
  if (!clean || !/^10\.\d{4,9}\/\S+$/i.test(clean)) return null
  const data = (await fetchJson(
    `https://api.crossref.org/works/${encodeURIComponent(clean)}`,
    LOOKUP_TIMEOUT_MS
  )) as { message?: Record<string, any> } | null
  const msg = data?.message
  if (!msg) return null

  const title = Array.isArray(msg.title) ? String(msg.title[0] || '').trim() : String(msg.title || '').trim()
  if (!title) return null

  const authors: string[] = Array.isArray(msg.author)
    ? msg.author
        .map((a: any) => [a?.given, a?.family].filter(Boolean).join(' ').trim())
        .filter(Boolean)
    : []
  const yearParts =
    msg.published?.['date-parts']?.[0] ||
    msg['published-print']?.['date-parts']?.[0] ||
    msg['published-online']?.['date-parts']?.[0] ||
    msg.issued?.['date-parts']?.[0]
  const year = yearParts?.[0] ? String(yearParts[0]) : undefined
  const venue = Array.isArray(msg['container-title'])
    ? String(msg['container-title'][0] || '').trim()
    : undefined

  return {
    id: `doi:${clean}`,
    title,
    authors,
    year,
    venue,
    volume: msg.volume ? String(msg.volume) : undefined,
    issue: msg.issue ? String(msg.issue) : undefined,
    pages: msg.page ? String(msg.page) : undefined,
    doi: clean,
    url: `https://doi.org/${clean}`,
    kind: msg.type === 'book' ? 'book' : 'article-journal'
  }
}

/**
 * Keyless Semantic Scholar Graph API search (`api.semanticscholar.org/graph/v1/paper/search`).
 * Sends only sanitized academic topic keywords — zero student data. Returns [] if offline/rate-limited.
 */
export async function searchSemanticScholar(
  query: string,
  opts?: { limit?: number; fetchJson?: CitationJsonFetcher }
): Promise<CitationSource[]> {
  const cleanQuery = String(query || '')
    .replace(/\S+@\S+/g, ' ')
    .replace(/\d{5,}/g, ' ')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
  if (!cleanQuery) return []

  const limit = Math.max(1, Math.min(8, opts?.limit ?? 5))
  const fetcher = opts?.fetchJson ?? defaultFetchJson
  const url =
    `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(cleanQuery)}` +
    `&limit=${limit}&fields=paperId,title,year,venue,authors,externalIds,url`
  const data = (await fetcher(url, LOOKUP_TIMEOUT_MS)) as { data?: Array<Record<string, any>> } | null
  const out: CitationSource[] = []

  for (const row of data?.data ?? []) {
    const title = String(row?.title || '').trim()
    if (!title) continue
    const authors: string[] = Array.isArray(row?.authors)
      ? row.authors.map((a: any) => String(a?.name || '').trim()).filter(Boolean)
      : []
    const doi = row?.externalIds?.DOI ? String(row.externalIds.DOI).trim() : undefined
    out.push({
      id: `s2:${String(row?.paperId || title.slice(0, 16))}`,
      title,
      authors,
      year: row?.year ? String(row.year) : undefined,
      venue: row?.venue ? String(row.venue).trim() : undefined,
      doi,
      url: doi ? `https://doi.org/${doi}` : row?.url ? String(row.url) : undefined,
      kind: 'article-journal'
    })
  }
  return out
}
