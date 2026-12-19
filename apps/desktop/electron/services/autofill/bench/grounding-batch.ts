/**
 * One grounding case = one assignment run through the app's own grounding (reactive-grounding.ts)
 * against any GroundingBrowser (live recorder or offline replay), then scored by rules that need no
 * model: did the material the writer gets cover what the prompt names, is any of it real content,
 * did the assignment's own page sneak in as "course material"?
 */
import { buildExtractorScript } from '../browser/dom-extractor'
import type { BrowserTabTarget } from '../browser/types'
import { isAdministrativeSource, isThinLectureShell, unitNumberOf } from '../portal/course/course-span'
import type { CourseContextStore } from '../portal/course/course-context-store'
import type { AiCourseNavigator } from '../portal/fallback/ai-course-navigator'
import type { GroundingJudge } from '../portal/fallback/grounding-judge'
import type { GroundingBrowser } from '../portal/fallback/grounding-browser'
import { buildPortalScoutScript } from '../portal/mission/page-scripts'
import { isLoginWallSnapshot } from '../portal/course/course-discovery'
import type { PortalScoutSnapshot } from '../portal/types'
import {
  assessAssignmentContextNeed,
  coveringTitles,
  gatherReactiveCourseContext,
  isSameItemTitle,
  uncoveredNumberedCues
} from '../portal/fallback/reactive-grounding'
import type { RelevanceRanker } from '../portal/fallback/relevance-ranker'
import type { ScannedDocumentReader } from '../portal/documents/scanned-document-reader'
import type { CapturedAssignment } from './course-capture'

export interface GroundedSource {
  title: string
  kind: string
  chars: number
  admin: boolean
  thin: boolean
  self: boolean
  /** Why this source is noise for the writer (null = real material): see noiseOf */
  noise?: string | null
}

export interface GroundingScore {
  verdict: 'PASS' | 'WARN' | 'FAIL'
  reasons: string[]
}

export interface GroundingCaseResult extends GroundingScore {
  id: string
  title: string
  cues: string[]
  namedUnits: string[]
  courseWide: boolean
  sources: GroundedSource[]
  /** Everything saved during the run (what the writer got is `sources`) */
  savedTitles: string[]
  ms: number
  log: string[]
  /** The portal showed its sign-in page instead of the assignment: nothing was measured */
  signedOut?: boolean
  /** The grounding judge's last answer, when the run used one */
  judge?: { enough: boolean; lookFor: string[]; reason: string; calls: number; lookups: number; packaged: boolean }
}

const LIST_PAGE_RE = /\b(?:to[-\s]?do(?:\s+list)?|checklists?|announcements?|calendar|due\s+dates?|upcoming)\b/i
const CHECKLIST_EXCERPT_RE = /\b\d+\s+of\s+\d+\s+(?:checklist\s+)?items?\s+complete\b|\bchecklist\s+items?\b/i

/**
 * Noise = a source that reached the writer but gives it nothing to work from: a to-do list or
 * announcement feed, a thin overview page, or ANOTHER assignment's prompt (the bench knows every
 * captured assignment title). Bench-side only — not used by the app. Pure.
 */
export function noiseOf(
  s: { title: string; kind: string; excerpt: string },
  assignmentTitle: string,
  otherAssignmentTitles: string[]
): string | null {
  if (otherAssignmentTitles.some((t) => !isSameItemTitle(t, assignmentTitle) && isSameItemTitle(s.title, t))) return 'other assignment'
  const snippetLike = { title: s.title, sourceKind: s.kind, excerpt: s.excerpt }
  if (LIST_PAGE_RE.test(s.title) || CHECKLIST_EXCERPT_RE.test(s.excerpt.slice(0, 1200))) return 'to-do/list page'
  if (isThinLectureShell(snippetLike)) return 'thin page'
  return null
}

/** Rules-only grade of what reached the writer. Pure: unit-tested in scripts/tests. */
export function scoreGrounding(p: {
  namedUnits: string[]
  courseWide: boolean
  sources: Array<Pick<GroundedSource, 'title' | 'kind' | 'chars' | 'self'> & { excerpt?: string }>
}): GroundingScore {
  const reasons: string[] = []
  let verdict: GroundingScore['verdict'] = 'PASS'
  const worst = (v: GroundingScore['verdict']): void => {
    if (v === 'FAIL' || (v === 'WARN' && verdict === 'PASS')) verdict = v
  }
  if (p.sources.length === 0) {
    worst('FAIL')
    reasons.push('no course material reached the writer (draft from the page alone)')
    return { verdict, reasons }
  }
  const asSnippets = p.sources.map((s) => ({ title: s.title, sourceKind: s.kind as never, sourceUrl: '', excerpt: s.excerpt ?? 'x'.repeat(s.chars) }))
  // A whole-course prompt ("Week 16: your biggest takeaway") names the week it's posted, not material
  const missing = p.courseWide ? [] : uncoveredNumberedCues(p.namedUnits, coveringTitles(asSnippets))
  if (missing.length) {
    worst('FAIL')
    reasons.push(`named in the prompt but not read: ${missing.join(', ')}`)
  }
  const self = p.sources.filter((s) => s.self)
  if (self.length) {
    worst('FAIL')
    reasons.push(`the assignment's own page used as course material ("${self[0].title.slice(0, 60)}")`)
  }
  const content = asSnippets.filter((s) => !isAdministrativeSource(s) && !isThinLectureShell(s))
  if (content.length === 0) {
    worst('WARN')
    reasons.push('only admin pages / thin overview pages (no lecture, slides or reading)')
  }
  if (p.courseWide) {
    const units = new Set(content.map((s) => unitNumberOf(s.title)).filter((u): u is number => u !== null))
    if (units.size < 2) {
      worst('WARN')
      reasons.push(`whole-course prompt but content from ${units.size} unit(s)`)
    }
  }
  if (!reasons.length) reasons.push(`${content.length} content source(s)${p.namedUnits.length ? `; covers ${p.namedUnits.join(', ')}` : ''}`)
  return { verdict, reasons }
}

