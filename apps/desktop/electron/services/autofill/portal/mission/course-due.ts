/**
 * The checklist from course data (Daily Sweep and class mapping).
 *
 * For a class whose address a connector serves, what is due is read from the course's own data
 * (portal/course/course-due-list.ts), not from a model reading its pages. Facts (title, course,
 * kind, due date, address) are set here deterministically; judgement fields (importance and its
 * reason, bucket, summary) come from ONE model call per sweep that annotates the listed items by id
 * — it cannot add, drop, rename or re-date an item, and every item appears with safe defaults when
 * the call fails or skips it. The model scout of pages stays for the portal dashboard, classes with
 * no connector, classes whose data lists no activities, and outside tools.
 *
 * Also here: a class stop that ended on a failed load is retried once and then reported as "could
 * not be checked" (an alert on the checklist), never as "nothing due".
 *
 * Universal: no site is named here. Read-only: the course data is read through `PortalFetch` (GET
 * only); nothing here opens a quiz, starts an attempt or clicks anything.
 */
import { Type, type Schema } from '@google/genai'
import type { PortalItemBucket, PortalItemImportance, PortalMissionItem, PortalMissionPlan } from '@copilot/shared'
import type { CourseDueItem, CourseNodeKind, CourseSource, CourseSourceContext, CourseTree } from '../course/course-source'
import { isSameItemAddress } from '../course/course-select'
import { courseDueState, listCourseDue, type CourseDueRead } from '../course/course-due-list'
import { classifyWorkLaneFromMetadata } from '../deliver/deliverable-engine'
import { DEFAULT_COMPLETION_MODE } from '../../policy/execution-policy'
import { detectProviderFromKey, generateStructuredJson, type LlmJsonRequest, type LlmJsonResponse } from '../../llm-router'
import { isMockSolverEnabled } from '../../mock-solver'
import {
  computeRateLimitWaitMs,
  isRateLimitError,
  isTransientOverload,
  MAX_RATE_LIMIT_WAITS,
  MAX_TRANSIENT_RETRIES,
  transientRetryDelayMs,
  waitWithCountdown
} from '../../rate-limit'
import type { PortalScoutSnapshot } from '../types'
import { UNCHECKED_ITEM_TYPE } from './mission-dedup'
import { bucketByDueDate, parseLocalDueAt, UPCOMING_AFTER_MS } from './upcoming'

export { UPCOMING_AFTER_MS }

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The window: which course-data items the checklist lists
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Overdue work is listed for at most this long after its due date, and only while the portal says
 * the student has not done it and still takes it. Two weeks covers the late windows instructors
 * usually leave; anything older is not today's work.
 */
export const OVERDUE_GRACE_DAYS = 14
export const OVERDUE_GRACE_MS = OVERDUE_GRACE_DAYS * 24 * 60 * 60 * 1000

/** Default importance by time left (same thresholds the page scout enforces on its items). */
export const DUE_CRITICAL_WITHIN_HOURS = 24
export const DUE_HIGH_WITHIN_HOURS = 72

/**
 * Whether the checklist lists this course-data item: not hidden, not done, not exempt, dated; due
 * from now onward, or overdue by at most `OVERDUE_GRACE_DAYS` when the portal says it can still be
 * handed in (a per-student state is needed for that: with no state, an overdue item is not listed —
 * most of them were handed in on time).
 */
