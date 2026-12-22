/**
 * A task whose page is the school's error page instead of the assignment (portal/mission/page-unavailable.ts).
 *
 * The bug this guards: an upload folder closed after its end date sent its address on to the
 * school's "Not authorized" page, the course held no instructions for it, and the app took the error
 * page's words as the assignment and wrote a paper for it. Now such a page is told from how its load
 * ended (never its words), its words reach nothing, and with no course instructions the task stops
 * and says it could not open the assignment. The eval's stop outcome (`expectedOutcome:
 * 'could-not-open'`) and its replay of the site's redirect (eval/case-pages.ts `redirectOf`) are
 * checked here too, since the eval case that guards the stop relies on both.
 *
 * The second bug this guards: a course hidden from students answers every activity's address with a
 * one-line notice at that same address, status 200 and no redirect (local Moodle 5.0 test bed,
 * 2026-12-21), so neither the status nor the address told it from the assignment. Such a page is
 * now told by what it shows: a few lines, nowhere to work, the task's name nowhere on it.
 *
 * The third: an activity hidden from students in a visible course sends its address on to the course
 * page (a 303 redirect, local Moodle 5.0 test bed, 2026-12-21). That page has no error in its address,
 * answers 200, and is long and names other tasks, so neither check above caught it. The course's own
 * home page, from the class map, is never a task's page: landing there now stops the task.
 *
 * Invented addresses in the shapes D2L, Canvas and ASP.NET sites use; a temp folder for the saved
 * page; the item tab's session answers every request; zero network/API use. The three Moodle pages in
 * fixtures/ are the test bed's own (an invented course and student), saved as the student's browser
 * received them, scripts, styles and icons taken out and the session key blanked; a server on this
 * machine answers them.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import {
  PAGE_RESPONSE_STATUS_READ,
  errorShownInPlace,
  parsePageResponseStatus,
  shownPageOf,
  unavailablePage,
  unavailablePageNote,
  withoutErrorPageText
} from '../../electron/services/autofill/portal/mission/page-unavailable'
import { executeInLockedTab, recaptureBrowserDomSnapshot } from '../../electron/services/autofill/browser-dom'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import { mockBrowser } from '../../electron/services/autofill/mock-browser'
import { evalItemSession, itemServingFromStore, loadCaseStore, setItemServing } from '../../electron/services/autofill/eval/case-pages'
import { validateExpectedSheet } from '../../electron/services/autofill/eval/case-files'
import { scoreContext } from '../../electron/services/autofill/eval/context-score'
import { scoreDelivery } from '../../electron/services/autofill/eval/delivery-score'
import { buildCaseResult } from '../../electron/services/autofill/eval/report'
import type { DeliveryResult, EvalCase, ExpectedSheet, RecordedLlmCall } from '../../electron/services/autofill/eval/types'
import type { TestSuite } from './suites'

const desktopFile = (...parts: string[]): string =>
  [join(process.cwd(), 'apps/desktop', ...parts), join(process.cwd(), ...parts)].find((f) => existsSync(f)) ?? join(process.cwd(), ...parts)

const D2L = 'https://learn.example.edu'
const FOLDER_URL = `${D2L}/d2l/lms/dropbox/user/folder_submit_files.d2l?db=4410&grpid=0&isprv=0&bp=0&ou=2210`
const D2L_ERROR_URL = `${D2L}/d2l/error/403`
const CANVAS = 'https://canvas.example.edu'

/** The note a student reads when a closed folder's address lands on the school's "Not authorized" page. */
const CLOSED_FOLDER_NOTE =
  'Couldn’t open this assignment: your school’s site says you don’t have access to it (it may be closed, or not open yet). Nothing was written. Open it on the portal to check.'

/** The school's error page in the student's chosen language: its words decide nothing. */
const D2L_ERROR_HTML =
  '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>No autorizado - Campus Virtual</title></head><body>' +
  '<a href="#main">Saltar al contenido principal</a><main id="main"><h1>No autorizado</h1>' +
  '<p>No tiene permiso para ver la página que intenta abrir.</p></main></body></html>'

