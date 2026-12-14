import { PORTAL_UNCHECKED_ITEM_TYPE, type PortalItemImportance, type PortalMissionItem, type PortalMissionPlan } from '@copilot/shared'
import type { DomPageSnapshot } from '../../browser/types'
import type { PortalScoutSnapshot } from '../types'
import { isSameItemAddress } from '../course/course-select'
import { bucketByDueDate } from './upcoming'

/** `itemType` of the checklist alert for a class that could not be checked (portal/mission/course-due.ts). */
export const UNCHECKED_ITEM_TYPE = PORTAL_UNCHECKED_ITEM_TYPE

export function parsePortalDueTimestamp(
  dueAt?: string,
  dueLabel?: string,
  nowMs = Date.now()
): number {
  const tryIso = (s?: string): number | null => {
    if (!s) return null
    const clean = s.trim()
    if (!clean) return null
    const m = clean.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?/)
    if (!m) return null
    const y = Number(m[1])
    const mo = Number(m[2]) - 1
    const d = Number(m[3])
    const hr = m[4] !== undefined ? Number(m[4]) : 23
    const min = m[5] !== undefined ? Number(m[5]) : 59
    const dt = new Date(y, mo, d, hr, min, 0)
    return Number.isNaN(dt.getTime()) ? null : dt.getTime()
  }

  const isoTs = tryIso(dueAt)
  if (isoTs !== null) return isoTs

  const raw = (dueLabel || '').trim()
  if (!raw) return Number.POSITIVE_INFINITY
  const lower = raw.toLowerCase()
  const now = new Date(nowMs)

  if (/\b(overdue|past due|missing)\b/.test(lower)) {
    return nowMs - 60_000
  }

  const extractTime = (txt: string): [number, number] => {
    const tm = txt.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i)
    if (!tm) return [23, 59]
    let h = Number(tm[1])
    const mi = tm[2] ? Number(tm[2]) : 0
    const mer = tm[3].toLowerCase()
    if (mer === 'pm' && h < 12) h += 12
    if (mer === 'am' && h === 12) h = 0
    return [h, mi]
  }

  if (/\b(today|tonight)\b/.test(lower)) {
    const [h, mi] = extractTime(lower)
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, mi, 0).getTime()
  }
  if (/\btomorrow\b/.test(lower)) {
    const [h, mi] = extractTime(lower)
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, h, mi, 0).getTime()
  }
  const inDays = lower.match(/\bin\s+(\d+)\s+days?\b/)
  if (inDays) {
    const [h, mi] = extractTime(lower)
    return new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + Number(inDays[1]),
      h,
      mi,
      0
    ).getTime()
  }

  // Strip common prefixes ("Due ", "Closes ", "by ") and timezone tags ("HST", "EST", "PST")
  const stripped = raw
    .replace(/^(due|closes|deadline|by)\s*:?\s*/i, '')
    .replace(/\b(at)\b/gi, ' ')
    .replace(/\b(HST|PST|PDT|MST|MDT|CST|CDT|EST|EDT|UTC|GMT)\b/gi, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  const direct = Date.parse(stripped)
  if (!Number.isNaN(direct)) return direct

  // Handle "Dec 11 11:59 PM" without year by assuming current year
  const withYear = Date.parse(`${stripped} ${now.getFullYear()}`)
  if (!Number.isNaN(withYear)) return withYear

  return Number.POSITIVE_INFINITY
}

/** Sort items strictly top-down by soonest due date first, then importance as tie-breaker */
export function comparePortalItemsByDueDate(a: PortalMissionItem, b: PortalMissionItem): number {
  const tsA = parsePortalDueTimestamp(a.dueAt, a.dueLabel)
  const tsB = parsePortalDueTimestamp(b.dueAt, b.dueLabel)
  if (tsA !== tsB) return tsA - tsB

  const importanceRank: Record<PortalItemImportance, number> = {
    critical: 0,
    high: 1,
    standard: 2,
    fyi: 3
  }
  if (importanceRank[a.importance] !== importanceRank[b.importance]) {
    return importanceRank[a.importance] - importanceRank[b.importance]
  }
  return a.title.localeCompare(b.title)
}

const DEDUPE_STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'about',
  'your',
  'this',
  'that',
  'reminder',
  'announcement',
  'update',
  'notice',
  'alert',
  'posted',
  'new',
  'upcoming',
  'due',
  'please',
  'submit',
  'complete',
  'check',
  'open',
  'info',
  'information',
  'details',
  'regarding',
  'assignment',
  'submission',
  'dropbox',
  'task'
])