export function isListedOnChecklist(item: CourseDueItem, nowMs = Date.now()): boolean {
  if (item.hidden || item.done || item.exempt) return false
  const due = item.dueAt ? Date.parse(item.dueAt) : NaN
  if (!Number.isFinite(due)) return false
  if (due >= nowMs) return true
  return due >= nowMs - OVERDUE_GRACE_MS && item.canSubmit === true && courseDueState(item) === 'open'
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Course-data item → checklist item (facts only)
// ─────────────────────────────────────────────────────────────────────────────────────────────

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** The checklist's due-date format: local `YYYY-MM-DDTHH:mm` (what `parsePortalDueTimestamp` reads). */
export function localDueAt(iso: string | undefined): string | undefined {
  if (!iso) return undefined
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return undefined
  const d = new Date(t)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** A human due label, e.g. "Due Mon, Dec 15, 11:59 PM", or "Overdue · was due Mon, Dec 1, 11:59 PM". */
export function dueLabelFor(iso: string | undefined, nowMs = Date.now()): string {
  if (!iso) return ''
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const when = new Date(t).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  return t < nowMs ? `Overdue · was due ${when}` : `Due ${when}`
}

/** The time-left reason used when no judgement is available ("Due in 2 days"). */
function timeLeftReason(iso: string | undefined, nowMs: number): string {
  const t = iso ? Date.parse(iso) : NaN
  if (!Number.isFinite(t)) return ''
  const hours = (t - nowMs) / 3_600_000
  if (hours < 0) return 'Overdue — the portal still takes it'
  if (hours <= DUE_CRITICAL_WITHIN_HOURS) return 'Due within 24 hours'
  const days = Math.round(hours / 24)
  return `Due in ${days} day${days === 1 ? '' : 's'}`
}

/** Importance forced by time left (never lowered by a judgement). `dueMs` NaN: no date. */
function timeImportance(dueMs: number, nowMs: number, given: PortalItemImportance): PortalItemImportance {
  const t = dueMs
  if (!Number.isFinite(t)) return given
  const hours = (t - nowMs) / 3_600_000
  if (hours <= DUE_CRITICAL_WITHIN_HOURS) return 'critical'
  if (hours <= DUE_HIGH_WITHIN_HOURS && given !== 'critical') return 'high'
  return given
}

const KIND_ITEM_TYPE: Partial<Record<CourseNodeKind, string>> = {
  assignment: 'Assignment',
  discussion: 'Discussion Post',
  quiz: 'Quiz',
  tool: 'Outside Tool'
}

export function itemTypeForKind(kind: CourseNodeKind): string {
  return KIND_ITEM_TYPE[kind] ?? 'Assignment'
}

/** The lane and the selection the page scout gives its items, from the same deterministic rule. */
function withLane(item: PortalMissionItem): PortalMissionItem {
  const lane =
    item.bucket !== 'note'
      ? classifyWorkLaneFromMetadata({
          title: item.title,
          itemType: item.itemType,
          summary: item.summary,
          importanceReason: item.importanceReason,
          handIn: item.handIn,
          handInFileTypes: item.handInFileTypes
        })
      : null
  const studentOnly = lane?.workLane === 'student-only'
  return {
    ...item,
    workLane: lane?.workLane,
    appPartHint: lane?.appPartHint,
    studentPartHint: lane?.studentPartHint,
    // Never preselect student-only work (proctored / in-person): Run Selected must not touch it
    selected: item.bucket === 'task' && Boolean(item.url) && !studentOnly,
    status: studentOnly && item.bucket === 'task' ? 'flagged' : 'pending',
    note: studentOnly ? 'Student-only (proctored / in-person) — unchecked by default, so the app leaves it alone.' : undefined
  }
}

/**
 * One checklist item from a course-data item: the facts from the data, safe defaults for every
 * judgement field (bucket `task`, importance by time left, reason = time left, empty summary).
 */
export function courseDueToMissionItem(
  item: CourseDueItem,
  opts: { courseName: string; missionId: number; index: number; nowMs?: number }
): PortalMissionItem {
  const nowMs = opts.nowMs ?? Date.now()
  const url = item.url || item.altUrls?.[0] || ''
  const base: PortalMissionItem = {
    id: `cd_${opts.missionId}_${opts.index + 1}`,
    title: item.title,
    course: opts.courseName,
    sourceName: `${opts.courseName} · Course`,
    importance: timeImportance(item.dueAt ? Date.parse(item.dueAt) : NaN, nowMs, 'standard'),
    importanceReason: timeLeftReason(item.dueAt, nowMs),
    bucket: 'task',
    itemType: itemTypeForKind(item.kind),
    dueLabel: dueLabelFor(item.dueAt, nowMs),
    dueAt: localDueAt(item.dueAt),
    summary: '',
    url,
    selected: false,
    completionMode: DEFAULT_COMPLETION_MODE,
    status: 'pending',
    filledCount: 0,
    totalFields: 0,
    courseDataId: item.id,
    // How it is handed in, as the course data states it (decides the kind of task at run time)
    ...(item.handIn?.length ? { handIn: [...item.handIn] } : {}),
    ...(item.handInFileTypes?.length ? { handInFileTypes: [...item.handInFileTypes] } : {}),
    ...(item.altUrls?.length || (item.url && url !== item.url) ? { altUrls: [item.url, ...(item.altUrls ?? [])].filter((u): u is string => Boolean(u) && u !== url) } : {})
  }
  return withLane(base)
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The annotation call (one per sweep)
// ─────────────────────────────────────────────────────────────────────────────────────────────

const VALID_IMPORTANCE = new Set<PortalItemImportance>(['critical', 'high', 'standard', 'fyi'])
/** A course-data item is always something to hand in: the judgement may file it, never as a note. */
const ANNOTATION_BUCKETS = new Set<PortalItemBucket>(['task', 'upcoming', 'action_needed'])
const SUMMARY_MAX_CHARS = 200
const REASON_MAX_CHARS = 120

const ANNOTATION_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING, description: 'The id given for the item, copied exactly' },
          importance: { type: Type.STRING, enum: ['critical', 'high', 'standard', 'fyi'] },
          importanceReason: { type: Type.STRING, description: 'Short reason, e.g. "Final project · due in 2 days"' },
          bucket: { type: Type.STRING, enum: ['task', 'upcoming', 'action_needed'] },
          summary: { type: Type.STRING, description: 'One short sentence on what the item asks of the student' }
        },
        required: ['id', 'importance', 'importanceReason', 'bucket']
      }
    }
  },
  required: ['items']
}