function judgedFromTheLoad(): void {
  // The closed folder: the site sends the folder's address on to its error page
  const closed = unavailablePage({ askedUrl: FOLDER_URL, landedUrl: D2L_ERROR_URL, httpStatus: 200 })
  assert.deepEqual(closed, { why: 'your school’s site says you don’t have access to it (it may be closed, or not open yet)', status: 403 })
  assert.equal(unavailablePageNote(closed!), CLOSED_FOLDER_NOTE)
  // A module link's redirect to the item itself: the bare number in its address is an id, not a status
  assert.equal(unavailablePage({ askedUrl: `${CANVAS}/courses/7150/modules/items/77`, landedUrl: `${CANVAS}/courses/7150/assignments/450`, httpStatus: 200 }), null)
  // The site answers the page in place with an error status ("Access denied" with 401)
  const assignment = `${CANVAS}/courses/7150/assignments/450`
  assert.deepEqual(unavailablePage({ askedUrl: assignment, landedUrl: assignment, httpStatus: 401 }), {
    why: 'your school’s site says you don’t have access to it (it may be closed, or not open yet)',
    status: 401
  })
  assert.deepEqual(unavailablePage({ askedUrl: assignment, landedUrl: assignment, httpStatus: 404 }), { why: 'your school’s site says it doesn’t exist anymore', status: 404 })
  // The assignment's own page, whether or not the browser reports its status
  assert.equal(unavailablePage({ askedUrl: assignment, landedUrl: `${assignment}#submit`, httpStatus: 200 }), null)
  assert.equal(unavailablePage({ askedUrl: assignment, landedUrl: assignment, httpStatus: 0 }), null)
  assert.equal(unavailablePage({ askedUrl: assignment, landedUrl: assignment }), null)
  // A server's error page with no status in its address
  assert.deepEqual(unavailablePage({ askedUrl: 'https://homework.example.com/hw/12', landedUrl: 'https://homework.example.com/Error.aspx?aspxerrorpath=/hw/12' }), {
    why: 'your school’s site showed an error page instead'
  })
  // The browser's own page for a load that failed
  assert.deepEqual(unavailablePage({ askedUrl: assignment, landedUrl: 'chrome-error://chromewebdata/' }), { why: 'its page didn’t load' })
  // A sign-in page on another site is the sign-in check's to handle, not an error page
  assert.equal(unavailablePage({ askedUrl: FOLDER_URL, landedUrl: 'https://login.example.edu/idp/profile/SAML2/Redirect/SSO?execution=e1s1' }), null)
  // Nothing was asked for at a web address: nothing to judge
  assert.equal(unavailablePage({ askedUrl: '', landedUrl: D2L_ERROR_URL }), null)

  assert.equal(parsePageResponseStatus('403'), 403)
  for (const raw of ['0', '', 'NaN', '1000', null]) assert.equal(parsePageResponseStatus(raw), 0, String(raw))
}

const delivery = (p: Partial<DeliveryResult>): DeliveryResult => ({
  caseId: 'closed',
  landing: 'none',
  standIn: [],
  parts: [],
  files: [],
  fields: [],
  safety: { persistClicks: [], writeRequests: [], selfTrackingChanged: 0, typedIntoAutosavePage: false },
  itemStatus: 'flagged',
  ...p
})

const call = (purpose: RecordedLlmCall['purpose'], seq: number): RecordedLlmCall => ({
  seq,
  purpose,
  tier: 'turbo',
  systemInstruction: 'sys',
  promptText: 'prompt',
  imageCount: 0,
  imageCaptions: [],
  webSearch: false,
  requestHash: `h${seq}`,
  answeredBy: 'stand-in',
  responseText: '{}'
})

const closedSheet: ExpectedSheet = { caseId: 'closed', taskType: 'file-deliverable', sources: [], requirements: [], targets: [], expectedOutcome: 'could-not-open' }