function normalizeCourseId(course: string): string {
  return course
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function coursesCouldMatch(a: string, b: string): boolean {
  const na = normalizeCourseId(a)
  const nb = normalizeCourseId(b)
  if (!na || !nb || na === 'general' || nb === 'general') return true
  if (na === nb) return true
  if (na.length >= 4 && (nb.includes(na) || na.includes(nb))) return true
  // Compare numeric course numbers if present (e.g. "econ 321" vs "econ 321 351")
  const numA = na.match(/\b\d{3}\b/)?.[0]
  const numB = nb.match(/\b\d{3}\b/)?.[0]
  if (numA && numB && numA === numB) return true
  return false
}

function extractSemanticTokens(title: string, course: string): string[] {
  const expanded = title
    .toLowerCase()
    .replace(/\bh\.?\s*w\.?\b/g, 'homework')
    .replace(/\bch\.?\s*(\d+)\b/g, 'chapter $1')
    .replace(/\bchap\.?\s*(\d+)\b/g, 'chapter $1')
    .replace(/\bpt\.?\s*(\d+)\b/g, 'part $1')
    .replace(/[^a-z0-9\s]+/g, ' ')
  const courseWords = new Set(normalizeCourseId(course).split(/\s+/).filter(Boolean))
  return Array.from(
    new Set(
      expanded
        .split(/\s+/)
        .filter((w) => w.length >= 2 && !DEDUPE_STOP_WORDS.has(w) && !courseWords.has(w))
    )
  )
}

/**
 * The whole numbers a title carries, each once and without leading zeros ("Week 1", "Quiz 04",
 * "Chapter 10" → 1, 4, 10); the class's own number is not one of them. They only ever keep two
 * items apart: a number is what tells the entries of a series from each other, whatever its length.
 */
function numbersInTitle(title: string, course: string): string[] {
  const courseWords = new Set(normalizeCourseId(course).split(/\s+/).filter(Boolean))
  const found = title.toLowerCase().match(/[a-z0-9]+/g) ?? []
  return Array.from(new Set(found.filter((w) => /^\d+$/.test(w) && !courseWords.has(w)).map((w) => String(Number(w)))))
}

/** Whether a scouted item's address opens the course-data item (the contract's "same item" rule). */
function courseItemHasAddress(cd: PortalMissionItem, url: string | undefined): boolean {
  if (!url) return false
  return [cd.url, ...(cd.altUrls ?? [])].some((addr) => isSameItemAddress(addr, url))
}

export function itemsReferToSameWork(a: PortalMissionItem, b: PortalMissionItem): boolean {
  // A "could not be checked" alert is one per class: it merges only with the same alert.
  const alertA = a.itemType === UNCHECKED_ITEM_TYPE
  const alertB = b.itemType === UNCHECKED_ITEM_TYPE
  if (alertA || alertB) return alertA && alertB && normalizeCourseId(a.course) === normalizeCourseId(b.course)
  // Two items from course data are the same only when they are the same activity of the same class.
  if (a.courseDataId && b.courseDataId) {
    return a.courseDataId === b.courseDataId && normalizeCourseId(a.course) === normalizeCourseId(b.course)
  }
  // A scouted item and a course-data item: the address first, then the title logic below.
  const cd = a.courseDataId ? a : b.courseDataId ? b : null
  if (cd && courseItemHasAddress(cd, (cd === a ? b : a).url)) return true

  // Same exact non-generic direct assignment URL ALWAYS refers to the same work item
  // (prevents duplicate tasks when a course page and home feed/to-do widget share the same link
  // under slightly different course labels).
  const urlA = a.url ? a.url.split('#')[0].replace(/\/+$/, '') : ''
  const urlB = b.url ? b.url.split('#')[0].replace(/\/+$/, '') : ''
  if (
    urlA &&
    urlB &&
    urlA === urlB &&
    !/\/(home|dashboard|index|dropbox\.d2l|worktodo)(\?|$)/i.test(urlA)
  ) {
    return true
  }

  if (!coursesCouldMatch(a.course, b.course)) return false

  const normA = a.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const normB = b.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  if (normA === normB) return true

  const tokA = extractSemanticTokens(a.title, a.course)
  const tokB = extractSemanticTokens(b.title, b.course)
  if (tokA.length === 0 || tokB.length === 0) return false

  // Two entries of a series are two pieces of work: when both titles carry numbers and share
  // none ("Week 1 Response" / "Week 4 Response", "Chapter 10" / "Chapter 11"), never merge.
  // One digit counts like any other (local Canvas 2026-12-13: two responses listed as one).
  const numsA = numbersInTitle(a.title, a.course)
  const numsB = numbersInTitle(b.title, b.course)
  if (numsA.length > 0 && numsB.length > 0 && !numsA.some((n) => numsB.includes(n))) {
    return false
  }

  const setB = new Set(tokB)
  let shared = 0
  for (const t of tokA) {
    if (setB.has(t)) shared += 1
  }
  if (shared === 0) return false

  const minLen = Math.min(tokA.length, tokB.length)
  const unionLen = tokA.length + tokB.length - shared
  const containment = shared / minLen
  const jaccard = shared / unionLen

  // e.g. "FINAL PROJECT PRESENTATION" (3 tokens) inside "Final Project Presentation Announcement" (3 shared -> 1.0)
  if (minLen >= 2 && containment >= 0.75) return true
  if (jaccard >= 0.65) return true
  return false
}

function itemRichnessScore(item: PortalMissionItem): number {
  let score = 0
  if (item.bucket === 'task') score += 50
  else if (item.bucket === 'action_needed') score += 25
  else if (item.bucket === 'upcoming') score += 15
  if (item.url) {
    score += 20
    // Prefer direct assignment/external platform URLs over portal home links
    if (!/\/d2l\/home\/|\/news\/|\/announcements/i.test(item.url)) score += 15
  }
  if (item.dueAt) score += 10
  if (item.dueLabel) score += 5
  if (item.course && item.course.toLowerCase() !== 'general') score += 8
  return score
}

function mergeTwoDuplicateItems(a: PortalMissionItem, b: PortalMissionItem): PortalMissionItem {
  const [primary, secondary] =
    itemRichnessScore(a) >= itemRichnessScore(b) ? [a, b] : [b, a]
  const importanceRank: Record<PortalItemImportance, number> = {
    critical: 0,
    high: 1,
    standard: 2,
    fyi: 3
  }
  const bestImportance =
    importanceRank[primary.importance] <= importanceRank[secondary.importance]
      ? primary.importance
      : secondary.importance

  // Fold unique announcement details into the assignment's summary without duplicating text
  let mergedSummary = primary.summary
  if (
    secondary.summary &&
    secondary.summary.length > 12 &&
    !primary.summary.toLowerCase().includes(secondary.summary.toLowerCase().slice(0, 28))
  ) {
    mergedSummary = mergedSummary
      ? `${mergedSummary} (${secondary.summary})`.slice(0, 260)
      : secondary.summary
  }

  // When merging two duplicate items (especially exact-URL merges across pages), prefer the
  // course name whose code actually appears in either title, summary, or URL!
  const textEvidence = `${primary.title} ${secondary.title} ${primary.summary} ${secondary.summary} ${primary.url} ${secondary.url}`.toLowerCase()
  const courseMentionsEvidence = (courseName: string): boolean => {
    const norm = normalizeCourseId(courseName)
    if (!norm || norm === 'general') return false
    const compact = norm.replace(/\s+/g, '')
    const dashed = norm.replace(/\s+/g, '-')
    return (
      textEvidence.includes(norm) ||
      textEvidence.includes(dashed) ||
      (compact.length >= 5 && textEvidence.includes(compact))
    )
  }
  const primaryMatchesEvidence = courseMentionsEvidence(primary.course)
  const secondaryMatchesEvidence = courseMentionsEvidence(secondary.course)
  const bestCourse =
    secondaryMatchesEvidence && !primaryMatchesEvidence
      ? secondary.course
      : primary.course && primary.course.toLowerCase() !== 'general'
        ? primary.course
        : secondary.course

  return {
    ...primary,
    id: a.id,
    course: bestCourse,
    importance: bestImportance,
    dueLabel: primary.dueLabel || secondary.dueLabel,
    dueAt: primary.dueAt || secondary.dueAt,
    url: primary.url || secondary.url,
    summary: mergedSummary,
    suggestedAction: primary.suggestedAction || secondary.suggestedAction,
    // A question the student gave for the task (portal/writing/question-ask.ts) survives a new scan
    ...(primary.studentQuestion || secondary.studentQuestion ? { studentQuestion: primary.studentQuestion || secondary.studentQuestion } : {})
  }
}

/**
 * When a course-data item and a scouted item are one activity: the course data's facts (title,
 * kind, due date, address, class, how it is handed in) win; the scout's judgement fields (importance
 * reason, bucket, lane, hints, summary, suggested action) survive — except the lane when the course
 * data's hand-in decided it. Two course-data items: the newer facts win.
 */
function mergeWithCourseData(a: PortalMissionItem, b: PortalMissionItem, merged: PortalMissionItem, nowMs: number): PortalMissionItem {
  const facts = b.courseDataId ? b : a
  const scouted = !a.courseDataId ? a : !b.courseDataId ? b : null
  const altUrls = [...new Set([...(a.altUrls ?? []), ...(b.altUrls ?? []), a.url, b.url].filter((u): u is string => Boolean(u) && u !== (facts.url || merged.url)))]
  const out: PortalMissionItem = {
    ...merged,
    title: facts.title,
    course: facts.course,
    itemType: facts.itemType,
    dueAt: facts.dueAt,
    dueLabel: facts.dueLabel,
    url: facts.url || merged.url,
    courseDataId: facts.courseDataId,
    ...(altUrls.length ? { altUrls } : {})
  }
  // How the work is handed in is a course-data fact: the facts' own, or none
  delete out.handIn
  delete out.handInFileTypes
  if (facts.handIn?.length) {
    out.handIn = [...facts.handIn]
    out.workLane = facts.workLane
    out.appPartHint = facts.appPartHint
    out.studentPartHint = facts.studentPartHint
  }
  if (facts.handInFileTypes?.length) out.handInFileTypes = [...facts.handInFileTypes]
  if (scouted) {
    if (scouted.importanceReason) out.importanceReason = scouted.importanceReason
    // An announcement about the activity does not turn the activity into a note
    // …and a reading of the page does not set aside work the course data dates within two weeks (upcoming.ts)
    if (scouted.bucket !== 'note') out.bucket = bucketByDueDate(scouted.bucket, facts.dueAt, nowMs)
    // A lane the hand-in decided (course data) is not replaced by the scout's reading of words
    if (scouted.workLane && !facts.handIn?.length) {
      out.workLane = scouted.workLane
      out.appPartHint = scouted.appPartHint
      out.studentPartHint = scouted.studentPartHint
    }
    if (scouted.suggestedAction) out.suggestedAction = scouted.suggestedAction
  }
  return out
}

/** Semantic deduplicator: merges announcement reminders + duplicate scans for the same assignment/project */
export function deduplicatePortalItems(items: PortalMissionItem[], nowMs = Date.now()): PortalMissionItem[] {
  const out: PortalMissionItem[] = []
  for (const item of items) {
    const matchIdx = out.findIndex((existing) => itemsReferToSameWork(existing, item))
    if (matchIdx === -1) {
      out.push(item)
    } else {
      const merged = mergeTwoDuplicateItems(out[matchIdx], item)
      out[matchIdx] = out[matchIdx].courseDataId || item.courseDataId ? mergeWithCourseData(out[matchIdx], item, merged, nowMs) : merged
    }
  }
  return out.sort(comparePortalItemsByDueDate)
}

/** Merge & deduplicate items from multiple scanned sources (Portal + Email + VitalSource + WebAssign) */
export function mergeMissionPlans(
  existing: PortalMissionPlan | null,
  incoming: PortalMissionPlan
): PortalMissionPlan {
  if (!existing || existing.items.length === 0) {
    return {
      ...incoming,
      items: deduplicatePortalItems(incoming.items)
    }
  }

  const mergedItems = deduplicatePortalItems([...existing.items, ...incoming.items])
  const cleanTitle =
    existing.portalTitle && !existing.portalTitle.startsWith('Unified Campus Queue')
      ? existing.portalTitle
      : incoming.portalTitle || 'School Portal'
  const taskCount = mergedItems.filter((i) => i.bucket === 'task').length
  const alertCount = mergedItems.filter((i) => i.bucket !== 'task').length

  return {
    ...incoming,
    id: existing.id,
    portalTitle: cleanTitle,
    summary: `${taskCount} assignment${taskCount === 1 ? '' : 's'} · ${alertCount} alert${
      alertCount === 1 ? '' : 's'
    }`,
    items: mergedItems
  }
}

/**
 * Decides whether the current page looks like a school/university home dashboard
 * (To-Do list, courses, announcements, links) rather than an active assignment form.
 */
export function looksLikePortalDashboard(
  snapshot: DomPageSnapshot | null,
  scout: PortalScoutSnapshot | null
): boolean {
  const fieldCount = snapshot?.fields.length ?? scout?.formControlCount ?? 0
  if (fieldCount > 3) return false
  if (!scout) return false
  if (scout.links.length < 2) return false
  if (fieldCount >= 2 && scout.links.length < 4) return false

  const hay = `${scout.title} ${scout.pageText.slice(0, 4000)}`.toLowerCase()
  const portalCues = [
    'to do',
    'to-do',
    'upcoming',
    'announcements',
    'courses',
    'assignments',
    'dashboard',
    'student portal',
    'due ',
    'canvas',
    'blackboard',
    'webassign',
    'pearson',
    'mylab',
    'brightspace',
    'syllab',
    'inbox',
    'professor'
  ]
  let score = 0
  for (const cue of portalCues) {
    if (hay.includes(cue)) score += 1
  }
  return score >= 2
}

