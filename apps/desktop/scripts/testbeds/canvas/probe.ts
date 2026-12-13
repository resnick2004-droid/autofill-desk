/**
 * Read-only check of the Canvas course reader against the LOCAL open-source Canvas test bed
 * (docs/live-testing.md, "Canvas test bed"; seeded by seed.py with an invented course).
 *
 * The reader is given a GET-only client that carries the test student's access token (the stand-in
 * for the signed-in tab: same API, same answers; the tab itself is checked in the app). It reads the
 * course as a tree and every readable item whole, with the app's real document reader, and compares
 * what it found with what the seed made. GET only; localhost only; nothing is written to Canvas.
 *
 *   npm run testbed:canvas            (from the repo root, after the test bed is up and seeded)
 *
 * With CANVAS_TESTBED_SNAPSHOT_DIR=<folder> every answer the reader got is also saved there as a
 * course snapshot (eval/course-snapshot-fetch.ts `CourseSnapshotManifest`): the saved course an
 * offline eval case reads instead of the network. The course is invented, so nothing in it is
 * private.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { canvasCourseSource } from '../../../electron/services/autofill/portal/course/connectors/canvas'
import type { CourseNode, CourseSourceContext, PortalFetch, PortalFetchResult } from '../../../electron/services/autofill/portal/course/course-source'
import { readDocument } from '../../../electron/services/autofill/portal/documents/document-reader'
import { shutdownTextRecognition } from '../../../electron/services/autofill/portal/documents/text-recognition'

const DIR = process.env.CANVAS_TESTBED_DIR || join(homedir(), 'canvas-lms-testbed')
const seeded = JSON.parse(readFileSync(join(DIR, 'seed-result.json'), 'utf8')) as {
  base: string
  course: { id: number; url: string }
  assignments: Record<string, number>
  discussion: number
  quiz: number
}
const token = readFileSync(join(DIR, 'student-token.txt'), 'utf8').trim()
const origin = new URL(seeded.base).origin
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) {
  console.error('This probe reads a LOCAL test instance only.')
  process.exit(2)
}

const requests: Array<{ path: string; status: number; mime: string; bytes: number }> = []

/** Snapshot mode: every answered request, as asked (decoded path, its query, the body). */
const SNAPSHOT_DIR = process.env.CANVAS_TESTBED_SNAPSHOT_DIR || ''
const saved: Array<{ path: string; query: Record<string, string>; mime: string; status: number; body: Buffer }> = []
function remember(u: URL, status: number, mime: string, body: Buffer): void {
  if (!SNAPSHOT_DIR) return
  const query: Record<string, string> = {}
  u.searchParams.forEach((v, k) => {
    query[k] = v
  })
  const path = decodeURIComponent(u.pathname)
  if (!saved.some((x) => x.path === path && JSON.stringify(x.query) === JSON.stringify(query))) saved.push({ path, query, mime, status, body })
}

/**
 * Writes what was remembered as a snapshot folder. One path asked with several queries (the pages
 * of a list) gets one entry per query, told apart by the parameters whose values differ; a path
 * asked once is matched by its path alone.
 */
function writeSnapshot(): void {
  if (!SNAPSHOT_DIR || !saved.length) return
  mkdirSync(SNAPSHOT_DIR, { recursive: true })
  const byPath = new Map<string, typeof saved>()
  for (const r of saved) byPath.set(r.path, [...(byPath.get(r.path) ?? []), r])
  const ext = (mime: string): string => (/json/.test(mime) ? 'json' : /html/.test(mime) ? 'html' : /pdf/.test(mime) ? 'pdf' : /wordprocessingml/.test(mime) ? 'docx' : /presentationml/.test(mime) ? 'pptx' : 'bin')
  const responses: Array<{ path: string; query?: Record<string, string>; file: string; mime: string; status?: number }> = []
  let n = 0
  for (const [path, group] of byPath) {
    const keys = new Set<string>()
    for (const r of group) for (const k of Object.keys(r.query)) keys.add(k)
    const differing = [...keys].filter((k) => new Set(group.map((r) => r.query[k] ?? '')).size > 1)
    for (const r of group) {
      const file = `r${String(++n).padStart(3, '0')}.${ext(r.mime)}`
      writeFileSync(join(SNAPSHOT_DIR, file), r.body)
      const query = Object.fromEntries(differing.filter((k) => r.query[k] !== undefined).map((k) => [k, r.query[k]]))
      responses.push({ path, ...(group.length > 1 && Object.keys(query).length ? { query } : {}), file, mime: r.mime, ...(r.status !== 200 ? { status: r.status } : {}) })
    }
  }
  writeFileSync(join(SNAPSHOT_DIR, 'snapshot.json'), JSON.stringify({ version: 1, sourceId: 'canvas', origin, responses }, null, 2))
  console.log(`      snapshot: ${responses.length} answers saved`)
}