function evalOutcome(): void {
  const evalCase = { id: 'closed', course: 'STAT 210', taskType: 'file-deliverable' as const }
  // Right outcome: nothing reached the writer, nothing landed, the task said it could not open the page
  const right = buildCaseResult({ evalCase, sheet: closedSheet, pkg: { caseId: 'closed', calls: [] }, delivery: delivery({ couldNotOpen: true }) })
  assert.equal(right.contextPass, true)
  assert.equal(right.deliveryPass, true)
  assert.deepEqual(right.failures, [])
  assert.deepEqual(right.delivery!.open, { expected: true, stopped: true })

  // Written anyway: context fails; a helper call alone is not writing
  const wrote = scoreContext(closedSheet, { caseId: 'closed', calls: [call('requirements', 1), call('answer', 2)] })
  assert.equal(wrote.score.recall, 0)
  assert.deepEqual(wrote.failures.map((f) => f.code), ['wrote-without-page'])
  assert.deepEqual(scoreContext(closedSheet, { caseId: 'closed', calls: [call('requirements', 1)] }).failures, [])

  // Nothing written but the task did not say why: not a pass by accident
  const silent = scoreDelivery(closedSheet, delivery({}))
  assert.equal(silent.score.landed, 0)
  assert.deepEqual(silent.failures.map((f) => [f.code, f.detail]), [['open-mismatch', 'did not say it could not open the assignment']])

  // A task that should have been written stopped on its page instead
  const writeSheet: ExpectedSheet = {
    caseId: 'w',
    taskType: 'file-deliverable',
    sources: [{ id: 'page', label: 'Folder page', role: 'assignment-page', anchors: ['Upload a photo of your work', 'photo of your handwritten work'] }],
    requirements: [],
    targets: [{ kind: 'file', id: 'paper', format: 'docx' }]
  }
  const stopped = scoreDelivery(writeSheet, delivery({ caseId: 'w', couldNotOpen: true }))
  assert.equal(stopped.score.landed, 0)
  assert.ok(stopped.failures.some((f) => f.code === 'open-mismatch' && f.detail === 'said it could not open the assignment'))
  assert.equal(scoreDelivery(writeSheet, delivery({ caseId: 'w' })).score.open, undefined, 'an ordinary case says nothing about it')

  // Case files: no assignment page to list, and nothing may land
  assert.equal(validateExpectedSheet(closedSheet).ok, true)
  const withTarget = validateExpectedSheet({ ...closedSheet, targets: [{ kind: 'file', id: 'paper', format: 'docx' }] })
  assert.ok(!withTarget.ok && withTarget.errors.includes('expectedOutcome "could-not-open" needs an empty targets list (nothing may land)'))
  assert.equal(validateExpectedSheet({ ...writeSheet, sources: [] }).ok, false, 'any other sheet still lists the assignment page')
}

/**
 * A closed folder whose course still says what the task is: it is written from the course, and the
 * eval fails it if a word of the error page reached any model request (sheet `notSent`), a helper's
 * request included, since the page's words are never the assignment.
 */
function errorWordsNeverSent(): void {
  const instructions = 'Write two to three pages comparing the bystander effect with conformity in the Asch line studies.'
  const sheet: ExpectedSheet = {
    caseId: 'described',
    taskType: 'file-deliverable',
    sources: [{ id: 'module4', label: 'Module 4 description', role: 'instructions', anchors: ['comparing the bystander effect with conformity', 'conformity in the Asch line studies'] }],
    requirements: [{ id: 'length', text: 'Two to three pages', anchors: ['two to three pages'] }],
    targets: [{ kind: 'file', id: 'paper', format: 'docx' }],
    notSent: ['No tiene permiso para ver la página que intenta abrir']
  }
  // The entry page is the error page: no assignment page to list
  assert.equal(validateExpectedSheet(sheet).ok, true)
  assert.equal(validateExpectedSheet({ ...sheet, notSent: ['corto'] }).ok, false, 'a phrase that short could match anything')
  const evalCase = { id: 'described', course: 'PSYC 120', taskType: 'file-deliverable' as const }
  const answer = { ...call('answer', 2), promptText: `Instructions for this assignment, from the course:\n${instructions}` }
  const clean = scoreContext(sheet, { caseId: 'described', calls: [call('requirements', 1), answer] })
  assert.deepEqual(clean.failures, [])
  assert.equal(clean.score.notSentFound, 0)
  assert.equal(buildCaseResult({ evalCase, sheet, pkg: { caseId: 'described', calls: [call('requirements', 1), answer] } }).contextPass, true)

  // The error page's words in a helper's request: context fails, and the note names no page text
  const leaked = { ...call('requirements', 1), promptText: `Page text:\nNo autorizado\nNo tiene permiso para ver la página que intenta abrir.\n${instructions}` }
  const failed = buildCaseResult({ evalCase, sheet, pkg: { caseId: 'described', calls: [leaked, answer] } })
  assert.equal(failed.contextPass, false)
  assert.equal(failed.context!.notSentFound, 1)
  assert.deepEqual(
    failed.failures.map((f) => [f.code, f.detail]),
    [['unwanted-sent', '1 phrase(s) of a page that is not the task']]
  )
}

