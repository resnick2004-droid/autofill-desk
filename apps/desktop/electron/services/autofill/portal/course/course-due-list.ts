/**
 * What the student has to hand in, from the course's own data (course-source.ts `CourseDueItem`).
 *
 * Universal: nothing here knows a portal. The generic list reads a course tree any connector
 * builds — the activities (`DUE_ACTIVITY_KINDS`) that carry a due date and are not hidden — and
 * knows dates but not the student's state. A connector refines it with per-student state through
 * its own `listDue` (the D2L connector reads the content tool's per-student list).
 *
 * Read-only by construction: the only I/O is the connector's, through `PortalFetch` (GET only).
 */
import type { CourseDueItem, CourseDueState, CourseNode, CourseSource, CourseSourceContext, CourseTree } from './course-source'
import { DUE_ACTIVITY_KINDS } from './course-source'
import { isSameItemAddress } from './course-select'
import { handInOfKind } from './hand-in'

export function courseDueState(item: CourseDueItem): CourseDueState {
  if (item.exempt) return 'exempt'
  if (item.done) return 'done'
  if (item.done === false) return 'open'
  return 'unknown'
}

/** Hidden itself, or inside a hidden container (a module not yet released hides what it holds). */
function hiddenNodeIds(tree: CourseTree): Set<string> {
  const hidden = new Set<string>()
  // Parents come before their children in `nodes` (contract), so one pass settles every node.
  for (const n of tree.nodes) {
    if (n.hidden || (n.parentId !== null && hidden.has(n.parentId))) hidden.add(n.id)
  }
  return hidden
}

/** The activity nodes of a tree a student hands work in to (dated or not), hidden ones marked. */
export function activityNodes(tree: CourseTree): Array<{ node: CourseNode; hidden: boolean }> {
  const hidden = hiddenNodeIds(tree)
  return tree.nodes.filter((n) => DUE_ACTIVITY_KINDS.has(n.kind)).map((node) => ({ node, hidden: hidden.has(node.id) }))
}

function dueItemOf(node: CourseNode, hidden: boolean): CourseDueItem {
  // How it is handed in: the node's own record, else what its kind states (a post, a quiz, a tool)
  const handIn = node.handIn?.length ? node.handIn : handInOfKind(node.kind)
  return {
    id: node.id,
    kind: node.kind,
    title: node.title,
    ...(node.url ? { url: node.url } : {}),
    ...(node.altUrls?.length ? { altUrls: [...node.altUrls] } : {}),
    ...(node.dueAt ? { dueAt: node.dueAt } : {}),
    ...(hidden ? { hidden: true } : {}),
    ...(handIn?.length ? { handIn: [...handIn] } : {}),
    ...(node.handInFileTypes?.length ? { handInFileTypes: [...node.handInFileTypes] } : {})
  }
}

/**
 * The generic list any connector gets for free: every activity of the tree, in tree order, with its
 * due date and hidden flag. `includeUndated` keeps the ones without a date (a connector whose
 * per-student data may date them); by default only dated activities are listed.
 */
export function dueItemsFromTree(tree: CourseTree, opts: { includeUndated?: boolean } = {}): CourseDueItem[] {
  return activityNodes(tree)
    .filter(({ node }) => opts.includeUndated || Boolean(node.dueAt))
    .map(({ node, hidden }) => dueItemOf(node, hidden))
}

/** Whether `url` opens this item, by the contract's "same item" rule over each of its addresses. */
export function dueItemHasAddress(item: Pick<CourseDueItem, 'url' | 'altUrls'>, url: string | undefined): boolean {
  if (!url) return false
  return [item.url, ...(item.altUrls ?? [])].some((a) => isSameItemAddress(a, url))
}

export interface CourseDueRead {
  /** The tree the list was taken from; null when the course could not be read. */
  tree: CourseTree | null
  /** The dated activities, with per-student state when the connector gives it; null when not read. */
  items: CourseDueItem[] | null
  /** Activities in the course data that are not hidden, dated or not (0: the data lists none). */
  activities: number
}

/**
 * Reads what is due in one course through its connector: the tree (unless the caller has one), then
 * the connector's own `listDue` when it has one, else the generic list. A connector whose `listDue`
 * fails falls back to the generic list over the same tree (dates are still exact).
 */
export async function listCourseDue(
  source: CourseSource,
  course: { name: string; courseUrl: string },
  ctx: CourseSourceContext,
  tree?: CourseTree | null
): Promise<CourseDueRead> {
  const t = tree ?? (await source.listCourse(course, ctx))
  if (!t) return { tree: null, items: null, activities: 0 }
  const activities = activityNodes(t).filter((a) => !a.hidden).length
  let items: CourseDueItem[] | null = null
  if (source.listDue) {
    try {
      items = await source.listDue(course, ctx, t)
    } catch (e) {
      if (ctx.signal.aborted) throw e
      ctx.onLog?.('warn', `${source.id}: due list failed (${(e instanceof Error ? e.message : String(e)).slice(0, 60)}) — dates only`)
      items = null
    }
  }
  // Only activities a student hands work in to: a self-tracking list never, whatever a connector says
  const kept = (items ?? dueItemsFromTree(t)).filter((i) => DUE_ACTIVITY_KINDS.has(i.kind))
  return { tree: t, items: kept, activities }
}
