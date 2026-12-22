/**
 * Dev bench: one of the student's courses saved as a course snapshot an offline eval case reads
 * (eval/course-snapshot-fetch.ts), from the portal's own data through the signed-in session — a past
 * course too, while the portal still opens it. Read-only: the course connector's own GETs, nothing
 * else (docs/live-testing.md "Past courses").
 *
 * Every answer is saved through the scrubber (bench/private-scrub.ts): the student's own name and
 * sign-in name, classmates' names and the student's own grades never reach the disk. A document
 * that is neither JSON nor text (PDF, Word, slides) cannot be rewritten; its text layer is read
 * and the document is left out of the snapshot when that text holds a private word, else saved
 * byte for byte. Pages with no text layer, and a document whose text cannot be read, are counted
 * as not checked. An answer that never arrived (the request failed or was refused as too large)
 * is not saved: the replay gets no answer for it either, as the live read did not.
 *
 * After the write, the same connector reads the course again from the snapshot alone, and the two
 * reads are compared: the snapshot replays only if it gives the same course tree, the same
 * activities with the same due dates and states, and every file the live read had (less those left
 * out on purpose).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CourseDueItem, CourseNode, CourseSource, CourseSourceContext, CourseTree, DocumentReader, PortalFetch, PortalFetchResult } from '../portal/course/course-source'
import { dueItemsFromTree } from '../portal/course/course-due-list'
import { createSnapshotPortalFetch, decodeSnapshotPath } from '../eval/course-snapshot-fetch'
import { createSnapshotRecorder } from '../eval/snapshot-recorder'
import type { Scrubber, ScrubCounts } from './private-scrub'
import type { CapturedAssignment } from './course-capture'
import type { BrowserTabTarget } from '../browser/types'
import type { GroundingBrowser } from '../portal/fallback/grounding-browser'
import { buildPortalScoutScript } from '../portal/mission/page-scripts'
import { isLoginWallSnapshot } from '../portal/course/course-discovery'
import type { PortalScoutSnapshot } from '../portal/types'

/** Documents larger than this are not saved (a lecture video, an image archive). */
export const PAST_COURSE_MAX_FILE_BYTES = 60 * 1024 * 1024

export interface PastCourseRead {
  /** Course nodes, activities (work handed in), activities with a due date, files read. */
  nodes: number
  activities: number
  dated: number
  files: number
}

export interface PastCourseSnapshot {
  course: string
  dir: string
  saved: number
  /** Documents left out because their text names the student or a classmate, or shows a grade. */
  leftOutPrivate: number
  leftOutTooLarge: number
  /** Documents saved whose pages without a text layer could not be checked for names. */
  notChecked: number
  /** Requests answered with no body (failed, timed out, refused as too large): nothing saved for them. */
  notFetched: number
  scrub: ScrubCounts
  live: PastCourseRead
  /** `misses`: addresses the replay asked for that the snapshot has no answer to, documents left out on purpose aside. */
  replay: PastCourseRead & { same: boolean; differences: string[]; misses: number }
  /** The course's activities, as the page capture (`POST /bench/course`) takes them. */
  items: Array<CapturedAssignment & { dueAt?: string }>
}

const ITEM_TYPE: Partial<Record<CourseNode['kind'], string>> = { assignment: 'Assignment', discussion: 'Discussion', quiz: 'Quiz', tool: 'Tool' }

const noText: DocumentReader = async (bytes) => ({ text: '', quality: 'empty', kind: 'unknown', byteLength: bytes.length })

function fileName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop() || '')
  } catch {
    return ''
  }
}

async function readAll(source: CourseSource, course: { name: string; courseUrl: string }, ctx: CourseSourceContext): Promise<{ tree: CourseTree; due: CourseDueItem[]; files: string[] } | null> {
  const tree = await source.listCourse(course, ctx)
  if (!tree) return null
  const due = (source.listDue ? await source.listDue(course, ctx, tree) : null) ?? dueItemsFromTree(tree)
  const files: string[] = []
  for (const node of tree.nodes.filter((n) => n.kind === 'file')) {
    if (ctx.signal.aborted) return null
    if (await source.readItem(tree, node, ctx)) files.push(node.id)
  }
  return { tree, due, files }
}