export const ANNOTATION_SYSTEM_INSTRUCTION = `You annotate a student's to-do list. The list comes from the course's own records and is exact: you never add, remove, rename or re-date an item. For each item, by its id, give:
- "importance": "critical" (final exams, midterms, major projects or presentations, anything due within 24 hours or overdue), "high" (due within 3 days, or a substantial graded piece), "standard" (ordinary homework, quizzes, posts due within a week), "fyi" (minor items due more than a week away).
- "importanceReason": a short reason a student understands at a glance, with the time left.
- "bucket": "task" (open work to do), "upcoming" (due more than 14 days from now), "action_needed" (something only the student can do in person or under supervision, such as a proctored exam).
- "summary": one short sentence on what the item asks of the student, from its title and kind (leave it empty rather than guess).
Return only JSON: { "items": [ { "id", "importance", "importanceReason", "bucket", "summary" } ] }.`

/** The request text: ids, courses, titles, kinds and due dates only — never page text. */
export function buildAnnotationPrompt(items: PortalMissionItem[], nowMs = Date.now()): { promptText: string; keyToId: Map<string, string> } {
  const keyToId = new Map<string, string>()
  const now = new Date(nowMs)
  const lines = items.map((it, i) => {
    const key = `D${i + 1}`
    keyToId.set(key, it.id)
    return `${key} | course: ${it.course} | title: ${it.title} | kind: ${it.itemType} | due: ${it.dueAt ?? 'none'} (${it.dueLabel || 'no date'})`
  })
  const promptText = [
    `Now: ${localDueAt(now.toISOString())} (${now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })})`,
    '',
    '<items>',
    ...lines,
    '</items>',
    '',
    'Annotate every item by its id.'
  ].join('\n')
  return { promptText, keyToId }
}

function parseJsonLoose(raw: string): unknown {
  const t = raw.trim()
  if (!t) return null
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t)
  const body = fence ? fence[1].trim() : t
  try {
    return JSON.parse(body)
  } catch {
    const a = body.indexOf('{')
    const b = body.lastIndexOf('}')
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(body.slice(a, b + 1))
      } catch {
        return null
      }
    }
    return null
  }
}

