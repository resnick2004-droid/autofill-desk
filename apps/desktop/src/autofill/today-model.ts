import { isTaskFinished, type PortalMissionItem, type PortalMissionPlan, type PortalWorkLane } from '@copilot/shared'
import type { AutoFillStatus, SchoolSignInPayload } from '@copilot/shared'
import { STATUS_LABELS, parseDueTsClient } from './constants'

/** How the Today list reads each task, derived only from the task's own data. */

export type DueGroupKey = 'overdue' | 'today' | 'week' | 'later' | 'nodate'

export const DUE_GROUP_LABELS: Record<DueGroupKey, string> = {
  overdue: 'Overdue',
  today: 'Today',
  week: 'This week',
  later: 'Later',
  nodate: 'No date'
}

export const DUE_GROUP_ORDER: DueGroupKey[] = ['overdue', 'today', 'week', 'later', 'nodate']

const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
const DAY = 86_400_000

export function dueGroupOf(item: PortalMissionItem, now: Date): DueGroupKey {
  const ts = parseDueTsClient(item)
  if (!Number.isFinite(ts)) return 'nodate'
  if (ts < now.getTime()) return 'overdue'
  const today = startOfDay(now)
  if (ts < today + DAY) return 'today'
  if (ts < today + 7 * DAY) return 'week'
  return 'later'
}

const timeOf = (d: Date): string =>
  d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(':00', '')

/** "Today, 11:59 PM" · "Tomorrow, 11:59 PM" · "Wed, Dec 16" · "Overdue · Dec 9" · the portal's own words */
export function plainDue(item: PortalMissionItem, now: Date): string {
  const ts = parseDueTsClient(item)
  if (!Number.isFinite(ts)) return item.dueLabel ? item.dueLabel : 'No date'
  const d = new Date(ts)
  const day = startOfDay(d)
  const today = startOfDay(now)
  const date = d.toLocaleDateString([], { month: 'short', day: 'numeric' })
  if (ts < now.getTime()) {
    if (isItemDone(item)) {
      return d.getFullYear() === now.getFullYear()
        ? date
        : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
    }
    return day === today ? `Overdue · ${timeOf(d)}` : `Overdue · ${date}`
  }
  if (day === today) return `Today, ${timeOf(d)}`
  if (day === today + DAY) return `Tomorrow, ${timeOf(d)}`
  if (day < today + 7 * DAY) return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
  return d.getFullYear() === now.getFullYear()
    ? date
    : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
}

/** Universal lane: the item's own, else read from its kind (kept from the earlier checklist) */
export function laneOf(item: PortalMissionItem): PortalWorkLane {
  if (item.workLane) return item.workLane
  if (item.deliverable || /project|presentation|paper|video|essay|report/i.test(item.itemType)) {
    return 'copilot-prep'
  }
  if (/proctor|in-person|oral|lockdown/i.test(`${item.itemType} ${item.title}`)) return 'student-only'
  return 'fillable'
}

/** What the app will do with this task, in a short phrase */
export function whatAppDoes(item: PortalMissionItem): string {
  const lane = laneOf(item)
  const canRun = Boolean(item.url)
  if (lane === 'student-only') {
    return canRun ? 'Only you can do this · prepares a study sheet' : 'Only you can do this'
  }
  if (!canRun) return 'No link found · open it on your portal'
  if (lane === 'copilot-prep') {
    const kinds = new Set((item.deliverable?.files ?? []).map((f) => f.kind))
    if (kinds.has('pptx') && kinds.has('docx')) return 'Prepares slides and a Word file'
    if (kinds.has('pptx')) return 'Prepares a slide deck'
    if (kinds.has('docx')) return 'Prepares a Word file'
    if (kinds.has('script')) return 'Prepares your script'
    if (item.appPartHint) return item.appPartHint
    return 'Prepares the files for you'
  }
  switch (item.completionMode) {
    case 'prepare-only':
      return 'Works out the answers into a file'
    case 'submit-steps':
      return 'Fills and checks each question, then waits for you'
    case 'fill-and-submit':
      return 'Fills it and submits it'
    default:
      return 'Fills it and waits for you'
  }
}

