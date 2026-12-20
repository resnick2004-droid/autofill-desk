/**
 * Collects outside sources for a course's thin concepts, once, and keeps them: `<baseDir>/study/outside/
 * <course key>.json` holds each concept's sources and when they were looked up. The Study view reads only
 * what is kept (`view`); a look-up (`refresh`) runs in the background, a few concepts at a time, and
 * reaches the open sites only for a concept with nothing fresh kept. A lookup that found nothing is kept
 * for a shorter time than one that found something; one that could not reach any site is not kept, so a
 * dead network is tried again later. Rules decide everything; no model is asked. No `electron` import.
 */
import type { StudyOutsideSource } from '@copilot/shared'
import { readJsonFile, writeJsonAtomic } from '../../../storage/json-file'
import type { CourseKnowledgeIndex } from '../../course-model/concept-types'
import { courseKeyOf } from '../study-courses'
import { checkLinkPublic, ocwFor, openAlexFor, wikipediaFor, type LinkChecker } from './outside-providers'
import { MAX_PER_TERM, openStaxCandidates, selectSources, type OutsideCandidate } from './outside-select'
import { thinTerms, type ThinTerm } from './outside-terms'
import { fetchJsonPublic, type JsonFetcher } from '../../writing/open-research'
import { join } from 'path'

export interface Pace {
  /** Least time between two requests to Wikipedia, which refuses a faster pace. */
  wikipediaGapMs: number
  otherGapMs: number
  /** How long every Wikipedia request waits after a refusal (its own `retry-after` is under a minute). */
  wikipediaBackoffMs: number
  /** How long OpenAlex is left alone after a refusal: its keyless daily allowance is spent. */
  openAlexBackoffMs: number
}
export const DEFAULT_PACE: Pace = { wikipediaGapMs: 1_000, otherGapMs: 250, wikipediaBackoffMs: 60_000, openAlexBackoffMs: 6 * 60 * 60 * 1000 }
export const NO_PACE: Pace = { wikipediaGapMs: 0, otherGapMs: 0, wikipediaBackoffMs: 0, openAlexBackoffMs: 0 }

const DAY = 86_400_000
/** Sources kept this long before they are looked up again (links and pages change slowly). */
export const FOUND_TTL_MS = 30 * DAY
/** A concept that found nothing is asked again after this, in case a site was only slow. */
export const EMPTY_TTL_MS = 7 * DAY
/** Concepts looked up per pass: a course with more is finished by the next passes. */
/** What was found while one of the sites failed is kept this long. */
export const PARTIAL_TTL_MS = 6 * 60 * 60 * 1000
export const TERMS_PER_PASS = 40
const PARALLEL_TERMS = 3
export const PASS_GAP_MS = 60 * 60 * 1000

interface KeptTerm {
  term: string
  at: number
  sources: StudyOutsideSource[]
  /** A site that should have answered did not: asked again after `PARTIAL_TTL_MS`. */
  partial?: boolean
}
interface KeptCourse {
  version: 1
  terms: Record<string, KeptTerm>
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export interface OutsideServiceDeps {
  baseDir: string
  now?: () => number
  fetchJson?: JsonFetcher
  checkLink?: LinkChecker
  /** How fast the open sites are asked (see `Pace`); tests pass `NO_PACE`. */
  pace?: Partial<Pace>
}

export class OutsideSourceService {
  private readonly running = new Map<string, Promise<void>>()
  private readonly lastPassAt = new Map<string, number>()

