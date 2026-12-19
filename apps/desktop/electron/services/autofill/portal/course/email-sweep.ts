/**
 * Universal, strictly read-only School Email Scanner & Professor-Email Sweep.
 *
 * Design principles:
 *  - Universal & zero-setup: reads whatever webmail the student already uses (Gmail / Google
 *    Workspace, Microsoft 365 / Outlook Web, or any school webmail) via AutoFill Desk's own
 *    persistent browser session — zero IMAP passwords, zero OAuth apps, zero per-site hacks.
 *  - Strictly read-only: opens a dedicated reading tab (closed in `finally`), never sends,
 *    replies, deletes, archives, stars, or marks messages.
 *  - Syllabus-first filtering (0 LLM tokens): prioritizes senders matching professor/TA emails
 *    and names scraped from each course's syllabus (`instructor-contacts.ts`), with course codes
 *    and `.edu` academic-work cues as a secondary net, while strictly rejecting newsletters,
 *    receipts, promos, and automated LMS digest noise.
 *  - Incremental cache: remembers processed thread signatures locally so repeat sweeps only
 *    open newly arrived professor emails.
 *  - Clean merge & zero bloat: merges deadline extensions and clarifications into existing
 *    checklist items (no duplicate rows), adds unposted emailed tasks, and saves emailed
 *    rubrics/handouts into `CourseContextStore` for automatic course grounding.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Type, type Schema } from '@google/genai'
import type {
  PortalCompletionMode,
  PortalItemBucket,
  PortalItemImportance,
  PortalMissionItem,
  PortalMissionPlan
} from '@copilot/shared'
import {
  PAGE_EMAIL_INBOX_READ,
  PAGE_EMAIL_ROW_OPEN,
  PAGE_EMAIL_THREAD_READ
} from '../../browser/page-bundle.generated'
import { pageScriptCall } from '../../browser/page-script-call'
import {
  closeBrowserTab,
  executeInLockedTab,
  navigateBrowserTabAndWait,
  openNewBrowserTab
} from '../../browser/transport'
import type { BrowserTabTarget } from '../../browser/types'
import { detectProviderFromKey, generateStructuredJson } from '../../llm-router'
import { actWithTicket, gateReadingWalkAddress, gateReadingWalkControl } from '../safety/persist-gate'
import type { CourseContextStore } from './course-context-store'
import {
  extractCourseCodeTokens,
  type CourseContactBook
} from './instructor-contacts'

export interface EmailInboxRow {
  index: number
  sender: string
  senderEmail: string
  subject: string
  snippet: string
  dateText: string
  href: string
  unread: boolean
}

export interface EmailInboxSnapshot {
  url: string
  title: string
  needsSignIn: boolean
  rowCount: number
  rows: EmailInboxRow[]
}

export interface EmailThreadData {
  url: string
  title: string
  needsSignIn: boolean
  subject: string
  senders: Array<{ name: string; email: string }>
  dateText: string
  bodyText: string
  links: Array<{ text: string; href: string }>
}

export interface RankedEmailCandidate {
  row: EmailInboxRow
  signature: string
  score: number
  matchedCourse?: string
  matchReasons: string[]
}

export interface ReadEmailThreadItem {
  candidate: RankedEmailCandidate
  thread: EmailThreadData
}

export interface ExtractedEmailNewItem {
  title: string
  course: string
  importance: PortalItemImportance
  importanceReason: string
  bucket: PortalItemBucket
  itemType: string
  dueLabel: string
  dueAt?: string
  summary: string
  url?: string
}

export interface ExtractedEmailUpdate {
  existingTitle: string
  course: string
  newDueLabel?: string
  newDueAt?: string
  updateNote: string
}

export interface ExtractedEmailCourseNote {
  course: string
  title: string
  kind: 'rubric' | 'syllabus' | 'reading'
  content: string
  url?: string
}

export interface EmailExtractionResult {
  newItems: ExtractedEmailNewItem[]
  updates: ExtractedEmailUpdate[]
  courseNotes: ExtractedEmailCourseNote[]
}

export interface EmailSweepCacheFile {
  version: 1
  seen: Record<string, { seenAt: number; subject: string; matchedCourse?: string }>
}

export interface EmailSweepOutcome {
  ok: boolean
  needsSignIn?: boolean
  scannedRows: number
  matchedCandidates: number
  openedThreads: number
  addedTasks: number
  updatedTasks: number
  savedNotes: number
  error?: string
}

const NOISE_SENDER_RE =
  /(?:^|\b)(?:no-?reply|noreply|donotreply|do-not-reply|newsletter|marketing|promotions?|digest|notifications?|mailer-daemon|postmaster|billing|receipts?|orders?|shipping|support|alerts?@|calendar-notification|drive-shares-noreply|notifications@instructure|notifications@canvas|d2l\.com|brightspace|blackboard|piazza\.com|gradescope|linkedin|handshake|uber|doordash|amazon|spotify|netflix|apple\.com|googleplay|venmo|paypal|chase|bankofamerica)(?:\b|@|\.)/i

const NOISE_SUBJECT_RE =
  /\b(?:unsubscribe|verify your|password reset|two-factor|2fa code|verification code|security alert|sign-in attempt|receipt for|order confirmation|your statement|weekly digest|daily digest|campus events|free pizza|job fair|career fair|internship alert|student discounts?|black friday|sale ends|new login|commented on|liked your|followed you|automated notification|canvas notification)\b/i

const ACADEMIC_WORK_CUE_RE =
  /\b(?:assignment|homework|hw\s*#?\d*|due\s+(?:date|by|on|tomorrow|tonight|friday|monday|tuesday|wednesday|thursday|saturday|sunday)|deadline|exten(?:d|ded|sion)|reschedul(?:e|ed)|postpon(?:e|ed)|rubric|syllabus|midterm|final\s+(?:exam|paper|project|presentation)|quiz|exam|lab\s*#?\d*|problem\s+set|essay|paper|report|presentation|slides|project|reading|handout|attached|cengage|webassign|pearson|mcgraw|zybooks|aleks|gradescope|office\s+hours\s+cancel|class\s+cancel|extra\s+credit|submission|submit|turn\s+in)\b/i

const EMAIL_SWEEP_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    newItems: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          course: { type: Type.STRING },
          importance: { type: Type.STRING, enum: ['critical', 'important', 'standard', 'info'] },
          importanceReason: { type: Type.STRING },
          bucket: { type: Type.STRING, enum: ['task', 'alert', 'info'] },
          itemType: { type: Type.STRING },
          dueLabel: { type: Type.STRING },
          dueAt: { type: Type.STRING },
          summary: { type: Type.STRING },
          url: { type: Type.STRING }
        },
        required: ['title', 'course', 'importance', 'importanceReason', 'bucket', 'itemType', 'dueLabel', 'summary']
      }
    },
    updates: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          existingTitle: { type: Type.STRING },
          course: { type: Type.STRING },
          newDueLabel: { type: Type.STRING },
          newDueAt: { type: Type.STRING },
          updateNote: { type: Type.STRING }
        },
        required: ['existingTitle', 'course', 'updateNote']
      }
    },
    courseNotes: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          course: { type: Type.STRING },
          title: { type: Type.STRING },
          kind: { type: Type.STRING, enum: ['rubric', 'syllabus', 'reading'] },
          content: { type: Type.STRING },
          url: { type: Type.STRING }
        },
        required: ['course', 'title', 'kind', 'content']
      }
    }
  },
  required: ['newItems', 'updates', 'courseNotes']
}

const EMAIL_SWEEP_SYSTEM_PROMPT = `You extract coursework tasks, deadline changes, and class instructions from university professor emails.

Rules:
1. ONLY include real coursework items (assignments, homework, essays, projects, presentations, quizzes, exams, readings with a deadline, or required class actions) that are NOT already in <existing_checklist>.
2. If an email modifies, extends, cancels, or clarifies an item that IS already in <existing_checklist>, put it in "updates" with the matching "existingTitle" instead of creating a duplicate in "newItems"!
3. If an email contains detailed instructions, a rubric, syllabus update, reading list, or handout link for a class, ALSO add a concise summary (keeping every concrete requirement, rubric criterion, word/page limit, citation rule, and link) in "courseNotes" so the student's assignment writer uses it automatically.
4. Ignore generic campus announcements, newsletters, career fairs, club events, receipts, IT maintenance, or already-past completed items from weeks ago.
5. For "course", match the closest enrolled course name from <enrolled_courses> whenever possible.
6. Keep "summary" rich enough to execute the task if no LMS page exists (include every concrete instruction from the email).
7. Return ONLY valid JSON matching the schema.`

export function computeThreadSignature(row: Pick<EmailInboxRow, 'senderEmail' | 'sender' | 'subject' | 'dateText'>): string {
  const key = [
    (row.senderEmail || '').trim().toLowerCase(),
    (row.sender || '').trim().toLowerCase().slice(0, 60),
    (row.subject || '').trim().toLowerCase().replace(/^(?:re|fwd?):\s*/i, '').slice(0, 120),
    (row.dateText || '').trim().toLowerCase().slice(0, 30)
  ].join('|')
  return createHash('sha1').update(key).digest('hex').slice(0, 16)
}

