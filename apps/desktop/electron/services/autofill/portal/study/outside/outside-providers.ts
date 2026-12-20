/**
 * Where outside sources are looked up: Wikipedia, OpenAlex (open-access papers only) and MIT
 * OpenCourseWare's open search, all public and free with no key or account. Only the concept's own words
 * go out (cleaned by `sanitizeQuery`), never anything of the student's. Each lookup answers null when the
 * site could not be reached, so a dead network is told apart from "nothing found". Never throws.
 */
import { OPEN_RESEARCH_FETCH_TIMEOUT_MS, fetchJsonPublic, sanitizeQuery, abstractFromInvertedIndex, type JsonFetcher } from '../../writing/open-research'
import type { OutsideCandidate } from './outside-select'
import { PAYWALL_PATH_RE } from './outside-select'

const T = OPEN_RESEARCH_FETCH_TIMEOUT_MS
const asObj = (v: unknown): Record<string, any> => (typeof v === 'object' && v !== null ? (v as Record<string, any>) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** One request answers the search with each hit's opening text and address (a page-by-page read is what Wikipedia throttles). */
export async function wikipediaFor(term: string, fetchJson: JsonFetcher = fetchJsonPublic): Promise<OutsideCandidate[] | null> {
  const q = sanitizeQuery(term)
  if (!q) return []
  const data = asObj(
    await fetchJson(
      `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrlimit=3&prop=extracts|info|pageprops&ppprop=disambiguation&exintro=1&explaintext=1&exsentences=3&exlimit=max&inprop=url&redirects=1&format=json&origin=*`,
      T
    )
  )
  // A search with no hit leaves out `query` altogether; only an answer with neither is a failure
  if (!data.query) return data.batchcomplete !== undefined ? [] : null
  const out: OutsideCandidate[] = []
  const pages = Object.values(asObj(data.query.pages)).map(asObj).sort((a, b) => Number(a.index ?? 9) - Number(b.index ?? 9))
  for (const page of pages) {
    const title = str(page.title)
    const text = str(page.extract)
    if (!title || page.pageprops?.disambiguation !== undefined || text.length < 120) continue
    out.push({ provider: 'wikipedia', title, url: str(page.fullurl) || `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`, text })
  }
  return out
}

export async function openAlexFor(term: string, fetchJson: JsonFetcher = fetchJsonPublic): Promise<OutsideCandidate[] | null> {
  const q = sanitizeQuery(term)
  if (!q) return []
  const url =
    `https://api.openalex.org/works?search=${encodeURIComponent(q)}&per-page=8&filter=open_access.is_oa:true,has_abstract:true,type:article|book|book-chapter` +
    `&select=title,publication_year,open_access,best_oa_location,abstract_inverted_index,cited_by_count`
  const data = asObj(await fetchJson(url, T))
  if (!Array.isArray(data.results)) return null
  const out: OutsideCandidate[] = []
  for (const raw of data.results) {
    const w = asObj(raw)
    const title = str(w.title)
    const loc = asObj(w.best_oa_location)
    // The open copy itself: a PDF first, else the open landing page; a DOI is the publisher's door
    const link = [str(loc.pdf_url), str(loc.landing_page_url), str(w.open_access?.oa_url)].find((u) => u.startsWith('https://')) ?? ''
    const text = abstractFromInvertedIndex(w.abstract_inverted_index)
    if (!title || !link || text.length < 200) continue
    out.push({ provider: 'openalex', title, url: link, text: text.slice(0, 2_000), year: w.publication_year ? String(w.publication_year) : undefined, cited: typeof w.cited_by_count === 'number' ? w.cited_by_count : 0, isOa: w.open_access?.is_oa === true, oaStatus: str(w.open_access?.oa_status) })
  }
  return out
}

export async function ocwFor(term: string, fetchJson: JsonFetcher = fetchJsonPublic): Promise<OutsideCandidate[] | null> {
  const q = sanitizeQuery(term)
  if (!q) return []
  const data = asObj(await fetchJson(`https://api.learn.mit.edu/api/v1/learning_resources_search/?q=${encodeURIComponent(q)}&offered_by=ocw&resource_type=course&limit=5`, T))
  if (!Array.isArray(data.results)) return null
  const out: OutsideCandidate[] = []
  for (const raw of data.results) {
    const r = asObj(raw)
    const title = str(r.title)
    const url = str(r.url)
    if (!title || !url.startsWith('https://ocw.mit.edu/') || r.free === false) continue
    out.push({ provider: 'ocw', title, url, text: str(r.description).slice(0, 1_200) })
  }
  return out
}

/** Answers whether an address opens a page. */
export type LinkChecker = (url: string) => Promise<boolean>

/** A link is working when it opens (2xx) without ending on a sign-in or purchase page. */
export const checkLinkPublic: LinkChecker = async (url) => {
  const ask = async (method: 'HEAD' | 'GET'): Promise<Response | null> => {
    try {
      return await fetch(url, { method, redirect: 'follow', headers: { 'User-Agent': 'AutoFillDesk/1.0 (student study assistant; link-check)', Accept: 'text/html,application/pdf,*/*' }, signal: AbortSignal.timeout(T) })
    } catch {
      return null
    }
  }
  let res = await ask('HEAD')
  // Some servers refuse HEAD; ask again for the page and drop the body unread
  if (!res || res.status === 403 || res.status === 405 || res.status === 501) res = await ask('GET')
  if (!res) return false
  void res.body?.cancel().catch(() => undefined)
  if (!res.ok) return false
  try {
    return !PAYWALL_PATH_RE.test(new URL(res.url || url).pathname)
  } catch {
    return false
  }
}