  constructor(private readonly deps: OutsideServiceDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  private file(course: string): string {
    return join(this.deps.baseDir, 'study', 'outside', `${courseKeyOf(course) || 'course'}.json`)
  }

  private load(course: string): KeptCourse {
    const raw = readJsonFile(this.file(course))
    return isObj(raw) && raw.version === 1 && isObj(raw.terms) ? (raw as unknown as KeptCourse) : { version: 1, terms: {} }
  }

  private fresh(kept: KeptTerm | undefined): boolean {
    return Boolean(kept) && this.now() - kept!.at < (kept!.partial ? PARTIAL_TTL_MS : kept!.sources.length > 0 ? FOUND_TTL_MS : EMPTY_TTL_MS)
  }

  /** What is kept for the course's thin concepts now, in the order of the concepts (thinnest first). */
  view(course: string, index: CourseKnowledgeIndex): StudyOutsideSource[] {
    const kept = this.load(course).terms
    return thinTerms(index).flatMap((t) => kept[t.key]?.sources ?? [])
  }

  /** Whether a pass would look anything up: some thin concept has nothing fresh kept. */
  pending(course: string, index: CourseKnowledgeIndex): boolean {
    const kept = this.load(course).terms
    return thinTerms(index).some((t) => !this.fresh(kept[t.key]))
  }

  /** Whether a pass is under way for the course. */
  looking(course: string): boolean {
    return this.running.has(courseKeyOf(course))
  }

  /**
   * One pass in the background; a second ask while one runs shares it. A course is passed over at most once
   * an hour, so an unreachable network is not tried on every look at the page. Never throws.
   */
  refresh(course: string, index: CourseKnowledgeIndex): Promise<void> {
    const key = courseKeyOf(course)
    const running = this.running.get(key)
    if (running) return running
    if (!this.pending(course, index)) return Promise.resolve()
    const last = this.lastPassAt.get(key)
    if (last !== undefined && this.now() - last < PASS_GAP_MS) return Promise.resolve()
    this.lastPassAt.set(key, this.now())
    const run = this.pass(course, index)
      .catch(() => undefined)
      .finally(() => this.running.delete(key))
    this.running.set(key, run)
    return run
  }

  private async pass(course: string, index: CourseKnowledgeIndex): Promise<void> {
    const kept = this.load(course)
    const todo = thinTerms(index).filter((t) => !this.fresh(kept.terms[t.key])).slice(0, TERMS_PER_PASS)
    let next = 0
    const worker = async (): Promise<void> => {
      for (let t = todo[next++]; t; t = todo[next++]) {
        const found = await this.lookup(t)
        // Saved as each finishes, so a closed app loses at most the ones in flight
        if (found) {
          const cur = this.load(course)
          cur.terms[t.key] = { term: t.term, at: this.now(), sources: found.sources, ...(found.partial ? { partial: true } : {}) }
          writeJsonAtomic(this.file(course), cur)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(PARALLEL_TERMS, todo.length) }, worker))
  }

  private readonly hostFree = new Map<string, number>()
  private wikipediaBlockedUntil = 0
  private openAlexBlockedUntil = 0
  private openAlexQueue: Promise<unknown> = Promise.resolve()

  private pace(): Pace {
    return { ...DEFAULT_PACE, ...this.deps.pace }
  }

  /** One request at a time per site, spaced apart. */
  private async turn(host: string): Promise<void> {
    const pace = this.pace()
    const gap = host.endsWith('wikipedia.org') ? pace.wikipediaGapMs : pace.otherGapMs
    const at = Math.max(Date.now(), this.hostFree.get(host) ?? 0)
    this.hostFree.set(host, at + gap)
    if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()))
  }

  private spaced(inner: JsonFetcher): JsonFetcher {
    return async (url, timeoutMs) => {
      try {
        await this.turn(new URL(url).hostname)
      } catch {
        return null
      }
      return inner(url, timeoutMs)
    }
  }

  /**
   * Wikipedia refuses a caller that goes too fast for about a minute: after a refusal every request waits that
   * minute out, then the one that was refused is asked once more.
   */
  private async wikipedia(term: string, fetchJson: JsonFetcher): Promise<OutsideCandidate[] | null> {
    const wait = this.wikipediaBlockedUntil - Date.now()
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    const first = await wikipediaFor(term, fetchJson)
    const backoff = this.pace().wikipediaBackoffMs
    if (first !== null || backoff === 0) return first
    this.wikipediaBlockedUntil = Date.now() + backoff
    await new Promise((r) => setTimeout(r, backoff))
    return wikipediaFor(term, fetchJson)
  }

  /**
   * OpenAlex answers a caller with no key about a hundred searches a day, then refuses until the next day, so
   * it is asked only when the other sites left a concept with fewer than two sources, and not again for hours
   * after a refusal. Null: not asked, or refused.
   */
  private async openAlex(term: string, fetchJson: JsonFetcher): Promise<OutsideCandidate[] | null> {
    // One at a time, so a refusal reaches the concepts waiting behind it before they ask
    const turn = this.openAlexQueue.then(async () => {
      if (Date.now() < this.openAlexBlockedUntil) return null
      const got = await openAlexFor(term, fetchJson)
      if (got === null) this.openAlexBlockedUntil = Date.now() + this.pace().openAlexBackoffMs
      return got
    })
    this.openAlexQueue = turn.then(() => undefined, () => undefined)
    return turn
  }

  /** Sources for one concept; null when no site could be reached at all. */
  async lookup(t: ThinTerm): Promise<{ sources: StudyOutsideSource[]; partial: boolean } | null> {
    const fetchJson = this.spaced(this.deps.fetchJson ?? fetchJsonPublic)
    const [wiki, ocw] = await Promise.all([this.wikipedia(t.term, fetchJson), ocwFor(t.term, fetchJson)])
    if (wiki === null && ocw === null) return null
    const check = this.deps.checkLink ?? checkLinkPublic
    const candidates: OutsideCandidate[] = [...openStaxCandidates(t.term), ...(wiki ?? []), ...(ocw ?? [])]
    let working = await this.working(t.term, candidates, check)
    if (working.length < 2) {
      const alex = await this.openAlex(t.term, fetchJson)
      if (alex) {
        candidates.push(...alex)
        working = await this.working(t.term, candidates, check)
      }
    }
    return { sources: working, partial: wiki === null || ocw === null }
  }

  /** Best first, each link opened before it is kept: a dead link never takes a place. */
  private async working(term: string, candidates: readonly OutsideCandidate[], check: LinkChecker): Promise<StudyOutsideSource[]> {
    const chosen = selectSources(term, candidates)
    const working: StudyOutsideSource[] = []
    for (const s of chosen) if (await check(s.url)) working.push(s)
    if (working.length < chosen.length) {
      for (const s of selectSources(term, candidates.filter((c) => !chosen.some((x) => x.url === c.url)))) {
        if (working.length >= MAX_PER_TERM) break
        if (!working.some((w) => w.from === s.from) && (await check(s.url))) working.push(s)
      }
    }
    return working
  }
}