function summary(r: { tree: CourseTree; due: CourseDueItem[]; files: string[] }): PastCourseRead {
  const activities = dueItemsFromTree(r.tree, { includeUndated: true })
  return { nodes: r.tree.nodes.length, activities: activities.length, dated: r.due.filter((d) => d.dueAt).length, files: r.files.length }
}

/** What differs between the live read and the read from the snapshot (empty: the same). */
export function compareReads(
  live: { tree: CourseTree; due: CourseDueItem[]; files: string[] },
  replay: { tree: CourseTree; due: CourseDueItem[]; files: string[] } | null,
  leftOut: ReadonlySet<string>
): string[] {
  if (!replay) return ['the snapshot does not give a course']
  const out: string[] = []
  const ids = (t: CourseTree): string => t.nodes.map((n) => `${n.id}<${n.parentId ?? ''}`).sort().join('|')
  if (ids(live.tree) !== ids(replay.tree)) out.push(`course tree: ${live.tree.nodes.length} nodes live, ${replay.tree.nodes.length} from the snapshot`)
  const dueKey = (d: CourseDueItem): string => `${d.id}@${d.dueAt ?? ''}:${d.done ?? ''}:${d.exempt ?? ''}`
  const liveDue = live.due.map(dueKey).sort().join('|')
  const replayDue = replay.due.map(dueKey).sort().join('|')
  if (liveDue !== replayDue) out.push(`due list: ${live.due.length} items live, ${replay.due.length} from the snapshot, dates or states differ`)
  const missing = live.files.filter((f) => !replay.files.includes(f) && !leftOut.has(f))
  if (missing.length) out.push(`${missing.length} file(s) read live are not in the snapshot`)
  return out
}

