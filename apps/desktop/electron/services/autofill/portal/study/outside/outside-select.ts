/**
 * Choosing outside sources for one thin concept, by rules: which candidates are free to read, how well
 * each fits the term, and the one-line reason. The result is only ever shown beside the course's own
 * material, labelled as outside; it is never an anchor for a checked practice question (those quote the
 * course's own sources and nothing here is added to them). No `electron` import, no network.
 */
import type { StudyOutsideSource } from '@copilot/shared'
import { OPENSTAX_BOOKS, openStaxUrl } from './openstax-catalog'
import { contentWords } from './outside-terms'

export type OutsideProvider = 'openstax' | 'ocw' | 'wikipedia' | 'openalex'

/** The label every outside source carries on screen. */
export const OUTSIDE_LABEL = 'Outside source'
export const MAX_PER_TERM = 3

/** Shown in the student's words. */
export const PROVIDER_NAME: Record<OutsideProvider, string> = {
  openstax: 'OpenStax',
  ocw: 'MIT OpenCourseWare',
  wikipedia: 'Wikipedia',
  openalex: 'Open-access paper'
}

export interface OutsideCandidate {
  provider: OutsideProvider
  title: string
  url: string
  /** Text the match is judged on: a summary, an abstract, a description. */
  text: string
  year?: string
  /** OpenAlex only: how the paper is open (gold, green, hybrid, diamond, bronze, closed) and where. */
  oaStatus?: string
  isOa?: boolean
  /** OpenAlex only: how many works cite it; a paper nobody cites is not offered to a student. */
  cited?: number
  /** A fit decided where the candidate was made, for a provider that has no text to judge by. */
  fixedFit?: number
}

/** Sites that sell access to most of what they hold. */
export const PAYWALL_HOSTS = ['jstor.org', 'sciencedirect.com', 'tandfonline.com', 'sagepub.com', 'wiley.com', 'springer.com', 'link.springer.com', 'nature.com', 'cambridge.org', 'oup.com', 'academic.oup.com', 'emerald.com', 'ieeexplore.ieee.org', 'dl.acm.org', 'proquest.com', 'ebsco.com', 'cengage.com', 'mheducation.com', 'pearson.com']
/** A final address on one of these pages means a sign-in or a purchase stands in the way. */
export const PAYWALL_PATH_RE = /\/(?:login|log-in|signin|sign-in|subscribe|subscription|paywall|purchase|checkout|buy|cart|access-denied|shibboleth|ezproxy)\b/i
/** How a paper may be open and still be kept: bronze is free to read only until the publisher says otherwise. */
const STABLE_OA = new Set(['gold', 'green', 'hybrid', 'diamond'])
const DIRECT_HOSTS: Record<'openstax' | 'ocw' | 'wikipedia', RegExp> = {
  openstax: /^openstax\.org$/,
  ocw: /^ocw\.mit\.edu$/,
  wikipedia: /(?:^|\.)wikipedia\.org$/
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}
const onHost = (host: string, list: readonly string[]): boolean => list.some((h) => host === h || host.endsWith(`.${h}`))

/**
 * Whether anyone can read it with no payment and no account. Wikipedia, OpenStax and MIT OpenCourseWare
 * are free on their own sites; a paper counts only when OpenAlex says it is open with a lasting licence
 * route, its address is the open copy (never a DOI, which lands on the publisher), and the site is not a
 * seller of access unless the paper is gold or diamond open access there.
 */
export function isFreeToRead(c: OutsideCandidate): boolean {
  let url: URL
  try {
    url = new URL(c.url)
  } catch {
    return false
  }
  if (url.protocol !== 'https:') return false
  const host = hostOf(c.url)
  if (PAYWALL_PATH_RE.test(url.pathname)) return false
  if (c.provider !== 'openalex') return DIRECT_HOSTS[c.provider].test(host)
  if (c.isOa !== true || !c.oaStatus || !STABLE_OA.has(c.oaStatus)) return false
  if (host === 'doi.org' || host === 'dx.doi.org') return false
  if (onHost(host, PAYWALL_HOSTS) && c.oaStatus !== 'gold' && c.oaStatus !== 'diamond') return false
  return true
}

/** The share of a term's content words that appear in a text (stemmed). */
function coverage(words: readonly string[], text: string): number {
  if (words.length === 0) return 0
  const have = new Set(contentWords(text))
  return words.filter((w) => have.has(w)).length / words.length
}