export async function runGroundingCase(params: {
  browser: GroundingBrowser
  fromTab: BrowserTabTarget
  assignment: CapturedAssignment
  course: string
  courseUrl: string
  store: CourseContextStore
  signal: AbortSignal
  relevanceRanker?: RelevanceRanker
  aiNavigator?: AiCourseNavigator
  readScannedDocument?: ScannedDocumentReader
  groundingJudge?: GroundingJudge
  /** Every captured assignment title, to flag another assignment's prompt used as material */
  otherAssignmentTitles?: string[]
}): Promise<GroundingCaseResult> {
  const { browser, assignment, course, courseUrl, store, signal } = params
  const started = Date.now()
  const log: string[] = []
  const base = { id: assignment.id, title: assignment.title, cues: [], namedUnits: [], courseWide: false, sources: [], savedTitles: [], log }
  const tab = await browser.open(params.fromTab, assignment.url, signal, 15_000)
  if (!tab) {
    return { ...base, verdict: 'FAIL', reasons: ['assignment page could not be opened'], ms: Date.now() - started }
  }
  try {
    let pageText = ''
    try {
      pageText = (JSON.parse(await browser.read(tab, buildExtractorScript())) as { documentText?: string }).documentText || ''
    } catch {
      pageText = ''
    }
    let pageLinks: Array<{ text: string; href: string }> | undefined
    let scout: PortalScoutSnapshot | null = null
    try {
      scout = JSON.parse(await browser.read(tab, buildPortalScoutScript())) as PortalScoutSnapshot
    } catch {
      scout = null
    }
    // A signed-out session redirects every page to the sign-in form: grounding would only measure that
    if (scout && isLoginWallSnapshot({ ...scout, pageText: scout.pageText || pageText })) {
      return { ...base, verdict: 'FAIL', reasons: ['signed out: the portal showed its sign-in page'], signedOut: true, ms: Date.now() - started }
    }
    if (assignment.isDeliverable) pageLinks = scout?.links
    const need = assessAssignmentContextNeed({
      title: assignment.title,
      itemType: assignment.itemType,
      pageText,
      pageUrl: tab.url,
      links: pageLinks as never,
      isDeliverable: assignment.isDeliverable
    })
    const g = await gatherReactiveCourseContext({
      tabTarget: tab,
      courseName: course,
      courseUrl,
      assignmentTitle: assignment.title,
      itemType: assignment.itemType,
      pageText,
      pageUrl: tab.url,
      pageLinks: pageLinks as never,
      isDeliverable: assignment.isDeliverable,
      store,
      signal,
      onLog: (lvl, msg) => log.push(`${lvl === 'warn' ? 'WARN ' : ''}${msg}`),
      readScannedDocument: params.readScannedDocument,
      aiNavigator: params.aiNavigator,
      relevanceRanker: params.relevanceRanker,
      groundingJudge: params.groundingJudge,
      browser
    })
    const saved = store.listForCourse(course)
    const sources: Array<GroundedSource & { excerpt: string }> = g.sources.map((src) => {
      const sn = saved.find((s) => s.title === src.title)
      const excerpt = sn?.excerpt || ''
      const snippetLike = { title: src.title, sourceKind: src.sourceKind as never, excerpt }
      return {
        title: src.title,
        kind: src.sourceKind,
        chars: excerpt.length,
        admin: isAdministrativeSource(snippetLike),
        thin: isThinLectureShell(snippetLike),
        self: isSameItemTitle(src.title, assignment.title),
        noise: noiseOf({ title: src.title, kind: src.sourceKind, excerpt }, assignment.title, params.otherAssignmentTitles ?? []),
        excerpt
      }
    })
    const namedUnits = uncoveredNumberedCues(need.cues, [])
    const score = scoreGrounding({ namedUnits, courseWide: Boolean(g.courseWide), sources })
    return {
      ...base,
      ...score,
      cues: need.cues,
      namedUnits,
      courseWide: Boolean(g.courseWide),
      sources: sources.map(({ excerpt: _e, ...s }) => s),
      savedTitles: saved.map((s) => s.title),
      ms: Date.now() - started,
      judge: g.judge
    }
  } finally {
    await browser.close(tab).catch(() => undefined)
  }
}
