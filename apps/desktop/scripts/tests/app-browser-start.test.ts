/**
 * Working in the app's own browser with no tab of the student's (roadmap A4 part 2), with fakes —
 * no window, no network, invented addresses only.
 *
 *  - Signed in or not, decided from outcomes: the page that settles is on another registrable site,
 *    or presents a password field → signed out; otherwise signed in. No portal address → not set up.
 *  - The starting tab: the most recently used app tab on the portal's site, else a new tab (not
 *    shown) at the portal's address; signed out → nothing starts and the message says to sign in.
 *  - The connectors' read: an app-browser tab reads through the session (its own site only), a tab
 *    of the student's browser through the tab, and an offline eval run through neither.
 *  - A page pop-up is shown, never answered by the app: the page's dialog handler is not called
 *    unless the status bar's IPC handler ran with the student's click; the work on that tab waits.
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStudentPopupAnswerHandler } from '../../electron/ipc/page-popup-ipc'
import {
  ADD_SCHOOL_ADDRESS_FIRST,
  checkPortalSignIn,
  chooseAppBrowserStartTab,
  decidePortalSignIn,
  noPortalPageMessage,
  normalizePortalHomeUrl,
  probeFromFrames,
  sameAsVisitorPage,
  SIGN_IN_PROBE_SCRIPT,
  registrableSite,
  sameRegistrableSite,
  SIGN_IN_TO_CONTINUE,
  type AppBrowserStartHost
} from '../../electron/services/autofill/browser/app-browser-start'
import { PageDialogBlockedError } from '../../electron/services/autofill/browser/page-dialog'
import { createPagePopupRelay, popupMessageText, popupSite } from '../../electron/services/autofill/browser/page-popup-relay'
import * as owned from '../../electron/services/autofill/browser/transport-owned'
import type { BrowserTabTarget } from '../../electron/services/autofill/browser/types'
import { executionPolicy } from '../../electron/services/autofill/policy/execution-policy'
import { gatherCourseFirst, portalFetchForTab, setPortalFetchFactoriesForTest } from '../../electron/services/autofill/portal/course/course-context'
import type { PortalFetch } from '../../electron/services/autofill/portal/course/course-source'
import { CourseSnapshotStore } from '../../electron/services/autofill/portal/course/course-snapshot-store'
import type { GroundingBrowser } from '../../electron/services/autofill/portal/fallback/grounding-browser'
import type { PagePopupPrompt } from '@copilot/shared'
import type { TestSuite } from './suites'

const PORTAL = 'https://learn.campus-one.invalid/home'
const live = (): AbortSignal => new AbortController().signal

function appTab(id: string, url: string): BrowserTabTarget {
  return { appName: 'AutoFill Desk', engine: 'app', windowId: id, tabId: id, url, title: `Tab ${id}` }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 1. The signed-in decision (pure)
// ─────────────────────────────────────────────────────────────────────────────────────────────

function decisionCases(): void {
  // registrable site
  assert.equal(registrableSite('https://learn.campus-one.invalid/home'), 'campus-one.invalid')
  assert.equal(registrableSite('https://idp.campus-one.invalid/sso'), 'campus-one.invalid')
  assert.equal(registrableSite('https://portal.uni-x.ac.zz/'), 'uni-x.ac.zz', 'two-letter country ending, short second level')
  assert.equal(registrableSite('https://portal.uni-x.zz/'), 'uni-x.zz')
  assert.equal(registrableSite('http://127.0.0.1:4000/x'), '127.0.0.1')
  assert.equal(registrableSite('http://localhost:4000/x'), 'localhost')
  assert.equal(registrableSite('file:///etc/hosts'), '')
  assert.equal(registrableSite('not an address'), '')
  assert.ok(sameRegistrableSite('https://a.campus-one.invalid/', 'https://b.campus-one.invalid/x'))
  assert.ok(!sameRegistrableSite('https://a.campus-one.invalid/', 'https://login.identity-co.invalid/'))
  assert.ok(!sameRegistrableSite('http://127.0.0.1:1/', 'http://localhost:1/'))

  // the decision
  assert.equal(decidePortalSignIn('', null), 'not-set-up')
  assert.equal(decidePortalSignIn('javascript:1', { settledUrl: PORTAL, hasPasswordField: false }), 'not-set-up')
  assert.equal(decidePortalSignIn(PORTAL, null), 'signed-out', 'nothing could be read → cannot confirm a sign-in')
  assert.equal(decidePortalSignIn(PORTAL, { settledUrl: 'https://learn.campus-one.invalid/dashboard', hasPasswordField: false }), 'signed-in')
  assert.equal(decidePortalSignIn(PORTAL, { settledUrl: 'https://courses.campus-one.invalid/', hasPasswordField: false }), 'signed-in', 'another host of the same site')
  assert.equal(decidePortalSignIn(PORTAL, { settledUrl: 'https://login.identity-co.invalid/authorize?client=1', hasPasswordField: false }), 'signed-out', 'an identity provider on another site, even without a password field yet')
  assert.equal(decidePortalSignIn(PORTAL, { settledUrl: 'https://idp.campus-one.invalid/login', hasPasswordField: true }), 'signed-out', 'the school’s own sign-in page: a password field')
  assert.equal(decidePortalSignIn(PORTAL, { settledUrl: 'https://learn.campus-one.invalid/home', hasPasswordField: true }), 'signed-out', 'a password field on the portal itself')
  assert.equal(decidePortalSignIn(PORTAL, { settledUrl: 'about:blank', hasPasswordField: false }), 'signed-out')

  // the probe's per-frame results → one probe (any frame's password field counts; the top frame's address)
  assert.deepEqual(
    probeFromFrames([
      { top: true, result: JSON.stringify({ url: 'https://learn.campus-one.invalid/home', pw: false, links: ['/a', 7, '/b'] }) },
      { top: false, result: JSON.stringify({ url: 'https://login.identity-co.invalid/frame', pw: true, links: ['/frame-link'] }) }
    ]),
    { settledUrl: 'https://learn.campus-one.invalid/home', hasPasswordField: true, linkPaths: ['/a', '/b'] }
  )
  assert.equal(probeFromFrames([{ top: true, result: null }]), null)
  assert.equal(probeFromFrames([]), null)

  // set against what a visitor with no session gets at the same address
  const nameFirst = { settledUrl: 'https://learn.campus-one.invalid/login?next=%2Fhome', hasPasswordField: false, linkPaths: ['/help'] }
  const visitorLogin = { settledUrl: 'https://learn.campus-one.invalid/login/?next=%2Fhome&t=9', hasPasswordField: false, linkPaths: ['/help'] }
  assert.equal(decidePortalSignIn(PORTAL, nameFirst), 'signed-in', 'the page alone cannot tell a name-first sign-in page')
  assert.equal(decidePortalSignIn(PORTAL, nameFirst, null), 'signed-in', 'the visitor’s page could not be read: the page’s own state decides')
  assert.equal(decidePortalSignIn(PORTAL, nameFirst, visitorLogin), 'signed-out', 'the session gets the page a visitor gets: not signed in')
  assert.ok(sameAsVisitorPage(nameFirst, visitorLogin), 'query and closing slash aside')
  const dashboard = { settledUrl: 'https://learn.campus-one.invalid/home', hasPasswordField: false, linkPaths: ['/courses/1', '/courses/2', '/me'] }
  assert.equal(decidePortalSignIn(PORTAL, dashboard, visitorLogin), 'signed-in', 'the session led somewhere a visitor is not led')
  // a public front page at the same address signed in or not: the session's page links to more
  const front = { settledUrl: 'https://learn.campus-one.invalid/', hasPasswordField: false, linkPaths: ['/about', '/news', '/login'] }
  const frontIn = { settledUrl: 'https://learn.campus-one.invalid/', hasPasswordField: false, linkPaths: ['/about', '/news', '/my', '/courses/1', '/courses/2', '/profile'] }
  const frontVaried = { settledUrl: 'https://learn.campus-one.invalid/', hasPasswordField: false, linkPaths: ['/about', '/news', '/login', '/news/today'] }
  assert.equal(decidePortalSignIn('https://learn.campus-one.invalid/', frontIn, front), 'signed-in')
  assert.equal(decidePortalSignIn('https://learn.campus-one.invalid/', frontVaried, front), 'signed-out', 'one link of difference is a page that varies, not a sign-in')
  assert.equal(decidePortalSignIn('https://learn.campus-one.invalid/', front, front), 'signed-out')
  // the page's own state still says signed out whatever the visitor gets
  assert.equal(decidePortalSignIn(PORTAL, { ...dashboard, hasPasswordField: true }, visitorLogin), 'signed-out')
  assert.equal(decidePortalSignIn(PORTAL, { ...dashboard, settledUrl: 'https://login.identity-co.invalid/x' }, visitorLogin), 'signed-out')
  // the address the student types: https only
  assert.equal(normalizePortalHomeUrl(''), '')
  assert.equal(normalizePortalHomeUrl('  learn.campus-one.invalid  '), 'https://learn.campus-one.invalid/')
  assert.equal(normalizePortalHomeUrl('https://learn.campus-one.invalid/home'), 'https://learn.campus-one.invalid/home')
  assert.equal(normalizePortalHomeUrl('http://learn.campus-one.invalid/'), null)
  assert.equal(normalizePortalHomeUrl('javascript:alert(1)'), null)
  assert.equal(normalizePortalHomeUrl('https://user:secret@learn.campus-one.invalid/'), null, 'never an address carrying a password')
  assert.equal(normalizePortalHomeUrl('nonsense'), null)
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 2. The starting tab, with a fake app browser
// ─────────────────────────────────────────────────────────────────────────────────────────────

interface FakePage {
  /** Where opening the portal's address settles */
  settlesAt: string
  pw: boolean
  links?: string[]
}