/**
 * Applies a reply to the items it annotates. Only judgement fields are read; an id the request did
 * not give, a second entry for an id, and every other field (a title, a date, a course) are ignored.
 * Items the reply skips keep their defaults. The list keeps its length and order.
 */
export function applyCourseDueAnnotations(
  items: PortalMissionItem[],
  reply: unknown,
  keyToId: Map<string, string>,
  nowMs = Date.now()
): { items: PortalMissionItem[]; annotated: number } {
  const list =
    reply && typeof reply === 'object' && Array.isArray((reply as { items?: unknown }).items) ? ((reply as { items: unknown[] }).items) : []
  const byId = new Map<string, Record<string, unknown>>()
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const key = typeof r.id === 'string' ? r.id.trim() : ''
    const id = keyToId.get(key)
    if (!id || byId.has(id)) continue
    byId.set(id, r)
  }
  let annotated = 0
  const out = items.map((it) => {
    const r = byId.get(it.id)
    if (!r) return it
    annotated++
    const importance = VALID_IMPORTANCE.has(r.importance as PortalItemImportance) ? (r.importance as PortalItemImportance) : it.importance
    const dueMs = it.dueAt ? parseLocalDueAt(it.dueAt) : NaN
    const judged = ANNOTATION_BUCKETS.has(r.bucket as PortalItemBucket) ? (r.bucket as PortalItemBucket) : it.bucket
    // "Upcoming" is a fact of the date, not a judgement: a reply cannot set aside work due sooner
    const bucket = bucketByDueDate(judged, it.dueAt, nowMs)
    const reason = typeof r.importanceReason === 'string' && r.importanceReason.trim() ? r.importanceReason.trim().slice(0, REASON_MAX_CHARS) : it.importanceReason
    const summary = typeof r.summary === 'string' ? r.summary.trim().slice(0, SUMMARY_MAX_CHARS) : it.summary
    return withLane({
      ...it,
      importance: timeImportance(dueMs, nowMs, importance),
      importanceReason: reason,
      bucket,
      summary
    })
  })
  return { items: out, annotated }
}

export interface AnnotateParams {
  apiKey: string
  backupApiKey?: string
  model: string
  signal: AbortSignal
  onRateLimitWait?: (remainingSec: number) => void
  /** Injected in tests; the app uses the router. */
  generate?: (req: LlmJsonRequest) => Promise<LlmJsonResponse>
  nowMs?: number
}

/**
 * One model call that annotates every listed course-data item (llm-router, the scout's pacing and
 * rate-limit handling: a limit pauses and resumes, it never cancels). Never throws except on abort:
 * a failed call leaves every item with its defaults.
 */