export type ChipTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger'

/** The status chip on a row (none while a task simply waits its turn) */
export function statusOf(
  item: PortalMissionItem,
  missionStatus: PortalMissionPlan['status'] | undefined
): { label: string; tone: ChipTone } | null {
  switch (item.status) {
    case 'running':
      if (missionStatus === 'paused') return { label: 'Paused', tone: 'warn' }
      return {
        label: item.totalFields > 0 ? `Working · ${item.filledCount} of ${item.totalFields}` : 'Working',
        tone: 'accent'
      }
    case 'ready-review':
      if (item.deliverable) {
        const n = item.deliverable.files.length
        return { label: `${n} file${n === 1 ? '' : 's'} ready`, tone: 'ok' }
      }
      return { label: 'Filled · ready for you', tone: 'ok' }
    case 'flagged':
      return { label: item.questionNeeded ? 'Needs the question' : item.pageUnavailable ? 'Couldn’t open' : 'Needs you', tone: 'warn' }
    case 'error':
      return { label: 'Didn’t finish', tone: 'danger' }
    case 'completed':
      return { label: 'Done', tone: 'ok' }
    case 'skipped':
      return { label: 'Skipped', tone: 'neutral' }
    default:
      return null
  }
}

/** "just now" · "10 minutes ago" · "3 hours ago" · "yesterday" · "on Dec 9" */
export function relativeTime(ts: number, now: number): string {
  const diff = Math.max(0, now - ts)
  const min = Math.round(diff / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  if (h < 48) return 'yesterday'
  return `on ${new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' })}`
}

/** What the sidebar's portal pill says (UiPrimitives.tsx PortalStatusPill) */
export interface PortalPillFacts {
  status: AutoFillStatus
  checking: boolean
  running: boolean
  connected: boolean
  checkedAt: number | null
  /** AutoFill Desk's own browser's school sign-in; absent with the student's own browser */
  signIn?: SchoolSignInPayload['state']
}

/**
 * The portal pill's tone and words. A check or a run first, then an error, then whether the portal
 * can be read at all: signed out of AutoFill Desk's browser, the last check is old news, so the pill
 * warns instead of reporting it.
 */
export function portalPillOf(f: PortalPillFacts, now: number): { tone: 'sync' | 'ok' | 'warn' | 'danger' | 'idle'; text: string } {
  if (f.checking) return { tone: 'sync', text: 'Checking your portal…' }
  if (f.running || (f.status !== 'idle' && f.status !== 'listening' && f.status !== 'error')) {
    return { tone: 'sync', text: STATUS_LABELS[f.status] === 'Ready' ? 'Working…' : `${STATUS_LABELS[f.status]}…` }
  }
  if (f.status === 'error') return { tone: 'danger', text: STATUS_LABELS.error }
  if (!f.connected) return { tone: 'idle', text: 'Portal not connected' }
  if (f.signIn === 'signed-out') return { tone: 'warn', text: 'Signed out' }
  if (f.checkedAt) return { tone: 'ok', text: `Checked ${relativeTime(f.checkedAt, now)}` }
  return { tone: 'idle', text: 'Not checked yet' }
}

export const isItemDone = (i: PortalMissionItem): boolean => i.status === 'completed' || i.status === 'skipped'

// ---------------------------------------------------------------- what Start runs

/**
 * The tasks Start would run: checked, with an address, not running, and not finished by the last
 * run (ready for review, done, or prepared for the student). The main process selects the same way
 * (`selectRunQueue` in portal/mission/task-outcome.ts), so the count and the run agree.
 */
export function tasksToStart(items: PortalMissionItem[]): PortalMissionItem[] {
  return items.filter((i) => i.bucket === 'task' && i.selected && Boolean(i.url) && i.status !== 'running' && !isTaskFinished(i))
}

/**
 * Today's main button. Something checked to start: the primary "Start N tasks". Tasks left but none
 * checked: Start, not clickable. Nothing left to start (everything finished): plain words, no button.
 */
export function startButtonOf(toStart: number, stillToDo: number): { label: string; primary: boolean; disabled: boolean } {
  if (toStart > 0) return { label: `Start ${toStart} task${toStart === 1 ? '' : 's'}`, primary: true, disabled: false }
  if (stillToDo > 0) return { label: 'Start', primary: true, disabled: true }
  return { label: 'Nothing left to start', primary: false, disabled: true }
}

// ---------------------------------------------------------------- what is to do (one meaning everywhere)

/**
 * "To do" means one thing on every surface (Today's header, the To do tab, the sidebar badge, the
 * footer, the line after a run): the tasks the student still has to act on — every task not done
 * or skipped. They split in two: **waiting for you** (the app did its part — ready to check, or
 * prepared into a file — and the student checks, uploads or submits) and **still to start** (the
 * app has not done its part: not run yet, stopped, or left to the student without a result).
 */
export interface ToDoCounts {
  toDo: number
  waiting: number
  stillToStart: number
  /** Of the to-do tasks, by how the last run left them */
  ready: number
  needsYou: number
  failed: number
}

export function toDoTasksOf(items: PortalMissionItem[]): PortalMissionItem[] {
  return items.filter((i) => i.bucket === 'task' && !isItemDone(i))
}

export function toDoCountsOf(items: PortalMissionItem[]): ToDoCounts {
  const tasks = toDoTasksOf(items)
  const waiting = tasks.filter(isTaskFinished).length
  const count = (s: PortalMissionItem['status']): number => tasks.filter((i) => i.status === s).length
  return {
    toDo: tasks.length,
    waiting,
    stillToStart: tasks.length - waiting,
    ready: count('ready-review'),
    needsYou: count('flagged'),
    failed: count('error')
  }
}

/** "3 to do: 1 waiting for you, 2 still to start" — the header's and the after-run line's head */
export function toDoWords(c: ToDoCounts): string {
  if (c.toDo === 0) return 'Nothing to do'
  if (c.waiting === 0) return `${c.toDo} to do`
  if (c.stillToStart === 0) return `${c.toDo} to do, ${c.toDo === 1 ? 'waiting' : 'all waiting'} for you`
  return `${c.toDo} to do: ${c.waiting} waiting for you, ${c.stillToStart} still to start`
}

/**
 * The line after a run: the to-do count in the same words as the header, then how the run left
 * them ("2 to do, all waiting for you — 2 ready for you to check"). Empty when the run left nothing.
 */
export function lastRunWords(c: ToDoCounts): string {
  const parts = [
    c.ready > 0 ? `${c.ready} ready for you to check` : '',
    c.needsYou > 0 ? `${c.needsYou} need${c.needsYou === 1 ? 's' : ''} you` : '',
    c.failed > 0 ? `${c.failed} didn’t finish` : ''
  ].filter(Boolean)
  if (parts.length === 0) return ''
  return `${toDoWords(c)} — ${parts.join(' · ')}`
}

/** The footer's count: how many of the tasks still to start are checked, and how many wait for you. */
export function startCountWords(toStart: number, stillToStart: number, waiting: number): string {
  const wait = waiting > 0 ? `${waiting} waiting for you` : ''
  if (stillToStart === 0) return wait || 'Nothing left to start'
  const head = `${stillToStart} still to start, ${toStart} checked`
  return wait ? `${head} · ${wait}` : head
}

// ---------------------------------------------------------------- completed summary (calm visibility)

export interface CompletedSummary {
  /** Finished items living in Done (`completed` + `skipped`). */
  total: number
  completed: number
  skipped: number
  /** Quiet label before the link, e.g. "3 already completed", "2 skipped", "2 already completed, 1 skipped". */
  label: string
  /** Clickable link text that opens the Done view. */
  actionLabel: string
  /** Combined single-line copy, e.g. "3 already completed · Show in Done". */
  line: string
}

/**
 * Quiet one-line summary for the bottom of the To do view when finished items live in Done, so
 * already-completed work is never silently missing. Returns null when nothing is done or skipped.
 */
export function completedSummaryOf(items: PortalMissionItem[]): CompletedSummary | null {
  let completed = 0
  let skipped = 0
  for (const i of items) {
    if (i.status === 'completed') completed += 1
    else if (i.status === 'skipped') skipped += 1
  }
  const total = completed + skipped
  if (total === 0) return null
  const label =
    completed > 0 && skipped > 0
      ? `${completed} already completed, ${skipped} skipped`
      : completed > 0
        ? `${completed} already completed`
        : `${skipped} skipped`
  const actionLabel = 'Show in Done'
  return {
    total,
    completed,
    skipped,
    label,
    actionLabel,
    line: `${label} · ${actionLabel}`
  }
}

// ---------------------------------------------------------------- narrow-window row layout

export type RowLayoutMode = 'inline' | 'stacked'

/** Window width (px) at or below which Today uses narrow-window spacing and stacked controls. */
export const NARROW_WINDOW_MAX_PX = 860
/** `.task-list` inline width (px) at or below which task & class rows stack controls under title/meta. */
export const NARROW_LIST_MAX_PX = 820

/** Whether a task or class row stacks its right-side controls underneath at this `.task-list` width. */
export function rowLayoutForListWidth(listWidthPx: number): RowLayoutMode {
  return listWidthPx <= NARROW_LIST_MAX_PX ? 'stacked' : 'inline'
}

/** Estimates `.task-list` inner width for a given app window width, matching autofill.css breakpoints. */
export function listWidthForWindowWidth(windowWidthPx: number): number {
  const sidebar = windowWidthPx <= 980 ? 176 : 208
  const contentPadX = windowWidthPx <= NARROW_WINDOW_MAX_PX ? 32 : windowWidthPx <= 980 ? 48 : 64
  const listMax = 1040
  return Math.max(0, Math.min(listMax, windowWidthPx - sidebar - contentPadX) - 2)
}

/** Row layout mode at a given app window width (720–960px → stacked; 1200px → inline). */
export function rowLayoutForWindowWidth(windowWidthPx: number): RowLayoutMode {
  if (windowWidthPx <= NARROW_WINDOW_MAX_PX) return 'stacked'
  return rowLayoutForListWidth(listWidthForWindowWidth(windowWidthPx))
}

// ---------------------------------------------------------------- the row's chips

/** The kind of work a task is, read from the item's own structure (course data, lane, what was made). */
export type WorkKind = 'discussion' | 'quiz' | 'written' | 'file' | 'paper' | 'presentation' | 'video' | 'exam' | 'outside-tool'

export const WORK_KIND_WORDS: Record<WorkKind, string> = {
  discussion: 'Discussion post',
  quiz: 'Quiz',
  written: 'Written answer',
  file: 'File to hand in',
  paper: 'Paper',
  presentation: 'Presentation',
  video: 'Video',
  exam: 'Exam',
  'outside-tool': 'Outside tool'
}

export interface RowChip {
  kind: 'type' | 'importance'
  label: string
  tone: ChipTone
}

export const MAX_ROW_CHIPS = 2

/**
 * The kind of work, from the item's own kind: the course data's activity kind (`courseDataId` is
 * `<kind>:<id>`) and how it is handed in (`handIn`), else the deliverable the app made for it, else
 * its lane. Never from its words.
 */
export function workKindOf(item: PortalMissionItem): WorkKind | null {
  const dataKind = (item.courseDataId || '').split(':')[0]
  const handIn = item.handIn ?? []
  if (dataKind === 'discussion' || handIn.includes('post')) return 'discussion'
  if (dataKind === 'quiz' || handIn.includes('quiz')) return 'quiz'
  if (dataKind === 'tool') return 'outside-tool'
  // Typed on the portal (no file allowed): a written answer, not a file
  if (handIn.includes('text') && !handIn.includes('file')) return 'written'
  const lane = laneOf(item)
  if (lane === 'copilot-prep') {
    switch (item.result?.fileKind ?? item.deliverable?.kind) {
      case 'paper':
        return 'paper'
      case 'presentation':
      case 'mixed':
        return 'presentation'
      case 'video-script':
        return 'video'
      case 'study-guide':
        return 'exam'
      default:
        return 'file'
    }
  }
  if (dataKind === 'assignment') return 'file'
  if (lane === 'student-only') return 'exam'
  return null
}

const NON_SPACED_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u

/** Timing/urgency words already communicated by the due date column and Overdue/Today headings. */
const DUE_TIMING_RE =
  /^(?:due\b|past\s+due\b|overdue\b|late\b|missing\b|urgent\b|closes?\b|closing\b|deadline\b|in\s+\d+\s*(?:m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|wk|wks|week|weeks)\b|today\b|tonight\b|tomorrow\b|\d+\s*(?:m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)\s+(?:left|remaining|ago)\b)/i

/** Bare calendar date strings (e.g. "Dec 9", "Fri, Dec 11", "12/9") that belong in the due column, not a chip. */
const BARE_DATE_RE =
  /^(?:(?:monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|sunday|sun)\.?(?:,?\s+(?:january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\.?\s+\d{1,2}(?:,?\s+\d{4})?)?|(?:january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\.?\s+\d{1,2}(?:,?\s+\d{4})?|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)$/i

/** Placeholder item types that add no useful signal on a task row. */
const GENERIC_ITEM_TYPES = new Set(['task', 'item', 'other', 'unknown', 'general', 'none', 'n/a'])

function foldToken(w: string): string {
  if (w.length >= 5 && w.endsWith('zzes')) return w.slice(0, -3)
  if (w.length >= 5 && w.endsWith('ies')) return `${w.slice(0, -3)}y`
  if (w.length >= 5 && /(?:ch|sh|x|z)es$/.test(w)) return w.slice(0, -2)
  if (w.length >= 4 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) {
    return w.slice(0, -1)
  }
  return w
}

function normalizeTokens(text: string): string[] {
  const matches = text.normalize('NFKC').toLowerCase().match(/\p{L}+|\p{N}+%?/gu)
  return matches ? matches.map(foldToken) : []
}

/**
 * True when `candidate` adds nothing beyond `reference`: empty, identical, CJK substring, or every
 * normalized word/number token of `candidate` already appears in `reference` (case & plural aside).
 */
function repeatsText(candidate: string, reference: string): boolean {
  const cand = candidate.normalize('NFKC').trim().toLowerCase()
  const ref = reference.normalize('NFKC').trim().toLowerCase()
  if (!cand) return true
  if (!ref) return false
  if (cand === ref) return true
  if (NON_SPACED_SCRIPT_RE.test(cand) && ref.includes(cand)) return true
  const candTokens = normalizeTokens(cand)
  if (candTokens.length === 0) return ref.includes(cand)
  const refTokens = new Set(normalizeTokens(ref))
  return candTokens.every((t) => refTokens.has(t))
}

function cleanChipLabel(raw: string): string {
  const s = raw.replace(/\s+/g, ' ').trim()
  if (!s) return ''
  // Capitalize all-lowercase labels ("homework" -> "Homework") while keeping acronyms and non-Latin text untouched
  if (s === s.toLowerCase() && s !== s.toUpperCase()) {
    return s[0].toUpperCase() + s.slice(1)
  }
  return s
}

function isTimingOrDue(text: string, dueText?: string, dueLabel?: string): boolean {
  const trimmed = text.trim()
  if (DUE_TIMING_RE.test(trimmed) || BARE_DATE_RE.test(trimmed)) return true
  if (dueText && dueText !== 'No date' && repeatsText(trimmed, dueText)) return true
  if (dueLabel && repeatsText(trimmed, dueLabel)) return true
  return false
}

/**
 * The type chip. When the course's own data says how the work is handed in, the kind of work it
 * gives comes first ("Written answer" says more than the portal's "Assignment"); else the item's
 * own type, unless it repeats the title or due date ("Final Project" on a row titled "Final Project",
 * "Presentation" on "FINAL PROJECT PRESENTATION"), then the kind of work; none when everything
 * repeats the title or due text.
 */
export function typeChipOf(item: PortalMissionItem, dueText?: string): string | null {
  const isRedundant = (s: string): boolean =>
    !s || repeatsText(s, item.title) || isTimingOrDue(s, dueText, item.dueLabel)
  const kind = workKindOf(item)
  const words = kind ? WORK_KIND_WORDS[kind] : ''
  const kindSaysMore = Boolean(words) && !isRedundant(words)
  if (kindSaysMore && (item.handIn?.length ?? 0) > 0) return words
  const own = cleanChipLabel(String(item.itemType || ''))
  if (own && !GENERIC_ITEM_TYPES.has(own.toLowerCase()) && !isRedundant(own)) return own
  return kindSaysMore ? words : null
}

/**
 * The importance chip, in its own slot: shown for high and critical work. Its words are the first
 * short segment of `importanceReason` that says something the title, due date and type chip do not.
 * When `high` is triggered solely by due timing (e.g. "Overdue" / "Due soon") and the row already
 * shows a due date, no redundant chip is emitted.
 */
export function importanceChipOf(
  item: PortalMissionItem,
  typeChip: string | null,
  dueText?: string
): { label: string; tone: 'danger' | 'warn' } | null {
  if (item.importance !== 'critical' && item.importance !== 'high') return null
  const tone = item.importance === 'critical' ? 'danger' : 'warn'
  const level = item.importance === 'critical' ? 'Major' : 'Important'
  const segments = (item.importanceReason || '')
    .split(/[·|;—]/)
    .map((s) => s.trim())
    .filter(Boolean)
  const nonTiming = segments.filter((s) => !isTimingOrDue(s, dueText, item.dueLabel))
  const hasDueShown = Boolean((dueText && dueText !== 'No date') || (item.dueLabel && item.dueLabel.trim()))
  // Routine "high" items flagged only because they are overdue or due soon: the due date already says it
  if (item.importance === 'high' && segments.length > 0 && nonTiming.length === 0 && hasDueShown) {
    return null
  }
  const picked = nonTiming.find(
    (s) => s.length <= 32 && !repeatsText(s, item.title) && (!typeChip || !repeatsText(s, typeChip))
  )
  if (picked) return { label: cleanChipLabel(picked), tone }
  if (repeatsText(level, item.title) || (typeChip && repeatsText(level, typeChip))) return null
  return { label: level, tone }
}

/**
 * All inline chips rendered beside a task's title: at most two (kind + importance), strictly
 * deduplicated against the title, the formatted due date, and each other.
 *
 * `scheduleKind`: the schedule (schedule-model.ts) found this task to be an exam or a quiz (Study
 * joined it), so the type chip says so, as the Calendar's and Courses' pill does; none when the
 * title already says it.
 */
export function rowChipsOf(item: PortalMissionItem, now: Date, scheduleKind?: 'exam' | 'quiz'): RowChip[] {
  const due = plainDue(item, now)
  const dueRef = due === 'No date' ? '' : due
  const chips: RowChip[] = []
  const scheduleWords = scheduleKind ? WORK_KIND_WORDS[scheduleKind] : ''
  const kind = scheduleKind ? (repeatsText(scheduleWords, item.title) ? null : scheduleWords) : typeChipOf(item, dueRef)
  if (kind) chips.push({ kind: 'type', label: kind, tone: 'neutral' })
  const imp = importanceChipOf(item, kind, dueRef)
  if (imp && (!kind || !repeatsText(imp.label, kind))) {
    chips.push({ kind: 'importance', label: imp.label, tone: imp.tone })
  }
  return chips.slice(0, MAX_ROW_CHIPS)
}

/**
 * Cleanly adds or removes a one-click critique chip's prompt sentence from the student's
 * refinement input without disturbing any custom wording they typed themselves.
 */
export function toggleCritiquePromptText(currentText: string, chipPrompt: string, adding: boolean): string {
  const cur = currentText.trim()
  const prompt = chipPrompt.trim()
  if (!prompt) return cur
  if (adding) {
    if (cur.includes(prompt)) return cur
    return cur ? `${cur} ${prompt}` : prompt
  }
  return cur
    .split(prompt)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}