export async function snapshotPastCourse(p: {
  source: CourseSource
  course: { name: string; courseUrl: string }
  fetch: PortalFetch
  /** The app's document reader: only the text layer is read here, to look for private words. */
  readDocument: DocumentReader
  scrubber: Scrubber
  dir: string
  origin: string
  signal: AbortSignal
  onLog?: (level: 'info' | 'warn', msg: string) => void
}): Promise<PastCourseSnapshot | null> {
  const recorder = createSnapshotRecorder(p.dir, p.source.id, p.origin)
  // by address: a document linked from two places in the course is fetched twice, counted once
  const leftOutPrivate = new Set<string>()
  const leftOutTooLarge = new Set<string>()
  const notChecked = new Set<string>()
  const notFetched = new Set<string>()
  const leftOutUrls = new Set<string>()
  // a file's address can hold a name ("…/Ana Lee notes.pdf"): it is saved under the address the
  // scrubbed table of contents gives it, so the replay asks for what was saved
  const savedPath = (u: URL): string => p.scrubber.text(decodeSnapshotPath(u.pathname))
  const savedAddress = (u: URL): URL => {
    const clean = savedPath(u)
    if (clean === decodeSnapshotPath(u.pathname)) return u
    const out = new URL(u.toString())
    out.pathname = clean
    return out
  }
  const recording: PortalFetch = {
    async get(url: string, signal: AbortSignal): Promise<PortalFetchResult> {
      const res = await p.fetch.get(url, signal)
      let asked: URL
      try {
        asked = new URL(url, p.origin)
      } catch {
        return res
      }
      if (!res.bytes) {
        // saved as an empty body it would replay as a file that was read, and empty
        notFetched.add(savedPath(asked))
        log('warn', `not saved, no answer arrived (${res.error || `status ${res.status}`}): ${savedPath(asked).slice(-90)}`)
        return res
      }
      const bytes = res.bytes
      const scrubbed = p.scrubber.body(bytes, res.mime)
      if (scrubbed) {
        recorder.remember(savedAddress(asked), res.status, res.mime, scrubbed)
        return res
      }
      if (bytes.length > PAST_COURSE_MAX_FILE_BYTES) {
        leftOutTooLarge.add(asked.toString())
        leftOutUrls.add(asked.toString())
        return res
      }
      const doc = await p.readDocument(bytes, fileName(url) || res.mime, { signal, recognizeText: false }).catch(() => null)
      if (doc && p.scrubber.residue(doc.text) > 0) {
        leftOutPrivate.add(asked.toString())
        leftOutUrls.add(asked.toString())
        return res
      }
      if (!doc || (doc.quality !== 'text' && doc.quality !== 'empty') || (doc.imagePages ?? 0) > 0) notChecked.add(asked.toString())
      recorder.remember(savedAddress(asked), res.status, res.mime, bytes)
      return res
    }
  }
  const log = (level: 'info' | 'warn', msg: string): void => p.onLog?.(level, msg)
  const live = await readAll(p.source, p.course, { fetch: recording, readDocument: noText, signal: p.signal, onLog: log })
  if (!live) return null
  mkdirSync(p.dir, { recursive: true, mode: 0o700 })
  const saved = recorder.write()

  // a file left out on purpose is known by its address; the tree names it by node id
  const absolute = (u: string): string => {
    try {
      return new URL(u, p.origin).toString()
    } catch {
      return ''
    }
  }
  const fromSnapshot = createSnapshotPortalFetch(p.dir)
  const replay = await readAll(p.source, p.course, { fetch: fromSnapshot.fetch, readDocument: noText, signal: p.signal })
  const leftOut = live.tree.nodes.filter((n) => n.kind === 'file' && [n.url ?? '', ...(n.altUrls ?? [])].some((u) => leftOutUrls.has(absolute(u))))
  const differences = compareReads(live, replay, new Set(leftOut.map((n) => n.id)))
  // the snapshot's misses are paths; a left-out document may be asked for under any of its addresses
  const leftOutPaths = new Set(
    leftOut.flatMap((n) => [n.url ?? '', ...(n.altUrls ?? [])]).flatMap((u) => {
      const at = absolute(u)
      return at ? [savedPath(new URL(at))] : []
    })
  )
  const misses = fromSnapshot.misses().filter((m) => !leftOutPaths.has(m) && !notFetched.has(m))
  for (const m of misses.slice(0, 5)) log('info', `replay: no saved answer for ${p.scrubber.text(m).slice(-90)}`)
  const items = live.due
    .filter((d) => d.url && ITEM_TYPE[d.kind])
    .map((d) => ({
      id: d.id.replace(/[^A-Za-z0-9_-]/g, '_'),
      title: p.scrubber.text(d.title),
      url: d.url as string,
      itemType: ITEM_TYPE[d.kind],
      isDeliverable: false,
      ...(d.handIn ? { handIn: d.handIn } : {}),
      ...(d.handInFileTypes ? { handInFileTypes: d.handInFileTypes } : {}),
      ...(d.dueAt ? { dueAt: d.dueAt } : {})
    }))
  const result: PastCourseSnapshot = {
    course: p.course.name,
    dir: p.dir,
    saved,
    leftOutPrivate: leftOutPrivate.size,
    leftOutTooLarge: leftOutTooLarge.size,
    notChecked: notChecked.size,
    notFetched: notFetched.size,
    scrub: { ...p.scrubber.counts },
    live: summary(live),
    replay: { ...(replay ? summary(replay) : { nodes: 0, activities: 0, dated: 0, files: 0 }), same: differences.length === 0, differences, misses: misses.length },
    items
  }
  writeFileSync(join(p.dir, 'items.json'), JSON.stringify(items, null, 1), { mode: 0o600 })
  return result
}

/**
 * The page capture of a past course (`POST /bench/course` with `only: 'pages'`): opens one page
 * through the recording browser, which saves it, and closes it. Nothing on the page is clicked or
 * typed. 'signed-out' when the portal answered with its sign-in page (that page is not worth keeping).
 */
export async function savePageOnly(browser: GroundingBrowser, fromTab: BrowserTabTarget, url: string, signal: AbortSignal): Promise<'saved' | 'no-tab' | 'signed-out'> {
  const tab = await browser.open(fromTab, url, signal, 30_000)
  if (!tab) return 'no-tab'
  try {
    let scout: PortalScoutSnapshot | null = null
    try {
      scout = JSON.parse(await browser.read(tab, buildPortalScoutScript())) as PortalScoutSnapshot
    } catch {
      scout = null
    }
    return scout && isLoginWallSnapshot(scout) ? 'signed-out' : 'saved'
  } finally {
    await browser.close(tab).catch(() => undefined)
  }
}
