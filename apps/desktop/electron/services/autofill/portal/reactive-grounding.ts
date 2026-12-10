import {
  closeBrowserTab,
  executeInLockedTab,
  navigateBrowserTabAndWait,
  openNewBrowserTab
} from '../browser/transport-applescript'
import type { BrowserTabTarget } from '../browser/types'
import { redactUrlForTrace } from '../flight-recorder'
import {
  CourseContextStore,
  isLowSubstanceSnippet,
  looksLikeViewerChrome,
  type CourseContextSnippet,
  type CourseContextSourceKind
} from './course-context-store'
import {
  buildBrowserAttachmentFetchScript,
  extractTextFromBuffer,
  type BrowserAttachmentFetchResult,
  fetchPublicDocument,
  SHARED_DOCUMENT_HOST_REGEX,
  toDirectDocumentUrl
} from './document-extractor'
import { buildPortalScoutScript } from './page-scripts'
import { looksLikeScannedPdfText, type ScannedDocumentReader } from './scanned-document-reader'
import type { AiCourseNavigator } from './ai-course-navigator'
import {
  askRelevanceRanker,
  courseOutlineFrom,
  COURSE_WIDE_RANK_DEPTH,
  MAX_RANKING_CALLS_PER_RUN,
  mergeRanked,
  spreadAcrossTerm,
  navEntryCandidates,
  orderChosenPackage,
  packageCandidates,
  packageCandidateView,
  type RankingBudget,
  type RelevanceRanker
} from './relevance-ranker'
import {
  assessCourseSpanCoverage,
  detectCourseWideScope,
  MAX_COURSE_SPAN_TARGETS,
  createCourseSpanNavPlanner,
  isThinLectureShell,
  rankCourseSpanNavEntries,
  selectCourseSpanLinks,
  type CourseSpanCoverage,
  unitNumberOf
} from './course-span'
import type { PortalScoutLink, PortalScoutSnapshot } from './types'

export type DirectAttachmentKind = 'rubric' | 'reading' | 'slides' | 'syllabus'

export interface PageLinkInput {
  text: string
  href: string
  context?: string
}

export interface DirectAttachmentCandidate {
  label: string
  url: string
  kind: DirectAttachmentKind
}

export interface AssignmentContextAssessment {
  needed: boolean
  reason: string
  cues: string[]
  directAttachments: DirectAttachmentCandidate[]
}

export interface ReactiveGroundingResult {
  block: string
  sources: Array<{ title: string; sourceKind: string }>
  fetchedCount: number
  /** True if Tier 2 had to reuse and restore `tabTarget` (single-tab browser), wiping prior data-af-id tags */
  tabReloaded?: boolean
  /** The prompt asks about the whole course; `block` spreads lecture/reading material across the term */
  courseWide?: boolean
}

export const MAX_TIER1_ATTACHMENTS = 2
const MAX_TIER2_TARGETS = 2
/** Rule-approved links shown to the relevance ranker for its pick (relevance-ranker.ts) */
const MAX_RANKED_LINK_POOL = 12
/** Deliverables (projects/papers/decks) need breadth: syllabus + readings, still strictly bounded. */
export const MAX_TIER2_TARGETS_DELIVERABLE = 3

const SELF_CONTAINED_PLATFORM_HOSTS = [
  'webassign.net',
  'cengage.com',
  'pearson.com',
  'pearsoncmg.com',
  'mheducation.com',
  'aleks.com',
  'zybooks.com',
  'wileyplus.com',
  'knewton.com',
  'myopenmath.com',
  'edfinity.com',
  'achieve.macmillanlearning.com',
  'saplinglearning.com',
  'hawkeslearning.com',
  'mathxl.com',
  'mobius.cloud'
]

const NAV_CHROME_LINK_REGEX =
  /\b(log\s*out|sign\s*out|log\s*in|sign\s*in|privacy\s*policy|terms\s*of\s*(use|service)|accessibility|help\s*center|support|calendar|grades|inbox|dashboard|account|profile|settings|notifications|people|roster|zoom|panopto\s*home|skip\s*to|view\s*event|upcoming\s*event|due\s*date|announcements?|news\s*feed)\b/i

/**
 * Hard-blocks calendar / event / due-date / dropbox / submission stubs from EVER being selected as
 * a course reading. These are tiny metadata reminders (e.g. a 136-char "View Event - FINAL PROJECT
 * PRESENTATION - Due" calendar entry) that overlap the assignment title but contain no real
 * content — matched universally by URL path or link label across D2L/Canvas/Blackboard/Moodle with
 * zero school-specific hardcoding.
 */
const CALENDAR_EVENT_STUB_URL_REGEX =
  /\/(?:calendar|events?|detailsview|folder_submit|dropbox)\b|[?&]event_?id=/i

const CALENDAR_EVENT_STUB_LABEL_REGEX =
  /\b(view\s*event|upcoming\s*event|due\s*date|submission|dropbox|quiz|announcements?|news)\b|^\s*due\s*[:\-]?\s*(?:on\s+)?(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}|\d{1,2}\/\d{1,2}|today|tomorrow)\b/i

const ATTACHMENT_EXT_REGEX = /\.(pdf|docx|pptx|txt|md|rtf|csv)(?:$|[?#])/i

const ATTACHMENT_URL_HINT_REGEX =
  /\/(?:files\/\d+(?:\/download)?|attachments?\/|download\b|content\/enforced\/|bbcswebdav\/|d2l\/common\/viewFile)/i

const ATTACHMENT_LABEL_HINT_REGEX =
  /\b(rubric|instructions|prompt|reading|readings|slides?|powerpoint|lecture\s*notes?|guidelines|syllabus|handout|case\s*study|article|worksheet|template|grading\s*criteria)\b/i

const QUALITATIVE_COURSE_CUE_REGEX =
  /\b(rubric|syllabus|assigned\s+reading|course\s+reading|class\s+reading|readings?|lecture|slides?|powerpoint|textbook|framework|author|class\s+discussion|course\s+materials?|case\s+study|policy|according\s+to\s+the|in\s+the\s+reading|from\s+the\s+lecture|in\s+our\s+text|video\s+lecture|transcript)\b/gi

const STRUCTURAL_UNIT_CUE_REGEX =
  /\b(week|module|unit|lesson|chapter|ch\.?)\s*#?\s*(\d{1,2})\b/gi

const QUALITATIVE_ITEM_TYPE_REGEX =
  /\b(essay|paper|discussion|reflection|response|report|presentation|case\s*study|memo|proposal|critique|analysis|review|deliverable|project|writing|journal|blog|post)\b/i

const QUIZ_OR_MATH_ITEM_TYPE_REGEX = /\b(quiz|exam|test|math|calculus|algebra|problem\s*set|practice|drill)\b/i

const GENERIC_PHRASE_BLACKLIST = new Set([
  'submit assignment',
  'due date',
  'points possible',
  'course home',
  'available until',
  'file uploads',
  'text entry',
  'start assignment',
  'new attempt',
  'next page',
  'previous page',
  'learning management',
  'academic integrity',
  'late policy',
  'united states',
  'table of contents',
  'grading rubric',
  'rubric criteria',
  'my home',
  'pacific state campus',
  'development',
  'learning environment'
])

/** Due/availability date fragments that the capitalized-phrase scan picks up from LMS widgets. */
const CUE_DATE_FRAGMENT_REGEX =
  /\b(?:ends?|due|opens?|closes?|starts?|available|until)\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|mon|tue|wed|thu|fri|sat|sun)[a-z]*\b|^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d/i

/** Universal LMS navigation labels that end a phrase only when it was scraped from header chrome. */
const CUE_NAV_TAIL_REGEX =
  /\s(?:content|home|grades|calendar|classlist|discussions|quizzes|announcements|notifications|messages|logout)$/i

/**
 * Generic LMS interface vocabulary (buttons, widgets, nav, date words). A cue made ENTIRELY of these
 * words ("Attendance More Assignments", "Hide Assignment Information", "Due on Dec") is UI chrome,
 * never subject matter, so it must not occupy a search-cue slot. Deliberately excludes structural
 * words like module/week/unit/chapter/syllabus/reading so "Week 4" and "Module 3" survive.
 */
const LMS_UI_WORDS = new Set([
  'attendance', 'more', 'less', 'assignment', 'assignments', 'hide', 'show', 'information', 'info',
  'due', 'on', 'at', 'by', 'the', 'of', 'and', 'for', 'to', 'in', 'a', 'an', 'my', 'all', 'none',
  'view', 'details', 'detail', 'submit', 'submission', 'submissions', 'dropbox', 'folder', 'status',
  'edit', 'open', 'opens', 'close', 'closes', 'closed', 'ends', 'starts', 'available', 'availability',
  'until', 'next', 'previous', 'back', 'menu', 'settings', 'profile', 'help', 'search', 'filter', 'sort',
  'home', 'content', 'contents', 'table', 'grades', 'grade', 'calendar', 'classlist', 'discussions',
  'quizzes', 'announcements', 'notifications', 'messages', 'logout', 'course', 'courses', 'tools',
  'select', 'expand', 'collapse', 'print', 'download', 'upload', 'page', 'pages', 'list', 'new', 'add',
  'remove', 'read', 'unread', 'posted', 'updated', 'date', 'time', 'today', 'tomorrow', 'yesterday',
  'score', 'points', 'out', 'feedback', 'bookmarks', 'bookmark', 'schedule', 'progress', 'class',
  'groups', 'group', 'activity', 'activities', 'feed', 'am', 'pm',
  // Rich-text editor / upload toolbars ("File Record Audio", "Record Video", "Paragraph Lato")
  'file', 'files', 'record', 'audio', 'video', 'paragraph', 'lato', 'arial', 'font', 'size', 'bold',
  'italic', 'underline', 'insert', 'image', 'link', 'attach', 'attachment', 'attachments', 'comments',
  'comment', 'text', 'editor', 'format', 'styles', 'normal', 'heading', 'emoji', 'equation', 'browse',
  'choose', 'drop', 'here', 'or', 'your', 'computer', 'cancel', 'save', 'ok', 'done', 'apply', 'reset',
  'clear', 'confirm', 'continue', 'retry',
  // Discussion / forum widgets ("Subscribe to this thread", "Start a New Thread", "Mark as unread")
  'subscribe', 'subscribed', 'unsubscribe', 'thread', 'threads', 'reply', 'replies', 'flag', 'flagged',
  'unflag', 'mark', 'as', 'this', 'start', 'update', 'post', 'posts', 'topic', 'forum', 'forums',
  // To-do / checklist widgets ("To Do List", "Checklist")
  'do', 'todo', 'checklist', 'checklists', 'item', 'items',
  'jan', 'january', 'feb', 'february', 'mar', 'march', 'apr', 'april', 'may', 'jun', 'june', 'jul',
  'july', 'aug', 'august', 'sep', 'sept', 'september', 'oct', 'october', 'nov', 'november', 'dec',
  'december', 'mon', 'monday', 'tue', 'tues', 'tuesday', 'wed', 'wednesday', 'thu', 'thur', 'thurs',
  'thursday', 'fri', 'friday', 'sat', 'saturday', 'sun', 'sunday'
])

/**
 * Numbered material the assignment refers to ("Week 16", "Module 3", "Chapter 4") that no saved
 * source title covers. Word-bounded, so "Week 1" never counts as covering "Week 16".
 */
export function uncoveredNumberedCues(cues: string[], savedTitles: string[]): string[] {
  const titles = savedTitles.map((t) => t.toLowerCase())
  return cues.filter((cue) => {
    const c = cue.toLowerCase().replace(/\s+/g, ' ').trim()
    if (!/\d/.test(c) || isUiChromePhrase(c)) return false
    if (!/^(?:week|module|unit|chapter|ch\.?|lesson|lecture|topic|part|session|section)\s*\d+[a-z]?$/i.test(c)) return false
    const re = new RegExp(`(?:^|[^a-z0-9])${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s*')}(?![0-9])`, 'i')
    return !titles.some((t) => re.test(t))
  })
}

/** True when every word of a phrase is LMS UI chrome, a month/weekday, or a number. */
export function isUiChromePhrase(phrase: string): boolean {
  const words = phrase
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  if (words.length === 0) return true
  // Structural words name real material only with a number ("Week 4", "Module 3"); without one
  // ("Attendance More Week") they are navigation chrome like the rest.
  const numbered = words.some((w) => /\d/.test(w))
  return words.every(
    (w) =>
      LMS_UI_WORDS.has(w) ||
      /^\d+(?:st|nd|rd|th)?$/.test(w) ||
      (!numbered && STRUCTURAL_NAV_WORDS.has(w))
  )
}
const STRUCTURAL_NAV_WORDS = new Set(['week', 'weeks', 'module', 'modules', 'unit', 'units', 'lesson', 'lessons'])

const CUE_STOPWORDS = new Set([
  'assignment',
  'homework',
  'discussion',
  'submission',
  'submit',
  'complete',
  'write',
  'essay',
  'paper',
  'report',
  'reflection',
  'response',
  'quiz',
  'exam',
  'test',
  'due',
  'points',
  'grade',
  'course',
  'class',
  'post',
  'reply',
  'prompt',
  'instructions',
  'guidelines',
  'questions',
  'question',
  'answer',
  'using',
  'based',
  'about',
  'from',
  'with',
  'that',
  'this',
  'your',
  'their',
  'into',
  'part',
  'final',
  'project',
  'projects',
  'presentation',
  'presentations',
  'draft',
  'first',
  'second',
  'third'
])

function getHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function getOrigin(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin
  } catch {
    return ''
  }
}