/** 0 to 1: how well a candidate fits a term. Zero means do not show it. */
export function fitOf(term: string, c: OutsideCandidate): number {
  const words = contentWords(term)
  if (c.fixedFit !== undefined) return c.fixedFit
  const titleWords = contentWords(c.title.replace(/\([^)]*\)/g, ' '))
  const inTitle = coverage(words, c.title)
  const inText = coverage(words, `${c.title} ${c.text}`)
  // How much of the title is the term: a paper on "market structure and pricing in the Florida celery industry" is not about the term
  const share = titleWords.length === 0 ? 0 : words.filter((w) => titleWords.includes(w)).length / titleWords.length
  // An encyclopedia page is offered only when it is named for the term ("Divide and rule"), not when it merely contains its
  // words ("Process capability" for "capability"); a page with a qualifier in brackets ranks below a plain one
  if (c.provider === 'wikipedia') return inTitle >= 0.66 && share >= 0.66 ? ((inTitle + share) / 2) * (/\(/.test(c.title) ? 0.8 : 1) : 0
  // A single word ("society") fits too many courses and papers; only an encyclopedia page or a textbook is offered for it
  if (words.length < 2) return 0
  if (c.provider === 'ocw') return inTitle >= 0.75 && share >= 0.3 ? 0.5 * inTitle + 0.5 * inText : 0
  return inTitle >= 1 && share >= 0.6 && inText >= 0.8 && (c.cited ?? 0) >= MIN_CITED ? 0.5 * inTitle + 0.5 * inText : 0
}

/** A paper must have been cited this often, so what a student is sent to read has stood up to other readers. */
export const MIN_CITED = 10

export const MIN_FIT = 0.5
/** Shown first on a tie: a textbook or a course is a fuller start than an encyclopedia entry or a paper. */
const PREFERRED: OutsideProvider[] = ['openstax', 'ocw', 'wikipedia', 'openalex']

/** OpenStax books whose subject words meet the term's. */
export function openStaxCandidates(term: string): OutsideCandidate[] {
  const words = new Set(contentWords(term))
  const out: OutsideCandidate[] = []
  for (const b of OPENSTAX_BOOKS) {
    const shared = b.keywords.filter((k) => words.has(k)).length
    if (shared === 0) continue
    // One shared subject word is a fair lead; two or more say the term is the book's subject
    out.push({ provider: 'openstax', title: b.title, url: openStaxUrl(b), text: b.title, fixedFit: shared > 1 ? 0.8 : 0.6 })
  }
  return out
}

const firstSentence = (text: string, max = 110): string => {
  const s = text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0] ?? ''
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s
}

/** One line on why the source helps with the concept; made from the source's own record, never by a model. */
export function reasonFor(term: string, c: OutsideCandidate): string {
  switch (c.provider) {
    case 'openstax':
      return 'Free open textbook for the wider subject, with its own index to search.'
    case 'ocw':
      return `Free MIT course material that teaches ${term.toLowerCase()}.`
    case 'wikipedia': {
      const line = firstSentence(c.text)
      return line ? `Plain overview: ${line}` : `Plain overview of ${term.toLowerCase()}.`
    }
    case 'openalex':
      return `Paper${c.year ? ` from ${c.year}` : ''} on ${term.toLowerCase()}, free to read in full.`
  }
}

/**
 * Up to three sources for a term: free to read, a fit above the floor, at most one per provider so the
 * three are different kinds of help, best fit first and a textbook or course first on a tie.
 */
export function selectSources(term: string, candidates: readonly OutsideCandidate[]): StudyOutsideSource[] {
  const scored = candidates
    .filter(isFreeToRead)
    .map((c) => ({ c, fit: fitOf(term, c) }))
    .filter((x) => x.fit >= MIN_FIT)
    .sort((a, b) => Math.round(b.fit * 10) - Math.round(a.fit * 10) || PREFERRED.indexOf(a.c.provider) - PREFERRED.indexOf(b.c.provider))
  const taken = new Set<OutsideProvider>()
  const out: StudyOutsideSource[] = []
  for (const { c } of scored) {
    if (taken.has(c.provider) || out.length >= MAX_PER_TERM) continue
    taken.add(c.provider)
    out.push({ title: c.title, url: c.url, about: reasonFor(term, c), concept: term, from: PROVIDER_NAME[c.provider] })
  }
  return out
}
