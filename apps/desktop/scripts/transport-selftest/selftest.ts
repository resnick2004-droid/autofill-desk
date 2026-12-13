/**
 * Self-test of the app's own browser transport (roadmap A4), inside Electron, on local pages only.
 * Drives the REAL owned transport through the routing layer (browser/transport.ts) the app uses.
 * Run with `npm run test:transport` (scripts/transport-selftest/run.cjs starts it twice on a
 * throwaway profile under the OS temp folder: phase 1, then phase 2 after a restart). Never the app's
 * data folder, never an outside site. Not part of `npm run test:autofill` (needs a real Electron).
 *
 * Covers the transport spike's checks (scripts/spike/transport-spike.cjs) plus: a script result over
 * 32 MB arrives whole; a page drawn in a never-shown window has its full text; a tool launch out of a
 * frame of another origin (an empty window, then the form) becomes a new app tab, found by
 * clickAndFollowNewTab and by listing; a session fetch of a local JSON address and of a 5 MB file;
 * a leave-page prompt and a busy page are reported through the frozen-tab path, never answered.
 *
 * A4 part 2 (at the end of phase 1): a local "portal" that sends a signed-out visitor to a local
 * "identity provider" on another origin with a password field is decided signed out; after the TEST
 * posts that local page's form (invented values, its own page) the portal sets a session cookie and
 * is decided signed in; a sweep-style start opens a tab, not shown, at the portal address; a
 * connector-style GET reads through the session with the cookie and no tab; a confirm() is shown,
 * stays unanswered until the test calls the status bar's own handler, and the page then sees that answer.
 */
import { app, BrowserWindow, webContents } from 'electron'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import * as routed from '../../electron/services/autofill/browser/transport'
import {
  configureOwnedTransport,
  executeInOwnedFrames,
  getOwnedPortalSession,
  listOwnedDownloads,
  onOwnedPageDialog,
  ownedTabHasDialog,
  readOwnedAccessibilityRoles
} from '../../electron/services/autofill/browser/transport-owned'
import { PageDialogBlockedError } from '../../electron/services/autofill/browser/page-dialog'
import type { BrowserTabTarget } from '../../electron/services/autofill/browser/types'
import { createSessionPortalFetch } from '../../electron/services/autofill/portal/course/portal-fetch-session'
import { createStudentPopupAnswerHandler } from '../../electron/ipc/page-popup-ipc'
import {
  checkPortalSignIn,
  chooseAppBrowserStartTab,
  SIGN_IN_TO_CONTINUE
} from '../../electron/services/autofill/browser/app-browser-start'
import { createAppBrowserStartHost } from '../../electron/services/autofill/browser/app-browser-start-host'
import { createPagePopupRelay } from '../../electron/services/autofill/browser/page-popup-relay'
import { onOwnedPageDialogClosed } from '../../electron/services/autofill/browser/transport-owned'
import { portalFetchForTab } from '../../electron/services/autofill/portal/course/course-context'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import { buildTabFieldsScript, parseTabFieldsReport } from '../../electron/services/autofill/browser/tab-fields'

const args = process.argv.slice(2)
const value = (name: string): string | undefined => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const PROFILE = value('--profile')
const PHASE = value('--phase') === '2' ? 2 : 1
if (!PROFILE) {
  console.error('usage: --profile <throwaway folder under the OS temp folder> --phase 1|2')
  process.exit(2)
}
app.setPath('userData', PROFILE)