function isSelfContainedPlatform(pageUrl: string): boolean {
  const host = getHostname(pageUrl)
  if (!host) return false
  return SELF_CONTAINED_PLATFORM_HOSTS.some((d) => host === d || host.endsWith(`.${d}`))
}

function classifyAttachmentKind(label: string, href: string, context = ''): DirectAttachmentKind {
  const hay = `${label} ${href} ${context}`.toLowerCase()
  if (/\b(rubric|grading\s*criteria|scoring\s*guide)\b/.test(hay)) return 'rubric'
  if (/\bsyllabus\b/.test(hay)) return 'syllabus'
  if (/\.pptx(?:$|[?#])|docs\.google\.com\/presentation\/|\b(slides?|deck|powerpoint|lecture\s*slides?)\b/.test(hay)) return 'slides'
  return 'reading'
}

function extractDirectAttachments(links: PageLinkInput[] | undefined, pageUrl: string): DirectAttachmentCandidate[] {
  if (!links || links.length === 0) return []
  const seen = new Set<string>()
  const pageClean = pageUrl.split('#')[0].replace(/\/+$/, '')
  const out: DirectAttachmentCandidate[] = []

  for (const link of links) {
    const rawHref = (link.href || '').trim()
    if (!rawHref || !/^https?:\/\//i.test(rawHref)) continue
    const cleanHref = rawHref.split('#')[0].replace(/\/+$/, '')
    if (!cleanHref || cleanHref === pageClean || seen.has(cleanHref)) continue

    const label = (link.text || '').trim()
    const context = (link.context || '').trim()
    if (NAV_CHROME_LINK_REGEX.test(label) && !ATTACHMENT_EXT_REGEX.test(rawHref)) continue

    // Never treat calendar/event/due-date/dropbox submission stubs as readings
    if (CALENDAR_EVENT_STUB_URL_REGEX.test(rawHref) || CALENDAR_EVENT_STUB_LABEL_REGEX.test(label)) continue

    const isFileExt = ATTACHMENT_EXT_REGEX.test(rawHref) || SHARED_DOCUMENT_HOST_REGEX.test(rawHref)
    const isLmsFileUrl = ATTACHMENT_URL_HINT_REGEX.test(rawHref)
    const isMaterialLabel = ATTACHMENT_LABEL_HINT_REGEX.test(label)

    if (!isFileExt && !isLmsFileUrl && !isMaterialLabel) continue

    // Skip generic course-level "Syllabus" sidebar link unless it's actually a file or inside main context
    if (
      !isFileExt &&
      !isLmsFileUrl &&
      /^syllabus$/i.test(label) &&
      context.length < 25
    ) {
      continue
    }

    seen.add(cleanHref)
    const kind = classifyAttachmentKind(label, rawHref, context)
    out.push({
      label: (label || 'Attached Document').slice(0, 120),
      url: rawHref,
      kind
    })
  }

  const priority: Record<DirectAttachmentKind, number> = {
    rubric: 0,
    reading: 1,
    slides: 2,
    syllabus: 3
  }
  out.sort((a, b) => priority[a.kind] - priority[b.kind])
  return out.slice(0, 6)
}

function extractSearchCues(title: string, pageText: string): string[] {
  const cues: string[] = []
  const seen = new Set<string>()
  const addCue = (raw: string): void => {
    // Trailing punctuation would let "development." slip past the "development" blacklist entry
    const clean = raw.replace(/\s+/g, ' ').trim().replace(/[.,;:!?]+$/, '')
    const key = clean.toLowerCase()
    if (!clean || clean.length < 3 || clean.length > 48) return
    // Reject synthetic autofill DOM ids (af_1, af-2, af3) that leak in from tagged elements
    if (/^af[_-]?\d+$/i.test(clean)) return
    // Reject date fragments from due/availability widgets ("Ends Jan", "Due Dec 12", "Jan 15")
    if (CUE_DATE_FRAGMENT_REGEX.test(clean)) return
    // Reject header chrome glued onto a phrase, e.g. "<Student Name> Content" from the LMS nav bar
    if (clean.includes(' ') && CUE_NAV_TAIL_REGEX.test(clean)) return
    // Reject phrases built purely from interface words ("Hide Assignment Information", "Due on Dec")
    if (isUiChromePhrase(clean)) return
    if (seen.has(key) || GENERIC_PHRASE_BLACKLIST.has(key)) return
    seen.add(key)
    cues.push(clean)
  }

  const combined = `${title}\n${pageText.slice(0, 6000)}`

  // 1. Structural unit numbers (Week 4, Module 3, Chapter 5, Unit 2)
  const unitRegex = new RegExp(STRUCTURAL_UNIT_CUE_REGEX.source, 'gi')
  let um: RegExpExecArray | null
  while ((um = unitRegex.exec(combined)) !== null && cues.length < 3) {
    const label = um[1].toLowerCase().startsWith('ch') ? 'Chapter' : um[1][0].toUpperCase() + um[1].slice(1).toLowerCase()
    addCue(`${label} ${um[2]}`)
  }

  // 2. Quoted titles or named works ("Federalist No. 10", "The Wealth of Nations")
  const quotedRegex = /[“"]([^"”\n]{4,44})[”"]/g
  let qm: RegExpExecArray | null
  while ((qm = quotedRegex.exec(combined)) !== null && cues.length < 5) {
    const phrase = qm[1].trim()
    // A quoted button name in posting instructions ('click "Start New Thread"') is UI, not material
    const before = combined.slice(Math.max(0, qm.index - 24), qm.index)
    if (/\b(?:click|press|tap|select|choose|hit|use|open)(?:\s+(?:on|the))*\s*$/i.test(before)) continue
    if (!/^(submit|click|upload|select|choose|enter)\b/i.test(phrase)) {
      addCue(phrase)
    }
  }

  // 3. Capitalized multi-word phrases (frameworks, authors, theories, named case studies)
  const capRegex = /\b([A-Z][a-z]+(?:'s)?(?:\s+(?:of|the|and|for|in|on|No\.)\s+|\s+)[A-Z][A-Za-z0-9'-]+(?:\s+[A-Z][A-Za-z0-9'-]+)?)\b/g
  let cm: RegExpExecArray | null
  while ((cm = capRegex.exec(combined)) !== null && cues.length < 6) {
    const phrase = cm[1].trim()
    if (phrase.split(/\s+/).length >= 2) {
      addCue(phrase)
    }
  }

  // 4. Meaningful title topic words
  const titleWords = title
    .split(/[^a-zA-Z0-9'-]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 4 && !/^\d+$/.test(w) && !CUE_STOPWORDS.has(w.toLowerCase()))
  for (const w of titleWords) {
    if (cues.length >= 8) break
    addCue(w)
  }

  // 5. Explicit material terms mentioned in prompt (rubric, case study, syllabus, lecture)
  if (cues.length < 8) {
    if (/\brubric\b/i.test(combined)) addCue('rubric')
    if (/\bcase\s+study\b/i.test(combined)) addCue('case study')
    if (/\bsyllabus\b/i.test(combined)) addCue('syllabus')
    if (/\b(?:lecture|slides)\b/i.test(combined)) addCue('lecture slides')
  }

  return cues.slice(0, 8)
}

/**
 * Step 1 of Reactive Grounding: Pure deterministic zero-LLM triage (< 1ms).
 * Stays 100% dormant on self-contained math/WebAssign/quiz pages with no course-material
 * references or attachments. Activates only when the assignment is a deliverable or explicitly
 * references course readings, rubrics, modules, lectures, frameworks, or attached documents.
 */
export function assessAssignmentContextNeed(params: {
  title: string
  itemType?: string
  pageText: string
  pageUrl: string
  links?: PageLinkInput[]
  isDeliverable?: boolean
}): AssignmentContextAssessment {
  const title = (params.title || '').trim()
  const itemType = (params.itemType || '').trim()
  const pageText = (params.pageText || '').slice(0, 8000)
  const pageUrl = (params.pageUrl || '').trim()
  const isDeliverable = Boolean(params.isDeliverable)

  const directAttachments = extractDirectAttachments(params.links, pageUrl)
  const combinedText = `${title}\n${pageText}`

  const qualitativeMatches = combinedText.match(QUALITATIVE_COURSE_CUE_REGEX) ?? []
  const uniqueQualCues = new Set(qualitativeMatches.map((m) => m.toLowerCase().trim()))

  const unitMatches = combinedText.match(STRUCTURAL_UNIT_CUE_REGEX) ?? []
  const selfContainedHost = isSelfContainedPlatform(pageUrl)
  const isQuizOrMathType = QUIZ_OR_MATH_ITEM_TYPE_REGEX.test(`${itemType} ${title}`)
  const isQualitativeType = QUALITATIVE_ITEM_TYPE_REGEX.test(`${itemType} ${title}`)

  // Fast dormant path for self-contained quantitative/homework platforms (WebAssign, ALEKS, Pearson, etc.)
  if (
    selfContainedHost &&
    !isDeliverable &&
    directAttachments.length === 0 &&
    uniqueQualCues.size === 0
  ) {
    return {
      needed: false,
      reason: 'Self-contained platform task with no course-material references or attachments',
      cues: [],
      directAttachments: []
    }
  }

  // Fast dormant path for standalone quizzes/exams with no attachments and no course-material cues
  if (
    isQuizOrMathType &&
    !isDeliverable &&
    !isQualitativeType &&
    directAttachments.length === 0 &&
    uniqueQualCues.size === 0 &&
    unitMatches.length === 0
  ) {
    return {
      needed: false,
      reason: 'Standalone quiz/math task with no course-material references or attachments',
      cues: [],
      directAttachments: []
    }
  }

  // Trigger if deliverable, direct attachment present, or explicit course-material references exist
  const hasExplicitMaterialReference =
    uniqueQualCues.size > 0 || (unitMatches.length > 0 && !selfContainedHost)

  if (!isDeliverable && directAttachments.length === 0 && !hasExplicitMaterialReference) {
    return {
      needed: false,
      reason: 'Assignment appears self-contained with no rubric, reading, or module references',
      cues: [],
      directAttachments: []
    }
  }

  const cues = extractSearchCues(title, pageText)
  const reasons: string[] = []
  if (isDeliverable) reasons.push('deliverable assignment')
  if (directAttachments.length > 0) reasons.push(`${directAttachments.length} direct attachment(s)`)
  if (uniqueQualCues.size > 0) {
    reasons.push(`material cues (${[...uniqueQualCues].slice(0, 3).join(', ')})`)
  } else if (unitMatches.length > 0) {
    reasons.push(`unit reference (${unitMatches[0]})`)
  }

  return {
    needed: true,
    reason: `Course grounding triggered by ${reasons.join(' + ')}`,
    cues,
    directAttachments
  }
}

export { looksLikeViewerChrome }

function looksLikeAuthOrErrorPage(text: string): boolean {
  if (!text || text.trim().length < 50) return true
  if (looksLikeViewerChrome(text)) return true
  if (text.length > 1800) return false
  const lower = text.toLowerCase()
  const authSignals = [
    'sign in to your account',
    'log in to continue',
    'enter your password',
    'forgot password',
    'single sign-on',
    'session has expired',
    'access denied',
    '403 forbidden',
    '404 not found',
    'unauthorized access'
  ]
  return authSignals.some((sig) => lower.includes(sig))
}

/** Reason the most recent fetchAttachmentInTab call returned null (for grounding logs). */
let lastAttachmentFetchFailure = ''

/** Optional OCR hook for image-only documents, bounded per grounding run. */
interface ScannedDocOcrContext {
  reader: ScannedDocumentReader
  title: string
  signal: AbortSignal
  budget: { remaining: number }
  onLog?: (level: 'info' | 'warn', msg: string) => void
}

async function fetchAttachmentInTab(
  tabTarget: BrowserTabTarget,
  attachmentUrl: string,
  ocr?: ScannedDocOcrContext
): Promise<{ text: string; mime: string } | null> {
  lastAttachmentFetchFailure = ''
  const fail = (reason: string): null => {
    lastAttachmentFetchFailure = reason
    return null
  }
  // A cloud-document share link (Google Docs/Drive, Dropbox) opens an editor page: read the file.
  attachmentUrl = toDirectDocumentUrl(attachmentUrl) ?? attachmentUrl
  const tabOrigin = getOrigin(tabTarget.url)
  const attOrigin = getOrigin(attachmentUrl)
  const crossSite = !tabOrigin || !attOrigin || tabOrigin !== attOrigin
  try {
    let parsed: BrowserAttachmentFetchResult
    if (crossSite) {
      // Course files are often served from another domain (cloud storage / CDN signed links, e.g.
      // an LMS's converted-document bucket). The student's session is never sent there: fetch the
      // file directly, and accept it only if it really is a document (see fetchPublicDocument).
      parsed = await fetchPublicDocument(attachmentUrl, ocr?.signal)
      if (!parsed.ok) return fail(`document on another site (${attOrigin || 'unknown'}): ${parsed.error || 'not readable'}`)
    } else {
      const raw = await executeInLockedTab(tabTarget, buildBrowserAttachmentFetchScript(attachmentUrl))
      if (!raw) return fail('empty script result (likely too large for the browser bridge)')
      parsed = JSON.parse(raw) as BrowserAttachmentFetchResult
      if (!parsed.ok) return fail(parsed.error || 'fetch not ok')
    }

    const hint = parsed.mime && !ATTACHMENT_EXT_REGEX.test(attachmentUrl)
      ? parsed.mime
      : `${attachmentUrl} ${parsed.mime || ''}`

    let extracted = ''
    if (parsed.base64) {
      const buf = Buffer.from(parsed.base64, 'base64')
      extracted = extractTextFromBuffer(buf, hint)
      // Scanned (image-only) PDFs yield only footers/watermarks, and PDFs whose fonts lack a
      // Unicode map yield glyph-code noise: let the model read the pages instead (free Gemini key,
      // bounded per run). Never return the noise itself as if it were the document.
      const isPdf = /pdf/i.test(parsed.mime || '') || /\.pdf(?:$|[?#])/i.test(attachmentUrl) || buf.subarray(0, 4).toString('latin1') === '%PDF'
      if (isPdf && looksLikeScannedPdfText(extracted, buf.length)) {
        if (!ocr) return fail('PDF has no usable text layer and no AI page reader is available (non-Gemini key)')
        if (ocr.budget.remaining <= 0 || ocr.signal.aborted) {
          return fail('PDF has no usable text layer and this run\'s AI page-reading budget is used up')
        } else {
          ocr.budget.remaining--
          ocr.onLog?.('info', `[Grounding] "${ocr.title}" has no usable text layer (scanned or undecodable fonts, ${Math.round(buf.length / 1024)} KB) — reading its pages with the AI model`)
          try {
            let loggedAttempt = 0
            const notes = await ocr.reader({
              title: ocr.title,
              mimeType: 'application/pdf',
              dataBase64: parsed.base64,
              signal: ocr.signal,
              onRateLimitWait: (sec, attempt, max) => {
                if (attempt === loggedAttempt) return
                loggedAttempt = attempt
                ocr.onLog?.('info', `[Grounding] Rate limit while reading "${ocr.title}" — pausing ${sec}s, then resuming (wait ${attempt}/${max})`)
              }
            })
            if (notes.length >= 200) {
              extracted = notes
            } else {
              return fail('scanned PDF and the AI page reader returned too little text')
            }
          } catch (err) {
            return fail(`scanned PDF; AI page reader failed: ${err instanceof Error ? err.message.slice(0, 140) : String(err)}`)
          }
        }
      }
    } else if (parsed.text) {
      extracted = extractTextFromBuffer(Buffer.from(parsed.text, 'utf8'), parsed.mime || attachmentUrl)
    }

    if (!extracted) {
      return fail(`no extractable text (${parsed.mime || 'unknown type'}, ${parsed.byteLength ?? '?'} bytes; possibly a scanned/image PDF)`)
    }
    if (looksLikeAuthOrErrorPage(extracted)) return fail('response looked like a login/error page')
    return { text: extracted, mime: parsed.mime || '' }
  } catch (err) {
    return fail(err instanceof Error ? err.message.slice(0, 160) : 'unknown error')
  }
}

/**
 * Starts in-page text extraction from a pdf.js viewer (the viewer most LMSs use to display PDFs:
 * D2L, Canvas, Moodle). The viewer has already downloaded and parsed the PDF, so we read its text
 * layer instead of re-downloading a multi-MB binary through the browser bridge. Async work stores
 * its result on window.__afPdfExtract; poll it with buildPdfJsExtractPollScript().
 */
function buildPdfJsExtractStartScript(documentUrl: string): string {
  return `(function(){
  var docUrl = ${JSON.stringify(documentUrl)};
  var MAX_PAGES = 40, MAX_CHARS = 60000;
  window.__afPdfExtract = { status: 'running', text: '', pages: 0 };
  var roots = [document];
  for (var ri = 0; ri < roots.length && ri < 40; ri++) {
    try { roots[ri].querySelectorAll('*').forEach(function(el){ if (el.shadowRoot) roots.push(el.shadowRoot); }); } catch (e) {}
  }
  var app = null, lib = null;
  roots.forEach(function(root){
    root.querySelectorAll('iframe').forEach(function(fr){
      try {
        var w = fr.contentWindow;
        if (!app && w && w.PDFViewerApplication) app = w.PDFViewerApplication;
        if (!lib && w && w.pdfjsLib) lib = w.pdfjsLib;
      } catch (e) {}
    });
  });
  if (!app && window.PDFViewerApplication) app = window.PDFViewerApplication;
  if (!lib && window.pdfjsLib) lib = window.pdfjsLib;
  function waitForDoc(tries){
    return new Promise(function(resolve){
      (function check(n){
        if (app && app.pdfDocument) return resolve(app.pdfDocument);
        if (n <= 0) return resolve(null);
        setTimeout(function(){ check(n - 1); }, 500);
      })(tries);
    });
  }
  waitForDoc(app ? 16 : 0).then(function(doc){
    if (doc) return doc;
    if (lib && lib.getDocument) return lib.getDocument(docUrl).promise;
    return null;
  }).then(function(doc){
    if (!doc) { window.__afPdfExtract = { status: 'error', error: app || lib ? 'pdf not loaded' : 'no pdf.js viewer', text: '' }; return; }
    var total = Math.min(doc.numPages || 0, MAX_PAGES);
    var parts = [];
    var len = 0;
    function page(i){
      if (i > total || len >= MAX_CHARS) {
        window.__afPdfExtract = { status: 'done', text: parts.join('\\n\\n').slice(0, MAX_CHARS), pages: doc.numPages || 0 };
        return;
      }
      doc.getPage(i).then(function(p){ return p.getTextContent(); }).then(function(tc){
        var line = (tc.items || []).map(function(it){ return (it.str || '') + (it.hasEOL ? '\\n' : ' '); }).join('');
        line = line.replace(/[ \\t]+/g, ' ').replace(/\\n\\s*\\n+/g, '\\n').trim();
        if (line) { parts.push(line); len += line.length; }
        page(i + 1);
      }).catch(function(){ page(i + 1); });
    }
    page(1);
  }).catch(function(err){
    window.__afPdfExtract = { status: 'error', error: String(err && err.message || err).slice(0, 160), text: '' };
  });
  return app || lib ? 'started' : 'no-pdfjs';
})()`
}

function buildPdfJsExtractPollScript(): string {
  return `(function(){ var r = window.__afPdfExtract || { status: 'missing', text: '' }; return JSON.stringify(r); })()`
}

/** Extracts a viewed PDF's text through the page's own pdf.js viewer. Bounded to ~14s. */
async function extractPdfViaViewer(
  tab: BrowserTabTarget,
  documentUrl: string,
  signal: AbortSignal
): Promise<{ text: string; reason: string }> {
  let started = ''
  try {
    started = (await executeInLockedTab(tab, buildPdfJsExtractStartScript(documentUrl))) || ''
  } catch (err) {
    return { text: '', reason: err instanceof Error ? err.message.slice(0, 120) : 'start failed' }
  }
  if (!started.includes('started')) return { text: '', reason: 'no pdf.js viewer on page' }
  for (let i = 0; i < 14 && !signal.aborted; i++) {
    await waitMs(1000, signal)
    try {
      const raw = await executeInLockedTab(tab, buildPdfJsExtractPollScript())
      if (!raw) continue
      const res = JSON.parse(raw) as { status?: string; text?: string; error?: string }
      if (res.status === 'done') return { text: res.text || '', reason: res.text ? '' : 'pdf has no text layer (scanned?)' }
      if (res.status === 'error') return { text: '', reason: res.error || 'pdf.js error' }
    } catch {
      // keep polling
    }
  }
  return { text: '', reason: 'pdf.js extraction timed out' }
}

export function buildMaterialPageExtractorScript(): string {
  return `(function(){
  function cleanMultiline(s){
    return String(s || '')
      .replace(/\\u00a0/g, ' ')
      .replace(/\\r\\n?/g, '\\n')
      .split('\\n')
      .map(function(l){ return l.replace(/[ \\t]+/g, ' ').trim(); })
      .filter(Boolean)
      .join('\\n');
  }
  var hasPassword = !!document.querySelector('input[type="password"]');
  var transcriptText = '';
  var transcriptEls = document.querySelectorAll('[class*="transcript" i], [id*="transcript" i], [aria-label*="transcript" i], [data-testid*="transcript" i], [class*="caption-list" i], [class*="captions-panel" i]');
  for (var i = 0; i < transcriptEls.length; i++) {
    var txt = cleanMultiline(transcriptEls[i].innerText || transcriptEls[i].textContent || '');
    if (txt.length > transcriptText.length) transcriptText = txt;
  }

  var mainEl = document.querySelector('main, [role="main"], article, .user_content, .d2l-htmlblock, #content, .content-body') || document.body;
  var bodyText = cleanMultiline(mainEl ? (mainEl.innerText || mainEl.textContent || '') : '');

  var downloadHref = '';
  var dlCandidates = document.querySelectorAll('a[href*="download" i], a[href$=".pdf" i], a[href$=".docx" i], a[href$=".pptx" i], iframe[src*=".pdf" i], embed[src*=".pdf" i]');
  for (var j = 0; j < dlCandidates.length; j++) {
    var el = dlCandidates[j];
    var candidateUrl = el.href || el.src || '';
    if (candidateUrl && /^https?:\\/\\//i.test(candidateUrl)) {
      downloadHref = candidateUrl;
      break;
    }
  }

  // LMS Content viewers (D2L/Canvas/Blackboard) commonly wrap the actual reading/rubric in an
  // <iframe>: capture a same-origin document iframe's src (prefer file types) and/or its rendered
  // inner text so embedded readings are extracted cleanly.
  var iframeSrc = '';
  var iframeText = '';
  var frames = document.querySelectorAll('iframe[src], iframe');
  for (var k = 0; k < frames.length; k++) {
    var fr = frames[k];
    var src = fr.src || fr.getAttribute('src') || '';
    if (!iframeSrc && src && /^https?:\\/\\//i.test(src) && /\\.(pdf|docx|pptx|html?|txt)(?:$|[?#])/i.test(src)) {
      iframeSrc = src;
    }
    try {
      var fdoc = fr.contentDocument;
      if (fdoc && fdoc.body) {
        var ftxt = cleanMultiline(fdoc.body.innerText || fdoc.body.textContent || '');
        if (ftxt.length > iframeText.length) iframeText = ftxt;
      }
    } catch (e) { /* cross-origin iframe — not readable, skip */ }
    if (iframeSrc && iframeText.length > 400) break;
  }

  // The actual document behind an LMS file viewer. Viewers (pdf.js, D2L/Canvas/Blackboard file
  // previewers) render a PDF/DOCX/PPTX inside a relative "viewer.html?file=<encoded doc url>" iframe
  // and/or expose the raw file on a data-location / data-src attribute — resolve it to an absolute
  // same-origin URL so the file itself can be fetched and parsed instead of the viewer shell.
  var DOC_EXT = /\\.(pdf|docx?|pptx?|txt|rtf)(?:$|[?#])/i;
  function absUrl(u, base){
    try { return new URL(u, base || window.location.href).href; } catch (e) { return ''; }
  }
  function fromViewer(u){
    if (!u) return '';
    try {
      var parsed = new URL(u, window.location.href);
      var f = parsed.searchParams.get('file') || parsed.searchParams.get('url') || parsed.searchParams.get('src');
      if (f) {
        var decoded = f;
        for (var d = 0; d < 2 && /%[0-9a-f]{2}/i.test(decoded) && !DOC_EXT.test(decoded); d++) {
          try { decoded = decodeURIComponent(decoded); } catch (e2) { break; }
        }
        var resolved = absUrl(decoded, parsed.href);
        if (resolved && DOC_EXT.test(resolved)) return resolved;
      }
    } catch (e) {}
    return '';
  }
  var documentUrl = '';
  var dataEls = document.querySelectorAll('[data-location], [data-src], [data-file-url], [data-url]');
  for (var m = 0; m < dataEls.length && !documentUrl; m++) {
    var dl = dataEls[m];
    var raw = dl.getAttribute('data-location') || dl.getAttribute('data-src') || dl.getAttribute('data-file-url') || dl.getAttribute('data-url') || '';
    if (raw && DOC_EXT.test(raw)) documentUrl = absUrl(raw);
  }
  if (!documentUrl) {
    var viewers = document.querySelectorAll('iframe, embed, object');
    for (var n = 0; n < viewers.length && !documentUrl; n++) {
      var vEl = viewers[n];
      var vSrc = vEl.getAttribute('src') || vEl.getAttribute('data') || '';
      documentUrl = fromViewer(vSrc);
      if (!documentUrl && vSrc && DOC_EXT.test(vSrc.split('?')[0])) documentUrl = absUrl(vSrc);
      if (!documentUrl) {
        try { documentUrl = fromViewer(vEl.contentWindow && vEl.contentWindow.location ? vEl.contentWindow.location.href : ''); } catch (e3) {}
      }
    }
  }
  if (documentUrl && !/^https?:\\/\\//i.test(documentUrl)) documentUrl = '';

  // Linked documents on the page that hold the work's details: cloud share links (Google Docs/
  // Drive, Dropbox), document files, and links labelled as instructions / guidelines / rubric.
  var docLinks = [];
  var seenDoc = {};
  var DOC_LABEL = /\\b(instructions?|guidelines?|rubric|prompt|assignment\\s+(?:sheet|details|description)|requirements|grading\\s+criteria|project\\s+(?:description|details|overview))\\b/i;
  var SHARE_HOST = /^https:\\/\\/(?:docs\\.google\\.com\\/(?:document|presentation)|drive\\.google\\.com\\/(?:file|open)|(?:www\\.)?dropbox\\.com\\/(?:s|scl\\/fi)\\/)/i;
  var linkRoots = [document];
  for (var lr = 0; lr < linkRoots.length && lr < 60; lr++) {
    try {
      linkRoots[lr].querySelectorAll('*').forEach(function(el){
        if (el.shadowRoot) linkRoots.push(el.shadowRoot);
        // Lesson content often lives in a same-origin iframe (LMS content viewers)
        if (el.tagName === 'IFRAME') { try { if (el.contentDocument) linkRoots.push(el.contentDocument); } catch (e5) {} }
      });
    } catch (e4) {}
  }
  linkRoots.forEach(function(root){
    root.querySelectorAll('a[href]').forEach(function(a){
      if (docLinks.length >= 10) return;
      var href = a.href || '';
      if (!/^https?:\\/\\//i.test(href) || seenDoc[href]) return;
      var text = cleanMultiline(a.innerText || a.textContent || a.getAttribute('aria-label') || a.getAttribute('title') || '').replace(/\\n/g, ' ').slice(0, 140);
      var isShare = SHARE_HOST.test(href);
      var isFile = DOC_EXT.test(href.split('#')[0]);
      var isLabelled = DOC_LABEL.test(text) && !/^javascript:/i.test(href);
      if (!isShare && !isFile && !isLabelled) return;
      seenDoc[href] = 1;
      docLinks.push({ text: text, href: href, share: isShare, labelled: isLabelled });
    });
  });

  return JSON.stringify({
    documentUrl: documentUrl,
    url: window.location.href,
    title: document.title || '',
    hasPassword: hasPassword,
    transcriptText: transcriptText.slice(0, 18000),
    bodyText: bodyText.slice(0, 18000),
    downloadHref: downloadHref,
    iframeSrc: iframeSrc,
    iframeText: iframeText.slice(0, 18000),
    docLinks: docLinks
  });
})()`
}

interface LinkedDocCandidate {
  text: string
  href: string
  share: boolean
  labelled: boolean
  /** Title of the page that links it ("Week 5: Lecture Video and Slides"): names the deck's week */
  parentTitle?: string
}

/**
 * Title for a document read from a course page: its own label, prefixed with the page's week/unit
 * when the label doesn't name one ("Lecture Slides" on the Week 5 page → "Week 5 – Lecture Slides"),
 * so the deck counts for its week. Pure.
 */
export function linkedDocTitle(label: string, parentTitle?: string): string {
  const own = (label || 'Linked document').replace(/\s+/g, ' ').trim()
  if (unitNumberOf(own) !== null || !parentTitle) return own.slice(0, 120)
  const unit = parentTitle.match(/\b(?:week|wk|module|unit|lesson|chapter|session|topic|part)\s*#?\s*\d{1,2}\b/i)
  return (unit ? `${unit[0]} – ${own}` : own).slice(0, 120)
}

/** Linked instruction documents read per grounding run (each is one fetch; never a crawl). */
const MAX_LINKED_DOCS = 3

/**
 * Which of a material page's links to read for the work's details: instruction-labelled links and
 * cloud share links first, then plain document files. Excludes the page itself and the document
 * the page already displays (that one is read through its viewer).
 */
export function pickLinkedInstructionDocs(
  links: LinkedDocCandidate[],
  pageHref: string,
  displayedDocUrl?: string
): LinkedDocCandidate[] {
  const same = (a: string, b?: string): boolean => Boolean(b) && a.split('#')[0] === (b || '').split('#')[0]
  const score = (l: LinkedDocCandidate): number =>
    (l.labelled ? 4 : 0) + (l.share ? 3 : 0) + (/\b(rubric|instructions?|guidelines?)\b/i.test(l.text) ? 2 : 0)
  return links
    .filter((l) => /^https?:\/\//i.test(l.href) && !same(l.href, pageHref) && !same(l.href, displayedDocUrl))
    .filter((l) => !NAV_CHROME_LINK_REGEX.test(l.text) || l.share)
    .filter((l) => !/\b(video|youtube|vimeo|panopto|zoom)\b/i.test(`${l.text} ${l.href}`) || /\bdoc\b/i.test(l.text))
    .sort((a, b) => score(b) - score(a))
    .slice(0, MAX_LINKED_DOCS)
}

const COURSE_INDEX_LINK_REGEX =
  /^\s*(content|modules?|syllabus|files|readings?|course\s*materials?|lessons?|weekly|resources?|lectures?)\s*$/i

function findCourseIndexLink(links: PortalScoutLink[], currentUrl: string): PortalScoutLink | null {
  const curClean = currentUrl.split('#')[0].replace(/\/+$/, '')
  const curOrigin = getOrigin(currentUrl)
  const priorityOrder = ['modules', 'content', 'syllabus', 'readings', 'course materials', 'files', 'lessons', 'resources']

  const candidates = links.filter((l) => {
    const cleanHref = (l.href || '').split('#')[0].replace(/\/+$/, '')
    if (!cleanHref || cleanHref === curClean) return false
    if (curOrigin && getOrigin(cleanHref) !== curOrigin) return false
    return COURSE_INDEX_LINK_REGEX.test(l.text || '')
  })
  if (candidates.length === 0) return null

  candidates.sort((a, b) => {
    const aTxt = a.text.toLowerCase().trim()
    const bTxt = b.text.toLowerCase().trim()
    const aIdx = priorityOrder.findIndex((p) => aTxt.includes(p))
    const bIdx = priorityOrder.findIndex((p) => bTxt.includes(p))
    return (aIdx === -1 ? 99 : aIdx) - (bIdx === -1 ? 99 : bIdx)
  })
  return candidates[0]
}

const MODULE_FOLDER_KEYWORD_REGEX =
  /\b(final\s*project|syllabus|readings?|ethic|harm|module|unit|week|lesson|chapter|topic|course\s*documents?|course\s*materials?|lecture|slides?|overview|resources?)\b/i

/**
 * Second-hop selector for LMS Content/Modules trees that list module/unit FOLDERS instead of
 * direct readings. Picks the single best-matching folder to open (max 1 extra hop) — scored by
 * overlap with the assignment cues/title plus a universal module/unit/syllabus keyword bonus.
 * Zero school-specific hardcoding; skips nav chrome, calendar/event stubs, and already-cached links.
 */
function findBestModuleFolderLink(
  links: PortalScoutLink[],
  cues: string[],
  assignmentTitle: string,
  currentUrl: string,
  courseName: string,
  store: CourseContextStore
): PortalScoutLink | null {
  const curClean = currentUrl.split('#')[0].replace(/\/+$/, '')
  const curOrigin = getOrigin(currentUrl)
  const normalizedCues = cues.map((c) => c.toLowerCase().trim()).filter((c) => c.length >= 3)
  const titleTokens = assignmentTitle
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !CUE_STOPWORDS.has(w))

  const seen = new Set<string>()
  let best: { link: PortalScoutLink; score: number } | null = null

  for (const link of links) {
    const rawHref = (link.href || '').trim()
    if (!rawHref || !/^https?:\/\//i.test(rawHref)) continue
    const cleanHref = rawHref.split('#')[0].replace(/\/+$/, '')
    if (!cleanHref || cleanHref === curClean || seen.has(cleanHref)) continue
    if (curOrigin && getOrigin(cleanHref) !== curOrigin) continue
    seen.add(cleanHref)

    const label = (link.text || '').trim()
    const context = (link.context || '').trim()
    if (!label || NAV_CHROME_LINK_REGEX.test(label)) continue
    if (CALENDAR_EVENT_STUB_URL_REGEX.test(rawHref) || CALENDAR_EVENT_STUB_LABEL_REGEX.test(label)) continue
    if (store.findBySourceUrl(courseName, rawHref)) continue

    const labelLower = label.toLowerCase()
    const hayLower = `${label} ${context}`.toLowerCase()

    let score = 0
    for (const cue of normalizedCues) {
      if (labelLower.includes(cue)) score += 5
      else if (hayLower.includes(cue)) score += 2
    }
    for (const tok of titleTokens) {
      if (labelLower.includes(tok)) score += 2
      else if (hayLower.includes(tok)) score += 0.8
    }
    if (MODULE_FOLDER_KEYWORD_REGEX.test(labelLower)) score += 1.5

    // Require a genuine folder/keyword or cue match — never open an arbitrary link
    if (score < 1.5) continue
    if (!best || score > best.score) best = { link, score }
  }

  return best ? best.link : null
}

export function selectCueMatchingLinks(
  links: PortalScoutLink[],
  cues: string[],
  assignmentTitle: string,
  pageUrl: string,
  courseName: string,
  store: CourseContextStore,
  limit: number = MAX_TIER2_TARGETS,
  /** Pages being scanned right now: links back to them are navigation, never material */
  selfUrls: string[] = []
): Array<{ link: PortalScoutLink; score: number; kind: CourseContextSourceKind }> {
  const normalizedCues = cues.map((c) => c.toLowerCase().trim()).filter((c) => c.length >= 3)
  const titleTokens = assignmentTitle
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !CUE_STOPWORDS.has(w))

  const pageClean = pageUrl.split('#')[0].replace(/\/+$/, '')
  const seen = new Set<string>(selfUrls.map((u) => u.split('#')[0].replace(/\/+$/, '')).filter(Boolean))
  const scored: Array<{ link: PortalScoutLink; score: number; kind: CourseContextSourceKind }> = []

  for (const link of links) {
    const rawHref = (link.href || '').trim()
    if (!rawHref || !/^https?:\/\//i.test(rawHref)) continue
    const cleanHref = rawHref.split('#')[0].replace(/\/+$/, '')
    if (!cleanHref || cleanHref === pageClean || seen.has(cleanHref)) continue
    seen.add(cleanHref)

    const label = (link.text || '').trim()
    const context = (link.context || '').trim()
    if (!label || NAV_CHROME_LINK_REGEX.test(label)) continue
    // Never spend a Tier 2 slot on a calendar/event/due-date/dropbox submission stub
    if (CALENDAR_EVENT_STUB_URL_REGEX.test(rawHref) || CALENDAR_EVENT_STUB_LABEL_REGEX.test(label)) continue
    if (/^(?:home|course\s*home|overview|assignments|quizzes|exams|discussions|announcements|grades|people|modules|content|files)$/i.test(label)) continue
    if (COURSE_INDEX_LINK_REGEX.test(label) && !normalizedCues.includes(label.toLowerCase())) continue

    // Skip already cached URLs so we don't re-fetch them
    if (store.findBySourceUrl(courseName, rawHref)) continue

    const labelLower = label.toLowerCase()
    const hayLower = `${label} ${context}`.toLowerCase()

    let score = 0
    for (const cue of normalizedCues) {
      if (labelLower.includes(cue)) {
        score += 5
      } else if (hayLower.includes(cue)) {
        score += 2.5
      }
    }
    for (const tok of titleTokens) {
      if (labelLower.includes(tok)) {
        score += 2
      } else if (hayLower.includes(tok)) {
        score += 0.8
      }
    }

    // Require genuine cue/title match — NEVER bulk-grab unrelated course links
    if (score < 2.5) continue

    // Slight tie-breaker for direct documents / rubrics / readings / slides / transcripts
    if (ATTACHMENT_EXT_REGEX.test(rawHref) || ATTACHMENT_URL_HINT_REGEX.test(rawHref)) score += 1.2
    if (/\b(rubric|reading|slides?|lecture|transcript|case\s*study|syllabus)\b/i.test(labelLower)) score += 1.0

    const kind: CourseContextSourceKind = /\b(transcript|video|recording|panopto|echo360|kaltura)\b/i.test(
      `${labelLower} ${rawHref.toLowerCase()}`
    )
      ? 'transcript'
      : classifyAttachmentKind(label, rawHref, context)

    scored.push({ link, score, kind })
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

/** An in-page navigation entry (script-driven TOC/tree item that has no real href). */
export interface InPageNavEntry {
  text: string
  context: string
  selected: boolean
}

/**
 * Collects script-driven table-of-contents entries: `javascript:` / `#` anchors, onclick-only
 * anchors and ARIA tree items. Many LMS content trees (D2L "Table of Contents", Moodle/Blackboard
 * collapsible folders) render modules this way, so they are invisible to href-based link scouting.
 */
export function buildInPageNavEntriesScript(): string {
  return `(function(){
  function cleanInline(s){ return String(s || '').replace(/\\u00a0/g, ' ').split('\\n')[0].replace(/\\s+/g, ' ').trim(); }
  function isHidden(el){
    try { var r = el.getBoundingClientRect(); var cs = getComputedStyle(el);
      return (r.width === 0 && r.height === 0) || cs.visibility === 'hidden' || cs.display === 'none'; } catch (e) { return false; }
  }
  var roots = [document];
  for (var ri = 0; ri < roots.length && ri < 40; ri++) {
    try { roots[ri].querySelectorAll('*').forEach(function(el){ if (el.shadowRoot) roots.push(el.shadowRoot); }); } catch (e) {}
  }
  var SEL = 'a[href^="javascript" i], a[href="#"], a:not([href])[onclick], [role="treeitem"]';
  var out = []; var seen = {};
  roots.forEach(function(root){
    root.querySelectorAll(SEL).forEach(function(el){
      if (isHidden(el)) return;
      var text = cleanInline(el.getAttribute('aria-label') && el.getAttribute('role') === 'treeitem' ? el.getAttribute('aria-label') : (el.innerText || el.textContent || ''));
      if (!text || text.length < 3 || text.length > 140 || seen[text.toLowerCase()]) return;
      seen[text.toLowerCase()] = 1;
      var holder = el.closest('li, [role="treeitem"]') || el.parentElement;
      var cls = holder && typeof holder.className === 'string' ? holder.className : '';
      // Open entry: aria-selected/current, a "...Selected..." state class on its item (e.g. D2L
      // "d2l-le-TreeAccordionItem-SelectedRoot"), or a DISPLAYED screen-reader "selected" marker
      // (trees ship a hidden display:none marker on every item; only the open one shows it).
      var selected = !!(el.closest('[aria-selected="true"], [aria-current]:not([aria-current="false"])')) ||
        cls.split(/\\s+/).some(function(c){ return /selected/i.test(c) && !/(?:un|not)-?selected/i.test(c); });
      if (!selected && holder && holder.tagName === 'LI') {
        var marks = holder.querySelectorAll('span, div');
        for (var mi = 0; mi < marks.length && mi < 80; mi++) {
          var mk = marks[mi];
          if (mk.children.length !== 0 || mk.closest('li') !== holder) continue;
          if (String(mk.textContent || '').trim().toLowerCase() !== 'selected') continue;
          try { if (getComputedStyle(mk).display === 'none') continue; } catch (e) { continue; }
          selected = true; break;
        }
      }
      var ctx = holder ? String(holder.innerText || holder.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 220) : '';
      out.push({ text: text, context: ctx, selected: selected });
    });
  });
  return JSON.stringify(out.slice(0, 200));
})()`
}

export function buildClickInPageNavEntryScript(entryText: string): string {
  return `(function(){
  var want = ${JSON.stringify(entryText.toLowerCase())};
  function cleanInline(s){ return String(s || '').replace(/\\u00a0/g, ' ').split('\\n')[0].replace(/\\s+/g, ' ').trim().toLowerCase(); }
  var roots = [document];
  for (var ri = 0; ri < roots.length && ri < 40; ri++) {
    try { roots[ri].querySelectorAll('*').forEach(function(el){ if (el.shadowRoot) roots.push(el.shadowRoot); }); } catch (e) {}
  }
  // Anchors first (they carry the onclick handler), tree items only as a fallback
  var PASSES = ['a[href^="javascript" i], a[href="#"], a:not([href])[onclick]', '[role="treeitem"]'];
  for (var p = 0; p < PASSES.length; p++)
  for (var r = 0; r < roots.length; r++) {
    var els = roots[r].querySelectorAll(PASSES[p]);
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var t = el.getAttribute('role') === 'treeitem' && el.getAttribute('aria-label') ? cleanInline(el.getAttribute('aria-label')) : cleanInline(el.innerText || el.textContent || '');
      if (t === want) {
        try { el.scrollIntoView({ block: 'center' }); } catch (e) {}
        el.click();
        return 'clicked';
      }
    }
  }
  return 'missing';
})()`
}

/**
 * Ranks script-driven TOC entries worth expanding for this assignment. Prefers the syllabus,
 * readings and modules overlapping the assignment cues/title; demotes the highlighted (open) entry,
 * skips LMS chrome and calendar stubs. `childTexts` marks entries that
 * just appeared under a folder we opened, which earn a bonus so we descend into it.
 */
export function rankInPageNavEntries(
  entries: InPageNavEntry[],
  cues: string[],
  assignmentTitle: string,
  alreadyClicked: Set<string>,
  childTexts?: Set<string>
): InPageNavEntry[] {
  const normalizedCues = cues.map((c) => c.toLowerCase().trim()).filter((c) => c.length >= 3)
  const titleTokens = assignmentTitle
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !CUE_STOPWORDS.has(w))

  const scored: Array<{ entry: InPageNavEntry; score: number }> = []
  for (const entry of entries) {
    const label = entry.text.trim()
    const key = label.toLowerCase()
    if (!label || alreadyClicked.has(key)) continue
    if (NAV_CHROME_LINK_REGEX.test(label) || isUiChromePhrase(label)) continue
    if (CALENDAR_EVENT_STUB_LABEL_REGEX.test(label)) continue

    let score = 0
    for (const cue of normalizedCues) {
      if (key.includes(cue)) score += 5
    }
    for (const tok of titleTokens) {
      if (key.includes(tok)) score += 2
    }
    if (/\bsyllabus\b/i.test(label)) score += 4
    else if (/\b(readings?|course\s*(?:documents?|materials?)|lecture\s*(?:notes|slides)|slides?)\b/i.test(label)) score += 3
    else if (MODULE_FOLDER_KEYWORD_REGEX.test(label)) score += 1
    if (childTexts?.has(key)) score += 2.5
    // The highlighted entry is usually already on screen, but trees restore the pane separately
    // from the highlight, so demote rather than skip it.
    if (entry.selected) score -= 2.5
    if (score < 1) continue
    scored.push({ entry, score })
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.entry)
}

function waitMs(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
  })
}

const MAX_IN_PAGE_NAV_CLICKS = 4

/**
 * When an index page's modules are script-driven TOC entries (no hrefs), click the most relevant
 * ones (bounded) and collect the topic links each click reveals. Returns the newly revealed links.
 */
async function expandInPageNavigation(params: {
  tab: BrowserTabTarget
  baselineLinks: PortalScoutLink[]
  cues: string[]
  assignmentTitle: string
  wantTargets: (revealed: PortalScoutLink[]) => boolean
  signal: AbortSignal
  onLog?: (level: 'info' | 'warn', msg: string) => void
  /** Replaces the cue-based ranking (course-wide prompts expand entries spread across the term) */
  rank?: (entries: InPageNavEntry[], alreadyClicked: Set<string>) => InPageNavEntry[]
  maxClicks?: number
  /**
   * Asked once, on the first listing: the entries to expand first, by meaning (relevance-ranker.ts),
   * as lower-cased labels. Null/empty = the rule ranking decides every click.
   */
  prefer?: (entries: InPageNavEntry[]) => Promise<string[] | null>
}): Promise<PortalScoutLink[]> {
  const { tab, baselineLinks, cues, assignmentTitle, wantTargets, signal, onLog, rank, prefer } = params
  const maxClicks = params.maxClicks ?? MAX_IN_PAGE_NAV_CLICKS
  const knownHrefs = new Set(baselineLinks.map((l) => l.href.split('#')[0]))
  const clicked = new Set<string>()
  // Content trees restore the last-viewed module on load, so material links may already be on the
  // page before any click: seed them (syllabus/readings/rubric/slides) so they are not ignored.
  const revealed: PortalScoutLink[] = baselineLinks.filter((l) =>
    /\b(syllabus|readings?|rubric|lecture|slides?|chapter|article)\b/i.test(l.text || '') &&
    !NAV_CHROME_LINK_REGEX.test(l.text || '') &&
    !COURSE_INDEX_LINK_REGEX.test(l.text || '')
  )
  if (wantTargets(revealed)) return revealed
  let previousEntryTexts: Set<string> | null = null
  let childTexts: Set<string> | undefined
  let preferred: string[] | null | undefined

  for (let i = 0; i < maxClicks && !signal.aborted; i++) {
    let entries: InPageNavEntry[] = []
    try {
      const raw = await executeInLockedTab(tab, buildInPageNavEntriesScript())
      entries = raw ? (JSON.parse(raw) as InPageNavEntry[]) : []
    } catch {
      entries = []
    }
    if (previousEntryTexts) {
      const prev = previousEntryTexts
      childTexts = new Set(entries.map((e) => e.text.toLowerCase()).filter((t) => !prev.has(t)))
    }
    previousEntryTexts = new Set(entries.map((e) => e.text.toLowerCase()))

    if (preferred === undefined && prefer && entries.length > 0) {
      preferred = await prefer(entries).catch(() => null)
    }
    const preferredNext = (preferred || [])
      .map((k) => entries.find((e) => e.text.replace(/\s+/g, ' ').trim().toLowerCase() === k))
      .find((e): e is InPageNavEntry => Boolean(e) && !clicked.has((e as InPageNavEntry).text.toLowerCase()))
    const ranked = preferredNext
      ? [preferredNext]
      : rank
        ? rank(entries, clicked)
        : rankInPageNavEntries(entries, cues, assignmentTitle, clicked, childTexts)
    if (ranked.length === 0) break
    const pick = ranked[0]
    clicked.add(pick.text.toLowerCase())

    let clickResult = ''
    try {
      clickResult = (await executeInLockedTab(tab, buildClickInPageNavEntryScript(pick.text))) || ''
    } catch {
      clickResult = ''
    }
    if (!clickResult.includes('clicked')) continue
    onLog?.('info', `[Grounding] Tier 2 expanding table-of-contents entry "${pick.text}"`)

    // Poll briefly for the topic links this entry reveals (script-rendered, no page load)
    let found = 0
    for (let poll = 0; poll < 6 && !signal.aborted; poll++) {
      await waitMs(900, signal)
      try {
        const rawScout = await executeInLockedTab(tab, buildPortalScoutScript())
        if (!rawScout) continue
        const snap = JSON.parse(rawScout) as PortalScoutSnapshot
        for (const link of snap.links) {
          const key = link.href.split('#')[0]
          if (knownHrefs.has(key)) continue
          knownHrefs.add(key)
          revealed.push(link)
          found++
        }
      } catch {
        // keep polling
      }
      if (found > 0 && poll >= 1) break
    }
    if (found > 0) {
      onLog?.('info', `[Grounding] Tier 2 entry "${pick.text}" revealed ${found} new link(s)`)
    }
    if (wantTargets(revealed)) break
  }
  return revealed
}

/**
 * Fallback picker for links revealed by expanding a TOC entry: everything inside an opened
 * module is relevant by construction, so take document-like topics even without a cue match.
 */
function selectRevealedTopicLinks(
  revealed: PortalScoutLink[],
  pageUrl: string,
  courseName: string,
  store: CourseContextStore,
  limit: number
): Array<{ link: PortalScoutLink; score: number; kind: CourseContextSourceKind }> {
  const pageOrigin = getOrigin(pageUrl)
  const out: Array<{ link: PortalScoutLink; score: number; kind: CourseContextSourceKind }> = []
  const seen = new Set<string>()
  for (const link of revealed) {
    const href = (link.href || '').trim()
    const label = (link.text || '').trim()
    if (!href || !label || seen.has(href)) continue
    seen.add(href)
    if (pageOrigin && getOrigin(href) !== pageOrigin) continue
    if (NAV_CHROME_LINK_REGEX.test(label) || isUiChromePhrase(label)) continue
    if (CALENDAR_EVENT_STUB_URL_REGEX.test(href) || CALENDAR_EVENT_STUB_LABEL_REGEX.test(label)) continue
    if (store.findBySourceUrl(courseName, href)) continue
    let score = 1
    if (ATTACHMENT_EXT_REGEX.test(href) || ATTACHMENT_URL_HINT_REGEX.test(href)) score += 1.5
    if (/\bsyllabus\b/i.test(label)) score += 2.5
    else if (/\b(rubric|reading|slides?|lecture|chapter|article)\b/i.test(label)) score += 1
    out.push({ link, score, kind: classifyAttachmentKind(label, href, link.context || '') })
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit)
}

/**
 * 3-step Reactive Pull-on-Demand Grounding pipeline:
 *  - Zero-LLM triage: stays 100% dormant on self-contained tasks (0 browser hops).
 *  - Tier 1 (0 navigation hops): fetches up to 2 direct same-origin attachments right from `tabTarget`.
 *  - Tier 2 (targeted 1-2 hop lookup): ONLY when Tier 1 + cache still lacks grounded context and
 *    `courseUrl` is known, opens a temporary background tab to `courseUrl`, selects at most 2
 *    cue-matching links from the course index, extracts text/transcripts, caches them, and closes
 *    the temporary tab cleanly without disturbing the assignment tab.
 */
export async function gatherReactiveCourseContext(params: {
  tabTarget: BrowserTabTarget
  courseName: string
  courseUrl?: string
  assignmentTitle: string
  itemType?: string
  pageText: string
  pageUrl: string
  pageLinks?: PageLinkInput[]
  isDeliverable?: boolean
  store: CourseContextStore
  signal: AbortSignal
  onLog?: (level: 'info' | 'warn', msg: string) => void
  /** Reads image-only (scanned) PDFs via the AI model; omitted = scanned PDFs are skipped */
  readScannedDocument?: ScannedDocumentReader
  /** Fallback when rule-based lookup finds nothing readable: AI-guided, read-only course navigation */
  aiNavigator?: AiCourseNavigator
  /** Chooses what to open and what to send by meaning (relevance-ranker.ts); omitted = rules only */
  relevanceRanker?: RelevanceRanker
}): Promise<ReactiveGroundingResult> {
  const {
    tabTarget,
    courseName,
    courseUrl,
    assignmentTitle,
    itemType,
    pageText,
    pageUrl,
    pageLinks,
    isDeliverable,
    store,
    signal,
    onLog,
    readScannedDocument,
    aiNavigator,
    relevanceRanker
  } = params
  // Syllabus + up to 2 readings may need page reading (scans / undecodable fonts) on the free key
  const ocrBudget = { remaining: isDeliverable ? 3 : 2 }
  const ocrFor = (title: string): ScannedDocOcrContext | undefined =>
    readScannedDocument ? { reader: readScannedDocument, title, signal, budget: ocrBudget, onLog } : undefined

  const queryText = `${assignmentTitle} ${pageText.slice(0, 2000)}`.trim()
  // At most one ranking call for what to open and one for what to send (relevance-ranker.ts)
  const rankBudget: RankingBudget = { remaining: relevanceRanker ? MAX_RANKING_CALLS_PER_RUN : 0 }
  const savedSources = (): CourseContextSnippet[] =>
    store.listForCourse(courseName).filter((sn) => !isLowSubstanceSnippet(sn))

  if (signal.aborted) {
    return { block: '', sources: [], fetchedCount: 0 }
  }

  // Step 1: Deterministic zero-LLM triage
  const need = assessAssignmentContextNeed({
    title: assignmentTitle,
    itemType,
    pageText,
    pageUrl,
    links: pageLinks,
    isDeliverable
  })

  // A prompt about the whole course ("biggest takeaway from this course") always needs course material,
  // and needs it spread across the term — not whichever pages share its words.
  const scope = detectCourseWideScope(`${assignmentTitle}\n${pageText.slice(0, 4000)}`)
  if (scope.courseWide && !need.needed && !isSelfContainedPlatform(pageUrl)) {
    need.needed = true
    need.reason = 'Course grounding triggered by a whole-course prompt'
  }

  // Drop calendar/event stubs and sub-floor fragments cached by older builds so they can never
  // satisfy grounding (and silently suppress the real Content/Modules lookup).
  const pruned = store.pruneLowSubstanceSnippets(courseName)
  if (pruned > 0) {
    onLog?.(
      'info',
      `[Grounding] Discarded ${pruned} cached calendar/stub fragment(s) too thin to count as course material`
    )
  }

  // Dormant fast-path: check ONLY local cache for exact high-overlap hits (0 browser hops)
  if (!need.needed) {
    const cached = store.retrieveRelevantContext(courseName, queryText, 6000, {
      minScore: 4.5,
      requireLexicalMatch: true
    })
    return { ...cached, fetchedCount: 0 }
  }

  onLog?.('info', `[Grounding] ${need.reason} (cues: ${need.cues.slice(0, 4).join(', ') || 'none'})`)
  const courseWide = scope.courseWide && need.needed
  let fetchedCount = 0
  let tabReloaded = false

  // Tier 1 (0 navigation hops): fetch up to 2 direct same-origin attachments from the current tab
  const tier1Targets = need.directAttachments.slice(0, MAX_TIER1_ATTACHMENTS)
  for (const att of tier1Targets) {
    if (signal.aborted) break
    if (store.findBySourceUrl(courseName, att.url)) {
      continue
    }
    const fetched = await fetchAttachmentInTab(tabTarget, att.url, ocrFor(att.label))
    if (fetched && fetched.text.length >= 100) {
      store.upsertSnippet({
        courseName,
        title: att.label,
        sourceKind: att.kind,
        sourceUrl: att.url,
        excerpt: fetched.text
      })
      fetchedCount++
      onLog?.(
        'info',
        `[Grounding] Tier 1 cached ${att.kind} "${att.label}" (${fetched.text.length} chars) from ${redactUrlForTrace(att.url)}`
      )
    } else {
      onLog?.(
        'warn',
        `[Grounding] Tier 1 skipped unreadable/cross-origin attachment "${att.label}" (${redactUrlForTrace(att.url)})`
      )
    }
  }

  // Check if local cache + Tier 1 already provide strong grounded context
  const afterTier1 = store.retrieveRelevantContext(courseName, queryText, 8500, {
    minScore: 2.0,
    requireLexicalMatch: true
  })

  // The assignment may point at specific numbered material ("review the Week 16 slides"). Material
  // cached for other weeks (or the syllabus) must not stand in for it: look it up if it's missing.
  const missingReferenced = uncoveredNumberedCues(
    need.cues,
    store
      .listForCourse(courseName)
      .filter((sn) => !isLowSubstanceSnippet(sn))
      .map((sn) => sn.title)
  )

  // Whole-course prompt: the syllabus and to-do lists are not enough — it needs lecture/reading
  // content from several units of the term (portal/course-span.ts).
  const span: CourseSpanCoverage | null = courseWide
    ? assessCourseSpanCoverage(store.listForCourse(courseName).filter((sn) => !isLowSubstanceSnippet(sn)))
    : null
  const courseSpanShort = Boolean(span && !span.sufficient)
  const hasCourseUrl = Boolean(courseUrl && /^https?:\/\//i.test(courseUrl))

  // A deliverable (project/paper/deck) needs real breadth: one cached video or page must not stand
  // in for the whole course, so require >= 2 substantive sources before skipping the course lookup.
  const needsTier2 =
    !signal.aborted &&
    hasCourseUrl &&
    (courseSpanShort ||
      ((need.cues.length > 0 || Boolean(isDeliverable)) &&
        (isDeliverable
          ? afterTier1.block.length < 1800 || afterTier1.sources.length < 2 || missingReferenced.length > 0
          : afterTier1.block.length < 900 || (fetchedCount === 0 && afterTier1.sources.length === 0))))

  if (span) {
    onLog?.(
      'info',
      `[Grounding] Prompt covers the whole course ("${scope.phrase}"): ${span.reason}${
        courseSpanShort ? (hasCourseUrl ? ' — looking up lectures/readings across the term' : ' — no course link to look up more') : ''
      }`
    )
  }
  if (span && !courseSpanShort) {
    // covered: the course-span context below spreads the saved material
  } else if (!needsTier2 && !signal.aborted) {
    onLog?.(
      'info',
      `[Grounding] Using ${afterTier1.sources.length} saved course source(s) (${afterTier1.sources
        .slice(0, 3)
        .map((src) => `"${src.title.slice(0, 40)}"`)
        .join(', ')}) — no new lookup needed`
    )
  } else if (missingReferenced.length > 0) {
    onLog?.('info', `[Grounding] Assignment refers to ${missingReferenced.join(', ')}, not saved yet — looking it up`)
  }

  // Tier 2 (targeted 1-2 hop lookup in a temporary tab; assignment tab stays untouched)
  if (needsTier2 && courseUrl) {
    const tier2Limit = courseSpanShort
      ? MAX_COURSE_SPAN_TARGETS
      : isDeliverable
        ? MAX_TIER2_TARGETS_DELIVERABLE
        : MAX_TIER2_TARGETS
    const coveredUnits = span?.units ?? []
    // A thin lecture page saved earlier may be opened again in course-span mode: the deck or reading
    // it links is the week's real material (course-span.ts THIN_LECTURE_CHARS)
    const isCached = (href: string): boolean => {
      const saved = store.findBySourceUrl(courseName, href)
      return Boolean(saved) && !(courseSpanShort && saved && isThinLectureShell(saved))
    }
    // Course-wide prompts pick lecture/reading pages spread across uncovered units; others match cues
    type Tier2Target = { link: PortalScoutLink; score: number; kind: CourseContextSourceKind }
    const selectTargets = (links: PortalScoutLink[], fromUrl: string, selfUrls: string[], limit: number): Tier2Target[] =>
      courseSpanShort
        ? selectCourseSpanLinks({ links, pageUrl: fromUrl, coveredUnits, isCached, limit, selfUrls })
        : selectCueMatchingLinks(links, need.cues, assignmentTitle, pageUrl, courseName, store, limit, selfUrls)
    // Wider pool of rule-approved material links seen on the way, for the ranker's final pick: cue
    // matches plus content links that share no words with the prompt (rules would never pick those).
    const linkPool = new Map<string, Tier2Target>()
    const addToPool = (targets: Tier2Target[]): void => {
      for (const t of targets) {
        const key = t.link.href.split('#')[0]
        if (!linkPool.has(key)) linkPool.set(key, t)
      }
    }
    const pickTargets = (links: PortalScoutLink[], fromUrl: string, selfUrls: string[] = []): Tier2Target[] => {
      if (rankBudget.remaining > 0) {
        addToPool(selectTargets(links, fromUrl, selfUrls, MAX_RANKED_LINK_POOL))
        if (!courseSpanShort) {
          addToPool(selectCourseSpanLinks({ links, pageUrl: fromUrl, coveredUnits: [], isCached, limit: MAX_RANKED_LINK_POOL, selfUrls }))
        }
      }
      return selectTargets(links, fromUrl, selfUrls, tier2Limit)
    }
    // Ranker for a table of contents: which sections to expand, by meaning; once per run
    let navRankingAsked = false
    const preferNavEntries = async (entries: InPageNavEntry[]): Promise<string[] | null> => {
      const candidates = navEntryCandidates(entries, courseWide)
      if (candidates.length < 2) return null
      navRankingAsked = true
      const choice = await askRelevanceRanker(
        relevanceRanker,
        {
          purpose: 'open',
          assignmentTitle,
          prompt: pageText,
          courseWide,
          courseOutline: courseOutlineFrom(savedSources()),
          candidates,
          want: courseWide ? Math.min(candidates.length, COURSE_WIDE_RANK_DEPTH) : tier2Limit,
          signal
        },
        rankBudget,
        onLog
      )
      if (!choice) return null
      if (courseWide) {
        const labelOf = (id: string): string => candidates.find((c) => c.id === id)?.label || id
        choice.ids = spreadAcrossTerm(choice.ids, candidates.map((c) => c.id), (id) => unitNumberOf(labelOf(id)), tier2Limit)
      }
      const labels = choice.ids.map((id) => candidates.find((c) => c.id === id)?.label || id)
      onLog?.(
        'info',
        `[Relevance] Sections to open: ${labels.map((l) => `"${l.slice(0, 50)}"`).join(', ')}${choice.reason ? ` — ${choice.reason}` : ''}`
      )
      return choice.ids
    }
    // Course-span lookups keep going past the home page unless it already offers a real spread
    const wantMore = (n: number): boolean => (courseSpanShort ? n < 2 : n === 0)
    // Course-span: each lecture page links its deck — read one per week picked
    const linkedDocLimit = courseSpanShort ? MAX_COURSE_SPAN_TARGETS : MAX_LINKED_DOCS
    let tempTab: BrowserTabTarget | null = null
    const linkedDocQueue: LinkedDocCandidate[] = []
    const linkedDocSeen = new Set<string>()
    let linkedDocsTried = 0
    try {
      onLog?.(
        'info',
        `[Grounding] Tier 2 targeted lookup on ${redactUrlForTrace(courseUrl)} (max ${tier2Limit} items)`
      )
      tempTab = await openNewBrowserTab(tabTarget, courseUrl, signal, 12_000)
      if (tempTab && !signal.aborted) {
        let scout: PortalScoutSnapshot | null = null
        try {
          const rawScout = await executeInLockedTab(tempTab, buildPortalScoutScript())
          if (rawScout) scout = JSON.parse(rawScout) as PortalScoutSnapshot
        } catch {
          scout = null
        }

        if (scout && !scout.hasPasswordInput && !signal.aborted) {
          let chosen = pickTargets(scout.links, scout.url || courseUrl, [courseUrl, scout.url || ''])

          // If course home didn't list cue-matching materials directly, follow at most 1 index tab
          // (Modules/Content/Syllabus), then at most 1 further module/unit folder hop inside it.
          if (wantMore(chosen.length) && !signal.aborted) {
            const fromHome = chosen
            const indexLink = findCourseIndexLink(scout.links, scout.url || courseUrl)
            if (indexLink) {
              onLog?.(
                'info',
                `[Grounding] Tier 2 opening index "${indexLink.text}" (${redactUrlForTrace(indexLink.href)})`
              )
              const navTab = await navigateBrowserTabAndWait(tempTab, indexLink.href, signal, 10_000)
              if (navTab && !signal.aborted) {
                tempTab = navTab
                let indexScout: PortalScoutSnapshot | null = null
                try {
                  const rawIndexScout = await executeInLockedTab(tempTab, buildPortalScoutScript())
                  if (rawIndexScout) {
                    const parsedIndex = JSON.parse(rawIndexScout) as PortalScoutSnapshot
                    if (!parsedIndex.hasPasswordInput) {
                      indexScout = parsedIndex
                      chosen = pickTargets(indexScout.links, parsedIndex.url || indexLink.href, [
                        tempTab?.url || '',
                        indexLink.href,
                        parsedIndex.url || ''
                      ])
                    }
                  }
                } catch {
                  // Ignore scout parse errors on index page
                }

                // Script-driven table of contents (e.g. D2L Content "Table of Contents"): module
                // entries are javascript:/onclick anchors with no href, so click the most relevant
                // ones (syllabus, readings, cue-matching modules; max 4 clicks) and collect the
                // topic links each reveals.
                if (wantMore(chosen.length) && indexScout && !signal.aborted && tempTab && courseSpanShort) {
                  // Whole-course prompt on a script-driven table of contents: expand unit folders
                  // spread across the term (bounded clicks) and take the lecture/reading in each.
                  const tocUrl = tempTab.url || indexLink.href
                  const revealed = await expandInPageNavigation({
                    tab: tempTab,
                    baselineLinks: indexScout.links,
                    cues: need.cues,
                    assignmentTitle,
                    // Enough when the picks cover enough distinct weeks (unnumbered filler doesn't count)
                    wantTargets: (r) => pickTargets(r, tocUrl).filter((t) => unitNumberOf(t.link.text) !== null).length >= tier2Limit,
                    signal,
                    onLog,
                    rank: createCourseSpanNavPlanner<InPageNavEntry>(coveredUnits, tier2Limit),
                    prefer: relevanceRanker ? preferNavEntries : undefined,
                    // A planned week may hold no lecture: allow a couple of extra clicks to fill it
                    maxClicks: MAX_IN_PAGE_NAV_CLICKS + 2
                  })
                  if (revealed.length > 0) chosen = pickTargets(revealed, tocUrl)
                } else if (chosen.length === 0 && indexScout && !signal.aborted && tempTab) {
                  const revealed = await expandInPageNavigation({
                    tab: tempTab,
                    baselineLinks: indexScout.links,
                    cues: need.cues,
                    assignmentTitle,
                    wantTargets: (r) =>
                      selectRevealedTopicLinks(r, tempTab?.url || indexLink.href, courseName, store, tier2Limit)
                        .length >= tier2Limit,
                    signal,
                    onLog,
                    prefer: relevanceRanker ? preferNavEntries : undefined
                  })
                  if (revealed.length > 0) {
                    const cueMatched = selectCueMatchingLinks(revealed, need.cues, assignmentTitle, pageUrl, courseName, store, tier2Limit)
                    const fallback = selectRevealedTopicLinks(
                      revealed,
                      tempTab?.url || indexLink.href,
                      courseName,
                      store,
                      tier2Limit
                    )
                    // The syllabus frames every deliverable (objectives, required readings, grading):
                    // reserve it a slot when present, then cue matches, then other revealed material.
                    const syllabus = fallback.filter((c) => /\bsyllabus\b/i.test(c.link.text || ''))
                    const merged: typeof chosen = []
                    const have = new Set<string>()
                    for (const c of [...syllabus.slice(0, 1), ...cueMatched, ...fallback]) {
                      if (merged.length >= tier2Limit) break
                      if (have.has(c.link.href)) continue
                      have.add(c.link.href)
                      merged.push(c)
                    }
                    chosen = merged
                  }
                }

                // Whole-course prompt on an index of unit FOLDERS with real links ("Week 3",
                // "Module 5"): open up to 3 folders spread across the term and take the best
                // lecture/reading inside each (one navigation per folder, never a crawl).
                if (courseSpanShort && chosen.length < tier2Limit && indexScout && !signal.aborted && tempTab) {
                  const folderEntries = indexScout.links
                    .filter((l) => /^https?:\/\//i.test(l.href || '') && !isCached(l.href))
                    .map((l) => ({ ...l, text: (l.text || '').trim() }))
                  const haveUnits = new Set<number>([...coveredUnits])
                  for (const c of chosen) {
                    const u = unitNumberOf(c.link.text)
                    if (u !== null) haveUnits.add(u)
                  }
                  const folders = rankCourseSpanNavEntries(folderEntries, haveUnits, new Set(), Math.min(3, tier2Limit - chosen.length))
                  const fromFolders: typeof chosen = []
                  for (const folder of folders) {
                    if (signal.aborted || !tempTab) break
                    onLog?.('info', `[Grounding] Tier 2 opening unit folder "${folder.text}" (${redactUrlForTrace(folder.href)})`)
                    const folderTab = await navigateBrowserTabAndWait(tempTab, folder.href, signal, 10_000)
                    if (!folderTab || signal.aborted) continue
                    tempTab = folderTab
                    try {
                      const rawFolderScout = await executeInLockedTab(tempTab, buildPortalScoutScript())
                      if (!rawFolderScout) continue
                      const folderScout = JSON.parse(rawFolderScout) as PortalScoutSnapshot
                      if (folderScout.hasPasswordInput) continue
                      const inFolder = selectCourseSpanLinks({
                        links: folderScout.links,
                        pageUrl: folderScout.url || folder.href,
                        coveredUnits: [],
                        isCached,
                        limit: 1,
                        selfUrls: [folder.href]
                      })
                      fromFolders.push(...inFolder)
                    } catch {
                      // Ignore scout parse errors on a unit folder
                    }
                  }
                  chosen = [...chosen, ...fromFolders]
                }

                // Second hop: the Content/Modules index often lists module/unit FOLDERS (e.g.
                // "Final Project", "Module 4", "Syllabus & Info"), not direct readings. Open the
                // single best-matching folder (max 1 extra hop) and re-scout for the real lesson
                // pages / PDFs / PPTX / DOCX inside it.
                if (chosen.length === 0 && !courseSpanShort && indexScout && !signal.aborted && tempTab) {
                  const folderLink = findBestModuleFolderLink(
                    indexScout.links,
                    need.cues,
                    assignmentTitle,
                    tempTab.url || indexLink.href,
                    courseName,
                    store
                  )
                  if (folderLink) {
                    onLog?.(
                      'info',
                      `[Grounding] Tier 2 opening module folder "${folderLink.text}" (${redactUrlForTrace(folderLink.href)})`
                    )
                    const folderTab = await navigateBrowserTabAndWait(tempTab, folderLink.href, signal, 10_000)
                    if (folderTab && !signal.aborted) {
                      tempTab = folderTab
                      try {
                        const rawFolderScout = await executeInLockedTab(tempTab, buildPortalScoutScript())
                        if (rawFolderScout) {
                          const folderScout = JSON.parse(rawFolderScout) as PortalScoutSnapshot
                          if (!folderScout.hasPasswordInput) {
                            chosen = selectCueMatchingLinks(
                              folderScout.links,
                              need.cues,
                              assignmentTitle,
                              pageUrl,
                              courseName,
                              store,
                              tier2Limit
                            )
                          }
                        }
                      } catch {
                        // Ignore scout parse errors on module folder page
                      }
                    }
                  }
                }
              }
            }
            // Course-span: keep what the home page offered alongside what the index added
            if (courseSpanShort && fromHome.length > 0) {
              const seenHref = new Set<string>()
              chosen = [...fromHome, ...chosen].filter((c) => {
                const key = c.link.href.split('#')[0]
                if (seenHref.has(key)) return false
                seenHref.add(key)
                return true
              })
            }
          }

          // Read one chosen material page/file and cache it if it holds real course content
          const extractTarget = async (target: { link: PortalScoutLink; kind: CourseContextSourceKind }): Promise<void> => {
            if (signal.aborted || !tempTab) return

            // Try direct sync XHR first if it looks like a downloadable file on the same origin
            if (ATTACHMENT_EXT_REGEX.test(target.link.href) || ATTACHMENT_URL_HINT_REGEX.test(target.link.href)) {
              const directFile = await fetchAttachmentInTab(tempTab, target.link.href, ocrFor(target.link.text))
              if (directFile && directFile.text.length >= 100) {
                store.upsertSnippet({
                  courseName,
                  title: target.link.text,
                  sourceKind: target.kind,
                  sourceUrl: target.link.href,
                  excerpt: directFile.text
                })
                fetchedCount++
                onLog?.(
                  'info',
                  `[Grounding] Tier 2 cached ${target.kind} "${target.link.text}" (${directFile.text.length} chars) from ${redactUrlForTrace(target.link.href)}`
                )
                return
              }
            }

            // Otherwise navigate temporary tab to the target page and extract readable content or transcript
            const visited = await navigateBrowserTabAndWait(tempTab, target.link.href, signal, 10_000)
            if (!visited || signal.aborted) return
            tempTab = visited

            try {
              const rawPage = await executeInLockedTab(tempTab, buildMaterialPageExtractorScript())
              if (!rawPage) return
              const pageData = JSON.parse(rawPage) as {
                documentUrl?: string
                url?: string
                title?: string
                hasPassword?: boolean
                transcriptText?: string
                bodyText?: string
                downloadHref?: string
                iframeSrc?: string
                iframeText?: string
                docLinks?: Array<{ text: string; href: string; share: boolean; labelled: boolean }>
              }
              if (pageData.hasPassword) return
              linkedDocQueue.push(
                ...pickLinkedInstructionDocs(pageData.docLinks || [], target.link.href, pageData.documentUrl)
                  // Course-span: one document per lecture page, so every picked week gets its deck
                  .slice(0, courseSpanShort ? 1 : MAX_LINKED_DOCS)
                  .map((d) => ({ ...d, parentTitle: target.link.text }))
              )

              let finalKind: CourseContextSourceKind = target.kind
              let extractedText = ''
              let extractedFrom = target.link.href

              // A file viewer (pdf.js / LMS previewer) wraps the real document: fetch the file itself
              if (pageData.documentUrl) {
                const viewedFile = await fetchAttachmentInTab(tempTab, pageData.documentUrl, ocrFor(target.link.text))
                if (viewedFile && viewedFile.text.length >= 100) {
                  extractedText = viewedFile.text
                  extractedFrom = pageData.documentUrl
                  if (/\.pptx?(?:$|[?#])/i.test(pageData.documentUrl)) finalKind = 'slides'
                } else {
                  const fetchFailure = lastAttachmentFetchFailure || 'too little text'
                  const viaViewer = await extractPdfViaViewer(tempTab, pageData.documentUrl, signal)
                  if (viaViewer.text.length >= 100) {
                    extractedText = viaViewer.text
                    extractedFrom = pageData.documentUrl
                  } else {
                    onLog?.(
                      'warn',
                      `[Grounding] Tier 2 could not read the document inside the viewer at ${redactUrlForTrace(pageData.documentUrl)} (download: ${fetchFailure}; viewer: ${viaViewer.reason || 'too little text'})`
                    )
                  }
                }
              }
              // The page is only a viewer shell around that document: its chrome text is not the reading
              const viewerShellOnly = Boolean(pageData.documentUrl) && !extractedText

              if (extractedText) {
                // already resolved from the viewer's underlying file
              } else if (pageData.transcriptText && pageData.transcriptText.length >= 120) {
                finalKind = 'transcript'
                extractedText = pageData.transcriptText
              } else if (
                !viewerShellOnly &&
                pageData.downloadHref &&
                (!pageData.bodyText || pageData.bodyText.length < 300)
              ) {
                const embeddedFile = await fetchAttachmentInTab(tempTab, pageData.downloadHref, ocrFor(target.link.text))
                if (embeddedFile && embeddedFile.text.length >= 100) {
                  extractedText = embeddedFile.text
                }
              }

              // Embedded LMS content-viewer iframe (D2L/Canvas/Blackboard wrap readings in an <iframe>)
              if (
                !extractedText &&
                !viewerShellOnly &&
                pageData.iframeSrc &&
                (!pageData.bodyText || pageData.bodyText.length < 300)
              ) {
                const framedFile = await fetchAttachmentInTab(tempTab, pageData.iframeSrc, ocrFor(target.link.text))
                if (framedFile && framedFile.text.length >= 100) {
                  extractedText = framedFile.text
                }
              }

              if (!extractedText && !viewerShellOnly && pageData.iframeText && pageData.iframeText.length >= 260) {
                extractedText = pageData.iframeText
              }

              // Raised floor (260) so tiny calendar/metadata stubs never masquerade as real readings
              if (!extractedText && !viewerShellOnly && pageData.bodyText && pageData.bodyText.length >= 260) {
                extractedText = pageData.bodyText
              }

              if (extractedText && !looksLikeAuthOrErrorPage(extractedText)) {
                const snippetTitle = (target.link.text || pageData.title || 'Course Material').slice(0, 120)
                store.upsertSnippet({
                  courseName,
                  title: snippetTitle,
                  sourceKind: finalKind,
                  sourceUrl: target.link.href,
                  excerpt: extractedText
                })
                fetchedCount++
                onLog?.(
                  'info',
                  `[Grounding] Tier 2 cached ${finalKind} "${snippetTitle}" (${extractedText.length} chars) from ${redactUrlForTrace(extractedFrom)}`
                )
              } else {
                onLog?.(
                  'warn',
                  `[Grounding] Tier 2 found no readable material on "${target.link.text}" (${redactUrlForTrace(target.link.href)})`
                )
              }
            } catch (err) {
              onLog?.(
                'warn',
                `[Grounding] Tier 2 skipped "${target.link.text}": ${err instanceof Error ? err.message : String(err)}`
              )
            }
          }

          // Read the documents the visited pages link to for the work's details (instructions doc,
          // rubric, assignment sheet) — at most MAX_LINKED_DOCS per run, never a crawl.
          const readLinkedDocs = async (): Promise<void> => {
            while (linkedDocQueue.length > 0 && linkedDocsTried < linkedDocLimit && !signal.aborted && tempTab) {
              const doc = linkedDocQueue.shift()!
              if (linkedDocSeen.has(doc.href) || store.findBySourceUrl(courseName, doc.href)) continue
              linkedDocSeen.add(doc.href)
              linkedDocsTried++
              const label = linkedDocTitle(doc.text, doc.parentTitle)
              const got = await fetchAttachmentInTab(tempTab, doc.href, ocrFor(label))
              if (got && got.text.length >= 100) {
                const kind = classifyAttachmentKind(label, doc.href, '')
                store.upsertSnippet({ courseName, title: label, sourceKind: kind, sourceUrl: doc.href, excerpt: got.text })
                fetchedCount++
                onLog?.('info', `[Grounding] Read linked ${kind} "${label.slice(0, 60)}" (${got.text.length} chars) from ${redactUrlForTrace(doc.href)}`)
              } else {
                onLog?.('warn', `[Grounding] Couldn't read linked document "${label.slice(0, 60)}" (${redactUrlForTrace(doc.href)}): ${lastAttachmentFetchFailure || 'too little text'}`)
              }
            }
          }

          // Ranker's final pick among everything the rules allowed, when it hasn't already chosen
          // the sections (one "what to open" call per run)
          if (!navRankingAsked && relevanceRanker && !signal.aborted) {
            addToPool(chosen)
            const poolList = [...linkPool.values()]
            if (poolList.length > Math.min(chosen.length, tier2Limit) || (poolList.length >= 2 && chosen.length === 0)) {
              const choice = await askRelevanceRanker(
                relevanceRanker,
                {
                  purpose: 'open',
                  assignmentTitle,
                  prompt: pageText,
                  courseWide,
                  courseOutline: courseOutlineFrom(savedSources()),
                  candidates: poolList.map((t) => ({
                    id: t.link.href.split('#')[0],
                    label: t.link.text,
                    detail: t.link.context
                  })),
                  want: courseWide ? Math.min(poolList.length, COURSE_WIDE_RANK_DEPTH) : tier2Limit,
                  signal
                },
                rankBudget,
                onLog
              )
              if (choice) {
                const byId = new Map(poolList.map((t) => [t.link.href.split('#')[0], t] as const))
                const ids = courseWide
                  ? spreadAcrossTerm(choice.ids, [...byId.keys()], (id) => unitNumberOf(byId.get(id)?.link.text || ''), tier2Limit)
                  : choice.ids
                chosen = mergeRanked(chosen, byId, ids, tier2Limit, true)
                onLog?.(
                  'info',
                  `[Relevance] Pages to read: ${chosen.map((c) => `"${c.link.text.slice(0, 50)}"`).join(', ')}${choice.reason ? ` — ${choice.reason}` : ''}`
                )
              }
            }
          }

          // Extract a bounded number of cue-matching targets (never bulk-crawl)
          const fetchedBeforeTargets = fetchedCount
          for (const target of chosen.slice(0, tier2Limit)) {
            if (signal.aborted || !tempTab) break
            await extractTarget(target)
          }
          await readLinkedDocs()

          // Outcome check: did the rule-based lookup yield any readable course material? If not, the
          // layout didn't match our patterns — let the AI navigator find the materials (read-only,
          // bounded) instead of silently writing the deliverable without the course.
          // Success means finding what the assignment refers to, not just "something got saved":
          // if it named numbered material ("Week 16") that is still missing, keep looking.
          const stillMissing = uncoveredNumberedCues(
            missingReferenced,
            store
              .listForCourse(courseName)
              .filter((sn) => !isLowSubstanceSnippet(sn))
              .map((sn) => sn.title)
          )
          if (
            (fetchedCount === fetchedBeforeTargets || stillMissing.length > 0) &&
            aiNavigator &&
            !signal.aborted &&
            tempTab
          ) {
            onLog?.(
              'info',
              fetchedCount === fetchedBeforeTargets
                ? '[Grounding] Rule-based lookup found no readable course material — asking the AI navigator (read-only, max 5 steps)'
                : `[Grounding] Rule-based lookup didn't find ${stillMissing.join(', ')} — asking the AI navigator (read-only, max 5 steps)`
            )
            const home = await navigateBrowserTabAndWait(tempTab, courseUrl, signal, 12_000)
            if (home && !signal.aborted) {
              tempTab = home
              const navTargets = await aiNavigator({
                browser: {
                  execute: (js) => executeInLockedTab(tempTab as BrowserTabTarget, js),
                  navigate: async (url) => {
                    const moved = await navigateBrowserTabAndWait(tempTab as BrowserTabTarget, url, signal, 10_000)
                    if (moved) tempTab = moved
                    return Boolean(moved)
                  }
                },
                courseUrl,
                assignmentTitle,
                courseName,
                cues: need.cues,
                alreadyHave: store
                  .listForCourse(courseName)
                  .filter((sn) => !isLowSubstanceSnippet(sn))
                  .map((sn) => sn.title),
                maxTargets: tier2Limit,
                signal,
                onLog
              }).catch((err: unknown) => {
                onLog?.('warn', `[Grounding] AI navigator failed: ${err instanceof Error ? err.message.slice(0, 140) : String(err)}`)
                return [] as PortalScoutLink[]
              })
              for (const link of navTargets) {
                if (signal.aborted || !tempTab) break
                if (store.findBySourceUrl(courseName, link.href)) continue
                await extractTarget({ link, kind: classifyAttachmentKind(link.text, link.href, link.context || '') })
              }
              await readLinkedDocs()
            }
          }
          if (fetchedCount === fetchedBeforeTargets && !signal.aborted) {
            onLog?.(
              'warn',
              '[Grounding] No readable course material found for this assignment — the draft will rely on the assignment page alone'
            )
          }
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      onLog?.('warn', `[Grounding] Tier 2 lookup aborted/failed: ${msg.slice(0, 140)}`)
    } finally {
      if (
        tempTab &&
        (tempTab.tabId !== tabTarget.tabId || tempTab.windowId !== tabTarget.windowId)
      ) {
        await closeBrowserTab(tempTab).catch(() => undefined)
      } else if (tempTab && pageUrl && !signal.aborted) {
        // Single-tab browser fallback (e.g. mock-browser): restore the assignment page cleanly
        await navigateBrowserTabAndWait(tabTarget, pageUrl, signal, 8000).catch(() => undefined)
        tabReloaded = true
      }
    }
  }

  const finalContext =
    (await choosePackageByMeaning({
      ranker: relevanceRanker,
      budget: rankBudget,
      saved: savedSources(),
      courseWide,
      courseName,
      assignmentTitle,
      pageText,
      store,
      signal,
      onLog
    })) ??
    (courseWide
      ? store.retrieveCourseSpanContext(courseName, 8500)
      : store.retrieveRelevantContext(courseName, queryText, 8500))
  return {
    ...finalContext,
    fetchedCount,
    tabReloaded,
    courseWide
  }
}

/**
 * Which saved sources reach the writer, chosen by meaning (relevance-ranker.ts). Null = keep the rule
 * selection (no ranker, nothing to choose between, or the call failed).
 */
async function choosePackageByMeaning(p: {
  ranker?: RelevanceRanker
  budget: RankingBudget
  saved: CourseContextSnippet[]
  courseWide: boolean
  courseName: string
  assignmentTitle: string
  pageText: string
  store: CourseContextStore
  signal: AbortSignal
  onLog?: (level: 'info' | 'warn', msg: string) => void
}): Promise<{ block: string; sources: Array<{ title: string; sourceKind: string }> } | null> {
  if (!p.ranker || p.budget.remaining <= 0 || p.signal.aborted) return null
  const pool = packageCandidates(p.saved, p.courseWide)
  if (pool.length < 2) return null
  const want = p.courseWide ? 5 : 4
  const choice = await askRelevanceRanker(
    p.ranker,
    {
      purpose: 'package',
      assignmentTitle: p.assignmentTitle,
      prompt: p.pageText,
      courseWide: p.courseWide,
      courseOutline: courseOutlineFrom(p.saved),
      candidates: pool.map(packageCandidateView),
      want: p.courseWide ? Math.min(pool.length, COURSE_WIDE_RANK_DEPTH) : want,
      signal: p.signal
    },
    p.budget,
    p.onLog
  )
  if (!choice) return null
  const byId = new Map(pool.map((s) => [s.id, s] as const))
  const ranked = mergeRanked<CourseContextSnippet>([], byId, choice.ids, pool.length, false)
  // Whole-course: best from each part of the term first, then the model's order
  const chosen = p.courseWide
    ? spreadAcrossTerm(ranked, pool, (s) => unitNumberOf(s.title), want, (s) => s.excerpt.length)
    : ranked.slice(0, want)
  if (chosen.length === 0) return null
  const ordered = orderChosenPackage(chosen, p.saved, p.courseWide)
  p.onLog?.(
    'info',
    `[Relevance] Sources for the writer (${chosen.length} of ${pool.length} saved): ${chosen
      .map((s) => `"${s.title.slice(0, 50)}"`)
      .join(', ')}${choice.reason ? ` — ${choice.reason}` : ''}`
  )
  return p.store.contextFromSnippets(p.courseName, ordered, 8500, p.courseWide)
}
