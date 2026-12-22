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
 * Invented addresses in the shapes D2L, Canvas and ASP.NET sites use; a temp folder for the saved
 * page; the item tab's session answers every request; zero network/API use.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import {
  PAGE_RESPONSE_STATUS_READ,
  parsePageResponseStatus,
  unavailablePage,
  unavailablePageNote,
  withoutErrorPageText
} from '../../electron/services/autofill/portal/mission/page-unavailable'
import { evalItemSession, itemServingFromStore, loadCaseStore, setItemServing } from '../../electron/services/autofill/eval/case-pages'
import { validateExpectedSheet } from '../../electron/services/autofill/eval/case-files'
import { scoreContext } from '../../electron/services/autofill/eval/context-score'
import { scoreDelivery } from '../../electron/services/autofill/eval/delivery-score'
import { buildCaseResult } from '../../electron/services/autofill/eval/report'
import type { DeliveryResult, EvalCase, ExpectedSheet, RecordedLlmCall } from '../../electron/services/autofill/eval/types'
import type { TestSuite } from './suites'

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
  }
}