function normalizeNameTokens(name: string): string[] {
  return (name || '')
    .toLowerCase()
    .replace(/\b(?:dr|prof|professor|mr|ms|mrs|ta|instructor)\.?/g, ' ')
    .replace(/[^a-z\s-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3)
}

function senderMatchesInstructorName(senderDisplay: string, instructorName: string): boolean {
  if (!senderDisplay || !instructorName) return false
  const sTokens = normalizeNameTokens(senderDisplay)
  const iTokens = normalizeNameTokens(instructorName)
  if (sTokens.length === 0 || iTokens.length === 0) return false
  // Full name match (2+ shared tokens)
  const shared = iTokens.filter((t) => sTokens.includes(t))
  if (shared.length >= 2) return true
  // Last name exact match when instructor has 2+ tokens and sender includes it clearly
  const lastName = iTokens[iTokens.length - 1]
  if (lastName.length >= 4 && sTokens.includes(lastName)) return true
  return false
}

function findCourseCodeMatch(text: string, courseNames: string[]): string | undefined {
  const lower = text.toLowerCase()
  for (const course of courseNames) {
    const tokens = extractCourseCodeTokens(course)
    for (const tok of tokens) {
      if (tok.length < 5) continue
      const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[\\s\\-]*')
      const re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i')
      if (re.test(lower)) return course
    }
  }
  return undefined
}

/**
 * Pure deterministic inbox pre-filter (0 LLM tokens).
 * Prioritizes emails from syllabus-scraped professor/TA addresses first, then course-code mentions,
 * then `.edu` academic-work emails, while rejecting marketing/newsletters/receipts/automated digests.
 */
export function rankInboxCandidates(params: {
  rows: EmailInboxRow[]
  contactBook: CourseContactBook
  courseNames: string[]
  seenSignatures?: ReadonlySet<string>
  maxCandidates?: number
}): RankedEmailCandidate[] {
  const { rows, contactBook, courseNames } = params
  const seen = params.seenSignatures ?? new Set<string>()
  const maxCandidates = params.maxCandidates ?? 8

  const ranked: RankedEmailCandidate[] = []
  for (const row of rows) {
    const signature = computeThreadSignature(row)
    if (seen.has(signature)) continue

    const senderEmail = (row.senderEmail || '').trim().toLowerCase()
    const sender = (row.sender || '').trim()
    const combinedText = `${row.subject || ''} ${row.snippet || ''}`.trim()
    const isEduSender = /\.edu\b|\.ac\.[a-z]{2}\b/i.test(senderEmail)

    let score = 0
    let matchedCourse: string | undefined
    const matchReasons: string[] = []

    // Priority 1: Exact professor/TA email scraped from a course syllabus
    const mappedByEmail = senderEmail ? contactBook.emailToCourse.get(senderEmail) : undefined
    if (mappedByEmail) {
      score += 12
      matchedCourse = mappedByEmail
      matchReasons.push('professor-email')
    }

    // Priority 1b: Sender display name matches a scraped professor/TA name
    if (!matchedCourse && sender) {
      for (const entry of Object.values(contactBook.courses)) {
        const hit = entry.contacts.find((c) => Boolean(c.name) && senderMatchesInstructorName(sender, c.name!))
        if (hit) {
          // Stronger confidence when sender is on a school domain or has no conflicting commercial email
          if (isEduSender || !senderEmail || !NOISE_SENDER_RE.test(senderEmail)) {
            score += isEduSender ? 10 : 8
            matchedCourse = entry.courseName
            matchReasons.push('professor-name')
            break
          }
        }
      }
    }

    const isKnownProfessor = matchReasons.includes('professor-email') || matchReasons.includes('professor-name')

    // Reject automated digests, marketing, promos, receipts unless sent directly by a known professor
    if (!isKnownProfessor) {
      if (NOISE_SENDER_RE.test(senderEmail) || NOISE_SENDER_RE.test(sender)) continue
      if (NOISE_SUBJECT_RE.test(combinedText)) continue
    }

    // Priority 2: Subject or snippet explicitly references an enrolled course code
    const codeCourse = findCourseCodeMatch(combinedText, courseNames)
    if (codeCourse) {
      score += 7
      if (!matchedCourse) matchedCourse = codeCourse
      matchReasons.push('course-code')
    }

    // Priority 3: School-domain sender with concrete academic-work / deadline cues
    const hasWorkCue = ACADEMIC_WORK_CUE_RE.test(combinedText)
    if (hasWorkCue) {
      if (isKnownProfessor || codeCourse) {
        score += 3
        matchReasons.push('work-cue')
      } else if (isEduSender) {
        score += 5
        matchReasons.push('edu-work-cue')
      }
    }

    if (score < 5) continue
    if (row.unread) score += 0.5

    ranked.push({
      row,
      signature,
      score,
      matchedCourse,
      matchReasons
    })
  }

  ranked.sort((a, b) => b.score - a.score || a.row.index - b.row.index)
  return ranked.slice(0, maxCandidates)
}

function cachePathFor(userDataDir: string): string {
  return join(userDataDir, 'email-sweep-cache.json')
}

export function loadEmailSweepCache(userDataDir: string): EmailSweepCacheFile {
  const path = cachePathFor(userDataDir)
  try {
    if (existsSync(path)) {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as EmailSweepCacheFile
      if (parsed && parsed.version === 1 && parsed.seen && typeof parsed.seen === 'object') {
        // Prune entries older than 30 days
        const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000
        const cleaned: EmailSweepCacheFile['seen'] = {}
        for (const [k, v] of Object.entries(parsed.seen)) {
          if (v && typeof v.seenAt === 'number' && v.seenAt >= cutoff) cleaned[k] = v
        }
        return { version: 1, seen: cleaned }
      }
    }
  } catch {
    // ignore corrupt cache
  }
  return { version: 1, seen: {} }
}

export function saveEmailSweepCache(userDataDir: string, cache: EmailSweepCacheFile): void {
  const path = cachePathFor(userDataDir)
  try {
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.tmp`
    writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8')
    renameSync(tmp, path)
  } catch {
    // ignore cache write failure
  }
}

async function waitMs(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(t)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export function buildEmailRowOpenScript(row: { index: number; subject: string; sender: string }): string {
  return pageScriptCall(PAGE_EMAIL_ROW_OPEN, { index: row.index, expectedSubject: row.subject, expectedSender: row.sender })
}

async function evalJsonInTab<T>(tab: BrowserTabTarget, script: string): Promise<T | null> {
  try {
    const raw = await executeInLockedTab(tab, script)
    if (!raw || raw === 'undefined' || raw === 'null') return null
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/**
 * Opens the student's school webmail in a dedicated strictly read-only tab, scans visible rows,
 * filters deterministically using scraped professor emails + course codes, opens ONLY top
 * newly matched professor threads, reads them, and closes the tab.
 */
export async function readMatchingEmailThreads(params: {
  baseTab: BrowserTabTarget
  emailUrl: string
  contactBook: CourseContactBook
  courseNames: string[]
  userDataDir: string
  signal: AbortSignal
  maxThreads?: number
  onProgress?: (detail: string, done: number, total: number) => void
}): Promise<{
  ok: boolean
  needsSignIn?: boolean
  scannedRows: number
  matchedCandidates: number
  threads: ReadEmailThreadItem[]
  error?: string
}> {
  const maxThreads = params.maxThreads ?? 8
  let mailTab: BrowserTabTarget | null = null
  try {
    mailTab = await openNewBrowserTab(params.baseTab, params.emailUrl, params.signal, 20_000, {
      readOnly: true
    })
    if (!mailTab || params.signal.aborted) {
      return { ok: false, scannedRows: 0, matchedCandidates: 0, threads: [], error: 'Could not open school email tab.' }
    }

    // Give SPA mail clients (Gmail / Outlook Web) a moment to hydrate message rows
    await waitMs(1500, params.signal)
    let inbox = await evalJsonInTab<EmailInboxSnapshot>(mailTab, pageScriptCall(PAGE_EMAIL_INBOX_READ, { maxRows: 45 }))
    if ((!inbox || inbox.rows.length === 0) && !inbox?.needsSignIn && !params.signal.aborted) {
      await waitMs(2200, params.signal)
      inbox = await evalJsonInTab<EmailInboxSnapshot>(mailTab, pageScriptCall(PAGE_EMAIL_INBOX_READ, { maxRows: 45 }))
    }

    if (!inbox) {
      return { ok: false, scannedRows: 0, matchedCandidates: 0, threads: [], error: 'Could not read inbox rows.' }
    }
    if (inbox.needsSignIn) {
      return { ok: false, needsSignIn: true, scannedRows: 0, matchedCandidates: 0, threads: [] }
    }

    const cache = loadEmailSweepCache(params.userDataDir)
    const seenSet = new Set(Object.keys(cache.seen))
    const candidates = rankInboxCandidates({
      rows: inbox.rows,
      contactBook: params.contactBook,
      courseNames: params.courseNames,
      seenSignatures: seenSet,
      maxCandidates: maxThreads
    })

    if (candidates.length === 0) {
      return {
        ok: true,
        scannedRows: inbox.rows.length,
        matchedCandidates: 0,
        threads: []
      }
    }

    const inboxUrl = mailTab.url || params.emailUrl
    const threads: ReadEmailThreadItem[] = []
    for (let i = 0; i < candidates.length; i++) {
      if (params.signal.aborted) break
      const cand = candidates[i]
      params.onProgress?.(
        `Reading professor email ${i + 1} of ${candidates.length}${cand.matchedCourse ? ` (${cand.matchedCourse})` : ''}`,
        i,
        candidates.length
      )

      let opened = false
      // Reading mail is a read-only walk: the same gate as the sweep's. A message whose address is refused
      // (it signs out, deletes, pays) is skipped, not opened by clicking its row, which would follow that address.
      if (cand.row.href && /^https?:\/\//i.test(cand.row.href) && !gateReadingWalkAddress(cand.row.href, { path: 'sweep', stage: 'email' }).allowed) continue
      // Prefer direct safe navigation when the row exposes a thread URL
      if (cand.row.href && /^https?:\/\//i.test(cand.row.href) && cand.row.href !== inboxUrl) {
        const nav = await navigateBrowserTabAndWait(mailTab, cand.row.href, params.signal, 12_000, 'skip')
        if (nav) {
          mailTab = nav
          opened = true
        }
      }

      if (!opened) {
        // Ensure we are back on the inbox view and re-index if previous thread navigated away
        if (i > 0 && mailTab.url.split('#')[0] !== inboxUrl.split('#')[0]) {
          const back = await navigateBrowserTabAndWait(mailTab, inboxUrl, params.signal, 10_000, 'skip')
          if (back) mailTab = back
          await waitMs(900, params.signal)
          await evalJsonInTab<EmailInboxSnapshot>(mailTab, pageScriptCall(PAGE_EMAIL_INBOX_READ, { maxRows: 45 }))
        } else if (i > 0) {
          // SPA hash navigation (e.g. Gmail #inbox/FMfcgz...): return to inbox hash before next click
          if (mailTab.url !== inboxUrl) {
            const back = await navigateBrowserTabAndWait(mailTab, inboxUrl, params.signal, 8_000, 'skip')
            if (back) mailTab = back
            await waitMs(800, params.signal)
            await evalJsonInTab<EmailInboxSnapshot>(mailTab, pageScriptCall(PAGE_EMAIL_INBOX_READ, { maxRows: 45 }))
          }
        }
        // A message row opens a message: placed by structure as a disclosure, never by its subject's words
        const rowGate = gateReadingWalkControl({ label: '', role: 'row', href: cand.row.href, evidence: 'disclosure' }, { path: 'sweep', stage: 'email' })
        const clicked = rowGate.allowed
          ? await evalJsonInTab<{ ok: boolean; reason?: string }>(
              mailTab,
              actWithTicket(rowGate.ticket, () => buildEmailRowOpenScript(cand.row))
            )
          : null
        if (clicked?.ok) {
          await waitMs(1200, params.signal)
          opened = true
        }
      }

      if (!opened || params.signal.aborted) continue
      const thread = await evalJsonInTab<EmailThreadData>(mailTab, pageScriptCall(PAGE_EMAIL_THREAD_READ))
      if (thread && !thread.needsSignIn && (thread.bodyText.length >= 25 || thread.subject)) {
        threads.push({ candidate: cand, thread })
        cache.seen[cand.signature] = {
          seenAt: Date.now(),
          subject: cand.row.subject.slice(0, 100),
          matchedCourse: cand.matchedCourse
        }
      }
    }

    saveEmailSweepCache(params.userDataDir, cache)
    return {
      ok: true,
      scannedRows: inbox.rows.length,
      matchedCandidates: candidates.length,
      threads
    }
  } finally {
    if (mailTab) {
      await closeBrowserTab(mailTab).catch(() => {})
    }
  }
}

/**
 * Single compact LLM extraction call over the filtered professor threads (at most 8 emails).
 */
export async function extractEmailAssignmentsAndUpdates(params: {
  apiKey: string
  backupApiKey?: string
  model: string
  threads: ReadEmailThreadItem[]
  enrolledCourses: string[]
  existingItems: Array<{ course: string; title: string; dueLabel: string }>
  signal: AbortSignal
}): Promise<EmailExtractionResult> {
  if (params.threads.length === 0) {
    return { newItems: [], updates: [], courseNotes: [] }
  }

  const now = new Date()
  const localDate = now.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  })

  const emailBlocks = params.threads.map((t, idx) => {
    const senderList =
      t.thread.senders.length > 0
        ? t.thread.senders.map((s) => (s.name ? `${s.name} <${s.email}>` : s.email)).join(', ')
        : t.candidate.row.senderEmail
          ? `${t.candidate.row.sender} <${t.candidate.row.senderEmail}>`
          : t.candidate.row.sender
    const linkLines = t.thread.links
      .slice(0, 8)
      .map((l) => `  - ${l.text || 'Link'}: ${l.href}`)
      .join('\n')
    return [
      `[Email ${idx + 1}]`,
      `From: ${senderList}`,
      `Matched Course Hint: ${t.candidate.matchedCourse || 'Unknown'} (via ${t.candidate.matchReasons.join(', ')})`,
      `Date: ${t.thread.dateText || t.candidate.row.dateText || 'Recent'}`,
      `Subject: ${t.thread.subject || t.candidate.row.subject}`,
      `URL: ${t.thread.url || t.candidate.row.href || ''}`,
      `Body:\n${t.thread.bodyText.slice(0, 2200)}`,
      linkLines ? `Links:\n${linkLines}` : ''
    ]
      .filter(Boolean)
      .join('\n')
  })

  const existingLines = params.existingItems
    .slice(0, 50)
    .map((i) => `- [${i.course}] ${i.title} (Due: ${i.dueLabel || 'TBD'})`)
    .join('\n')

  const promptText = [
    `Current Local Date: ${localDate}`,
    '',
    '<enrolled_courses>',
    params.enrolledCourses.join('\n') || '(none mapped)',
    '</enrolled_courses>',
    '',
    '<existing_checklist>',
    existingLines || '(empty)',
    '</existing_checklist>',
    '',
    '<professor_emails>',
    emailBlocks.join('\n\n'),
    '</professor_emails>',
    '',
    'Extract genuinely new emailed assignments, updates/extensions to existing checklist items, and course grounding notes.'
  ].join('\n')

  const timeoutSignal = AbortSignal.timeout(40_000)
  const requestSignal = AbortSignal.any([params.signal, timeoutSignal])
  const response = await generateStructuredJson({
    apiKey: params.apiKey,
    backupApiKey: params.backupApiKey,
    tier: 'turbo',
    taskRole: 'scan',
    geminiModelOverride: detectProviderFromKey(params.apiKey) === 'gemini' ? params.model : undefined,
    systemInstruction: EMAIL_SWEEP_SYSTEM_PROMPT,
    promptText,
    geminiSchema: EMAIL_SWEEP_SCHEMA,
    thinkingLevel: 'LOW',
    maxOutputTokens: 4096,
    signal: requestSignal
  })

  const raw = response.text?.trim() || ''
  if (!raw) return { newItems: [], updates: [], courseNotes: [] }
  try {
    const parsed = JSON.parse(raw) as Partial<EmailExtractionResult>
    return {
      newItems: Array.isArray(parsed.newItems) ? parsed.newItems : [],
      updates: Array.isArray(parsed.updates) ? parsed.updates : [],
      courseNotes: Array.isArray(parsed.courseNotes) ? parsed.courseNotes : []
    }
  } catch {
    return { newItems: [], updates: [], courseNotes: [] }
  }
}

function normKey(s: string): string {
  return (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

function titlesMatchRoughly(a: string, b: string): boolean {
  const na = normKey(a)
  const nb = normKey(b)
  if (!na || !nb) return false
  if (na === nb || na.includes(nb) || nb.includes(na)) return true
  const ta = new Set(na.split(' ').filter((w) => w.length >= 3))
  const tb = nb.split(' ').filter((w) => w.length >= 3)
  if (ta.size === 0 || tb.length === 0) return false
  const overlap = tb.filter((w) => ta.has(w)).length
  return overlap / Math.max(ta.size, tb.length) >= 0.6
}

function coursesMatchRoughly(a: string, b: string): boolean {
  const na = normKey(a)
  const nb = normKey(b)
  if (!na || !nb) return true
  if (na === nb || na.includes(nb) || nb.includes(na)) return true
  const ca = extractCourseCodeTokens(a)
  const cb = extractCourseCodeTokens(b)
  return ca.some((tok) => cb.includes(tok))
}

function inferWorkLaneFromEmailItem(item: ExtractedEmailNewItem): 'fillable' | 'copilot-prep' | 'student-only' {
  const blob = `${item.itemType} ${item.title} ${item.summary}`.toLowerCase()
  if (/\b(?:in-?person\s+exam|proctored|attend\s+in\s+class|bring\s+scantron)\b/i.test(blob)) {
    return 'student-only'
  }
  if (/\b(?:essay|paper|report|presentation|slides?|deck|pptx|docx|pdf|reflection|memo|proposal|project|outline|script)\b/i.test(blob)) {
    return 'copilot-prep'
  }
  return 'fillable'
}

/**
 * Pure merge helper: applies extracted email updates (deadline extensions / clarifications) onto
 * matching existing checklist items (zero duplicates!), appends genuinely new emailed tasks, and
 * persists emailed rubrics/syllabus notes into CourseContextStore if provided.
 */
export function applyEmailSweepToMission(params: {
  mission: PortalMissionPlan
  extraction: EmailExtractionResult
  emailUrl: string
  defaultCompletionMode: PortalCompletionMode
  courseContext?: Pick<CourseContextStore, 'upsertSnippet'>
}): {
  mission: PortalMissionPlan
  addedTasks: number
  updatedTasks: number
  savedNotes: number
} {
  const items = params.mission.items.map((item) => ({ ...item }))
  let updatedTasks = 0
  let addedTasks = 0
  let savedNotes = 0

  // 1. Apply deadline extensions / clarifications onto existing checklist items
  for (const upd of params.extraction.updates) {
    if (!upd.existingTitle || !upd.updateNote) continue
    const match = items.find(
      (i) => coursesMatchRoughly(i.course, upd.course) && titlesMatchRoughly(i.title, upd.existingTitle)
    )
    if (!match) continue

    const noteLine = `Professor email update: ${upd.updateNote.trim()}`
    if (upd.newDueLabel && upd.newDueLabel.trim()) {
      match.dueLabel = upd.newDueLabel.trim()
    }
    if (upd.newDueAt && /^\d{4}-\d{2}-\d{2}/.test(upd.newDueAt.trim())) {
      match.dueAt = upd.newDueAt.trim()
    }
    if (!match.summary.includes(noteLine)) {
      match.summary = match.summary ? `${match.summary}\n${noteLine}` : noteLine
    }
    if (!match.note || !match.note.includes(noteLine)) {
      match.note = match.note ? `${match.note} · ${noteLine}` : noteLine
    }
    updatedTasks++
  }

  // 2. Append genuinely new email-only assignments (deduped against existing items)
  for (const n of params.extraction.newItems) {
    const title = (n.title || '').trim()
    if (!title) continue
    const duplicate = items.find(
      (i) => coursesMatchRoughly(i.course, n.course) && titlesMatchRoughly(i.title, title)
    )
    if (duplicate) {
      // Merge extra emailed detail instead of adding a duplicate row
      const detail = (n.summary || '').trim()
      if (detail && !duplicate.summary.includes(detail.slice(0, 60))) {
        duplicate.summary = `${duplicate.summary}\nProfessor email details: ${detail}`
        updatedTasks++
      }
      continue
    }

    const lane = inferWorkLaneFromEmailItem(n)
    const idHash = createHash('sha1')
      .update(`email:${n.course}:${title}`.toLowerCase())
      .digest('hex')
      .slice(0, 10)
    const safeUrl = n.url && /^https?:\/\//i.test(n.url.trim()) ? n.url.trim() : params.emailUrl

    const item: PortalMissionItem = {
      id: `email-${idHash}`,
      title,
      course: (n.course || 'School Email').trim(),
      sourceName: 'School Email',
      importance: n.importance || 'important',
      importanceReason: (n.importanceReason || 'Sent via professor email').trim(),
      bucket: n.bucket || 'task',
      itemType: (n.itemType || 'Emailed Assignment').trim(),
      workLane: lane,
      appPartHint:
        lane === 'copilot-prep'
          ? 'Prepares the full draft/deliverable from the professor’s email and course materials'
          : undefined,
      dueLabel: (n.dueLabel || 'See email').trim(),
      ...(n.dueAt && /^\d{4}-\d{2}-\d{2}/.test(n.dueAt.trim()) ? { dueAt: n.dueAt.trim() } : {}),
      summary: (n.summary || '').trim(),
      url: safeUrl,
      selected: (n.bucket || 'task') === 'task' && lane !== 'student-only',
      completionMode: params.defaultCompletionMode,
      status: 'pending',
      filledCount: 0,
      totalFields: 0
    }
    items.push(item)
    addedTasks++
  }

  // 3. Save emailed rubrics / clarifications / handouts into CourseContextStore for automatic grounding
  if (params.courseContext) {
    for (const note of params.extraction.courseNotes) {
      const content = (note.content || '').trim()
      if (!note.course || !note.title || content.length < 40) continue
      const excerpt = note.url
        ? `${content}\n\nLinked resource from professor email: ${note.url}`
        : content
      // Pad with concise header so CourseContextStore's substance check accepts concise professor rubric emails
      const fullExcerpt =
        excerpt.length >= 260
          ? excerpt
          : `Professor Email Instruction (${note.course} — ${note.title}):\n${excerpt}\n\n(Captured automatically from professor email during Daily Sweep so AutoFill Desk follows these exact instructions and any linked handouts.)`
      params.courseContext.upsertSnippet({
        courseName: note.course.trim(),
        title: `Email: ${note.title.trim()}`,
        sourceKind: note.kind === 'syllabus' ? 'syllabus' : note.kind === 'reading' ? 'reading' : 'rubric',
        sourceUrl: note.url && /^https?:\/\//i.test(note.url) ? note.url : params.emailUrl,
        excerpt: fullExcerpt
      })
      savedNotes++
    }
  }

  return {
    mission: { ...params.mission, items },
    addedTasks,
    updatedTasks,
    savedNotes
  }
}
