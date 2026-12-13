/**
 * How a piece of work is handed in (`CourseHandIn`), as the course's own data states it, and what
 * that decides about the task (AGENTS.md "Page intent"; engineering rule 1: course data before any
 * word rule).
 *
 * The connectors set the facts (portal/course/connectors/*: an assignment's submission types, an
 * upload folder's submission type and allowed file types); the checklist item carries them
 * (portal/mission/course-due.ts); the run reads them here. When the data says nothing, every caller
 * keeps its word rules, unchanged. Pure: no I/O, no portal named.
 */
import type { CourseHandIn } from '@copilot/shared'
import type { CourseNodeKind } from './course-source'

/**
 * What the hand-in decides:
 *  - `writing` typed text or a post, no file: one written piece on the open-writing path
 *  - `file`    a file only: a file deliverable, never the writing path
 *  - `quiz`    a quiz: never the writing path, never a file deliverable
 *  - `either`  typed text (or a post) or a file: today's rules choose between the two, never a third kind
 *  - null      the data says nothing that decides (absent, an outside tool, nothing handed in on the portal)
 */
export type HandInRoute = 'writing' | 'file' | 'quiz' | 'either'

export function handInRoute(handIn: readonly CourseHandIn[] | null | undefined): HandInRoute | null {
  if (!handIn || handIn.length === 0) return null
  if (handIn.includes('quiz')) return 'quiz'
  const typed = handIn.includes('text') || handIn.includes('post')
  const file = handIn.includes('file')
  if (typed && file) return 'either'
  if (typed) return 'writing'
  if (file) return 'file'
  return null
}

/** The hand-in a discussion, quiz or outside-tool node states by its kind alone (no record of its own). */
export function handInOfKind(kind: CourseNodeKind): CourseHandIn[] | undefined {
  if (kind === 'discussion') return ['post']
  if (kind === 'quiz') return ['quiz']
  if (kind === 'tool') return ['tool']
  return undefined
}

/** A list of hand-in ways without repeats, in the order first given; undefined when empty. */
export function handInList(list: Iterable<CourseHandIn | null | undefined>): CourseHandIn[] | undefined {
  const out: CourseHandIn[] = []
  for (const h of list) if (h && !out.includes(h)) out.push(h)
  return out.length ? out : undefined
}

/** File types as the checklist keeps them: lower case, no leading dot, letters and digits only, no repeats. */
export function normalizeFileTypes(list: unknown): string[] | undefined {
  if (!Array.isArray(list)) return undefined
  const out: string[] = []
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    const t = raw.trim().toLowerCase().replace(/^\*?\./, '')
    if (/^[a-z0-9]{1,10}$/.test(t) && !out.includes(t)) out.push(t)
  }
  return out.length ? out : undefined
}

const SLIDE_TYPES = new Set(['ppt', 'pptx', 'key', 'odp'])
const MEDIA_TYPES = new Set(['mp4', 'mov', 'm4v', 'webm', 'avi', 'wmv', 'mkv', 'mp3', 'm4a', 'wav', 'aac', 'ogg'])

/**
 * The kind of file the allowed types point to, when every allowed type is of one family: slides,
 * a recording; null otherwise (a paper is the default file).
 */
export function fileKindOfTypes(types: readonly string[] | null | undefined): 'presentation' | 'recording' | null {
  if (!types || types.length === 0) return null
  if (types.every((t) => SLIDE_TYPES.has(t))) return 'presentation'
  if (types.every((t) => MEDIA_TYPES.has(t))) return 'recording'
  return null
}
