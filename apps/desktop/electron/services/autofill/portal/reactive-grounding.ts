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
  type CourseContextSourceKind
} from './course-context-store'
import {
  buildBrowserAttachmentFetchScript,
  extractTextFromBuffer,
  type BrowserAttachmentFetchResult
} from './document-extractor'
import { buildPortalScoutScript } from './page-scripts'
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
}

const MAX_TIER1_ATTACHMENTS = 2
const MAX_TIER2_TARGETS = 2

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
  /\b(log\s*out|sign\s*out|log\s*in|sign\s*in|privacy\s*policy|terms\s*of\s*(use|service)|accessibility|help\s*center|support|calendar|grades|inbox|dashboard|account|profile|settings|notifications|people|roster|zoom|panopto\s*home|skip\s*to)\b/i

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
  'rubric criteria'
])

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
  if (/\.pptx(?:$|[?#])|\b(slides?|deck|powerpoint|lecture\s*slides?)\b/.test(hay)) return 'slides'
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

    const isFileExt = ATTACHMENT_EXT_REGEX.test(rawHref)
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
    const clean = raw.replace(/\s+/g, ' ').trim()
    const key = clean.toLowerCase()
    if (!clean || clean.length < 3 || clean.length > 48) return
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

function looksLikeAuthOrErrorPage(text: string): boolean {
  if (!text || text.trim().length < 50) return true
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

async function fetchAttachmentInTab(
  tabTarget: BrowserTabTarget,
  attachmentUrl: string
): Promise<{ text: string; mime: string } | null> {
  const tabOrigin = getOrigin(tabTarget.url)
  const attOrigin = getOrigin(attachmentUrl)
  if (!tabOrigin || !attOrigin || tabOrigin !== attOrigin) {
    return null
  }
  try {
    const raw = await executeInLockedTab(tabTarget, buildBrowserAttachmentFetchScript(attachmentUrl))
    if (!raw) return null
    const parsed = JSON.parse(raw) as BrowserAttachmentFetchResult
    if (!parsed.ok) return null

    const hint = parsed.mime && !ATTACHMENT_EXT_REGEX.test(attachmentUrl)
      ? parsed.mime
      : `${attachmentUrl} ${parsed.mime || ''}`

    let extracted = ''
    if (parsed.base64) {
      const buf = Buffer.from(parsed.base64, 'base64')
      extracted = extractTextFromBuffer(buf, hint)
    } else if (parsed.text) {
      extracted = extractTextFromBuffer(Buffer.from(parsed.text, 'utf8'), parsed.mime || attachmentUrl)
    }

    if (!extracted || looksLikeAuthOrErrorPage(extracted)) return null
    return { text: extracted, mime: parsed.mime || '' }
  } catch {
    return null
  }
}

function buildMaterialPageExtractorScript(): string {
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

  return JSON.stringify({
    url: window.location.href,
    title: document.title || '',
    hasPassword: hasPassword,
    transcriptText: transcriptText.slice(0, 18000),
    bodyText: bodyText.slice(0, 18000),
    downloadHref: downloadHref
  });
})()`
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

function selectCueMatchingLinks(
  links: PortalScoutLink[],
  cues: string[],
  assignmentTitle: string,
  pageUrl: string,
  courseName: string,
  store: CourseContextStore
): Array<{ link: PortalScoutLink; score: number; kind: CourseContextSourceKind }> {
  const normalizedCues = cues.map((c) => c.toLowerCase().trim()).filter((c) => c.length >= 3)
  const titleTokens = assignmentTitle
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !CUE_STOPWORDS.has(w))

  const pageClean = pageUrl.split('#')[0].replace(/\/+$/, '')
  const seen = new Set<string>()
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
    .slice(0, MAX_TIER2_TARGETS)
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
    onLog
  } = params

  const queryText = `${assignmentTitle} ${pageText.slice(0, 2000)}`.trim()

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

  // Dormant fast-path: check ONLY local cache for exact high-overlap hits (0 browser hops)
  if (!need.needed) {
    const cached = store.retrieveRelevantContext(courseName, queryText, 6000, {
      minScore: 4.5,
      requireLexicalMatch: true
    })
    return { ...cached, fetchedCount: 0 }
  }

  onLog?.('info', `[Grounding] ${need.reason} (cues: ${need.cues.slice(0, 4).join(', ') || 'none'})`)
  let fetchedCount = 0
  let tabReloaded = false

  // Tier 1 (0 navigation hops): fetch up to 2 direct same-origin attachments from the current tab
  const tier1Targets = need.directAttachments.slice(0, MAX_TIER1_ATTACHMENTS)
  for (const att of tier1Targets) {
    if (signal.aborted) break
    if (store.findBySourceUrl(courseName, att.url)) {
      continue
    }
    const fetched = await fetchAttachmentInTab(tabTarget, att.url)
    if (fetched && fetched.text.length >= 60) {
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

  const needsTier2 =
    !signal.aborted &&
    Boolean(courseUrl && /^https?:\/\//i.test(courseUrl)) &&
    (need.cues.length > 0 || Boolean(isDeliverable)) &&
    (afterTier1.block.length < 900 || (fetchedCount === 0 && afterTier1.sources.length === 0))

  // Tier 2 (targeted 1-2 hop lookup in a temporary tab; assignment tab stays untouched)
  if (needsTier2 && courseUrl) {
    let tempTab: BrowserTabTarget | null = null
    try {
      onLog?.(
        'info',
        `[Grounding] Tier 2 targeted lookup on ${redactUrlForTrace(courseUrl)} (max ${MAX_TIER2_TARGETS} items)`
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
          let chosen = selectCueMatchingLinks(
            scout.links,
            need.cues,
            assignmentTitle,
            pageUrl,
            courseName,
            store
          )

          // If course home didn't list cue-matching materials directly, follow at most 1 index tab (Modules/Content/Syllabus)
          if (chosen.length === 0 && !signal.aborted) {
            const indexLink = findCourseIndexLink(scout.links, scout.url || courseUrl)
            if (indexLink) {
              onLog?.(
                'info',
                `[Grounding] Tier 2 opening index "${indexLink.text}" (${redactUrlForTrace(indexLink.href)})`
              )
              const navTab = await navigateBrowserTabAndWait(tempTab, indexLink.href, signal, 10_000)
              if (navTab && !signal.aborted) {
                tempTab = navTab
                try {
                  const rawIndexScout = await executeInLockedTab(tempTab, buildPortalScoutScript())
                  if (rawIndexScout) {
                    const indexScout = JSON.parse(rawIndexScout) as PortalScoutSnapshot
                    if (!indexScout.hasPasswordInput) {
                      chosen = selectCueMatchingLinks(
                        indexScout.links,
                        need.cues,
                        assignmentTitle,
                        pageUrl,
                        courseName,
                        store
                      )
                    }
                  }
                } catch {
                  // Ignore scout parse errors on index page
                }
              }
            }
          }

          // Extract at most 2 cue-matching targets (never bulk-crawl)
          for (const target of chosen.slice(0, MAX_TIER2_TARGETS)) {
            if (signal.aborted || !tempTab) break

            // Try direct sync XHR first if it looks like a downloadable file on the same origin
            if (ATTACHMENT_EXT_REGEX.test(target.link.href) || ATTACHMENT_URL_HINT_REGEX.test(target.link.href)) {
              const directFile = await fetchAttachmentInTab(tempTab, target.link.href)
              if (directFile && directFile.text.length >= 80) {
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
                continue
              }
            }

            // Otherwise navigate temporary tab to the target page and extract readable content or transcript
            const visited = await navigateBrowserTabAndWait(tempTab, target.link.href, signal, 10_000)
            if (!visited || signal.aborted) continue
            tempTab = visited

            try {
              const rawPage = await executeInLockedTab(tempTab, buildMaterialPageExtractorScript())
              if (!rawPage) continue
              const pageData = JSON.parse(rawPage) as {
                url?: string
                title?: string
                hasPassword?: boolean
                transcriptText?: string
                bodyText?: string
                downloadHref?: string
              }
              if (pageData.hasPassword) continue

              let finalKind: CourseContextSourceKind = target.kind
              let extractedText = ''

              if (pageData.transcriptText && pageData.transcriptText.length >= 120) {
                finalKind = 'transcript'
                extractedText = pageData.transcriptText
              } else if (
                pageData.downloadHref &&
                (!pageData.bodyText || pageData.bodyText.length < 300)
              ) {
                const embeddedFile = await fetchAttachmentInTab(tempTab, pageData.downloadHref)
                if (embeddedFile && embeddedFile.text.length >= 80) {
                  extractedText = embeddedFile.text
                }
              }

              if (!extractedText && pageData.bodyText && pageData.bodyText.length >= 80) {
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
                  `[Grounding] Tier 2 cached ${finalKind} "${snippetTitle}" (${extractedText.length} chars) from ${redactUrlForTrace(target.link.href)}`
                )
              }
            } catch {
              // Skip unreadable page without failing the pipeline
            }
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

  const finalContext = store.retrieveRelevantContext(courseName, queryText, 8500)
  return {
    ...finalContext,
    fetchedCount,
    tabReloaded
  }
}