const results: Array<{ name: string; ok: boolean }> = []
function check(name: string, ok: unknown, detail = ''): void {
  results.push({ name, ok: Boolean(ok) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const live = (): AbortSignal => new AbortController().signal

type Route = (req: http.IncomingMessage, res: http.ServerResponse, u: URL) => void
function localSite(host: string, routes: Record<string, Route>): Promise<{ server: http.Server; origin: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1')
      const h = routes[u.pathname]
      if (!h) {
        res.writeHead(404, { 'content-type': 'text/html' })
        res.end('<p>not found</p>')
        return
      }
      h(req, res, u)
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://${host}:${(server.address() as AddressInfo).port}` }))
  })
}
const html =
  (body: string, title = 'Local test page'): Route =>
  (_q, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`)
  }
const FILLER = '<p>This local page stands in for a course page. It carries enough text to count as drawn.</p>'

function wcOf(t: BrowserTabTarget): Electron.WebContents | undefined {
  return webContents.fromId(Number(t.tabId)) ?? undefined
}
function winOf(t: BrowserTabTarget): BrowserWindow | null {
  return BrowserWindow.fromId(Number(t.windowId))
}
function destroy(t: BrowserTabTarget | null | undefined): void {
  if (!t) return
  const w = winOf(t)
  if (w && !w.isDestroyed()) w.destroy()
}
async function open(url: string): Promise<BrowserTabTarget> {
  const t = await routed.openNewBrowserTab(ANCHOR, url, live(), 14_000)
  if (!t) throw new Error(`could not open ${url}`)
  return t
}
/** The base tab the app opens new tabs from (any app tab target works as the base). */
const ANCHOR: BrowserTabTarget = { appName: 'AutoFill Desk', engine: 'app', windowId: '0', tabId: '0', url: '', title: '' }

async function phase1(A: string, B: string): Promise<void> {
  routed.setActiveBrowserTransport('app-browser')
  configureOwnedTransport({ keepCookiesEveryMs: 400, downloadDir: join(PROFILE!, 'downloads') })
  const dialogs: Array<{ type: string; tabId: string }> = []
  onOwnedPageDialog((d) => dialogs.push({ type: d.type, tabId: d.target.tabId }))

  // 1. read a page by script; shadow roots
  const form = await open(`${A}/form`)
  check('a new tab is an app tab', form.engine === 'app' && form.appName === 'AutoFill Desk' && /\/form$/.test(form.url), `${form.engine} ${form.appName}`)
  const counts = JSON.parse(
    await routed.executeInLockedTab(
      form,
      `(function(){var n=0,all=document.querySelectorAll('*');for(var i=0;i<all.length;i++){if(all[i].shadowRoot)n++}return JSON.stringify({inputs:document.querySelectorAll('input,textarea,select').length,shadow:n})})()`
    )
  ) as { inputs: number; shadow: number }
  check('read a page by script', counts.inputs === 3 && counts.shadow === 1, JSON.stringify(counts))
  check('the window was never shown', winOf(form)?.isVisible() === false)

  // 2. the accessibility tree tells an answer box from a search box, a tick box and a button
  const ax = await readOwnedAccessibilityRoles(form)
  const roles = ax?.byRole || {}
  check('accessibility tree by role', roles.textbox >= 2 && roles.searchbox === 1 && roles.checkbox === 1 && roles.button >= 1, JSON.stringify({ textbox: roles.textbox, searchbox: roles.searchbox, checkbox: roles.checkbox, button: roles.button }))

  // 3. a script result over 32 MB arrives whole (the AppleScript route stops at 32 MB)
  const bigLen = 34 * 1024 * 1024
  const big = await routed.executeInLockedTab(form, `'a'.repeat(${bigLen}) + 'END'`)
  check('a script result over 32 MB arrives whole', big.length === bigLen + 3 && big.endsWith('END'), `${big.length} chars`)

  // 4. a page drawn in a never-shown window has its full text (timer, next frame, seen-on-screen)
  const drawn = await open(`${A}/drawn`)
  await sleep(600)
  const drawnText = await routed.executeInLockedTab(drawn, `document.body.innerText`)
  const vis = await routed.executeInLockedTab(drawn, `document.visibilityState`)
  check(
    'a page drawn in a never-shown window has its full text',
    winOf(drawn)?.isVisible() === false && /Drawn by a timer/.test(drawnText) && /Drawn on the next frame/.test(drawnText) && /Drawn when seen/.test(drawnText),
    `visibility ${vis}; ${['timer', 'next frame', 'when seen'].filter((w) => drawnText.includes(`Drawn ${w === 'timer' ? 'by a timer' : w === 'next frame' ? 'on the next frame' : 'when seen'}`)).join(', ') || 'nothing drawn'}`
  )
  destroy(drawn)

  // 5. a page pop-up arrives as an event, is reported through the frozen-tab path and never answered
  const d0 = dialogs.length
  const confirmTab = await open(`${A}/confirm`)
  for (let i = 0; i < 20 && dialogs.length === d0; i++) await sleep(100)
  const seen = dialogs.slice(d0).find((d) => d.type === 'confirm' && d.tabId === confirmTab.tabId)
  check('page pop-up arrives as an event', Boolean(seen), seen ? `type ${seen.type}` : 'no event')
  const t5 = Date.now()
  let blocked: unknown = null
  await routed.executeInLockedTab(confirmTab, `document.getElementById('s').textContent`).catch((e) => (blocked = e))
  check('a call to the tab fails fast as a frozen tab (PageDialogBlockedError)', blocked instanceof PageDialogBlockedError && Date.now() - t5 < 2000, `${Date.now() - t5} ms`)
  // other windows keep working while it is open
  const other = await open(`${A}/form`)
  const otherInputs = await routed.executeInLockedTab(other, `String(document.querySelectorAll('input,textarea,select').length)`)
  check('other windows keep working while a pop-up is open', otherInputs === '3', otherInputs)
  destroy(other)
  await sleep(1200)
  check('the pop-up is never answered by the transport', ownedTabHasDialog(confirmTab))
  destroy(confirmTab)

  // 6. leave-page prompt: navigating reports a frozen tab and the page is kept
  const leave = await open(`${A}/leave`)
  const lwc = wcOf(leave)!
  await routed.executeInLockedTab(leave, `(function(){var t=document.querySelector('textarea');t.focus();return 'ok'})()`)
  // a real key press gives the page the user activation a leave-page prompt needs
  lwc.sendInputEvent({ type: 'keyDown', keyCode: 'a' })
  lwc.sendInputEvent({ type: 'char', keyCode: 'a' })
  lwc.sendInputEvent({ type: 'keyUp', keyCode: 'a' })
  await sleep(150)
  let leaveErr: unknown = null
  const navLeave = await routed.navigateBrowserTabAndWait(leave, `${A}/form`, live(), 8000).catch((e) => {
    leaveErr = e
    return null
  })
  check(
    'leave-page prompt is reported and the page is kept',
    navLeave === null && leaveErr instanceof PageDialogBlockedError && /\/leave$/.test(lwc.getURL()),
    `error ${leaveErr instanceof PageDialogBlockedError}, still on the page ${/\/leave$/.test(lwc.getURL())}`
  )
  destroy(leave)

  // 7. text the app filled and the student hasn't sent: never navigated away (a new tab instead, or skip)
  const draft = await open(`${A}/draft`)
  await routed.executeInLockedTab(draft, `(function(){var t=document.querySelector('textarea');t.value='typed by the app';t.setAttribute('data-af-written','1');return 'ok'})()`)
  const skipped = await routed.navigateBrowserTabAndWait(draft, `${A}/form`, live(), 8000, 'skip')
  const fresh = await routed.navigateBrowserTabAndWait(draft, `${A}/form`, live(), 8000, 'new-tab')
  check(
    'a tab holding the app’s unsent text is never navigated away',
    skipped === null && fresh !== null && fresh.tabId !== draft.tabId && /\/form$/.test(fresh.url) && /\/draft$/.test(wcOf(draft)!.getURL()),
    `skip → ${skipped === null ? 'null' : 'navigated'}, new-tab → ${fresh ? (fresh.tabId !== draft.tabId ? 'another tab' : 'same tab') : 'null'}`
  )
  destroy(fresh)
  destroy(draft)

  // 8. a frame of another origin is read directly; an outside tool in a frame keeps its own cookie
  const framed = await open(`${A}/framed`)
  await routed.navigateBrowserTabAndWait(framed, `${A}/framed`, live(), 8000)
  await sleep(300)
  const frames = await executeInOwnedFrames(
    framed,
    `JSON.stringify({text:(document.body&&document.body.innerText||'').length,inputs:document.querySelectorAll('input').length,had:(document.getElementById('had')||{}).textContent||''})`
  )
  const fr = frames.find((f) => !f.top)
  const frInfo = fr && fr.result ? (JSON.parse(fr.result) as { text: number; inputs: number; had: string }) : null
  const otherOrigin = Boolean(fr && new URL(fr.url).host !== new URL(A).host)
  check('frame of another origin is read directly', otherOrigin && frInfo && frInfo.text > 20 && frInfo.inputs === 1, frInfo ? `text ${frInfo.text} chars, inputs ${frInfo.inputs}` : 'no frame')
  check('an outside tool in a frame keeps its own cookie', frInfo?.had === 'cookie-back', frInfo?.had || '')
  destroy(framed)

  // 9. a page's new window opens as a new app tab in the same session (clickAndFollowNewTab),
  //    not shown while its opener isn't
  await routed.navigateBrowserTabAndWait(form, `${A}/setcookie`, live(), 8000)
  const opens = await open(`${A}/opens`)
  const followed = await routed.clickAndFollowNewTab(opens, 'E1', live())
  const childText = followed.openedNewTab ? await routed.executeInLockedTab(followed.target, `document.getElementById('c').textContent`) : ''
  check(
    'a new-window link opens a second app tab in the same session',
    followed.ok && followed.openedNewTab && followed.target.engine === 'app' && /\/hascookie$/.test(followed.target.url) && childText === 'yes',
    `opened ${followed.openedNewTab}, cookie seen ${childText}`
  )
  check('a child window is not shown while its opener is not', followed.openedNewTab && winOf(followed.target)?.isVisible() === false)
  destroy(followed.target)
  // a window to another scheme is refused
  const before = (await routed.listBrowserWindowTabs('AutoFill Desk', 'app')).length
  await routed.executeInLockedTab(opens, `(function(){document.getElementById('bad').click();return 'ok'})()`)
  await sleep(800)
  const after = (await routed.listBrowserWindowTabs('AutoFill Desk', 'app')).length
  check('a new window to a non-web scheme is refused', after === before, `${before} → ${after} tabs`)
  destroy(opens)

  // 10. a tool launch out of a frame of another origin: an empty window first, then the form
  const launchBefore = new Set((await routed.listBrowserWindowTabs('AutoFill Desk', 'app')).map((t) => t.tabId))
  const launcher = await open(`${A}/launcher`)
  let landed: BrowserTabTarget | undefined
  for (let i = 0; i < 30 && !landed; i++) {
    await sleep(150)
    landed = (await routed.listBrowserWindowTabs('AutoFill Desk', 'app')).find((t) => !launchBefore.has(t.tabId) && /\/landed/.test(t.url))
  }
  check('a tool launch out of a frame opens its own app tab (found by listing)', Boolean(landed), landed ? new URL(landed.url).pathname : 'no tab')
  destroy(landed)
  destroy(launcher)
  // the same launch started by a click: clickAndFollowNewTab follows it
  const clickLaunch = await open(`${A}/click-launch`)
  const viaClick = await routed.clickAndFollowNewTab(clickLaunch, 'E2', live())
  check(
    'a tool launch out of a frame is followed by clickAndFollowNewTab',
    viaClick.ok && viaClick.openedNewTab && /\/landed/.test(viaClick.target.url),
    viaClick.openedNewTab ? new URL(viaClick.target.url).pathname : `opened ${viaClick.openedNewTab}`
  )
  destroy(viaClick.openedNewTab ? viaClick.target : null)
  destroy(clickLaunch)

  // 11. a 5 MB file download goes straight to disk
  const d1 = listOwnedDownloads().length
  const dl = await open(`${A}/dl`)
  await routed.executeInLockedTab(dl, `(function(){document.getElementById('d').click();return 'ok'})()`)
  let rec = listOwnedDownloads()[d1]
  for (let i = 0; i < 60 && !(rec && rec.state !== 'started'); i++) {
    await sleep(100)
    rec = listOwnedDownloads()[d1]
  }
  check('a 5 MB file downloads directly', rec && rec.state === 'completed' && rec.bytes === 5 * 1024 * 1024 && rec.path.startsWith(PROFILE!), rec ? `${rec.bytes} bytes, ${rec.state}` : 'no download')
  destroy(dl)

  // 12. session fetch (no tab): a local JSON address with the session's cookie, and a 5 MB file
  const pf = createSessionPortalFetch({ origin: A })
  const me = await pf.get(`${A}/api/me?x=1`, live())
  const meBody = me.bytes ? (JSON.parse(me.bytes.toString('utf8')) as { signedIn?: boolean }) : {}
  check('session fetch of a local JSON address (with the session’s cookie)', me.ok && me.mime === 'application/json' && meBody.signedIn === true && me.finalUrl === `${A}/api/me`, `status ${me.status}, signed in ${meBody.signedIn}`)
  const file = await pf.get(`${A}/file`, live())
  const fileOk = Boolean(file.ok && file.bytes && file.bytes.length === 5 * 1024 * 1024 && file.bytes[0] === 7 && file.bytes[file.bytes.length - 1] === 7)
  check('session fetch of a 5 MB file', fileOk, `${file.bytes?.length ?? 0} bytes`)
  const elsewhere = await pf.get(`${B}/tool`, live())
  check('session fetch refuses another site', !elsewhere.ok && elsewhere.error === 'other site')

  // 13. calls that name no tab follow the setting: the app tab used last
  const active = await routed.detectActiveBrowserTab()
  check('with the app browser selected, the active tab is an app tab', active?.engine === 'app', active ? new URL(active.url).pathname : 'none')
  const scout = await routed.captureExternalPortalScout()
  check('a scout with no tab reads the active app tab', Boolean(scout && scout.target.engine === 'app' && scout.scout.url), scout ? new URL(scout.scout.url).pathname : 'none')

  // 14. the sign-in window takes https only (never opened here: no visible window in a test)
  check('the sign-in window refuses a non-https address', routed.openPortalSignInWindow(`${A}/form`) === null)

  // 15. a tab put in front reports itself visible
  const front = await open(`${A}/form`)
  const v = await routed.bringBrowserTabToFront(front)
  const pageVis = await routed.executeInLockedTab(front, 'document.visibilityState')
  check('bringBrowserTabToFront shows the window and reports visible', v === 'visible' && pageVis === 'visible', `${v}, page says ${pageVis}`)
  destroy(front)

  // 15b. the dev harness's readers (read only): the tab's picture, and the answer fields the app sees
  await devHarnessTabReaders(A, form)

  // 16. closeBrowserTab closes a tab the app opened
  const temp = await open(`${A}/form`)
  await routed.closeBrowserTab(temp)
  await sleep(100)
  check('closeBrowserTab closes an app tab', !(await routed.listBrowserWindowTabs('AutoFill Desk', 'app')).some((t) => t.tabId === temp.tabId))

  // 17. a page that stops answering (busy script): the 15 s time-out maps onto the frozen-tab path
  const busy = await open(`${A}/form`)
  await routed.executeInLockedTab(busy, `(function(){setTimeout(function(){for(;;){}},20);return 'ok'})()`)
  await sleep(100)
  const t17 = Date.now()
  let busyErr: unknown = null
  await routed.executeInLockedTab(busy, '1').catch((e) => (busyErr = e))
  const took = Date.now() - t17
  const t17b = Date.now()
  let againErr: unknown = null
  await routed.executeInLockedTab(busy, '1').catch((e) => (againErr = e))
  check(
    'a script time-out on a page that stopped answering is a frozen tab, then fails fast',
    busyErr instanceof PageDialogBlockedError && took >= 14_000 && againErr instanceof PageDialogBlockedError && Date.now() - t17b < 1000,
    `${Math.round(took / 1000)} s, then ${Date.now() - t17b} ms`
  )
  destroy(busy)

  // 18. cookies for the restart check. A session-only cookie the timer keeps…
  await routed.navigateBrowserTabAndWait(form, `${A}/setsession`, live(), 8000)
  await sleep(1300)
  const ses = getOwnedPortalSession()
  const kept = (await ses.cookies.get({ name: 'spike_signin' }))[0]
  check('the timer gives a session-only cookie an expiry', Boolean(kept && !kept.session && kept.expirationDate), kept ? `session ${kept.session}` : 'no cookie')
  // …and one set right before quitting, which only the quit hook can keep (timer turned off)
  configureOwnedTransport({ keepCookiesEveryMs: 3_600_000 })
  await routed.navigateBrowserTabAndWait(form, `${A}/setlate`, live(), 8000)
  const late = (await ses.cookies.get({ name: 'late_signin' }))[0]
  check('a late session-only cookie is set (kept only by the quit hook)', Boolean(late && late.session))

  await schoolSignInAndPopups(A)
}

/**
 * `/student/screenshot` target `portal-tab` and `GET /browser/tab-fields` (dev-harness.ts): the tab the
 * last task worked in, read without showing it, moving it or changing what it holds.
 */
async function devHarnessTabReaders(A: string, otherTab: BrowserTabTarget): Promise<void> {
  const reply = await open(`${A}/reply`)
  // The app's own read stamps the fields; then the app writes a formatted reply and a plain note
  await routed.executeInLockedTab(reply, buildExtractorScript())
  await routed.executeInLockedTab(
    reply,
    `(function(){var b=document.getElementById('body');b.innerHTML='<p>First point.</p><ul><li>One</li><li>Two</li></ul><p>See <a href="https://example.org/x">the reading</a>.</p>';document.getElementById('note').value='**Raw** text a plain box keeps as typed, long enough to be cut at sixty characters for the report.';return 'ok'})()`
  )
  const before = await routed.executeInLockedTab(reply, 'document.documentElement.outerHTML')
  const inspected = await routed.appBrowserTabToInspect(reply)
  check('the tab to inspect is the last task’s tab while it is open', inspected?.tabId === reply.tabId, inspected ? new URL(inspected.url).pathname : 'none')
  const fallback = await routed.appBrowserTabToInspect({ ...otherTab, tabId: '999999' })
  check('with the last task’s tab gone, the most recently used app tab is inspected', Boolean(fallback && fallback.engine === 'app'), fallback ? new URL(fallback.url).pathname : 'none')

  const shot = await routed.captureAppBrowserTabPage(reply)
  const size = shot?.getSize()
  check('portal-tab: a picture of the hidden tab, the tab still not shown', Boolean(shot && size && size.width > 0 && size.height > 0 && !shot.isEmpty()) && winOf(reply)?.isVisible() === false, size ? `${size.width}×${size.height}` : 'no picture')

  const report = parseTabFieldsReport(await routed.executeInLockedTab(reply, buildTabFieldsScript()))
  const body = report?.fields.find((f) => f.richText)
  const note = report?.fields.find((f) => f.kind === 'textarea')
  check(
    'tab-fields: the rich reply box with its paragraphs, list items and links, no raw marks',
    Boolean(body && body.label === 'Your reply' && body.blocks?.paragraphs === 2 && body.blocks.listItems === 2 && body.blocks.links === 1 && body.rawMarkdown === false),
    body ? JSON.stringify({ label: body.label, blocks: body.blocks, raw: body.rawMarkdown }) : 'no rich field'
  )
  check(
    'tab-fields: a plain box gives its label, kind and length; its value is cut at 60 characters',
    Boolean(note && note.label === 'Note to the instructor' && note.textLength > 60 && note.preview.length <= 60 && !note.richText && report?.stamped),
    note ? JSON.stringify({ label: note.label, len: note.textLength, preview: note.preview.length }) : 'no plain field'
  )
  const after = await routed.executeInLockedTab(reply, 'document.documentElement.outerHTML')
  check('reading the tab changed nothing on the page', before === after, `${before.length} → ${after.length} chars`)

  // The app writes the subject, then reads the page again: a box that now holds text is no longer a
  // field to fill and loses its stamp, and the report still names it by the mark the writer left
  await routed.executeInLockedTab(
    reply,
    `(function(){var s=document.getElementById('subj');s.value='Week 16 takeaway';s.setAttribute('data-af-written','1');return 'ok'})()`
  )
  await routed.executeInLockedTab(reply, buildExtractorScript())
  const later = parseTabFieldsReport(await routed.executeInLockedTab(reply, buildTabFieldsScript()))
  const subject = later?.fields.find((f) => f.label === 'Subject')
  check(
    'tab-fields: a box the app wrote into is still reported after a later read took its stamp off',
    Boolean(subject && subject.writtenByApp && subject.textLength === 16 && subject.kind === 'text'),
    subject ? JSON.stringify({ id: subject.id, len: subject.textLength, written: subject.writtenByApp }) : 'no Subject field'
  )
  destroy(reply)
}

/** Closes every app-browser tab (a clean start for the sign-in checks). */
async function closeAllAppTabs(): Promise<void> {
  for (const t of await routed.listBrowserWindowTabs('AutoFill Desk', 'app')) destroy(t)
  await sleep(100)
}

/** A4 part 2: signed out → signed in from outcomes, a start with no tab, a GET with no tab, the pop-up relay. */
async function schoolSignInAndPopups(A: string): Promise<void> {
  const PORTAL = `${A}/portal/home`
  const host = createAppBrowserStartHost({ openTimeoutMs: 14_000 })
  await closeAllAppTabs()

  // 19. signed out: the portal sends the visitor to an identity provider on another origin with a password field
  const out = await checkPortalSignIn(host, PORTAL, live())
  check('signed out is decided from the outcome (another site, a password field)', out.state === 'signed-out', out.state)
  const blocked = await chooseAppBrowserStartTab(host, PORTAL, live())
  check(
    'signed out: a sweep does not start and says to sign in',
    !blocked.ok && blocked.state === 'signed-out' && blocked.message === SIGN_IN_TO_CONTINUE,
    blocked.ok ? 'started' : blocked.message
  )
  check('signed out: the tabs opened for the check are closed again', (await routed.listBrowserWindowTabs('AutoFill Desk', 'app')).length === 0)

  // 19b. signed out on the portal's own site: a folded sign-in form; a page that asks for the name first
  //      (the same page a visitor with no session gets, read in a memory-only session)
  const folded = await checkPortalSignIn(host, `${A}/folded/home`, live())
  check('signed out: a sign-in form folded away on the portal’s own site (password field not drawn)', folded.state === 'signed-out', folded.state)
  const visitorFrames = await routed.readPageAsVisitor(`${A}/namefirst/home`, 'String(location.pathname)', live())
  check(
    'a visitor read lands where a visitor with no session is sent, and is not an app-browser tab',
    visitorFrames?.[0]?.result === '/namefirst/login' && (await routed.listBrowserWindowTabs('AutoFill Desk', 'app')).length === 0,
    String(visitorFrames?.[0]?.result)
  )
  const nameFirst = await checkPortalSignIn(host, `${A}/namefirst/home`, live())
  check('signed out: a sign-in page that asks for the name first is the page a visitor gets', nameFirst.state === 'signed-out', nameFirst.state)

  // 20. the TEST posts the local sign-in page's form (invented values, its own local page)
  const login = await open(PORTAL)
  const onIdp = new URL(login.url).host !== new URL(A).host
  await routed.executeInLockedTab(
    login,
    `(function(){document.getElementById('user').value='student-test';document.getElementById('pass').value='invented';document.getElementById('f').submit();return 'ok'})()`
  )
  const lwc = wcOf(login)!
  for (let i = 0; i < 40 && !/\/portal\/home$/.test(lwc.getURL()); i++) await sleep(100)
  destroy(login)
  const signedIn = await checkPortalSignIn(host, PORTAL, live())
  check('after the local sign-in post, signed in is decided', onIdp && signedIn.state === 'signed-in', `${onIdp ? 'landed on the provider' : 'no provider'}, then ${signedIn.state}`)

  const nameFirstIn = await checkPortalSignIn(host, `${A}/namefirst/home`, live())
  const foldedIn = await checkPortalSignIn(host, `${A}/folded/home`, live())
  check('after the sign-in, those two portals are decided signed in', nameFirstIn.state === 'signed-in' && foldedIn.state === 'signed-in', `${nameFirstIn.state}, ${foldedIn.state}`)
  const visitorStill = await routed.readPageAsVisitor(`${A}/portal/api/me`, 'document.body.innerText', live())
  check('a visitor read never carries the session’s cookie', /"signedIn":false/.test(String(visitorStill?.[0]?.result)), String(visitorStill?.[0]?.result).slice(0, 40))

  // 21. a sweep-style start with no app tab open: a new tab, not shown, at the portal address
  await closeAllAppTabs()
  const start = await chooseAppBrowserStartTab(host, PORTAL, live())
  const startWin = start.ok ? winOf(start.tab) : null
  check(
    'a sweep-style start opens a tab, not shown, at the portal address',
    start.ok && start.opened && /\/portal\/home$/.test(start.tab.url) && startWin?.isVisible() === false,
    start.ok ? `${new URL(start.tab.url).pathname}, shown ${startWin?.isVisible()}` : start.message
  )
  const again = await chooseAppBrowserStartTab(host, PORTAL, live())
  check('the next start reuses that tab (the most recent on the portal’s site)', again.ok && start.ok && !again.opened && again.tab.tabId === start.tab.tabId)

  // 22. a connector-style GET through the session: with the sign-in cookie, no tab
  const tabsBefore = (await routed.listBrowserWindowTabs('AutoFill Desk', 'app')).length
  let tabReads = 0
  const pf = portalFetchForTab(start.ok ? start.tab : ANCHOR, async () => {
    tabReads++
    return ''
  })
  const me = await pf.get(`${A}/portal/api/me`, live())
  const meBody = me.bytes ? (JSON.parse(me.bytes.toString('utf8')) as { signedIn?: boolean }) : {}
  const tabsAfter = (await routed.listBrowserWindowTabs('AutoFill Desk', 'app')).length
  check(
    'a connector GET from an app tab goes through the session with the cookie, no tab',
    me.ok && meBody.signedIn === true && tabReads === 0 && tabsAfter === tabsBefore,
    `status ${me.status}, signed in ${meBody.signedIn}, tab reads ${tabReads}, tabs ${tabsBefore} → ${tabsAfter}`
  )
  if (start.ok) destroy(start.tab)

  // 23. a confirm(): shown (relayed), unanswered until the status bar's own handler is called
  const shown: Array<{ id: string } | null> = []
  const relay = createPagePopupRelay({ show: (p) => shown.push(p) })
  onOwnedPageDialog((info) => relay.opened(info))
  onOwnedPageDialogClosed((info) => relay.closed(info.popupId))
  const statusBarPage = { name: 'the status bar page' }
  const answer = createStudentPopupAnswerHandler({ isStatusBar: (sender) => sender === statusBarPage })
  const asks = await open(`${A}/asks`)
  for (let i = 0; i < 30 && !relay.current(); i++) await sleep(100)
  const popup = relay.current()
  check(
    'a confirm() is shown with its site and message',
    Boolean(popup && popup.kind === 'confirm' && popup.message === 'Submit the practice set?' && popup.site === new URL(A).hostname),
    popup ? `${popup.kind} · ${popup.site} · ${popup.message}` : 'nothing shown'
  )
  // work on that tab waits: a read started now goes on only after the answer
  let readDone = false
  const pendingRead = routed.executeInLockedTab(asks, `document.getElementById('s').textContent`).then((v) => {
    readDone = true
    return v
  })
  await sleep(1500)
  const wrongSender = await answer({ sender: { name: 'some other page' } }, popup?.id, 'ok')
  check('it stays unanswered: nothing answers by itself, another sender is refused', ownedTabHasDialog(asks) && !readDone && wrongSender === false)
  const answered = await answer({ sender: statusBarPage }, popup?.id, 'ok')
  const seen = await Promise.race([pendingRead, sleep(5000).then(() => 'timed out')])
  check(
    'the student’s OK, through the status bar’s handler, reaches the page',
    answered && seen === 'answered:true' && !ownedTabHasDialog(asks),
    `${answered}, page says ${seen}`
  )
  check('the status bar no longer shows it', relay.current() === null && shown[shown.length - 1] === null)
  destroy(asks)
  onOwnedPageDialog(null)
  onOwnedPageDialogClosed(null)
}

async function phase2(A: string): Promise<void> {
  routed.setActiveBrowserTransport('app-browser')
  const tab = await open(`${A}/hascookie`)
  const read = JSON.parse(
    await routed.executeInLockedTab(tab, `JSON.stringify({c:document.getElementById('c').textContent,s:document.getElementById('s').textContent,l:document.getElementById('l').textContent})`)
  ) as { c: string; s: string; l: string }
  check('a cookie with an expiry is kept across a restart', read.c === 'yes', read.c)
  check('a session-only sign-in cookie kept by the timer survives a restart', read.s === 'yes', read.s)
  check('a session-only sign-in cookie kept on quit survives a restart', read.l === 'yes', read.l)
  destroy(tab)
}

app.on('window-all-closed', () => {
  // the test decides when to quit
})

app.whenReady().then(async () => {
  let A = ''
  let B = ''
  const tool: Record<string, Route> = {}
  const siteB = await localSite('localhost', tool)
  B = siteB.origin
  const siteA = await localSite('127.0.0.1', {
    // The dev harness's tab readers: a reply box (rich text) and a plain box, as a discussion page has them
    '/reply': html(
      `<h1>Week 16 discussion</h1>${FILLER}<form method="post" action="/reply"><label for="subj">Subject</label><input id="subj">
       <div id="body" contenteditable="true" role="textbox" aria-label="Your reply" aria-multiline="true"></div>
       <label for="note">Note to the instructor</label><textarea id="note"></textarea>
       <button type="submit">Post</button></form>`,
      'Week 16 discussion'
    ),
    '/form': html(
      `<h1>Week 3 Quiz</h1>${FILLER}<form><label for="a">Your answer</label><textarea id="a"></textarea>
       <label><input type="checkbox" id="c"> Mark as done</label><input type="search" aria-label="Search course">
       <button type="submit">Submit</button></form>
       <div id="host"></div><script>document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<input aria-label="Shadow answer">'</script>`
    ),
    '/drawn': html(
      `<h1>Course page</h1><div id="io"></div><div id="t"></div><div id="r"></div>${FILLER}
       <script>
       setTimeout(function(){document.getElementById('t').textContent='Drawn by a timer: reading list for week four'},100);
       requestAnimationFrame(function(){document.getElementById('r').textContent='Drawn on the next frame: discussion prompt text'});
       new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting)document.getElementById('io').textContent='Drawn when seen: rubric criteria'})}).observe(document.getElementById('io'));
       </script>`
    ),
    '/confirm': html(`${FILLER}<p id="s">before</p><script>setTimeout(function(){var r=confirm('Start the quiz?');document.getElementById('s').textContent='answered:'+r},50)</script>`),
    '/leave': html(`${FILLER}<textarea>draft</textarea><script>window.addEventListener('beforeunload',function(e){e.preventDefault();e.returnValue='x'})</script>`),
    '/draft': html(`${FILLER}<textarea></textarea>`),
    '/framed': (q, res, u) => html(`${FILLER}<p>Outer page</p><iframe src="${B}/tool" width="600" height="200"></iframe>`)(q, res, u),
    '/launcher': (q, res, u) => html(`${FILLER}<p>Course page</p><iframe src="${B}/launch" width="600" height="200"></iframe>`)(q, res, u),
    '/click-launch': (q, res, u) =>
      html(
        `${FILLER}<button data-af-nav="E2" id="go">Open the homework tool</button><div id="slot"></div>
         <script>document.getElementById('go').addEventListener('click',function(){document.getElementById('slot').innerHTML='<iframe src="${B}/launch" width="600" height="200"></iframe>'})</script>`
      )(q, res, u),
    '/opens': (q, res, u) =>
      html(
        `${FILLER}<button data-af-nav="E1" onclick="window.open('${A}/hascookie','_blank')">Open the tool</button>
         <button id="bad" onclick="window.open('data:text/html,x','_blank')">Other scheme</button>`
      )(q, res, u),
    '/dl': html(`${FILLER}<a id="d" href="/file" download>Reading</a>`),
    '/file': (_q, res) => {
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="reading.pdf"' })
      res.end(Buffer.alloc(5 * 1024 * 1024, 7))
    },
    '/api/me': (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ signedIn: /spike_session=kept/.test(req.headers.cookie || '') }))
    },
    '/setcookie': (_q, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'spike_session=kept; Max-Age=86400; Path=/' })
      res.end(`<p>cookie set</p>${FILLER}`)
    },
    '/setsession': (_q, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'spike_signin=1; Path=/; HttpOnly' })
      res.end(`<p>session cookie set (no expiry)</p>${FILLER}`)
    },
    '/setlate': (_q, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'late_signin=1; Path=/; HttpOnly' })
      res.end(`<p>late session cookie set (no expiry)</p>${FILLER}`)
    },
    // A4 part 2: a portal that sends a signed-out visitor to an identity provider on another origin
    '/portal/home': (req, res) => {
      if (/portal_auth=ok/.test(req.headers.cookie || '')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(`<!doctype html><title>My courses</title><h1>My courses</h1><p>Invented 101 · Invented 202</p>${FILLER}`)
        return
      }
      res.writeHead(302, { location: `${B}/idp/login` })
      res.end()
    },
    // …and two portals that keep a signed-out visitor on their own site: a sign-in form folded away
    // behind a button (its password field is in the page, not drawn), and one that asks for the name first
    '/folded/home': (req, res) => {
      if (/portal_auth=ok/.test(req.headers.cookie || '')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(`<!doctype html><title>My courses</title><h1>My courses</h1><a href="/folded/course/1">Invented 101</a>${FILLER}`)
        return
      }
      res.writeHead(302, { location: `${A}/folded/login?target=home` })
      res.end()
    },
    '/folded/login': html(
      `<h1>Welcome</h1><button type="button">Sign in with your school account</button><form hidden method="post" action="/portal/signin"><input name="user" autocomplete="username"><input type="password" name="pass"></form>${FILLER}`,
      'Welcome'
    ),
    '/namefirst/home': (req, res) => {
      if (/portal_auth=ok/.test(req.headers.cookie || '')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(`<!doctype html><title>My courses</title><h1>My courses</h1><a href="/namefirst/course/1">Invented 101</a>${FILLER}`)
        return
      }
      res.writeHead(302, { location: `${A}/namefirst/login?target=home&t=${Date.now()}` })
      res.end()
    },
    '/namefirst/login': html(
      `<h1>Welcome</h1><form method="get" action="/namefirst/login"><input name="user" autocomplete="username"><button>Continue</button></form><a href="/namefirst/help">Help</a>${FILLER}`,
      'Welcome'
    ),
    '/portal/signin': (req, res) => {
      // the local sign-in post: a session-only cookie, then back to the portal home
      req.resume()
      req.on('end', () => {
        res.writeHead(303, { location: `${A}/portal/home`, 'set-cookie': 'portal_auth=ok; Path=/; HttpOnly' })
        res.end()
      })
    },
    '/portal/api/me': (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ signedIn: /portal_auth=ok/.test(req.headers.cookie || '') }))
    },
    '/asks': html(
      `${FILLER}<p id="s">before</p><script>setTimeout(function(){var r=confirm('Submit the practice set?');document.getElementById('s').textContent='answered:'+r},50)</script>`,
      'Practice set'
    ),
    '/hascookie': (req, res) => {
      const c = req.headers.cookie || ''
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(
        `<title>Cookie check</title>${FILLER}<p id="c">${/spike_session=kept/.test(c) ? 'yes' : 'no'}</p><p id="s">${/spike_signin=1/.test(c) ? 'yes' : 'no'}</p><p id="l">${/late_signin=1/.test(c) ? 'yes' : 'no'}</p>`
      )
    }
  })
  A = siteA.origin
  // Another origin (localhost and 127.0.0.1 are different sites): an outside tool in a frame
  Object.assign(tool, {
    '/launch': html(
      `<form id="f" method="get" action="${B}/landed" target="toolwin"><input type="hidden" name="state" value="1"></form>
       <script>var w=window.open('', 'toolwin'); if(w){document.getElementById('f').submit()}else{document.body.insertAdjacentHTML('beforeend','<a href="#">Click here to open</a>')}</script>`
    ),
    '/landed': html(`<h1>Tool home</h1><p>Signed in through the launch.</p>${FILLER}`),
    // A4 part 2: the local identity provider (another origin): a password field, a form to the portal
    '/idp/login': (q: http.IncomingMessage, res: http.ServerResponse, u: URL) =>
      html(
        `<h1>Sign in</h1>${FILLER}<form id="f" method="post" action="${A}/portal/signin">
         <label>User <input id="user" name="user"></label><label>Password <input id="pass" type="password" name="pass"></label>
         <button type="submit">Sign in</button></form>`,
        'Sign in'
      )(q, res, u),
    '/tool': (req: http.IncomingMessage, res: http.ServerResponse) => {
      const had = /tool_session=1/.test(req.headers.cookie || '')
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'tool_session=1; Max-Age=600; Path=/; SameSite=None; Secure' })
      res.end(`<!doctype html><p>Outside tool question text for the frame test.</p><input aria-label="Tool answer"><span id="had">${had ? 'cookie-back' : 'first'}</span>`)
    }
  } satisfies Record<string, Route>)

  let failed = 0
  try {
    if (PHASE === 1) await phase1(A, B)
    else await phase2(A)
  } catch (e) {
    check('self-test ran to the end', false, String(e instanceof Error ? e.stack : e).slice(0, 600))
  }
  failed = results.filter((r) => !r.ok).length
  console.log(`\nphase ${PHASE}: ${results.length - failed}/${results.length} passed · Electron ${process.versions.electron} · ${process.platform}`)
  siteA.server.close()
  siteB.server.close()
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.destroy()
  // Quit the ordinary way: the transport's quit hook keeps the session cookies first
  app.on('will-quit', (e) => {
    e.preventDefault()
    app.exit(failed ? 1 : 0)
  })
  app.quit()
})