export async function annotateCourseDueItems(
  items: PortalMissionItem[],
  p: AnnotateParams
): Promise<{ items: PortalMissionItem[]; annotated: number; error?: string }> {
  if (items.length === 0) return { items, annotated: 0 }
  if (!p.generate && isMockSolverEnabled()) return { items, annotated: 0, error: 'mock solver: defaults kept' }
  const nowMs = p.nowMs ?? Date.now()
  const { promptText, keyToId } = buildAnnotationPrompt(items, nowMs)
  const generate = p.generate ?? generateStructuredJson
  const cascade = [p.model, 'gemini-3.5-flash-lite', 'gemini-3.5-flash'].filter((m, i, arr) => Boolean(m) && arr.indexOf(m) === i)
  let rateWaits = 0
  let overloads = 0
  while (true) {
    const model = cascade[Math.min(overloads, cascade.length - 1)]
    const timeout = AbortSignal.timeout(45_000)
    try {
      const res = await generate({
        apiKey: p.apiKey,
        backupApiKey: p.backupApiKey,
        tier: 'turbo',
        taskRole: 'scan',
        geminiModelOverride: detectProviderFromKey(p.apiKey) === 'gemini' ? model : undefined,
        systemInstruction: ANNOTATION_SYSTEM_INSTRUCTION,
        promptText,
        geminiSchema: ANNOTATION_SCHEMA,
        thinkingLevel: 'LOW',
        maxOutputTokens: 8192,
        signal: AbortSignal.any([p.signal, timeout])
      })
      const reply = parseJsonLoose(res.text || '')
      if (!reply) return { items, annotated: 0, error: 'reply was not JSON' }
      return applyCourseDueAnnotations(items, reply, keyToId, nowMs)
    } catch (error) {
      if (p.signal.aborted) throw error
      const timedOut = timeout.aborted
      if (!timedOut && isRateLimitError(error) && rateWaits < MAX_RATE_LIMIT_WAITS) {
        const waitMs = computeRateLimitWaitMs(error, rateWaits++)
        await waitWithCountdown(waitMs, p.signal, (sec) => p.onRateLimitWait?.(sec))
        if (p.signal.aborted) throw error
        continue
      }
      if ((timedOut || isTransientOverload(error)) && overloads < MAX_TRANSIENT_RETRIES) {
        overloads++
        await waitWithCountdown(transientRetryDelayMs(error, overloads), p.signal)
        if (p.signal.aborted) throw error
        continue
      }
      return { items, annotated: 0, error: (error instanceof Error ? error.message : String(error)).slice(0, 120) }
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Reading the classes (sweep and mapping)
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface ClassDueResult {
  name: string
  courseUrl: string
  sourceId: string
  read: CourseDueRead
  /** What the checklist lists (the window above). */
  listed: CourseDueItem[]
  /**
   * The course data answers for this class: it was read and lists activities. Its course pages are
   * then not read by the model (an outside tool still is).
   */
  served: boolean
  /** Addresses of the class's self-tracking lists (tree kind `checklist`): never offered as work. */
  checklistAddresses: string[]
  /**
   * Addresses of the class's activities the course data holds and the checklist does not list
   * (done, exempt, no longer taken, hidden): the same activity read off the portal's home page is
   * not work either.
   */
  settledAddresses: string[]
  /**
   * External homework/courseware LTI tools discovered in the course tree (`kind === 'tool'`),
   * excluding pure e-textbook/video/conferencing utilities. Daily Sweep ALWAYS checks these even
   * when the LMS's own dropbox/quiz API reports 0 due!
   */
  externalTools: Array<{ title: string; url: string }>
}

/** Pure utility/media/e-textbook LTI tools that never host graded homework assignments. */
const NON_HOMEWORK_TOOL_RE =
  /\b(?:vitalsource|redshelf|brytewave|follett|bookstore|etext|e-?textbook|textbook\s+reader|zoom|webex|microsoft\s+teams|panopto|kaltura|echo360|yuja|media\s+gallery|library\s+reserves?|course\s+reserves?|tutoring|brainfuse|smarthinking|turnitin\s+help|respondus|honorlock|proctorio|examity|lockdown\s+browser|attendance|namecoach|office\s+hours|course\s+evaluation|syllabus\s+tool)\b/i

/**
 * Extracts external homework/courseware LTI tool launch nodes (`kind === 'tool'`) from a course tree.
 * Prioritizes top-level platform hub links over individual chapter deep-links and caps at 2 per course.
 */
export function externalToolNodesOf(tree: CourseTree | null): Array<{ title: string; url: string }> {
  if (!tree) return []
  const seen = new Set<string>()
  const candidates: Array<{ title: string; url: string; priority: number }> = []
  for (const n of tree.nodes) {
    if (n.kind !== 'tool' || !n.url || !/^https?:\/\//i.test(n.url)) continue
    const cleanUrl = n.url.split('#')[0]
    if (seen.has(cleanUrl)) continue
    const title = (n.title || '').trim()
    if (NON_HOMEWORK_TOOL_RE.test(title) || NON_HOMEWORK_TOOL_RE.test(cleanUrl)) continue
    seen.add(cleanUrl)
    // Prefer top-level hub links (e.g., "Cengage", "WebAssign", "Homework") over chapter-specific links
    const looksLikeHub = !/\b(?:ch(?:apter)?\.?\s*\d+|section\s*\d+|lesson\s*\d+|hw\s*#?\d+|quiz\s*#?\d+|lab\s*#?\d+)\b/i.test(title)
    const looksLikeHomeworkPlatform =
      /\b(?:cengage|webassign|mindtap|owlmind|pearson|mylab|mastering|mcgraw|connect|aleks|zybooks|gradescope|wileyplus|achieve|macmillan|knewton|top\s*hat|hawkes|mymathlab|homework|assignments?)\b/i.test(
        title
      )
    const priority = (looksLikeHomeworkPlatform ? 4 : 0) + (looksLikeHub ? 2 : 0)
    candidates.push({ title: title || 'External Tool', url: n.url, priority })
  }
  candidates.sort((a, b) => b.priority - a.priority)
  return candidates.slice(0, 2).map(({ title, url }) => ({ title, url }))
}

/** Every address of every self-tracking list (`checklist` node) in a tree. */
export function checklistAddressesOf(tree: CourseTree | null): string[] {
  if (!tree) return []
  return tree.nodes.filter((n) => n.kind === 'checklist').flatMap((n) => [n.url, ...(n.altUrls ?? [])]).filter((u): u is string => Boolean(u))
}

/**
 * Drops scouted items that are a course's own self-tracking list ("mark as done" boxes): decided by
 * the tree's kind and the "same item" address rule only. A self-tracking list is never filled
 * (AGENTS.md), so it is never offered as work either. Course-data items never are such lists.
 */
export function dropSelfTrackingItems(
  items: PortalMissionItem[],
  addresses: string[]
): { items: PortalMissionItem[]; dropped: PortalMissionItem[] } {
  if (addresses.length === 0) return { items, dropped: [] }
  const dropped: PortalMissionItem[] = []
  const kept = items.filter((it) => {
    if (it.courseDataId || !it.url) return true
    const urls = [it.url, ...(it.altUrls ?? [])]
    const isList = addresses.some((a) => urls.some((u) => isSameItemAddress(a, u)))
    if (isList) dropped.push(it)
    return !isList
  })
  return { items: kept, dropped }
}

/**
 * Drops scouted items (read off the portal's home page by the model) that are an activity the
 * class's own data holds and does not list: handed in, exempt, no longer taken or hidden. The
 * course data decides what is due for a class it answers for (AGENTS.md "What is due"); the home
 * page's feed can still show such an item. Decided by the "same item" address rule only.
 */
export function dropSettledItems(items: PortalMissionItem[], addresses: string[]): { items: PortalMissionItem[]; dropped: PortalMissionItem[] } {
  if (addresses.length === 0) return { items, dropped: [] }
  const dropped: PortalMissionItem[] = []
  const kept = items.filter((it) => {
    if (it.courseDataId || !it.url) return true
    const urls = [it.url, ...(it.altUrls ?? [])]
    const settled = addresses.some((a) => urls.some((u) => isSameItemAddress(a, u)))
    if (settled) dropped.push(it)
    return !settled
  })
  return { items: kept, dropped }
}

/** Reads one class's due list through its connector. Never throws except on abort. */
export async function readClassDue(
  source: CourseSource,
  course: { name: string; courseUrl: string },
  ctx: CourseSourceContext,
  nowMs = Date.now()
): Promise<ClassDueResult> {
  let read: CourseDueRead
  try {
    read = await listCourseDue(source, course, ctx)
  } catch (e) {
    if (ctx.signal.aborted) throw e
    read = { tree: null, items: null, activities: 0 }
  }
  // A self-tracking list is never work, whatever a connector returns
  const listed = (read.items ?? []).filter((i) => i.kind !== 'checklist' && isListedOnChecklist(i, nowMs))
  return {
    name: course.name,
    courseUrl: course.courseUrl,
    sourceId: source.id,
    read,
    listed,
    served: read.items !== null && read.activities > 0,
    checklistAddresses: checklistAddressesOf(read.tree),
    settledAddresses: (read.items ?? [])
      .filter((i) => i.kind !== 'checklist' && !listed.includes(i))
      .flatMap((i) => [i.url, ...(i.altUrls ?? [])])
      .filter((u): u is string => Boolean(u)),
    externalTools: externalToolNodesOf(read.tree)
  }
}

/**
 * The course-data part of the checklist as a plan to merge: every listed item of every served
 * class, annotated by one call. `base` gives the plan's portal fields (kept by the merge).
 */
export async function courseDuePlan(
  classes: ClassDueResult[],
  base: PortalMissionPlan,
  missionId: number,
  annotate: AnnotateParams | null,
  log?: (level: 'info' | 'warn', msg: string) => void
): Promise<PortalMissionPlan | null> {
  const nowMs = annotate?.nowMs ?? Date.now()
  let n = 0
  let items: PortalMissionItem[] = []
  for (const c of classes) {
    if (!c.served) continue
    for (const it of c.listed) items.push(courseDueToMissionItem(it, { courseName: c.name, missionId, index: n++, nowMs }))
  }
  if (items.length === 0) return null
  if (annotate) {
    const res = await annotateCourseDueItems(items, annotate)
    items = res.items
    if (res.error) log?.('warn', `annotation not applied (${res.error}) — ${items.length} item(s) keep default importance`)
    else log?.('info', `annotated ${res.annotated}/${items.length} item(s)`)
  }
  return {
    ...base,
    id: missionId,
    scannedAt: Date.now(),
    status: 'awaiting-approval',
    currentItemId: null,
    summary: `${items.length} item(s) from course data`,
    items
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// A failed load is not "nothing due"
// ─────────────────────────────────────────────────────────────────────────────────────────────

export { UNCHECKED_ITEM_TYPE }

/**
 * Whether a class stop ended on a failed load, judged from outcomes only: the navigation gave no
 * tab, the page could not be read, the document's own address is not a web address (the browser's
 * error page lives at its own scheme), or the document holds nothing at all (no text, no link, no
 * control). Never from the page's wording.
 */
export function stopLoadFailed(input: { navigated: boolean; scout: PortalScoutSnapshot | null }): { failed: boolean; why: string } {
  if (!input.navigated) return { failed: true, why: 'the page did not open' }
  const s = input.scout
  if (!s) return { failed: true, why: 'the page could not be read' }
  let scheme = ''
  try {
    scheme = new URL(s.url).protocol
  } catch {
    scheme = ''
  }
  if (scheme !== 'http:' && scheme !== 'https:') return { failed: true, why: 'the browser could not load the page' }
  if (!(s.pageText || '').trim() && (s.links?.length ?? 0) === 0 && (s.formControlCount ?? 0) === 0) {
    return { failed: true, why: 'the page came back empty' }
  }
  return { failed: false, why: '' }
}

/** Runs a stop's load once more when the first ended on a failed load. */
export async function loadWithOneRetry<T>(
  attempt: () => Promise<{ value: T; failed: boolean; why: string }>,
  signal: AbortSignal
): Promise<{ value: T; failed: boolean; why: string; attempts: number }> {
  const first = await attempt()
  if (!first.failed || signal.aborted) return { ...first, attempts: 1 }
  const second = await attempt()
  return { ...second, attempts: 2 }
}

/** The checklist alert for a class whose stop failed to load twice. Never selected, never run. */
export function uncheckedClassAlert(opts: { courseName: string; label: string; url: string; why: string; missionId: number; index: number }): PortalMissionItem {
  return {
    id: `uc_${opts.missionId}_${opts.index + 1}`,
    title: `Could not check ${opts.courseName}`,
    course: opts.courseName,
    sourceName: opts.label,
    importance: 'high',
    importanceReason: 'Its work is missing from this list',
    bucket: 'action_needed',
    itemType: UNCHECKED_ITEM_TYPE,
    dueLabel: '',
    summary: `${opts.why[0]?.toUpperCase() ?? ''}${opts.why.slice(1)} (tried twice), so what is due there is not on this list. Check for new work again to check it.`,
    url: opts.url,
    selected: false,
    completionMode: DEFAULT_COMPLETION_MODE,
    status: 'pending',
    filledCount: 0,
    totalFields: 0
  }
}