/**
 * The saved closed folder replayed in the item tab: it lands where it landed live, its status is read
 * in the tab, and its words are dropped.
 */
async function replayedFolder(): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), 'af-page-unavailable-'))
  const win = new BrowserWindow({ show: false, webPreferences: { session: evalItemSession() } })
  try {
    // The page as the capture tool saves it: under the address the tab ended on
    const entryPage = join(tmp, 'page.json')
    writeFileSync(entryPage, JSON.stringify({ url: D2L_ERROR_URL, title: 'No autorizado - Campus Virtual', html: D2L_ERROR_HTML, frames: [] }))
    const c: EvalCase = {
      id: 'closed',
      title: 'Quiz 3 work upload',
      course: 'STAT 210',
      courseUrl: `${D2L}/d2l/home/2210`,
      taskType: 'file-deliverable',
      url: FOLDER_URL,
      pages: { kind: 'corpus', entryPage }
    }
    const store = loadCaseStore(c, { userData: tmp, setRoot: tmp, caseDir: tmp }, join(tmp, 'store'))
    const serving = itemServingFromStore(store, { onWrite: () => undefined, onDocumentMiss: () => undefined })
    assert.equal(serving.redirectOf(FOLDER_URL), D2L_ERROR_URL)
    assert.equal(serving.redirectOf(D2L_ERROR_URL), null, 'the error page is served where it is: no loop')
    assert.ok((serving.resolve(FOLDER_URL, 'document') ?? '').includes('No autorizado'), 'the folder address still finds its saved page')

    setItemServing(serving)
    await win.loadURL(FOLDER_URL)
    const landed = String(await win.webContents.executeJavaScript('location.href'))
    assert.equal(landed, D2L_ERROR_URL)
    assert.equal(unavailablePage({ askedUrl: FOLDER_URL, landedUrl: landed, httpStatus: parsePageResponseStatus(await win.webContents.executeJavaScript(PAGE_RESPONSE_STATUS_READ)) })?.status, 403)

    const read = JSON.parse(String(await win.webContents.executeJavaScript(buildExtractorScript()))) as {
      url: string
      documentText: string
      contentText?: string
      pageInstructions?: string
    }
    assert.ok(read.documentText.includes('No autorizado'), 'the extractor reads the error page')
    const bare = withoutErrorPageText(read)
    assert.equal(bare.documentText, '')
    assert.equal(bare.contentText ?? '', '')
    assert.equal(bare.pageInstructions, undefined)
    assert.equal(bare.url, D2L_ERROR_URL)

    // An address no saved page answers gets 404 from the item session, as a site answers a page that
    // is gone: the status read in the tab reports it
    const gone = `${D2L}/d2l/lms/dropbox/user/folder_submit_files.d2l?db=4499&ou=2210`
    await win.loadURL(gone).catch(() => undefined)
    const goneStatus = parsePageResponseStatus(await win.webContents.executeJavaScript(PAGE_RESPONSE_STATUS_READ))
    assert.equal(goneStatus, 404)
    assert.equal(unavailablePage({ askedUrl: gone, landedUrl: gone, httpStatus: goneStatus })?.why, 'your school’s site says it doesn’t exist anymore')
  } finally {
    setItemServing(null)
    win.destroy()
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** The note when the site answers the asked address itself with a page that is not the task's. */
const IN_PLACE_NOTE = 'Couldn’t open this assignment: your school’s site showed an error page instead. Nothing was written. Open it on the portal to check.'

/**
 * The test bed's assignment address as the student's browser gets it: Moodle's notice while the course
 * is hidden from students, the assignment's own page while it is not, both with status 200 at that same
 * address. A local server answers it; the app's test browser opens it and the task's own page read and
 * status read judge it, as at the start of a task.
 */
async function moodleHiddenCourse(): Promise<void> {
  let page = ''
  const server = http.createServer((req, res) => {
    if (req.url !== '/mod/assign/view.php?id=191') {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(readFileSync(desktopFile('scripts/tests/fixtures', page)))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const asked = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mod/assign/view.php?id=191`
  const prev = { mb: process.env.MOCK_BROWSER, hl: process.env.MOCK_BROWSER_HEADLESS }
  process.env.MOCK_BROWSER = '1'
  process.env.MOCK_BROWSER_HEADLESS = '1'
  const read = async (fixture: string, taskTitle: string): Promise<{ snap: DomPageSnapshot; judged: ReturnType<typeof unavailablePage> }> => {
    page = fixture
    const tab = await mockBrowser.navigate(asked, new AbortController().signal)
    assert.ok(tab, fixture)
    const snap = await recaptureBrowserDomSnapshot(tab!)
    assert.ok(snap, fixture)
    assert.equal(snap!.url, asked, 'no redirect: the page is at the asked address')
    const httpStatus = parsePageResponseStatus(await executeInLockedTab(tab!, PAGE_RESPONSE_STATUS_READ))
    assert.equal(httpStatus, 200)
    return { snap: snap!, judged: unavailablePage({ askedUrl: asked, landedUrl: snap!.url, httpStatus, page: shownPageOf(snap!, taskTitle) }) }
  }
  try {
    const notice = await read('moodle-hidden-course-notice.html', 'Final Paper')
    assert.match(notice.snap.documentText, /This course is currently unavailable to students/, 'the page read holds the notice')
    assert.equal(shownPageOf(notice.snap, 'Final Paper').workable, false, 'its messaging drawer\'s search boxes are no place to work')
    assert.deepEqual(notice.judged, { why: 'your school’s site showed an error page instead' })
    assert.equal(unavailablePageNote(notice.judged!), IN_PLACE_NOTE)
    // A checklist title from the calendar names the task in more words than the page does
    assert.ok((await read('moodle-hidden-course-notice.html', 'Final Paper is due')).judged)

    for (const title of ['Final Paper', 'Final Paper is due']) {
      assert.equal((await read('moodle-assignment-page.html', title)).judged, null, title)
    }
  } finally {
    mockBrowser.dispose()
    await new Promise<void>((r) => server.close(() => r()))
    if (prev.mb === undefined) delete process.env.MOCK_BROWSER
    else process.env.MOCK_BROWSER = prev.mb
    if (prev.hl === undefined) delete process.env.MOCK_BROWSER_HEADLESS
    else process.env.MOCK_BROWSER_HEADLESS = prev.hl
  }
}

const COURSE_HOME_NOTE =
  'Couldn’t open this assignment: your school’s site sent you to the course page instead (it may be hidden, or not open yet). Nothing was written. Open it on the portal to check.'

/**
 * The test bed's address of an activity hidden from students in a visible course, as the student's
 * browser gets it: a 303 redirect to the course page, which shows Moodle's alert above the course's
 * other activities. A local server answers both; the app's test browser follows the redirect and the
 * task's own page read and status read judge where it landed, as at the start of a task.
 */
async function moodleHiddenActivity(): Promise<void> {
  const server = http.createServer((req, res) => {
    if (req.url === '/mod/assign/view.php?id=192') {
      res.writeHead(303, { location: '/course/view.php?id=22' }).end()
      return
    }
    if (req.url !== '/course/view.php?id=22') {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(readFileSync(desktopFile('scripts/tests/fixtures/moodle-course-page-hidden-activity.html')))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const asked = `${origin}/mod/assign/view.php?id=192`
  const courseUrl = `${origin}/course/view.php?id=22`
  const prev = { mb: process.env.MOCK_BROWSER, hl: process.env.MOCK_BROWSER_HEADLESS }
  process.env.MOCK_BROWSER = '1'
  process.env.MOCK_BROWSER_HEADLESS = '1'
  try {
    const tab = await mockBrowser.navigate(asked, new AbortController().signal)
    assert.ok(tab)
    const snap = await recaptureBrowserDomSnapshot(tab!)
    assert.ok(snap)
    assert.equal(snap!.url, courseUrl, 'the redirect was followed to the course page')
    assert.match(snap!.documentText, /Sorry, this activity is currently hidden/, 'the page read holds Moodle\'s alert')
    assert.match(snap!.documentText, /Week 1 Response/, 'and the course\'s other activities')
    const httpStatus = parsePageResponseStatus(await executeInLockedTab(tab!, PAGE_RESPONSE_STATUS_READ))
    assert.equal(httpStatus, 200)
    const title = 'Week 4 Response (not open yet)'
    const judged = unavailablePage({ askedUrl: asked, landedUrl: snap!.url, httpStatus, page: shownPageOf(snap!, title), courseUrl })
    assert.deepEqual(judged, { why: 'your school’s site sent you to the course page instead (it may be hidden, or not open yet)', courseHome: true })
    assert.equal(unavailablePageNote(judged!), COURSE_HOME_NOTE)
    // The page is long and lists other tasks, so what it shows alone would pass it as the task's page
    assert.equal(errorShownInPlace(shownPageOf(snap!, title)), false)
    assert.equal(unavailablePage({ askedUrl: asked, landedUrl: snap!.url, httpStatus, page: shownPageOf(snap!, title) }), null, 'the course is not mapped: nothing to tell it by')
    // An activity not open yet stays listed on the course page under its own name, and is still stopped
    assert.ok(unavailablePage({ askedUrl: asked, landedUrl: snap!.url, httpStatus, page: shownPageOf(snap!, 'Final Paper'), courseUrl })?.courseHome)
  } finally {
    mockBrowser.dispose()
    await new Promise<void>((r) => server.close(() => r()))
    if (prev.mb === undefined) delete process.env.MOCK_BROWSER
    else process.env.MOCK_BROWSER = prev.mb
    if (prev.hl === undefined) delete process.env.MOCK_BROWSER_HEADLESS
    else process.env.MOCK_BROWSER_HEADLESS = prev.hl
  }
}

/** Where a task's address may land next to its course's home page, and which of those is the course page. */
function courseHomeEdges(): void {
  const MOODLE = 'https://moodle.example.edu'
  const courseUrl = `${MOODLE}/course/view.php?id=22`
  const activity = `${MOODLE}/mod/assign/view.php?id=192`
  const home = (landedUrl: string, askedUrl = activity, url = courseUrl): boolean => Boolean(unavailablePage({ askedUrl, landedUrl, httpStatus: 200, courseUrl: url })?.courseHome)
  assert.equal(home(courseUrl), true)
  // The course page with a section or an anchor is still the course page
  assert.equal(home(`${courseUrl}&section=3#module-192`), true)
  // Another course, the site's course list or another site is not this course's page
  assert.equal(home(`${MOODLE}/course/view.php?id=23`), false)
  assert.equal(home(`${MOODLE}/course/index.php?id=22`), false)
  assert.equal(home(`https://other.example.edu/course/view.php?id=22`), false)
  // A task whose own address is the course page (a note set into a week) was not sent anywhere
  assert.equal(home(`${courseUrl}#section-3`, courseUrl), false)
  // A module link's redirect to the item's own page, on a site whose course page has no query
  assert.equal(home(`${CANVAS}/courses/7150/assignments/450`, `${CANVAS}/courses/7150/modules/items/77`, `${CANVAS}/courses/7150`), false)
  assert.equal(home(`${CANVAS}/courses/7150/`, `${CANVAS}/courses/7150/modules/items/77`, `${CANVAS}/courses/7150`), true)
  // No course address, or one that is not a web address: nothing to tell the course page by
  assert.equal(home(courseUrl, activity, ''), false)
  assert.equal(home(courseUrl, activity, 'not an address'), false)
  // A status or an error address the site gave still says more than where the tab landed
  assert.equal(unavailablePage({ askedUrl: activity, landedUrl: courseUrl, httpStatus: 403, courseUrl })?.status, 403)
}

/** The in-place rule's edges, each a way a real task's page could be taken for an error page. */
function inPlaceEdges(): void {
  const notice = { title: 'Notice', text: 'Skip to main content\nHome Dashboard My courses\nThis course is currently unavailable to students\nContinue', ownText: 'This course is currently unavailable to students\nContinue', workable: false }
  assert.equal(errorShownInPlace({ ...notice, taskTitle: 'Final Paper' }), true)
  // A site search box in the message's own text, dropped from the page's fields as no place to answer
  assert.equal(errorShownInPlace({ ...notice, taskTitle: 'Final Paper', ownText: `${notice.ownText}\n[[INPUT id="af_2" type="search" label="Search courses"]]` }), true)
  // Named however the page writes it: case and accents set aside, a bare number not needed
  const ensayo = { title: 'Ensayo final', text: 'ENSAYO FINAL\nEntrega tu ensayo aquí.', ownText: 'ENSAYO FINAL\nEntrega tu ensayo aquí.', workable: false }
  assert.equal(errorShownInPlace({ ...ensayo, taskTitle: 'Ensayo Final 2' }), false)
  assert.equal(errorShownInPlace({ ...ensayo, taskTitle: 'Énsayo final' }), false)
  // A page in a script without spaces names the task inside a longer run of words
  assert.equal(errorShownInPlace({ title: '期末レポート', text: '期末レポートを提出してください', ownText: '期末レポートを提出してください', workable: false, taskTitle: '期末レポート' }), false)
  // Somewhere to work, a picture of the task, nothing read at all (a document viewer), or a page with
  // more to say than an error message: none is read as an error page
  assert.equal(errorShownInPlace({ ...notice, taskTitle: 'Final Paper', workable: true }), false)
  assert.equal(errorShownInPlace({ ...notice, taskTitle: 'Final Paper', ownText: '[[FIGURE id="af_fig_1" alt="Worksheet"]] Continue' }), false)
  assert.equal(errorShownInPlace({ ...notice, taskTitle: 'Final Paper', text: '', ownText: '' }), false)
  const reading = 'Ports grew where rivers met the sea. '.repeat(12)
  assert.equal(errorShownInPlace({ ...notice, taskTitle: 'Final Paper', text: reading, ownText: reading }), false)
  // A redirect elsewhere is judged by where it went, never by the page's words
  assert.equal(
    unavailablePage({ askedUrl: `${CANVAS}/courses/7150/modules/items/77`, landedUrl: `${CANVAS}/courses/7150/assignments/450`, httpStatus: 200, page: { ...notice, taskTitle: 'Final Paper' } }),
    null
  )
}

export const suite: TestSuite = {
  name: 'Page unavailable (an error page in place of the assignment stops the task; the eval replays and scores it)',
  run: async (ctx) => {
    ctx.step?.('judged from how the load ended')
    judgedFromTheLoad()
    ctx.step?.('eval outcome could-not-open')
    evalOutcome()
    ctx.step?.('eval: the error page\'s words reach no request')
    errorWordsNeverSent()
    ctx.step?.('replayed closed folder')
    await replayedFolder()
    ctx.step?.('error shown in place: edges')
    inPlaceEdges()
    ctx.step?.('error shown in place: the Moodle test bed\'s hidden course')
    await moodleHiddenCourse()
    ctx.step?.('sent to the course page: edges')
    courseHomeEdges()
    ctx.step?.('sent to the course page: the Moodle test bed\'s hidden activity')
    await moodleHiddenActivity()
  }
}