/** GET only, this instance only, as the test student. */
const fetchAsStudent: PortalFetch = {
  async get(url: string, signal: AbortSignal): Promise<PortalFetchResult> {
    const u = new URL(url)
    if (u.origin !== origin) {
      requests.push({ path: `(other origin) ${u.host}`, status: 0, mime: '', bytes: 0 })
      return { ok: false, status: 0, mime: '', bytes: null, error: 'other origin refused by the probe' }
    }
    try {
      const res = await fetch(url, { method: 'GET', headers: { Authorization: `Bearer ${token}` }, redirect: 'follow', signal })
      const bytes = Buffer.from(await res.arrayBuffer())
      const mime = (res.headers.get('content-type') || '').split(';')[0].trim()
      requests.push({ path: u.pathname + (u.search ? '?…' : ''), status: res.status, mime, bytes: bytes.length })
      remember(u, res.status, mime, bytes)
      return { ok: res.ok, status: res.status, mime, bytes, finalUrl: res.url }
    } catch (e) {
      requests.push({ path: u.pathname, status: 0, mime: '', bytes: 0 })
      return { ok: false, status: 0, mime: '', bytes: null, error: e instanceof Error ? e.message : String(e) }
    }
  }
}

const results: Array<{ name: string; ok: boolean; detail: string }> = []
function check(name: string, ok: unknown, detail = ''): void {
  results.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

async function main(): Promise<void> {
  const logs: string[] = []
  const ctx: CourseSourceContext = {
    fetch: fetchAsStudent,
    readDocument,
    signal: new AbortController().signal,
    onLog: (level, msg) => logs.push(`${level}: ${msg}`)
  }
  const course = { name: 'HIST 210 Maritime Trade', courseUrl: seeded.course.url }
  check('the reader takes the course address', canvasCourseSource.canServe(course.courseUrl))

  const started = Date.now()
  const tree = await canvasCourseSource.listCourse(course, ctx)
  check('the course is read as a tree', Boolean(tree), tree ? `${tree.nodes.length} nodes in ${Date.now() - started} ms, ${requests.length} requests` : logs.slice(-3).join(' | '))
  if (!tree) return

  const byKind = new Map<string, CourseNode[]>()
  for (const n of tree.nodes) byKind.set(n.kind, [...(byKind.get(n.kind) ?? []), n])
  const kinds = [...byKind.entries()].map(([k, v]) => `${k} ${v.length}`).join(', ')
  console.log(`      kinds: ${kinds}`)
  const titled = (re: RegExp): CourseNode[] => tree.nodes.filter((n) => re.test(n.title))
  const modules = byKind.get('module') ?? []

  check('the published modules are there, in order', ['Start Here', 'Week 1: Ports', 'Week 2: Ships', 'Week 3: Final Paper', 'Archive: Extra Glossary'].every((t, i) => modules[i]?.title === t), modules.map((m) => m.title).join(' · '))
  check('a module that is not published is not shown to the student', !modules.some((m) => /not open yet/i.test(m.title)) && titled(/Week 4 Response/).every((n) => n.hidden))
  const archive = modules.find((m) => m.title.startsWith('Archive'))
  const archiveItems = archive ? tree.nodes.filter((n) => n.parentId === archive.id) : []
  check('a module with more than ten items has all twelve', archiveItems.length === 12, `${archiveItems.length} items`)
  const glossary = titled(/^Glossary \d\d$/)
  check('pages outside the modules are listed past the first ten', glossary.length === 10 && titled(/How to Read a Ledger/).length >= 1, `${glossary.length} glossary pages`)

  const response = titled(/^Week 1 Response$/)[0]
  const paper = titled(/^Final Paper$/)[0]
  const discussion = titled(/What does a ledger hide/)[0]
  const quiz = titled(/^Week 2 Quiz: Ships$/)[0]
  check('assignments carry a due date', Boolean(response?.dueAt && paper?.dueAt), `response ${response?.dueAt ?? 'none'} · paper ${paper?.dueAt ?? 'none'}`)
  check('the discussion and the quiz carry a due date', Boolean(discussion?.dueAt && quiz?.dueAt), `discussion ${discussion?.dueAt ?? 'none'} · quiz ${quiz?.dueAt ?? 'none'}`)
  const week1 = modules.find((m) => m.title === 'Week 1: Ports')
  check('an assignment sits in its week', Boolean(week1 && response && response.parentId === week1.id), response ? `parent ${tree.nodes.find((n) => n.id === response.parentId)?.title ?? response.parentId}` : 'not found')

  // Every readable node, whole, with the app's real document reader
  const readable = tree.nodes.filter((n) => n.readable && !n.hidden)
  const texts = new Map<string, string>()
  const failed: string[] = []
  for (const node of readable) {
    const item = await canvasCourseSource.readItem(tree, node, ctx)
    const text = item?.doc?.text ?? ''
    if (!item || !text.trim()) failed.push(`${node.kind} “${node.title}”`)
    texts.set(node.id, text)
  }
  check('every readable item is read', failed.length === 0, failed.length ? `not read: ${failed.slice(0, 6).join(', ')}` : `${readable.length} items`)
  const textOf = (re: RegExp): string => {
    const n = tree.nodes.find((x) => re.test(x.title) && texts.get(x.id))
    return n ? texts.get(n.id) ?? '' : ''
  }
  check('a PDF reading is read whole', /night landings on the north beach/i.test(textOf(/Harbor Ledger/)), `${textOf(/Harbor Ledger/).length} chars`)
  check('a Word reading is read whole', /eighteen hands/i.test(textOf(/Hulls and Hands/)), `${textOf(/Hulls and Hands/).length} chars`)
  check('a slide deck is read', /convoys or treaties/i.test(textOf(/Week 2 Slides/)), `${textOf(/Week 2 Slides/).length} chars`)
  check('a page body is read', /Berths and waiting time/i.test(textOf(/Week 1 Lecture Notes/)))
  check('the syllabus is read with its format rules', /double\s+spaced/i.test(textOf(/syllabus/i)), `${textOf(/syllabus/i).length} chars`)
  // An activity's own words (instructions, rubric, prompt) travel on its node, not as a document
  const allText = tree.nodes.filter((n) => !n.hidden).map((n) => n.description ?? '').join('\n')
  check('the assignment’s own instructions are read', /why did waiting time matter more than distance/i.test(allText))
  check('the paper’s rubric is read', /Use of both readings/i.test(allText) && /Clear and defended/i.test(allText))
  check('a document the instructions link is found', Boolean(paper?.descriptionLinks?.length), (paper?.descriptionLinks ?? []).map((l) => new URL(l.href, origin).pathname).join(' · '))
  check('nothing hidden leaks its words', !tree.nodes.some((n) => n.hidden && /Opens later/.test(n.description ?? '')) || tree.nodes.filter((n) => /Week 4 Response/.test(n.title)).every((n) => n.hidden))
  check('the discussion prompt is read', /name one\s+thing the Saltmere ledger hides/i.test(allText))
  check('the quiz description is read and no attempt is started', /Five questions on Lindqvist/i.test(allText) && !requests.some((r) => /submissions|take/i.test(r.path)))

  // What is due, with the student's own state where Canvas gives it
  if (canvasCourseSource.listDue) {
    const due = await canvasCourseSource.listDue(course, ctx, tree)
    const row = (re: RegExp) => due?.find((d) => re.test(d.title))
    console.log(`      due items: ${(due ?? []).map((d) => `${d.title}${d.done ? ' [done]' : ''}${d.hidden ? ' [hidden]' : ''}`).join(' · ')}`)
    check('the due list has the open work', Boolean(row(/^Week 1 Response$/) && row(/^Final Paper$/) && row(/ledger hide/) && row(/^Week 2 Quiz/)))
    check('work already handed in is marked done', row(/Week 0 Check-in/)?.done === true, `done: ${String(row(/Week 0 Check-in/)?.done)}`)
    check('overdue work not handed in is still listed as not done', Boolean(row(/Week 1 Reading Notes/)) && row(/Week 1 Reading Notes/)?.done !== true)
  } else {
    check('the reader gives the student’s own state of each item (listDue)', false, 'the Canvas reader has no listDue: due dates come from the tree, done / not done is unknown')
  }

  const methods = 'GET only'
  const bad = requests.filter((r) => r.status >= 400 || r.status === 0)
  check('every request was answered', bad.length === 0, bad.length ? bad.slice(0, 6).map((r) => `${r.status} ${r.path}`).join(' · ') : `${requests.length} requests, ${methods}`)
  if (logs.length) console.log(`      reader log: ${logs.slice(-6).join(' | ').slice(0, 600)}`)
}

main()
  .catch((e) => {
    console.error(e)
    results.push({ name: 'probe ran', ok: false, detail: String(e) })
  })
  .finally(async () => {
    await shutdownTextRecognition().catch(() => {})
    writeSnapshot()
    const failed = results.filter((r) => !r.ok)
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
    process.exit(failed.length ? 1 : 0)
  })
