/**
 * Read-only check of the course readers against the practice courses of the LOCAL test beds
 * (docs/live-testing.md, "Practice courses"; seeded by canvas/seed-practice.py and
 * moodle/seed-practice.py from openly licensed textbooks).
 *
 *   PRACTICE_PLATFORM=canvas|moodle PRACTICE_COURSE=econ|soc npm run testbed:practice
 *
 * Same stand-in as the HIST 210 probes: a GET-only client carrying the invented test student's
 * access (Canvas: the student's token; Moodle: the test bed's one-time sign-in page), this instance
 * only. The reader takes the course as a tree and every readable item whole with the app's real
 * document reader (scanned handouts through OCR), and the probe compares what it found with what
 * the seed made. With PRACTICE_SNAPSHOT_DIR=<folder> every answer is also saved as a course
 * snapshot for an offline eval case. Nothing is written to the instance.
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { canvasCourseSource } from '../../../electron/services/autofill/portal/course/connectors/canvas'
import { moodleCourseSource } from '../../../electron/services/autofill/portal/course/connectors/moodle'
import type { CourseNode, CourseSourceContext, PortalFetch, PortalFetchResult } from '../../../electron/services/autofill/portal/course/course-source'
import { readDocument } from '../../../electron/services/autofill/portal/documents/document-reader'
import { shutdownTextRecognition } from '../../../electron/services/autofill/portal/documents/text-recognition'
import { createSnapshotRecorder } from '../../../electron/services/autofill/eval/snapshot-recorder'

const platform = process.env.PRACTICE_PLATFORM === 'moodle' ? 'moodle' : 'canvas'
const courseKey = process.env.PRACTICE_COURSE === 'soc' ? 'soc' : 'econ'
const DIR = platform === 'canvas' ? join(homedir(), 'canvas-lms-testbed') : join(homedir(), 'moodle-testbed')
const seeded = JSON.parse(readFileSync(join(DIR, 'practice-result.json'), 'utf8')) as { courses?: Record<string, { id: number; url: string }> } & Record<string, { id: number; url: string }>
const made = (seeded.courses ?? seeded)[courseKey]
const origin = new URL(made.url).origin
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) {
  console.error('This probe reads a LOCAL test instance only.')
  process.exit(2)
}
const source = platform === 'canvas' ? canvasCourseSource : moodleCourseSource
const name = courseKey === 'econ' ? 'ECON 101 Principles of Microeconomics' : 'SOC 201 Introduction to Sociology: Reading Seminar'

const requests: Array<{ path: string; status: number }> = []
const snapshot = createSnapshotRecorder(process.env.PRACTICE_SNAPSHOT_DIR || '', platform, origin)

const cookies = new Map<string, string>()
const keepCookies = (res: Response): void => {
  for (const line of res.headers.getSetCookie?.() ?? []) {
    const pair = line.split(';')[0]
    const eq = pair.indexOf('=')
    if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
  }
}
const cookieHeader = (): string => [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
const token = platform === 'canvas' ? readFileSync(join(DIR, `student-token${process.env.CANVAS_TESTBED_STUDENT ? `-${process.env.CANVAS_TESTBED_STUDENT}` : ''}.txt`), 'utf8').trim() : ''

async function getHere(url: string, signal?: AbortSignal): Promise<{ res: Response; finalUrl: string; leftSite?: string }> {
  if (platform === 'canvas') {
    const res = await fetch(url, { method: 'GET', headers: { Authorization: `Bearer ${token}` }, redirect: 'follow', signal })
    return { res, finalUrl: res.url }
  }
  let at = url
  for (let hop = 0; hop < 6; hop++) {
    const res = await fetch(at, { method: 'GET', headers: cookies.size ? { Cookie: cookieHeader() } : {}, redirect: 'manual', signal })
    keepCookies(res)
    const to = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (!to) return { res, finalUrl: at }
    const next = new URL(to, at)
    if (next.origin !== origin) return { res, finalUrl: next.href, leftSite: next.href }
    at = next.href
  }
  throw new Error('too many redirects')
}

async function signInMoodle(): Promise<boolean> {
  const key = readFileSync(join(DIR, 'login-key.txt'), 'utf8').trim()
  const { res, finalUrl } = await getHere(`${origin}/testbed-login.php?u=tstudent&k=${encodeURIComponent(key)}`)
  await res.arrayBuffer().catch(() => undefined)
  return res.ok && new URL(finalUrl).pathname.startsWith('/my')
}

const fetchAsStudent: PortalFetch = {
  async get(url: string, signal: AbortSignal): Promise<PortalFetchResult> {
    const u = new URL(url)
    if (u.origin !== origin) {
      requests.push({ path: `(other origin) ${u.host}`, status: 0 })
      return { ok: false, status: 0, mime: '', bytes: null, error: 'other origin refused by the probe' }
    }
    try {
      const { res, finalUrl, leftSite } = await getHere(url, signal)
      const bytes = Buffer.from(await res.arrayBuffer())
      const mime = (res.headers.get('content-type') || '').split(';')[0].trim()
      requests.push({ path: u.pathname, status: res.status })
      if (leftSite) return { ok: true, status: res.status, mime, bytes, finalUrl }
      snapshot.remember(u, res.status, mime, bytes)
      return { ok: res.ok, status: res.status, mime, bytes, finalUrl }
    } catch (e) {
      requests.push({ path: u.pathname, status: 0 })
      return { ok: false, status: 0, mime: '', bytes: null, error: e instanceof Error ? e.message : String(e) }
    }
  }
}

const results: Array<{ name: string; ok: boolean }> = []
function check(label: string, ok: unknown, detail = ''): void {
  results.push({ name: label, ok: Boolean(ok) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
}

async function main(): Promise<void> {
  if (platform === 'moodle') check('the test student is signed in (test-bed sign-in page, no password)', await signInMoodle())
  const logs: string[] = []
  const ctx: CourseSourceContext = { fetch: fetchAsStudent, readDocument, signal: new AbortController().signal, onLog: (level, msg) => logs.push(`${level}: ${msg}`) }
  const course = { name, courseUrl: made.url }
  check('the reader takes the course address', source.canServe(course.courseUrl))
  const started = Date.now()
  const tree = await source.listCourse(course, ctx)
  check('the course is read as a tree', Boolean(tree), tree ? `${tree.nodes.length} nodes in ${Date.now() - started} ms, ${requests.length} requests` : logs.slice(-3).join(' | '))
  if (!tree) return

  const byKind = new Map<string, CourseNode[]>()
  for (const n of tree.nodes) byKind.set(n.kind, [...(byKind.get(n.kind) ?? []), n])
  console.log(`      kinds: ${[...byKind.entries()].map(([k, v]) => `${k} ${v.length}`).join(', ')}`)
  const modules = tree.nodes.filter((n) => n.kind === 'module' && n.parentId === null)
  const weekly = modules.filter((m) => /^Week \d+/.test(m.title))
  check('twelve weekly modules, in order', weekly.length === 12 && weekly.every((m, i) => m.title.startsWith(`Week ${i + 1}:`)), `${weekly.length} weekly of ${modules.length} sections`)

  const readable = tree.nodes.filter((n) => n.readable && !n.hidden)
  const texts = new Map<string, string>()
  const failed: string[] = []
  for (const node of readable) {
    const item = await source.readItem(tree, node, ctx)
    const text = item?.doc?.text ?? ''
    if (!item || !text.trim()) failed.push(`${node.kind} “${node.title}”`)
    texts.set(node.id, text)
  }
  check('every readable item is read', failed.length === 0, failed.length ? `not read: ${failed.slice(0, 6).join(', ')}` : `${readable.length} items`)
  const readings = readable.filter((n) => /Chapter \d+:/.test(n.title) && !/scanned/i.test(n.title))
  const readingChars = readings.reduce((sum, n) => sum + (texts.get(n.id)?.length ?? 0), 0)
  check('the weekly chapter readings are read whole (300+ pages)', readings.length >= 12 && readingChars > 300 * 1500, `${readings.length} readings, ${readingChars} characters`)
  const scanned = readable.filter((n) => /scanned handout/i.test(n.title))
  const scannedChars = scanned.reduce((sum, n) => sum + (texts.get(n.id)?.length ?? 0), 0)
  check('the scanned handouts are read through OCR', scanned.length >= 3 && scannedChars > scanned.length * 1500, `${scanned.length} handouts, ${scannedChars} characters`)
  check('slide decks are read (.pptx and .pdf)', readable.filter((n) => /Slides \(PowerPoint\)/.test(n.title)).length >= 12 && readable.filter((n) => /Slides \(PDF\)/.test(n.title)).length >= 12)
  const syllabus = [...texts.entries()].find(([id]) => /syllabus/i.test(tree.nodes.find((n) => n.id === id)?.title ?? ''))?.[1] ?? ''
  check('the syllabus is read with an exam date', /Final exam: \w+day, \w+ \d+/.test(syllabus) || /Final exam[^.]*\w+day, \w+ \d+/.test(syllabus), `${syllabus.length} chars`)
  const allText = tree.nodes.filter((n) => !n.hidden).map((n) => n.description ?? '').join('\n')
  check('a discussion prompt is read', /classmate/i.test(allText) && tree.nodes.some((n) => /^Week 1 Discussion/.test(n.title)))
  const due = tree.nodes.filter((n) => n.dueAt)
  check('assignments, discussions and quizzes carry due dates', due.length >= 8, `${due.length} with a due date`)
  if (courseKey === 'econ') {
    check('the multi-part problem set is read', /\(a\)|<li>|opportunity cost/i.test(allText) && /Problem Set 3/.test(tree.nodes.map((n) => n.title).join('\n')))
    check('the practice exams (MIT OpenCourseWare) are in the course', tree.nodes.some((n) => /MIT 14\.01 Midterm Exam 2/.test(n.title)))
  } else {
    check('a paper has its rubric read', /Thesis/.test(allText) && /Arguable|arguable/.test(allText))
  }
  check('the timed one-attempt quiz is found', tree.nodes.some((n) => /timed, one attempt/i.test(n.title)))
  const bad = requests.filter((r) => r.status >= 400 || r.status === 0)
  check('every request was answered', bad.length === 0, bad.length ? bad.slice(0, 6).map((r) => `${r.status} ${r.path}`).join(' · ') : `${requests.length} requests, GET only`)
  if (logs.length) console.log(`      reader log: ${logs.slice(-6).join(' | ').slice(0, 600)}`)
}

main()
  .catch((e) => {
    console.error(e)
    results.push({ name: 'probe ran', ok: false })
  })
  .finally(async () => {
    await shutdownTextRecognition().catch(() => {})
    const kept = snapshot.write()
    if (kept) console.log(`      snapshot: ${kept} answers saved`)
    const failed = results.filter((r) => !r.ok)
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
    process.exit(failed.length ? 1 : 0)
  })
