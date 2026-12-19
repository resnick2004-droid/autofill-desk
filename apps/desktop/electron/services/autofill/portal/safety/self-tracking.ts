/**
 * Self-tracking controls: to-do checklists, "mark as done" / progress checkboxes.
 *
 * Universal pattern (not tied to any LMS): many platforms give students checkboxes that only
 * record the student's own progress — a weekly to-do list ("Watch the lecture…", "Submit your final
 * project"), a "Mark as complete" toggle on a content page, an "I have read the syllabus" box. They
 * are not questions. Ticking one is a claim about the student's own work, and on many platforms
 * it saves the moment it is clicked. The filler must therefore never touch them, and a page made
 * only of them is a to-do list, not a form: the real work is whatever the entries describe.
 *
 * Signals used are language-level and structural only (control kind, the wording of each label,
 * the page's own vocabulary) — never a site's markup, ids or URLs.
 */
import type { DomFieldDescriptor, DomPageSnapshot } from '../../browser/types'

/** Explicit progress toggles, recognised on any page whatever else is on it. */
const PROGRESS_TOGGLE_RE =
  /^\s*(?:mark(?:\s+(?:this|it|item|page|activity|topic|as))*\s+(?:as\s+)?(?:done|complete(?:d)?|finished|read|viewed|watched)|mark\s+complete|completed?|done|i(?:'ve|\s+have)\s+(?:completed|finished|read|watched|viewed|reviewed|done)\b.*|(?:i\s+)?(?:have\s+)?(?:read|watched|viewed)\s+(?:this|the\s+(?:syllabus|lecture|video|reading|material|module|page))\b.*|(?:toggle\s+)?completion(?:\s+status)?|track\s+(?:my\s+)?progress)\s*[.!]?\s*$/i

/**
 * A to-do entry reads as a task statement: it starts with a work verb ("Watch…", "Submit…",
 * "Complete…"). Answer options to a multi-select question rarely do, and when the page asks a
 * question ("Which of the following…", "Select all that apply") we never treat it as a to-do list.
 */
const TASK_STATEMENT_RE =
  /^\s*(?:\d+[.)]\s*|[-•*]\s*)?(?:please\s+)?(?:watch|read|review|complete|finish|submit|turn\s+in|hand\s+in|answer|post|reply|respond|attend|take|upload|view|listen(?:\s+to)?|study|prepare|write|draft|start|begin|join|participate|work\s+on|record|present|sign\s+up|meet|email|contact|schedule|check|explore|practice|do|go\s+(?:to|over)|look\s+(?:at|over)|create|build|make|finalize|revise|edit|peer[-\s]review|discuss|introduce|reflect)\b/i

const QUESTION_PROMPT_RE =
  /\b(select\s+all\s+(?:that|which)\s+apply|check\s+all\s+(?:that|which)\s+apply|which\s+of\s+the\s+following|choose\s+(?:all|every|the\s+correct)|true\s+or\s+false)\b/i

/** Page vocabulary that names a to-do / progress list (case-insensitive, any language-neutral form). */
const TODO_VOCAB_RE =
  /\b(to-?\s?do(?:\s+list)?|check-?\s?list|deliverables?\s+for\s+the\s+week|weekly\s+tasks|progress\s+tracker|track\s+your\s+progress|mark\s+(?:items?\s+)?(?:as\s+)?(?:complete|done))\b/i

const SEARCH_RE = /\b(search|filter|find)\b/i

export function isProgressToggleLabel(label: string): boolean {
  const l = String(label || '').replace(/\s+/g, ' ').trim()
  return l.length > 0 && l.length <= 140 && PROGRESS_TOGGLE_RE.test(l)
}

export function isTaskStatementLabel(label: string): boolean {
  return TASK_STATEMENT_RE.test(String(label || ''))
}

export interface SelfTrackingAnalysis {
  /** The page is a to-do / progress list: every answerable control is a self-tracking checkbox. */
  isTodoChecklist: boolean
  /** Field ids that must never be filled (progress toggles, and every entry of a to-do list). */
  trackingFieldIds: string[]
  /** The to-do entries' text, in page order (the work the list describes). */
  entries: string[]
  reason: string
}

type SnapshotLike = Pick<DomPageSnapshot, 'title' | 'documentText' | 'fields' | 'stepSubmitGroups'>

export function analyzeSelfTrackingControls(snap: SnapshotLike): SelfTrackingAnalysis {
  const fields = snap.fields || []
  const answerable = fields.filter((f) => !SEARCH_RE.test(`${f.label} ${f.placeholder || ''}`))
  const pageText = `${snap.title || ''}\n${(snap.documentText || '').slice(0, 12_000)}`
  const asksQuestion = QUESTION_PROMPT_RE.test(pageText)
  // On a page that asks a multi-select question, "Completed" could be an answer option: there only
  // the unmistakable "Mark … as done/complete" wording counts as a progress toggle.
  const toggles = answerable.filter(
    (f) =>
      f.kind === 'checkbox' &&
      isProgressToggleLabel(f.label) &&
      (!asksQuestion || /^\s*mark\b/i.test(f.label))
  )
  const rest = answerable.filter((f) => !toggles.includes(f))
  const checkboxes = rest.filter((f) => f.kind === 'checkbox')

  const allCheckboxes = rest.length > 0 && checkboxes.length === rest.length
  const noQuestionBlocks = (snap.stepSubmitGroups?.length ?? 0) === 0
  const taskLike = checkboxes.filter((f) => isTaskStatementLabel(f.label)).length
  const taskRatio = checkboxes.length ? taskLike / checkboxes.length : 0
  const namesTodoList = TODO_VOCAB_RE.test(pageText)

  const isTodoChecklist =
    allCheckboxes &&
    noQuestionBlocks &&
    !asksQuestion &&
    (taskRatio >= 0.6 || (namesTodoList && taskRatio >= 0.34))

  const tracking: DomFieldDescriptor[] = isTodoChecklist ? [...toggles, ...checkboxes] : toggles
  const entries = (isTodoChecklist ? checkboxes : []).map((f) => f.label.replace(/\s+/g, ' ').trim())
  return {
    isTodoChecklist,
    trackingFieldIds: tracking.map((f) => f.id),
    entries,
    reason: isTodoChecklist
      ? `To-do list (${checkboxes.length} progress checkbox${checkboxes.length === 1 ? '' : 'es'}${namesTodoList ? ', page names a to-do list' : ''}) — not a form.`
      : toggles.length
        ? `${toggles.length} progress toggle(s) left untouched.`
        : ''
  }
}

/**
 * Removes self-tracking controls from a snapshot so no solver or filler can ever see them, and keeps
 * their text in the page as plain to-do lines (they still describe the work). Pure — returns a new
 * snapshot; `todoChecklist` is set when the whole page is a to-do list.
 */
export function stripSelfTrackingControls<T extends DomPageSnapshot>(snap: T): T {
  const a = analyzeSelfTrackingControls(snap)
  if (!a.trackingFieldIds.length) return snap
  const drop = new Set(a.trackingFieldIds)
  const documentText = (snap.documentText || '').replace(
    /\s*\[\[CHECKBOX id="([^"]+)" label="([^"]*)"\]\]\s*/g,
    (m, id: string, label: string) => (drop.has(id) ? ` [to-do] ${label} ` : m)
  )
  return {
    ...snap,
    documentText,
    fields: snap.fields.filter((f) => !drop.has(f.id)),
    stepSubmitGroups: (snap.stepSubmitGroups || []).map((g) => ({
      ...g,
      unansweredFieldIds: g.unansweredFieldIds.filter((id) => !drop.has(id)),
      incorrectFieldIds: (g.incorrectFieldIds || []).filter((id) => !drop.has(id))
    })),
    selfTracking: {
      todoChecklist: a.isTodoChecklist,
      entries: a.entries,
      untouchedCount: a.trackingFieldIds.length,
      reason: a.reason
    }
  }
}