function fakeStartHost(opts: {
  open: BrowserTabTarget[]
  pages: Record<string, FakePage>
  portalOpensAs: FakePage | null
  /** What the portal's address gives a visitor with no session; null = could not be read; absent = the host cannot ask */
  visitor?: FakePage | null
}) {
  const calls: string[] = []
  let next = 100
  const pages = { ...opts.pages }
  const host: AppBrowserStartHost = {
    tabsByRecentUse: async () => {
      calls.push('list')
      return opts.open.map((t) => ({ ...t }))
    },
    openHidden: async (url) => {
      calls.push(`open ${url}`)
      if (!opts.portalOpensAs) return null
      const id = String(next++)
      pages[id] = opts.portalOpensAs
      return appTab(id, opts.portalOpensAs.settlesAt)
    },
    readFrames: async (tab) => {
      calls.push(`read ${tab.tabId}`)
      const p = pages[tab.tabId]
      if (!p) throw new Error('tab closed')
      return [{ top: true, result: JSON.stringify({ url: p.settlesAt, pw: p.pw, links: p.links ?? [] }) }]
    },
    closeTab: async (tab) => {
      calls.push(`close ${tab.tabId}`)
      delete pages[tab.tabId]
    },
    wait: async () => undefined
  }
  if (opts.visitor !== undefined) {
    const v = opts.visitor
    host.readAsVisitor = async (url) => {
      calls.push(`visitor ${url}`)
      return v ? [{ top: true, result: JSON.stringify({ url: v.settlesAt, pw: v.pw, links: v.links ?? [] }) }] : null
    }
  }
  return { host, calls }
}

