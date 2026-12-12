/**
 * Two small facts about checklist items that the run and the list keep (polish plan C6, C7):
 *
 * - `applyDefaultCompletionMode`: work found after the student chose how far the app goes starts in
 *   that mode (Settings → How far the app goes). An item already on the list keeps whatever mode it
 *   has, so a per-task choice is never overwritten.
 * - `buildTaskResult`: what a finished task did, from facts the run already holds (answers typed,
 *   answers prepared into a file, whether anything was sent, the course sources given to the
 *   writer, the first lines of what it wrote). Never read back out of the note text.
 *
 * Pure (no Electron), tested in scripts/tests/task-modes.test.ts.
 */
import {
  DEFAULT_COMPLETION_MODE_CHOICES,
  type DefaultCompletionMode,
  type PortalCompletionMode,
  type PortalMissionItem,
  type PortalTaskResult
} from '@copilot/shared'

export function isDefaultCompletionMode(v: unknown): v is DefaultCompletionMode {
  return typeof v === 'string' && (DEFAULT_COMPLETION_MODE_CHOICES as readonly string[]).includes(v)
}

/**
 * Gives every item the list has not seen before the student's default mode, and remembers it.
 * Only fill-in work takes it: a deliverable or a student-only task has no page to fill or submit.
 * Returns how many items took the default.
 */
export function applyDefaultCompletionMode(
  items: PortalMissionItem[],
  known: Set<string>,
  defaultMode: () => DefaultCompletionMode
): number {
  let stamped = 0
  let mode: DefaultCompletionMode | null = null
  for (const item of items) {
    if (known.has(item.id)) continue
    known.add(item.id)
    if (item.bucket !== 'task') continue
    if (item.workLane && item.workLane !== 'fillable') continue
    mode ??= defaultMode()
    if (item.completionMode !== mode) item.completionMode = mode
    stamped += 1
  }
  return stamped
}

/** The first lines of a written text, cut at a word, for the result block (about two lines). */
export function draftStartOf(text: string, max = 220): string {
  const flat = String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[#*_>`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (flat.length <= max) return flat
  const cut = flat.slice(0, max)
  const at = cut.lastIndexOf(' ')
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[,;:.\s]+$/, '')}…`
}

export interface TaskOutcomeFacts {
  /** The mode the run used for this task */
  ranAs: PortalCompletionMode
  heldBack: boolean
  filled: number
  total: number
  prepared: number
  submitted: boolean
  /** Sources the writer was given on a form or writing task (a deliverable carries its own) */
  sources: Array<{ title: string; sourceKind: string }>
  /** What the app wrote, when it wrote prose (a post typed into the editor or saved to a file) */
  draft: string
}

export function buildTaskResult(item: PortalMissionItem, facts: TaskOutcomeFacts, now: number): PortalTaskResult {
  const given = facts.sources.length > 0 ? facts.sources : item.deliverable?.groundedSources ?? []
  const seen = new Set<string>()
  const sources: PortalTaskResult['sources'] = []
  for (const s of given) {
    const title = String(s.title || '').trim()
    const key = title.toLowerCase()
    if (!title || seen.has(key)) continue
    seen.add(key)
    sources.push({ title, sourceKind: s.sourceKind })
    if (sources.length >= 12) break
  }
  const draftStart = draftStartOf(facts.draft)
  return {
    ranAs: facts.ranAs,
    ...(facts.heldBack ? { heldBack: true } : {}),
    filled: Math.max(0, facts.filled),
    total: Math.max(0, facts.total),
    prepared: Math.max(0, facts.prepared),
    submitted: facts.submitted,
    sources,
    ...(draftStart ? { draftStart } : {}),
    finishedAt: now
  }
}

/** A task that ran to an end has a result; one that was stopped, skipped or never ran has none. */
export function taskRanToAnEnd(status: PortalMissionItem['status']): boolean {
  return status === 'ready-review' || status === 'flagged' || status === 'error' || status === 'completed'
}
