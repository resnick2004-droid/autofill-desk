/**
 * Read-only check of the Moodle course reader against the LOCAL open-source Moodle test bed
 * (docs/live-testing.md, "Moodle test bed"; seeded by seed.py with an invented course).
 *
 * The reader is given a GET-only client that carries the invented test student's session (the
 * stand-in for the signed-in tab: the same pages, the same answers; the tab itself is checked in
 * the app). The session starts from the test bed's own sign-in page and its one-time key, which is
 * never printed. The probe reads the course as a tree and every readable item whole, with the app's
 * real document reader, and compares what it found with what the seed made. GET only; localhost
 * only; nothing is written to Moodle (reading a page as the student is seen by Moodle as a view).
 *
 *   npm run testbed:moodle            (from the repo root, after the test bed is up and seeded)
 *
 * With MOODLE_TESTBED_SNAPSHOT_DIR=<folder> every answer the reader got is also saved there as a
 * course snapshot (electron/services/autofill/eval/snapshot-recorder.ts): the saved course an offline eval case reads
 * instead of the network. The course is invented, so nothing in it is private.
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { moodleCourseSource } from '../../../electron/services/autofill/portal/course/connectors/moodle'
import type { CourseNode, CourseSourceContext, PortalFetch, PortalFetchResult } from '../../../electron/services/autofill/portal/course/course-source'
import { readDocument } from '../../../electron/services/autofill/portal/documents/document-reader'
import { shutdownTextRecognition } from '../../../electron/services/autofill/portal/documents/text-recognition'
import { createSnapshotRecorder } from '../../../electron/services/autofill/eval/snapshot-recorder'

const DIR = process.env.MOODLE_TESTBED_DIR || join(homedir(), 'moodle-testbed')
const WHO = process.env.MOODLE_TESTBED_STUDENT || 'tstudent'
const seeded = JSON.parse(readFileSync(join(DIR, 'seed-result.json'), 'utf8')) as {
  course: { id: number; url: string }
  assignments: Record<string, number>
  forum: number
  quiz: number
  quizDone?: number
}
const origin = new URL(seeded.course.url).origin
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) {
  console.error('This probe reads a LOCAL test instance only.')
  process.exit(2)
}

const requests: Array<{ path: string; status: number; mime: string; bytes: number; query: string[] }> = []
const snapshot = createSnapshotRecorder(process.env.MOODLE_TESTBED_SNAPSHOT_DIR || '', 'moodle', origin)

/** The test student's session cookies (this instance only). */
const cookies = new Map<string, string>()
function keepCookies(res: Response): void {
  for (const line of res.headers.getSetCookie?.() ?? []) {
    const pair = line.split(';')[0]
    const eq = pair.indexOf('=')
    if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
  }
}
const cookieHeader = (): string => [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ')

/** One GET on this instance, following its own redirects by hand so the session travels with each. */
async function getHere(url: string, signal?: AbortSignal): Promise<{ res: Response; finalUrl: string; leftSite?: string }> {
  let at = url
  for (let hop = 0; hop < 6; hop++) {
    const res = await fetch(at, { method: 'GET', headers: cookies.size ? { Cookie: cookieHeader() } : {}, redirect: 'manual', signal })
    keepCookies(res)
    const to = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (!to) return { res, finalUrl: at }
    const next = new URL(to, at)
    // Another site is never fetched: the reader is told where the page pointed
    if (next.origin !== origin) return { res, finalUrl: next.href, leftSite: next.href }
    at = next.href
  }
  throw new Error('too many redirects')
}

async function signIn(): Promise<boolean> {
  const key = readFileSync(join(DIR, 'login-key.txt'), 'utf8').trim()
  const { res, finalUrl } = await getHere(`${origin}/testbed-login.php?u=${encodeURIComponent(WHO)}&k=${encodeURIComponent(key)}`)
  await res.arrayBuffer().catch(() => undefined)
  return res.ok && new URL(finalUrl).pathname.startsWith('/my')
}

/** GET only, this instance only, as the test student. */
const fetchAsStudent: PortalFetch = {
  async get(url: string, signal: AbortSignal): Promise<PortalFetchResult> {
    const u = new URL(url)
    const query = [...u.searchParams.keys()]
    if (u.origin !== origin) {
      requests.push({ path: `(other origin) ${u.host}`, status: 0, mime: '', bytes: 0, query })
      return { ok: false, status: 0, mime: '', bytes: null, error: 'other origin refused by the probe' }
    }
    try {
      const { res, finalUrl, leftSite } = await getHere(url, signal)
      const bytes = Buffer.from(await res.arrayBuffer())
      const mime = (res.headers.get('content-type') || '').split(';')[0].trim()
      requests.push({ path: u.pathname, status: res.status, mime, bytes: bytes.length, query })
      if (leftSite) return { ok: true, status: res.status, mime, bytes, finalUrl }
      snapshot.remember(u, res.status, mime, bytes)
      return { ok: res.ok, status: res.status, mime, bytes, finalUrl }
    } catch (e) {
      requests.push({ path: u.pathname, status: 0, mime: '', bytes: 0, query })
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
  check('the test student is signed in (test-bed sign-in page, no password)', await signIn())
  const logs: string[] = []
  const ctx: CourseSourceContext = {
    fetch: fetchAsStudent,
    readDocument,
    signal: new AbortController().signal,
    onLog: (level, msg) => logs.push(`${level}: ${msg}`)
  }
  const course = { name: 'HIST 210 Maritime Trade', courseUrl: seeded.course.url }
  check('the reader takes the course address', moodleCourseSource.canServe(course.courseUrl))

  const started = Date.now()
  const tree = await moodleCourseSource.listCourse(course, ctx)
  check('the course is read as a tree', Boolean(tree), tree ? `${tree.nodes.length} nodes in ${Date.now() - started} ms, ${requests.length} requests` : logs.slice(-3).join(' | '))
  if (!tree) return

  const byKind = new Map<string, CourseNode[]>()
  for (const n of tree.nodes) byKind.set(n.kind, [...(byKind.get(n.kind) ?? []), n])
  console.log(`      kinds: ${[...byKind.entries()].map(([k, v]) => `${k} ${v.length}`).join(', ')}`)
  const titled = (re: RegExp): CourseNode[] => tree.nodes.filter((n) => re.test(n.title))
  const top = tree.nodes.filter((n) => n.kind === 'module' && n.parentId === null)

  check('the sections are there, in order', ['Week 1: Ports', 'Week 2: Ships', 'Final paper'].every((t, i) => top[i + 1]?.title === t), top.map((m) => m.title).join(' · '))
  check('an assignment hidden from students is not shown', titled(/Week 4 Response/).every((n) => n.hidden), `${titled(/Week 4 Response/).length} node(s)`)
  const week1 = top.find((m) => m.title === 'Week 1: Ports')
  check('a note set into the week travels with the week', /one line of it you do not believe/.test(week1?.description ?? ''))
  const folder = titled(/^Week 2 Extras$/)[0]
  const folderFiles = folder ? tree.nodes.filter((n) => n.parentId === folder.id) : []
  check('a folder lists its two files', folderFiles.length === 2, folderFiles.map((n) => n.title).join(' · '))

  const notes = titled(/^Week 1 Reading Notes$/)[0]
  const response = titled(/^Week 1 Response$/)[0]
  const paper = titled(/^Final Paper$/)[0]
  const discussion = titled(/What does a ledger hide/)[0]
  const quiz = titled(/^Week 2 Quiz: Ships$/)[0]
  check('assignments carry a due date', Boolean(response?.dueAt && paper?.dueAt), `response ${response?.dueAt ?? 'none'} · paper ${paper?.dueAt ?? 'none'}`)
  check('the discussion and the quiz carry a due date', Boolean(discussion?.dueAt && quiz?.dueAt), `discussion ${discussion?.dueAt ?? 'none'} · quiz ${quiz?.dueAt ?? 'none'}`)
  const order = [notes, response, discussion, quiz, paper].map((n) => (n?.dueAt ? Date.parse(n.dueAt) : NaN))
  check('the dates are the seeded ones, to the minute', order.every((t, i) => Number.isFinite(t) && (i === 0 || t > order[i - 1])) && order.every((t) => new Date(t).getUTCMinutes() === 59), order.map((t) => (Number.isFinite(t) ? new Date(t).toISOString().slice(5, 16) : 'none')).join(' < '))
  check('an assignment sits in its week', Boolean(week1 && response && response.parentId === week1.id), response ? `parent ${tree.nodes.find((n) => n.id === response.parentId)?.title ?? response.parentId}` : 'not found')
  const link = titled(/map of the Saltmere coast/)[0]
  check('an outside link carries the outside address', link?.kind === 'link' && /^https:\/\/example\.com\/?$/.test(link.url ?? ''), `${link?.kind ?? 'none'} ${link?.url ? new URL(link.url).host : ''}`)

  // Every readable node, whole, with the app's real document reader
  const readable = tree.nodes.filter((n) => n.readable && !n.hidden)
  const texts = new Map<string, string>()
  const failed: string[] = []
  for (const node of readable) {
    const item = await moodleCourseSource.readItem(tree, node, ctx)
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
  const notesPage = textOf(/Week 1 Lecture Notes/)
  check('a page body is read, and only the page', /Berths and waiting time/i.test(notesPage) && !/Log out|Contact site support/i.test(notesPage), `${notesPage.length} chars`)
  check('the syllabus is read with its format rules', /double\s+spaced/i.test(textOf(/syllabus/i)), `${textOf(/syllabus/i).length} chars`)
  check('a file inside a folder is read', /narrow Dutch cargo ship/i.test(textOf(/Glossary of Ship Terms/)), `${textOf(/Glossary of Ship Terms/).length} chars`)
  // An activity's own words (instructions, rubric, prompt) travel on its node, not as a document
  const allText = tree.nodes.filter((n) => !n.hidden).map((n) => n.description ?? '').join('\n')
  check('the assignment’s own instructions are read', /why did waiting time matter more than distance/i.test(allText))
  check('the paper’s rubric is read', /Use of both readings/i.test(allText) && /Clear and defended/i.test(allText))
  check('a document the instructions link is found', Boolean(paper?.descriptionLinks?.length), (paper?.descriptionLinks ?? []).map((l) => new URL(l.href, origin).pathname).join(' · '))
  check('the discussion prompt is read, not the classmate’s post', /name one\s+thing the Saltmere ledger hides/i.test(discussion?.description ?? '') && !/Court records of smuggling/i.test(discussion?.description ?? ''))
  // …and what was posted there is the forum's own content, read from the discussion's page
  const posts = textOf(/What does a ledger hide/)
  check('a forum’s posts are read from its discussions', discussion?.readable === true && /Court records of smuggling trials/i.test(posts) && /Night landings/i.test(posts), `${posts.length} chars`)
  check('the quiz description is read', /Five questions on Lindqvist/i.test(quiz?.description ?? ''))

  // What is due, with the student's own state where Moodle shows it
  const due = moodleCourseSource.listDue ? await moodleCourseSource.listDue(course, ctx, tree) : null
  const row = (re: RegExp) => due?.find((d) => re.test(d.title))
  console.log(`      due items: ${(due ?? []).map((d) => `${d.title}${d.done ? ' [done]' : ''}${d.canSubmit === true ? ' [open]' : d.canSubmit === false ? ' [closed]' : ''}${d.handIn ? ` [${d.handIn.join('+')}]` : ''}`).join(' · ')}`)
  check('the due list has the open work', Boolean(row(/^Week 1 Response$/) && row(/^Final Paper$/) && row(/ledger hide/) && row(/^Week 2 Quiz/)))
  check('work already handed in is marked done', row(/Week 0 Check-in/)?.done === true, `done: ${String(row(/Week 0 Check-in/)?.done)}`)
  check('overdue work not handed in is listed as not done and still taken', Boolean(row(/Week 1 Reading Notes/)) && row(/Week 1 Reading Notes/)?.done !== true && row(/Week 1 Reading Notes/)?.canSubmit === true)
  check('a finished quiz is marked done', row(/^Week 1 Quiz: Ports$/)?.done === true, `done: ${String(row(/^Week 1 Quiz: Ports$/)?.done)}`)
  check('a quiz never started is not done and still taken', row(/^Week 2 Quiz/)?.done !== true && row(/^Week 2 Quiz/)?.canSubmit === true)
  check('nothing hidden is on the due list', !(due ?? []).some((d) => /Week 4 Response/.test(d.title) && !d.hidden))

  const risky = requests.filter((r) => /startattempt|attempt\.php|editsubmission/i.test(r.path) || r.query.some((k) => /^(sesskey|action)$/i.test(k)))
  check('no request could start, save or send anything', risky.length === 0, risky.length ? risky.slice(0, 4).map((r) => r.path).join(' · ') : 'no attempt, hand-in form, action or session key in any address')
  const bad = requests.filter((r) => r.status >= 400 || r.status === 0)
  check('every request was answered', bad.length === 0, bad.length ? bad.slice(0, 6).map((r) => `${r.status} ${r.path}`).join(' · ') : `${requests.length} requests, GET only`)
  if (logs.length) console.log(`      reader log: ${logs.slice(-6).join(' | ').slice(0, 700)}`)
}

main()
  .catch((e) => {
    console.error(e)
    results.push({ name: 'probe ran', ok: false, detail: String(e) })
  })
  .finally(async () => {
    await shutdownTextRecognition().catch(() => {})
    const kept = snapshot.write()
    if (kept) console.log(`      snapshot: ${kept} answers saved`)
    const failed = results.filter((r) => !r.ok)
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
    process.exit(failed.length ? 1 : 0)
  })
