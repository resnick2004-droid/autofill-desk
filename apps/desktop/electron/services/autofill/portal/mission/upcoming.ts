/**
 * "Upcoming" on the checklist is a fact of the due date: work due more than 14 days from now. A
 * model that reads a page or annotates the list may file an item as upcoming, and it gets the
 * arithmetic wrong (local Moodle 2026-12-12: a paper due in 11 days was set aside twice, once by
 * the annotation and once by the reading of the home page, and could not be run). Where the date
 * is known the date decides; a model's "upcoming" stands only for work it is true of.
 */
import type { PortalItemBucket } from '@copilot/shared'

export const UPCOMING_AFTER_MS = 14 * 24 * 60 * 60 * 1000

/** A checklist `dueAt` ("2026-12-23T13:59", the computer's own zone) as a time; NaN when it is not one. */
export function parseLocalDueAt(s: string | undefined): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(s || '')
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])).getTime() : NaN
}

/**
 * The bucket a judged bucket becomes once the date is looked at: "upcoming" with no date, or with
 * a date not more than 14 days away, is open work ("task"). Every other bucket is unchanged.
 */
export function bucketByDueDate(judged: PortalItemBucket, dueAt: string | undefined, nowMs: number): PortalItemBucket {
  if (judged !== 'upcoming') return judged
  return parseLocalDueAt(dueAt) - nowMs > UPCOMING_AFTER_MS ? 'upcoming' : 'task'
}
