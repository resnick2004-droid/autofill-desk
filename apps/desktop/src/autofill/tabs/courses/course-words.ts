/** Plain words for Courses: readiness, scores and dates, in one place so no screen spells its own. */
import type { CoursePageNextTest } from '@copilot/shared'

/** Whole percent, never above 100 or below 0. */
export const percentOf = (share: number): number => Math.max(0, Math.min(100, Math.round((Number.isFinite(share) ? share : 0) * 100)))

export function readinessWords(readiness: number | null): string {
  if (readiness === null) return 'Practise once and the app can tell you how ready you are.'
  if (readiness >= 0.75) return 'Ready: keep it fresh with a short practice.'
  if (readiness >= 0.4) return 'Getting there: a few more rounds will do it.'
  return 'Not ready yet: start with a short practice.'
}

/** "18 / 20 (90%)" */
export const scoreWords = (earned: number, possible: number): string => `${trim(earned)} / ${trim(possible)} (${percentOf(possible > 0 ? earned / possible : 0)}%)`

const trim = (n: number): string => String(Math.round(n * 100) / 100)

/** "Mon, Dec 18" for an ISO date or date-time, in the computer's own language. */
export function shortDate(iso: string): string {
  const d = new Date(iso.length === 10 ? `${iso}T12:00` : iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
}

export function testWhen(t: CoursePageNextTest): string {
  const day = t.daysLeft === 0 ? 'Today' : t.daysLeft === 1 ? 'Tomorrow' : `In ${t.daysLeft} days`
  const date = shortDate(t.at)
  return date ? `${day} · ${date}` : day
}

export const WORK_KIND_WORDS = { assignment: 'Assignment', quiz: 'Quiz', discussion: 'Discussion' } as const