async function startTabCases(): Promise<void> {
  // A recent app tab on the portal's site, signed in: work starts there, nothing is opened
  {
    const other = appTab('1', 'https://news.elsewhere.invalid/')
    const portalTab = appTab('2', 'https://learn.campus-one.invalid/courses')
    const { host, calls } = fakeStartHost({
      open: [other, portalTab],
      pages: { '1': { settlesAt: other.url, pw: false }, '2': { settlesAt: portalTab.url, pw: false } },
      portalOpensAs: { settlesAt: PORTAL, pw: false }
    })
    const r = await chooseAppBrowserStartTab(host, PORTAL, live())
    assert.ok(r.ok && r.tab.tabId === '2' && !r.opened, JSON.stringify(r))
    assert.ok(!calls.some((c) => c.startsWith('open')), 'no new tab when one on the portal’s site is signed in')
    assert.ok(!calls.includes('read 1'), 'a tab on another site is never read')
  }

  // No tab on the portal's site: a new tab (not shown) at the portal's address
  {
    const { host, calls } = fakeStartHost({ open: [], pages: {}, portalOpensAs: { settlesAt: 'https://learn.campus-one.invalid/dashboard', pw: false } })
    const r = await chooseAppBrowserStartTab(host, PORTAL, live())
    assert.ok(r.ok && r.opened, JSON.stringify(r))
    assert.ok(calls.includes(`open ${PORTAL}`))
    assert.ok(!calls.some((c) => c.startsWith('close')), 'the signed-in tab is kept to work from')
  }

  // Signed out (an identity provider on another site with a password field): nothing starts, says to sign in
  {
    const { host, calls } = fakeStartHost({ open: [], pages: {}, portalOpensAs: { settlesAt: 'https://login.identity-co.invalid/authorize', pw: true } })
    const r = await chooseAppBrowserStartTab(host, PORTAL, live())
    assert.equal(r.ok, false)
    assert.ok(!r.ok && r.state === 'signed-out' && r.message === SIGN_IN_TO_CONTINUE, JSON.stringify(r))
    assert.equal(SIGN_IN_TO_CONTINUE, 'Sign in to your school to continue')
    assert.ok(calls.some((c) => c.startsWith('close')), 'the sign-in page opened for the check is closed again')
  }

  // A stale sign-in page in an open portal tab is confirmed with a fresh tab
  {
    const stale = appTab('5', 'https://learn.campus-one.invalid/login')
    const { host } = fakeStartHost({
      open: [stale],
      pages: { '5': { settlesAt: stale.url, pw: true } },
      portalOpensAs: { settlesAt: 'https://learn.campus-one.invalid/dashboard', pw: false }
    })
    const r = await chooseAppBrowserStartTab(host, PORTAL, live())
    assert.ok(r.ok && r.opened && r.tab.tabId !== '5', JSON.stringify(r))
  }

  // A sign-in page on the portal's own site that asks for the name first (no password field yet): it is
  // the page a visitor with no session gets, so nothing starts
  {
    const login: FakePage = { settlesAt: 'https://learn.campus-one.invalid/login?next=home', pw: false, links: ['/help'] }
    const { host, calls } = fakeStartHost({ open: [], pages: {}, portalOpensAs: login, visitor: { ...login, settlesAt: 'https://learn.campus-one.invalid/login?next=home&v=2' } })
    const r = await chooseAppBrowserStartTab(host, PORTAL, live())
    assert.ok(!r.ok && r.state === 'signed-out' && r.message === SIGN_IN_TO_CONTINUE, JSON.stringify(r))
    assert.ok(calls.includes(`visitor ${PORTAL}`), 'the portal’s address is read as a visitor')
    assert.ok(calls.some((c) => c.startsWith('close')), 'the tab opened for the check is closed again')
  }

  // The same portal signed in: the session is led to the dashboard, a visitor to the sign-in page
  {
    const { host } = fakeStartHost({
      open: [],
      pages: {},
      portalOpensAs: { settlesAt: 'https://learn.campus-one.invalid/dashboard', pw: false, links: ['/courses/1'] },
      visitor: { settlesAt: 'https://learn.campus-one.invalid/login?next=home', pw: false, links: ['/help'] }
    })
    const r = await chooseAppBrowserStartTab(host, PORTAL, live())
    assert.ok(r.ok && r.opened, JSON.stringify(r))
  }

  // An open app tab left on that name-first sign-in page is not a signed-in tab
  {
    const stale = appTab('7', 'https://learn.campus-one.invalid/login?next=home')
    const login: FakePage = { settlesAt: stale.url, pw: false, links: ['/help'] }
    const { host } = fakeStartHost({ open: [stale], pages: { '7': login }, portalOpensAs: login, visitor: login })
    const r = await chooseAppBrowserStartTab(host, PORTAL, live())
    assert.ok(!r.ok && r.state === 'signed-out', JSON.stringify(r))
  }

  // A page that already says signed out is not set against a visitor's (no second load)
  {
    const { host, calls } = fakeStartHost({
      open: [],
      pages: {},
      portalOpensAs: { settlesAt: 'https://learn.campus-one.invalid/login', pw: true },
      visitor: { settlesAt: 'https://learn.campus-one.invalid/login', pw: true }
    })
    const r = await checkPortalSignIn(host, PORTAL, live())
    assert.equal(r.state, 'signed-out')
    assert.ok(!calls.some((c) => c.startsWith('visitor')), calls.join(', '))
  }

  // The visitor's page could not be read: the page's own state decides
  {
    const { host } = fakeStartHost({ open: [], pages: {}, portalOpensAs: { settlesAt: 'https://learn.campus-one.invalid/dashboard', pw: false }, visitor: null })
    assert.equal((await checkPortalSignIn(host, PORTAL, live())).state, 'signed-in')
  }

  // The page could not open: signed out (cannot confirm), nothing starts
  {
    const { host } = fakeStartHost({ open: [], pages: {}, portalOpensAs: null })
    const r = await chooseAppBrowserStartTab(host, PORTAL, live())
    assert.ok(!r.ok && r.state === 'signed-out')
  }

  // No address yet: not set up, nothing opened
  {
    const { host, calls } = fakeStartHost({ open: [appTab('1', PORTAL)], pages: {}, portalOpensAs: null })
    const r = await chooseAppBrowserStartTab(host, '', live())
    assert.ok(!r.ok && r.state === 'not-set-up' && r.message === ADD_SCHOOL_ADDRESS_FIRST)
    assert.deepEqual(calls, [])
  }

  // The settings check: opens, decides, closes
  {
    const { host, calls } = fakeStartHost({ open: [], pages: {}, portalOpensAs: { settlesAt: PORTAL, pw: false } })
    const r = await checkPortalSignIn(host, PORTAL, live())
    assert.equal(r.state, 'signed-in')
    assert.equal(r.tab, null)
    assert.ok(calls.some((c) => c.startsWith('close')))
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 2b. The probe on real pages (a local server; invented pages)
// ─────────────────────────────────────────────────────────────────────────────────────────────

const PROBE_PAGES: Record<string, string> = {
  // the sign-in form is in the page but folded away behind a button: its password field is not drawn
  '/folded': `<!doctype html><title>Welcome</title><h1>Welcome</h1><button type="button" id="open">Continue</button>
    <form hidden method="post" action="/never"><input type="text" name="u" autocomplete="username"><input type="password" name="p"></form>
    <a href="/help">Help</a>`,
  // the password field sits in an open shadow root whose host is not displayed
  '/shadow': `<!doctype html><title>Welcome</title><div id="h" style="display:none"></div>
    <script>document.getElementById('h').attachShadow({mode:'open'}).innerHTML='<input type="password">'</script>`,
  // asks for the name first: no password field anywhere yet
  '/name-first': `<!doctype html><title>Welcome</title><form method="post" action="/never"><input type="text" name="u" autocomplete="username"><button>Continue</button></form>
    <a href="/help">Help</a><a href="/help#contact">Contact</a><a href="https://elsewhere.invalid/x">Elsewhere</a>`,
  '/dashboard': `<!doctype html><title>My courses</title><a href="/courses/1">One</a><a href="/courses/2?tab=a">Two</a><a href="/courses/1">One again</a>`
}

async function probePageCases(ctx: { newWindow: () => import('electron').BrowserWindow }): Promise<void> {
  const server = createServer((req, res) => {
    const body = PROBE_PAGES[(req.url || '').split('?')[0]]
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' })
    res.end(body || 'not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const win = ctx.newWindow()
  const read = async (path: string) => {
    await win.loadURL(`${base}${path}`)
    const frames = win.webContents.mainFrame.framesInSubtree.map(async (f) => ({
      top: f === win.webContents.mainFrame,
      result: String(await f.executeJavaScript(SIGN_IN_PROBE_SCRIPT, true))
    }))
    return probeFromFrames(await Promise.all(frames))
  }
  try {
    const folded = await read('/folded')
    assert.ok(folded?.hasPasswordField, 'a password field that is not drawn is still a sign-in form')
    assert.equal(decidePortalSignIn(`${base}/folded`, folded), 'signed-out')
    assert.ok((await read('/shadow'))?.hasPasswordField, 'through an open shadow root, not displayed')
    const nameFirst = await read('/name-first')
    assert.equal(nameFirst?.hasPasswordField, false)
    assert.deepEqual(nameFirst?.linkPaths, ['/help'], 'own-origin paths, each once; other sites left out')
    assert.equal(decidePortalSignIn(`${base}/name-first`, nameFirst, await read('/name-first?again=1')), 'signed-out')
    const dash = await read('/dashboard')
    assert.deepEqual(dash?.linkPaths, ['/courses/1', '/courses/2'])
    assert.equal(decidePortalSignIn(`${base}/name-first`, dash, nameFirst), 'signed-in')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 3. Which read the connectors get
// ─────────────────────────────────────────────────────────────────────────────────────────────

async function portalFetchChoiceCases(): Promise<void> {
  const made: string[] = []
  const notFound: PortalFetch = { get: async () => ({ ok: false, status: 404, mime: 'text/html', bytes: null }) }
  setPortalFetchFactoriesForTest({
    session: (o) => {
      made.push(`session ${o.origin}`)
      return notFound
    },
    tab: () => {
      made.push('tab')
      return notFound
    }
  })
  const dir = mkdtempSync(join(tmpdir(), 'autofill-app-start-'))
  try {
    const read = async (): Promise<string> => '{}'
    // pure choice
    portalFetchForTab(appTab('1', 'https://learn.campus-one.invalid/d2l/home/12345'), read)
    portalFetchForTab({ appName: 'Google Chrome', engine: 'chromium', windowId: '1', tabId: '2', url: 'https://learn.campus-one.invalid/d2l/home/12345', title: '' }, read)
    portalFetchForTab(appTab('3', ''), read, 'https://learn.campus-one.invalid/d2l/home/12345')
    assert.deepEqual(made, ['session https://learn.campus-one.invalid', 'tab', 'session https://learn.campus-one.invalid'])

    // through the lookup itself
    const courseUrl = 'https://learn.campus-one.invalid/d2l/home/12345'
    const browser: GroundingBrowser = {
      open: async () => null,
      navigate: async () => null,
      read: async () => '{}',
      act: async () => '{}',
      fetchInTab: async () => '{}',
      fetchPublic: async () => ({ ok: false }) as never,
      close: async () => undefined,
      wait: async () => undefined
    }
    const req = (tab: BrowserTabTarget) => ({
      tabTarget: tab,
      courseName: 'Invented 101',
      courseUrl,
      assignmentTitle: 'Week 2 reflection',
      pageText: 'Write a reflection.',
      pageUrl: 'https://learn.campus-one.invalid/d2l/le/content/12345/viewContent/9/View',
      signal: live()
    })
    const store = new CourseSnapshotStore(dir)
    made.length = 0
    await gatherCourseFirst(req(appTab('7', courseUrl)), { store, browser, allowLiveFetch: true })
    assert.deepEqual(made, ['session https://learn.campus-one.invalid'], 'an app-browser tab: the session read, its own site')
    made.length = 0
    await gatherCourseFirst(req({ appName: 'Google Chrome', engine: 'chromium', windowId: '1', tabId: '2', url: courseUrl, title: '' }), { store, browser, allowLiveFetch: true })
    assert.deepEqual(made, ['tab'], 'a tab of the student’s browser: the tab read, as before')

    // offline eval: the case's saved answers serve every request, or nothing is requested
    made.length = 0
    let offlineCalls = 0
    const offline: PortalFetch = {
      get: async () => {
        offlineCalls++
        return { ok: false, status: 404, mime: 'text/html', bytes: null }
      }
    }
    await gatherCourseFirst(req(appTab('7', courseUrl)), { store, browser, allowLiveFetch: false, portalFetch: offline })
    assert.ok(offlineCalls > 0)
    const none = await gatherCourseFirst(req(appTab('7', courseUrl)), { store, browser, allowLiveFetch: false })
    assert.equal(none, null)
    assert.deepEqual(made, [], 'eval mode gets neither the session read nor the tab read')
  } finally {
    setPortalFetchFactoriesForTest(null)
    rmSync(dir, { recursive: true, force: true })
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 4. Page pop-ups: shown to the student, answered only by the status bar's handler
// ─────────────────────────────────────────────────────────────────────────────────────────────

type Listener = (...args: unknown[]) => void

function fakeElectron() {
  const sent: Array<{ wc: number; method: string; params?: unknown }> = []
  const windows: Array<{ win: Record<string, unknown>; wc: Record<string, unknown>; emitDebugger: (method: string, params?: unknown) => void }> = []
  let nextId = 1
  const session = {
    on: () => undefined,
    cookies: { get: async () => [], set: async () => undefined, flushStore: async () => undefined },
    fetch: async () => new Response('')
  }
  const host: owned.OwnedBrowserHost = {
    portalSession: () => session as never,
    createWindow: () => {
      const id = nextId++
      const winL: Record<string, Listener[]> = {}
      const dbgL: Listener[] = []
      let url = ''
      let destroyed = false
      const wc = {
        id,
        debugger: {
          attach: () => undefined,
          on: (_e: string, fn: Listener) => dbgL.push(fn),
          sendCommand: async (method: string, params?: unknown) => {
            sent.push({ wc: id, method, params })
            if (method === 'Page.handleJavaScriptDialog') {
              // the browser closes the pop-up once it has the answer
              setTimeout(() => dbgL.forEach((f) => f({}, 'Page.javascriptDialogClosed', { result: true })), 5)
            }
            return {}
          }
        },
        setWindowOpenHandler: () => undefined,
        on: () => undefined,
        getURL: () => url,
        getTitle: () => 'Quiz page',
        isDestroyed: () => destroyed,
        isLoading: () => false,
        executeJavaScript: async () => 'page answered'
      }
      const win = {
        id,
        webContents: wc,
        on: (e: string, fn: Listener) => (winL[e] = [...(winL[e] || []), fn]),
        isDestroyed: () => destroyed,
        isVisible: () => false,
        isFocused: () => false,
        show: () => undefined,
        destroy: () => {
          destroyed = true
          ;(winL.closed || []).forEach((f) => f())
        },
        loadURL: async (u: string) => {
          url = u
        }
      }
      windows.push({ win, wc, emitDebugger: (method, params) => dbgL.forEach((f) => f({}, method, params)) })
      return win as never
    },
    onBeforeQuit: () => undefined,
    quit: () => undefined,
    downloadsDir: () => tmpdir()
  }
  return { host, sent, windows }
}

async function popupRelayCases(): Promise<void> {
  // pure helpers
  assert.equal(popupMessageText('  Start\nthe   quiz?\u0007 '), 'Start the quiz?')
  assert.equal(popupMessageText('x'.repeat(400)).length, 180)
  assert.equal(popupSite('https://www.quiz-tool.invalid/a?b=1'), 'quiz-tool.invalid')

  // the policy never answers pop-ups, in any mode
  for (const mode of ['prepare-only', 'fill-and-review', 'submit-steps', 'fill-and-submit'] as const) {
    assert.equal(executionPolicy(mode).answerPagePopups, false, mode)
  }

  const fake = fakeElectron()
  owned.setOwnedBrowserHost(fake.host)
  owned.configureOwnedTransport({ popupAnswerWaitMs: 400 })
  const shown: Array<PagePopupPrompt | null> = []
  const relay = createPagePopupRelay({ show: (p) => shown.push(p) })
  owned.onOwnedPageDialog((info) => relay.opened(info))
  owned.onOwnedPageDialogClosed((info) => relay.closed(info.popupId))
  const answers = () => fake.sent.filter((s) => s.method === 'Page.handleJavaScriptDialog')
  try {
    const tab = owned.openPortalSignInWindow('https://quiz.campus-one.invalid/start')
    assert.ok(tab, 'a window of the fake app browser')
    const w = fake.windows[fake.windows.length - 1]

    // before the status bar's handler exists, a call to the frozen tab fails fast (as before)
    w.emitDebugger('Page.javascriptDialogOpening', { type: 'confirm', message: 'Start the quiz?\nYou have one attempt.', url: 'https://quiz.campus-one.invalid/start' })
    const t0 = Date.now()
    await assert.rejects(owned.executeInLockedTab(tab!, '1'), (e: unknown) => e instanceof PageDialogBlockedError && e.answeredOn === 'browser')
    assert.ok(Date.now() - t0 < 300)

    // shown on the status bar: site, the page's own message, the buttons of a confirm
    const cur = relay.current()
    assert.ok(cur && cur.kind === 'confirm' && cur.site === 'quiz.campus-one.invalid' && cur.message === 'Start the quiz? You have one attempt.', JSON.stringify(cur))
    assert.equal(shown[shown.length - 1]?.id, cur!.id)

    // the handler of the status bar's UI claims the answer; a second claim is refused
    const statusBarPage = { name: 'status bar page' }
    const handler = createStudentPopupAnswerHandler({ isStatusBar: (s) => s === statusBarPage })
    assert.throws(() => owned.claimStudentPopupAnswer(), /already held/)

    // nothing answers it by itself: no timer, no default
    await new Promise((r) => setTimeout(r, 250))
    assert.equal(answers().length, 0, 'the page’s dialog handler was never called without the student’s click')

    // while it waits, work on that tab pauses (bounded), then fails as a frozen tab naming the status bar
    const t1 = Date.now()
    await assert.rejects(owned.executeInLockedTab(tab!, '1'), (e: unknown) => e instanceof PageDialogBlockedError && e.answeredOn === 'status-bar')
    assert.ok(Date.now() - t1 >= 350, `waited ${Date.now() - t1} ms`)
    assert.equal(answers().length, 0)

    // refused: another sender, a made-up choice, an id never shown
    assert.equal(await handler({ sender: { name: 'another page' } }, cur!.id, 'ok'), false)
    assert.equal(await handler({ sender: statusBarPage }, cur!.id, 'yes'), false)
    assert.equal(await handler({ sender: statusBarPage }, 'p-never', 'ok'), false)
    assert.equal(answers().length, 0)

    // the student's click (Cancel), through the same handler: passed to the page; a waiting call resumes
    owned.configureOwnedTransport({ popupAnswerWaitMs: 5000 })
    const waiting = owned.executeInLockedTab(tab!, '1')
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(await handler({ sender: statusBarPage }, cur!.id, 'cancel'), true)
    assert.deepEqual(answers().map((a) => a.params), [{ accept: false }])
    assert.equal(await waiting, 'page answered', 'the paused call went on once the student answered')
    assert.equal(relay.current(), null, 'the status bar no longer shows it')
    assert.equal(await handler({ sender: statusBarPage }, cur!.id, 'ok'), false, 'an answer to a pop-up already closed does nothing')
    assert.equal(answers().length, 1)

    // an alert has one button: OK
    w.emitDebugger('Page.javascriptDialogOpening', { type: 'alert', message: 'Saved.', url: 'https://quiz.campus-one.invalid/start' })
    const alertPopup = relay.current()!
    assert.equal(alertPopup.kind, 'alert')
    assert.equal(await handler({ sender: statusBarPage }, alertPopup.id, 'cancel'), true)
    assert.deepEqual(answers()[1].params, { accept: true })
    await new Promise((r) => setTimeout(r, 20))

    // a leave-page prompt is not shown or answerable (the page is kept, as before)
    w.emitDebugger('Page.javascriptDialogOpening', { type: 'beforeunload', message: '', url: 'https://quiz.campus-one.invalid/start' })
    assert.equal(relay.current(), null)
    assert.equal(answers().length, 2)
    w.emitDebugger('Page.javascriptDialogClosed', {})
  } finally {
    owned.onOwnedPageDialog(null)
    owned.onOwnedPageDialogClosed(null)
    owned.configureOwnedTransport({ popupAnswerWaitMs: 5 * 60_000 })
    owned.closeAllOwnedTabs()
    owned.stopOwnedTransportForTest()
    owned.setOwnedBrowserHost(null)
  }
}

/** The no-page message names the browser in use: never Chrome or Safari when the app's own tab was chosen. */
function noPortalPageCases(): void {
  const appTab = { appName: 'AutoFill Desk', engine: 'chromium', windowId: '1', tabId: '7', url: 'https://lms.example.edu/my/', title: 'Dashboard' } as const
  const inApp = noPortalPageMessage({ appBrowserTab: appTab, where: 'dashboard', platform: 'darwin' })
  assert.ok(inApp.detail.includes("AutoFill Desk's browser") && inApp.detail.includes('lms.example.edu'), inApp.detail)
  assert.ok(!/Chrome|Safari/.test(inApp.title + inApp.detail), 'app-browser wording never names the student\'s browsers')
  const blank = noPortalPageMessage({ appBrowserTab: { ...appTab, url: 'about:blank' }, where: 'dashboard', platform: 'darwin' })
  assert.ok(!blank.detail.includes('about:blank') && !/Chrome|Safari/.test(blank.detail), blank.detail)
  const own = noPortalPageMessage({ appBrowserTab: null, where: 'portal dashboard', platform: 'darwin' })
  assert.ok(own.detail.includes('portal dashboard') && own.detail.includes('Chrome') && own.detail.includes('School & sign-in'), own.detail)
  const windows = noPortalPageMessage({ appBrowserTab: null, where: 'portal', platform: 'win32' })
  assert.ok(!windows.detail.includes('Safari') && windows.detail.includes("AutoFill Desk’s browser"), windows.detail)
}

export const suite: TestSuite = {
  name: 'App browser start (signed in from outcomes, starting tab, session read for app tabs, pop-ups answered only by the student)',
  run: async (ctx) => {
    ctx.step?.('signed-in decision')
    decisionCases()
    ctx.step?.('no-page message names the browser in use')
    noPortalPageCases()
    ctx.step?.('starting tab')
    await startTabCases()
    ctx.step?.('probe on real pages')
    await probePageCases(ctx)
    ctx.step?.('connector read choice')
    await portalFetchChoiceCases()
    ctx.step?.('page pop-up relay')
    await popupRelayCases()
  }
}
