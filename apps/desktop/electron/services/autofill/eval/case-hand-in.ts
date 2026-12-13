/**
 * How a course-first case's work is handed in, read from its saved course the way the checklist
 * reads it (docs/quality/process.md §0): the course's connector lists the course through the
 * snapshot fetch, the case's page is found among the course's activities, and the item carries
 * that activity's hand-in (portal/course/hand-in.ts). A case with no snapshot, a course the
 * connector cannot read, or an activity that states nothing: no hand-in, today's word rules.
 *
 * Its own snapshot fetch: the run's request and miss counts are the run's alone.
 */
import type { PortalMissionItem } from '@copilot/shared'
import { courseSourceFor } from '../portal/course/course-context'
import { dueItemHasAddress, dueItemsFromTree } from '../portal/course/course-due-list'
import type { DocumentReader } from '../portal/course/course-source'
import { createSnapshotPortalFetch } from './course-snapshot-fetch'
import type { EvalCase } from './types'

/** Listing a course reads no document; a read here is a fault, never served. */
const noDocument: DocumentReader = async () => {
  throw new Error('no document is read while listing the course')
}

export async function handInOfCase(c: Pick<EvalCase, 'course' | 'courseUrl' | 'url'>, snapshotDir: string): Promise<Pick<PortalMissionItem, 'handIn' | 'handInFileTypes'>> {
  const source = courseSourceFor(c.courseUrl)
  if (!source) return {}
  const snapshot = createSnapshotPortalFetch(snapshotDir)
  const tree = await source
    .listCourse({ name: c.course, courseUrl: c.courseUrl }, { fetch: snapshot.fetch, readDocument: noDocument, signal: new AbortController().signal })
    .catch(() => null)
  if (!tree) return {}
  const item = dueItemsFromTree(tree, { includeUndated: true }).find((d) => dueItemHasAddress(d, c.url))
  if (!item?.handIn?.length) return {}
  return { handIn: [...item.handIn], ...(item.handInFileTypes?.length ? { handInFileTypes: [...item.handInFileTypes] } : {}) }
}
